import {groupedWaiting} from "./desk-review.js";
import { openDb, nowIso } from "./db.js";
import { buildViews } from "./rollups.js";
import {actionScope,actionOwner} from "./action-scope.js";
import {speakerOwners} from "./identity.js";
import {syncJourneySources} from "./journey.js";
import {rollupScoring} from "./scoring.js";
import {serialize,deserialize} from "node:v8";
import { listLinks } from "./links.js";
import { reviewedForRollup,holdUnverified, retireDependentJudgments, suspendInsights } from "./review.js";
import { transcriptStamp,materialSnapshot,materialStatus,syncMaterialHolds,readWithMaterials } from "./analysis-materials.js";
import { parseTranscript, talkRatio } from "./transcript.js";
import * as textsim from "./textsim.js";
import { loadLegacySandboxData } from "./legacy.js";

const TEXT_ENGINE = {
  keyphrases: textsim.keyphrases,
  findRelatedPairs: textsim.findRelatedPairs,
  findTopicPairs: textsim.findTopicPairs,
  compareItems: textsim.compareItems,
};

const transcriptCache = new Map();
const MAX_TRANSCRIPTS = 96;
function transcriptEntry(session) {
  if (!session?.original_text) return null;
  const { id, original_text:text }=session;
  const cached=transcriptCache.get(id);
  transcriptCache.delete(id);
  if (cached?.text===text) {
    transcriptCache.set(id,cached);
    return cached;
  }
  let parsed=null;
  try { parsed=parseTranscript(text); } catch {   }
  const entry={text,parsed};
  if (text.length<=100_000) {
    transcriptCache.set(id,entry);
    if(transcriptCache.size>MAX_TRANSCRIPTS)transcriptCache.delete(transcriptCache.keys().next().value);
  }
  return entry;
}

function readTranscript(sessionId) {
  return openDb().prepare("SELECT id,original_text FROM sessions WHERE id=?").get(sessionId);
}

export function parsedTranscriptOf(session) {
  return transcriptEntry(session)?.parsed || null;
}

export function getParsedTranscript(sessionId) {
  return parsedTranscriptOf(readTranscript(sessionId));
}

function talkRatioOf(session) {
  const entry=transcriptEntry(session);
  if (!entry?.parsed) return null;
  if (entry.ratio===undefined) {
    try { entry.ratio=talkRatio(entry.parsed); } catch { entry.ratio=null; }
  }
  return entry.ratio;
}

export function getTalkRatioForSession(sessionId) {
  return talkRatioOf(readTranscript(sessionId));
}

export function clearTranscriptCaches() {
  transcriptCache.clear();
  ratiosBySource=new WeakMap();
}

let ratiosBySource=new WeakMap();
function readTalkRatios(db,sessions,materials) {
  const ratios={},needed=[];
  let ready=ratiosBySource.get(db);
  if(!ready)ratiosBySource.set(db,ready=new Map());
  for(const s of sessions){
    const stamp=materials.sources?.get(s.id)?.stamp;
    const hit=stamp&&ready.get(stamp);
    if(hit)ratios[s.id]=JSON.parse(hit);
    else needed.push(s.id);
  }
  if(needed.length){
    const q=db.prepare("SELECT id,date,original_text FROM sessions WHERE id IN (SELECT value FROM json_each(?))");
    for(const s of q.iterate(JSON.stringify(needed))){
      const ratio=talkRatioOf(s);
      if(!ratio)continue;
      ratios[s.id]=ratio;
      const stamp=materials.sources?.get(s.id)?.stamp;
      if(!stamp||stamp!==transcriptStamp(s))continue;
      const data=JSON.stringify(ratio);
      if(data.length<=2048){
        if(ready.size>=4096)ready.delete(ready.keys().next().value);
        ready.set(stamp,data);
      }
    }
  }
  return ratios;
}

