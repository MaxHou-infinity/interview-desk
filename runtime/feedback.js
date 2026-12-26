import {createHash,randomUUID} from "node:crypto";
import {openDb,nowIso,workspaceId} from "./db.js";
import {reviewedRows} from "./review.js";
import {localDateStr,validDue} from "./followups.js";

const failure=(message,status=400)=>({ok:false,status,message});
const stale=()=>failure("记录或来源已更新。请保留输入，再打开最新版本核对。",409);
const hash=items=>createHash("sha256").update(JSON.stringify(items)).digest("hex");
const text=(v,max)=>typeof v==="string"&&v.length<=max&&!v.includes("\0");
const label=(v,max)=>text(v,max)&&v.trim().length&&!/[\r\n]/.test(v);
const validId=v=>text(v,120)&&/^[\w-]+$/.test(v);
const permission=p=>["ask","private","anonymous"].includes(p);
const finished=stage=>["resolved","stopped"].includes(stage);
const permitted={
  planned:["progress","shared","stop","change"],
  waiting:["progress","shared","continue","resolve","stop","change"],
  resolved:["reopen"],stopped:["reopen"]
};
const transition={progress:null,change:"planned",shared:"waiting",continue:"planned",resolve:"resolved",stop:"stopped",reopen:"planned",rebind:"planned"};
const actions=db=>new Map(reviewedRows(db,"actions").map(r=>[r.id,r]));

function sourceReader(db){
  const sessions=db.prepare(`SELECT s.id,s.date,s.title,v.feedback,v.action_source,
    CASE WHEN v.feedback IS NULL THEN s.original_text END AS original_text
    FROM sessions s LEFT JOIN source_revisions v ON v.session_id=s.id
    WHERE s.id=? AND s.archived_at IS NULL AND s.temporary_view=0`);
  const links=db.prepare("SELECT p.id,p.name,p.employee_id,l.role FROM people p JOIN session_people l ON l.person_id=p.id WHERE l.session_id=? ORDER BY p.id");
  const seen=new Map();
  return id=>{
    if(seen.has(id))return seen.get(id);
    const source=sessions.get(id);
    if(!source)return null;
    const {feedback,action_source,...session}=source;
    const item={session,people:links.all(id),feedback,action_source};
    seen.set(id,item);
    return item;
  };
}
function evidence(db,sessionId,actionId,verified,read=sourceReader(db)) {
  if(!sessionId)return actionId?null:{stamp:null};
  if(!validId(sessionId) || (actionId&&!validId(actionId)))return null;
  const source=read(sessionId);
  if(!source)return null;
  const {session,people,feedback,action_source}=source;
  let action=null;
  if(actionId){
    const a=(verified||actions(db)).get(actionId);
    if(!a||a.session_id!==sessionId)return null;
    action={id:a.id,revision:a.revision,analysisId:a.analysis_id,status:a.status,content:a.content,owner:a.owner,due:a.due,kind:a.kind};
  }

  const parts=[session,people,action];
  if(feedback)parts.push(feedback);
  if(action && action_source)parts.push(action_source);
  const stamp=hash(parts);
  return {stamp,title:session.title,date:session.date,sessionId,action};
}
export function feedbackContext({sessionId,actionId}={}){
  if(!validId(sessionId)||(actionId!=null&&!validId(actionId)))return failure("来源信息不完整。");
  const source=evidence(openDb(),sessionId,actionId);
  return source?{ok:true,source}:failure("访谈或已核行动已不可用。请回到原场次核对。",409);
}

function summary(row,available,today){
  const paused=Boolean(row.held||!available);
  return {
    id:row.id,revision:row.revision,subject:row.subject,contact:row.contact,permission:row.permission,
    stage:row.stage,paused,nextDate:row.next_date,updated:row.updated_at,
    sessionId:row.session_id,actionId:row.action_id,
    due:!paused&&!finished(row.stage)&&!!row.next_date&&row.next_date<=today
  };
}
export function listFeedback(){
  const db=openDb(),today=localDateStr();
  const rows=db.prepare("SELECT * FROM feedback_threads ORDER BY next_date='',next_date,updated_at DESC,id").all();
  const checked=rows.some(r=>r.action_id&&!r.held)?actions(db):null;
  const read=sourceReader(db);
  return {ok:true,today,scope:workspaceId(db),rows:rows.map(r=>{
    const source=!r.held&&evidence(db,r.session_id,r.action_id,checked,read);
    return summary(r,source&&source.stamp===r.anchor,today);
  })};
}
export function getFeedback(id){
  if(!validId(id))return failure("无效的反馈记录。");
  const db=openDb();
  const row=db.prepare("SELECT * FROM feedback_threads WHERE id=?").get(id);
  if(!row)return failure("未找到该条反馈记录。",404);
  const source=evidence(db,row.session_id,row.action_id);
  const today=localDateStr();
  const thread=summary(row,source&&source.stamp===row.anchor,today);
  const log=db.prepare("SELECT revision,event,note,next_date AS nextDate,permission,created_at AS created FROM feedback_log WHERE thread_id=? ORDER BY revision DESC").all(id);
  return {ok:true,today,thread,log,source:source?.stamp?source:null};
}

