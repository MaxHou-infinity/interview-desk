import {recordScope,containsRecord} from "./record-scope.js";
import { evidenceGraph } from "./lineage.js";
import { uncertainty, unsupportedInsight, wrongPersonalSubject } from "./source-policy.js";
import { availableEvidence, effectiveInsightStatus, staleInsightJson } from "./review.js";
import {safeForModel,nextCheckTime} from "./identity.js";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { openDb, nowIso, newId, workspaceId } from "./db.js";
import { getConfig, ensureDataDirs } from "./config.js";
import {parseTimepoints} from "../public/js/timecode.js";
import { getParsedTranscript, getComputedViews, modelEvidenceGroups } from "./views.js";
import { getEvidenceRecord, validationFor, evidenceLookup } from "./evidence.js";
import { startJob, updateJob, finishJob, getActiveJob, getJob } from "./jobs.js";
import {runModelTask} from "./model-task.js";
import {insightConsent,renderInsightPrompt} from "./insight-consent.js";
import {modelUse} from "./model-use.js";
import { getAgyStatus } from "./agy.js";
import { similarity, normalizeText } from "./textsim.js";
import { recordVersion } from "./audit.js";

export const INSIGHT_STATUS = ["candidate", "confirmed", "ignored"];
export const INSIGHT_STATUS_LABEL = { candidate: "待确认", confirmed: "已确认", ignored: "已忽略", review:"需复核" };
const UI = "本机界面";

function scopeKey(scope, key) { return String(scope) + "|" + String(key); }

function hydrateEvidenceRows(subject,graph=evidenceGraph(openDb()),valid=availableEvidence(openDb(),graph),batch) {
  const db=openDb(),insightId=subject.id,resolve=batch?.resolve||recordScope(db);
  const rows = batch ? (batch.refs.get(insightId) || []) : db.prepare(
    "SELECT evidence_type,evidence_id,checked_version FROM insight_evidence WHERE insight_id = ? ORDER BY evidence_type, evidence_id"
  ).all(insightId);
  const out = [];
  for (const r of rows) {
    const rec = batch ? batch.lookup(r.evidence_type,r.evidence_id) : getEvidenceRecord(r.evidence_type,r.evidence_id,valid);
    if (!rec) { out.push({ type: r.evidence_type, id: r.evidence_id, missing: true }); continue; }
    if(!containsRecord(resolve,subject,rec)){
      out.push({type:r.evidence_type,id:rec.id,content:null,unavailable:true,missing:false,wrongScope:true});
      continue;
    }
    out.push({
      type: r.evidence_type, id: rec.id, version:graph.version(rec.id), updated_at:rec.updated_at, content: rec.available ? rec.content : null, speaker: rec.speaker || null, proofSubject:rec.proofSubject,
      timepoint: rec.timepoint || null, source_ref: null, versionChanged:r.checked_version!==graph.version(rec.id),
      session_id: rec.session_id, session_title: rec.session_title, date: rec.session_date || null,
      validity: rec.validity, missing: false, unavailable: !rec.available,
    });
  }
  return out;
}

export function hydrateInsight(row, { withEvidence = true, graph=evidenceGraph(openDb()), valid, batch } = {}) {
  if (!row) return null;
  const evidence = withEvidence ? hydrateEvidenceRows(row,graph,valid,batch) : [];
  const sessions = [...new Set(evidence.map((e) => e.session_id).filter(Boolean))];
  const dates = evidence.map((e) => e.date).filter(Boolean).sort();

  const stale=withEvidence && ["candidate","confirmed"].includes(row.status) &&
    (!evidence.length || evidence.some(e=>e.missing || e.unavailable || (row.status==="confirmed" && e.versionChanged)));
  return {
    id: row.id, scope: row.scope, subject_key: row.subject_key,
    title: row.title, claim: row.claim, implication: row.implication || "",
    status: stale ? "review" : row.status, origin: row.origin || "ai",
    created_at: row.created_at, updated_at: row.updated_at,
    decided_at: row.decided_at || null, decided_by: row.decided_by || null,
    evidence,
    evidence_count: evidence.length,
    unavailable_count: evidence.filter(e=>e.missing || e.unavailable).length,
    source_sessions: sessions.length,
    ...graph.sources(evidence.filter(e=>!e.missing && !e.unavailable).map(e=>e.id)),
    first_seen: dates[0] || null,
    last_seen: dates[dates.length - 1] || null,
    evidence_invalid: evidence.filter((e) => e.missing || (e.validity && e.validity.ok === false)).length,
  };
}

