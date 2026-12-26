import {questionHash,clarificationKey,extractVariants,questionScope,approvedCorrections,bindQuestion,identityDecision} from "./clarification-proof.js";
import {materialStatus,materialSnapshot,readWithMaterials} from "./analysis-materials.js";
import { checkRecord, sealRecord, recordOrigin, validRecord } from "./event-record.js";
import { evidenceGraph } from "./lineage.js";
import { bindConflict } from "./conflict-proof.js";
import { reportOnly, unsupportedAssertion, sourceKey, uncertainty } from "./source-policy.js";
import { localOnlyReason, basisResolver } from "./provenance.js";

import { retiredOriginal, rememberOrigin, matchingOriginal, reviewedRows, retireStaleClarifications } from "./review.js";
import { createHash } from "node:crypto";
import { openDb, newId, nowIso, workspaceId } from "./db.js";
import { isStructuralLabel } from "./textsim.js";
import { recordVersion } from "./audit.js";
import { classifyPendingLabel, parsePriorConflicts } from "./parse-facts.js";

let _recompute = null;

export function registerLinksHooks({ recompute }) {
  _recompute = recompute || null;
}

export {clarificationKey,extractVariants};

function readQuestions(db,sessionId){
  const readOnly=!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='clarification_proofs'").get();
  const scope=questionScope(db,sessionId,{readOnly}),analysis=scope.analysis;
  const space=readOnly?null:workspaceId(db);
  const valid=new Map();
  if(!readOnly&&scope.records.size)for(const r of reviewedRows(db,"facts",sessionId))valid.set(r.id,r.revision);
  const material=readOnly?null:materialSnapshot(db);
  const identitySource=!analysis||readOnly||materialStatus(material,analysis.id).status==="stale"?null:analysis.id;
  const confirmed=approvedCorrections(scope,valid,identitySource);
  const revision=readOnly?{}:db.prepare("SELECT transcript,action_source FROM source_revisions WHERE session_id=?").get(sessionId);
  const people=readOnly?null:db.prepare("SELECT revision FROM roster_revision WHERE id=1").get()?.revision;
  const counts={open:0,clarified:0,dismissed:0,identity:0,transcript:0,business:0,historical:0};
  const items=[],raw=new Map(),editions=new Map();
  const add=(q,r,historical)=>{
    const {key,content,category}=q;
    const aid=historical?r.analysis_id:analysis.id;
    const doc=scope.docs.get(aid);
    const approved=!!r?.valid&&(r.status!=="clarified"||category!=="business"||valid.has(r.fact_id));
    const stale=!!r&&!approved&&!!(r.held||r.status!=="open"||!r.sourced);
    const status=approved?r.status:"open";
    const answered=status==="clarified";
    const eligible=answered&&(category==="identity"&&identitySource===aid&&!r?.legacy||category==="business"&&valid.has(r?.fact_id));
    const sourceLost=readOnly||!scope.active||!doc||materialStatus(material,aid).status==="stale";
    const recheckOnly=!!(historical&&r.sourced&&category==="business"&&r.fact_id&&r.former_id===r.fact_id);
    const canAct=!sourceLost&&status==="open"&&(!historical||recheckOnly)&&!r?.tagged;
    const canReopen=!readOnly&&scope.active&&status!=="open"&&!!r?.sourced;
    if(!editions.has(aid))editions.set(aid,readOnly?null:db.prepare("SELECT value FROM meta WHERE key=?").get("question_changed:"+aid)?.value);
    const stamp=questionHash([space,sessionId,scope.analysis?.id,aid,doc?.source,editions.get(aid),revision,key,
      r?.revision,r?.actual_revision,r?.held,status,canAct,canReopen,category==="identity"?people:null]);
    const pauseReason=r?.tagged?"原结论仍有标记，请先处理标记。":
      readOnly?"旧库只读，未核对处理记录。":!scope.active?"本场未纳入、已归档或仅临时查看。":
      sourceLost?"原分析已变化或缺失，新核实请回到有效版本。":
      category==="identity"&&r?.legacy?"旧版姓名对照需复查，不用于新的再分析。请核对原题中的标准名。":
      historical&&!recheckOnly?"旧题仅供回看或撤回，不代替当前版本的核实。":
      stale?"原资料或处理依据已变化，请按当前版本重新核对。":"";
    if(historical)counts.historical++;
    else {counts[status]++;if(status==="open")counts[category]++;}
    items.push({key,session_id:sessionId,analysisId:aid,analysisVersion:historical?r.analysis_version:analysis.version,
      content,category,status,historical,canAct,canReopen,recheckOnly,revision:stamp,stale,pauseReason,
      eligibleForReanalysis:eligible,variants:category==="identity"?extractVariants(content):[],
      canonical_name:answered&&category==="identity"?r.canonical_name:null,person_id:answered&&category==="identity"?r.person_id:null,
      privateNote:category==="business"?r?.private_note||"":"",
      note:answered&&category!=="identity"?r.note:null,fact_id:eligible&&category==="business"?r.fact_id:null,
      hasProof:eligible&&category==="business",decided_at:approved?r.decided_at:null,decided_by:approved?r.decided_by:null});
    if(r)raw.set(key,r);
  };
  for(const q of analysis?.questions.values()||[])add(q,scope.records.get(q.key),false);
  for(const r of scope.history)add(r,r,true);
  return {data:{ok:true,workspaceId:space,sessionId,analysisId:analysis?.id??null,analysisVersion:analysis?.version??null,
    counts,items,confirmed},raw,scope};
}

