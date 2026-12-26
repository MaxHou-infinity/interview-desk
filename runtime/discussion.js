import {createHash,randomUUID} from "node:crypto";
import {openDb,workspaceId,nowIso} from "./db.js";
import {getStudy} from "./studies.js";
import {scanDisclosure} from "./disclosure.js";

export function installDiscussion(db){
  db.exec(`CREATE TABLE IF NOT EXISTS discussion_drafts(
      study_id TEXT NOT NULL REFERENCES studies(id),revision INTEGER NOT NULL CHECK(revision>0),
      basis TEXT NOT NULL,content_key TEXT NOT NULL,fields TEXT NOT NULL,saved_at TEXT NOT NULL,
      checked INTEGER NOT NULL CHECK(checked IN (0,1)),
      PRIMARY KEY(study_id,revision)
    );
    CREATE INDEX IF NOT EXISTS discussion_contents ON discussion_drafts(study_id,content_key,revision);
    CREATE TABLE IF NOT EXISTS discussion_scopes(
      id TEXT PRIMARY KEY,revision INTEGER NOT NULL
    );`);

  const touch=query=>`INSERT INTO discussion_scopes(id,revision) SELECT DISTINCT id,1 FROM (${query})
    WHERE id IS NOT NULL ON CONFLICT(id) DO UPDATE SET revision=revision+1;`;
  db.exec(`CREATE TRIGGER IF NOT EXISTS discussion_topic AFTER UPDATE ON studies BEGIN
    ${touch("SELECT NEW.id AS id")} END;
    CREATE TRIGGER IF NOT EXISTS discussion_source AFTER UPDATE OF title,in_rollup ON sessions
      WHEN OLD.title IS NOT NEW.title OR OLD.in_rollup IS NOT NEW.in_rollup BEGIN
      ${touch("SELECT study_id AS id FROM study_passages WHERE session_id=NEW.id")} END;`);
  for(const table of ["study_passages","passage_revisions","study_reviews","roster_history"]){
    for(const op of ["INSERT","UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const target=table==="roster_history"?"SELECT '$history' AS id":
        refs.map(r=>"SELECT "+r+".study_id AS id").join(" UNION ");
      db.exec(`CREATE TRIGGER IF NOT EXISTS discussion_${table}_${op} AFTER ${op} ON ${table}
        BEGIN ${touch(target)} END;`);
    }
  }
}

const keys=["ask","scope","unknown","test","measure","when"];
const ops={save:["fields","revision","checked"],check:["fields"],validate:["ticket"]};
const allowed=(obj,names)=>obj&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).every(k=>names.includes(k));
const validId=id=>typeof id==="string"&&/^[a-zA-Z0-9_-]{1,120}$/.test(id);
const clean=s=>s.normalize("NFKC").toLowerCase().replace(/[\s\p{Cf}]/gu,"");
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const fail=(message,status=400,error="invalid_discussion")=>({ok:false,status,error,message});
const stale=()=>fail("专题、原文、人员归属或讨论稿版本已有变化。请重新打开核对。",409,"stale_discussion");
const expired=()=>fail("展示检查已失效。请回到讨论稿，重新核对后再输出。",409,"expired_discussion");
const recheck=()=>fail("这份稿件的依据已变化。请对照当前资料，明确核对后另存新版，再检查输出。",409,"recheck_discussion");