function hydrateList(db,rows) {
  if(!rows.length)return [];
  const graph=evidenceGraph(db);
  const valid=availableEvidence(db,graph);
  const links=db.prepare(`
    SELECT insight_id,evidence_type,evidence_id,checked_version FROM insight_evidence
    WHERE insight_id IN (SELECT value FROM json_each(?)) ORDER BY insight_id,evidence_type,evidence_id
  `).all(JSON.stringify(rows.map(r=>r.id)));
  const refs=new Map();
  for (const link of links) {
    if (!refs.has(link.insight_id)) refs.set(link.insight_id,[]);
    refs.get(link.insight_id).push(link);
  }
  const batch={refs,lookup:evidenceLookup(links,valid),resolve:recordScope(db)};
  return rows.map(r=>hydrateInsight(r,{graph,valid,batch}));
}

export function listInsightsFor(scope, subjectKey, { includeIgnored = false } = {}) {
  const db = openDb();
  const rows = db.prepare(
    "SELECT * FROM insights WHERE scope = ? AND subject_key = ?" + (includeIgnored ? "" : " AND status != 'ignored'")
    + " ORDER BY CASE status WHEN 'confirmed' THEN 0 WHEN 'candidate' THEN 1 ELSE 2 END, updated_at DESC, created_at DESC"
  ).all(scope, String(subjectKey));
  return hydrateList(db,rows);
}

export function insightCountsFor(scope, subjectKey) {
  return insightCounts({ scope, subjectKey });
}

export function insightCounts(filter = {}) {
  const db = openDb();
  const where = [];
  const args = [];
  if (filter.scope) { where.push("scope = ?"); args.push(filter.scope); }
  if (filter.subjectKey) { where.push("subject_key = ?"); args.push(filter.subjectKey); }
  const rows = db.prepare(
    "SELECT "+effectiveInsightStatus+" AS status, COUNT(*) c FROM insights i" + (where.length ? " WHERE " + where.join(" AND ") : "") + " GROUP BY 1"
  ).all(staleInsightJson(db),...args);
  const out = { candidate: 0, confirmed: 0, ignored: 0, review: 0, total: 0 };
  for (const r of rows) { out[r.status] = r.c; out.total += r.c; }
  return out;
}

export function getInsight(id,{verify=false}={}) {
  const db=openDb();
  const row = db.prepare("SELECT * FROM insights WHERE id = ?").get(id);
  if (!row) return null;
  const graph=evidenceGraph(db);
  const insight=hydrateInsight(row,{graph});

  if (verify) for (const e of insight.evidence) {
    if (e.missing || e.unavailable) continue;
    e.source=graph.description(e.id);
    const seconds=new Set(parseTimepoints(e.timepoint)||[]);
    const segments=getParsedTranscript(e.session_id)?.segments || [];
    const starts=new Set(segments.map(s=>s.seconds));
    e.excerpts=([...seconds].every(t=>starts.has(t))?segments:[]).filter(x=>seconds.has(x.seconds))
      .map(({speaker,timecode,text})=>({speaker,timecode,text}));
  }
  return insight;
}

function selectInsights(db,status,limit){
  return db.prepare(
    "SELECT i.*, "+effectiveInsightStatus+" AS live_status FROM insights i WHERE "+(status?"live_status = ?":"live_status != 'ignored'")
    + " ORDER BY CASE live_status WHEN 'confirmed' THEN 0 WHEN 'candidate' THEN 1 ELSE 2 END, updated_at DESC LIMIT ?"
  ).all(staleInsightJson(db),...(status ? [status] : []), limit);
}
export function listAllInsights({ status = "", limit = 200 } = {}) {
  const db=openDb();
  return hydrateList(db,selectInsights(db,status,limit)).filter(i=>!status || i.status===status);
}