export function listSessionClarifications(sessionId,db=openDb()){

  return readWithMaterials(db,()=>readQuestions(db,sessionId).data,()=>{
    throw Object.assign(new Error("待核问题刚有变化，请刷新后重试。"),{code:"views_changed",statusCode:409});
  });
}
export function clarificationInput(sessionId){
  return transaction(false,db=>{
    const valid=new Map(reviewedRows(db,"facts",sessionId).map(f=>[f.id,f.revision]));
    const scope=questionScope(db,sessionId);
    const identitySource=!scope.analysis||materialStatus(materialSnapshot(db),scope.analysis.id).status==="stale"?null:scope.analysis.id;
    return approvedCorrections(scope,valid,identitySource);
  });
}

export function clarificationRows(db,sessionId,valid){
  if(!db.prepare("SELECT 1 FROM clarifications WHERE session_id=? AND status='clarified'").get(sessionId))return [];
  return approvedCorrections(questionScope(db,sessionId),valid);
}
function checkConclusion(text,source,eventRecord) {
  if (localOnlyReason("facts",{content:text}) || uncertainty(text) || reportOnly(text))
    return {ok:false,error:"local_only",message:"传闻、假设与待查问题只能留作本场备注。"};
  if (unsupportedAssertion(text,""))
    return {ok:false,error:"source_required",message:"涉及意向、群体、统计或待遇变化，请从有发言定位的条目核实。"};
  if (basisResolver(openDb())(text).length)
    return {ok:false,error:"invalid_basis",message:"澄清请填写独立查证结果。需要引用已有条目时，请从对应条目建立关联。"};
  if (!sourceKey(source) || source.trim()===text)
    return {ok:false,error:"source_required",message:"请填原始记录名称和编号（至少两位连续数字）。未核实可只保留备注。"};
  return checkRecord({content:text},source,eventRecord);
}
function conflictingOrigin(db,id,eventRecord) {
  const old=recordOrigin(db.prepare("SELECT event_record FROM facts WHERE id=?").get(id));
  return Boolean(old && old!==sourceKey(eventRecord.originId));
}
function bindConclusion(db,id,source,eventRecord) {
  const row=db.prepare("SELECT * FROM facts WHERE id=?").get(id);
  db.prepare("UPDATE facts SET source_key=?,review_note=?,basis_stamp=?,event_record=? WHERE id=?")
    .run(sourceKey(source),source.trim(),evidenceGraph(db).basisStamp({id}),sealRecord(row,source,eventRecord),id);
  rememberOrigin(db,db.prepare("SELECT * FROM facts WHERE id=?").get(id));
}
const questionChanged=()=>({ok:false,error:"stale",status:409,message:"问题、资料或已核记录发生变化，请重新打开单场待核。"});
const duplicateQuestion=()=>({ok:false,error:"duplicate_source",message:"已登记同文或原始来源，请核对原件与本题原结论，或只留私人备注。"});
function businessAnswer(db,sessionId,content,existing,text,source,eventRecord,t,only){
  const err=checkConclusion(text,source,eventRecord);
  if(err)return err;
  const previousId=existing?.fact_id||existing?.former_id;
  const previous=previousId&&db.prepare("SELECT * FROM facts WHERE id=? AND session_id=? AND origin='clarification'").get(previousId,sessionId);
  let id=null,repair=false;
  if(previous&&previous.content===text&&previous.source_key===sourceKey(source)){
    if(previous.dept_tag||previous.in_rollup||previous.draft_state!=="superseded"||
       conflictingOrigin(db,previous.id,eventRecord))return duplicateQuestion();
    if(!validRecord(previous)){
      const unbound={...previous,analysis_id:null,analysis_version:null};
      if(!previous.analysis_id||!validRecord(unbound)||!db.prepare(
          "SELECT 1 FROM analyses WHERE session_id=? AND id=? AND version=? AND content_md IS NOT NULL")
          .get(sessionId,previous.analysis_id,previous.analysis_version))return duplicateQuestion();
      repair=true;
    }
    const prior=JSON.parse(previous.event_record),fresh=JSON.parse(sealRecord(previous,source,eventRecord));
    if(["issuer","kind","excerpt","originId"].some(k=>prior[k]!==fresh[k]))return duplicateQuestion();
    id=previous.id;
  }
  if(only&&!id)return duplicateQuestion();
  const proof={id,content:text,origin:"clarification",session_id:sessionId,source_key:sourceKey(source),
    event_record:JSON.stringify({version:2,originId:eventRecord.originId})};
  if(matchingOriginal(db,proof)||retiredOriginal(db,proof))return duplicateQuestion();
  if(id){
    if(repair)db.prepare("UPDATE facts SET analysis_id=NULL,analysis_version=NULL WHERE id=?").run(id);
    db.prepare("UPDATE facts SET in_rollup=1,draft_state=NULL,updated_at=? WHERE id=?").run(t,id);
  }else{
    id=newId("fact");
    db.prepare(`INSERT INTO facts(id,session_id,content,speaker,kind,source_ref,in_rollup,human_edited,draft_state,origin,created_at,updated_at)
      VALUES(?,?,?,'访谈人','clarification',?,1,1,NULL,'clarification',?,?)`).run(id,sessionId,text,"访谈人 澄清（"+t.slice(0,10)+"）："+content.slice(0,60),t,t);
  }
  bindConclusion(db,id,source,eventRecord);
  const fact=db.prepare("SELECT * FROM facts WHERE id=?").get(id);
  return {ok:true,fact,repair:repair?previous:null};
}

