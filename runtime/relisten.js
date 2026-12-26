import {createHash,randomUUID} from "node:crypto";
import {openDb,workspaceId} from "./db.js";
import {practiceConversation,practiceVersion} from "./coach.js";

export function installRelisten(db){
  db.exec(`CREATE TABLE IF NOT EXISTS relisten_versions(
      id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), edited_at TEXT NOT NULL,
      session_id TEXT NOT NULL, segment INTEGER NOT NULL, source_version TEXT NOT NULL,
      fields TEXT NOT NULL, PRIMARY KEY(id,revision)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS relisten_anchor ON relisten_versions(session_id,segment,source_version) WHERE revision=1;
    CREATE INDEX IF NOT EXISTS relisten_history ON relisten_versions(session_id,id,revision);
    CREATE TABLE IF NOT EXISTS relisten_sources(session_id TEXT PRIMARY KEY,revision TEXT NOT NULL);`);

  const rotate=query=>`INSERT INTO relisten_sources(session_id,revision)
    SELECT DISTINCT session_id,lower(hex(randomblob(16))) FROM (${query}) WHERE session_id IS NOT NULL
    ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision;`;
  db.exec(`CREATE TRIGGER IF NOT EXISTS relisten_title AFTER UPDATE OF title ON sessions
    WHEN OLD.title IS NOT NEW.title BEGIN ${rotate("SELECT NEW.id AS session_id")} END;
    CREATE TRIGGER IF NOT EXISTS relisten_plan_owner AFTER UPDATE OF speaker ON coach_practice
      WHEN OLD.speaker IS NOT NEW.speaker BEGIN ${rotate("SELECT NEW.session_id")} END;
    CREATE TRIGGER IF NOT EXISTS relisten_plan_removed AFTER DELETE ON coach_practice
      BEGIN ${rotate("SELECT OLD.session_id")} END;
    CREATE TRIGGER IF NOT EXISTS relisten_owner_added AFTER INSERT ON speaker_owners
      BEGIN ${rotate("SELECT NEW.session_id")} END;
    CREATE TRIGGER IF NOT EXISTS relisten_owner_changed AFTER UPDATE OF session_id,label,person_id ON speaker_owners
      WHEN OLD.session_id IS NOT NEW.session_id OR OLD.label IS NOT NEW.label OR OLD.person_id IS NOT NEW.person_id
      BEGIN ${rotate("SELECT NEW.session_id UNION SELECT OLD.session_id")} END;
    CREATE TRIGGER IF NOT EXISTS relisten_owner_removed AFTER DELETE ON speaker_owners
      BEGIN ${rotate("SELECT OLD.session_id")} END;
    CREATE TRIGGER IF NOT EXISTS relisten_owner_named AFTER UPDATE OF name,employee_id ON people
      WHEN OLD.name IS NOT NEW.name OR OLD.employee_id IS NOT NEW.employee_id
      BEGIN ${rotate("SELECT session_id FROM speaker_owners WHERE person_id=NEW.id UNION SELECT session_id FROM session_people WHERE person_id=NEW.id")} END;`);
}
export function relistenSummary(db,sessionId){
  return db.prepare("SELECT count(*) AS count FROM relisten_versions WHERE session_id=? AND revision=1").get(sessionId);
}

const fail=(message,status=400)=>({ok:false,message,status});
const wrong=()=>fail("资料库已切换，请回到原资料库继续。",412);
const stopped="访谈、原话或发言归属已变化。已暂停对照和修改，保存过的私人记录仍可回看。";
const stale=()=>fail(stopped,409);
const conflict=()=>fail("另一窗口已保存修改，请打开最新记录。",409);
const expired=()=>fail("对照已过期或预期已变化。请保留反思，再回到原问题重新对照。",409);
const only=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const validId=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,150}$/.test(x);
const sha=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const prediction=["guess","alternative","neutral"];
const reflections=["missed","effect","next"];
const fixed=fields=>sha(prediction.map(k=>fields[k]));
const clean=s=>s.replace(/[\s\p{Cf}]/gu,"");
function readFields(input,save){
  const keys=save?[...prediction,...reflections]:prediction;
  if(!only(input,keys))return null;
  const fields={};
  for(const k of keys){
    const value=input[k]===undefined?"":input[k];
    if(typeof value!=="string"||value.length>600||value.includes("\0"))return null;
    fields[k]=value.trim();
  }
  if(!clean(fields.guess)||clean(fields.guess)===clean(fields.alternative))return null;
  if(save&&!reflections.some(k=>clean(fields[k])))return null;
  return fields;
}
function transact(write,fn){
  const db=openDb();
  if(db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=fn(db);
    db.exec(result.ok?"COMMIT":"ROLLBACK");
    return result;
  }catch(error){db.exec("ROLLBACK");throw error;}
}

