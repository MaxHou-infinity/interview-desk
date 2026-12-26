import { openDb, newId, nowIso } from "./db.js";
import { availableEvidence, reviewedRows } from "./review.js";
import { getComputedViews, reviewDesk, personSubjectKey } from "./views.js";
import { evidenceGraph } from "./lineage.js";
import { sessionDecisionDesk } from "./decision-desk.js";
import { readWithMaterials } from "./analysis-materials.js";

const subject=(scope,key)=>scope==="person"?personSubjectKey(openDb(),key):key;
function scopeData(scope,key) {
  key=subject(scope,key);
  if(scope==="session") {
    const db=openDb(),session=db.prepare("SELECT id,archived_at,temporary_view FROM sessions WHERE id=?").get(key);
    if(!session||session.archived_at||session.temporary_view)return null;
    const verified=[...reviewedRows(db,"facts",key),...reviewedRows(db,"judgments",key)];
    return {verified,waiting:[],promises:reviewedRows(db,"actions",key).filter(a=>a.kind==="promise"),sessionId:key};
  }
  if(!["dept","person"].includes(scope) || typeof key!=="string" || !key) return null;
  const views=getComputedViews({scope,key})[scope];
  const desk=reviewDesk(scope,key,views);
  const current=desk.views.find(v=>v.subject_key===key);
  if(!current) return null;
  const verified=[...(current.content.facts||[]),...(current.content.judgments||[])];
  return {verified,waiting:[...(desk.waiting?.facts||[]),...(desk.waiting?.judgments||[])],promises:current.content.promises||[]};
}
const field=(v,n=500)=>typeof v==="string"?v.trim().slice(0,n):"";
const fail=(error,message)=>({ok:false,error,message});
const actionSnapshot=a=>JSON.stringify([a.id,a.revision,a.status,a.owner,a.due,a.content,a.outcome||null]);
function scopedActions(data,db=openDb()){
  if(data?.sessionId)return data.promises;
  const ids=new Set((data?.promises||[]).map(x=>x.id));
  if(!ids.size)return [];
  return reviewedRows(db,"actions").filter(a=>ids.has(a.id));
}
export function issueEvidenceOptions(scope,key){
  const graph=evidenceGraph(openDb());
  return (scopeData(scope,key)?.verified||[]).map(r=>({
    id:r.id,content:r.content,session_id:r.session_id,version:graph.version(r.id)
  }));
}
export function issueActions(scope,key){
  return scopedActions(scopeData(scope,key)).map(a=>({id:a.id,version:a.revision,content:a.content,owner:a.owner,due:a.due,status:a.status,hasOutcome:Boolean(field(a.outcome))}));
}
export function listIssues(scope,key) {
  return readIssues(scope,key);
}
function readIssues(scope,key,currentDesk) {
  key=subject(scope,key);
  if(!key)return [];
  const db=openDb();
  const rows=db.prepare("SELECT * FROM issues WHERE scope=? AND subject_key=? ORDER BY updated_at DESC").all(scope,key);
  if(!rows.length)return [];
  const data=scopeData(scope,key), allowed=new Map([...(data?.verified||[]),...(data?.waiting||[])].map(x=>[x.id,x]));
  const graph=evidenceGraph(db),valid=availableEvidence(db,graph),actions=new Map(scopedActions(data,db).map(a=>[a.id,a]));
  const desk=scope==="session" ? currentDesk||sessionDecisionDesk(key,db) : null;
  const candidates=new Map((desk?.groups||[]).flatMap(g=>g.rows.map(r=>[r.type+":"+r.id,{...r,groupId:g.id}])));
  return rows.map(row=>{
    const events=db.prepare("SELECT * FROM issue_events WHERE issue_id=? ORDER BY rowid").all(row.id).map(e=>{
      const refs=JSON.parse(e.refs||"[]").map(ref=>{
        const record=allowed.get(ref.id);
        const available=Boolean(record&&valid.has(ref.id)&&graph.version(ref.id)===ref.version);

        return {id:ref.id,direction:ref.direction,available,content:available ? record.content : null,session_id:record?.session_id||null};
      });
      const linked=actions.get(e.action_id);
      const candidate_refs=JSON.parse(e.candidate_refs||"[]").map(p=>{
        const current=candidates.get(p.type+":"+p.id);
        return {...p,available:Boolean(current&&current.groupId===p.groupId&&current.revision===p.revision)};
      });
      return {...e,refs,candidate_refs,action_id:e.action_id||null,action_available:Boolean(linked&&e.action_snapshot===actionSnapshot(linked))};
    });

    const result=events.findLastIndex(e=>e.kind==="result");
    const needsReview=events.slice(Math.max(0,result)).some(e=>e.refs.some(r=>!r.available)||(e.action_id&&!e.action_available));
    return {...row,events,candidateNeedsReview:events.some(e=>e.candidate_refs.some(p=>!p.available)),needsReview};
  });
}
export function createIssue({scope,key,title,hypothesis="",nextAction=""}) {
  key=subject(scope,key);
  if(!scopeData(scope,key)||!field(title,100)) return fail("invalid_scope","需要明确的员工或部门与议题标题。");
  const db=openDb(),id=newId("issue"),t=new Date().toISOString();
  db.prepare("INSERT INTO issues(id,scope,subject_key,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(id,scope,key,field(title,100),"open",t,t);
  if(field(hypothesis)||field(nextAction)) db.prepare("INSERT INTO issue_events(id,issue_id,kind,note,refs,action_id,created_at) VALUES(?,?,?,?,?,?,?)").run(newId("ie"),id,"hypothesis",[field(hypothesis),field(nextAction)].filter(Boolean).join("\n"),"[]",null,t);
  return {ok:true,id};
}
export function addIssueEvent(id,{kind,note,refs=[],actionId=null,actionVersion,expectedUpdatedAt}) {
  const db=openDb(),row=db.prepare("SELECT * FROM issues WHERE id=?").get(id);
  if(!row||row.updated_at!==expectedUpdatedAt) return fail("stale","议题已变化，请刷新后重试。");
  const data=subject(row.scope,row.subject_key)===row.subject_key?scopeData(row.scope,row.subject_key):null;
  if(!data||!["hypothesis","evidence","next","result","reopen"].includes(kind)||!field(note)||!Array.isArray(refs)||refs.length>20) return fail("invalid_event","填写一项议题进展。");
  const graph=evidenceGraph(db),valid=availableEvidence(db,graph),allowed=new Set(data.verified.map(x=>x.id));
  if(refs.some(r=>!r||!allowed.has(r.id)||!valid.has(r.id)||!["supports","opposes"].includes(r.direction))) return fail("invalid_evidence","支持和反对依据均须来自当前范围内已核实记录。");
  if (new Set(refs.map(r=>r.id)).size!==refs.length) return fail("invalid_evidence","同一依据只能选择一个核对方向。");
  if (refs.some(r=>r.version!==graph.version(r.id))) return fail("stale","证据或上游记录已变化，请重新打开议题核对当前内容。");
  if(kind==="evidence"&&!refs.length) return fail("invalid_evidence","请至少选择一项证据。");
  const linked=actionId ? scopedActions(data,db).find(a=>a.id===actionId) : null;
  if(actionId && !linked) return fail("invalid_action","跟进必须是当前范围已核承诺。");
  if (linked && actionVersion!==linked.revision) return fail("stale","关联承诺已变化，请重新打开议题核对结果。");
  if(kind==="result" && actionId && (linked.status!=="done" || !field(linked.outcome))) return fail("verification_required","用于验证结果的承诺必须已完成并记录结果。");
  if(kind==="result"&&!refs.length&&!actionId) return fail("verification_required","记录验证结果时请选择已核实证据或关联承诺。");
  const t=new Date(Math.max(Date.now(),Date.parse(row.updated_at)+1)).toISOString();db.exec("BEGIN");try {
    db.prepare("INSERT INTO issue_events(id,issue_id,kind,note,refs,action_id,created_at,action_snapshot) VALUES(?,?,?,?,?,?,?,?)").run(newId("ie"),id,kind,field(note),JSON.stringify(refs.map(r=>({id:r.id,direction:r.direction,version:graph.version(r.id)}))),actionId,t,linked?actionSnapshot(linked):null);
    db.prepare("UPDATE issues SET status=?,updated_at=? WHERE id=?").run(kind==="result"?"reviewed":kind==="reopen"?"open":row.status,t,id);db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e}
  return {ok:true};
}

export function decisionDeskWithIssues(sessionId) {

  return readWithMaterials(openDb(),()=>readDesk(sessionId),()=>{
    throw Object.assign(new Error("议题依据刚有变化，请刷新后重试。"),{code:"views_changed",statusCode:409});
  });
}
function readDesk(sessionId) {
  const desk=sessionDecisionDesk(sessionId);
  if(!desk)return null;
  const issues=readIssues("session",sessionId,desk),links=new Map();
  for(const issue of issues)for(const event of issue.events)for(const ref of event.candidate_refs)if(ref.available){
    const key=ref.type+":"+ref.id;
    if(!links.has(key))links.set(key,new Set());
    links.get(key).add(issue.id);
  }
  for(const group of desk.groups)for(const row of group.rows){
    row.issueIds=[...(links.get(row.type+":"+row.id)||[])];
    row.noted=row.issueIds.length>0;
  }
  return {...desk,issues};
}
export function noteDecisionGroup(sessionId,{groupId,groupRevision,rowIds,note,issueId=null,expectedUpdatedAt,title}={}){
  const db=openDb();
  const desk=sessionDecisionDesk(sessionId,db);
  if(!desk||desk.readOnly)return fail("read_only","当前场次不可写入议题备注。");
  const group=desk.groups.find(g=>g.id===groupId);
  if(!group||group.revision!==groupRevision)return fail("stale","候选或版本已变化，请刷新再试。");
  if(!Array.isArray(rowIds)||!rowIds.length||rowIds.length>500||new Set(rowIds).size!==rowIds.length||!field(note,2000))return fail("invalid_note","请选择相关候选并填写备注。");
  const wanted=new Set(rowIds),rows=group.rows.filter(r=>wanted.has(r.id));
  if(rows.length!==wanted.size)return fail("invalid_candidate","仅可关联当前议题卡中的候选条目。");
  const pointers=rows.map(r=>({id:r.id,type:r.type,content:r.content,session_id:sessionId,groupId:group.id,revision:r.revision}));
  const old=issueId?db.prepare("SELECT * FROM issues WHERE id=? AND scope='session' AND subject_key=?").get(issueId,sessionId):null;
  if(issueId&&(!old||old.updated_at!==expectedUpdatedAt))return fail("stale","请选择本场当前议题并刷新。");
  if(!old&&!field(title,100))return fail("title_required","新议题需要人工确认的标题。");
  const id=old?.id||newId("issue"),t=old?new Date(Math.max(Date.now(),Date.parse(old.updated_at)+1)).toISOString():nowIso();
  db.exec("BEGIN");try{
    if(!old)db.prepare("INSERT INTO issues(id,scope,subject_key,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(id,"session",sessionId,field(title,100),"open",t,t);
    db.prepare("INSERT INTO issue_events(id,issue_id,kind,note,refs,action_id,created_at,candidate_refs) VALUES(?,?,?,?,?,?,?,?)").run(newId("ie"),id,"candidate_note",field(note,2000),"[]",null,t,JSON.stringify(pointers));
    db.prepare("UPDATE issues SET updated_at=? WHERE id=?").run(t,id);db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  return {ok:true,id};
}