export function resolveClarification(input,changedBy="本机界面"){
  return transaction(true,db=>resolveQuestion(db,input||{},changedBy));
}
function resolveQuestion(db,input,changedBy){
  const {sessionId,key,revision,analysisId,analysisVersion,category,content,decision,source="",eventRecord,
    note="",createFact=category==="business",canonicalName="",personId=null,addAliases=false}=input;
  if(typeof sessionId!=="string"||!sessionId||!noteText(note)||typeof canonicalName!=="string"||
     typeof createFact!=="boolean"||typeof addAliases!=="boolean")
    return {ok:false,error:"bad_request",message:"请核对字段与备注长度，最多 1,000 字。"};
  if(!["clarified","dismissed","reopen"].includes(decision))return {ok:false,error:"bad_decision"};
  const {scope,raw,data}=readQuestions(db,sessionId);
  const q=data.items.find(r=>r.key===key);
  const reopen=decision==="reopen";
  if(!q||input.workspaceId!==data.workspaceId||q.category!==category||q.content!==content||q.revision!==revision||
      q.analysisId!==analysisId||q.analysisVersion!==analysisVersion||!(reopen?q.canReopen:q.canAct))return questionChanged();
  const before=raw.get(key),answer=decision==="clarified",business=answer&&category==="business";
  const record=business&&createFact,memo=business&&!createFact,identity=answer&&category==="identity";
  if(q.recheckOnly&&!reopen&&!record)return questionChanged();
  if(!identity&&(personId||canonicalName||addAliases))return {ok:false,error:"bad_request",message:"仅名称核对可选择人员。"};
  const t=nowIso(),text=note.trim();
  if(answer&&!identity&&!text)return {ok:false,error:"note_required",message:"请填写核实内容。"};
  const status=reopen||memo?"open":decision;
  const aliasesAdded=[],aliasesSkipped=[];
  let canonical=null,person=null,fact=null;
  if(identity){
    const names=identityDecision(db,sessionId,content,canonicalName.trim(),personId,addAliases);
    if(!names.ok)return names;
    ({canonical,person}=names);
    if(addAliases){
      const insert=db.prepare("INSERT OR IGNORE INTO person_aliases(person_id,alias) VALUES(?,?)");
      for(const v of names.variants){
        if(v===canonical)continue;
        if(insert.run(person.id,v).changes)aliasesAdded.push(v);
        else aliasesSkipped.push(v);
      }
    }
  }
  if(record){
    const result=businessAnswer(db,sessionId,content,before,text,source,eventRecord,t,q.recheckOnly);
    if(!result.ok)return result;
    fact=result.fact;
    if(result.repair)recordVersion({entityType:"fact",entityId:fact.id,sessionId,before:result.repair,after:fact,
      changedBy,reason:"重新核对业务原件并解除旧版误挂的分析编号"});
  }
  const id=before?.id||newId("clr");
  const read=()=>db.prepare("SELECT * FROM clarifications WHERE id=?").get(id);
  const original=before?read():null;
  if(reopen){
    db.prepare("UPDATE clarifications SET status='open',decided_at=NULL WHERE id=?").run(id);
  }else{
    const variants=category==="identity"?extractVariants(content):[];
    db.prepare(`INSERT INTO clarifications(id,session_id,item_key,content,category,status,note,fact_id,canonical_name,person_id,
        variants_json,decided_by,decided_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,note=excluded.note,fact_id=excluded.fact_id,
       canonical_name=excluded.canonical_name,person_id=excluded.person_id,variants_json=excluded.variants_json,
       decided_by=excluded.decided_by,decided_at=excluded.decided_at`).run(id,sessionId,before?.item_key||key,
       content,category,status,answer&&!identity&&!memo?text:null,fact?.id??null,canonical,person?.id??null,
       JSON.stringify(variants),changedBy,memo?null:t,t);
  }
  bindQuestion(db,id,scope.docs.get(analysisId),fact);
  retireStaleClarifications(db,sessionId);
  if(memo)db.prepare("UPDATE clarification_proofs SET private_note=? WHERE clarification_id=?").run(text,id);
  recordVersion({entityType:"clarification",entityId:before?.item_key||key,sessionId,before:original,after:read(),changedBy,
    reason:memo?"待核私人备注":reopen?"重新打开待核":answer?"澄清待核":"取消待核"});
  if(_recompute)_recompute();
  const updated=readQuestions(db,sessionId).data.items.find(r=>r.key===key);
  if(!updated||updated.status!==status||fact&&updated.fact_id!==fact.id)return questionChanged();
  const message=reopen?"已撤回本题处理，不再作为已核澄清。":memo?"仅保存私人备注，仍待核实。":
    !answer?"已取消，可在原场重新打开。":identity?(addAliases?"本场对照已核对，已按选择登记名册别名。":"仅保留本场写法对照，未改动全局别名。"):
    fact?"已核实业务原件，结论已进入累计。":"仅保留在本场，不用于再分析。";
  return {ok:true,key,status,fact_id:fact?.id??null,canonical_name:canonical,person_id:person?.id??null,
    aliasesAdded,aliasSkipped:aliasesSkipped,note:message};
}

