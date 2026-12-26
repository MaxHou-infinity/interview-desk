import {sameBasis,sameError,sameStale,mergePlan,archiveEmptyPerson} from "./same-person.js";
import { openDb, newId, nowIso, workspaceId } from "./db.js";
import {currentSpeakers,assignmentHash} from "./speaker-assignment.js";
import {materialSnapshot,materialStatus,readWithMaterials} from "./analysis-materials.js";
import {primarySpeaker} from "./speaker-match.js";
import { parseFactsAndJudgments } from "./parse-facts.js";

let _recomputeRollups = null;

export function registerRollupRecompute(fn) {
  _recomputeRollups = fn;
}

function recompute() {
  if (_recomputeRollups) _recomputeRollups();
}

const GENERIC_SPEAKERS = new Set(["对方", "他", "她", "他们", "她们", "未标注说话人"]);
export const SELF_PRIMARY = new Set(["访谈人", "访谈者", "你"]);

export function isSelfLabel(label) {
  const s = cleanLabel(label);
  if (!s) return false;
  if (SELF_PRIMARY.has(s)) return true;
  const m = s.match(/^(.+?)\s*[（(]\s*([^）)]*)\s*[）)]\s*$/);
  if (!m) return false;
  if (SELF_PRIMARY.has(m[1].trim())) return true;
  const alias = m[2].trim();

  if (SELF_PRIMARY.has(alias)) return true;
  if (alias.length <= 12 && SELF_PRIMARY.has(alias.split(/[、，,;；/]/)[0].trim())) return true;
  return false;
}

export function splitLabelParts(label) {
  const s = cleanLabel(label);
  const m = s.match(/^(.+?)\s*[（(]\s*([^）)]*)\s*[）)]\s*$/);
  if (!m) return [];
  return [m[1].trim(), m[2].trim()].filter(Boolean);
}

export function speakerSessionsForNames(db,names,personId=null){
  const wanted=new Set((names||[]).map(cleanLabel).filter(Boolean)),ids=new Set();
  if(!wanted.size)return [];
  const owner=db.prepare("SELECT person_id FROM speaker_owners WHERE session_id=? AND label=?");
  for(const s of currentSpeakers(db)){
    if(s.mixed||!wanted.has(s.label)||!eligibleLabel(s.label))continue;
    const bound=owner.get(s.id,s.label);
    if(bound&&bound.person_id!==personId)continue;
    ids.add(s.id);
  }
  return [...ids];
}

function cleanLabel(label) {
  return String(label ?? "").trim();
}

export function resolvePersonForLabel(label, sessionId = null) {
  const name = cleanLabel(label);
  if (!name || GENERIC_SPEAKERS.has(name)) return { person: null, via: null, ambiguous: false };
  if (isSelfLabel(name)) return { person: null, via: "self", ambiguous: false };
  const db = openDb();
  const uncertain={ person:null, via:null, ambiguous:true };
  if(sessionId){
    const saved=db.prepare("SELECT person_id FROM speaker_owners WHERE session_id=? AND label=?").get(sessionId,name);
    if(saved){
      const person=saved.person_id && db.prepare("SELECT * FROM people WHERE id=?").get(saved.person_id);
      return person ? {person,via:"historical",ambiguous:false} : uncertain;
    }
  }
  const byName = db.prepare("SELECT * FROM people WHERE name = ?").all(name);
  const aliasIds = [...new Set(
    db.prepare("SELECT person_id FROM person_aliases WHERE alias = ?").all(name).map((r) => r.person_id)
  )];
  if (byName.length>1 || (byName.length && aliasIds.some(id=>id!==byName[0].id)))return uncertain;
  if (byName.length === 1) return { person: byName[0], via: "name", ambiguous: false };
  if (aliasIds.length === 1) {
    const p = db.prepare("SELECT * FROM people WHERE id = ?").get(aliasIds[0]);
    if (p) return { person: p, via: "confirmed_alias", ambiguous: false };
  }
  if (aliasIds.length > 1) return { person: null, via: null, ambiguous: true };

  const candidates = new Map();
  for (const part of splitLabelParts(name)) {
    if (GENERIC_SPEAKERS.has(part) || isSelfLabel(part)) continue;
    for(const p of db.prepare("SELECT * FROM people WHERE name = ?").all(part))candidates.set(p.id,p);
  }
  if(candidates.size>1)return uncertain;
  if(candidates.size===1)return {person:candidates.values().next().value, via:"name_in_label", ambiguous:false};
  return { person: null, via: null, ambiguous: false };
}

export function resolveSpeakerKey(speaker) {
  if (!speaker) return "未标注说话人";
  if (isSelfLabel(speaker)) return "访谈人";
  const r = resolvePersonForLabel(speaker);
  if (r.person) return r.person.name;
  return speaker;
}

export const CONFIRMED_LINK_ROLE = "confirmed_same_person";

export function linkSessionPerson(sessionId, personId, role = null) {
  const db = openDb();
  const existing = db.prepare(
    "SELECT session_id, role FROM session_people WHERE session_id = ? AND person_id = ?"
  ).get(sessionId, personId);
  if (existing) {

    const confirmed = existing.role === CONFIRMED_LINK_ROLE;
    if (role && !(confirmed && role !== CONFIRMED_LINK_ROLE)) {
      db.prepare("UPDATE session_people SET role = ? WHERE session_id = ? AND person_id = ?")
        .run(role, sessionId, personId);
    }
    return { ok: true, created: false, keptConfirmed: confirmed };
  }
  db.prepare("INSERT INTO session_people(session_id, person_id, role) VALUES(?, ?, ?)")
    .run(sessionId, personId, role);
  return { ok: true, created: true };
}

export function findExactUniquePerson(name) {
  if (!name) return null;
  const rows = openDb().prepare("SELECT * FROM people WHERE name = ?").all(name);
  return rows.length === 1 ? rows[0] : null;
}

