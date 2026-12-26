import {recordScope} from "./record-scope.js";
import {materialSnapshot} from "./analysis-materials.js";
import {markCounts} from "./marks.js";
import { projectActions } from "./action-state.js";
import {nameDerivedLink} from "./rollups.js";
import {actionScope,actionOwner} from "./action-scope.js";
import { reviewedRows, effectiveInsightStatus, staleInsightJson } from "./review.js";
import fs from "node:fs";
import { openDb, schemaVersion } from "./db.js";
import { APP_VERSION, getConfig } from "./config.js";
import { getComputedViews, getTalkRatioForSession, briefPersonGroups, personSubjectKey } from "./views.js";
import { loadLegacySandboxData } from "./legacy.js";
import { getAgyStatus } from "./agy.js";
import * as textsim from "./textsim.js";
import { isSelfLabel, SELF_PRIMARY, resolveSpeakerKey, assignedSpeaker } from "./people.js";
import {currentSpeakers} from "./speaker-assignment.js";
import { linksByItem } from "./links.js";
import { listInsightsFor, insightCountsFor, insightCounts } from "./insights.js";
import { batchValidation, parseBasedOn } from "./evidence.js";
import {queryLocal,verifyTarget} from "./search.js";

const GENERIC_SPEAKERS = new Set(["对方", "他", "她", "他们", "她们", "未标注说话人"]);

function snippetAround(text, q, radius = 46) {
  const s = String(text || "");
  const i = s.toLowerCase().indexOf(String(q).toLowerCase());
  if (i < 0) return s.slice(0, radius * 2);
  const start = Math.max(0, i - radius);
  const end = Math.min(s.length, i + q.length + radius);
  return (start > 0 ? "…" : "") + s.slice(start, end) + (end < s.length ? "…" : "");
}

function readUnifiedItems({ sandbox = false, actionsOnly=false, activeOnly=false } = {}, selection=null) {
  const db = openDb();
  const sessions = new Map(
    db.prepare("SELECT id, date, title, temporary_view, in_rollup, archived_at FROM sessions WHERE archived_at IS NULL").all().map((s) => [s.id, s])
  );
  const legacy = sandbox ? loadLegacySandboxData(db, { talkRatioFor: getTalkRatioForSession }) : null;
  const resolve=actionsOnly?null:recordScope(db);
  const linkMap = actionsOnly ? new Map() : linksByItem();
  const tables=actionsOnly ? ["actions"] : ["facts","judgments","actions"];
  const verified=selection?[]:tables.flatMap(t=>reviewedRows(db,t));
  const valid = selection?.valid || new Set(verified.map(x=>x.id));
  const condition=activeOnly||selection?" AND id IN (SELECT value FROM json_each(?))":"";
  const args=condition?[JSON.stringify(selection?.ids||[...valid,...verified.flatMap(x=>parseBasedOn(x.based_on))])]:[];
  const items = [];
  const push = (row, type, extra = {}) => {
    const s = sessions.get(row.session_id);
    if (!s) return;
    if (row.draft_state === "superseded") return;
    const scope=type==="fact"||type==="judgment"?resolve(row):null;
    items.push({
      id: row.id,
      type,
      session_id: row.session_id,
      session_title: s.title,
      date: s.date || null,
      content: row.content,
      title: null,
      speaker: row.speaker || null,
      timepoint: row.timepoint || null,
      source_ref: null,
      based_on: row.based_on || null,
      local_only: row.local_only,
      review_note: Boolean(row.review_note),
      revision: row.revision,
      dept_tag: row.dept_tag || null,
      origin: row.origin || "analysis",
      in_rollup: valid.has(row.id),
      human_edited: Number(row.human_edited) === 1,
      legacy: false,
      editable: true,
      analysis_version: row.analysis_version ?? null,
      draft_state: row.draft_state || null,
      deptKeys: scope?.dept?[scope.dept]:[],
      ...(row.review_note&&scope?.held?{attributionHeld:true}:{}),
      links: linkMap.get(row.id) || [],
      evidence_validity: null,
      ...extra,
    });
  };
  if(!actionsOnly) {
    const fields="id,session_id,content,speaker,timepoint,based_on,local_only,review_note,dept_tag,origin,human_edited,analysis_version,draft_state,revision";
    for (const [table,type] of [["facts","fact"],["judgments","judgment"]]) {
      const q=db.prepare("SELECT "+fields+" FROM "+table+" WHERE draft_state IS NOT 'superseded'"+condition+" ORDER BY created_at,rowid");
      for(const r of q.iterate(...args))push(r,type);
    }
  }
  const rows=db.prepare("SELECT * FROM actions WHERE draft_state IS NOT 'superseded'"+condition+" ORDER BY created_at,rowid").all(...args);
  const assignment=actionScope(db,{approvedRows:selection?undefined:verified});
  for (const a of projectActions(db,rows)) {
    const duty=assignment(a);
    push(a, a.kind === "promise" ? "promise" : "action", {
      status: a.status || "open", kind: a.kind || "other", due: a.due || null,
      ...actionOwner(duty),deptKeys:duty.dept?[duty.dept]:[],
      outcome: a.outcome || null, completed_at: a.completed_at || null, revision: a.revision,
    });
  }

  const byId = new Map(items.map((it) => [it.id, it]));
  for (const it of items) {
    if (it.type === "judgment" && it.based_on) {
      it.basis = parseBasedOn(it.based_on).map((id) => byId.get(id)).filter(Boolean).map((x) => ({
        id: x.id, content: x.content, session_id: x.session_id, date: x.date, session_title: x.session_title, timepoint: x.timepoint,
      }));
    }
  }

  const isStructural = (it) => (it.type === "fact" || it.type === "judgment") && textsim.isStructuralLabel(it.content);
  const visible=items.filter(it=>!isStructural(it));
  return { items: visible, hiddenStructural:items.length-visible.length, sessions, legacy };
}