export function pickHeroInsight() {
  const db=openDb(),rows=selectInsights(db,"confirmed",200);

  const eligible=i=>i.status==="confirmed" && i.evidence_count && !i.unavailable_count;
  return hydrateList(db,rows.slice(0,1)).find(eligible) || hydrateList(db,rows.slice(1)).find(eligible) || null;
}

function allowedScopes() {
  const views = getComputedViews({ sandbox: false });
  const map = new Map();
  for (const v of views.dept) {
    if (v.subject_key === "_unassigned") continue;
    const c = v.content;
    if (!(c.facts || []).length && !(c.judgments || []).length) continue;
    map.set(scopeKey("dept", v.subject_key), {
      scope: "dept", key: v.subject_key, label: v.subject_label || v.subject_key,
      ids: new Set([...(c.facts || []), ...(c.judgments || [])].map((x) => x.id)),
      facts: c.facts || [], judgments: c.judgments || [],
    });
  }
  for (const v of views.person) {
    const c = v.content;
    if(!c.person&&!c.self)continue;
    if (!(c.facts || []).length && !(c.judgments || []).length) continue;
    map.set(scopeKey("person", v.subject_key), {
      scope: "person", key: v.subject_key, label: v.subject_label || v.subject_key,
      ids: new Set([...(c.facts || []), ...(c.judgments || [])].map((x) => x.id)),
      facts: c.facts || [], judgments: c.judgments || [],
    });
  }
  return map;
}

export function evidenceOptions(scope, subjectKey) {
  const sc = allowedScopes().get(scopeKey(scope, subjectKey));
  if (!sc) return [];
  const all = [
    ...sc.facts.map((x) => ({ ...x, type: "fact" })),
    ...sc.judgments.map((x) => ({ ...x, type: "judgment" })),
  ];
  all.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  return all.slice(0, 80).map((x) => ({
    id: x.id, type: x.type, content: x.content, speaker: x.speaker || null,
    timepoint: x.timepoint || null, date: x.date || null, session_id: x.session_id || null,
  }));
}

function evidenceReady(scope, key, ids) {
  const allowed = allowedScopes().get(scopeKey(scope,key))?.ids;
  return Boolean(allowed && ids.length && ids.every(id=>allowed.has(id)));
}
function linkedIds(id) {
  return openDb().prepare("SELECT evidence_id FROM insight_evidence WHERE insight_id=?").all(id).map(x=>x.evidence_id);
}
function unavailable() {
  return {ok:false,error:"evidence_unavailable",message:"证据缺失、未核实或不属于当前范围。请先核对全部依据，再重新确认洞察。"};
}

function oppositeWording(claim, text) {
  const denied = /(?:没有|并未|从未|尚未|未曾|未|否认)(?:过)?([\p{Script=Han}]{3,})/gu;
  const conflicts = (a,b) => {
    for (const [,words] of a.matchAll(denied)) {
      for (const prefix of ["已经","已","确实","明确","决定","正在"]) {
        const start = b.indexOf(prefix + words.slice(0,4));
        if (start>=0 && !/(?:没有|并未|否认|未|不)$/.test(b.slice(0,start))) return true;
      }
    }
    return false;
  };
  return conflicts(text,claim) || conflicts(claim,text);
}

function checkSupport(row, support) {
  const evidence = hydrateEvidenceRows(row);
  const statement=[row.title,row.claim,row.implication].join("。");
  const issue=uncertainty(statement);
  if (issue) return {ok:false,error:"local_only",message:issue};
  if (wrongPersonalSubject(row,evidence))
    return {ok:false,error:"opposite_evidence",message:"本人表述须绑定同一人物的明确自述，不能把他人情况归给受访者。"};
  if (unsupportedInsight(row,evidence.map(e=>e.content || "")) || evidence.some(e=>oppositeWording(statement,e.content || "")))
    return {ok:false,error:"opposite_evidence",message:"请使用中性标题、依据中的完整陈述和核对建议。新增推断、反向或超范围结论只能留作候选。"};
  if (!support || support.title !== row.title || support.claim !== row.claim ||
      support.implication !== (row.implication || "") || support.updated_at !== row.updated_at ||
      !Array.isArray(support.items) || support.items.length !== evidence.length ||
      evidence.some(e=>!support.items.some(i=>i?.id===e.id && i.version===e.version && i.updated_at===e.updated_at && i.content===e.content && i.direction==="supports")))
    return {ok:false,error:"support_required",message:"请对照当前版本，逐条确认依据支持这项判断。反证、无关或证据不足时请保留待核。"};
  return null;
}

