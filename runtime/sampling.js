import {createHash} from "node:crypto";
import {openDb,nowIso,workspaceId} from "./db.js";
import {getStudy} from "./studies.js";
import {speakerOf} from "./compare.js";
import {ambiguousQuotes} from "./sample-origins.js";
import {perspectives} from "../public/js/perspectives.js";
import {isSelfLabel} from "./people.js";
import {localDateStr,validDue} from "./followups.js";

const sha=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const fail=(message,status=400)=>({ok:false,message,status});
const changed=()=>fail("专题、名册、取样计划或原话有变化。请保留输入，重新打开核对。",409);
const idOk=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,110}$/.test(x);
const self=s=>isSelfLabel(s.replace(/访谈人/g,"访谈人"));
const roles=new Set(perspectives.map(([key])=>key));

export function installSampling(db){
  db.exec(`CREATE TABLE IF NOT EXISTS sample_slots(
    id TEXT PRIMARY KEY, study_id TEXT NOT NULL REFERENCES studies(id),
    role TEXT NOT NULL, question TEXT NOT NULL, due TEXT NOT NULL,
    person_id TEXT, person_version TEXT, topic_version TEXT NOT NULL,
    state TEXT NOT NULL, session_id TEXT, segment INTEGER, speaker TEXT, fingerprint TEXT,
    revision INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0,
    request_hash TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sample_topic ON sample_slots(study_id,state);
  CREATE INDEX IF NOT EXISTS sample_person ON sample_slots(person_id);
  CREATE INDEX IF NOT EXISTS sample_origin ON sample_slots(session_id,segment);
  CREATE INDEX IF NOT EXISTS sample_voice ON sample_slots(speaker);
  `);

  const prior=db.prepare("SELECT sql FROM sqlite_schema WHERE name='sample_sessions_update'").get();
  if(prior?.sql.includes("AND held=0")){
    for(const table of ["sessions","session_people","study_passages","people","person_aliases","studies"])
      for(const suffix of ["update","delete","add"])db.exec("DROP TRIGGER IF EXISTS sample_"+table+"_"+suffix);
    db.exec("DROP TRIGGER IF EXISTS sample_new_voice; DROP TRIGGER IF EXISTS sample_other_voice; DROP TRIGGER IF EXISTS sample_topic_change;");
  }

  for(const [table,where,fields,add] of [
    ["sessions","session_id=*.id",["archived_at","date","in_rollup","original_text","temporary_view"],false],
    ["session_people","person_id=*.person_id AND session_id=*.session_id",["person_id","session_id","role"],true],
    ["study_passages","study_id=*.study_id AND session_id=*.session_id AND segment=*.segment",["study_id","session_id","segment","fingerprint","role"],true],
    ["people","person_id=*.id",["name","employee_id","dept_l1","dept_l2","roster_active","from_roster"],false],
    ["person_aliases","speaker=*.alias",["person_id","alias"],true],
    ["studies","study_id=*.id",["title","lens"],false]
  ]){
    const hold=(...refs)=>`UPDATE sample_slots SET held=1,revision=revision+1
      WHERE (${refs.map(ref=>where.replaceAll("*",ref)).join(" OR ")}) AND state<>'closed';`;
    db.exec(`CREATE TRIGGER IF NOT EXISTS sample_${table}_update AFTER UPDATE OF ${fields.join(",")} ON ${table}
      WHEN ${fields.map(f=>`OLD.${f} IS NOT NEW.${f}`).join(" OR ")}
      BEGIN ${add?hold("OLD","NEW"):hold("OLD")} END;
      CREATE TRIGGER IF NOT EXISTS sample_${table}_delete AFTER DELETE ON ${table} BEGIN ${hold("OLD")} END;
      ${add?`CREATE TRIGGER IF NOT EXISTS sample_${table}_add AFTER INSERT ON ${table} BEGIN ${hold("NEW")} END;`:""}`);
  }
  const duplicate=`UPDATE sample_slots SET held=1,revision=revision+1 WHERE state='heard' AND person_id<>NEW.id
    AND (speaker=NEW.name OR person_id IN (SELECT id FROM people WHERE name=NEW.name));`;
  db.exec(`CREATE INDEX IF NOT EXISTS sample_people_name ON people(name);
  CREATE TRIGGER IF NOT EXISTS sample_new_voice AFTER INSERT ON people BEGIN ${duplicate} END;
  CREATE TRIGGER IF NOT EXISTS sample_other_voice AFTER UPDATE OF name ON people WHEN OLD.name IS NOT NEW.name BEGIN ${duplicate} END;
  CREATE TRIGGER IF NOT EXISTS sample_topic_change AFTER UPDATE OF notes ON studies
    WHEN json_extract(OLD.notes,'$.question') IS NOT json_extract(NEW.notes,'$.question') BEGIN
      UPDATE sample_slots SET held=1,revision=revision+1 WHERE study_id=NEW.id AND state<>'closed';
  END;`);
}

