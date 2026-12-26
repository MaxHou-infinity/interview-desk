import {createHash} from "node:crypto";
import {openDb,workspaceId,nowIso} from "./db.js";
import {reviewedRows} from "./review.js";
import {readWithMaterials} from "./analysis-materials.js";
import {actionScope,assignmentCheck} from "./action-scope.js";
import {parseTranscript} from "./transcript.js";
import {primarySpeaker,speakerMatcher} from "./speaker-match.js";
import {isSelfLabel} from "./people.js";

const stale=()=>({ok:false,status:409,error:"stale_reminder",message:"承诺、原话、员工或提醒已经变化。请刷新后重新核对。"});
const invalid=message=>({ok:false,status:400,error:"invalid_reminder",message});
const sha=data=>createHash("sha256").update(JSON.stringify(data)).digest("hex");

export function installBriefReminders(db){
  db.exec(`CREATE TABLE IF NOT EXISTS brief_reminders(
    action_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, session_id TEXT NOT NULL, person_id TEXT NOT NULL,
    action_revision TEXT NOT NULL, contact_label TEXT NOT NULL, source_stamp TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('active','held','cancelled')), updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS brief_contact ON brief_reminders(person_id,state);
    CREATE INDEX IF NOT EXISTS brief_scene ON brief_reminders(session_id,state);`);

  for(const [table,fields,where,ops] of [
    ["actions",["id","session_id","revision","status","analysis_id","review_note","in_rollup","draft_state","content","owner","kind","due"],r=>"action_id="+r+".id"],
    ["source_revisions",["session_id","transcript","feedback","action_source"],r=>"session_id="+r+".session_id",["INSERT","UPDATE","DELETE"]],
    ["speaker_owners",["label","session_id","person_id"],r=>"session_id="+r+".session_id",["INSERT","UPDATE","DELETE"]],
    ["people",["id","name","employee_id","from_roster","roster_active"],r=>"person_id="+r+".id OR contact_label="+r+".name",["INSERT","UPDATE","DELETE"]],
    ["person_aliases",["person_id","alias"],r=>"contact_label="+r+".alias",["INSERT","UPDATE","DELETE"]],
    ["analyses",["session_id","status","version","content_md"],r=>"session_id="+r+".session_id AND "+r+".status='committed'"]
  ]){
    for(const op of ops||["UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="UPDATE"?["NEW","OLD"]:["OLD"];
      const when=op==="UPDATE"?"WHEN "+fields.map(f=>"OLD."+f+" IS NOT NEW."+f).join(" OR "):"";
      db.exec(`CREATE TRIGGER IF NOT EXISTS brief_hold_${table}_${op} AFTER ${op} ON ${table} ${when}
        BEGIN UPDATE brief_reminders SET state='held',revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE state='active' AND (${refs.map(where).join(" OR ")}); END;`);
    }
  }
}

function choices(db,sid,segments){
  const roster=db.prepare(`SELECT p.id,p.name,p.employee_id,p.dept_l1,p.dept_l2 FROM session_people sp
    JOIN people p ON p.id=sp.person_id WHERE sp.session_id=? AND sp.role IS NOT 'unlabeled_assigned'
    AND p.from_roster=1 AND p.roster_active=1 AND length(trim(p.employee_id))>0
    AND NOT EXISTS(SELECT 1 FROM people q WHERE q.id<>p.id AND q.from_roster=1 AND q.roster_active=1 AND q.employee_id=p.employee_id)
    ORDER BY p.employee_id,p.id`).all(sid);
  if(!roster.length)return [];
  const owners=new Map(db.prepare("SELECT label,person_id FROM speaker_owners WHERE session_id=?").all(sid).map(x=>[x.label,x.person_id]));
  const find=db.prepare("SELECT id FROM people WHERE name=? UNION SELECT person_id AS id FROM person_aliases WHERE alias=?");
  const raw=new Map(),mixed=new Set();
  for(const s of segments){
    if(!s.speaker||isSelfLabel(s.speaker)||!s.text.trim())continue;
    if(!raw.has(s.speaker))raw.set(s.speaker,s);
    else if(s.speakerRaw!==raw.get(s.speaker).speakerRaw)mixed.add(s.speaker);
  }
  const found=new Map(),identify=speakerMatcher(db,sid,segments),signed=assignmentCheck(db);
  for(const [label,seg] of raw){
    if(mixed.has(label))continue;
    const primary=primarySpeaker(label);
    if(!primary)continue;
    const labels=[...new Set([label,primary])];
    const explicit=labels.filter(l=>owners.has(l)).map(l=>owners.get(l));
    const ids=[...new Set(labels.flatMap(l=>find.all(l,l).map(p=>p.id)))];
    if(explicit.some(id=>!id)||new Set(explicit).size>1)continue;
    const pid=explicit[0]||(ids.length===1&&ids[0]);
    const person=roster.find(p=>p.id===pid);
    if(!person||found.has(pid)||isSelfLabel(person.name)||identify.resolve(label,seg)?.personId!==pid)continue;

    if((ids.length!==1||!labels.includes(person.name))&&
       !labels.some(l=>owners.get(l)===pid&&signed(sid,person,l)))continue;
    if(ids.length&&!ids.includes(pid))continue;
    found.set(pid,{...person,label,seg});
  }
  return [...found.values()];
}

function readSource(db,row,resolve){
  if(!row||row.kind!=="promise"||row.status!=="open")return null;
  const scope=resolve(row);
  if(!scope.self||!Number.isInteger(scope.segment)||!scope.timecode)return null;
  const session=db.prepare(`SELECT s.id,s.date,s.original_text,v.transcript,v.action_source,v.feedback
    FROM sessions s LEFT JOIN source_revisions v ON v.session_id=s.id WHERE s.id=? AND s.current_analysis_id=?
      AND s.in_rollup=1 AND s.temporary_view=0 AND s.archived_at IS NULL`).get(row.session_id,row.analysis_id);
  if(!session)return null;
  const {segments}=parseTranscript(session.original_text||"");
  const quote=segments[scope.segment];
  if(!quote||!isSelfLabel(quote.speaker)||quote.timecode!==scope.timecode||!quote.text.trim())return null;
  const people=choices(db,row.session_id,segments);
  const stamp=sha([row.id,row.revision,row.content,row.due,row.analysis_id,session.transcript,session.feedback,
    session.action_source,quote,people]);
  return {people,stamp,quote};
}
const excerpt=s=>({label:s.speakerRaw||s.speaker,text:s.text.slice(0,420),shortened:s.text.length>420,segment:s.index,timecode:s.timecode});

function plan(db,body){
  const space=workspaceId(db);
  if(body?.workspaceId!==space)return stale();
  const {actionId,revision,personId=null}=body;
  if(typeof actionId!=="string"||typeof revision!=="string"||!revision||personId!==null&&typeof personId!=="string")
    return invalid("请选择一条有效的本人承诺。");
  const current=db.prepare("SELECT * FROM brief_reminders WHERE action_id=?").get(actionId);
  const id=db.prepare("SELECT session_id FROM actions WHERE id=? AND revision=?").get(actionId,revision);
  if(!id)return stale();
  const row=reviewedRows(db,"actions",id.session_id).find(x=>x.id===actionId);
  if(!row||row.revision!==revision||row.kind!=="promise"||row.status!=="open")return stale();
  const proof=readSource(db,row,actionScope(db,{approvedRows:[row]}));
  const selected=proof?.people.find(p=>p.id===personId);
  if(personId!==null&&!selected)return stale();
  const pinned=current?.state==="active"&&current.source_stamp===proof?.stamp&&
    proof.people.some(p=>p.id===current.person_id);
  const state=pinned?"active":current&&current.state!=="cancelled"?"held":"none";
  const roster=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;
  const stamp=sha([space,actionId,revision,personId,current,proof?.stamp,roster]);
  return {ok:true,workspaceId:space,sessionId:id.session_id,actionId,revision,state,stamp,people:proof?.people.map(({seg,...p})=>p)||[],
    pinnedId:pinned?current.person_id:null,quote:proof?excerpt(proof.quote):null,contact:selected?excerpt(selected.seg):null,
    reason:!proof?"没有唯一定位的本人承诺原话。":!proof.people.length?"本场暂无同时具备在册工号、场次关联和原始发言的员工。":"",
    sourceStamp:proof?.stamp};
}

export function previewBriefReminder(body){
  const db=openDb();
  return readWithMaterials(db,()=>{const {sourceStamp,...page}=plan(db,body);return page;},stale);
}

export function changeBriefReminder(body){
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try{
    const page=plan(db,body);
    if(!page.ok||body.stamp!==page.stamp)return stale();
    const {actionId,revision,op,personId}=body;
    if(op==="cancel"){
      if(personId||page.state==="none")return stale();
      db.prepare("UPDATE brief_reminders SET state='cancelled',revision=revision+1,updated_at=? WHERE action_id=?").run(nowIso(),actionId);
    }else if(op==="pin"){
      if(page.state==="active")return invalid("请先取消原有提醒，再选择其他人。");
      const person=page.people.find(p=>p.id===personId);
      if(!person||body.checked!==true||!page.contact||page.reason)return invalid("请先核对原话与对方工号。");
      db.prepare(`INSERT INTO brief_reminders(action_id,revision,session_id,person_id,action_revision,contact_label,source_stamp,state,updated_at)
       VALUES(?,1,?,?,?,?,?,'active',?) ON CONFLICT(action_id) DO UPDATE SET state='active',revision=revision+1,
       session_id=excluded.session_id,person_id=excluded.person_id,action_revision=excluded.action_revision,
       contact_label=excluded.contact_label,source_stamp=excluded.source_stamp,updated_at=excluded.updated_at`)
        .run(actionId,page.sessionId,personId,revision,person.label,page.sourceStamp,nowIso());
    }else return invalid("请选择设置或取消提醒。");
    db.exec("COMMIT");
    return {ok:true};
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

export function reminderStates(db){
  return new Map(db.prepare("SELECT action_id,state FROM brief_reminders WHERE state<>'cancelled'").all().map(r=>[r.action_id,r.state]));
}

export function remindersFor(db,personId){
  const entries=db.prepare("SELECT * FROM brief_reminders WHERE person_id=? AND state='active' ORDER BY updated_at DESC").all(personId);
  if(!entries.length)return [];
  const approvedRows=reviewedRows(db,"actions");
  const resolve=actionScope(db,{approvedRows}),verified=new Map(approvedRows.map(r=>[r.id,r])),out=[];
  for(const e of entries){
    const row=verified.get(e.action_id);
    if(!row||row.revision!==e.action_revision||row.session_id!==e.session_id)continue;
    const proof=readSource(db,row,resolve);
    if(!proof||proof.stamp!==e.source_stamp||!proof.people.some(p=>p.id===personId))continue;
    out.push({actionId:e.action_id,sessionId:e.session_id,revision:e.revision,content:row.content,due:row.due||null});
  }
  return out.sort((a,b)=>(a.due||"9999").localeCompare(b.due||"9999"));
}
