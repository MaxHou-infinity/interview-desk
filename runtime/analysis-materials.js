import {createHash} from "node:crypto";
import {evidenceGraph} from "./lineage.js";
import {clarificationRows} from "./links.js";
import {baseEvidence,checkedBasis,visibleCounts,retireDependentJudgments,suspendInsights} from "./review.js";
import {independentRecord,validRecord} from "./event-record.js";
import {parseBasedOn,stashReviewNote} from "./provenance.js";
import {isStrictReport} from "./action-state.js";

export const materialHash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const transcriptStamp=s=>materialHash([s.id,s.date,s.original_text]);

const installed=new WeakMap();
const empty={reports:new Map(),blocked:new Set(),pending:[],pauses:[]};
const tables=["facts","judgments","actions"];

export function installMaterialGuards(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS analysis_material_holds (
    analysis_id TEXT NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    reason TEXT NOT NULL, ref_id TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(analysis_id,reason,ref_id)
  );
  CREATE TABLE IF NOT EXISTS analysis_score_sources (
    analysis_id TEXT PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS material_source_change AFTER UPDATE OF date,original_text ON sessions
    WHEN (OLD.date IS NOT NEW.date OR OLD.original_text IS NOT NEW.original_text)
    AND EXISTS (SELECT 1 FROM analysis_materials)
    BEGIN
      INSERT OR IGNORE INTO analysis_material_holds(analysis_id,reason)
        SELECT a.id,'source' FROM analyses a JOIN analysis_materials m ON m.analysis_id=a.id WHERE a.session_id=NEW.id;
      UPDATE facts SET revision=lower(hex(randomblob(16))) WHERE session_id=NEW.id;
      UPDATE judgments SET revision=lower(hex(randomblob(16))) WHERE session_id=NEW.id;
      UPDATE actions SET revision=lower(hex(randomblob(16))) WHERE session_id=NEW.id;
    END;`);

  installed.set(db,{stamp:db.prepare(`SELECT total_changes() AS local,data_version AS external,
    EXISTS(SELECT 1 FROM analysis_materials) AS present FROM pragma_data_version`)});
  const snapshot=materialSnapshot(db);
  const changes=saveMaterialHolds(db,snapshot);
  if (changes) {
    retireDependentJudgments(db);
    suspendInsights(db);
    db.exec("DELETE FROM rollup_views");
    return;
  }

  if(snapshot!==empty && db.isTransaction){
    const handle=installed.get(db),initial=handle.stamp.get();
    return ()=>{
      const now=handle.stamp.get();
      if(!db.isTransaction && initial.local===now.local && initial.external===now.external)
        Object.assign(handle,{...initial,snapshot});
    };
  }
}

export function readWithMaterials(db,read,stale) {
  if(db.isTransaction)return read();
  const handle=installed.get(db);
  if(!handle){

    db.exec("BEGIN");
    try{return read();}finally{db.exec("ROLLBACK");}
  }
  const before=handle.stamp.get();
  materialSnapshot(db);
  db.exec("BEGIN");
  let value;
  try{
    handle.readOnly=true;
    value=read();
  }finally{
    delete handle.readOnly;
    db.exec("ROLLBACK");
  }
  const after=handle.stamp.get();
  return before.local===after.local && before.external===after.external?value:stale();
}

function parseRefs(m) {
  let refs;
  try {refs=JSON.parse(m.prior_refs);} catch {return null;}
  if (!Array.isArray(refs) || (m.context_mode==="solo" && refs.length)) return null;
  const ids=new Set();
  for(const item of refs) {
    if (!Array.isArray(item) || ![2,3].includes(item.length) || typeof item[0]!=="string" || !item[0] ||
        typeof item[1]!=="string" || !item[1] || ids.has(item[0]) ||
        (item.length===3 && item[2]!==null && typeof item[2]!=="string")) return null;
    ids.add(item[0]);
  }
  return refs;
}

const messages={
  source:"本场原稿或访谈日期已改变。",
  corrections:"这版分析使用的澄清已变化。",
  prior:"这版分析使用的前序记录已撤回或变更。",
  invalid:"无法完整核对当时的输入记录。"
};
function flag(report,reason,refId="",pending) {
  const key=reason+"|"+refId;
  if(report.seen.has(key)) return;
  report.seen.add(key);
  report.reasons.add(reason);
  if(reason==="prior") report.badRefs.add(refId);
  pending?.push([report.id,reason,refId]);
}

export function carryScoreSource(db,id,previousId) {
  db.prepare(`INSERT INTO analysis_score_sources(analysis_id,source_id)
    VALUES(?,COALESCE((SELECT source_id FROM analysis_score_sources WHERE analysis_id=?),?))
    ON CONFLICT(analysis_id) DO UPDATE SET source_id=excluded.source_id`).run(id,previousId,previousId);
}

export function materialStatus(snapshot,id) {
  const report=snapshot.reports.get(id);
  const origin=snapshot.scoreSources?.get(id);
  const inherited=origin && (origin.missing || snapshot.reports.get(origin.source_id)?.reasons.size);
  const unavailable=report?.reasons.size || inherited;
  const scores=unavailable ? {scoresStale:true,scoreMessage:inherited ?
    "沿用评分的原始分析已失效。旧分仅供回看，不参与统计，请重新分析。" :
    "本版分析已失效。旧分仅供回看，不参与统计。"} : {};
  if(!report)return {status:"historical",...scores};
  const details={mode:report.mode,records:report.refs.length,withCorrections:!!report.correction,...scores};
  if(!report.reasons.size)return {status:"current",...details};
  const reasons=[...report.reasons];
  const message=reasons.map(k=>messages[k]).join("")+
    "原报告仅供回看。受影响的条目已暂停，请核对最新材料并重新分析。";
  return {status:"stale",...details,reasons,message};
}

function localPromise(report,row) {
  if (!isStrictReport(report.prompt) || row.original_kind!=="promise" || row.kind!=="promise" ||
      !row.agreement_seal || !row.source_times || row.source_times==="[]") return false;
  return row.agreement_seal===JSON.stringify([row.content,row.owner,row.due,row.kind]);
}

export function materialIssue(snapshot,table,row,{allowNewProof=false}={}) {
  const report=snapshot.reports.get(row.analysis_id);
  if (!report || row.origin==="clarification") return null;
  for(const k of ["invalid","source","corrections"]) {
    if (report.reasons.has(k)) return messages[k]+"请核对最新材料并重新分析。";
  }
  const refs=parseBasedOn(row.based_on);
  if(refs.length && /\b(?:fact|judgment|f|j)\s*[:：]\s*[\da-z_-]+/i.test(row.content) &&
      refs.some(id=>!report.refIds.has(id)))return "本条引用未列入当时的分析材料。请核对原件并重新分析。";
  if(refs.some(id=>report.badRefs.has(id))) return "本条直接引用的前序版本已失效。请核对原件并重新分析。";
  if(!report.badRefs.size)return null;
  if(allowNewProof && table!=="actions")return null;
  const otherRef=refs.length && refs.every(id=>report.refIds.has(id));
  if(table==="actions" ? localPromise(report,row) :
    (otherRef || independentRecord(row)) && validRecord(row))return null;
  return "前序材料已变化，本条缺少可独立核对的依据。请重新分析或另行核实原件。";
}

function sourceStamps(db,previous){
  const out=new Map(),dirty=[];
  for(const r of db.prepare(`SELECT s.id,s.date,v.transcript FROM sessions s
    LEFT JOIN source_revisions v ON v.session_id=s.id WHERE s.id IN
    (SELECT a.session_id FROM analyses a JOIN analysis_materials m ON m.analysis_id=a.id)`).iterate()){
    const prior=previous?.get(r.id);
    if(prior && prior.date===r.date && prior.transcript===r.transcript)out.set(r.id,prior);
    else {out.set(r.id,r);dirty.push(r.id);}
  }
  if(dirty.length)for(const s of db.prepare(`SELECT id,date,original_text FROM sessions
    WHERE id IN (SELECT value FROM json_each(?))`).iterate(JSON.stringify(dirty)))out.get(s.id).stamp=transcriptStamp(s);
  return out;
}

function buildSnapshot(db,previous) {
  const reports=new Map(),pending=[],blocked=new Set(),pauses=[];
  const scoreSources=new Map();
  for(const r of db.prepare(`SELECT sc.*,a.id IS NULL AS missing FROM analysis_score_sources sc
    JOIN analyses target ON target.id=sc.analysis_id
    LEFT JOIN analyses a ON a.id=sc.source_id AND a.session_id=target.session_id`).iterate())
    scoreSources.set(r.analysis_id,r);
  const sources=sourceStamps(db,previous);
  const snapshot={reports,pending,blocked,pauses,scoreSources,sources};
  const rows=db.prepare(`SELECT m.*,a.session_id,a.status,a.prompt_version FROM analysis_materials m
    JOIN analyses a ON a.id=m.analysis_id`).all();
  const inputs=new Map(db.prepare("SELECT analysis_id,revisions FROM clarification_inputs").all().map(r=>[r.analysis_id,r.revisions]));
  const saved=new Map();
  for(const r of db.prepare("SELECT * FROM analysis_material_holds").iterate()){
    if(!saved.has(r.analysis_id))saved.set(r.analysis_id,[]);
    saved.get(r.analysis_id).push(r);
  }
  let needsGraph=false;
  for(const row of rows) {
    const refs=parseRefs(row);
    const report={id:row.analysis_id,session:row.session_id,mode:row.context_mode,prompt:row.prompt_version,
      correction:row.correction_stamp,refs:refs||[],refIds:new Set(refs?.map(x=>x[0])),
      reasons:new Set(),badRefs:new Set(),seen:new Set()};
    reports.set(report.id,report);
    for(const h of saved.get(report.id)||[])flag(report,h.reason,h.ref_id);
    if(!refs)flag(report,"invalid","",pending);
    if(sources.get(report.session)?.stamp!==row.source_stamp)flag(report,"source","",pending);
    if(refs?.length || row.correction_stamp)needsGraph=true;
  }
  const onlyRefs=!needsGraph && ![...reports.values()].some(r=>r.reasons.size);
  const graph=evidenceGraph(db),origins=new Map();

  const originsNeeded=new Set();
  let hasCorrections=false;
  for(const report of reports.values()){
    if(report.correction)hasCorrections=true;
    for(const [id,,date] of report.refs)if(date!==undefined)originsNeeded.add(id);
  }
  if(hasCorrections)for(const {fact_id} of db.prepare("SELECT fact_id FROM clarifications WHERE status='clarified' AND fact_id IS NOT NULL").iterate())
    originsNeeded.add(fact_id);
  if(originsNeeded.size){
    const ids=JSON.stringify([...originsNeeded]);
    for(const table of ["facts","judgments"])for(const r of db.prepare(`SELECT t.id,t.revision,s.date
      FROM ${table} t JOIN sessions s ON s.id=t.session_id WHERE t.id IN (SELECT value FROM json_each(?))`).iterate(ids))origins.set(r.id,r);
  }

  const active=[];
  for(const table of tables) for(const row of db.prepare(`SELECT t.* FROM ${table} t
    JOIN analysis_materials m ON m.analysis_id=t.analysis_id
    WHERE t.origin!='clarification' AND (t.in_rollup=1 OR length(trim(t.review_note))>0)
    ${onlyRefs ? "AND t.based_on IS NOT NULL":""}`).iterate())
    active.push({table,row});
  const basis=needsGraph?checkedBasis(db):null;
  for(;;){
    const valid=needsGraph ? baseEvidence(db,graph,blocked,basis) : null;
    const corrections=new Map();
    let checked;
    for(const report of reports.values()){
      if(report.correction && !report.reasons.has("corrections")){
        checked??=new Map([...valid].map(id=>[id,origins.get(id)?.revision]));
        if(!corrections.has(report.session))corrections.set(report.session,clarificationRows(db,report.session,checked));

        let used=corrections.get(report.session);
        if(inputs.has(report.id)){
          let revisions;
          try{revisions=JSON.parse(inputs.get(report.id));}catch{revisions=null;}
          if(!Array.isArray(revisions)||!revisions.every(r=>typeof r==="string"&&r))flag(report,"corrections","",pending);
          else{
            const available=new Map(used.map(c=>[c.revision,c]));
            used=revisions.map(r=>available.get(r));
          }
        }
        if(materialHash(used)!==report.correction)flag(report,"corrections","",pending);
      }
      for(const [id,version,date] of report.refs) {
        if (report.badRefs.has(id))continue;
        if (!valid.has(id) || graph.version(id)!==version || graph.dependsOnSession(id,report.session) ||
            (date!==undefined && origins.get(id)?.date!==date))flag(report,"prior",id,pending);
      }
    }
    let changed=false;
    for(const {table,row} of active){
      if(blocked.has(row.id))continue;
      const issue=materialIssue(snapshot,table,row);
      if(!issue)continue;
      blocked.add(row.id);
      pauses.push([table,row.id,issue]);
      if(valid?.has(row.id))changed=true;
    }
    if(!changed) {
      snapshot.valid=valid;
      if(basis)snapshot.counts=Object.freeze(visibleCounts(db,snapshot,basis,graph));
      return snapshot;
    }
  }
}

export function materialSnapshot(db) {
  const handle=installed.get(db);
  if(!handle)return empty;
  const stamp=handle.stamp.get();
  if(!stamp.present)return empty;

  const stable=db.isTransaction===false;
  if((stable||handle.readOnly) && handle.local===stamp.local && handle.external===stamp.external)return handle.snapshot;
  const snapshot=buildSnapshot(db,handle.external===stamp.external?handle.snapshot?.sources:null);
  if(stable)Object.assign(handle,{local:stamp.local,external:stamp.external,snapshot});
  return snapshot;
}

export function syncMaterialHolds(db) { return saveMaterialHolds(db,materialSnapshot(db)); }
function saveMaterialHolds(db,snapshot) {
  if (!snapshot.pending.length && !snapshot.pauses.length) return 0;
  const save=db.prepare("INSERT OR IGNORE INTO analysis_material_holds(analysis_id,reason,ref_id) VALUES(?,?,?)");
  let changed=0;
  for(const args of snapshot.pending)changed+=save.run(...args).changes;
  const statements=new Map();
  for(const [table,id,issue] of snapshot.pauses) {
    if(!statements.has(table))statements.set(table,db.prepare(`UPDATE ${table} SET ${stashReviewNote},
      review_note='',in_rollup=0,draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,
      review_warning=CASE WHEN length(trim(review_warning))>0 THEN review_warning||char(10)||? ELSE ? END
      WHERE id=?`));
    changed+=statements.get(table).run(issue,issue,id).changes;
  }
  return changed;
}
