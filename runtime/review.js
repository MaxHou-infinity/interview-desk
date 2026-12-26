import {recordScope,containsRecord} from "./record-scope.js";
import {hasAttribution} from "./attribution.js";
import {isStructuralLabel} from "./textsim.js";
import {bindSpeaker,speakerMatcher,speakerWarning} from "./speaker-match.js";
import {editReferenceIssue} from "./edit-policy.js";
import {resolveReferences,reviewReferenceIssue} from "./time-reference.js";
import { isNonObligationKind, promiseScopeIssue } from "./parse-facts.js";
import { validRecord, recordOrigin } from "./event-record.js";
import { createHash } from "node:crypto";
import { bindAgreements, parseBasedOn, pauseRelated, stashReviewNote } from "./provenance.js";
import { isStrictReport } from "./action-state.js";
import {nextCheckTime} from "./identity.js";
import { actionDue, scopedActionDue, sourceDateDisagrees } from "./action-date.js";
import { evidenceGraph } from "./lineage.js";
import { materialSnapshot,materialStatus } from "./analysis-materials.js";
import { parseTranscript } from "./transcript.js";
import { uncertainty, unsupportedAssertion, sourceKey, statementKey, reportOnly, unsupportedInsight, wrongPersonalSubject, directSupportIssue } from "./source-policy.js";
export { parseBasedOn };

const recordProofs=new WeakMap();
function recordChecked(db,r){
  if(!r.event_record||!r.source_key)return false;
  const key=createHash("sha256").update(JSON.stringify([r.id,r.session_id,r.analysis_id,r.content,
    r.timepoint,r.speaker,r.report_only,r.event_record,r.source_key,r.revision])).digest("hex");
  let proofs=recordProofs.get(db);
  if(!proofs)recordProofs.set(db,proofs=new Set());
  if(proofs.has(key))return true;
  if(!validRecord(r))return false;
  if(proofs.size>=16384)proofs.clear();
  proofs.add(key);
  return true;
}
export function holdUnverified(db, sessionId = null) {
  const held = {facts:0,judgments:0,actions:0};

  for (const table of ["facts","judgments","actions"]) {
    const pause=db.prepare("UPDATE "+table+" SET in_rollup=0,draft_state='review',legacy_review_note=coalesce(legacy_review_note,review_note),review_note='' WHERE id=?");
    for (const row of db.prepare("SELECT * FROM "+table+" WHERE in_rollup=1"+(sessionId ? " AND session_id=?" : "")).all(...(sessionId?[sessionId]:[]))) {
      if (row.origin==="clarification") {
        if (!recordChecked(db,row) || reportOnly(row.content) || uncertainty(row.content) || unsupportedAssertion(row.content,"") || !row.source_key || sourceKey(row.review_note)!==row.source_key) {
          db.prepare("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE id=?").run(row.id);
          db.prepare("UPDATE clarifications SET status='open' WHERE fact_id=? AND status='clarified'").run(row.id);
        }
      } else if (table==="actions" && (isNonObligationKind(row.kind)||isNonObligationKind(row.original_kind))) held[table]+=pause.run(row.id).changes;
      else if (row.review_note && ((table!=="actions" && !recordChecked(db,row)) || row.report_only || uncertainty(row.content))) held[table]+=pause.run(row.id).changes;
    }
  }
  for (const table of ["facts", "judgments", "actions"]) {
    const except = table === "facts" ? " AND origin != 'clarification'" : "";
    held[table] += db.prepare("UPDATE " + table + " SET in_rollup=0, draft_state='review', review_note=CASE WHEN local_only IS NOT NULL OR review_warning IS NOT NULL THEN '' ELSE review_note END " +
      "WHERE in_rollup=1 AND (trim(coalesce(review_note,''))='' OR local_only IS NOT NULL OR review_warning IS NOT NULL)" + except +
      (sessionId ? " AND session_id=?" : "")).run(...(sessionId ? [sessionId] : [])).changes;
  }
  retireStaleClarifications(db, sessionId);
  return held;
}

function activeClarification(db) {

  const proof=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('clarification_proofs','conflict_proofs')").all().map(r=>r.name);
  const question=proof.includes("clarification_proofs")?`AND c.category='business' AND EXISTS(
    SELECT 1 FROM clarification_proofs p JOIN analyses a ON a.id=p.analysis_id
     WHERE p.clarification_id=c.id AND p.held=0 AND p.fact_revision=t.revision
       AND a.session_id=c.session_id AND a.version=p.analysis_version AND a.status IN ('committed','superseded'))`:"";
  const link=proof.includes("conflict_proofs")?`AND EXISTS(
    SELECT 1 FROM conflict_proofs p WHERE p.link_id=l.id AND p.conclusion_revision=t.revision)`:"";
  return `(t.origin='clarification' AND t.source_key IS NOT NULL AND (
  EXISTS(SELECT 1 FROM clarifications c WHERE c.fact_id=t.id AND c.session_id=t.session_id AND c.status='clarified' AND c.note=t.content ${question})
  OR EXISTS(SELECT 1 FROM fact_links l WHERE l.clarification_fact_id=t.id AND l.status='resolved' AND l.note=t.content ${link})
))`;
}

