import {createHash,randomUUID} from "node:crypto";
import {openDb,nowIso,workspaceId} from "./db.js";
import {getStudy} from "./studies.js";
import {checkPlan,checkRecords,checkReview,currentDay,describeMeasure} from "../public/js/measures.js";

export function installMeasures(db){
  db.exec(`CREATE TABLE IF NOT EXISTS study_measures (
    id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
    study_id TEXT NOT NULL REFERENCES studies(id),
    source_stamp TEXT NOT NULL, event TEXT NOT NULL, body TEXT NOT NULL,
    created_at TEXT NOT NULL, PRIMARY KEY (id, revision)
  );
  CREATE INDEX IF NOT EXISTS measures_by_study ON study_measures(study_id,id,revision DESC);`);
}
const error=(message,status=400)=>({ok:false,message,status});
const conflict=()=>error("专题来源或观察卡已更新，请保留输入并刷新核对。",409);
const validId=x=>typeof x==="string" && x.trim() && x.length<=120 && !x.includes("\0");

function inSnapshot(fn,write=false){
  const db=openDb();
  if(db.isTransaction && !write)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=fn(db);
    if(write && result.ok)db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

function source(studyId){
  if(!validId(studyId))return error("请先选择一个专题。");
  const data=getStudy(studyId);
  if(!data.ok)return data;
  const {study,passages}=data;
  const stamp=createHash("sha256").update(JSON.stringify([study,
    passages.map(p=>[p.sessionId,p.segment,p.versioned?p.reference:p.fingerprint,p.role])])).digest("hex");
  return {ok:true,study:{id:study.id,title:study.title,closed:study.state==="closed",
    stamp,unavailable:passages.filter(p=>p.unavailable).length}};
}
const sourceIssue=(row,study)=>study.unavailable?"专题有摘录失效，请先核对原文。":
  row.source_stamp!==study.stamp?"关联专题或原话已变化，需重新确认来源。":"";
const latest=(db,id)=>validId(id)?db.prepare("SELECT * FROM study_measures WHERE id=? ORDER BY revision DESC LIMIT 1").get(id):null;
const info=()=>({workspaceId:workspaceId(),today:currentDay()});

function get(db,id,revision=null){
  const last=latest(db,id);
  if(!last)return error("没有找到这张业务观察卡。",404);
  let row=last;
  if(revision!=null){
    if(!/^[1-9]\d{0,8}$/.test(String(revision)))return error("版本号无效。");
    row=db.prepare("SELECT * FROM study_measures WHERE id=? AND revision=?").get(id,Number(revision));
    if(!row)return error("没有找到这次记录。",404);
  }
  const origin=source(row.study_id);
  if(!origin.ok)return origin;
  const history=db.prepare("SELECT revision,event,created_at FROM study_measures WHERE id=? ORDER BY revision DESC").all(id);
  const card={id,revision:row.revision,historical:row.revision!==last.revision,
    sourceIssue:sourceIssue(row,origin.study),...JSON.parse(row.body)};
  return {...origin,...info(),card,history};
}

export function getMeasure(id,revision=null){
  return inSnapshot(db=>get(db,id,revision));
}

export function listMeasures(studyId){
  return inSnapshot(db=>{
    if(studyId==null || studyId===""){
      const studies=db.prepare(`SELECT s.id,s.title,s.state,COUNT(DISTINCT m.id) AS total
        FROM studies s LEFT JOIN study_measures m ON s.id=m.study_id
        GROUP BY s.id ORDER BY s.state='closed',s.updated_at DESC,s.id`).all();
      return {ok:true,...info(),studies};
    }
    const origin=source(studyId);
    if(!origin.ok)return origin;
    const rows=db.prepare(`SELECT * FROM study_measures m WHERE m.study_id=?
      AND NOT EXISTS(SELECT 1 FROM study_measures n WHERE n.id=m.id AND n.revision>m.revision)
      ORDER BY m.created_at DESC,m.rowid DESC`).all(studyId).map(row=>{
        const body=JSON.parse(row.body),{plan,frozenDay,records,review}=body;
        const issue=sourceIssue(row,origin.study);
        const {blocked}=describeMeasure({...body,sourceIssue:issue});
        return {id:row.id,revision:row.revision,change:plan.change,main:plan.main.name,guard:plan.guard.name,
          beforeFrom:plan.beforeFrom,afterTo:plan.afterTo,sourceIssue:issue,
          status:issue?"核对来源":!frozenDay?"拟定口径":!records?"待录入":!review?"待核对":blocked.length?"仅列读数":"已核对"};
      });
    return {...origin,...info(),rows};
  });
}

const actions={
  create:["studyId","plan"],edit:["plan"],freeze:[],record:["records"],review:["review"],rebase:[]
};
export function changeMeasure(input){
  if(!input || typeof input!=="object" || Array.isArray(input))return error("请提供观察卡内容。");
  const {op,id,revision,stamp}=input;
  if(typeof op!=="string" || !Object.hasOwn(actions,op))return error("未知操作。");
  const allowed=["op","stamp",...actions[op],...(op==="create"?[]:["id","revision"])];
  if(Object.keys(input).some(k=>!allowed.includes(k)))return error("仅可提交当前步骤的内容。");
  return inSnapshot(db=>{
    const row=op==="create"?null:latest(db,id);
    if(op!=="create" && (!row || row.revision!==revision))return conflict();
    const studyId=row?row.study_id:input.studyId;
    const origin=source(studyId);
    if(!origin.ok)return origin;
    const {study}=origin;
    if(study.closed)return error("专题已收起，重新打开后可继续记录。",409);
    if(study.unavailable)return error("专题存在失效原话，请先回专题核对。",409);
    if(stamp!==study.stamp || row && (op==="rebase")!==(row.source_stamp!==stamp))return conflict();
    const body=row?JSON.parse(row.body):{plan:null,frozenDay:null,records:null,review:null};
    const today=currentDay();
    if(op==="create" || op==="edit"){
      if(body.frozenDay)return error("口径已锁定，需要改目标或观察期时请另开一张观察卡。",409);
      const checked=checkPlan(input.plan);
      if(!checked.ok)return checked;
      body.plan=checked.value;
    }else if(op==="freeze"){
      if(body.frozenDay)return error("口径已锁定。",409);
      body.frozenDay=today;
    }else if(op==="record"){
      if(!body.frozenDay)return error("先锁定口径再录入读数。");
      const checked=checkRecords(body.plan,input.records,today);
      if(!checked.ok)return checked;
      body.records=checked.value;

      body.review=null;
    }else if(op==="review"){
      if(!body.records)return error("请先记录读数。");
      if(body.plan.afterTo>=today)return error("观察期结束后的次日才能核对。");
      const checked=checkReview(input.review);
      if(!checked.ok)return checked;
      body.review=checked.value;
    }else if(op==="rebase"){

      body.review=null;
      body.records=null;
    }
    const key=row?id:"measure_"+randomUUID();
    db.prepare("INSERT INTO study_measures(id,revision,study_id,source_stamp,event,body,created_at) VALUES(?,?,?,?,?,?,?)")
      .run(key,row?revision+1:1,studyId,stamp,op,JSON.stringify(body),nowIso());
    return get(db,key);
  },true);
}