function transaction(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const out=fn(db);
    if(write&&out.ok)db.exec("COMMIT");
    return out;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

function snapshot(db,id){
  const row=db.prepare(`SELECT s.state,s.revision,r.revision AS roster,
    coalesce((SELECT revision FROM discussion_scopes WHERE id=s.id),0) AS topic,
    coalesce((SELECT revision FROM discussion_scopes WHERE id='$history'),0) AS history,
    coalesce((SELECT max(revision) FROM discussion_drafts WHERE study_id=s.id),0) AS latest
    FROM studies s JOIN roster_revision r ON r.id=1 WHERE s.id=?`).get(id);
  if(!row)return null;
  const workspace=workspaceId(db);
  const {latest,...sources}=row;
  const basis=digest([workspace,id,sources]);
  return {workspaceId:workspace,basis,revision:latest,stamp:digest([basis,latest]),closed:row.state==="closed"};
}

function read(db,id,source=snapshot(db,id)){
  if(!source)return fail("找不到此研究专题。",404);
  const data=getStudy(id);
  if(!data.ok)return data;
  const {workspaceId,stamp,revision,basis}=source;
  const old=db.prepare("SELECT fields,basis,saved_at FROM discussion_drafts WHERE study_id=? AND revision=?").get(id,revision);
  const unavailable=data.passages.some(p=>p.unavailable);
  const saved=old?{fields:JSON.parse(old.fields),stale:unavailable||old.basis!==basis,savedAt:old.saved_at}:null;
  return {ok:true,workspaceId,study:data.study,passages:data.passages,stamp,revision,saved};
}
export function getDiscussion(studyId){
  if(!validId(studyId))return fail("请选择研究专题。");
  return transaction(false,db=>read(db,studyId));
}

const tickets=new WeakMap();
const validTime=(t,now)=>t&&t.seen<=now&&now<t.until&&performance.now()<t.deadline;
function issue(db,stamp,fields){
  const now=Date.now(),until=now+600000;
  const pending=tickets.get(db)||new Map();
  for(const [key,t] of pending)if(!validTime(t,now))pending.delete(key);
  if(pending.size>=128)pending.delete(pending.keys().next().value);
  const ticket=digest([randomUUID(),stamp,fields]);
  pending.set(digest(ticket),{stamp,seen:now,until,deadline:performance.now()+600000});
  tickets.set(db,pending);
  return {ok:true,hits:[],ticket,expiresAt:new Date(until).toISOString()};
}
function validate(db,b,source){
  if(typeof b.ticket!=="string"||!/^[0-9a-f]{64}$/.test(b.ticket))return expired();
  const pending=tickets.get(db),key=digest(b.ticket),t=pending?.get(key),now=Date.now();
  if(!validTime(t,now)){pending?.delete(key);return expired();}
  if(!source||source.closed||source.workspaceId!==b.workspaceId||source.stamp!==b.stamp||t.stamp!==source.stamp)return stale();
  t.seen=now;
  return {ok:true};
}

export function changeDiscussion(b){
  if(!b||typeof b.op!=="string"||!Object.hasOwn(ops,b.op)||!validId(b.studyId)||
    !allowed(b,["op","workspaceId","studyId","stamp",...ops[b.op]]))return fail("请核对讨论稿及操作。");
  const save=b.op==="save";
  return transaction(save,db=>{
    const state=snapshot(db,b.studyId);
    if(b.op==="validate")return validate(db,b,state);
    if(!state||state.workspaceId!==b.workspaceId||state.stamp!==b.stamp||save&&state.revision!==b.revision)return stale();
    if(state.closed)return fail("专题已收起，请先重新打开再核对。",409,"closed_discussion");
    if(!allowed(b.fields,keys)||keys.some(k=>typeof b.fields[k]!=="string"||!Object.hasOwn(b.fields,k)||
      b.fields[k].length>600||b.fields[k].includes("\0")))return fail("请填写六项文本，每项最多 600 字。");
    const fields=Object.fromEntries(keys.map(k=>[k,b.fields[k]]));
    const normalized=keys.map(k=>clean(fields[k]));
    if(!save&&normalized.slice(0,3).some(x=>!x))return fail("输出前请补全希望做的决定、业务影响及证据限制。");
    if(!save&&normalized.some(x=>x.includes("〔请概括可转述的现象〕")))return fail("请先概括可以转述的现象，替换原话占位。");
    const current=read(db,b.studyId,state);
    if(!current.ok)return current;
    const unavailable=current.passages.some(p=>p.unavailable);
    if(!save&&unavailable)return fail("专题中有失效摘录。请先回到专题重新定位或移出，再核对讨论稿。",409,"unavailable_discussion");

    const key=digest(normalized);
    const prior=db.prepare(`SELECT basis FROM discussion_drafts WHERE study_id=? AND content_key=?
      ORDER BY revision DESC LIMIT 1`).get(b.studyId,key);
    const oldText=prior&&prior.basis!==state.basis;
    if(save){
      if((current.saved?.stale||oldText)&&b.checked!==true)return recheck();
      db.prepare(`INSERT INTO discussion_drafts(study_id,revision,basis,content_key,fields,saved_at,checked)
        VALUES(?,?,?,?,?,?,?)`).run(b.studyId,state.revision+1,state.basis,key,JSON.stringify(fields),nowIso(),Number(!unavailable&&b.checked===true));
      return read(db,b.studyId);
    }
    if(oldText)return recheck();
    const hits=scanDisclosure(db,fields,current.passages);
    if(hits.length)return {ok:true,hits,ticket:null,expiresAt:null};
    return issue(db,state.stamp,fields);
  });
}
