import {waitingChanged} from "./desk-review.js";
import {openDb,workspaceId} from "./db.js";
import {getComputedViews,personSubjectKey,reviewDesk} from "./views.js";
import {getPersonDetail,getDeptDetail} from "./analytics.js";
import {listIssues} from "./issues.js";

function directoryEntry(row){
  const {subject_key,subject_label,reviewOnly,waiting,insightTotal}=row;
  const {counts,self,ambiguousIdentity,person,conflictLinks=[]}=row.content;
  return {subject_key,subject_label,reviewOnly,waiting,insightTotal,
    openConflicts:conflictLinks.filter(l=>l.status==="candidate"||l.status==="confirmed").length,
    content:{counts,self,ambiguousIdentity,person:person?{
      id:person.id,name:person.name,employee_id:person.employee_id,dept_l1:person.dept_l1,dept_l2:person.dept_l2
    }:null}};
}

function subjectPage(scope,input,db){
  const {key:requested="",person=false,sandbox=false}=input;
  const employee=scope==="person";
  if(person&&(!employee||!db.prepare("SELECT 1 FROM people WHERE id=?").get(requested)))
    return {ok:false,status:409,error:"stale_person",message:"员工身份已变化，请从目录重新选择。"};
  const data=getComputedViews({scope,sandbox});
  const desk=reviewDesk(scope,requested,data[scope],db,{grouped:input.grouped===true});
  const views=desk.views.map(directoryEntry);
  const key=employee?requested:requested||(views.find(v=>v.subject_key!=="_unassigned")||views[0])?.subject_key||"";
  const subjectKey=employee?personSubjectKey(db,key):key;
  const detail=!key?null:employee?getPersonDetail(key,{sandbox}):getDeptDetail(key,{sandbox});
  const isolated=employee&&(!subjectKey||detail?.ambiguousIdentity);
  const issues=!key||isolated?[]:listIssues(scope,key);
  return {ok:true,workspaceId:workspaceId(),key,subjectKey,detail,meta:data.meta,
    ready:data.meta.hasItems,issues,views,sharedNames:desk.sharedNames,waiting:isolated?null:desk.waiting};
}

const action=({id,revision,session_id,date,session,content,kind,status,legacy})=>({id,revision,session_id,date,session,content,kind,status,legacy});
function maxPage({sandbox=false}){
  const {max,meta}=getComputedViews({scope:"max",sandbox});
  const {sessionCount,legacySessionCount,suggestedWeights,dimensionStats=[],legacyDimensions=[],trend=[],
    legacyDimensionsNote,talkRatioNote,talkRatio=[],promises=[],actions=[],radar}=max[0]?.content||{};
  const compact=dimensionStats.map(({dimension,count,avg,min,max,latest,delta,series=[]})=>({
    dimension,count,avg,min,max,latest,delta,
    series:series.map(({session_id,score})=>({session_id,score}))
  }));
  return {ok:true,workspaceId:workspaceId(),meta,c:{
    sessionCount,legacySessionCount,suggestedWeights:{confirmed:suggestedWeights?.confirmed},
    dimensionStats:compact,trend,radar,legacyDimensionsNote,talkRatioNote,
    legacyDimensions:legacyDimensions.map(({dimension,count})=>({dimension,count})),
    talkRatio:talkRatio.filter(t=>t.selfDetected).map(({session_id,date,title,selfShare,selfDetected})=>({session_id,date,title,selfShare,selfDetected})),
    promises:promises.filter(x=>x.status!=="done").map(action),
    actions:actions.filter(x=>x.status==="open").map(action)
  }};
}

export function readReviewGroup(body){
  const db=openDb();
  if(!body||body.workspaceId!==workspaceId(db)||!["person","dept"].includes(body.scope)||
     !body.key||typeof body.key!=="string"||typeof body.stamp!=="string")return waitingChanged();
  const version=db.prepare("SELECT data_version FROM pragma_data_version");
  const start=version.get().data_version;
  const {key,scope}=body;
  if(scope==="person"&&!personSubjectKey(db,key))return waitingChanged();
  const result=reviewDesk(scope,key,[],db,{grouped:true,request:body}).waiting;
  if(start!==version.get().data_version||!result?.ok)return waitingChanged();
  return {...result,workspaceId:body.workspaceId,key,scope};
}

export function readViewPage(scope,input={}){
  if(!["dept","person","max"].includes(scope))return {ok:false,status:404,error:"not_found"};
  const db=openDb(),stamp=db.prepare("SELECT data_version FROM pragma_data_version");

  for(let attempt=0;attempt<2;attempt++){
    const start=stamp.get().data_version;
    const page=scope==="max"?maxPage(input):subjectPage(scope,input,db);
    if(start===stamp.get().data_version)return page;
  }
  return {ok:false,status:409,error:"views_changed",message:"正在更新访谈资料，请稍后重试。"};
}