export function retireStaleClarifications(db, sessionId = null) {
  db.prepare(`UPDATE facts AS t SET in_rollup=0, draft_state='superseded'
    WHERE t.origin='clarification' AND t.in_rollup=1 AND NOT ${activeClarification(db)}` +
    (sessionId ? " AND t.session_id=?" : "")).run(...(sessionId ? [sessionId] : []));
}

function candidates(db, table, sessionId = null, { includeTagged = false } = {}, lightweight=false) {
  const clarified = table === "facts" ? activeClarification(db) : "0";
  const fields=lightweight?"t.id,t.session_id,t.analysis_id,t.content,t.speaker,t.timepoint,t.revision,t.origin,t.report_only,t.based_on,t.basis_stamp,t.source_key,t.event_record":"t.*";
  const binding=table!=="actions"&&hasAttribution(db);
  return db.prepare(`SELECT ${fields}${binding&&!lightweight?", b.person_id AS attributedPersonId":""}
    FROM ${table} t JOIN sessions s ON s.id=t.session_id
    ${binding?"LEFT JOIN attribution_bindings b ON b.item_id=t.id":""}
    WHERE ${binding?"(b.item_id IS NULL OR (b.held=0 AND b.session_id=t.session_id AND b.item_type='"+table+"' AND b.label=trim(t.speaker))) AND":""} s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0 AND t.in_rollup=1
      AND (${clarified} OR (t.origin!='clarification' AND length(trim(t.review_note))>0 AND t.analysis_id=s.current_analysis_id))
      AND t.report_only IS NULL AND t.local_only IS NULL AND t.review_warning IS NULL AND t.draft_state IS NULL ${table === "actions" || includeTagged ? "" : "AND t.dept_tag IS NULL"}` +
    (sessionId ? " AND t.session_id=?" : "") + " ORDER BY t.created_at,t.id")
    .all(...(sessionId ? [sessionId] : [])).filter(r=>!uncertainty(r.content) && (table==="actions" ? !isNonObligationKind(r.kind)&&!isNonObligationKind(r.original_kind) : recordChecked(db,r)));
}

export function availableEvidence(db, graph=evidenceGraph(db)) {
  const snapshot=materialSnapshot(db);
  return snapshot.valid ? new Set(snapshot.valid) : baseEvidence(db,graph,snapshot.blocked);
}

export function checkedBasis(db){
  return {facts:candidates(db,"facts",null,{},true),judgments:candidates(db,"judgments",null,{},true)};
}

export function baseEvidence(db, graph, blocked, basis=checkedBasis(db)) {
  const ids = new Set();
  const byConclusion = new Map(db.prepare("SELECT clarification_fact_id,a_id,b_id FROM fact_links WHERE status='resolved' AND clarification_fact_id IS NOT NULL")
    .all().map(r=>[r.clarification_fact_id,[r.a_id,r.b_id]]));
  let pending = [];
  for (const f of basis.facts) {
    if (blocked.has(f.id) || graph.basisStamp(f)!==f.basis_stamp) continue;
    const refs = [...(byConclusion.get(f.id) || []),...parseBasedOn(f.based_on)];
    if (refs.length) pending.push({id:f.id,refs});
    else ids.add(f.id);
  }
  for (const j of basis.judgments) if (!blocked.has(j.id) && graph.basisStamp(j)===j.basis_stamp) pending.push({id:j.id,refs:parseBasedOn(j.based_on)});
  while (pending.length) {
    const blocked = pending.filter(({id,refs}) => {
      if (refs.some(ref => !ids.has(ref))) return true;
      ids.add(id);
      return false;
    });
    if (blocked.length === pending.length) break;
    pending = blocked;
  }
  return ids;
}

function projectReviewed(db,snapshot,candidates,knownGraph) {
  const rows=candidates.filter(r=>!snapshot.blocked.has(r.id));

  if (!rows.some(x=>x.based_on || x.basis_stamp!=null || x.origin==="clarification")) return rows;
  const graph=knownGraph||evidenceGraph(db);
  const valid=snapshot.valid||baseEvidence(db,graph,snapshot.blocked);
  return rows.filter(x => x.origin==="clarification" ? valid.has(x.id) :
    graph.basisStamp(x)===x.basis_stamp && parseBasedOn(x.based_on).every(ref=>valid.has(ref)));
}