const memory=new WeakMap();
const lifetime=30*60*1000;
function cache(db){
  if(!memory.has(db))memory.set(db,{tickets:new Map(),seen:new Set()});
  const local=memory.get(db),now=Date.now();
  for(const [key,value] of local.tickets)
    if(now<value.created||now>=value.created+lifetime||performance.now()-value.started>=lifetime)local.tickets.delete(key);
  return local;
}
const location=(version,index)=>sha([version,index]);
function reveal(local,scene,index,fields){
  const ticket=randomUUID(),created=Date.now(),anchor=location(scene.version,index);
  const seen=local.seen.has(anchor);
  local.seen.add(anchor);
  if(local.seen.size>2048)local.seen.delete(local.seen.values().next().value);
  if(local.tickets.size>=256)local.tickets.delete(local.tickets.keys().next().value);
  local.tickets.set(ticket,{created,started:performance.now(),anchor,expectation:fixed(fields)});
  return {ok:true,seen,ticket,expiresAt:new Date(created+lifetime).toISOString(),clip:scene.pairs.get(index)};
}

const line=({index,speaker,timecode,text})=>({index,speaker,timecode,text});
function sceneOf(db,id){
  const c=practiceConversation(db,id);
  if(!c)return null;
  const pairs=new Map();
  c.turns.forEach((t,i)=>{
    const next=c.turns[i+1];
    if(t.speaker!==c.speaker||!next?.speaker||next.speaker===t.speaker||!clean(t.text)||!clean(next.text))return;
    pairs.set(t.index,{mine:line(t),reply:line(next)});
  });
  if(!pairs.size)return null;
  const revision=db.prepare("SELECT revision FROM relisten_sources WHERE session_id=?").get(id)?.revision;
  const transcript=db.prepare("SELECT transcript FROM source_revisions WHERE session_id=?").get(id)?.transcript;

  const source=sha(["relisten-v1",practiceVersion(db,id,c.sourceHash),revision,transcript]);
  return {session:{id,title:c.title,date:c.date},source,version:sha([workspaceId(db),source]),pairs};
}
const current=(db,id)=>db.prepare("SELECT * FROM relisten_versions WHERE id=? ORDER BY revision DESC LIMIT 1").get(id);
const anchored=(db,id,index,version)=>db.prepare("SELECT id FROM relisten_versions WHERE session_id=? AND segment=? AND source_version=? AND revision=1")
  .get(id,index,version)?.id;