function hydrateMany(db, type, ids) {
  const out = new Map();
  const uniq = [...new Set(ids)];
  if (!uniq.length) return out;
  const table = type === "fact" ? "facts" : "judgments";
  const ph = uniq.map(() => "?").join(",");
  const rows = db.prepare(
    "SELECT t.id, t.revision,t.content,t.speaker,t.timepoint,t.dept_tag,t.event_record IS NOT NULL AS hasProof, t.session_id, s.date, s.title AS session_title FROM " + table + " t"
    + " JOIN sessions s ON s.id = t.session_id WHERE t.id IN (" + ph + ") AND t.in_rollup = 1"
  ).all(...uniq);
  const valid = new Set(reviewedRows(db,table,null,{includeTagged:true}).map(x=>x.id));
  for (const r of rows) if (valid.has(r.id)) out.set(r.id, { ...r, hasProof:Boolean(r.hasProof), type });
  return out;
}

const currentProof=(r,a,b,c)=>r.a_revision===a.revision&&r.b_revision===b.revision&&
  (!r.clarification_fact_id||Boolean(c&&r.conclusion_revision===c.revision&&r.note===c.content));
const changed=()=>({ok:false,status:409,error:"stale",message:"关联或一方证据已变化，请重新打开并核对。"});
const versioned=(versions,a,b)=>Array.isArray(versions)&&versions.length===2&&versions[0]===a.revision&&versions[1]===b.revision;
const noteText=x=>typeof x==="string"&&x.length<=1000&&!x.includes("\0");

function transaction(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=fn(db);
    if(write&&result.ok)db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}
function readLinks(db,{status="",sessionId=""}={},detailId=null){
  const rows=db.prepare(`SELECT l.*,p.revision,p.a_revision,p.b_revision,p.conclusion_revision FROM fact_links l
    LEFT JOIN conflict_proofs p ON p.link_id=l.id ${detailId?"WHERE l.id=?":""}
    ORDER BY l.created_at DESC,l.rowid DESC`).all(...(detailId?[detailId]:[]));
  const factIds=[],jdgIds=[];
  for(const r of rows){
    for(const [ty,id] of [[r.a_type,r.a_id],[r.b_type,r.b_id]])(ty==="fact"?factIds:jdgIds).push(id);
    if(r.clarification_fact_id)factIds.push(r.clarification_fact_id);
  }
  const facts=hydrateMany(db,"fact",factIds),jdgs=hydrateMany(db,"judgment",jdgIds);
  const get=(ty,id)=>(ty==="fact"?facts:jdgs).get(id)||null;
  const out=[];
  for(const r of rows){
    const a=get(r.a_type,r.a_id),b=get(r.b_type,r.b_id);
    if(!a||!b||sessionId&&a.session_id!==sessionId&&b.session_id!==sessionId)continue;
    const edge=r.relation==="clarifies";
    const solution=r.clarification_fact_id?get("fact",r.clarification_fact_id):null;
    const stale=!edge&&!currentProof(r,a,b,solution);
    const state=edge?"resolved":stale?"candidate":r.status;
    if(status&&status!==state)continue;
    const clarification=state==="resolved"&&solution?solution:null;
    const reason=edge?"澄清事实":stale?"原关联的证据版本已变化，请重新比对。":
      r.relation==="manual"?"人工关联 · 请核实双方原话":"AI 比对 · 请核实双方原话";
    const revision=createHash("sha256").update(JSON.stringify([r.id,r.revision,a.revision,b.revision,solution?.revision,state])).digest("hex");
    out.push({id:r.id,revision,relation:r.relation,similarity:r.similarity,reason,
      status:state,stale,note:clarification?.content||null,created_at:r.created_at,
      decided_at:stale?null:r.decided_at,decided_by:stale?null:r.decided_by,
      a,b,clarification,clarification_fact_id:clarification?.id||null,
      ...(detailId?{privateNote:!stale&&!edge&&!r.clarification_fact_id?r.note||"":"",
        privateReason:!stale&&r.relation==="manual"&&r.reason!=="访谈人 手动标记"?r.reason||"":""}:{})});
  }
  return out;
}

