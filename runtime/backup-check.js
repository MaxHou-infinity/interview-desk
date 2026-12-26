import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {join} from "node:path";
import fs from "node:fs";
import {SCHEMA_VERSION} from "../public/js/release.js";

export const managedBackup=/^dashboard-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d\d-\d\d(?:-[0-9a-f]{16})?\.sqlite$/;
const fail=(message,status=400)=>({ok:false,status,message});
const stale=()=>fail("备份已移动、内容已变化或不在清单中。请刷新后重新选择。",409);
const digest=data=>createHash("sha256").update(data).digest("hex");
export const backupStamp=(name,stat)=>digest(JSON.stringify([name,stat.dev,stat.ino,stat.size,stat.ctimeMs,stat.mtimeMs]));
const limits=128*1024*1024;
const history=[
  [17,"meta settings sessions analyses people person_aliases session_people departments facts judgments actions scores pending_confirmations versions rollup_views roster_imports insights insight_evidence jobs clarifications fact_links issues issue_events evidence_origins"],
  [18,"analysis_materials coach_practice studies study_passages study_reviews"],
  [19,"analysis_material_holds analysis_score_sources notebooks feedback_threads feedback_log"],
  [20,"practice_editions practice_pairs sample_slots study_measures"],
  [21,"speaker_owners roster_history"],
  [22,"roster_revision roster_decisions"],
  [23,"source_revisions passage_revisions hypothesis_versions hypothesis_topics echo_versions"],
  [24,"model_use_rules analysis_model_sources"],
  [25,"round_questions round_answers sample_origins"],
  [26,"discussion_drafts discussion_scopes"],
  [27,"journey_versions journey_sources journey_marks"],
  [28,"growth_cycles coach_history"],
  [29,"agreement_contexts agreement_versions"],
  [30,"speaker_bindings speech_review_holds"],
  [31,"reference_holds"],

  [32,""],
  [33,"relisten_versions relisten_sources"],
  [34,"handoff_versions"],
  [35,"conflict_proofs"],
  [36,"clarification_proofs clarification_inputs"],
  [37,"attribution_bindings assignment_history"],
  [38,"same_person_hints people_merge_archive identity_history"],
  [39,"brief_reminders"],
  [40,""]
];
const columns={
  relisten_versions:"id revision session_id segment source_version fields",relisten_sources:"session_id revision",
  sessions:"id date title original_text current_analysis_id",people:"id name employee_id",
  analyses:"id session_id content_md",facts:"id session_id content",
  judgments:"id session_id content",actions:"id session_id content",
  studies:"id title notes",notebooks:"id title",feedback_threads:"id subject",
  sample_slots:"study_id question",study_measures:"id revision body",
  practice_pairs:"id notes",speaker_owners:"session_id label person_id",hypothesis_versions:"study_id revision topic body",
  roster_decisions:"roster_id employee_id mode selected_id",source_revisions:"session_id transcript feedback"
};