export function loadCanonicalRollupInput(db = openDb(),{briefOnly=false,inspectModelRow=null}={}) {
  const sessions = db.prepare(`
    SELECT id, date, title, framework_tag, history_import, temporary_view
    FROM sessions
    WHERE in_rollup = 1 AND archived_at IS NULL AND temporary_view = 0
    ORDER BY date, created_at
  `).all();
  const ids = sessions.map((s) => s.id);

  const people = db.prepare("SELECT * FROM people").all();
  const aliases = db.prepare("SELECT person_id, alias FROM person_aliases").all();
  const owners=speakerOwners(db);
  const empty = {
    owners,
    sessions: [], facts: [], judgments: [], actions: [], scores: [],
    strengths: [], improvements: [], pendingItems: [], links: [], people, aliases, talkRatios: {}, conflictLinks: [],
  };
  if (!ids.length) return empty;
  const ph = ids.map(() => "?").join(",");

  const checkedRows=reviewedForRollup(db,!inspectModelRow);
  const materials=checkedRows.materials;
  const scores = briefOnly ? [] : db.prepare(`
    SELECT sc.dimension, sc.score, s.date, s.title, s.id AS session_id, COALESCE(sc.analysis_id,s.current_analysis_id) AS current_analysis_id
    FROM scores sc JOIN sessions s ON s.id = sc.session_id
    LEFT JOIN analyses a ON a.id = sc.analysis_id
    WHERE s.in_rollup = 1 AND s.archived_at IS NULL
      AND (sc.analysis_id IS NULL OR a.status = 'committed')
      AND (sc.analysis_id IS NULL OR a.version = (
        SELECT MAX(a2.version) FROM analyses a2 WHERE a2.session_id = s.id AND a2.status = 'committed'))
    ORDER BY s.date, sc.dimension
  `).all().filter(s=>!materialStatus(materials,s.current_analysis_id).scoresStale)
    .map(({current_analysis_id,...score})=>score);

  const verifiedText = ({title,source_ref,review_note,legacy_review_note,event_record,speech_note,source_segments,report_only,source_times,revision,source_key,basis_stamp,agreement_ids,obsolete_dates,review_warning,local_only,...row}) => row;
  const checked=row=>{inspectModelRow?.(row);return verifiedText(row);};
  const facts = checkedRows.facts.map(checked);
  const judgments = checkedRows.judgments.map(checked);
  const links = db.prepare(`SELECT session_id, person_id, role FROM session_people WHERE session_id IN (${ph})`).all(...ids);
  const assignment=actionScope(db,{approvedRows:checkedRows.actions,roster:{links,owners,people,aliases}});
  const actions=[];
  for(const action of checkedRows.actions){
    const duty=assignment(action);
    if(duty.assigned)actions.push({...verifiedText(action),...actionOwner(duty),ownerDept:duty.dept,revision:action.revision});
  }
  if(briefOnly)return {...empty,sessions,facts,judgments,actions,links};

  const strengths = [], improvements = [], pendingItems = [];

  const talkRatios=readTalkRatios(db,sessions,materials);

  const visible = new Set([...facts,...judgments].map(x=>x.id));
  const conflictLinks = listLinks({}).filter(l=>visible.has(l.a.id) && visible.has(l.b.id));
  return { sessions, facts, judgments, actions, scores, strengths, improvements, pendingItems, links, people, aliases, owners, talkRatios, conflictLinks };
}

export function briefPersonGroups(db=openDb()){
  const input=loadCanonicalRollupInput(db,{briefOnly:true});
  const {persons}=buildViews({...input,scoring:rollupScoring()});
  return {person:persons,meta:{sandbox:false}};
}

export function modelEvidenceGroups(db,allow){
  const allowed=new Set();
  const inspectModelRow=row=>{if(allow(row))allowed.add(row.id);};
  const input=loadCanonicalRollupInput(db,{briefOnly:true,inspectModelRow});
  const {persons,depts}=buildViews({...input,scoring:rollupScoring()});
  return {allowed,views:{person:persons,dept:depts}};
}