export function reviewedRows(db, table, sessionId = null, options = {}) {
  const snapshot=materialSnapshot(db);
  return projectReviewed(db,snapshot,candidates(db,table,sessionId,options));
}

export function reviewedForRollup(db,includeActions=true) {
  const materials=materialSnapshot(db);
  const read=table=>projectReviewed(db,materials,candidates(db,table));
  return {materials,facts:read("facts"),judgments:read("judgments"),actions:includeActions?read("actions"):[]};
}

export function visibleCounts(db,snapshot,basis,graph) {
  const visible=rows=>projectReviewed(db,snapshot,rows,graph).filter(r=>!isStructuralLabel(r.content)).length;
  return {viewFacts:visible(basis.facts),viewJudgments:visible(basis.judgments)};
}

function identifiers(row) {
  return [...new Set([recordOrigin(row),row.source_key].filter(Boolean))];
}
function repeated(row,other) {
  if (row.id===other.id) return false;
  const clarified=row.origin==="clarification" || other.origin==="clarification";
  const key=r=>statementKey(clarified ? {...r,speaker:null} : r);
  if (key(row)===key(other)) return true;

  const keys=identifiers(row);
  return identifiers(other).some(k=>keys.includes(k));
}

export function rememberOrigin(db,row,table=null) {
  if (!row?.id || !row.content) return;
  const save=db.prepare("INSERT OR IGNORE INTO evidence_origins(signature,root_id) VALUES(?,?)");
  const exists=db.prepare("SELECT 1 FROM evidence_origins WHERE signature=?");
  const register=k=>{
    const sig=signature(k);

    if (!row.based_on || !exists.get(sig)) save.run(sig,row.id);
  };
  register("statement:"+statementKey(row));
  const anonymous=statementKey({...row,speaker:null});
  register("anonymous:"+anonymous);
  if (row.origin==="clarification") register("clarified:"+anonymous);
  for (const key of identifiers(row)) register("source:"+key);

  if (table && row.origin==="legacy" && !row.based_on) {
    const key=legacyProof(db,table,row);
    if (key) register("legacy-checked:"+key);
  }
}
const signature=k=>createHash("sha256").update(k).digest("hex");

function legacyMaterial(db,id) {
  const doc=db.prepare(`SELECT s.id,s.title,s.date,s.source_filename,s.original_text,a.id AS aid,a.version,a.content_md
    FROM sessions s JOIN analyses a ON a.session_id=s.id AND a.id=s.current_analysis_id
    WHERE s.id=? AND s.history_import=1 AND s.promoted_at IS NOT NULL AND s.in_rollup=1
    AND s.temporary_view=0 AND s.archived_at IS NULL AND a.prompt_version='legacy-import-undecided'
    AND a.status='committed'`).get(id);
  if (!doc?.content_md) return null;
  const people=db.prepare(`SELECT p.id,p.employee_id,p.name FROM people p JOIN session_people l ON l.person_id=p.id
    WHERE l.session_id=? ORDER BY p.id`).all(id);
  return signature(JSON.stringify([doc,people]));
}
function legacySlot(material,table,r) {
  return signature(JSON.stringify(["legacy-item",material,table,r.analysis_id,r.analysis_version,
    r.source_ref,r.title,r.kind,r.speaker,r.timepoint,r.content]));
}
const hasOrigin=(db,key,id)=>Boolean(db.prepare("SELECT 1 FROM evidence_origins WHERE signature=? AND root_id=?").get(key,id));

export function registerLegacyItems(db,id) {
  const material=legacyMaterial(db,id);
  if (!material) return;
  const save=db.prepare("INSERT OR IGNORE INTO evidence_origins(signature,root_id) VALUES(?,?)");
  const slots=new Map();
  for (const table of ["facts","judgments"]) {
    for (const r of db.prepare("SELECT * FROM "+table+" WHERE session_id=? AND origin='legacy'").all(id)) {
      const key=legacySlot(material,table,r);

      slots.set(key,slots.has(key) ? null : r.id);
    }
  }
  for (const [key,rowId] of slots) if (rowId) save.run(key,rowId);
}

function legacyProof(db,table,row,material=legacyMaterial(db,row.session_id)) {
  if (!material || row.origin!=="legacy" || row.based_on || row.text_edited || !validRecord(row)) return null;
  const slot=legacySlot(material,table,row);
  if (!hasOrigin(db,slot,row.id)) return null;

  const {stamp,independenceNote,...record}=JSON.parse(row.event_record);
  return signature(JSON.stringify([slot,record]));
}