function attachValidity(items) {
  const rows=items.filter(it=>it.type==="fact"||it.type==="judgment");
  const validate=batchValidation(rows);
  for(const row of rows)row.evidence_validity=validate(row);
  return items;
}

export function loadUnifiedItems(opts) {
  const data=readUnifiedItems(opts);
  attachValidity(data.items);
  return data;
}

function matches(item, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [item.content, item.title, item.speaker, item.source_ref, item.session_title]
    .some((v) => v && String(v).toLowerCase().includes(needle));
}

function itemFacets(items,speakers=null,origins=null) {
  const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), "zh-Hans-CN"));
  return {
    speakers: uniq(speakers || items.map((i) => i.speaker)),
    sessions: uniq(items.map((i) => i.session_id)),
    depts: uniq(items.flatMap((i) => i.deptKeys)),
    types: ["fact", "judgment", "action", "promise"],
    tags: ["possible_conflict", "needs_clarification"],
    origins: uniq(origins || items.map((i) => i.origin)),
  };
}

const itemIndexes=new WeakMap();
function activeIndex(sandbox,probe=null) {
  sandbox=!!sandbox;
  const db=openDb();
  const stamp=db.isTransaction===false && db.prepare(
    "SELECT total_changes() AS local,data_version AS external FROM pragma_data_version").get();
  const old=itemIndexes.get(db);
  let slots;
  if(stamp){
    slots=old?.local===stamp.local && old.external===stamp.external ? old : {...stamp};
    if(old!==slots)itemIndexes.set(db,slots);
    if(slots[sandbox])return slots[sandbox];
  }

  if(probe&&/^[\p{Script=Han}\p{Nd}\p{P}\s]+$/u.test(probe)){
    const potential=db.prepare(`SELECT
      EXISTS(SELECT 1 FROM sessions WHERE in_rollup=1 AND instr(title,?1)) OR
      EXISTS(SELECT 1 FROM facts WHERE in_rollup=1 AND (instr(content,?1) OR instr(speaker,?1))) OR
      EXISTS(SELECT 1 FROM judgments WHERE in_rollup=1 AND (instr(content,?1) OR instr(speaker,?1))) OR
      EXISTS(SELECT 1 FROM actions WHERE in_rollup=1 AND instr(content,?1)) AS found`).get({"?1":probe});
    if(!potential.found)return {items:[]};
  }
  const {items,legacy}=readUnifiedItems({sandbox,activeOnly:true});
  const data={items:items.filter(it=>it.in_rollup)};
  if(slots && data.items.length<=20000 && JSON.stringify(data).length<=6*1024*1024){
    slots[sandbox]=data;
    if(sandbox && !legacy)slots.false??=data;
  }
  return data;
}

function actionDepartments(index){
  const out=new Map();
  for(const row of index.items)if(row.ownerAssigned&&row.deptKeys.length)out.set(row.id,row.deptKeys);
  return out;
}

function indexForPage(sandbox){
  const data=activeIndex(sandbox);
  if(data.facets)return data;
  const db=openDb();
  const sessions=new Set(db.prepare("SELECT id FROM sessions WHERE archived_at IS NULL").all().map(s=>s.id));
  const dept=actionDepartments(data);
  const resolve=recordScope(db),groups=new Map(),speakers=new Set(),origins=new Set();
  const hidden=new Set();
  let hiddenStructural=0;
  for(const table of ["facts","judgments","actions"]){
    const fields=table==="actions"?"NULL AS speaker,NULL AS content":"speaker,content";
    const q=db.prepare("SELECT id,session_id,origin,"+fields+" FROM "+table+" WHERE draft_state IS NOT 'superseded' ORDER BY created_at,rowid");
    for(const r of q.iterate()){
      if(!sessions.has(r.session_id))continue;
      if(table!=="actions" && textsim.isStructuralLabel(r.content)){hidden.add(r.id);hiddenStructural++;continue;}
      if(r.speaker)speakers.add(r.speaker);
      if(!groups.has(r.session_id))groups.set(r.session_id,new Set());
      const keys=groups.get(r.session_id);
      if(table==="actions"){for(const key of dept.get(r.id)||[])keys.add(key);}
      else {const key=resolve(r).dept;if(key)keys.add(key);}
      origins.add(r.origin||"analysis");
    }
  }
  const facets=itemFacets([...groups].map(([session_id,keys])=>({session_id,deptKeys:[...keys]})),[...speakers],[...origins]);
  if(hidden.size<=20000 && JSON.stringify(facets).length<1024*1024)Object.assign(data,{facets,hiddenStructural,hidden});
  return {...data,facets,hiddenStructural,hidden};
}