const pendingProjection=new WeakMap();
function pendingGroups(db) {
  const version=db.isTransaction===false
    ? db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version")
    : null;
  const stamp=version?.get();
  const saved=pendingProjection.get(db);
  if (stamp && saved?.local===stamp.local && saved.external===stamp.external) return saved;
  if (stamp&&saved)pendingProjection.delete(db);
  const input={
    sessions:db.prepare("SELECT id,date,title,framework_tag,history_import,temporary_view FROM sessions WHERE in_rollup=1 AND archived_at IS NULL AND temporary_view=0 ORDER BY date,created_at").all(),
    links:db.prepare("SELECT session_id,person_id,role FROM session_people").all(),
    people:db.prepare("SELECT * FROM people").all(),
    aliases:db.prepare("SELECT person_id,alias FROM person_aliases").all(),
    owners:speakerOwners(db),
    strengths:[], improvements:[], pendingItems:[], talkRatios:{}
  };

  const sessions=new Map(input.sessions.map(s=>[s.id,s]));
  let characters=0;
  for (const table of ["facts","judgments"]) {
    input[table]=[];
    const rows=db.prepare("SELECT t.id,t.session_id,t.content,t.speaker,t.dept_tag,t.local_only,t.speech_note,t.review_note,t.revision,"+
      "t.review_warning,t.report_only,t.source_key FROM "+table+" t JOIN sessions s ON s.id=t.session_id "+
      "WHERE t.analysis_id=s.current_analysis_id AND t.draft_state='review' AND t.in_rollup=0 "+
      "AND s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0 ORDER BY s.date DESC,t.rowid");
    for (const r of rows.iterate()) {
      const state=r.speech_note ? "已核对发言 · 事件待核" : r.report_only ? (r.review_note ? "已核对转述 · 仅本场" : "仅核对转述") : r.local_only ? "仅供查证" : r.review_warning ? "依据有变化" : "待核实";
      const priority=r.review_warning || r.dept_tag ? "conflict" : r.local_only || r.report_only ? "hypothesis" : !r.speech_note && !r.source_key ? "source" : "ordinary";
      characters+=r.content?.length||0;
      input[table].push({id:r.id,session_id:r.session_id,content:r.content,speaker:r.speaker,state,priority,rowVersion:r.revision});
    }
  }
  const {persons,depts}=buildViews({...input,scoring:rollupScoring(),waitingOnly:true,actions:[],scores:[],conflictLinks:[]});
  const names=new Set(), sharedNames=new Set();
  for (const p of input.people) {
    if (names.has(p.name)) sharedNames.add(p.name);
    names.add(p.name);
  }
  const reservedNames=new Set(input.people.filter(p=>names.has(p.id)).map(p=>p.id));
  const result={...stamp,persons,depts,sessions,sharedNames,reservedNames};
  const after=version?.get();
  const refs=[...persons,...depts].reduce((n,g)=>n+g.content.facts.length+g.content.judgments.length,0);
  if (stamp&&after.local===stamp.local&&after.external===stamp.external&&characters<=8_000_000&&refs<=200_000)
    pendingProjection.set(db,result);
  return result;
}

export function personSubjectKey(db,key){
  if(!key||typeof key!=="string")return null;
  const p=db.prepare(`SELECT id,name,
    EXISTS(SELECT 1 FROM people b WHERE b.name=a.name AND b.id<>a.id) AS shared,
    EXISTS(SELECT 1 FROM people b WHERE b.id=a.name AND b.id<>a.id) AS occupied,
    EXISTS(SELECT 1 FROM people b WHERE b.name=a.id AND b.id<>a.id) AS reverse
    FROM people a WHERE id=?`).get(key);
  if(!p)return db.prepare("SELECT id FROM people WHERE name=? LIMIT 2").all(key).length>1?null:key;
  if(p.shared||p.occupied&&p.reverse)return null;
  return p.occupied?p.id:p.name;
}