export function retireLegacyItems(db,id) {
  const material=legacyMaterial(db,id);
  if (!material) return;
  const save=db.prepare("INSERT OR IGNORE INTO evidence_origins(signature,root_id) VALUES(?,?)");
  for (const table of ["facts","judgments"]) {
    for (const r of reviewedRows(db,table,id)) {
      const key=legacyProof(db,table,r,material);
      if (key && hasOrigin(db,signature("legacy-checked:"+key),r.id)) save.run(signature("legacy-removed:"+key),r.id);
    }
  }
}

export function recheckLegacyOrigin(db,table,row) {
  if (row.origin!=="legacy" || row.human_edited) return false;
  const known=knownOriginals(db,row);
  if (known.size!==1) return false;
  const [oldId]=known;
  const key=legacyProof(db,table,row);
  if (!key || !hasOrigin(db,signature("legacy-removed:"+key),oldId)
      || db.prepare("SELECT 1 FROM "+table+" WHERE id=?").get(oldId)) return false;
  return transferOrigin(db,row,oldId);
}

export function recheckAnalysisOrigin(db,table,row) {
  if(row.origin!=="analysis" || row.text_edited || !validRecord(row))return false;
  const known=knownOriginals(db,row);
  if(known.size!==1)return false;
  const [oldId]=known;
  const old=db.prepare("SELECT * FROM "+table+" WHERE id=? AND session_id=? AND origin='analysis' "+
    "AND in_rollup=0 AND draft_state='superseded' AND analysis_version<?").get(oldId,row.session_id,row.analysis_version);
  if(!old || old.text_edited || old.dept_tag || old.local_only || old.report_only ||
      !(old.review_note || old.legacy_review_note) || !validRecord(old))return false;
  const materials=materialSnapshot(db);
  if(materialStatus(materials,row.analysis_id).status!=="current" ||
     materialStatus(materials,old.analysis_id).status!=="stale")return false;
  if(["content","speaker","timepoint","source_ref","kind","title","source_key","based_on"].some(k=>old[k]!==row[k]))return false;
  const proof=r=>{
    const {stamp,independenceNote,...record}=JSON.parse(r.event_record);
    return JSON.stringify(record);
  };
  if(proof(old)!==proof(row))return false;
  const duplicate=db.prepare("SELECT 1 FROM "+table+" WHERE analysis_id=? AND id<>? AND content=? AND speaker IS ? AND timepoint IS ?");
  if([row,old].some(r=>duplicate.get(r.analysis_id,r.id,r.content,r.speaker,r.timepoint)))return false;
  return transferOrigin(db,row,oldId);
}

function transferOrigin(db,row,oldId) {
  const keys=["statement:"+statementKey(row),"anonymous:"+statementKey({...row,speaker:null}),
    ...identifiers(row).map(k=>"source:"+k)].map(signature);
  if (keys.some(k=>!hasOrigin(db,k,oldId) || hasOrigin(db,k,row.id))) return false;
  const move=db.prepare("UPDATE evidence_origins SET root_id=? WHERE root_id=? AND signature=?");
  for (const k of keys) move.run(row.id,oldId,k);
  return true;
}

function knownOriginals(db,row) {
  const find=db.prepare("SELECT root_id FROM evidence_origins WHERE signature=? AND root_id<>?");
  const keys=["statement:"+statementKey(row),"clarified:"+statementKey({...row,speaker:null})];
  for (const k of identifiers(row)) keys.push("origin:"+k,"source:"+k);
  if (row.origin==="clarification") keys.push("anonymous:"+statementKey({...row,speaker:null}));
  return new Set(keys.flatMap(k=>find.all(signature(k),row.id || "").map(r=>r.root_id)));
}

export function retiredOriginal(db,row) {
  return Boolean(knownOriginals(db,row).size);
}

export function matchingOriginal(db,row) {
  const graph=evidenceGraph(db);
  const matches=["facts","judgments"].flatMap(table=>reviewedRows(db,table)).filter(r=>repeated(row,r));
  if (!matches.length) return null;

  const rootSet=r=>JSON.stringify(graph.roots(r.id).sort());
  const root=rootSet(matches[0]);
  if (matches.some(r=>rootSet(r)!==root)) return {conflict:true};

  const known=knownOriginals(db,row);
  for (const r of matches) known.delete(r.id);
  if (known.size) return {conflict:true};
  return matches.find(r=>graph.roots(r.id).includes(r.id)) || matches[0];
}