function writeInsight(fn) {
  const db=openDb();
  if(db.isTransaction)return fn(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=fn(db);
    if(result.ok)db.exec("COMMIT");
    return result;
  } finally { if(db.isTransaction)db.exec("ROLLBACK"); }
}

export function createInsight({ scope, key, title, claim, implication = "", evidence = [], origin = "human", status = "candidate", changedBy = UI } = {}) {
  return writeInsight(db=>{
    const titleT = String(title || "").trim();
    const claimT = String(claim || "").trim();
    if (!scope || !key) return { ok: false, error: "scope_required", message: "需要 scope 与 key" };
    if (!titleT || !claimT) return { ok: false, error: "content_required", message: "标题与判断都要填" };
    if (!INSIGHT_STATUS.includes(status)) return { ok: false, error: "bad_status" };
    const evs = [...new Set((evidence || []).map((e) => String(e)).filter(Boolean))];
    const existing = new Set();
    const valid=availableEvidence(db);
    for (const id of evs) {
      const type = id.startsWith("fact_") ? "fact" : id.startsWith("jdg_") ? "judgment" : null;
      if (type && getEvidenceRecord(type, id,valid)) existing.add(id);
    }
    if (!existing.size) return { ok: false, error: "evidence_required", message: "至少选 1 条证据（来自当前范围的事实或判断）" };
    if (!evidenceReady(scope,key,evs)) return unavailable();
    if (status === "confirmed") return {ok:false,error:"support_required",message:"请先建立候选，再逐条核对证据。"};
    const id = newId("ins");
    const t = nowIso();
    db.prepare(`
      INSERT INTO insights(id, scope, subject_key, title, claim, implication, status, origin, created_at, updated_at, decided_at, decided_by)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, scope, String(key), titleT.slice(0, 60), claimT.slice(0, 400), String(implication || "").trim().slice(0, 240),
      status, origin, t, t, status === "candidate" ? null : t, status === "candidate" ? null : changedBy);
    const insEv = db.prepare("INSERT OR IGNORE INTO insight_evidence(insight_id, evidence_type, evidence_id) VALUES(?, ?, ?)");
    for (const eid of existing) insEv.run(id, eid.startsWith("fact_") ? "fact" : "judgment", eid);
    return { ok: true, insight: getInsight(id) };
  });
}

export function updateInsight(id, fields = {}, changedBy = UI) {
  return writeInsight(db=>{
    const before = db.prepare("SELECT * FROM insights WHERE id = ?").get(id);
    if (!before) return { ok: false, error: "not_found" };
    const next = {
      title: fields.title !== undefined ? String(fields.title).trim().slice(0, 60) : before.title,
      claim: fields.claim !== undefined ? String(fields.claim).trim().slice(0, 400) : before.claim,
      implication: fields.implication !== undefined ? String(fields.implication || "").trim().slice(0, 240) : (before.implication || ""),
    };
    if (!next.title || !next.claim) return { ok: false, error: "content_required", message: "标题与判断都不能为空" };
    db.prepare("UPDATE insights SET title = ?, claim = ?, implication = ?, updated_at = ?, status=CASE WHEN status='confirmed' THEN 'review' ELSE status END WHERE id = ?")
      .run(next.title, next.claim, next.implication, nextCheckTime(before.updated_at), id);
    recordVersion({
      entityType: "insight", entityId: id, sessionId: null,
      before: { title: before.title, claim: before.claim, implication: before.implication || "" },
      after: next, changedBy, reason: "编辑洞察",
    });
    return { ok: true, insight: getInsight(id) };
  });
}

export function setInsightStatus(id, status, { changedBy = UI, note = "", support } = {}) {
  if (!INSIGHT_STATUS.includes(status)) return { ok: false, error: "bad_status" };
  return writeInsight(db=>{
    const before = db.prepare("SELECT * FROM insights WHERE id = ?").get(id);
    if (!before) return { ok: false, error: "not_found" };
    if (status !== "ignored" && !evidenceReady(before.scope,before.subject_key,linkedIds(id))) return unavailable();
    if (status === "confirmed") {
      const failure = checkSupport(before,support);
      if (failure) return failure;
      const stamp=db.prepare("UPDATE insight_evidence SET checked_version=? WHERE insight_id=? AND evidence_id=?");
      for (const item of support.items) stamp.run(item.version,id,item.id);
    }
    if (before.status === status) return { ok: true, insight: getInsight(id), noop: true };
    const t = nextCheckTime(before.updated_at);
    db.prepare("UPDATE insights SET status = ?, updated_at = ?, decided_at = ?, decided_by = ? WHERE id = ?")
      .run(status, t, status === "candidate" ? null : t, status === "candidate" ? null : changedBy, id);
    recordVersion({
      entityType: "insight", entityId: id, sessionId: null,
      before: { status: before.status }, after: { status, note: note || "", checked:status==="confirmed" ? support.items.map(({id,version})=>({id,version})) : undefined },
      changedBy, reason: status === "confirmed" ? "确认洞察" : status === "ignored" ? "忽略洞察" : "重新打开洞察",
    });
    return { ok: true, insight: getInsight(id) };
  });
}

export function mergeInsights(sourceId, targetId, changedBy = UI) {
  return writeInsight(db=>{
    const src = db.prepare("SELECT * FROM insights WHERE id = ?").get(sourceId);
    const dst = db.prepare("SELECT * FROM insights WHERE id = ?").get(targetId);
    if (!src || !dst) return { ok: false, error: "not_found", message: "待合并的洞察不存在" };
    if (src.id === dst.id) return { ok: false, error: "same", message: "不能合并到自己" };
    if (src.scope !== dst.scope || src.subject_key !== dst.subject_key) return { ok: false, error: "scope_mismatch", message: "只能合并同一个范围的洞察" };
    if (!evidenceReady(dst.scope,dst.subject_key,[...linkedIds(src.id),...linkedIds(dst.id)])) return unavailable();
    db.prepare("INSERT OR IGNORE INTO insight_evidence(insight_id, evidence_type, evidence_id) SELECT ?, evidence_type, evidence_id FROM insight_evidence WHERE insight_id = ?").run(dst.id, src.id);
    db.prepare("DELETE FROM insight_evidence WHERE insight_id = ?").run(src.id);
    db.prepare("DELETE FROM insights WHERE id = ?").run(src.id);
    db.prepare("UPDATE insights SET updated_at = ?, status=CASE WHEN status='confirmed' THEN 'review' ELSE status END WHERE id = ?").run(nextCheckTime(dst.updated_at), dst.id);
    return { ok: true, insight: getInsight(dst.id) };
  });
}

const sig=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function buildEvidenceInput({selection=null,items=null}={}) {
  const db = openDb(),policy=modelUse(db),space=workspaceId(db);
  const roster=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;
  const scopeStamp=sig([space,roster,policy.revision]);
  const safe=safeForModel(db);
  const {allowed,views}=modelEvidenceGroups(db,x=>safe(x)&&policy.allows(x));
  const scopeMap = new Map();
  const graph=evidenceGraph(db);
  const evidenceById = new Map();
  const scopeDefs = [];
  const addScope = (scope, v) => {
    const c = v.content || {};
    const facts = (c.facts || []).filter(x => allowed.has(x.id));
    const judgments = (c.judgments || []).filter(x => allowed.has(x.id));
    if (!facts.length && !judgments.length) return;
    const key = v.subject_key;
    if (scope === "dept" ? key === "_unassigned" : !c.person&&!c.self) return;
    const label=v.subject_label||key;
    const token=sig([scopeStamp,scope,key,label]);
    if(selection&&!selection.has(token))return;
    for (const f of facts) if (!evidenceById.has(f.id)) evidenceById.set(f.id, { ...f, kind: "fact" });
    for (const j of judgments) if (!evidenceById.has(j.id)) evidenceById.set(j.id, { ...j, kind: "judgment" });
    scopeDefs.push({scope,key,label,token,facts,judgments});
  };
  for (const v of views.dept) addScope("dept", v);
  for (const v of views.person) addScope("person", v);

  const scopes=new Map([...evidenceById.keys()].map(id=>[id,[]]));
  for (const s of scopeDefs) for (const x of [...s.facts,...s.judgments])
    scopes.get(x.id).push(scopeKey(s.scope,s.key));
  const tokenOf = new Map(),materials=[];
  const scopeTokens=new Map(scopeDefs.map(s=>[scopeKey(s.scope,s.key),s.token]));
  let tokenSeq = 0;

  for (const id of graph.representatives(evidenceById.values(),scopes)) {
    const x=evidenceById.get(id);
    const membership=scopes.get(id).map(k=>scopeTokens.get(k)).sort();
    const token=sig([scopeStamp,id,graph.version(id),x.date,x.kind,x.content,x.speaker,x.timepoint,membership]);
    if(items&&!items.has(token))continue;
    materials.push({token,scopes:membership,kind:x.kind,date:x.date,content:x.content,speaker:x.speaker,timepoint:x.timepoint});
    tokenOf.set(id,"E"+String(++tokenSeq).padStart(3,"0"));
  }
  for (const s of scopeDefs) {
    s.facts=s.facts.filter(x=>tokenOf.has(x.id));
    s.judgments=s.judgments.filter(x=>tokenOf.has(x.id));
    s.sessionCount=new Set([...s.facts,...s.judgments].map(x=>x.session_id)).size;
  }
  const evidenceLines = [];
  for (const [id, x] of evidenceById) {
    if (!tokenOf.has(id)) continue;
    evidenceLines.push(`[${tokenOf.get(id)}] (${x.kind==="fact" ? "陈述" : "判断"} · ${x.date || "?"} · ${x.speaker || "未标注"} · ${x.timepoint || "无时间点"}) ${graph.description(id)}${String(x.content || "").replace(/\s+/g, " ").trim()}`);
  }
  const scopeLines = scopeDefs.map((s) => {
    const tokens = [...new Set([...s.facts, ...s.judgments].map((x) => tokenOf.get(x.id)))];
    return `- scope=${s.scope}｜key=${s.key}｜${s.label}（${tokens.length} 条 · ${s.sessionCount} 场）：${tokens.join(" ")}`;
  });
  for (const s of scopeDefs) {
    const tokenToId = new Map();
    for (const x of [...s.facts, ...s.judgments]) tokenToId.set(tokenOf.get(x.id), x.id);
    scopeMap.set(scopeKey(s.scope, s.key), {
      scope: s.scope, key: s.key, label: s.label,
      ids: new Set([...s.facts, ...s.judgments].map((x) => x.id)), tokenToId,
      facts: s.facts, judgments: s.judgments,
    });
  }
  const text = [
    "# 人工核实的访谈记录（判断仍是观点，不等于已证实事件）",
    "",
    "读法：下面先给「证据总库」（每条一个 E 编号，括号内是日期 · 说话人 · 时间点）；再给「范围索引」（每个 scope 可引用哪些 E 编号）。",
    "场次与记录条数不代表独立来源。相同标识、复述与派生判断不能互证，未明确独立时不要推断多方支持。",
    "无时间点的具名事件仅记录业务原件归属，不能据此断言某人说过这句话、当时在场或负有责任。",
    "只能引用该 scope 范围索引里列出的 E 编号。不要把一条证据挪给别的 scope。",
    "",
    "## 证据总库",
    "",
    evidenceLines.join("\n"),
    "",
    "## 范围索引（scope｜key｜标签：可用 E 编号）",
    "",
    scopeLines.join("\n"),
    "",
  ].join("\n");
  const options=scopeDefs.map(({scope,key,label,token,facts,judgments})=>({scope,key,label,token,total:facts.length+judgments.length}));
  const snapshot=sig([scopeStamp,text,options,materials.map(x=>x.token)]);
  return {text,scopeMap,snapshot,materials,options,blockedSessions:policy.blockedSessions};
}

function parseInsightJson(text) {
  let s = String(text || "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { const v = JSON.parse(s); return Array.isArray(v) ? { insights: v } : v; } catch {   }
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try { const v = JSON.parse(s.slice(a, b + 1)); return Array.isArray(v) ? { insights: v } : v; } catch {   }
  }
  return null;
}

function validateGenerated(payload, scopeMap) {
  const accepted = [], rejected = [];
  const raw = Array.isArray(payload) ? payload : (payload && (payload.insights || payload.items || payload.data)) || [];
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== "object") { rejected.push({ reason: "not_object" }); continue; }
    const scope = String(x.scope || "").trim();
    const key = String(x.key ?? x.subject_key ?? "").trim();
    const sc = scopeMap.get(scopeKey(scope, key));
    if (!sc) { rejected.push({ reason: "unknown_scope", scope, key }); continue; }
    const rawEv = Array.isArray(x.evidence) ? x.evidence : (typeof x.evidence === "string" ? [x.evidence] : []);
    const ev = rawEv.map((e) => {
      let id = (e && typeof e === "object") ? String(e.id || e.evidence_id || "").trim()
        : String(e || "").trim().replace(/^[\[\(（]+|[\]\)）]+$/g, "");
      return /^E\d+$/i.test(id) ? sc.tokenToId?.get(id.toUpperCase()) || "" : "";
    }).filter((id) => id && sc.ids.has(id));
    const uniq = [...new Set(ev)];
    if (!uniq.length || uniq.length>4 || uniq.length !== rawEv.length) { rejected.push({ reason: "evidence_invalid", scope, key, title: x.title }); continue; }
    const title = String(x.title || "").trim().replace(/\s+/g, " ").slice(0, 40);
    const claim = String(x.claim || x.statement || "").trim().replace(/\s+/g, " ").slice(0, 400);
    const implication = String(x.implication || x.suggestion || "").trim().replace(/\s+/g, " ").slice(0, 240);
    if (title.length < 2 || claim.length < 4) { rejected.push({ reason: "content_too_short", scope, key }); continue; }
    accepted.push({ scope, key, title, claim, implication, evidence: uniq });
  }
  return { accepted, rejected };
}

function isDuplicate(scope, key, title, claim, existing) {
  const nt = normalizeText(title), nc = normalizeText(claim);
  for (const e of existing) {
    if (normalizeText(e.title) === nt) return true;
    if (similarity(e.claim, claim) >= 0.82 && similarity(e.title, title) >= 0.55) return true;
    if (nc && normalizeText(e.claim) === nc) return true;
  }
  return false;
}

function insertGeneratedBatch(accepted) {
  const db = openDb();
  const summary = { created: 0, duplicates: 0, rejected: 0, ids: [] };
  const existingByScope = new Map();
  for (const a of accepted) {
    const sk = scopeKey(a.scope, a.key);
    if (!existingByScope.has(sk)) existingByScope.set(sk, listInsightsFor(a.scope, a.key, { includeIgnored: true }));
    const existing = existingByScope.get(sk);
    if (isDuplicate(a.scope, a.key, a.title, a.claim, existing)) { summary.duplicates++; continue; }
    const res = createInsight({
      scope: a.scope, key: a.key, title: a.title, claim: a.claim, implication: a.implication,
      evidence: a.evidence, origin: "ai", status: "candidate", changedBy: "系统（洞察候选）",
    });
    if (!res.ok) { summary.rejected++; continue; }
    summary.created++;
    summary.ids.push(res.insight.id);
    existing.push(res.insight);
  }
  return summary;
}

const {insightOptions,insightMaterials,previewInsights,claimInsightConsent,checkInsightPlan}=insightConsent(buildEvidenceInput);
export {insightOptions,insightMaterials,previewInsights};

export function startInsightGeneration(input={}) {
  const active = getActiveJob({ kind: "insight_generation" });
  if (active) return {ok:false,status:409,error:"already_running",message:"已有洞察生成任务，请在完成后重新核对。"};
  let grant;
  {
    const checked=claimInsightConsent(input);
    if(!checked.ok)return checked;
    grant=checked.grant;
    const st = getAgyStatus(getConfig());
    if (!st.configured) return { ok: false, error: "agy_not_configured", message: st.message, agy: st };
  }
  const job = startJob("insight_generation", { stage: "snapshot", stageLabel: "汇集已核实的证据" });
  setTimeout(() => { runInsightGeneration(job.id, {grant}).catch((e) => finishJob(job.id, { ok: false, error: String(e.message || e) })); }, 20);
  return { ok: true, jobId: job.id };
}

async function runInsightGeneration(jobId, {grant}) {
  const cfg = ensureDataDirs(getConfig());
  const directory = path.join(cfg.filesDir, "insights");
  fs.mkdirSync(directory, { recursive: true,mode:0o700 });
  const startedAt = Date.now();
  const inputPath = path.join(directory, `input-${jobId}.md`);
  const outputPath = path.join(directory, `output-${jobId}.json`);
  const promptPath = path.join(directory, `prompt-${jobId}.md`);
  const logFile = path.join(cfg.logsDir, `insight-${jobId}.log`);
  try {
    updateJob(jobId, "snapshot", "汇集已核实的证据");
    const plan=checkInsightPlan(grant);
    if(!plan.ok){
      finishJob(jobId,{ok:false,error:plan.message});
      return plan;
    }
    const {text,scopeMap,snapshot}=plan.data;
    if (!scopeMap.size) {
      const message = "暂无已核实的证据。请在访谈记录的「事实与判断」中核实条目后再生成。";
      finishJob(jobId, { ok:false, error:message });
      return { ok:false, error:"no_reviewed_evidence", message };
    }
    let archives={};
    let payload = null;
    let modelResolved = null;
    {
      updateJob(jobId, "thinking", "本地 agy 正在归纳洞察（可能要 1–4 分钟）");
      const result=await runModelTask({
        kind:"insights",sourceText:text,archives:{inputPath,outputPath,promptPath,logFile},
        renderPrompt:paths=>renderInsightPrompt(plan.template,paths),
        beforeDispatch:()=>checkInsightPlan(grant).ok===true
      });
      archives=result;
      if (!result.ok) {
        finishJob(jobId, { ok: false, error: result.error + ": " + (result.message || "") });
        return { ok: false, error: result.error, message: result.message };
      }
      modelResolved = result.resolved?.label || result.resolved?.model || null;
      payload = parseInsightJson(result.output);
      if (!payload || !Array.isArray(payload.insights)) {
        finishJob(jobId, { ok: false, error: "输出不是合法 JSON", result: { output_path: outputPath } });
        return { ok: false, error: "bad_json" };
      }
      updateJob(jobId, "validating", "校验证据、去重");
    }

    const { accepted, rejected } = validateGenerated(payload, scopeMap);
    const saved=writeInsight(()=>{
      const next=checkInsightPlan(grant,{started:true});
      if(!next.ok)return {ok:false};
      const current=next.data;
      if(current.text!==text || current.snapshot!==snapshot)return {ok:false};
      return {ok:true,summary:insertGeneratedBatch(accepted)};
    });
    if (!saved.ok) {
      const message = "核实记录已变化，本次未写入候选。请重新生成。";
      finishJob(jobId, { ok: false, error: message });
      return { ok:false, error:"stale_evidence", message };
    }
    const {summary}=saved;
    summary.generated = accepted.length;
    summary.rejected = (summary.rejected || 0) + rejected.length;
    summary.rejectedReasons = rejected.slice(0,10).map(({reason})=>({reason}));
    summary.duration_ms = Date.now() - startedAt;
    summary.model = modelResolved;
    summary.input_path = archives.inputPath||null;
    summary.output_path = archives.outputPath||null;
    summary.prompt_path = archives.promptPath||null;
    finishJob(jobId, { ok: true, result: summary });
    return { ok: true, jobId, result: summary };
  } catch (e) {
    finishJob(jobId, { ok: false, error: String(e.message || e) });
    throw e;
  }
}

export function getInsightGenerationJob(jobId) { return getJob(jobId); }