export function reviewDesk(scope, key, views, db=openDb(), {grouped=false,request=null}={}) {
  const {persons,depts,sessions,sharedNames,reservedNames}=pendingGroups(db);
  const groups=scope==="dept" ? depts : persons;
  const map=new Map(views.map(v=>[v.subject_key,{...v}]));
  function ensure(k,label=k) {
    if (!map.has(k)) map.set(k,{subject_key:k,subject_label:label,content:{counts:{}},session_ids:[],reviewOnly:true});
    return map.get(k);
  }
  for (const v of groups) {
    const group=ensure(v.subject_key,v.subject_label);
    const {facts,judgments}=v.content;
    group.waiting={facts:facts.length,judgments:judgments.length};
  }
  const counts=db.prepare("SELECT subject_key,count(*) n FROM insights WHERE scope=? AND status!='ignored' GROUP BY subject_key").all(scope);
  for (const r of counts) {
    if (scope==="person" && (sharedNames.has(r.subject_key)||reservedNames.has(r.subject_key))) continue;
    ensure(r.subject_key).insightTotal=r.n;
  }
  const list=[...map.values()];
  const selected=scope==="person"?personSubjectKey(db,key):key||(list.find(x=>x.subject_key!=="_unassigned") || list[0])?.subject_key;
  const current=groups.find(v=>v.subject_key===selected)?.content;
  const project=({row,attribution})=>{
    const s=sessions.get(row.session_id);
    return {id:row.id,session_id:row.session_id,date:s?.date||null,session:s?.title||null,
      content:row.content,speaker:scope==="person"?row.speaker||null:row.speaker,attribution,state:row.state,priority:row.priority};
  };
  return {views:list, sharedNames:scope==="person" ? [...sharedNames] : [],
    waiting:grouped?groupedWaiting(db,current,scope,selected,sessions,project,request):
      current ? {facts:current.facts.map(project),judgments:current.judgments.map(project)} : null};
}

function upsertRollup(db, kind, subjectKey, label, content, sessionIds, t) {
  const existing = db.prepare("SELECT id FROM rollup_views WHERE kind = ? AND subject_key = ?").get(kind, subjectKey);
  if (existing) {
    db.prepare(`
      UPDATE rollup_views SET subject_label = ?, content_json = ?, session_ids_json = ?, generated_at = ? WHERE id = ?
    `).run(label, JSON.stringify(content), JSON.stringify(sessionIds), t, existing.id);
  } else {
    db.prepare(`
      INSERT INTO rollup_views(id, kind, subject_key, subject_label, content_json, session_ids_json, generated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?)
    `).run("rv_" + crypto.randomUUID(), kind, subjectKey, label, JSON.stringify(content), JSON.stringify(sessionIds), t);
  }
}

const published=new WeakMap();
const viewStamp=db=>db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version").get();
export function rollupWrite(db){
  if(db.isTransaction)return null;
  const start=viewStamp(db);
  return {
    current(expectedChanges){
      const old=published.get(db),now=viewStamp(db);
      return db.isTransaction&&old?.external===now.external&&start.external===now.external&&
        old.local===start.local&&now.local===start.local+expectedChanges;
    },
    committed(){
      if(db.isTransaction)return;
      try{
        const now=viewStamp(db);
        if(now.external===start.external)published.set(db,now);
      }catch{published.delete(db);}
    }
  };
}