export function migrateReviews(db) {
  const rows=["facts","judgments"].flatMap(table=>reviewedRows(db,table).map(r=>({...r,table})))
    .sort((a,b)=>String(a.updated_at).localeCompare(String(b.updated_at)) || a.id.localeCompare(b.id));
  const seen=[];
  for (const r of rows) {
    if (r.based_on) continue;
    const prior=seen.find(x=>repeated(r,x));
    if (!prior) { rememberOrigin(db,r); seen.push(r); continue; }
    if (r.origin==="clarification") {
      db.prepare("UPDATE clarifications SET status='open' WHERE fact_id=?").run(r.id);
      db.prepare("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE id=?").run(r.id);
    } else {
      db.prepare("UPDATE "+r.table+" SET based_on=?,in_rollup=0,draft_state='review',legacy_review_note=coalesce(legacy_review_note,review_note),review_note='',review_warning='同一原始记录已有核实版本，请重新核对引用。' WHERE id=?")
        .run(JSON.stringify([prior.id]),r.id);
    }
  }
  const evidence=db.prepare("SELECT evidence_id FROM insight_evidence WHERE insight_id=?");
  const content=new Map(rows.map(r=>{
    let proofSubject=null;
    try { proofSubject=JSON.parse(r.event_record)?.subject; } catch {   }
    return [r.id,{speaker:r.speaker,proofSubject,content:r.content}];
  }));
  for (const i of db.prepare("SELECT * FROM insights WHERE status='confirmed'").all()) {
    const refs=evidence.all(i.id).map(e=>content.get(e.evidence_id)||{content:""});
    if (wrongPersonalSubject(i,refs) || unsupportedInsight(i,refs.map(e=>e.content)))
      db.prepare("UPDATE insights SET status='review' WHERE id=?").run(i.id);
  }
}

function bindPendingCopies(db,graph,ids) {
  if (!ids.size) return;
  const index=new Map();
  let clarified=false;
  const tables=["facts","judgments"];
  for (const table of tables) {
    for (const r of db.prepare("SELECT id,speaker,content,origin FROM "+table+" WHERE in_rollup=1 AND based_on IS NULL").all()) {
      if (!ids.has(r.id) || !graph.roots(r.id).includes(r.id)) continue;
      index.set("statement:"+statementKey(r),r.id);
      if (r.origin==="clarification"){ clarified=true; index.set("clarified:"+statementKey({...r,speaker:null}),r.id); }
    }
  }
  for (const table of tables) {
    const bind=db.prepare("UPDATE "+table+" SET based_on=? WHERE id=?");
    const rows=db.prepare("SELECT t.id,t.speaker,t.content FROM "+table+" t JOIN sessions s ON t.session_id=s.id "+
      "WHERE t.draft_state='review' AND t.based_on IS NULL AND t.report_only IS NULL AND t.local_only IS NULL "+
      "AND t.analysis_id=s.current_analysis_id AND s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0").all();
    for (const row of rows) {
      const refs=[index.get("statement:"+statementKey(row)),clarified&&index.get("clarified:"+statementKey({...row,speaker:null}))].filter(Boolean);
      if (refs.length) bind.run(JSON.stringify([...new Set(refs)]),row.id);
    }
  }
}

export function retireDependentJudgments(db) {
  const graph=evidenceGraph(db);
  const ids = availableEvidence(db,graph);
  bindPendingCopies(db,graph,ids);

  const reopen = db.prepare("UPDATE fact_links SET status='candidate', clarification_fact_id=NULL WHERE id=?");
  const retire = db.prepare("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE id=? AND origin='clarification'");
  for (const l of db.prepare("SELECT id,a_id,b_id,clarification_fact_id FROM fact_links WHERE status='resolved' AND clarification_fact_id IS NOT NULL").all()) {
    if (ids.has(l.a_id) && ids.has(l.b_id) && ids.has(l.clarification_fact_id)) continue;
    retire.run(l.clarification_fact_id);
    reopen.run(l.id);
  }
  for (const table of ["facts","judgments","actions"]) {
    const hold = db.prepare("UPDATE "+table+" SET "+stashReviewNote+",review_note='',in_rollup=0,draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END WHERE id=?");
    for (const row of db.prepare("SELECT id,based_on,basis_stamp FROM "+table+" WHERE (in_rollup=1 OR length(review_note)>0) AND (based_on IS NOT NULL OR basis_stamp IS NOT NULL)").all()) {
      if (graph.basisStamp(row)!==row.basis_stamp || parseBasedOn(row.based_on).some(ref => !ids.has(ref))) hold.run(row.id);
    }
  }
}