export function listLinks(filters={}){return transaction(false,db=>readLinks(db,filters));}
export function getLink(id){return id?transaction(false,db=>readLinks(db,{},id)[0]||null):null;}

export function linksByItem(){
  const map=new Map();
  for(const r of listLinks()){
    if(r.status==="dismissed")continue;
    for(const [item,other] of [[r.a,r.b],[r.b,r.a]]){
      if(!map.has(item.id))map.set(item.id,[]);
      map.get(item.id).push({id:r.id,relation:r.relation,status:r.status,stale:r.stale,reason:r.reason,
        note:r.note,clarification_fact_id:r.clarification_fact_id,
        other:{type:other.type,id:other.id,session_id:other.session_id,date:other.date,session_title:other.session_title,
          snippet:String(other.content).slice(0,60)}});
    }
  }
  return map;
}

function oldConflictOrigin(db,row,a,b,source,record){
  if(!row.analysis_id||!row.analysis_version||!db.prepare(
    "SELECT 1 FROM analyses WHERE id=? AND version=? AND session_id=? AND content_md IS NOT NULL")
    .get(row.analysis_id,row.analysis_version,a.session_id))return false;
  const edges=db.prepare("SELECT b_type,b_id FROM fact_links WHERE relation='clarifies' AND a_type='fact' AND a_id=?").all(row.id);
  if(edges.length!==2||![a,b].every(e=>edges.some(r=>r.b_type===e.type&&r.b_id===e.id)))return false;
  const original={...row,analysis_id:null,analysis_version:null};
  if(!validRecord(original))return false;
  const prior=JSON.parse(row.event_record),current=JSON.parse(sealRecord(original,source,record));
  return ["issuer","kind","excerpt","originId"].every(k=>prior[k]===current[k]);
}