export function updateRollupAction(db,before,after){
  if(!before.in_rollup||!before.review_note||before.draft_state||!after.revision||before.revision===after.revision||
     !["open","done"].includes(before.status)||!["open","done"].includes(after.status))return false;
  const allowed=new Set(["status","outcome","revision","updated_at","completed_at","human_edited"]);
  if(Object.keys(before).some(key=>!allowed.has(key)&&before[key]!==after[key]))return false;

  const changes=[];
  const rows=db.prepare(`SELECT id,kind,content_json FROM rollup_views
    WHERE EXISTS (SELECT 1 FROM json_each(session_ids_json) WHERE value=?)`);
  for(const r of rows.iterate(before.session_id)){
    const data=JSON.parse(r.content_json);
    if(!Array.isArray(data.actions)||!Array.isArray(data.promises))return false;
    const matches=[...data.actions,...data.promises].filter(x=>x.id===before.id);
    if(!matches.length)continue;
    const [row]=matches;
    if(matches.length!==1||row.session_id!==before.session_id||row.revision!==before.revision||row.status!==before.status)return false;
    row.revision=after.revision;
    row.status=after.status;
    if(r.kind==="max"){
      data.counts.openActions=data.actions.filter(x=>x.status==="open").length;
    }
    changes.push([JSON.stringify(data),r.id]);
  }
  if(!changes.length)return true;
  const time=nowIso();
  const save=db.prepare("UPDATE rollup_views SET content_json=?,generated_at=? WHERE id=?");
  const start=viewStamp(db).local;
  for(const [body,id] of changes)save.run(body,time,id);
  return viewStamp(db).local===start+changes.length;
}

export function recomputeRollups() {
  const db = openDb();
  const publication=rollupWrite(db);
  syncJourneySources(db);
  const t = nowIso();
  holdUnverified(db);
  syncMaterialHolds(db);
  retireDependentJudgments(db);
  const built = buildViews({ ...loadCanonicalRollupInput(db), scoring: rollupScoring(), textEngine: TEXT_ENGINE });
  db.prepare("DELETE FROM rollup_views WHERE kind IN ('person','dept')").run();
  for (const v of built.persons) upsertRollup(db, "person", v.subject_key, v.subject_label, v.content, v.session_ids, t);
  for (const v of built.depts) upsertRollup(db, "dept", v.subject_key, v.subject_label, v.content, v.session_ids, t);
  upsertRollup(db, "max", "max", "访谈人 本人视角", built.max.content, built.max.session_ids, t);
  const scopes = new Map();
  for (const [scope, groups] of [["person",built.persons],["dept",built.depts]]) {
    for (const v of groups) if(scope==="person"?v.content.person||v.content.self:v.subject_key!=="_unassigned")scopes.set(scope+"|"+v.subject_key,
      new Set([...v.content.facts,...v.content.judgments].map(x=>x.id)));
  }
  suspendInsights(db,scopes);

  db.exec(`INSERT INTO meta(key,value) SELECT 'rollup_roster_revision',CAST(revision AS TEXT) FROM roster_revision WHERE id=1
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value`);
  db.prepare("UPDATE meta SET value='0' WHERE key='speaker_rollup_dirty' AND value='1'").run();
  publication?.committed();
  return { sessionCount: built.max.content.sessionCount };
}

export function getRollup(kind) {
  const db = openDb();

  const materials=materialSnapshot(db);
  const changed=db.prepare(`SELECT 1 FROM roster_revision WHERE id=1 AND (
    CAST(revision AS TEXT) IS NOT (SELECT value FROM meta WHERE key='rollup_roster_revision')
    OR (SELECT value FROM meta WHERE key='speaker_rollup_dirty')='1')`).get();
  if(changed || materials.pending.length || materials.pauses.length)
    return scopes.includes(kind) ? getComputedViews({scope:kind})[kind] : [];
  return db.prepare("SELECT * FROM rollup_views WHERE kind = ? ORDER BY subject_key").all(kind).map((r) => ({
    ...r,
    content: JSON.parse(r.content_json),
    session_ids: JSON.parse(r.session_ids_json),
  }));
}