function staleInsightIds(db, scopes = null) {
  const rows = db.prepare("SELECT i.id,i.scope,i.subject_key,i.status,e.checked_version,e.evidence_id FROM insights i LEFT JOIN insight_evidence e ON e.insight_id=i.id WHERE i.status IN ('confirmed','candidate')").all();
  const invalid = new Set();
  if(!rows.length)return invalid;
  const graph=evidenceGraph(db);
  const ids = availableEvidence(db,graph);

  if(!scopes&&hasAttribution(db)){
    const resolve=recordScope(db),records=new Map();
    const wanted=JSON.stringify([...new Set(rows.map(r=>r.evidence_id).filter(id=>ids.has(id)))]);
    for(const table of ["facts","judgments"]){
      for(const record of db.prepare("SELECT id,session_id,speaker,origin FROM "+table+
        " WHERE id IN (SELECT value FROM json_each(?))").iterate(wanted))records.set(record.id,record);
    }
    for(const r of rows){
      const row=records.get(r.evidence_id);
      if(!row||!containsRecord(resolve,r,row))invalid.add(r.id);
    }
  }
  for (const r of rows) {
    if (!ids.has(r.evidence_id) || (r.status==="confirmed" && r.checked_version!==graph.version(r.evidence_id)) || (scopes && !scopes.get(r.scope+"|"+r.subject_key)?.has(r.evidence_id))) invalid.add(r.id);
  }
  return invalid;
}

const staleInsights=new WeakMap();
export function staleInsightJson(db) {
  const stamp=!db.isTransaction && db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version").get();
  const saved=staleInsights.get(db);
  if(stamp && saved?.local===stamp.local && saved.external===stamp.external)return saved.json;
  const json=JSON.stringify([...staleInsightIds(db)]);
  if(stamp)staleInsights.set(db,{...stamp,json});
  return json;
}
export const effectiveInsightStatus="CASE WHEN i.id IN (SELECT value FROM json_each(?)) THEN 'review' ELSE i.status END";

export function suspendInsights(db,scopes=null) {
  const invalid=staleInsightIds(db,scopes);

  const current=db.prepare("SELECT updated_at FROM insights WHERE id=?");
  const pause = db.prepare("UPDATE insights SET status='review',updated_at=? WHERE id=?");
  for (const id of invalid) pause.run(nextCheckTime(current.get(id).updated_at),id);
  return invalid.size;
}

function sourceReader(db) {
  const read=db.prepare("SELECT original_text,date FROM sessions WHERE id=?");
  let id,segments,starts,header,match,date;
  return (row,table="actions",migration=false)=>{
    if (row.session_id!==id) {
      id=row.session_id;
      const session=read.get(id);
      date=session?.date;
      const parsed=parseTranscript(session?.original_text || "");
      segments=parsed.segments;
      starts=new Set(segments.map(s=>s.seconds).filter(Number.isFinite));
      header=parsed.header?.dateLine;
      match=speakerMatcher(db,id,segments);
    }
    const resolved=resolveReferences(table,row,segments,{starts,migration});
    return {matched:resolved.matched,header,segments,match,resolved,date};
  };
}

export function syncReportSpeakers(db,sid,sync) {
  if(!db.isTransaction)throw Error("切换分析稿必须在事务内完成。");
  const source=sourceReader(db),keys=[];
  for(const table of ["facts","judgments"]){
    const signed=db.prepare(`SELECT t.*,b.rowid AS binding_id,b.purpose
      FROM ${table} t JOIN speaker_bindings b ON b.item_id=t.id AND b.item_type=?
      JOIN analyses a ON a.id=t.analysis_id AND a.session_id=t.session_id
      JOIN session_people sp ON sp.session_id=t.session_id AND sp.person_id=b.person_id
      JOIN people p ON p.id=b.person_id
      WHERE t.session_id=? AND t.in_rollup=0 AND t.draft_state='superseded' AND a.status='superseded'
        AND sp.role='speaker_exact' AND b.held=0 AND b.session_id=t.session_id
        AND t.speaker=p.name AND b.actual=p.name AND b.reported=p.name
        AND p.from_roster=1 AND p.roster_active=1 AND trim(p.employee_id)<>''
        AND NOT EXISTS(SELECT 1 FROM people p2 WHERE (p2.name=p.name OR p2.employee_id=p.employee_id) AND p2.id<>p.id)
        AND NOT EXISTS(SELECT 1 FROM person_aliases pa WHERE pa.alias=p.name AND pa.person_id<>p.id)`);
    for(const row of signed.iterate(table,sid)){
      const {resolved,match,matched}=source(row,table,true);
      if(resolved.issue||!matched.some(seg=>seg.speaker===row.speaker&&match(row.speaker,seg)))continue;
      if(row.purpose==="speech"){
        let mark;
        try{mark=JSON.parse(row.speech_note);}catch{continue;}
        if(!matched.some(s=>s.speaker===row.speaker&&s.speaker===mark?.speaker&&s.index===mark.segmentIndex&&
          s.timecode===mark.timecode&&s.text===mark.text&&s.speakerRaw===mark.speakerRaw))continue;
      }else if(!row.review_note?.trim()||!validRecord(row)||reviewReferenceIssue(table,row,resolved,match)||
        editReferenceIssue(table,row,resolved,match))continue;
      keys.push(row.binding_id);
    }
  }
  if(!keys.length)return sync(sid);

  const ids=JSON.stringify(keys);
  const saved=db.prepare("SELECT rowid id,person_id FROM speaker_bindings WHERE rowid IN (SELECT value FROM json_each(?))").all(ids);
  db.prepare("UPDATE speaker_bindings SET person_id=NULL WHERE rowid IN (SELECT value FROM json_each(?))").run(ids);
  sync(sid);
  const put=db.prepare("UPDATE speaker_bindings SET person_id=? WHERE rowid=? AND person_id IS NULL AND held=0");
  for(const r of saved)if(put.run(r.person_id,r.id).changes!==1)throw Error("旧稿来源变更，本次切换已撤销。");
}