export function decideLink(id,input={},changedBy="本机界面"){
  return transaction(true,db=>decide(db,id,input||{},changedBy));
}
function decide(db,id,{decision,versions,revision,note="",source="",eventRecord,createFact=true},changedBy){
  if(!id||typeof id!=="string")return {ok:false,error:"bad_request"};
  const link=db.prepare("SELECT * FROM fact_links WHERE id=?").get(id);
  if(!link)return {ok:false,error:"not_found",status:404};
  if(link.relation==="clarifies")return {ok:false,error:"read_only",message:"证据链仅供追溯，请在原冲突上处理。"};
  if(!["confirm","dismiss","clarify","reopen"].includes(decision))return {ok:false,error:"bad_decision"};
  if(!noteText(note))return {ok:false,error:"bad_request",message:"备注和澄清结论限 1,000 字。"};
  const text=note.trim();
  const record=decision==="clarify"&&createFact!==false;
  if(record){
    const err=checkConclusion(text,source,eventRecord);
    if(err)return err;
  }
  if(decision==="clarify"&&!text)return {ok:false,error:"note_required",message:"请写下澄清说明。"};
  const item=readLinks(db,{},id)[0];
  if(!item||!revision||revision!==item.revision||!versioned(versions,item.a,item.b))return changed();
  const {a,b}=item;
  const open=item.status==="candidate"||item.status==="confirmed";
  if(decision==="reopen"?item.status==="candidate":!open||decision==="confirm"&&item.status!=="candidate")return changed();
  if(record&&(a.dept_tag||b.dept_tag))
    return {ok:false,error:"tagged",message:"一方仍有标记。请先处理标记并重新核实两条证据，再建立正式澄清。"};
  const t=nowIso();
  let factId=null,repair=null;
  if(record){

    const previous=db.prepare("SELECT former_id FROM conflict_proofs WHERE link_id=?").get(id);
    const prior=link.clarification_fact_id||previous?.former_id;
    if(prior&&db.prepare("SELECT dept_tag FROM facts WHERE id=?").get(prior)?.dept_tag)
      return {ok:false,error:"tagged",message:"上一版澄清仍有标记。请先处理原标记，再核对双方和业务原件。"};
    const existing=prior&&db.prepare("SELECT * FROM facts WHERE id=? AND session_id=? AND origin='clarification' AND content=? AND source_key=?")
      .get(prior,a.session_id,text,sourceKey(source));
    if(existing&&conflictingOrigin(db,prior,eventRecord))
      return {ok:false,error:"duplicate_source",message:"原始来源编号已改变，请先核对当时的原件。"};
    if(existing&&!existing.dept_tag&&(existing.review_note||existing.legacy_review_note)
        &&existing.draft_state==="superseded"&&!existing.in_rollup){
      if(validRecord(existing))factId=prior;
      else if(oldConflictOrigin(db,existing,a,b,source,eventRecord)){factId=prior;repair=existing;}
    }
    const proof={id:factId,content:text,origin:"clarification",session_id:a.session_id,source_key:sourceKey(source),
      event_record:JSON.stringify({version:2,originId:eventRecord.originId})};
    if(matchingOriginal(db,proof)||retiredOriginal(db,proof))
      return {ok:false,error:"duplicate_source",message:"存在同文或已撤回的来源，请核对原始证据。"};
    if(repair)db.prepare("UPDATE facts SET analysis_id=NULL,analysis_version=NULL WHERE id=?").run(factId);
    if(factId)db.prepare("UPDATE facts SET in_rollup=1,draft_state=NULL,updated_at=? WHERE id=?").run(t,factId);
    else{
      factId=newId("fact");
      db.prepare(
        "INSERT INTO facts(id,session_id,content,speaker,kind,source_ref,in_rollup,human_edited,draft_state,origin,created_at,updated_at)"+
        " VALUES(?,?,?,'访谈人','clarification',?,1,1,NULL,'clarification',?,?)"
      ).run(factId,a.session_id,text,"访谈人 澄清："+String(a.content).slice(0,40)+" ↔ "+String(b.content).slice(0,40),t,t);
      const insert=db.prepare(`INSERT INTO fact_links(id,a_type,a_id,b_type,b_id,relation,status,reason,created_at,decided_at,decided_by)
        VALUES(?,'fact',?,?,?,'clarifies','resolved','澄清事实',?,?,?)`);
      for(const endpoint of [a,b])insert.run(newId("lnk"),factId,endpoint.type,endpoint.id,t,t,changedBy);
    }
  }
  const memo=decision==="clarify"&&!record;
  const state=decision==="reopen"?"candidate":decision==="confirm"?"confirmed":decision==="dismiss"?"dismissed":record?"resolved":item.status;
  const saved=decision==="reopen"?(item.privateNote||null):text||item.privateNote||null;
  if(item.stale&&link.relation==="manual")db.prepare("UPDATE fact_links SET reason='访谈人 手动标记' WHERE id=?").run(id);
  db.prepare("UPDATE fact_links SET status=?,note=?,clarification_fact_id=?,decided_at=?,decided_by=? WHERE id=?")
    .run(state,saved,factId,state==="candidate"?null:t,state==="candidate"?null:changedBy,id);
  if(factId)bindConclusion(db,factId,source,eventRecord);
  if(repair)recordVersion({entityType:"fact",entityId:factId,sessionId:a.session_id,before:repair,
    after:db.prepare("SELECT * FROM facts WHERE id=?").get(factId),changedBy,reason:"重新核实冲突原件并移除旧版误挂的分析编号"});
  const conclusion=factId?db.prepare("SELECT revision FROM facts WHERE id=?").get(factId):null;
  bindConflict(db,id,a,b,conclusion);
  retireStaleClarifications(db,a.session_id);
  const after=db.prepare("SELECT * FROM fact_links WHERE id=?").get(id);
  const reason=memo?"仅记录冲突备注":({clarify:"澄清冲突并建立事实链",confirm:"确认冲突",dismiss:"标记为不是冲突",reopen:"重新打开冲突候选"})[decision];
  recordVersion({entityType:"fact_link",entityId:id,sessionId:a.session_id,before:link,after,changedBy,reason});
  if(_recompute)_recompute();
  const result=readLinks(db,{},id)[0];
  if(!result||result.stale||factId&&result.clarification?.id!==factId)return changed();
  const msg=memo?"仅保存私人备注，冲突状态和双方标记未变。":({
    confirm:"已确认两种说法有分歧。",dismiss:"已排除这组冲突，未解除条目标记。",
    clarify:"已核对澄清原件，结论与双方证据一同追溯。",reopen:"已退回候选。条目标记未解除，原澄清不再参与累计。"
  })[decision];
  return {ok:true,link:result,clarification_fact_id:factId,note:msg};
}