export function sampleAgenda(db=openDb()){
  return db.prepare(`SELECT t.id,t.title,t.state,
    count(CASE WHEN s.held=0 AND s.state='open' THEN 1 END) AS planned,
    count(CASE WHEN s.held=0 AND s.state='open' AND s.due<=? THEN 1 END) AS due,
    count(CASE WHEN s.held=1 AND s.state<>'closed' THEN 1 END) AS checkCount
    FROM studies t LEFT JOIN sample_slots s ON t.id=s.study_id GROUP BY t.id
    ORDER BY t.state='closed',due DESC,checkCount DESC,t.updated_at DESC,t.id`).all(localDateStr());
}
function read(db,studyId,withContext=false){
  const today=localDateStr();
  const topics=studyId?[]:sampleAgenda(db);
  const info={ok:true,workspaceId:workspaceId(db),today,topics};
  if(!studyId)return info;
  if(!idOk(studyId))return fail("专题编号无效。");
  const data=getStudy(studyId);
  if(!data.ok)return data;
  const {study,passages}=data;
  const topic={id:study.id,title:study.title,question:study.notes.question||"",lens:study.lens};
  topic.version=sha(topic);
  topic.closed=study.state==="closed";
  const people=db.prepare(`SELECT id,name,employee_id AS number,dept_l1 AS dept,dept_l2 AS team
    FROM people WHERE from_roster=1 AND roster_active=1 AND employee_id IS NOT NULL AND trim(employee_id)<>'' ORDER BY dept,team,name,id`).all()
    .filter(p=>!self(p.name)).map(p=>({...p,version:sha(p)}));
  const byId=new Map(people.map(p=>[p.id,p])),identify=speakerOf(db),candidates=[];
  const active=new Set(db.prepare(`SELECT id FROM sessions WHERE in_rollup=1 AND archived_at IS NULL AND temporary_view=0
    AND id IN (SELECT session_id FROM study_passages WHERE study_id=?)`).all(studyId).map(r=>r.id));
  const origins=new Map(db.prepare("SELECT fingerprint,quote_key,epoch FROM sample_origins WHERE study_id=?").all(studyId)
    .map(p=>[p.fingerprint,p]));
  const exclusions={missing:0,self:0,unresolved:0,uncommitted:0,conflict:0};
  for(const line of passages){
    if(line.unavailable){exclusions.missing++;continue;}
    if(!active.has(line.sessionId)){exclusions.uncommitted++;continue;}
    if(!line.speaker||self(line.speaker)){exclusions.self++;continue;}
    const personId=identify(line.sessionId,line.speaker)?.person;
    if(!byId.has(personId)){exclusions.unresolved++;continue;}
    const {quote_key:quoteKey,epoch}=origins.get(line.fingerprint)||{};
    if(!quoteKey){exclusions.missing++;continue;}
    const identity=[line.sessionId,line.versioned?line.reference:line.fingerprint,line.segment,line.date,byId.get(personId).version];
    if(epoch)identity.push(epoch);
    const version=sha(identity);
    const {before,after,...passage}=line;
    candidates.push({...passage,personId,version,quoteKey,...(withContext?{before,after}:{})});
  }
  const conflicts=ambiguousQuotes(candidates);
  const choices=candidates.filter(c=>!conflicts.has(c.quoteKey));
  exclusions.conflict=candidates.length-choices.length;
  const clips=new Map(choices.map(c=>[c.version,c]));
  const rows=db.prepare("SELECT * FROM sample_slots WHERE study_id=? ORDER BY due,id").all(studyId).map(r=>{
    const who=byId.get(r.person_id),clip=clips.get(r.fingerprint);
    const paused=r.state!=="closed"&&Boolean(r.held||r.topic_version!==topic.version||
      r.person_id&&(!who||who.version!==r.person_version)||r.state==="heard"&&(!clip||clip.personId!==r.person_id));
    return {id:r.id,revision:r.revision,role:r.role,question:r.question,due:r.due,state:r.state,paused,
      personId:!paused&&who?.version===r.person_version?who.id:null,clip:!paused?clip?.version:null};
  });
  const heard=rows.filter(r=>!r.paused&&r.state==="heard");
  const counts={heard:heard.length,people:new Set(heard.map(r=>r.personId)).size,voices:new Set(choices.map(c=>c.personId)).size,
    open:rows.filter(r=>!r.paused&&r.state==="open").length,due:rows.filter(r=>!r.paused&&r.state==="open"&&r.due<=today).length,
    paused:rows.filter(r=>r.paused).length};
  const version=sha([topic,rows,choices.map(c=>c.version),people.map(p=>p.version)]);
  return {...info,topic,people,choices,counts,exclusions,rows,version};
}
function transaction(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{const out=fn(db);if(out.ok)db.exec("COMMIT");return out;}
  finally{if(db.isTransaction)db.exec("ROLLBACK");}
}
export function getSampling(studyId,{withContext=false}={}){
  return transaction(false,db=>read(db,studyId,withContext===true));
}
export function changeSampling(b){
  if(!b||typeof b!=="object"||!idOk(b.studyId)||!idOk(b.id)||!["create","plan","hear","close"].includes(b.op))
    return fail("请选择有效的取样计划。");
  return transaction(true,db=>{
    const data=read(db,b.studyId);
    if(!data.ok)return data;
    if(data.topic.closed)return fail("此专题已收起，请在专题中重新打开后再安排。",409);
    if(data.workspaceId!==b.workspaceId||data.topic.version!==b.topicVersion)return changed();
    const prior=data.rows.find(r=>r.id===b.id);
    if(!prior&&b.op==="create"&&db.prepare("SELECT 1 FROM sample_slots WHERE id=?").get(b.id))return changed();
    const who=data.people.find(p=>p.id===b.personId);
    const request=sha([b.studyId,b.role,b.question,b.personId,b.personVersion,b.due,b.topicVersion]);
    if(b.op==="create"&&prior){
      const saved=db.prepare("SELECT request_hash FROM sample_slots WHERE id=?").get(b.id);
      return saved.request_hash===request?data:changed();
    }
    if(b.op!=="create"&&(!prior||b.revision!==prior.revision))return changed();
    if(b.op==="close"){
      if(prior.state==="closed")return changed();
      db.prepare("UPDATE sample_slots SET state='closed',revision=revision+1,updated_at=? WHERE id=?").run(nowIso(),b.id);
    }else if(b.op==="hear"){
      if(prior.paused||prior.state!=="open"||!prior.personId||b.checked!==true)return changed();
      const clip=data.choices.find(p=>p.version===b.clip&&p.personId===prior.personId);
      if(!clip)return changed();
      const same=new Set(data.choices.filter(c=>c.quoteKey===clip.quoteKey).map(c=>c.version));
      if(data.rows.some(r=>same.has(r.clip)&&r.state==="heard"))return fail("该段原话或其同文副本已经用于一个视角，请核对是否还有其他材料。");
      db.prepare(`UPDATE sample_slots SET state='heard',session_id=?,segment=?,speaker=?,fingerprint=?,
        revision=revision+1,updated_at=? WHERE id=?`).run(clip.sessionId,clip.segment,clip.speaker,clip.version,nowIso(),b.id);
    }else{
      if(b.op==="create"&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(b.id))return fail("计划编号无效。");
      if(!roles.has(b.role)||typeof b.question!=="string"||!b.question.trim()||b.question.length>280||b.question.includes("\0")||
        typeof b.due!=="string"||!validDue(b.due))return fail("请选择视角、填写问题并安排有效日期。");
      if(b.personId!==null&&(!who||b.personVersion!==who.version))return changed();
      if(prior&&(prior.paused||prior.state!=="open")&&b.checked!==true)return changed();
      if(who&&data.rows.some(r=>!r.paused&&r.state!=="closed"&&r.id!==b.id&&r.personId===who.id&&r.role===b.role))
        return fail("这个视角已安排给同一位同事，请修改已有安排。");
      const fields=[b.role,b.question.trim(),b.due,who?.id||null,who?.version||null,b.topicVersion,nowIso()];
      if(!prior)db.prepare(`INSERT INTO sample_slots(role,question,due,person_id,person_version,topic_version,updated_at,id,study_id,state,revision,request_hash)
        VALUES(?,?,?,?,?,?,?,?,?,'open',1,?)`).run(...fields,b.id,b.studyId,request);
      else db.prepare(`UPDATE sample_slots SET role=?,question=?,due=?,person_id=?,person_version=?,topic_version=?,updated_at=?,
        state='open',held=0,revision=revision+1,session_id=NULL,segment=NULL,speaker=NULL,fingerprint=NULL WHERE id=?`).run(...fields,b.id);
    }
    return read(db,b.studyId);
  });
}
