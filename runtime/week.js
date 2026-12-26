import {createHash} from "node:crypto";
import {openDb,workspaceId} from "./db.js";
import {readWithMaterials} from "./analysis-materials.js";
import {listFollowups,validDue,localDateStr,weekWindow} from "./followups.js";
import {listFeedback} from "./feedback.js";
import {getSampling} from "./sampling.js";
import {getStudy,listStudies,readStudyBatch} from "./studies.js";
import {agreementReminders} from "./agreements.js";
import {panelReader} from "./panel.js";
import {listMeasures} from "./measures.js";
import {perspectives} from "../public/js/perspectives.js";

const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const roles=new Set(perspectives.map(([id])=>id));
const invalid=(message,status=400)=>({ok:false,status,message});
const obsolete=()=>invalid("这项安排已更新或切换了资料库，请重新打开本周安排。",409);
const firstLine=s=>String(s||"").replace(/\s+/g," ").trim().slice(0,160);

function read(db,request,target){
  const {peek,workspaceId:scope}=request;
  const space=workspaceId(db),today=localDateStr(),week=weekWindow(today);
  if(scope!=null&&scope!==space)return obsolete();
  if(peek && scope!==space)return obsolete();
  const rows=[];
  function add(item,anchor,detail){
    const row={...item,due:validDue(item.due),paused:Boolean(item.paused)};
    row.key=digest([space,row,anchor,detail]);
    if(peek){
      if(peek!==row.key||row.paused)return;

      rows.push({key:row.key,text:firstLine(detail)});
    }else rows.push(row);
  }
  const actions=!target||["promise","action"].includes(target.kind)?listFollowups({today,activeOnly:true}):{items:[]};
  for(const a of actions.items){
    if(!a.in_rollup||a.status!=="open")continue;
    const responsibility=!a.ownerAssigned?"unknown":a.ownerSelf?"self":"assigned";
    add({kind:a.type==="promise"?"promise":"action",id:a.id,due:a.due,bucket:a.bucket,responsibility},
      [a.session_id,a.revision,a.date,a.owner,a.ownerId,a.deptKeys,a.analysis_version],a.content);
  }
  if(!target||target.kind==="agreement"){
    for(const a of agreementReminders(db)){
      add({kind:"agreement",id:a.id,due:a.due,paused:a.paused,waiting:a.status==="waiting"},[a.revision,a.stamp],
        a.status==="waiting"?"核对再议条件和下一次会议日期。":"回看会议决定，核对当前进展与交付。");
    }
  }
  if(!target||target.kind==="growth"){
    const active=db.prepare("SELECT id,due FROM growth_cycles WHERE closed IS NULL").get();

    if(active)add({kind:"growth",id:active.id,due:active.due},active.id,"回到管理复盘，看看自己实际做过什么。");
  }
  const feedback=!target||target.kind==="feedback"?listFeedback().rows:[];
  for(const f of feedback){
    if(!["planned","waiting"].includes(f.stage))continue;
    add({kind:"feedback",id:f.id,due:f.nextDate,paused:f.paused,stage:f.stage,ask:f.permission==="ask"},
      [f.revision,f.contact,f.permission,f.sessionId,f.actionId],f.subject);
  }
  const sampled=new Set(db.prepare("SELECT DISTINCT study_id FROM sample_slots WHERE state<>'closed'").all().map(x=>x.study_id));
  const measured=new Set(db.prepare("SELECT DISTINCT study_id FROM study_measures").all().map(x=>x.study_id));
  for(const t of listStudies().rows){
    if(t.state==="closed"||(target&&t.id!==(target.studyId||target.id)))continue;
    if(t.due || t.state==="trial"){
      const study=getStudy(t.id);
      if(!study.ok)return obsolete();
      add({kind:"study",id:t.id,due:t.due,paused:study.passages.some(x=>x.unavailable)},
        t.revision,t.title);
    }
    if(sampled.has(t.id)){
      const plan=getSampling(t.id);
      if(!plan.ok)return obsolete();
      for(const s of plan.rows){
        if(!s.paused&&s.state!=="open")continue;
        add({kind:"sample",id:s.id,studyId:t.id,revision:s.revision,due:s.due,paused:s.paused,
          role:roles.has(s.role)?s.role:"other",assigned:Boolean(s.personId)},
          [t.revision,s.personId,plan.topic.version],t.title);
      }
    }
    if(measured.has(t.id)){
      const measures=listMeasures(t.id);
      if(!measures.ok)return obsolete();
      for(const m of measures.rows){
        if(!m.sourceIssue&&!["待录入","待核对"].includes(m.status))continue;

        add({kind:"measure",id:m.id,studyId:t.id,due:m.afterTo,paused:Boolean(m.sourceIssue),
          recorded:m.status==="待核对"},[t.revision,m.revision,measures.study.stamp],m.change);
      }
    }
  }
  if(peek)return rows.length===1?{ok:true,detail:rows[0]}:obsolete();
  rows.sort((a,b)=>(a.due||"z").localeCompare(b.due||"z")||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
  return {ok:true,today,week,workspaceId:space,rows};
}
const panel=panelReader(localDateStr,obsolete);
export function weekAgenda(body={}){
  if(!body||typeof body!=="object"||Array.isArray(body)||
      Object.keys(body).some(k=>!["peek","workspaceId"].includes(k)||typeof body[k]!=="string"||!/^[a-f0-9]{64}$/.test(body[k])))
    return invalid("请选择周计划里的有效安排。");
  const db=openDb();
  if((body.workspaceId||body.peek)&&body.workspaceId!==workspaceId(db))return obsolete();
  if(db.isTransaction)return read(db,body);
  return panel(db,cached=>{

    const target=body.peek&&cached?.rows.find(x=>x.key===body.peek);
    if(cached&&body.peek&&!target)return obsolete();
    return readWithMaterials(db,()=>readStudyBatch(db,()=>read(db,body,target)),obsolete);
  },!!body.peek);
}