function pageCandidates(index, {query, type, speaker, sessionId, dept, tag, origin, sandbox}, accepts) {
  const db=openDb();
  const valid=new Set(index.items.map(it=>it.id));
  const resolve=dept?recordScope(db):null;
  const departments=dept?actionDepartments(index):null;
  const rows=[];
  for(const [table,category] of [["facts","fact"],["judgments","judgment"],["actions","action"]]){
    const action=table==="actions";
    if(type && category!==type && !(action&&type==="promise"))continue;
    if(action&&(speaker||tag))continue;
    const fields=["t.id","s.date"];
    if(query)fields.push("t.content","s.title AS session_title");
    if((speaker||query||dept)&&!action)fields.push("t.speaker");
    if(tag)fields.push("t.dept_tag");
    if(origin||dept)fields.push("t.origin");
    if(dept)fields.push("t.session_id");
    if(action&&type)fields.push("t.kind");
    const stmt=db.prepare("SELECT "+fields.join(",")+" FROM "+table+" t JOIN sessions s ON s.id=t.session_id "+
      "WHERE s.archived_at IS NULL AND t.draft_state IS NOT 'superseded'"+(sessionId?" AND t.session_id=?":""));
    for(const r of stmt.iterate(...(sessionId?[sessionId]:[]))){
      if(!action&&index.hidden.has(r.id))continue;

      r.type=action&&r.kind==="promise"?"promise":category;
      r.in_rollup=valid.has(r.id);
      if(origin)r.origin||="analysis";
      if(dept)r.deptKeys=action?departments.get(r.id)||[]:[resolve(r).dept].filter(Boolean);
      if(accepts(r))rows.push({id:r.id,date:r.date});
    }
  }
  return {rows,valid};
}

function hydrateCandidates(page,sandbox,valid) {
  if(!page.length)return [];
  const ids=page.map(row=>row.id);

  const q=openDb().prepare("SELECT based_on FROM judgments WHERE id IN (SELECT value FROM json_each(?))");
  for(const row of q.iterate(JSON.stringify(ids)))ids.push(...parseBasedOn(row.based_on));
  const {items}=readUnifiedItems({sandbox},{valid,ids});
  const byId=new Map(items.map(row=>[row.id,row]));
  return page.map(row=>byId.get(row.id)).filter(Boolean);
}

