import {createHash,randomUUID} from "node:crypto";
import {openDb,workspaceId,nowIso} from "./db.js";
import {getSampling} from "./sampling.js";
import {agreementContexts} from "./agreement-context.js";
import {localDateStr,validDue} from "./followups.js";
import {evidenceGraph} from "./lineage.js";
import {availableEvidence} from "./review.js";
import {independentRecord} from "./event-record.js";
import {parseTranscript} from "./transcript.js";
import {resolveReferences} from "./time-reference.js";
import {speakerMatcher} from "./speaker-match.js";

export function installHandoffs(db){
  db.exec(`CREATE TABLE IF NOT EXISTS handoff_versions(
    id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
    study_id TEXT NOT NULL REFERENCES studies(id),edited_at TEXT NOT NULL,
    topic TEXT NOT NULL,body TEXT NOT NULL,bindings TEXT NOT NULL,held INTEGER NOT NULL DEFAULT 0,
    held_keys TEXT NOT NULL DEFAULT '[]',request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,PRIMARY KEY(id,revision)
  );
  CREATE INDEX IF NOT EXISTS handoff_by_study ON handoff_versions(study_id,id,revision DESC);
  CREATE INDEX IF NOT EXISTS handoff_bound ON handoff_versions(study_id) WHERE held=0 AND bindings!='[]';
  CREATE TRIGGER IF NOT EXISTS handoff_closed AFTER UPDATE OF state ON studies
    WHEN OLD.state IS NOT NEW.state AND NEW.state='closed'
    BEGIN UPDATE handoff_versions SET held=1 WHERE study_id=NEW.id AND held=0; END;`);

  for(const [table,columns,test] of [
    ["speaker_owners",["session_id","label","person_id"],"p.session_id=*.session_id AND p.speaker=*.label"],
    ["person_aliases",["alias","person_id"],"p.speaker=*.alias"],
    ["people",["name","employee_id","dept_l1","dept_l2","roster_active","from_roster"],
      "p.speaker=*.name OR p.speaker IN (SELECT alias FROM person_aliases WHERE person_id=*.id) OR "+
      "(p.session_id,p.speaker) IN (SELECT session_id,label FROM speaker_owners WHERE person_id=*.id)"],
    ["session_people",["session_id","person_id","role"],"p.session_id=*.session_id AND ("+
      "p.speaker=(SELECT name FROM people WHERE id=*.person_id) OR "+
      "p.speaker IN (SELECT alias FROM person_aliases WHERE person_id=*.person_id) OR "+
      "p.speaker IN (SELECT label FROM speaker_owners WHERE session_id=*.session_id AND person_id=*.person_id))"]
  ]){
    for(const op of ["INSERT","UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const condition=refs.map(r=>"("+test.replaceAll("*.",r+".")+")").join(" OR ");

      const firstSame=table==="speaker_owners"&&op==="INSERT"?` AND NOT EXISTS(
        SELECT 1 FROM session_people x WHERE x.session_id=NEW.session_id AND x.person_id=NEW.person_id AND
          (SELECT count(*)=1 AND min(id)=x.person_id FROM (
            SELECT id FROM people WHERE name=NEW.label UNION SELECT person_id FROM person_aliases WHERE alias=NEW.label
          )))`:"";
      const changed=" WHEN EXISTS(SELECT 1 FROM handoff_versions WHERE held=0 AND bindings!='[]')"+firstSame+
        (op==="UPDATE"?" AND ("+columns.map(k=>"NEW."+k+" IS NOT OLD."+k).join(" OR ")+")":"");

      const affected=`SELECT b.value FROM json_each(handoff_versions.bindings) b
        JOIN sample_origins p ON p.study_id=handoff_versions.study_id AND p.quote_key=b.value
        WHERE (${condition}) AND b.value NOT IN (SELECT value FROM json_each(handoff_versions.held_keys))`;
      db.exec(`CREATE TRIGGER IF NOT EXISTS handoff_${table}_${op} AFTER ${op} ON ${table}${changed} BEGIN
        UPDATE handoff_versions SET held_keys=(SELECT json_group_array(value) FROM (
          SELECT value FROM json_each(handoff_versions.held_keys) UNION ${affected}))
          WHERE held=0 AND bindings!='[]' AND study_id IN (SELECT p.study_id FROM sample_origins p WHERE ${condition})
            AND EXISTS (${affected});
      END;`);
    }
  }
}

const stale=()=>fail("专题、摘录、业务事实或本次复盘已经变化。请保留输入，重新打开核对。",409);
const fail=(message,status=400)=>({ok:false,status,message});
const missing=()=>fail("没有找到这次交接复盘或指定版本。",404);
const validId=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,120}$/.test(x);
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const only=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const normalized=s=>s.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"").toLowerCase();
const text=(x,n)=>typeof x==="string"&&x.length<=n&&!/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(x);
function transact(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const out=fn(db);
    if(write&&out.ok)db.exec("COMMIT");
    return out;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

function originals(db,choices){
  const sessions=new Map();
  for(const c of choices){
    if(!sessions.has(c.sessionId))sessions.set(c.sessionId,new Map());
    sessions.get(c.sessionId).set(c.segment,c);
  }
  const out=new Map();
  if(!sessions.size)return out;
  const rows=db.prepare(`SELECT f.* FROM facts f JOIN sessions s ON f.session_id=s.id
    WHERE f.session_id IN (SELECT value FROM json_each(?)) AND f.in_rollup=1 AND f.origin!='clarification'
      AND f.analysis_id=s.current_analysis_id AND f.event_record IS NOT NULL AND f.speaker IS NOT NULL
    ORDER BY f.session_id,f.id`).all(JSON.stringify([...sessions.keys()]));
  if(!rows.length)return out;
  const graph=evidenceGraph(db),allowed=availableEvidence(db,graph);
  const read=db.prepare("SELECT original_text FROM sessions WHERE id=?");
  let prev,segments,match,starts;
  for(const row of rows){
    if(!allowed.has(row.id)||graph.basisStamp(row)||!independentRecord(row))continue;
    if(prev!==row.session_id){
      prev=row.session_id;
      segments=parseTranscript(read.get(prev).original_text).segments;
      match=speakerMatcher(db,prev,segments);
      starts=new Set(segments.map(t=>t.seconds).filter(Number.isFinite));
    }
    const refs=resolveReferences("facts",row,segments,{starts});
    const own=refs.matched.filter(s=>match(row.speaker,s));
    const attached=own.map(s=>sessions.get(prev).get(s.index));
    if(!own.length||attached.some(c=>!c)||new Set(attached.map(c=>c.personId)).size!==1)continue;
    const version=sha([graph.version(row.id),attached.map(c=>c.version)]);
    out.set(row.id,{fact:{id:row.id,version,sessionId:prev,date:attached[0].date,speaker:row.speaker,content:row.content},
      keys:attached.map(c=>c.quoteKey)});
  }
  return out;
}

function context(db,studyId){
  const sample=getSampling(studyId,{withContext:true});
  if(!sample.ok)return null;
  const {topic,exclusions}=sample;
  const study={id:studyId,title:topic.title,closed:topic.closed};
  const scope=agreementContexts(db,[studyId]).get(studyId);
  if(!scope)return null;
  const epoch=db.prepare("SELECT epoch FROM hypothesis_topics WHERE study_id=?").get(studyId)?.epoch||0;
  const topicKey=sha([topic.version,epoch]);
  const choices=sample.choices.map(({version,quoteKey,personId,speaker,text,timecode,date,sessionId,segment,before,after})=>
    ({version,quoteKey,personId,speaker,text,timecode,date,sessionId,segment,before,after}));
  const clips=new Map(choices.map(c=>[c.version,c]));
  const links=originals(db,choices),facts=[...links.values()].map(r=>r.fact);

  const stamp=sha([workspaceId(db),scope.stamp,topicKey,[...clips.keys()],facts.map(f=>f.version)]);
  return {study,stamp,topicKey,clips,links,page:{study,stamp,choices,exclusions,facts}};
}
const latest=(db,id)=>db.prepare("SELECT * FROM handoff_versions WHERE id=? ORDER BY revision DESC LIMIT 1").get(id);
function project(row,d){
  const body=JSON.parse(row.body);
  const revoked=d.study.closed||row.topic!==d.topicKey||row.held===1;
  const held=new Set(JSON.parse(row.held_keys));
  const refs=body.refs.filter(r=>!revoked&&d.clips.has(r.clip)&&!held.has(d.clips.get(r.clip).quoteKey));
  const missing=body.refs.length-refs.length;
  const linked=body.fact&&d.links.get(body.fact.id);
  const missingFact=Boolean(body.fact&&(revoked||linked?.fact.version!==body.fact.version||linked.keys.some(k=>held.has(k))));
  const reason=d.study.closed?"专题已收起，重新打开后请核对。":row.topic!==d.topicKey?"研究问题已变化，请核对是否仍指同一次交接。":
    row.held||held.size?"专题曾收起或来源归属有变，请重新核对。":missing||missingFact?"所选原话或业务原件有变化，请重新核对。":"";
  return {id:row.id,revision:row.revision,edited:row.edited_at,paused:!!reason,reason,missing,missingFact,
    body:{...body,refs,fact:missingFact?null:body.fact}};
}
function page(db,d,row=null){
  const rows=db.prepare(`SELECT h.* FROM handoff_versions h
    JOIN handoff_versions first ON first.id=h.id AND first.revision=1
    WHERE h.study_id=? AND NOT EXISTS(SELECT 1 FROM handoff_versions n WHERE n.id=h.id AND n.revision>h.revision)
    ORDER BY first.rowid`).all(d.study.id).map(r=>{
      const {id,revision,edited,paused,body:{code,step,day}}=project(r,d);
      return {id,revision,edited,code,step,day,paused};
    });

  const order=new Map();
  const group=r=>r.code||"\0"+r.id;
  for(const r of rows)if(!order.has(group(r)))order.set(group(r),order.size);
  rows.sort((a,b)=>order.get(group(a))-order.get(group(b))||
    Number(!a.day)-Number(!b.day)||a.day.localeCompare(b.day));
  const history=row?db.prepare("SELECT revision,edited_at AS edited FROM handoff_versions WHERE id=? ORDER BY revision DESC").all(row.id):[];
  const record=row?{...project(row,d),latest:history[0].revision,historical:row.revision!==history[0].revision}:null;
  return {ok:true,workspaceId:workspaceId(db),...d.page,rows,record,history};
}
function read(db,q){
  if(!only(q,["study","id","revision"])||q.study!==undefined&&!validId(q.study)||q.id!==undefined&&!uuid(q.id)||
    q.revision!==undefined&&(!q.id||!["number","string"].includes(typeof q.revision)||!(/^[1-9]\d{0,8}$/.test(String(q.revision)))))
    return fail("请核对专题、交接记录和版本。");
  if(!q.study&&!q.id){
    const studies=db.prepare(`SELECT s.id,s.title,s.state,
      (SELECT count(*) FROM handoff_versions h WHERE h.study_id=s.id AND h.revision=1) AS count
      FROM studies s ORDER BY s.state='closed',s.updated_at DESC,s.id`).all()
      .map(({id,title,state,count})=>({id,title,closed:state==="closed",count}));
    return {ok:true,workspaceId:workspaceId(db),studies};
  }
  const row=!q.id?null:q.revision===undefined?latest(db,q.id):
    db.prepare("SELECT * FROM handoff_versions WHERE id=? AND revision=?").get(q.id,Number(q.revision));
  if(q.id&&(!row||q.study&&q.study!==row.study_id))return missing();
  const d=context(db,row?.study_id||q.study);
  return d?page(db,d,row):missing();
}

const fields=["code","step","day","rule","sent","received","impact","inference","counter","next"];
const sides=["rule","sent","received","impact","counter"];
const modes=["direct","relay","unknown"];
function prepare(input,d){
  if(!only(input,[...fields,"refs","fact"]))return fail("请核对交接内容。");
  const body={};
  for(const k of fields){
    const value=input[k]===undefined?"":input[k];
    const short=["code","step","day"].includes(k);
    if(!text(value,short?80:600)||short&&/[\r\n]/.test(value))return fail("代号、环节各限一行 80 字，其他笔记各限 600 字。");
    body[k]=value.trim();
  }
  if(body.day&&(validDue(body.day)!==body.day||body.day>localDateStr()))return fail("请核对实际发生日期，未知可留空。");
  const refs=input.refs===undefined?[]:input.refs;
  if(!Array.isArray(refs)||refs.length>24)return fail("一张交接记录最多关联 24 段原话。");
  const used=new Set();
  body.refs=[];
  for(const r of refs){
    if(!only(r,["clip","side","mode","origin","checked"])||!sides.includes(r.side)||!modes.includes(r.mode)||
      !text(r.origin,80)||/[\r\n]/.test(r.origin))return fail("请核对原话用途、经手情况和来源代号。");
    const c=d.clips.get(r.clip);
    if(!c)return stale();
    if(r.checked!==true)return fail("请逐段核对原话、发言人和这次交接的关系。");
    if(used.has(c.quoteKey))return fail("同一段原话只能关联一次，副本不能重复使用。");
    used.add(c.quoteKey);
    body.refs.push({clip:r.clip,side:r.side,mode:r.mode,origin:r.origin.trim()});
  }
  body.fact=null;
  if(input.fact!==null&&input.fact!==undefined){
    const f=input.fact;
    if(!only(f,["id","version","checked"])||f.checked!==true)return fail("请先核对业务原件对应的是同一事件和环节。");
    const attached=d.links.get(f.id);
    if(!attached||attached.fact.version!==f.version)return stale();
    body.fact={id:f.id,version:f.version};
    for(const k of attached.keys)used.add(k);
  }
  if(!used.size&&!fields.some(k=>normalized(body[k])))return fail("请记录一个细节，或选择本专题的原话。");
  return {ok:true,body,bindings:JSON.stringify([...used])};
}
function save(db,b){
  if(!only(b,["studyId","id","workspaceId","stamp","revision","requestId","rechecked","body"])||
      !validId(b.studyId)||!uuid(b.requestId)||!Number.isSafeInteger(b.revision)||b.revision<0||
      (b.revision===0?b.id!==null:!uuid(b.id))||b.rechecked!==undefined&&typeof b.rechecked!=="boolean")
    return fail("请核对交接记录和版本。");
  if(b.workspaceId!==workspaceId(db))return fail("资料库已切换，请重新打开专题。",412);
  const hash=sha([b.studyId,b.id,b.stamp,b.revision,b.body,b.rechecked]);
  const retry=db.prepare("SELECT id,request_hash FROM handoff_versions WHERE request_id=?").get(b.requestId);
  if(retry)return retry.request_hash===hash?read(db,{id:retry.id}):stale();
  const previous=b.id?latest(db,b.id):null;
  if(b.id&&(!previous||previous.revision!==b.revision||previous.study_id!==b.studyId))return stale();
  const d=context(db,b.studyId);
  if(!d||d.study.closed||d.stamp!==b.stamp)return stale();
  const paused=previous&&project(previous,d).paused;
  if(paused&&b.rechecked!==true)return fail("这次交接的依据有变化。请核对保留的内容并重新选择相关来源。",409);
  const p=prepare(b.body,d);
  if(!p.ok)return p;
  const body=JSON.stringify(p.body);
  if(previous&&!paused&&body===previous.body)return page(db,d,previous);
  const id=b.id||randomUUID();
  db.prepare(`INSERT INTO handoff_versions(id,revision,study_id,edited_at,topic,body,bindings,request_id,request_hash)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id,b.revision+1,b.studyId,nowIso(),d.topicKey,body,p.bindings,b.requestId,hash);
  return page(db,d,latest(db,id));
}

export function getHandoffs(q={}){return transact(false,db=>read(db,q));}
export function changeHandoff(input){return transact(true,db=>save(db,input));}