function create(db,body) {
  const {subject,contact,permission:p,note="",nextDate,sessionId=null,actionId=null,stamp=null}=body;
  if(!label(subject,100)||!label(contact,60)||!permission(p)||!text(note,1200)||typeof nextDate!=="string"||!validDue(nextDate))
    return failure("请填写简短主题、回访对象、可沟通范围和有效的回看日期。");
  const id=body.id===undefined?randomUUID():body.id;
  if(!validId(id)||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)))return failure("记录编号无效。");
  if((sessionId!==null&&!validId(sessionId))||(actionId!==null&&!validId(actionId)))return failure("关联来源无效。");
  const request=hash([subject,contact,p,note,nextDate,sessionId,actionId,stamp]);
  const old=db.prepare("SELECT request_hash FROM feedback_threads WHERE id=?").get(id);
  if(old)return request===old.request_hash?getFeedback(id):stale();
  const source=evidence(db,sessionId,actionId);
  if(!source||source.stamp!==stamp)return stale();
  const time=nowIso();
  db.prepare(`INSERT INTO feedback_threads
    (id,created_at,updated_at,request_hash,revision,subject,contact,permission,next_date,stage,session_id,action_id,anchor)
    VALUES(?,?,?,?,1,?,?,?,?,'planned',?,?,?)`)
    .run(id,time,time,request,subject.trim(),contact.trim(),p,nextDate,sessionId,actionId,stamp);
  append(db,id,1,"create",note,nextDate,p,time);
  return getFeedback(id);
}
function append(db,id,rev,op,note,next,p,time){
  db.prepare("INSERT INTO feedback_log(thread_id,revision,event,note,next_date,permission,created_at) VALUES(?,?,?,?,?,?,?)")
    .run(id,rev,op,note.trim(),next,p,time);
}
function apply(db,body) {
  if(body.scope!==undefined&&body.scope!==workspaceId(db))return stale();
  const {id,op,note="",revision}=body;
  if(op==="create")return create(db,body);
  if(!validId(id)||!Number.isSafeInteger(revision)||!Object.hasOwn(transition,op)||!text(note,1200)||!note.trim())
    return failure("请写下本次更新的具体内容，最多 1200 字。");
  const current=getFeedback(id);
  if(!current.ok)return current;
  const {thread:r,source}=current;
  if(r.revision!==revision)return stale();
  const attested=body.checked===true;
  if(r.paused){
    if(op==="rebind"){
      if(!attested||!source?.stamp||body.stamp!==source.stamp||!permission(body.permission))return stale();
    }else if(op!=="stop"||finished(r.stage))return stale();
  }else if(!permitted[r.stage]?.includes(op))return failure("当前阶段不支持该操作。",409);
  if(op==="shared"&&(!attested||r.permission==="ask"))return failure("请先确认沟通范围，并确认自己实际反馈过。");
  if(op==="resolve"&&!attested)return failure("需要对方已经明确回复并表示问题得到解决。");
  const p=["change","rebind"].includes(op)?body.permission:r.permission;
  if(!permission(p))return failure("请选择沟通范围。");
  const stage=transition[op]||r.stage;
  const next=finished(stage)?"":body.nextDate;
  if(!finished(stage)&&(!text(next,10)||!validDue(next)))return failure("请安排下一次回看的日期。");
  const time=nowIso();
  const result=db.prepare(`UPDATE feedback_threads SET revision=revision+1,updated_at=?,permission=?,stage=?,next_date=?,
     held=CASE WHEN ? THEN 0 ELSE held END,anchor=CASE WHEN ? THEN ? ELSE anchor END WHERE id=? AND revision=?`)
    .run(time,p,stage,next,Number(op==="rebind"),Number(op==="rebind"),source?.stamp||null,id,revision);
  if(!result.changes)return stale();
  append(db,id,revision+1,op,note,next,p,time);
  return getFeedback(id);
}
export function changeFeedback(body){
  if(!body||typeof body.op!=="string"||Array.isArray(body))return failure("无法识别反馈记录。");
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=apply(db,body);
    db.exec(result.ok?"COMMIT":"ROLLBACK");
    return result;
  }catch(err){if(db.isTransaction)db.exec("ROLLBACK");throw err;}
}

export function feedbackReader(db,rows){
  const read=sourceReader(db),verified=new Map(rows.map(a=>[a.id,a]));
  return (sessionId,actionId)=>evidence(db,sessionId,actionId,verified,read)?.stamp;
}