export function listItems(opts = {}) {
  const {
    query = "", type = "", speaker = "", sessionId = "", dept = "", tag = "", origin = "",
    rollup = "", from = "", to = "", sandbox = false, limit = 50, offset = 0, sort = "date_desc",
  } = opts;
  const index=indexForPage(sandbox);
  const { hiddenStructural,facets }=index;
  const includeDrafts=rollup==="0" || sessionId&&rollup!=="1";
  const accepts = (it) => {
    if (!it.in_rollup && rollup !== "0" && !sessionId) return false;
    if (!matches(it, query)) return false;
    if (type && it.type !== type) return false;
    if (speaker && (it.speaker || "") !== speaker) return false;
    if (!includeDrafts && sessionId && it.session_id !== sessionId) return false;
    if (dept && !it.deptKeys.includes(dept)) return false;
    if (tag && (it.dept_tag || "") !== tag) return false;
    if (origin && it.origin !== origin) return false;
    if (rollup === "1" && !it.in_rollup) return false;
    if (rollup === "0" && it.in_rollup) return false;
    if (from && String(it.date || "") < from) return false;
    if (to && String(it.date || "") > to) return false;
    return true;
  };
  const candidates=includeDrafts ? pageCandidates(index,{query,type,speaker,sessionId,dept,tag,origin,sandbox},accepts) : null;
  const filtered = candidates?.rows || index.items.filter(accepts);
  const dir = sort === "date_asc" ? 1 : -1;
  filtered.sort((a, b) => {
    const d = String(a.date || "").localeCompare(String(b.date || ""));
    if (d !== 0) return d * dir;
    return a.id.localeCompare(b.id);
  });
  const total = filtered.length;
  const lim = Math.max(1, Math.min(200, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);
  const page=filtered.slice(off, off + lim);
  return {
    total,
    limit: lim,
    offset: off,
    items: attachValidity(structuredClone(candidates?hydrateCandidates(page,sandbox,candidates.valid):page)),
    hiddenStructural,
    facets:structuredClone(facets),
    sandbox,
  };
}

const searchableItems=q=>activeIndex(false,q).items;
export function searchRequest(body){
  return queryLocal(openDb(),body,searchableItems);
}
export function verifySearchTarget(body){
  return {ok:true,valid:verifyTarget(openDb(),body||{},searchableItems)};
}

export function searchAll(query, { limit = 8, sandbox = true } = {}) {
  const q = String(query || "").trim();
  if (!q) return { query: q, groups: [], total: 0 };
  const db = openDb();
  const needle = q.toLowerCase();
  const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const groups = [];

  const sessions = db.prepare(
    "SELECT id, date, title, status, temporary_view, in_rollup, note FROM sessions WHERE archived_at IS NULL AND (title LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' OR original_text LIKE ? ESCAPE '\\') ORDER BY date DESC LIMIT ?"
  ).all(like, like, like, limit);
  if (sessions.length) {
    groups.push({
      kind: "session",
      label: "场次",
      items: sessions.map((s) => ({
        id: s.id,
        title: s.title,
        sub: [s.date, Number(s.temporary_view) === 1 ? "临时查看" : Number(s.in_rollup) === 1 ? "已累计" : s.status].filter(Boolean).join(" · "),
        snippet: s.title.toLowerCase().includes(needle) ? "" : s.note?.toLowerCase().includes(needle)?snippetAround(s.note,q):"（命中在原文中）",
        href: "#/sessions/" + s.id,
      })),
    });
  }

  const items = searchableItems();
  const hits = items.filter((it) => it.in_rollup && matches(it, q)).slice(0, limit * 2);
  if (hits.length) {
    groups.push({
      kind: "item",
      label: "事实 / 判断 / 行动",
      items: hits.slice(0, limit).map((it) => ({
        id: it.id,
        title: it.title || it.content.slice(0, 40),
        sub: [it.date, it.session_title, it.speaker, it.legacy ? "历史稿" : ""].filter(Boolean).join(" · "),
        snippet: snippetAround(it.content, q),
        href: "#/sessions/" + encodeURIComponent(it.session_id) + "?tab="+(["action","promise"].includes(it.type)?"actions":"items")+"&focus=" + encodeURIComponent(it.id),
        type: it.type,
      })),
    });
  }

  const people = db.prepare(
    "SELECT id, name, employee_id, dept_l1, dept_l2, roster_active FROM people WHERE name LIKE ? ESCAPE '\\' OR employee_id LIKE ? ESCAPE '\\' OR dept_l1 LIKE ? ESCAPE '\\' OR dept_l2 LIKE ? ESCAPE '\\' ORDER BY name LIMIT ?"
  ).all(like, like, like, like, limit);
  if (people.length) {
    groups.push({
      kind: "person",
      label: "人员",
      items: people.map((p) => ({
        id: p.id,
        title: p.name,
        sub: [p.employee_id, [p.dept_l1, p.dept_l2].filter(Boolean).join("/"), Number(p.roster_active) === 0 ? "已不在当前花名册" : ""].filter(Boolean).join(" · "),
        snippet: "",
        href: "#/insights/person/" + encodeURIComponent(p.id),
      })),
    });
  }

  const analyses = db.prepare(
    "SELECT a.id, a.session_id, a.version, a.status, s.title, s.date FROM analyses a JOIN sessions s ON s.id = a.session_id WHERE a.content_md LIKE ? ESCAPE '\\' AND s.archived_at IS NULL ORDER BY a.created_at DESC LIMIT ?"
  ).all(like, limit);
  if (analyses.length) {
    groups.push({
      kind: "analysis",
      label: "分析稿",
      items: analyses.map((a) => ({
        id: a.id,
        title: a.title + " · 第 " + a.version + " 版",
        sub: [a.date, a.status].filter(Boolean).join(" · "),
        snippet: "命中在单场分析稿中，请核对原文",
        href: "#/sessions/" + encodeURIComponent(a.session_id) + "?tab=doc&ver="+a.version+"&analysis="+encodeURIComponent(a.id),
      })),
    });
  }

  const pending = db.prepare(
    "SELECT id, type, status, payload_json FROM pending_confirmations WHERE payload_json LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?"
  ).all(like, limit);
  if (pending.length) {
    groups.push({
      kind: "pending",
      label: "待确认",
      items: pending.map((p) => {
        let names = [];
        try { const n=JSON.parse(p.payload_json).names;if(Array.isArray(n))names=n.filter(x=>typeof x==="string"); } catch {}
        return { id: p.id, title: names.join(" / ") || p.type, sub: p.status, snippet: "", href: "#/pending?focus="+encodeURIComponent(p.id) };
      }),
    });
  }

  const insightHits = db.prepare(
    "SELECT id, scope, subject_key, title, claim, status FROM insights i WHERE "+effectiveInsightStatus+" = 'confirmed' AND (title LIKE ? ESCAPE '\\' OR claim LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT ?"
  ).all(staleInsightJson(db),like,like,limit);
  if (insightHits.length) {
    groups.push({
      kind: "insight",
      label: "洞察",
      items: insightHits.map((i) => ({
        id: i.id,
        title: i.title,
        sub: [i.scope === "dept" ? "部门" : "人员", i.subject_key, i.status === "confirmed" ? "已确认" : "待确认"].join(" · "),
        snippet: i.claim,
        href: i.scope === "dept"
          ? "#/insights/dept?key=" + encodeURIComponent(i.subject_key)
          : "#/insights/person/" + encodeURIComponent(i.subject_key),
      })),
    });
  }

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  return { query: q, groups, total };
}

function sessionCounts(db) {
  return db.prepare(`
    SELECT count(*) FILTER (WHERE archived_at IS NULL) AS sessionsTotal,
           count(*) FILTER (WHERE archived_at IS NULL AND in_rollup=1) AS sessionsRollup,
           count(*) FILTER (WHERE archived_at IS NULL AND temporary_view=1) AS sessionsTemporary,
           count(*) FILTER (WHERE archived_at IS NULL AND status='failed') AS sessionsFailed,
           count(*) FILTER (WHERE archived_at IS NULL AND temporary_view=0 AND in_rollup=0 AND status IN ('imported','draft')) AS sessionsImported,
           count(*) FILTER (WHERE archived_at IS NOT NULL) AS sessionsArchived,
           (SELECT count(*) FROM pending_confirmations WHERE status='pending') AS pending
     FROM sessions
  `).get();
}

export function todayOverviewCounts() {
  const db=openDb();
  const visible=table=>reviewedRows(db,table).filter(r=>!textsim.isStructuralLabel(r.content));
  const totals=materialSnapshot(db).counts||{viewFacts:visible("facts").length,viewJudgments:visible("judgments").length};
  const {needsClarification,possibleConflicts}=markCounts(db);
  return {...sessionCounts(db),...totals,
    needsClarification,possibleConflicts};
}

export function getOverview({ sandbox = false } = {}) {
  const db = openDb();
  const views = getComputedViews({ sandbox });
  const max = views.max[0]?.content || {};
  const count = (sql, ...params) => db.prepare(sql).get(...params).c;

  const {sessionsTotal,sessionsRollup,sessionsTemporary,sessionsFailed,sessionsImported,sessionsArchived,pending}=sessionCounts(db);
  const people = count("SELECT COUNT(*) c FROM people");
  const rosterActive = count("SELECT COUNT(*) c FROM people WHERE from_roster = 1 AND roster_active = 1");
  const departments = count("SELECT COUNT(*) c FROM (SELECT DISTINCT dept_l1, dept_l2 FROM people WHERE dept_l1 IS NOT NULL AND dept_l1 != '')");
  const versions = count("SELECT COUNT(*) c FROM versions");

  const visible=r=>!textsim.isStructuralLabel(r.content);
  const canonicalFacts = reviewedRows(db,"facts").filter(visible).length;
  const canonicalJudgments = reviewedRows(db,"judgments").filter(visible).length;
  const canonicalActions = reviewedRows(db,"actions").length;
  const deptRows = views.dept;
  const unassigned = deptRows.find((d) => d.subject_key === "_unassigned");

  const unique = (rows, keyOf) => new Set(rows.map(keyOf)).size;
  const allFacts = deptRows.flatMap((d) => d.content.facts || []);
  const allJudgments = deptRows.flatMap((d) => d.content.judgments || []);
  const factsInViews = unique(allFacts, (x) => x.id);
  const judgmentsInViews = unique(allJudgments, (x) => x.id);
  const {needsClarification,possibleConflicts}=markCounts(db);
  const conflictCandidates = deptRows.reduce((n, d) => n + ((d.content.conflictCandidates || []).length), 0);
  const relatedPairs = deptRows.reduce((n, d) => n + ((d.content.related || []).length), 0);

  const recentSessions = db.prepare(
    "SELECT id, date, title, status, temporary_view, in_rollup, history_import, updated_at FROM sessions WHERE archived_at IS NULL ORDER BY date DESC, created_at DESC LIMIT 8"
  ).all().map((s) => ({ ...s, temporary_view: Number(s.temporary_view) === 1, in_rollup: Number(s.in_rollup) === 1, history_import: Number(s.history_import) === 1 }));

  const activity = db.prepare(
    "SELECT date, COUNT(*) c FROM sessions WHERE archived_at IS NULL AND date IS NOT NULL GROUP BY date ORDER BY date"
  ).all();

  const pendingItems = db.prepare("SELECT id, type, payload_json, created_at FROM pending_confirmations WHERE status = 'pending' ORDER BY created_at DESC LIMIT 5").all().map((p) => {
    let names = [];
    try { names = JSON.parse(p.payload_json).names || []; } catch {}
    let label = null;
    try { label = JSON.parse(p.payload_json).label || null; } catch {}
    return { id: p.id, type: p.type, names, label, created_at: p.created_at };
  });

  const failedAnalyses = db.prepare(
    "SELECT a.id, a.session_id, a.version, a.error_reason, a.created_at, s.title FROM analyses a JOIN sessions s ON s.id = a.session_id WHERE a.status = 'failed' AND s.archived_at IS NULL ORDER BY a.created_at DESC LIMIT 5"
  ).all();

  const openPromises = (max.promises || []).filter((p) => p.status === "open");
  const openActions = (max.actions || []).filter((a) => a.status === "open");

  const allTexts = deptRows.flatMap((d) => [...(d.content.facts || []), ...(d.content.judgments || [])].map((x) => [x.title, x.content].filter(Boolean).join("。")));
  const topics = textsim.keyphrases(allTexts, { top: 14, stop: ["访谈人", "访谈者"] });

  const legacyFacts = views.meta.legacySessionCount ? Math.max(0, factsInViews - canonicalFacts) : 0;
  const legacyJudgments = views.meta.legacySessionCount ? Math.max(0, judgmentsInViews - canonicalJudgments) : 0;
  const insightTotals = insightCounts();

  return {
    generatedAt: views.meta.generatedAt,
    sandbox: views.meta.sandbox,
    meta: views.meta,
    counts: {
      sessionsTotal, sessionsRollup, sessionsTemporary, sessionsFailed, sessionsImported, sessionsArchived,
      people, rosterActive, departments, pending, versions,
      facts: canonicalFacts, judgments: canonicalJudgments, actions: canonicalActions,
      viewFacts: factsInViews, viewJudgments: judgmentsInViews,
      legacyFacts, legacyJudgments,
      unassignedFacts: unassigned ? (unassigned.content.counts?.facts || 0) + (unassigned.content.counts?.judgments || 0) : 0,
      needsClarification, possibleConflicts, conflictCandidates, relatedPairs,
      openPromises: openPromises.length, openActions: openActions.length,
      scoredSessions: (max.trend || []).length,
      legacyScoredSessions: (max.trend || []).filter((t) => t.legacy).length,
      insightsTotal: insightTotals.total || 0,
      insightsCandidate: insightTotals.candidate || 0,
      insightsConfirmed: insightTotals.confirmed || 0,
    },
    max: {
      trend: max.trend || [],
      dimensionStats: max.dimensionStats || [],
      legacyDimensions: max.legacyDimensions || [],
      radar: max.radar || null,
      talkRatio: max.talkRatio || [],
      strengths: (max.strengths || []).slice(-8).reverse(),
      improvements: (max.improvements || []).slice(-8).reverse(),
      promises: openPromises.slice(0, 8),
      actions: openActions.slice(0, 8),
      weights: max.suggestedWeights || null,
      pendingNotes: max.pendingNotes || [],
    },
    recentSessions,
    activity,
    todos: { pendingItems, failedAnalyses },
    topics,
    depts: deptRows.map((d) => ({
      key: d.subject_key,
      label: d.subject_label,
      counts: d.content.counts || {},
      topics: (d.content.topics || []).slice(0, 5),
      conflictCandidates: (d.content.conflictCandidates || []).length,
    })),
    persons: views.person.map((p) => ({
      key: p.subject_key,
      person: p.content.person,
      ambiguousIdentity: p.content.ambiguousIdentity,
      counts: p.content.counts || {},
      conflicts: (p.content.related || []).filter((r) => String(r.relation).startsWith("conflict")).length,
    })),
  };
}

export function getPersonDetail(key, { sandbox = false, briefOnly=false } = {}) {
  const db = openDb();

  const decoded = String(key || "");
  const byId = db.prepare("SELECT * FROM people WHERE id=?").get(decoded);
  const matches = db.prepare("SELECT * FROM people WHERE name=? ORDER BY employee_id,id").all(byId?.name || decoded);
  const person = byId || (matches.length===1 ? matches[0] : null);
  const ambiguousIdentity = matches.length>1;
  const subject=ambiguousIdentity?null:personSubjectKey(db,person?.id||decoded);
  const views = briefOnly&&!sandbox?briefPersonGroups(db):getComputedViews({sandbox,scope:"person",key:subject||person?.id||""});

  const group=views.person.find(p=>p.subject_key===(subject||person?.id)&&
    (!p.content.person||p.content.person.id===person?.id)&&(!ambiguousIdentity||
      byId&&p.content.person?.id===byId.id&&p.content.promises?.some(a=>a.ownerAssigned&&a.ownerId===byId.id)))||null;
  const aliases = person ? db.prepare("SELECT alias FROM person_aliases WHERE person_id = ?").all(person.id).map((r) => r.alias) : [];
  const links = person
    ? db.prepare(
      "SELECT s.id, s.date, s.title, s.temporary_view, s.in_rollup, sp.role FROM session_people sp JOIN sessions s ON s.id = sp.session_id WHERE sp.person_id = ? AND s.archived_at IS NULL ORDER BY s.date"
    ).all(person.id).filter(s=>!ambiguousIdentity || !nameDerivedLink(s.role))
    : [];

  const names = new Set(person ? [person.name, ...aliases] : [decoded]);
  const parse = (row) => { try { return JSON.parse(row.payload_json) || {}; } catch { return {}; } };
  const openPendings = db.prepare("SELECT id, type, status, payload_json, created_at FROM pending_confirmations WHERE status = 'pending' ORDER BY created_at DESC").all();
  const pendings = (ambiguousIdentity ? [] : openPendings).filter((row) => {
    const payload = parse(row);
    if (row.type === "same_person") return (payload.names || []).some((n) => names.has(n));

    if (row.type === "speaker_assign") return !person && Boolean(payload.label) && resolveSpeakerKey(payload.label) === decoded;
    return false;
  }).map((row) => {
    const payload = parse(row);
    return { id: row.id, type: row.type, status: row.status, names: payload.names || [], label: payload.label || null, sessionIds: payload.sessionIds || [], created_at: row.created_at };
  });

  let labelPending = null;
  if (!person && !ambiguousIdentity) {
    const history = db.prepare("SELECT id, status, payload_json, created_at, resolved_at, decision_note FROM pending_confirmations WHERE type = 'speaker_assign' ORDER BY created_at DESC").all()
      .map((row) => ({ row, payload: parse(row) })).filter((x) => x.payload.label === decoded);
    const open = history.find((x) => x.row.status === "pending");
    labelPending = {
      pendingId: open ? open.row.id : null,
      lastDecision: !open && history.length ? history[0].row.status : null,
      lastDecisionAt: !open && history.length ? history[0].row.resolved_at : null,
      lastDecisionNote: !open && history.length ? history[0].row.decision_note : null,
    };
  }

  const isSelf = !person && !ambiguousIdentity && isSelfLabel(decoded);
  let selfRoster = null;
  if (isSelf) {
    const labels=JSON.stringify([...SELF_PRIMARY].filter(n=>n!=="你"));
    const matches=db.prepare("SELECT id,name,employee_id,dept_l1,dept_l2,roster_active FROM people "+
      "WHERE name IN (SELECT value FROM json_each(?)) AND from_roster=1 LIMIT 2").all(labels);
    if (matches.length===1) selfRoster=matches[0];
  }
  return {
    key: decoded,
    sandbox: views.meta.sandbox,
    ambiguousIdentity,
    identityOptions: ambiguousIdentity && !person
      ? matches.map(({id,name,employee_id,dept_l1,dept_l2})=>({id,name,employee_id,dept_l1,dept_l2})) : [],
    person: person ? { ...person, aliases } : null,
    group: group ? group.content : null,
    isSelf,
    selfRoster,
    labelPending,
    sessions: group && group.content.sessions ? group.content.sessions : links,
    related: group ? (group.content.related || []) : [],
    pendings,
    insights: subject ? listInsightsFor("person",subject) : [],
    insightCounts: subject ? insightCountsFor("person",subject) : {candidate:0,confirmed:0,ignored:0,review:0,total:0},
  };
}

export function getDeptDetail(key, { sandbox = false } = {}) {

  const decoded = String(key || "");
  const views = getComputedViews({sandbox,scope:"dept",key:decoded});
  const row = views.dept.find((d) => d.subject_key === decoded) || null;
  return {
    key: decoded, sandbox: views.meta.sandbox, view: row ? row.content : null, session_ids: row ? row.session_ids : [],
    insights: listInsightsFor("dept", decoded),
    insightCounts: insightCountsFor("dept", decoded),
  };
}

export function listDepartments({ sandbox = false } = {}) {
  const db = openDb();
  const views = getComputedViews({ sandbox,scope:"dept" });
  const people = db.prepare("SELECT id, name, dept_l1, dept_l2, roster_active FROM people WHERE dept_l1 IS NOT NULL AND dept_l1 != ''").all();
  const tree = new Map();
  for (const p of people) {
    const l1 = p.dept_l1;
    const l2 = p.dept_l2 || "-";
    if (!tree.has(l1)) tree.set(l1, { name: l1, people: 0, active: 0, children: new Map() });
    const node = tree.get(l1);
    node.people++;
    if (Number(p.roster_active) !== 0) node.active++;
    if (!node.children.has(l2)) node.children.set(l2, { name: l2, people: 0, active: 0 });
    const child = node.children.get(l2);
    child.people++;
    if (Number(p.roster_active) !== 0) child.active++;
  }
  const byKey = new Map(views.dept.map((d) => [d.subject_key, d.content]));
  return [...tree.values()].map((n) => {
    const key = n.name + "/-";
    const v = byKey.get(key);
    return {
      name: n.name,
      key,
      people: n.people,
      active: n.active,
      view: v ? { counts: v.counts, topics: (v.topics || []).slice(0, 4) } : null,
      children: [...n.children.values()].map((c) => {
        const ck = n.name + "/" + c.name;
        const cv = byKey.get(ck);
        return { name: c.name, key: ck, people: c.people, active: c.active, view: cv ? { counts: cv.counts } : null };
      }),
    };
  }).sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
}

export function listUnmatchedSpeakers() {
  const db=openDb();
  const byBasis=new Map();
  for(const p of db.prepare(`SELECT id,status,payload_json,resolved_at,decision_note
    FROM pending_confirmations WHERE type='speaker_assign' ORDER BY rowid DESC`).iterate()){
    let basis;
    try{basis=JSON.parse(p.payload_json)?.basis;}catch{continue;}
    if(basis&&!byBasis.has(basis))byBasis.set(basis,p);
  }
  const rows=[];
  for(const s of currentSpeakers(db)){
    if(isSelfLabel(s.label)||assignedSpeaker(db,s))continue;
    const old=byBasis.get(s.basis),pending=old?.status==="pending";
    rows.push({label:s.label,count:s.count,legacyCount:0,sessions:[{id:s.id,date:s.date,title:s.title}],
      samples:[],pendingId:pending?old.id:null,pendingType:pending?"speaker_assign":null,
      lastDecision:pending?null:old?.status||null,lastDecisionAt:pending?null:old?.resolved_at||null,
      lastDecisionNote:pending?null:old?.decision_note||null});
  }
  return rows;
}

export function listActions({ status = "", kind = "", sandbox = false } = {}) {
  const { items } = loadUnifiedItems({ sandbox, actionsOnly:true });
  const rows = items.filter((it) => it.in_rollup && (it.type === "action" || it.type === "promise")
    && (!status || it.status === status) && (!kind || it.kind === kind));
  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.id.localeCompare(b.id));
  const counts = { open: 0, done: 0, dropped: 0, promise: 0 };
  for (const it of items) {
    if (!it.in_rollup) continue;
    if (it.type === "promise") counts.promise++;
    if (it.type === "action") counts[it.status] = (counts[it.status] || 0) + 1;
  }
  return { items: rows, counts, sandbox };
}