export function createManualLink(input,changedBy="本机界面"){
  return transaction(true,db=>manual(db,input||{},changedBy));
}
function manual(db,{aType,aId,bType,bId,reason="",versions},changedBy){
  if(!noteText(reason))return {ok:false,error:"bad_request",message:"关联原因限 1,000 字。"};
  if (!aType || !aId || !bType || !bId) return { ok: false, error: "bad_request" };
  if (!["fact", "judgment"].includes(aType) || !["fact", "judgment"].includes(bType)) return { ok: false, error: "bad_type", message: "只能关联事实或判断" };
  if (aType === bType && aId === bId) return { ok: false, error: "same_item", message: "不能跟自己关联" };
  const a = hydrateMany(db, aType, [aId]).get(aId);
  const b = hydrateMany(db, bType, [bId]).get(bId);
  if (!a || !b || !versioned(versions,a,b)) return changed();

  const dup = db.prepare(
    "SELECT id FROM fact_links WHERE (a_type = ? AND a_id = ? AND b_type = ? AND b_id = ?) OR (a_type = ? AND a_id = ? AND b_type = ? AND b_id = ?)"
  ).get(aType, aId, bType, bId, bType, bId, aType, aId);
  if (dup) return { ok: false, error: "already_linked", message: "这两条已经有关联了", id: dup.id };
  const t = nowIso();
  const id = newId("lnk");
  const r = db.prepare(
    "INSERT OR IGNORE INTO fact_links(id, a_type, a_id, b_type, b_id, relation, reason, status, created_at, decided_at, decided_by)"
    + " VALUES(?, ?, ?, ?, ?, 'manual', ?, 'confirmed', ?, ?, ?)"
  ).run(id, aType, aId, bType, bId, String(reason || "访谈人 手动标记"), t, t, changedBy);
  if (!r.changes) return { ok: false, error: "already_linked", message: "这两条已经有关联了" };
  bindConflict(db,id,a,b);
  recordVersion({ entityType: "fact_link", entityId: id, sessionId: a.session_id, before: null, after: db.prepare("SELECT * FROM fact_links WHERE id = ?").get(id), changedBy, reason: "手动标记可能冲突并关联到具体事实" });
  if (_recompute) _recompute();
  return { ok: true, id, note: "已关联：这两条会成对出现在「可能冲突的细节」里。" };
}

function stripTimecodes(s) {
  return String(s || "").replace(/[（(][^）)]{0,60}?\d{1,2}:\d{2}[^）)]{0,60}?[）)]/g, "").replace(/\d{1,2}:\d{2}/g, "");
}

function bigrams(s) {
  const out = new Set();
  for (let i = 0; i + 2 <= s.length; i++) out.add(s.slice(i, i + 2));
  return out;
}