function parsePayload(row) {
  try { return JSON.parse(row.payload_json) || {}; } catch { return {}; }
}

export function listRosterPeople() {
  return openDb().prepare(
    "SELECT id, employee_id, name, dept_l1, dept_l2, roster_active FROM people WHERE from_roster = 1 AND roster_active = 1 ORDER BY name, employee_id"
  ).all();
}

function isRosterPerson(p) {
  return Boolean(p) && Number(p.from_roster) === 1 && (p.roster_active == null || Number(p.roster_active) === 1);
}

function suggestionsForPending(payload) {
  const db=openDb();
  const names=Array.isArray(payload.names)?payload.names:[];
  const suggested=Array.isArray(payload.suggestedNames)?payload.suggestedNames:[];
  const out=new Set(suggested.filter(n=>typeof n==="string"&&!names.includes(n)));
  return [...out].map((name) => {
    const hits = db.prepare("SELECT id, name, dept_l1, dept_l2 FROM people WHERE name = ? AND from_roster = 1 AND (roster_active IS NULL OR roster_active = 1)").all(name);
    return {
      name,
      rosterPersonId: hits.length === 1 ? hits[0].id : null,
      rosterMatches: hits.length,
      dept_l1: hits.length === 1 ? (hits[0].dept_l1 || null) : null,
      dept_l2: hits.length === 1 ? (hits[0].dept_l2 || null) : null,
    };
  });
}

export function listPending() {
  return openDb().prepare("SELECT * FROM pending_confirmations ORDER BY created_at DESC").all().map((row) => {
    const payload = parsePayload(row);
    if (row.type !== "same_person") return { ...row, payload };
    return { ...row, payload, suggestions: suggestionsForPending(payload) };
  });
}

export function createPendingSamePerson({names,evidence=[],sessionIds=[],reason=null,suggestedNames=[]}={}){
  if(!Array.isArray(names)||!Array.isArray(sessionIds)||sessionIds.length>1)return null;
  const words=input=>Array.isArray(input)?[...new Set(input.filter(n=>typeof n==="string"&&n.trim()&&n.length<=80).map(n=>n.trim()))]:[];
  const clean=words(names),sid=sessionIds[0];
  if(clean.length<2||clean.length>24||sessionIds.length&&(!sid||typeof sid!=="string"))return null;
  const db=openDb();
  const sources=sid?currentSpeakers(db,{sessionId:sid}):[];
  const basis=sameBasis(sid,clean,sources);
  if(sid&&!basis)return null;
  if(basis){
    const prior=db.prepare(`SELECT p.* FROM same_person_hints h JOIN pending_confirmations p ON p.id=h.pending_id
      WHERE h.basis=? AND p.type='same_person' ORDER BY p.rowid DESC LIMIT 1`).get(basis);
    if(prior)return {...prior,duplicate:true};
  }
  const id=newId("pc");
  const raw=JSON.stringify({names:clean,evidence:Array.isArray(evidence)?evidence:[],sessionIds,reason,
    suggestedNames:words(suggestedNames),...(basis?{analysisId:sources[0].analysisId,analysisVersion:sources[0].analysisVersion}:{})});
  db.prepare("INSERT INTO pending_confirmations(id,type,payload_json,status,created_at) VALUES(?,'same_person',?,'pending',?)")
    .run(id,raw,nowIso());
  if(basis)db.prepare("INSERT INTO same_person_hints(pending_id,session_id,analysis_id,basis,seal) VALUES(?,?,?,?,?)")
    .run(id,sid,sources[0].analysisId,basis,assignmentHash([id,raw]));
  return db.prepare("SELECT * FROM pending_confirmations WHERE id=?").get(id);
}

function adoptedHints(db,sessionId,sources){
  if(!sources.length)return;
  const md=db.prepare("SELECT content_md FROM analyses WHERE id=? AND session_id=? AND status='committed'")
    .get(sources[0].analysisId,sessionId)?.content_md;
  if(!md)return;
  for(const names of detectSamePersonGroups(md)){
    if(!sources.some(s=>!s.mixed&&names.includes(s.label)&&eligibleLabel(s.label)&&!assignedSpeaker(db,s)))continue;
    createPendingSamePerson({names,sessionIds:[sessionId],reason:"analysis_same_person_hint",
      evidence:[{sessionId,kind:"analysis_mention",excerpt:"当前分析稿提示写法可能相关，仍需对照原场。"}],
      suggestedNames:habitualSuggestionsForGroup(md,names)});
  }
}