export function getHealth() {
  const db = openDb();
  const cfg = getConfig();
  const size = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
  const countFiles = (dir) => {
    try { return fs.readdirSync(dir).filter((f) => !f.startsWith(".")).length; } catch { return 0; }
  };
  const lastAnalysis = db.prepare(
    "SELECT a.id, a.session_id, a.version, a.status, a.model_resolved, a.error_reason, a.duration_ms, a.created_at, s.title FROM analyses a JOIN sessions s ON s.id = a.session_id ORDER BY a.created_at DESC LIMIT 1"
  ).get();
  return {
    appVersion: APP_VERSION,
    schemaVersion: schemaVersion(),
    node: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    storage: {
      dataDir: cfg.dataDir,
      dbBytes: size(cfg.dbPath),
      walBytes: size(cfg.dbPath + "-wal"),
      originals: countFiles(cfg.filesDir + "/originals"),
      analyses: countFiles(cfg.filesDir + "/analyses"),
      prompts: countFiles(cfg.filesDir + "/prompts"),
      logs: countFiles(cfg.logsDir),
    },
    agy: getAgyStatus(cfg),
    lastAnalysis: lastAnalysis || null,
    counts: {
      sessions: db.prepare("SELECT COUNT(*) c FROM sessions").get().c,
      analyses: db.prepare("SELECT COUNT(*) c FROM analyses").get().c,
      facts: db.prepare("SELECT COUNT(*) c FROM facts").get().c,
      judgments: db.prepare("SELECT COUNT(*) c FROM judgments").get().c,
      actions: db.prepare("SELECT COUNT(*) c FROM actions").get().c,
      scores: db.prepare("SELECT COUNT(*) c FROM scores").get().c,
      people: db.prepare("SELECT COUNT(*) c FROM people").get().c,
      versions: db.prepare("SELECT COUNT(*) c FROM versions").get().c,
      pending: db.prepare("SELECT COUNT(*) c FROM pending_confirmations WHERE status = 'pending'").get().c,
      insights: db.prepare("SELECT COUNT(*) c FROM insights").get().c,
    },
  };
}