function inspect(image,name){
  const oldHeader=image[18]===2 && image[19]===2 && !/-[0-9a-f]{16}\.sqlite$/.test(name);
  if(image.subarray(0,16).toString("ascii")!=="SQLite format 3\0" || (!oldHeader && (image[18]!==1 || image[19]!==1)))
    return fail("不是完整的单文件快照。请选用看板生成的备份，勿直接使用运行中的主文件。");
  const db=new DatabaseSync(":memory:");
  try{
    if(typeof db.deserialize!=="function")return fail("当前 Node 运行环境不支持内存恢复。请使用支持内存恢复的版本，例如已验证的 Node 26.8。",422);

    if(oldHeader)image[18]=image[19]=1;
    db.deserialize(image);
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON;");
    if(db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check!=="ok"||db.prepare("PRAGMA foreign_key_check").get())
      return fail("此备份的结构或外键检查未通过。保留原文件，请换一份备份复核。",422);
    const names=new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'").all().map(r=>r.name));
    if(!names.has("meta"))return fail("缺少本工具的版本记录。",422);
    const schema=db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value;
    if(!/^\d+$/.test(schema)||Number(schema)<17||Number(schema)>Number(SCHEMA_VERSION))
      return fail("此快照的版本不在本版已验证的演练范围内。请保留原文件并使用配套程序。",422);
    if(oldHeader && schema!=="17")return fail("此版本应使用单文件快照，请勿使用运行中的主文件。",422);
    const required=history.filter(([n])=>n<=Number(schema)).flatMap(([,s])=>s.split(" ")).filter(Boolean);
    for(const table of required){
      if(!names.has(table))return fail("快照缺少对应版本的必要数据表，不能按完整备份使用。",422);
      if(columns[table]){
        const names=new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(r=>r.name));
        if((Number(schema)>=32 && ["facts","judgments"].includes(table) && !names.has("reference_edited")) || columns[table].split(" ").some(k=>!names.has(k)))return fail("快照的表字段和版本不符，请核对来源。",422);
      }
    }
    const counts={};
    for(const table of required){
      if(["sessions","analyses","people","facts","judgments","actions","studies","notebooks","feedback_threads","practice_pairs","sample_slots","study_measures"].includes(table)){
        const expression=table==="study_measures"?"DISTINCT id":"*";
        counts[table]=db.prepare("SELECT count("+expression+") AS n FROM "+table).get().n;
      }
    }
    const missing=db.prepare("SELECT count(*) AS n FROM sessions WHERE COALESCE(length(original_text),0)=0").get().n;
    return {ok:true,schema,legacyCheckpoint:oldHeader,needsUpgrade:schema!==SCHEMA_VERSION,tableCount:required.length,counts,missing};
  }finally{db.close();}
}

function rehearse({dir,name,stamp}){
  const file=join(dir,name);
  if(!fs.lstatSync(dir).isDirectory())return stale();
  const valid=st=>st.isFile() && st.nlink===1 && backupStamp(name,st)===stamp;
  const hasSidecar=()=>["-wal","-shm","-journal"].some(s=>fs.lstatSync(file+s,{throwIfNoEntry:false})!==undefined);
  if(!valid(fs.lstatSync(file))||hasSidecar())return stale();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const stat=fs.fstatSync(fd);
    if(!valid(stat))return stale();
    if(stat.size>limits)return fail("此文件超过 128 MiB，跳过内存演练以免影响本机。原备份未修改。",413);
    const bytes=Buffer.alloc(stat.size);
    try{
      let offset=0;
      while(offset<stat.size){
        const n=fs.readSync(fd,bytes,offset,stat.size-offset,offset);
        if(!n)return stale();
        offset+=n;
      }
      const fingerprint=digest(bytes);
      const result=inspect(bytes,name);
      if(hasSidecar()||!valid(fs.fstatSync(fd))||!valid(fs.lstatSync(file)))return stale();
      if(!result.ok)return result;
      return {...result,checkedAt:new Date().toISOString(),name,bytes:stat.size,fingerprint};
    }finally{bytes.fill(0);}
  }finally{fs.closeSync(fd);}
}
const unreadable=()=>fail("无法在内存中恢复此快照。请保留原文件并检查其他备份。",422);
if(!isMainThread&&workerData?.kind==="backup-drill"){
  try{parentPort.postMessage(rehearse(workerData));}
  catch(error){parentPort.postMessage(["ENOENT","ELOOP","ENOTDIR"].includes(error.code)?stale():unreadable());}
}

let busy=false;
export async function checkBackup(dir,request){
  const {name,stamp}=request||{};
  if(typeof name!=="string"||!managedBackup.test(name)||typeof stamp!=="string"||!/^[0-9a-f]{64}$/.test(stamp))return stale();
  if(busy)return fail("正在进行另一项恢复演练，请稍后再试。",409);
  busy=true;
  try{
    return await new Promise(resolve=>{
      const worker=new Worker(new URL(import.meta.url),{execArgv:[],env:{},workerData:{kind:"backup-drill",dir,name,stamp}});
      let result;
      const timer=setTimeout(()=>{result=fail("本次演练超时，未确认通过。原文件未修改。",408);void worker.terminate();},60000);
      worker.once("message",r=>{result=r;});
      worker.once("error",()=>{result=unreadable();});
      worker.once("exit",code=>{clearTimeout(timer);resolve(code===0&&result?result:result?.ok===false?result:unreadable());});
    });
  }catch{return unreadable();}finally{busy=false;}
}