function buildComputed(db,sandbox) {
  const input = loadCanonicalRollupInput(db);
  let legacy = null;
  if (sandbox) {
    legacy = loadLegacySandboxData(db, { talkRatioFor: getTalkRatioForSession });
    if (legacy) {
      input.sessions = [...input.sessions, ...legacy.sessions];

      input.scores.push(...legacy.scores.map(({rationale,...score})=>score));
      input.links = [...input.links, ...legacy.links];
      input.talkRatios = { ...input.talkRatios, ...legacy.talkRatios };
      input.legacySessionIds = legacy.legacySessionIds;
      input.sandbox = true;
    }
  }
  const built = buildViews({ ...input, scoring: rollupScoring(), textEngine: TEXT_ENGINE });
  const t = nowIso();
  const rows = (kind, arr) => arr.map((v) => ({
    id: "computed:" + kind + ":" + v.subject_key,
    kind,
    subject_key: v.subject_key,
    subject_label: v.subject_label,
    content: v.content,
    session_ids: v.session_ids,
    generated_at: t,
    computed: true,
  }));
  return {
    max: rows("max", [built.max]),
    person: rows("person", built.persons),
    dept: rows("dept", built.depts),
    meta: {
      hasItems: built.depts.some(d=>d.content.facts?.length||d.content.judgments?.length),
      sandbox: Boolean(sandbox && legacy),
      requestedSandbox: Boolean(sandbox),
      temporarySessionCount: db.prepare("SELECT COUNT(*) c FROM sessions WHERE temporary_view = 1 AND archived_at IS NULL").get().c,
      canonicalSessionCount: input.sessions.length - (legacy ? legacy.sessions.length : 0),
      legacySessionCount: legacy ? legacy.sessions.length : 0,
      legacySessionIds: legacy ? legacy.legacySessionIds : [],
      generatedAt: t,
      note: sandbox
        ? "试算：只临时并入历史场次、参与人和评分，不引用旧稿正文，未写入累计，不改变任何数据状态。"
        : "正式累计：只含已进入累计的场次。",
    },
  };
}

const computed=new WeakMap();
const scopes=["max","person","dept"];
const maxBytes=12*1024*1024;
function pack(data){
  const packed={meta:data.meta};
  let bytes=serialize(data.meta).length;
  if(bytes>maxBytes)return null;
  for(const kind of scopes){
    packed[kind]=[];
    for(const row of data[kind]){
      const buffer=serialize(row);
      bytes+=buffer.length;
      if(bytes>maxBytes)return null;
      packed[kind].push({subject_key:row.subject_key,buffer});
    }
  }
  return packed;
}

function project(data,scope,key,packed=false){
  const result={meta:structuredClone(data.meta)};
  for(const kind of scope?[scope]:scopes){
    const rows=key===undefined?data[kind]:data[kind].filter(r=>r.subject_key===key);
    result[kind]=packed?rows.map(r=>deserialize(r.buffer)):structuredClone(rows);
  }
  return result;
}

export function getComputedViews({sandbox=false,scope,key}={}){
  if((scope!==undefined||key!==undefined)&&!scopes.includes(scope))throw new TypeError("请指定有效的累计范围。");
  const db=openDb();
  const preview=Boolean(sandbox);

  if(db.isTransaction)return project(buildComputed(db,preview),scope,key);
  const stamp=db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version");
  const version=()=>{
    const row=stamp.get();
    return [row.local,row.external,nowIso().slice(0,10),process.env.TZ||"",new Date().getTimezoneOffset()].join("|");
  };
  for(let attempt=0;attempt<2;attempt++){
    const before=version();
    const old=computed.get(db);
    if(old&&old.stamp!==before)computed.delete(db);
    const cache=old?.stamp===before?old:{stamp:before};
    const name=preview?"preview":"official";
    let packed=cache[name],raw;
    if(!packed){
      raw=readWithMaterials(db,()=>buildComputed(db,preview),()=>null);
      if(!raw)continue;
      packed=pack(raw);
    }
    const result=project(packed||raw,scope,key,Boolean(packed));
    if(version()!==before){
      computed.delete(db);
      continue;
    }
    if(packed){
      cache[name]=packed;
      computed.set(db,cache);
    }
    return result;
  }
  throw Object.assign(new Error("累计资料刚有变化，请刷新后再查看。"),{code:"views_changed",statusCode:409});
}