function detail(db,sessionId,record=null,scene=sceneOf(db,sessionId)){
  const matches=(version,index)=>scene?.source===version&&scene.pairs.has(index);
  const paused=!scene||Boolean(record&&!matches(record.source_version,record.segment));
  const items=db.prepare(`SELECT id,revision,edited_at AS edited,segment AS 'index',source_version
    FROM relisten_versions r WHERE session_id=? AND NOT EXISTS
      (SELECT 1 FROM relisten_versions n WHERE n.id=r.id AND n.revision>r.revision)
    ORDER BY edited_at DESC,rowid DESC`).all(sessionId).map(({source_version,...r})=>({...r,paused:!matches(source_version,r.index)}));
  const saved=new Map(items.filter(x=>!x.paused).map(x=>[x.index,x.id]));
  const turns=[];
  if(!paused&&!record){
    const {seen}=cache(db);
    for(const [index,{mine}] of scene.pairs){
      const savedId=saved.get(index)||null;
      turns.push({index,timecode:mine.timecode,text:mine.text,savedId,seen:!!savedId||seen.has(location(scene.version,index))});
    }
  }
  const versions=record?db.prepare("SELECT revision,edited_at AS edited,fields FROM relisten_versions WHERE id=? ORDER BY revision DESC")
    .all(record.id).map(r=>({...r,fields:JSON.parse(r.fields)})):[];
  return {ok:true,workspaceId:workspaceId(db),session:paused?{id:sessionId,date:null,title:null}:scene.session,
    turns,version:paused?null:scene.version,items,count:items.length,paused,reason:paused?stopped:"",
    id:record?.id||null,revision:record?.revision||0,index:record?.segment??null,versions,
    clip:!paused&&record?scene.pairs.get(record.segment):null};
}
export function getRelisten(query={}){
  if(!only(query,["space","session","id"])||(query.session!=null)===(query.id!=null)||!validId(query.session??query.id))
    return fail("请选择访谈或保存过的练习。");
  return transact(false,db=>{
    if(query.space!==workspaceId(db))return wrong();
    const row=query.id?current(db,query.id):null;
    if(query.id&&!row)return fail("未找到此练习。",404);
    const sid=row?.session_id||query.session;
    if(!row&&!db.prepare("SELECT 1 FROM sessions WHERE id=?").get(sid)&&!relistenSummary(db,sid).count)
      return fail("未找到此访谈。",404);
    return detail(db,sid,row);
  });
}

const common=["op","workspaceId","session","version","index"];
export function changeRelisten(body){
  const save=body?.op==="save",show=body?.op==="reveal",validate=body?.op==="validate";
  const edit=body?.id!==undefined;
  const extra=show?[]:edit?["id","revision"]:["ticket"];
  if(!(show||save||validate)||!only(body,[...common,...extra,...(validate?[]:["fields"])])||!validId(body.session)||
      (edit&&(!validId(body.id)||!Number.isSafeInteger(body.revision)||body.revision<1))||
      ((!validate||body.index!==undefined||body.ticket!==undefined)&&(!Number.isSafeInteger(body.index)||body.index<0)))
    return fail("请核对练习场次和所选发言。");
  const fields=validate?null:readFields(body.fields,save);
  if(!validate&&!fields)return fail("请先写下预期，第二种预期须不同。保存前请至少留下一项反思。每栏最多 600 字。");
  return transact(save,db=>{
    if(body.workspaceId!==workspaceId(db))return wrong();
    const {session,index,version}=body;
    const scene=sceneOf(db,session);
    if(!scene||scene.version!==version||(index!==undefined&&!scene.pairs.has(index)))return stale();
    const previous=edit?current(db,body.id):null;
    if(edit&&(!previous||previous.session_id!==session||previous.source_version!==scene.source||
      (index!==undefined&&previous.segment!==index)||!scene.pairs.has(previous.segment)))return stale();
    if(previous&&previous.revision!==body.revision)return conflict();
    const local=cache(db);
    const ticket=local.tickets.get(body.ticket);
    if(!edit&&!show&&(save||body.ticket!==undefined)){
      if(!ticket||ticket.anchor!==location(version,index)||(save&&ticket.expectation!==fixed(fields)))return expired();
    }
    if(validate&&index===undefined)return {ok:true};
    const existing=anchored(db,session,index,scene.source);
    if(!edit&&existing){
      if(save&&ticket?.saved===existing){
        const record=current(db,existing);
        if(record.revision===1&&record.fields===JSON.stringify(fields))return detail(db,session,record,scene);
      }
      return {...conflict(),existing};
    }
    if(validate)return {ok:true};
    if(show)return reveal(local,scene,index,fields);
    const encoded=JSON.stringify(fields);
    if(previous){
      if(fixed(JSON.parse(previous.fields))!==fixed(fields))return fail("对照时的预期和提问不能改写。可在下方补记反思。",409);
      if(previous.fields===encoded)return detail(db,session,previous,scene);
    }
    const id=previous?.id||randomUUID();
    db.prepare(`INSERT INTO relisten_versions(id,revision,edited_at,session_id,segment,source_version,fields)
      VALUES(?,?,?,?,?,?,?)`).run(id,(previous?.revision||0)+1,new Date().toISOString(),session,index,scene.source,encoded);
    if(ticket)ticket.saved=id;
    return detail(db,session,current(db,id),scene);
  });
}