export function legacyDeadlineMismatch(row,date) {
  if (!row.due) return false;
  const stated=actionDue(row.content,date);

  return stated!==row.due && Boolean(stated || actionDue(row.content,row.due));
}

export function pauseInvalidDeadlines(db,sessionId=null) {
  const rows=db.prepare(`SELECT a.*,s.date,v.prompt_version FROM actions a
    JOIN sessions s ON s.id=a.session_id
    LEFT JOIN analyses v ON v.id=a.analysis_id AND v.session_id=a.session_id
    WHERE a.due IS NOT NULL AND (a.in_rollup=1 OR length(trim(a.review_note))>0 OR a.original_kind='promise')
      AND (? IS NULL OR a.session_id=?) ORDER BY a.session_id`).all(sessionId,sessionId);
  const source=sourceReader(db);
  const pause=db.prepare(`UPDATE actions SET in_rollup=0,${stashReviewNote},review_note='',
    draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,
    review_warning='访谈日期与原期限曾不一致，请重新核对发言和交付日期。' WHERE id=?`);
  let count=0;
  for (const row of rows) {
    if (isStrictReport(row.prompt_version)) {
      const {matched,header,segments}=source(row);
      if (!sourceDateDisagrees(header,row.date) && scopedActionDue(row.content,row.date,matched,segments)===row.due) continue;
    } else if (!legacyDeadlineMismatch(row,row.date)) continue;
    if (row.in_rollup || row.review_note) count+=pause.run(row.id).changes;
    if (row.original_kind==="promise") count+=pauseRelated(db,"actions",row,{verifiedOnly:true});
  }
  return count;
}

export function upgradeEvidenceContract(db) {

  const before=db.prepare("SELECT total_changes() n").get().n;
  for(const {analysis_id} of db.prepare("SELECT DISTINCT analysis_id FROM actions WHERE original_kind='promise' AND analysis_id IS NOT NULL").all())
    bindAgreements(db,analysis_id);
  const held=holdUnverified(db);
  const deadlines=pauseInvalidDeadlines(db);
  const source=sourceReader(db);
  for (const table of ["facts","judgments"]) {

    const pause=db.prepare(`UPDATE ${table} SET in_rollup=0,
      draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,
      ${stashReviewNote},
      review_note='',review_warning=? WHERE id=?`);
    const rows=db.prepare(`SELECT * FROM ${table} WHERE origin!='clarification' AND report_only IS NULL
      AND (in_rollup=1 OR (length(trim(review_note))>0 AND event_record IS NOT NULL AND review_warning IS NULL))
      ORDER BY session_id`).all();
    for(const row of rows) {
      const {matched,match}=source(row,table);
      const issue=directSupportIssue(table,row,matched,match);
      if (issue) held[table]+=pause.run(issue,row.id).changes;
    }
  }
  migrateReviews(db);
  for(const table of ["facts","judgments"])
    for(const r of reviewedRows(db,table)) if (r.based_on) rememberOrigin(db,r);
  retireDependentJudgments(db);
  const paused=suspendInsights(db);

  if (db.prepare("SELECT total_changes() n").get().n!==before) db.exec("DELETE FROM rollup_views");
  return {held,paused,deadlines};
}

