import {createHash,randomUUID} from "node:crypto";
import {openDb,workspaceId,nowIso} from "./db.js";
import {localDateStr,validDue} from "./followups.js";
import {installAgreementContext,agreementContext,agreementContexts} from "./agreement-context.js";

export function installAgreements(db){
  installAgreementContext(db);
  db.exec(`CREATE TABLE IF NOT EXISTS agreement_versions(
    id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
    op TEXT NOT NULL, at TEXT NOT NULL, study_id TEXT NOT NULL REFERENCES studies(id),
    basis TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(id,revision)
  );
  CREATE INDEX IF NOT EXISTS agreement_topic ON agreement_versions(study_id,id,revision DESC);`);
}

const fail=(message,status=400)=>({ok:false,status,message});
const stale=()=>fail("约定或关联专题已更新。请保留输入，重新打开核对。",409);
const missing=()=>fail("未找到这条约定或指定版本。",404);
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const object=x=>x&&typeof x==="object"&&!Array.isArray(x);
const exact=(o,keys)=>object(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const validId=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,120}$/.test(x);
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const day=x=>typeof x==="string"&&validDue(x)===x;
const text=(x,max)=>typeof x==="string"&&x.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(x)&&
  x.replace(/[\s\p{Cf}]/gu,"").length>0;
const current="NOT EXISTS(SELECT 1 FROM agreement_versions n WHERE n.id=v.id AND n.revision>v.revision)";