function normText(s) {
  return String(s || "").replace(/[*_`]/g, "").replace(/[\s，。、；：,.;:!?！？「」『』（）()【】\[\]"“”‘’]/g, "").toLowerCase();
}

export function linkAiReportedConflicts(sessionId, contentMd) {
  const rows = parsePriorConflicts(contentMd);
  if (!rows.length) return { created: 0, skipped: 0 };
  const db = openDb();
  const items = ["facts","judgments"].flatMap(table=>reviewedRows(db,table)
    .filter(row=>!isStructuralLabel(row.content))
    .map(row=>({...row,type:table==="facts"?"fact":"judgment"})));
  const prior = items.filter(x=>x.session_id!==sessionId);
  const mine = items.filter(x=>x.session_id===sessionId);
  const t = nowIso();
  let created = 0;
  let skipped = 0;
  const exists = db.prepare(
    "SELECT id FROM fact_links WHERE (a_type = ? AND a_id = ? AND b_type = ? AND b_id = ?) OR (a_type = ? AND a_id = ? AND b_type = ? AND b_id = ?)"
  );
  const ins = db.prepare(
    "INSERT OR IGNORE INTO fact_links(id, a_type, a_id, b_type, b_id, relation, similarity, reason, status, created_at)"
    + " VALUES(?, ?, ?, ?, ?, ?, NULL, ?, 'candidate', ?)"
  );
  for (const row of rows) {
    const ref = String(row.ref).toLowerCase();
    const hits = prior.filter((x) => x.type === row.refType && String(x.id).split("_").pop().toLowerCase().startsWith(ref));
    if (hits.length !== 1) { skipped++; continue; }
    const target = hits[0];
    const q = normText(stripTimecodes(row.mine));
    if (q.length < 8) { skipped++; continue; }

    const A = bigrams(q);
    const scored = mine.map((x) => {
      const c = normText(stripTimecodes(x.content));
      if (c.includes(q) || q.includes(c)) return { x, score: 1 };
      const B = bigrams(c);
      let inter = 0;
      for (const g of A) if (B.has(g)) inter++;
      return { x, score: inter / (A.size || 1) };
    }).sort((p, r) => r.score - p.score);
    const top = scored[0];
    if (!top || top.score < 0.6) { skipped++; continue; }

    const picks = scored.filter((s) => s.score >= Math.max(0.6, top.score - 0.1)).slice(0, 2);
    for (const { x: best } of picks) {
      const relation = row.kind === "polarity" ? "conflict_polarity" : "conflict_number";
      const reason = "AI 比对：" + (row.note || "说法对不上") + (row.prior ? "（前序：" + row.prior.slice(0, 40) + "）" : "");
      const dup = exists.get(best.type, best.id, target.type, target.id, target.type, target.id, best.type, best.id);

      if (dup) continue;
      const id=newId("lnk");
      const added=ins.run(id,best.type,best.id,target.type,target.id,relation,reason,t).changes;
      if(added)bindConflict(db,id,best,target);
      created+=added;
    }
  }
  return { created, skipped };
}

export function applyNameClarifications(md, clarifications) {
  const map = new Map();
  const groups=[];
  for (const c of clarifications || []) {
    if (c.status !== "clarified" || c.category !== "identity" || !c.canonical_name) continue;
    groups.push(new Set([c.canonical_name,...(c.variants||[])]));
    for (const v of c.variants || []) if (v && v !== c.canonical_name) map.set(v, c.canonical_name);
  }
  const src = String(md || "");
  if (!map.size) return { md: src, replaced: 0, droppedPending: 0 };
  let replaced = 0;
  const isLatin = (s) => /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(s);
  const swapBare = (text) => {
    let out = text;
    for (const [v, c] of map) {
      const esc = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = isLatin(v) ? new RegExp("(?<![A-Za-z0-9])" + esc + "(?![A-Za-z0-9])", "g") : new RegExp("(?<![\\p{L}\\p{N}])"+esc+"(?![\\p{L}\\p{N}])", "gu");
      out = out.replace(re, () => { replaced++; return c; });
    }
    return out;
  };

  let out = src.replace(/`([^`]+)`/g, (m, inner) => {
    const hit = map.get(inner.trim());
    if (!hit) return m;
    replaced++;
    return "`" + hit + "`";
  });
  out = out.split("\n").map((line) => line.split(/(`[^`]*`)/).map((part) => (part.startsWith("`") && part.endsWith("`") && part.length >= 2 ? part : swapBare(part))).join("")).join("\n");

  const origLines = src.split("\n");
  const lines = out.split("\n");
  let start = -1;
  let end = lines.length;
  let level = 99;
  for (let i = 0; i < lines.length; i++) {
    const hm = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (!hm) continue;
    const text = hm[2].replace(/[*_`]/g, "").replace(/^(?:[一二三四五六七八九十]+|\d+)\s{0,}[、.．)）:：]\s{0,}/, "").trim();
    if (start < 0 && /^待核/.test(text)) { start = i; level = hm[1].length; continue; }
    if (start >= 0 && hm[1].length <= level) { end = i; break; }
  }
  let dropped = 0;
  if (start >= 0) {
    const kept = [];
    let block = null, category=null;
    const blocks = [];
    const flush = () => { if (block) { blocks.push(block); block = null; } };
    for (let i = start + 1; i < end; i++) {
      const line = lines[i];
      if (!line.trim()) { if (block) block.items.push(line); continue; }
      const variants = [...String(origLines[i] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
      const isItem = /^\s{0,}(?:[-*+•]|\d+[.、)])\s+/.test(line);

      const namesOnly=category==="identity"||(!category&&/^\s*[-*+]\s+\x60[^\x60]+\x60\s*与\s*\x60[^\x60]+\x60\s*[：:]待确认[。.]?\s*$/.test(origLines[i]));
      if(isItem&&namesOnly&&groups.some(g=>variants.every(v=>g.has(v)))&&variants.some(v=>map.has(v))){dropped++;continue;}
      const isLabel = (isItem && !variants.length && /[：:]\s{0,}$/.test(line.replace(/[*_`]/g, "").trim())) || /^#{1,6}\s/.test(line);
      if (isLabel) { category=classifyPendingLabel(origLines[i]);flush(); block = { label: [line], items: [] }; continue; }
      if (!block) block = { label: [], items: [] };
      block.items.push(line);
    }
    flush();
    for (const b of blocks) {
      const hasItem = b.items.some((x) => x.trim());
      if (b.label.length && !hasItem) { dropped += b.label.length; continue; }
      kept.push(...b.label, ...b.items);
    }
    const body = kept.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
    const head = lines.slice(0, start + 1);
    const tail = lines.slice(end);
    out = [...head, "", body || "- 无。", "", ...tail].join("\n");
  }
  return { md: out, replaced, droppedPending: dropped };
}