export function upgradeSpeakerContract(db) {
  const source=sourceReader(db);
  const held={facts:0,judgments:0,actions:0,speech:0};

  const track=db.prepare(`INSERT OR IGNORE INTO reference_holds
    (item_id,item_type,session_id,analysis_id,purpose,reason,held_at)
    VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
  const history=db.prepare(`INSERT INTO speech_review_holds(item_id,session_id,speech_note,reason,held_at)
    VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
  for(const table of ["facts","judgments","actions"]){
    const action=table==="actions";
    const pause=db.prepare(`UPDATE ${table} SET in_rollup=0,
      draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,
      ${stashReviewNote},review_note='',review_warning=? WHERE id=?`);
    const rows=db.prepare(`SELECT t.*,a.prompt_version FROM ${table} t LEFT JOIN analyses a ON a.id=t.analysis_id
      WHERE t.origin!='clarification' AND (length(trim(t.review_note))>0 ${action?"":"OR t.speech_note IS NOT NULL"})
      ORDER BY t.session_id,t.id`).all();
    for(const row of rows){
      const {matched,match,segments,resolved,header,date}=source(row,table,true);
      if(row.speech_note){
        let mark;
        try{mark=JSON.parse(row.speech_note);}catch{}
        const anchor=matched.find(s=>s.speaker&&s.speaker===mark?.speaker&&s.index===mark.segmentIndex&&
          s.timecode===mark.timecode&&s.text===mark.text&&s.speakerRaw===mark.speakerRaw&&match(row.speaker||s.speaker,s));
        if(anchor)bindSpeaker(db,table,row,"speech",[anchor],match);
        else{
          const reason=resolved.issue||speakerWarning;
          history.run(row.id,row.session_id,row.speech_note,reason);
          track.run(row.id,table,row.session_id,row.analysis_id,"speech",reason);
          db.prepare("UPDATE "+table+" SET speech_note=NULL WHERE id=?").run(row.id);
          held.speech++;
        }
      }
      if(!row.review_note?.trim())continue;
      let issue=reviewReferenceIssue(table,row,resolved,match)||editReferenceIssue(table,row,resolved,match);
      if(action&&row.original_kind==="promise"&&row.kind!=="promise")
        issue="承诺类别已偏离原始记录，请重新核对约定。";
      if(!issue&&action&&isStrictReport(row.prompt_version)){
        issue=promiseScopeIssue(row,matched,segments,date);
        if(!issue&&row.due&&(sourceDateDisagrees(header,date)||scopedActionDue(row.content,date,matched,segments)!==row.due))
          issue="期限未与交付和原始发言对应，请核查当前约定。";
      }
      if(!issue&&!action&&!row.report_only&&!validRecord(row))issue="原件上下文或核实条件已变化，请重新核对原件。";
      if(issue){
        track.run(row.id,table,row.session_id,row.analysis_id,action?"action":"event",issue);
        held[table]+=pause.run(issue,row.id).changes;
        if(action)pauseRelated(db,table,row,{verifiedOnly:true});
      }else if(!action&&row.speaker)bindSpeaker(db,table,row,"event",matched,match);
    }
  }
  const count=()=>db.prepare("SELECT total_changes() n").get().n;
  const before=count();
  holdUnverified(db);
  retireDependentJudgments(db);
  suspendInsights(db);
  if(Object.values(held).some(Boolean)||count()!==before)
    db.exec("INSERT INTO meta(key,value) VALUES('speaker_rollup_dirty','1') ON CONFLICT(key) DO UPDATE SET value='1'");
  return held;
}

export function upgradeRecordContract(db){
  const reason="旧签署未通过当前原件核对。请核查完整上下文、审批状态和是否已生效。";
  const track=db.prepare(`INSERT INTO reference_holds(item_id,item_type,session_id,analysis_id,purpose,reason,held_at)
    VALUES(?,?,?,?,'event',?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(item_type,item_id,purpose) DO UPDATE SET reason=excluded.reason,held_at=excluded.held_at,
      session_id=excluded.session_id,analysis_id=excluded.analysis_id,rechecked_at=NULL`);
  let affected=0;
  for(const table of ["facts","judgments"]){
    const pause=db.prepare(`UPDATE ${table} SET in_rollup=0,
      draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,
      ${stashReviewNote},review_note='',review_warning=? WHERE id=?`);
    for(const row of db.prepare(`SELECT * FROM ${table} WHERE event_record IS NOT NULL AND
      (in_rollup=1 OR length(trim(review_note))>0)`).all()){
      if(recordChecked(db,row))continue;
      affected++;
      if(row.origin==="clarification")continue;
      track.run(row.id,table,row.session_id,row.analysis_id,reason);
      pause.run(reason,row.id);
    }
  }
  if(!affected)return;
  holdUnverified(db);
  retireDependentJudgments(db);
  suspendInsights(db);
}