export function associateExactRosterPeople(sessionId, names, { role = null } = {}) {
  const db = openDb();
  const actual=new Map(currentSpeakers(db,{sessionId}).filter(s=>!s.mixed).map(s=>[s.label,s]));
  const linked = [];
  const ambiguous = [];
  const skipped = [];
  const seen = new Set();
  for (const raw of names || []) {
    const name = cleanLabel(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    if (!actual.has(name)||!eligibleLabel(name)) {
      skipped.push(name);
      continue;
    }
    const r = resolvePersonForLabel(name,sessionId);
    if (r.person && r.via==="name" && isRosterPerson(r.person)&&r.person.employee_id?.trim()
      && !speakerConflict(db,actual.get(name),r.person)) {
      const existing=db.prepare("SELECT 1 FROM session_people WHERE session_id=? AND person_id=?").get(sessionId,r.person.id);
      const res = existing?{created:false}:linkSessionPerson(sessionId, r.person.id, role||"speaker_exact");
      linked.push({
        name,
        personId: r.person.id,
        personName: r.person.name,
        via: r.via,
        created: res.created,
        dept_l1: r.person.dept_l1 || null,
        dept_l2: r.person.dept_l2 || null,
        deptLinked: Boolean(r.person.dept_l1),
      });
    } else if (r.ambiguous) {
      ambiguous.push(name);
      createPendingSpeakerAssign({label:name,sessionIds:[sessionId]});
    }
  }
  return { linked, ambiguous, skipped };
}

export function sessionSpeakerLabels(sessionId) {
  if(typeof sessionId!=="string"||!sessionId)return [];
  return currentSpeakers(openDb(),{sessionId}).filter(s=>!s.mixed&&eligibleLabel(s.label)).map(s=>s.label);
}

export function relinkSessionsToRoster({ sessionIds = null } = {}) {
  const db = openDb();
  const sessions = sessionIds
    ? sessionIds.map((id) => ({ id }))
    : db.prepare("SELECT id FROM sessions WHERE temporary_view = 0").all();
  const summary = { sessionsChecked: 0, linksCreated: 0, linked: [] };
  for (const s of sessions) {
    summary.sessionsChecked += 1;
    const labels = sessionSpeakerLabels(s.id);
    if (!labels.length) continue;
    const res = associateExactRosterPeople(s.id, labels);
    for (const l of res.linked) {
      if (l.created) {
        summary.linksCreated += 1;
        summary.linked.push({ sessionId: s.id, label: l.name, personName: l.personName, via: l.via });
      }
    }
  }
  return summary;
}

const SPEAKER_DERIVED_ROLES = new Set(["speaker_exact", "speaker_confirmed_alias", "speaker_name_in_label", "speaker_edited"]);

export function pruneUnsupportedSpeakerLinks(sessionId) {
  const db = openDb();
  const supported = new Set();
  for (const label of sessionSpeakerLabels(sessionId)) {
    const r = resolvePersonForLabel(label,sessionId);
    if (r.person) supported.add(r.person.id);
  }
  const links = db.prepare("SELECT person_id, role FROM session_people WHERE session_id = ?").all(sessionId);
  let removed = 0;
  for (const l of links) {
    if (!SPEAKER_DERIVED_ROLES.has(l.role || "")) continue;
    if (supported.has(l.person_id)) continue;
    db.prepare("DELETE FROM session_people WHERE session_id = ? AND person_id = ?").run(sessionId, l.person_id);
    removed += 1;
  }
  return removed;
}

export function linkSessionForEditedSpeaker(sessionId, speaker) {
  const label = cleanLabel(speaker);
  if (!sessionId) return { linked: false, reason: "empty" };
  if (!label) {

    const sess = openDb().prepare("SELECT temporary_view FROM sessions WHERE id = ?").get(sessionId);
    if (!sess || Number(sess.temporary_view) === 1) return { linked: false, reason: "empty" };
    const removedEmpty = pruneUnsupportedSpeakerLinks(sessionId);
    recompute();
    return { linked: false, reason: "empty", removedUnsupportedLinks: removedEmpty };
  }
  const session = openDb().prepare("SELECT id, temporary_view FROM sessions WHERE id = ?").get(sessionId);
  if (!session) return { linked: false, reason: "session_not_found" };
  if (Number(session.temporary_view) === 1) return { linked: false, reason: "temporary_view" };
  const r = resolvePersonForLabel(label,sessionId);

  const res = r.person
    ? associateExactRosterPeople(sessionId, [label], { role: "speaker_edited" })
    : { linked: [] };
  const removed = pruneUnsupportedSpeakerLinks(sessionId);
  recompute();
  return {
    linked: res.linked.length > 0,
    created: res.linked.some((l) => l.created),
    removedUnsupportedLinks: removed,
    reason: r.person ? null : (r.ambiguous ? "ambiguous" : "no_match"),
    personName: r.person ? r.person.name : null,
    via: r.via,
    dept_l1: r.person ? (r.person.dept_l1 || null) : null,
  };
}

const NAME_STOP = /说的|判断|发生|同一个人|同一人|下面|按|习惯|如下|上述|他们|她们|这些人|写法|音译|转写|统一|可能|是否|待确认|确认|合并|指标|目标|部门|问题|方案|流程|管理|成本|预算|订单|物料|增长|授权|战略|绩效|招聘|晋升|薪酬|沟通|业务|组织|人员|建议|关注|评估|分数|维度|事实|原文|对话|会议|项目|客户|供应商|系统|数据|记录|时间|负责|接口|一线|核心|决策|老板|同事|员工|团队|公司|市场|产品|研发|财务|采购|销售|品牌|营销|测试|设计|品质|质量|交付|库存|计划|执行|结果|原因|风险|机会|优势|短板|能力|心态|动机|性格|状态|定位|角色|边界|原则|标准|规则|制度|机制|预期|期望|反馈|意见|结论|依据|背景|现状|方向|重点|难点|痛点|分歧|争议|冲突|共识|行动|动作|跟进|推进|落地|复盘|改进|提升|优化|调整|变化|趋势|表现|行为|态度|情绪|感受|看法|观点|立场|诉求|需求|资源|支持|协作|配合|分工|职责|权责|汇报|决策者|负责人|管理层|高管|总经理|总监|经理|主管|专员|助理|合伙人|开支|运作|编制|替补|画像|台账|排期|规范|测算|底稿|分工|现状/;

function looksLikeNameToken(tok) {
  const t = String(tok || "").trim();
  if (!t || t.length > 20) return false;
  if (/^[\d\s.,，%％亿万千百]+$/.test(t)) return false;
  if (/[（）()「」『』“”"'：:；;。，,！!？?\[\]【】<>《》=+*#]/.test(t)) return false;
  if (NAME_STOP.test(t)) return false;
  if (/^[A-Za-z][A-Za-z0-9.'’\- ]*$/.test(t)) return t.replace(/\s/g, "").length >= 2;
  if (/^[\u4e00-\u9fff·]{1,8}$/.test(t)) return true;
  return false;
}

function cleanToken(x) {
  return String(x || "")
    .replace(/[*_\x60「」『』“”"'《》【】\[\]]/g, "")
    .replace(/^(?:转写里(?:的|有)?|原文(?:里|中)?|把|将)\s*/, "")
    .trim();
}

function splitList(chunk) {
  return String(chunk || "")
    .split(/\s*[\/／、,，]\s*|\s+(?:和|与|及|或)\s+/)
    .map(cleanToken)
    .filter(Boolean);
}

function groupKey(names) {
  return names.map((n) => n.toLowerCase()).slice().sort().join("\u0001");
}

export function detectSamePersonGroups(contentMd) {
  const text = String(contentMd || "");
  const groups = [];
  const seen = new Set();
  const patterns = [
    /([^\n。；;]{2,400}?)\s*是同一个人/g,
    /([^\n。；;]{2,400}?)\s*为同一人/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(text))) {
      let chunk = m[1];
      chunk = chunk.replace(/^转写里\s*/, "");

      chunk = chunk.replace(/[（(][^）)]*[）)]/g, " ").replace(/[—–-]+\s*(?:是否|疑似|可能|待确认|不确定是否|不确定|高度疑似)?\s*$/, "").replace(/`/g, "");
      const names = chunk
        .split(/\s*[\/／、,，]\s*|\s+(?:和|与|及|或)\s+/)
        .map((x) => x.replace(/[「」""'‘’《》]/g, "").trim())
        .map((x) => x.replace(/^(?:转写里|把|将)\s*/, "").trim())
        .map((x) => x.replace(/^\s*(?:[-*+•]|\d+[.、)])\s*/, "").trim())
        .filter((x) => x && x.length >= 1 && x.length <= 40)
        .filter((x) => !/^(?:下面|按|习惯|写|如下|上述|他们|她们|这些人)/.test(x))
        .filter((x) => !/说的|判断|发生|同一个人|为同一人/.test(x))
        .filter((x) => looksLikeNameToken(x));
      const uniq = [...new Set(names)];
      if (uniq.length < 2) continue;
      const key = uniq.slice().sort().join("\u0001");
      if (seen.has(key)) continue;
      seen.add(key);
      groups.push(uniq);
    }
  }
  for (const g of detectTranscriptionVariantGroups(text)) {
    const k = groupKey(g.names);
    if (groups.some((x) => groupKey(x) === k)) continue;

    if (groups.some((x) => g.names.every((n) => x.includes(n)))) continue;
    groups.push(g.names);
  }
  return groups;
}

export function detectTranscriptionVariantGroups(contentMd) {
  const text = String(contentMd || "");
  const out = [];
  const push = (names, kind) => {
    const uniq = [...new Set(names)];
    if (uniq.length < 2) return;
    if (!uniq.every(looksLikeNameToken)) return;
    const key = uniq.slice().sort().join("|");
    if (out.some((x) => x.names.slice().sort().join("|") === key)) return;
    out.push({ names: uniq, kind });
  };

  const bracketed = /(?:不同音译|音译不同|多种音译|不同写法|不同拼写|不同译名|不同转写|转写不同|拼写不一)\s*(?:的)?\s*(?:写法|形式|版本)?\s*[（(]\s*([^（）()\n]{2,120}?)\s*[)）]/g;
  let m;
  while ((m = bracketed.exec(text))) push(splitList(m[1]), "variant_bracketed");

  const unified = /转写里的\s*([^\s，。；;：:、「」『』“”（）()\n\/／]+(?:\s*[\/／]\s*[^\s，。；;：:、「」『』“”（）()\n\/／]+)+)/g;
  const occ = [];
  while ((m = unified.exec(text))) {
    const endIdx = m.index + m[0].length;
    const nextCh = text[endIdx] ?? "";
    const bounded = nextCh === "" || /[\s，。；;：:、！!？?「」『』“”"'（）()\[\]【】《》—…]/.test(nextCh);
    const toks = m[1].split(/\s*[\/／]\s*/).map(cleanToken).filter(Boolean);
    if (toks.length < 2) continue;
    occ.push({ toks, bounded });
  }
  const byLead = new Map();
  for (const o of occ) {
    const lead = o.toks.slice(0, -1).join("\u0001").toLowerCase();
    if (!byLead.has(lead)) byLead.set(lead, []);
    byLead.get(lead).push(o);
  }
  for (const list of byLead.values()) {
    const boundedOnes = list.filter((o) => o.bounded);
    let names;
    if (boundedOnes.length && list.length === 1) {
      names = boundedOnes[0].toks;
    } else if (boundedOnes.length && boundedOnes.every((o) => o.toks[o.toks.length - 1] === boundedOnes[0].toks[o.toks.length - 1])
        && list.every((o) => o.toks[o.toks.length - 1].startsWith(boundedOnes[0].toks[o.toks.length - 1]))) {

      names = boundedOnes[0].toks;
    } else {
      const tails = list.map((o) => o.toks[o.toks.length - 1]);
      let lcp = tails[0];
      for (const t of tails.slice(1)) {
        let i = 0;
        while (i < lcp.length && i < t.length && lcp[i] === t[i]) i++;
        lcp = lcp.slice(0, i);
      }
      const allLatin = tails.every((t) => /^[A-Za-z]/.test(t));
      if (list.length < 2 && !allLatin) continue;
      if (allLatin && list.length < 2) {
        const lm = tails[0].match(/^[A-Za-z][A-Za-z0-9.'’\-]*/);
        lcp = lm ? lm[0] : "";
      }
      if (!lcp) continue;
      names = [...list[0].toks.slice(0, -1), lcp];
    }
    push(names, "variant_unified_form");
  }

  const cued = /(?:不同音译|不同写法|不同拼写|不同译名|不同转写写法|写法不一)\s*[：:]\s*([^\n。；;]{2,120})/g;
  while ((m = cued.exec(text))) {
    const chunk = m[1].replace(/[（(].*$/, "").replace(/(?:可能|待确认|确认前|请).*$/, "");
    push(splitList(chunk), "variant_cued");
  }

  const maybe = /([^\n。；;：:]{2,100}?)\s*(?:可能|疑似|或许|也许)(?:是|为)?\s*同一(?:个)?人/g;
  while ((m = maybe.exec(text))) {
    const chunk = m[1].replace(/^.*(?:转写里(?:的|有)?)\s*/, "");
    if (!/[\/／、]/.test(chunk)) continue;
    push(splitList(chunk), "variant_maybe_same");
  }

  const boldList = /[*][*]\s*([^*\n]{4,400}?)\s*[*][*]/g;
  while ((m = boldList.exec(text))) {
    const inner = m[1].replace(/[（(][^）)]*[）)]/g, " ").replace(/`/g, "");
    if (!/[\/／]/.test(inner)) continue;
    const start = m.index + m[0].length;
    const nl = text.indexOf("\n", start);
    const after = text.slice(start, nl < 0 ? text.length : nl);
    if (!/(同一人|同一核心|疑似|待确认|不同写法|不同转写|多种写法|音译|转写)/.test(after)) continue;
    const parts = inner.split(/\s*[\/／]\s{0,}/).map((x) => x.replace(/^\s*(?:[-*+•]|\d+[.、)])\s{0,}/, "").trim()).filter(Boolean);
    push(parts, "variant_bold_list");
  }

  for (const line of text.split(/\r?\n/)) {
    const clue = line.search(/(?:同一人|同一核心|不同写法|不同转写|多种写法)/);
    if (clue < 0) continue;
    const head = line.slice(0, clue).replace(/[（(][^）)]*[）)]/g, " ");

    const m = head.match(/^(.*?)[：:，,]\s*((?:是否|是不是|全部|可能|疑似|不确定|大概|也许|高度疑似|看起来|应为|指向|为|是|系|属于|指|都|均)\s*)+$/);
    const raw = m ? m[1] : head;

    if (!/[\x60A-Za-z]/.test(raw)) continue;
    const seg = raw.replace(/^\s{0,}(?:[-*+•]|\d+[.、)])\s{0,}/, "");
    push(splitList(seg), "variant_clue_line");
  }

  const merged = [];
  for (const g of out) {
    merged.push({ names: [...g.names], kinds: [g.kind] });
  }
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < merged.length; i++) {
      for (let j = i + 1; j < merged.length; j++) {
        if (merged[i].names.some((n) => merged[j].names.includes(n))) {
          merged[i].names = [...new Set([...merged[i].names, ...merged[j].names])];
          merged[i].kinds = [...new Set([...merged[i].kinds, ...merged[j].kinds])];
          merged.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return merged.map((g) => ({ names: g.names, kind: g.kinds.join("+") }));
}

export function detectHabitualWritings(contentMd) {
  const text = String(contentMd || "");
  const out = [];
  const add = (raw, index) => {
    const name = cleanToken(raw).replace(/[。.]$/, "").trim();
    if (!name || /[\/／]/.test(name) || /^转写里/.test(name)) return;
    if (!looksLikeNameToken(name)) return;
    if (out.some((o) => o.name === name && o.index === index)) return;
    out.push({ name, index });
  };
  const NAME = "([A-Za-z][A-Za-z0-9.'’\\-]*|[\\u4e00-\\u9fff·]{1,8})";
  const OPEN = "[「『“\"']?";
  const CLOSE = "[」』”\"']?";
  const habit = new RegExp(
    "(?:下面|下文|以下|后文|本文)?\\s*(?:按|依照|依)\\s*(?:你|您)?\\s*(?:的)?\\s*习惯\\s*(?:的)?\\s*(?:写法|称呼)?\\s*(?:写作|写成|写为|写做|写|称为|称作|叫做|叫)\\s*"
      + OPEN + "\\s*" + NAME + "\\s*" + CLOSE,
    "g"
  );
  let m;
  while ((m = habit.exec(text))) add(m[1], m.index);
  const unifiedQuoted = /统一\s*(?:写作|写成|写为|称为|称作)\s*[「『“"']\s*([^「」『』“”"'\n]{1,30}?)\s*[」』”"']/g;
  while ((m = unifiedQuoted.exec(text))) add(m[1], m.index);
  const unifiedBare = new RegExp("统一\\s*(?:写作|写成|写为|称为|称作)\\s*" + NAME + "(?![A-Za-z0-9\\/／])", "g");
  while ((m = unifiedBare.exec(text))) add(m[1], m.index);
  return out;
}

function sentenceAround(text, index) {
  let start = index;
  while (start > 0 && !/[。！？\n]/.test(text[start - 1])) start--;
  let end = index;
  while (end < text.length && !/[。！？\n]/.test(text[end])) end++;
  return { text: text.slice(start, end), start };
}

export function habitualSuggestionsForGroup(contentMd, names) {
  const text = String(contentMd || "");
  const out = [];
  for (const h of detectHabitualWritings(text)) {
    if (names.includes(h.name)) continue;
    const sent = sentenceAround(text, h.index);
    let related = names.some((n) => sent.text.includes(n));
    if (!related && sent.start > 0) {
      const prev = sentenceAround(text, sent.start - 1);
      related = names.some((n) => prev.text.includes(n));
    }
    if (related && !out.includes(h.name)) out.push(h.name);
  }
  return out;
}

export function afterAnalysisPeoplePipeline(sessionId, contentMd) {
  const parsed = parseFactsAndJudgments(contentMd);
  const speakers = new Set();
  for (const f of parsed.facts) if (f.speaker) speakers.add(f.speaker);
  for (const j of parsed.judgments) if (j.speaker) speakers.add(j.speaker);

  const sameGroups = detectSamePersonGroups(contentMd);
  const variantGroups = detectTranscriptionVariantGroups(contentMd);

  const linked={linked:[],ambiguous:[]},unmatched=[];

  return {
    speakers: [...speakers],
    sameGroups,
    variantGroups: variantGroups.map((g) => g.names),
    pendingCreated: [],
    linked: linked.linked,
    ambiguous: linked.ambiguous,
    unmatched,
  };
}

function samePlan(db,body){
  const space=workspaceId(db);
  if(!body||body.workspaceId!==space)return sameStale();
  const {pendingId,sessionId=null,label=null,personId=null}=body;
  if(typeof pendingId!=="string"||!pendingId||Object.hasOwn(body,"sessionIds")||
     [sessionId,label,personId].some(x=>x!==null&&(typeof x!=="string"||!x.trim())))return sameError("invalid","请核对每一场的一个原始写法。");
  if((sessionId||personId||label)&&!(sessionId&&label))return sameError("invalid","请选择一个原场写法。");
  const row=db.prepare("SELECT * FROM pending_confirmations WHERE id=? AND type='same_person' AND status='pending'").get(pendingId);
  if(!row)return sameStale();
  const payload=parsePayload(row);
  const names=Array.isArray(payload.names)?payload.names.filter(x=>typeof x==="string"):[];
  const hint=db.prepare("SELECT * FROM same_person_hints WHERE pending_id=?").get(pendingId);
  const version=db.prepare("SELECT value FROM meta WHERE key=?").get("same_form:"+pendingId)?.value;
  const sealed=!version&&hint&&hint.seal===assignmentHash([pendingId,row.payload_json]);
  const sources=sealed?currentSpeakers(db,{sessionId:hint.session_id}):[];
  const valid=sealed&&sources.length&&hint.analysis_id===sources[0].analysisId&&hint.basis===sameBasis(hint.session_id,names,sources);
  const candidates=valid?sources.filter(x=>names.includes(x.label)&&eligibleLabel(x.label)):[];
  const sessions=[],signatures=[];
  let person=null;
  for(const x of candidates){
    if(sessionId&&(x.id!==sessionId||x.label!==label))continue;
    const direct=inspectAssignment(db,{workspaceId:space,sessionId:x.id,label:x.label,personId});
    if(!direct.ok)return direct;
    if(direct.sessions.length!==1)return sameStale();
    person=direct.person;
    sessions.push(direct.sessions[0]);
    signatures.push(direct.stamp);
  }
  if(sessionId&&!sessions.length)return sameStale();
  const reason=!sessions.length?"缺少当前采用稿和原稿共同支持的单场写法，只能排除或暂缓。":"";
  const stamp=assignmentHash([space,row,hint,version,sessionId,label,personId,signatures]);
  return {page:{ok:true,workspaceId:space,pendingId,names,sessions,person,stamp,reason},row,directStamp:signatures[0]};
}

export function previewSamePerson(body){
  const db=openDb();
  return readWithMaterials(db,()=>{const plan=samePlan(db,body);return plan.page||plan;},sameStale);
}

function transactPeople(write){
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try{
    const result=write(db);
    if(result.ok)db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

export function resolvePending(id,decision,note="",options={}){
  if(!id||!options?.workspaceId||!options.stamp||options.pendingId&&options.pendingId!==id)return sameStale();
  if(!["same_person","not_same","defer"].includes(decision))return sameError("bad_decision","请核对处理方式。");
  if(typeof note!=="string"||note.length>1000)return sameError("invalid","请核对备注。");
  return transactPeople(db=>{
    const plan=samePlan(db,{...options,pendingId:id});
    if(!plan.page||plan.page.stamp!==options.stamp)return sameStale();
    const {personId,label,sessionId,checked}=options;
    let raw=plan.row.payload_json,linkResult=null;
    if(decision==="same_person"){
      if(!personId||!label||!sessionId||checked!==true||plan.page.sessions.length!==1)
        return sameError("check_required","请核对本场原话、发言人和在册工号。");
      const result=applySpeaker(db,"assign",{workspaceId:options.workspaceId,personId,label,sessionId,note,checked,stamp:plan.directStamp});
      if(!result.ok)return result;
      linkResult=result.linkResult;
      raw=JSON.stringify({...parsePayload(plan.row),confirmedLabel:label,confirmedEmployeeId:plan.page.person.employee_id,
        confirmedPersonId:personId,confirmedLinkedSessions:[sessionId],linkRule:"single_label",assignmentId:result.item.id});
    }else if(personId||label||sessionId)return sameError("invalid","排除或暂缓不需要指定说话人。");
    const status=decision==="same_person"?"label_confirmed":decision;
    const saved=db.prepare(`UPDATE pending_confirmations SET status=?,decision_note=?,resolved_at=?,payload_json=?
      WHERE id=? AND status='pending' AND type='same_person'`).run(status,note||null,nowIso(),raw,id);
    if(saved.changes!==1)return sameStale();
    return {ok:true,item:db.prepare("SELECT * FROM pending_confirmations WHERE id=?").get(id),linkResult};
  });
}

const SPEAKER_LABEL_STOP = /说话人|主持|大家|同事|领导|老板|员工|团队|客户|供应商|对方|未标注|与会|参会|成员|人员|部门|经理|总监|负责人|先生|女士|老师/;

export function looksLikeSpeakerName(label) {
  const s = cleanLabel(label);
  if (!s || s.length > 10) return false;
  if (GENERIC_SPEAKERS.has(s) || s === "访谈人" || /^\d+$/.test(s)) return false;
  if (SPEAKER_LABEL_STOP.test(s)) return false;
  return true;
}

const staleAssignment=()=>({ok:false,status:409,error:"stale",message:"原稿、分析、名册或处理状态已改变，请重新核对。"});
const invalidAssignment=(error,message)=>({ok:false,status:400,error,message});
const eligibleLabel=name=>Boolean(primarySpeaker(name)&&!isSelfLabel(name)&&!GENERIC_SPEAKERS.has(name));
const assignmentRow=(db,id)=>db.prepare("SELECT * FROM pending_confirmations WHERE id=? AND type='speaker_assign'").get(id);
const edition=(db,id)=>id?db.prepare("SELECT value FROM meta WHERE key=?").get("speaker_form:"+id)?.value:null;

function registerSpeaker(db,s,force=false){
  const existing=db.prepare(`SELECT * FROM pending_confirmations WHERE type='speaker_assign' AND json_valid(payload_json)
    AND json_extract(payload_json,'$.basis')=? ORDER BY rowid DESC LIMIT 1`).get(s.basis);
  if(existing&&(existing.status==="pending"||!force))return {...existing,duplicate:true,suppressed:existing.status};
  const id=newId("pc");
  const payload={label:s.label,sessionIds:[s.id],title:s.title,date:s.date,analysisId:s.analysisId,
    analysisVersion:s.analysisVersion,basis:s.basis};
  db.prepare("INSERT INTO pending_confirmations(id,type,payload_json,status,created_at) VALUES(?,'speaker_assign',?,'pending',?)")
    .run(id,JSON.stringify(payload),nowIso());
  return assignmentRow(db,id);
}
export function createPendingSpeakerAssign({label,sessionIds}={}){
  if(!Array.isArray(sessionIds)||sessionIds.length!==1||typeof sessionIds[0]!=="string"||!sessionIds[0]||
    typeof label!=="string"||!eligibleLabel(label))return null;
  const db=openDb(),s=currentSpeakers(db,{sessionId:sessionIds[0],label}).find(s=>s.label===label);
  if(!s||assignedSpeaker(db,s)||materialStatus(materialSnapshot(db),s.analysisId).status==="stale")return null;
  return registerSpeaker(db,s);
}
export function assignedSpeaker(db,s){
  const owner=db.prepare("SELECT person_id FROM speaker_owners WHERE session_id=? AND label=?").get(s.id,s.label);
  if(owner)return !!owner.person_id;
  return !!db.prepare(`SELECT 1 FROM session_people sp JOIN people p ON p.id=sp.person_id
    WHERE sp.session_id=? AND p.name=? AND (SELECT count(*) FROM people WHERE name=p.name)=1`).get(s.id,s.label);
}
export function syncAdoptedSpeakers(sessionId){
  const db=openDb(),sources=currentSpeakers(db,{sessionId});
  const labels=sources.map(x=>x.label).filter(eligibleLabel);
  pruneUnsupportedSpeakerLinks(sessionId);
  const linked=associateExactRosterPeople(sessionId,labels);
  adoptedHints(db,sessionId,sources);
  for(const s of sources){
    if(eligibleLabel(s.label)&&!assignedSpeaker(db,s))registerSpeaker(db,s);
  }
  return linked;
}

function inspectAssignment(db,body){
  const {label,pendingId=null,sessionId=null,personId=null}=body;
  const space=workspaceId(db);
  if(body.workspaceId!==undefined&&body.workspaceId!==space)return staleAssignment();
  if(typeof label!=="string"||!label.trim()||label.length>100||
     [pendingId,sessionId,personId].some(id=>id!=null&&(typeof id!=="string"||!id.trim()))||
     Object.hasOwn(body,"sessionIds"))return invalidAssignment("invalid","请逐场核对原发言人。");
  const row=pendingId?assignmentRow(db,pendingId):null;
  const payload=row&&parsePayload(row);
  if(pendingId&&(row?.status!=="pending"||payload.label!==label))return staleAssignment();
  const chosen=personId?db.prepare(`SELECT id,name,employee_id,dept_l1,dept_l2 FROM people WHERE id=?
     AND from_roster=1 AND roster_active=1 AND length(trim(employee_id))>0
     AND (SELECT count(*) FROM people p WHERE p.employee_id=people.employee_id AND p.from_roster=1 AND p.roster_active=1)=1`).get(personId):null;
  if(personId&&!chosen)return invalidAssignment("person_not_in_roster","请选择有唯一工号的在册员工。");
  const sid=payload?.sessionIds?.[0]||sessionId;
  const formVersion=edition(db,pendingId);
  const legacy=pendingId&&(formVersion||!payload.basis||!Array.isArray(payload.sessionIds)||payload.sessionIds.length!==1);
  const matches=legacy||!eligibleLabel(label)?[]:currentSpeakers(db,{label,sessionId:sid}).filter(s=>
    (!sessionId||s.id===sessionId)&&(!payload||payload.basis===s.basis&&payload.analysisId===s.analysisId&&payload.analysisVersion===s.analysisVersion));
  const material=materialSnapshot(db);
  const sessions=matches.map(({basis,...s})=>{
    const reason=assignmentBlock(db,s,chosen,material);
    return {...s,blocked:!!reason,reason};
  });
  const roster=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;

  const direct=!pendingId&&sessionId&&matches.length===1?db.prepare(`SELECT p.id,p.status,m.value FROM pending_confirmations p
    LEFT JOIN meta m ON m.key='speaker_form:'||p.id WHERE p.type='speaker_assign' AND json_valid(p.payload_json)
    AND json_extract(p.payload_json,'$.basis')=? ORDER BY p.rowid DESC LIMIT 1`).get(matches[0].basis):null;
  const stamp=assignmentHash([space,label,pendingId,row,formVersion,direct,sessionId,personId,chosen,roster,sessions,matches.map(s=>s.basis)]);
  return {ok:true,workspaceId:space,label,pendingId,sessionId,person:chosen||null,sessions,stamp};
}

function assignmentBlock(db,s,person,materials){
  if(s.mixed)return "同一标签有多种原始署名，请先回到原场确认是否混用。";
  if(materialStatus(materials,s.analysisId).status==="stale")return "本版分析依据已失效，请重新分析后再核对。";
  if(assignedSpeaker(db,s))return "本场说话人已有归属，不能覆盖。";
  return speakerConflict(db,s,person);
}
function speakerConflict(db,s,person){
  if(isSelfLabel(s.rawLabel))return "原稿包含访谈人本人署名，不能归属给其他员工。";
  const labels=new Set([s.label,s.rawLabel,primarySpeaker(s.label),...splitLabelParts(s.rawLabel).filter(primarySpeaker)]);
  for(const label of labels){
    const bound=db.prepare("SELECT person_id FROM speaker_owners WHERE session_id=? AND label=?").get(s.id,label);
    if(bound?.person_id&&bound.person_id!==person?.id)return "原场已确认给其他员工。";
    if(!person)continue;
    const names=db.prepare("SELECT id FROM people WHERE name=?").all(label);
    const aliases=db.prepare("SELECT person_id id FROM person_aliases WHERE alias=?").all(label);
    if(names.length&&!names.some(x=>x.id===person.id)||aliases.some(x=>x.id!==person.id))
      return "此写法与其他员工的姓名或已确认别名冲突。";
  }
  return "";
}

export function previewSpeakerAssignment(body={}){
  if(!body||typeof body!=="object")return invalidAssignment("invalid","请指定待核的说话人。");
  const db=openDb();
  return readWithMaterials(db,()=>inspectAssignment(db,body),staleAssignment);
}
function applySpeaker(db,decision,input){
  if(!["assign","defer","dismiss"].includes(decision))return invalidAssignment("bad_decision","请核对处理方式。");
  if(!input?.workspaceId||!input.stamp)return staleAssignment();
  const {pendingId,sessionId,personId,label,stamp,note=""}=input;
  if(typeof note!=="string"||note.length>1000)return invalidAssignment("invalid","请核对备注。");
  const page=inspectAssignment(db,input);
  if(!page.ok||page.stamp!==stamp)return staleAssignment();
  let id=pendingId,linkResult=null;
  if(decision==="assign"){
    if(!personId||!sessionId||input.checked!==true)return invalidAssignment("check_required","请核对本场原话、发言人和在册工号。");
    const s=page.sessions.find(x=>x.id===sessionId);
    if(!s||s.blocked)return staleAssignment();
    if(!id){
      const [source]=currentSpeakers(db,{sessionId,label});
      id=registerSpeaker(db,source,true).id;
    }
    const person=page.person;
    db.prepare(`INSERT INTO speaker_owners(session_id,label,person_id) VALUES(?,?,?)
      ON CONFLICT(session_id,label) DO UPDATE SET person_id=excluded.person_id WHERE speaker_owners.person_id IS NULL`)
      .run(sessionId,label,personId);

    db.prepare(`INSERT INTO session_people(session_id,person_id,role) VALUES(?,?,'speaker_assigned')
      ON CONFLICT(session_id,person_id) DO UPDATE SET role=excluded.role
      WHERE session_people.role IN ('speaker_exact','speaker_name_in_label','speaker_edited','legacy_title_exact')`)
      .run(sessionId,personId);
    const payload=parsePayload(assignmentRow(db,id));
    db.prepare(`UPDATE pending_confirmations SET status='assign',decision_note=?,resolved_at=?,payload_json=? WHERE id=?`)
      .run(note||null,nowIso(),JSON.stringify({...payload,confirmedPersonId:personId,confirmedLinkedSessions:[sessionId],
        confirmedEmployeeId:person.employee_id,assignmentStamp:stamp}),id);
    linkResult={personId,personName:person.name,dept_l1:person.dept_l1,dept_l2:person.dept_l2,
      linkedSessions:[sessionId],note:"已核对本场发言人。没有新增全局别名，也未改动其他场次。"};
    recompute();
  }else{
    if(!id||personId)return invalidAssignment("invalid","请指定要处理的待确认项。");
    db.prepare("UPDATE pending_confirmations SET status=?,decision_note=?,resolved_at=? WHERE id=?").run(decision,note||null,nowIso(),id);
  }
  return {ok:true,item:assignmentRow(db,id),linkResult};
}
function changeSpeaker(decision,input){
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try{
    const result=applySpeaker(db,decision,input);
    if(result.ok)db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}
export function resolveSpeakerAssign(id,decision,body={}){
  if(!id||body?.pendingId&&body.pendingId!==id)return staleAssignment();
  return changeSpeaker(decision,{...body,pendingId:id});
}
export function assignLabelToRosterPerson(body={}){
  if(GENERIC_SPEAKERS.has(body?.label))return invalidAssignment('generic_label','通用标签不能作为人员姓名。');
  return changeSpeaker("assign",body);
}

export function attributeUnlabeledToPerson(){
  return {ok:false,status:409,error:"single_item_required",
    message:"无发言标签的材料不能整场归给员工。请从条目回到访谈原文，逐项核对说话人和事件原件。"};
}

export function previewPeopleMerge(body){
  const db=openDb();
  db.exec("BEGIN");
  try{return mergePlan(db,workspaceId(db),body);}
  finally{db.exec("ROLLBACK");}
}
export function mergePeople(body){
  if(!body?.stamp||body.checked!==true)return sameStale();
  return transactPeople(db=>{
    const page=mergePlan(db,workspaceId(db),body);
    if(!page.ok||page.stamp!==body.stamp)return sameStale();
    if(page.blocked)return sameError("protected_source",page.reason);
    const result=archiveEmptyPerson(db,page,nowIso());
    recompute();
    return result;
  });
}