function transaction(write,fn,db=openDb()){
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=fn(db);
    if(write&&result.ok)db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

const info=db=>({ok:true,workspaceId:workspaceId(db),today:localDateStr()});
const project=({id,title,stamp,closed,unavailable,passages})=>({id,title,stamp,closed,unavailable,passages});
const issue=(row,source)=>!source?.available?source?.reason||"专题依据暂不可用。":
  row.basis!==source.stamp?"专题依据已有变化，请核对当时的会议记录。":"";
const latest=(db,id)=>db.prepare("SELECT * FROM agreement_versions WHERE id=? ORDER BY revision DESC LIMIT 1").get(id);

function list(db,{study,reminders=false}={}){
  const rows=db.prepare(`SELECT v.id,v.revision,v.study_id AS studyId,v.at,v.basis,
      json_extract(v.body,'$.decision') decision,json_extract(v.body,'$.status') status,
      json_extract(v.body,'$.meeting') meeting,json_extract(v.body,'$.due') due
    FROM agreement_versions v WHERE ${current}
    ${study?"AND v.study_id=?":""}
    ${reminders?"AND json_extract(v.body,'$.status') IN ('open','waiting')":""}
    ORDER BY v.rowid DESC`).all(...(study?[study.id]:[]));
  const ids=study?[]:reminders?[...new Set(rows.map(r=>r.studyId))]:
    db.prepare("SELECT id FROM studies ORDER BY state='closed',updated_at DESC,id").all().map(t=>t.id);
  const topics=study?null:agreementContexts(db,ids);
  const items=rows.map(({basis,...row})=>{
    const source=study||topics.get(row.studyId);
    const reason=issue({basis},source);
    return {...row,title:source?.title||"",paused:Boolean(reason),reason,...(reminders?{stamp:source?.stamp||""}:{})};
  });
  if(reminders)return items;
  if(study)return {...info(db),study:project(study),record:null,history:[],rows:items};
  const studies=ids.map(id=>topics.get(id)).map(({id,title,closed,unavailable})=>({id,title,closed,unavailable}));
  return {...info(db),studies,rows:items};
}

export function agreementReminders(db){
  return transaction(false,db=>list(db,{reminders:true}),db);
}

function detail(db,id,revision,context){
  const last=latest(db,id);
  if(!last)return missing();
  const row=revision&&revision!==last.revision?
    db.prepare("SELECT * FROM agreement_versions WHERE id=? AND revision=?").get(id,revision):last;
  if(!row)return missing();
  const source=context||agreementContext(db,row.study_id);
  if(!source)return missing();
  const history=db.prepare("SELECT revision,op,at,json_extract(body,'$.status') status "+
    "FROM agreement_versions WHERE id=? ORDER BY revision DESC").all(id);
  const reason=issue(row,source);
  const record={...JSON.parse(row.body),id,studyId:row.study_id,revision:row.revision,lastRevision:last.revision,
    historical:last.revision!==row.revision,paused:Boolean(reason),reason,op:row.op,at:row.at};
  return {...info(db),study:project(source),record,history};
}

export function getAgreements(query={}){

  const db=openDb(),version=db.prepare("PRAGMA data_version");
  const before=version.get().data_version;
  const result=transaction(false,db=>{
    if(exact(query,[]))return list(db);
    if(exact(query,["study"])&&validId(query.study)){
      const study=agreementContext(db,query.study);
      return study?list(db,{study}):fail("未找到这个专题。",404);
    }
    if(exact(query,["id"])&&validId(query.id))return detail(db,query.id);
    if(exact(query,["id","revision"])&&validId(query.id)&&["string","number"].includes(typeof query.revision)&&
      /^[1-9]\d{0,8}$/.test(query.revision))return detail(db,query.id,Number(query.revision));
    return fail("请核对专题、约定编号和版本。");
  },db);
  return version.get().data_version===before?result:stale();
}

const meetingFields=["decision","meeting","authority","outcome","owner","step","due"];
const fields={create:meetingFields,correct:[...meetingFields,"note"],progress:["note","owner","step","due"],
  deliver:["note","proof"],stop:["note"],recheck:["note"]};
const status={try:"open",defer:"waiting",decline:"declined"};
const role=x=>text(x,80)&&!/[\r\n]/u.test(x);
function build(b,prior,paused,today){
  const {op}=b;
  const creating=op==="create"||op==="correct";
  if(!creating){
    if(!["open","waiting"].includes(prior.status))return fail("这项约定已结束。如需更正，请另存修订。",409);
    if(op!=="stop"&&paused!==(op==="recheck"))return stale();
    if(op==="deliver"&&prior.decision!=="try")return fail("暂缓再议尚未决定试行，不能登记交付。",409);
  }
  if(op!=="create"&&!text(b.note,500))return fail("请写明本次更新或核对情况，限 500 字。");
  if(creating){
    if(typeof b.decision!=="string"||!Object.hasOwn(status,b.decision)||!day(b.meeting)||b.meeting>today||
       !role(b.authority)||!text(b.outcome,500))return fail("请填写实际讨论日期、决策角色及当时的决定，角色限 80 字，决定限 500 字。");
    if(b.decision==="decline"&&[b.owner,b.step,b.due].some(x=>typeof x!=="string"||x.trim()!==""))
      return fail("决定不做时，请留空负责角色、下一步和日期。");
  }
  const assign=op==="progress"||creating&&b.decision!=="decline";
  if(assign){
    if(!role(b.owner)||!text(b.step,500)||!day(b.due))return fail("请填写负责角色、下一步和回看日期，角色限 80 字，下一步限 500 字。");
    if(b.due<(creating?b.meeting:today))return fail(creating?"回看日期不能早于会议。":"请把下一次回看安排在今天或以后。");
  }
  if(op==="deliver"&&!text(b.proof,500))return fail("请记录实际核实交付时查阅的资料位置，限 500 字。");
  const next=creating?{decision:b.decision,meeting:b.meeting,authority:b.authority.trim(),
    outcome:b.outcome.trim(),owner:"",step:"",due:"",status:status[b.decision]}:{...prior};
  if(assign)Object.assign(next,{owner:b.owner.trim(),step:b.step.trim(),due:b.due});
  if(op==="deliver")next.status="done";
  if(op==="stop")next.status="stopped";
  return {ok:true,value:{...next,note:op==="create"?"":b.note.trim(),proof:op==="deliver"?b.proof.trim():""}};
}

export function changeAgreement(b){
  if(!object(b)||typeof b.op!=="string"||!Object.hasOwn(fields,b.op))return fail("请选择业务约定的操作。");
  const create=b.op==="create";
  const keys=["op","studyId","workspaceId","stamp","requestId","checked",...(create?[]:["id","revision"]),...fields[b.op]];
  if(!exact(b,keys)||!uuid(b.requestId)||!validId(b.studyId)||b.checked!==true||
      !create&&(!validId(b.id)||!Number.isSafeInteger(b.revision)||b.revision<1))
    return fail("请核对会议记录、本次操作和所有必填项。");
  return transaction(true,db=>{
    if(b.workspaceId!==workspaceId(db))return fail("资料库已切换，请重新打开约定。",412);

    const request=digest(keys.map(key=>b[key]));
    const repeated=db.prepare("SELECT id,revision,request_hash FROM agreement_versions WHERE request_id=?").get(b.requestId);
    if(repeated){
      if(repeated.request_hash!==request)return fail("这次提交已用于另一份内容，请核对最新版本。",409);
      return {...detail(db,repeated.id),repeated:true,appliedRevision:repeated.revision};
    }
    const old=create?null:latest(db,b.id);
    if(!create&&(!old||b.revision!==old.revision||b.studyId!==old.study_id))return stale();
    const source=agreementContext(db,b.studyId);
    if(!source||source.stamp!==b.stamp)return stale();
    if(!source.available&&b.op!=="stop")return fail(source.reason||"请先核对专题依据。",409);
    const paused=Boolean(old&&issue(old,source));
    const prepared=build(b,old&&JSON.parse(old.body),paused,localDateStr());
    if(!prepared.ok)return prepared;
    const id=create?"agreement_"+randomUUID():b.id;

    const basis=b.op==="stop"?old.basis:source.stamp;
    db.prepare(`INSERT INTO agreement_versions(id,revision,op,at,study_id,basis,request_id,request_hash,body)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id,create?1:old.revision+1,b.op,nowIso(),b.studyId,basis,b.requestId,request,JSON.stringify(prepared.value));
    return detail(db,id,null,source);
  });
}
