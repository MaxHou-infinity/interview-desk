import {createHash,randomUUID} from "node:crypto";
import {openDb,nowIso} from "./db.js";
import {getSampling} from "./sampling.js";
import {installSampleOrigins} from "./sample-origins.js";

export function installRounds(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS round_questions(
      id TEXT PRIMARY KEY, study_id TEXT NOT NULL REFERENCES studies(id), text TEXT NOT NULL,
      position INTEGER NOT NULL, retired INTEGER NOT NULL DEFAULT 0,
      revision TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS round_topics ON round_questions(study_id,retired,position);
    CREATE TABLE IF NOT EXISTS round_answers(
      id TEXT PRIMARY KEY, study_id TEXT NOT NULL REFERENCES studies(id),
      question_id TEXT NOT NULL REFERENCES round_questions(id),slot_id TEXT NOT NULL REFERENCES sample_slots(id),
      person_id TEXT NOT NULL, session_id TEXT NOT NULL,segment INTEGER NOT NULL,speaker TEXT NOT NULL,
      clip TEXT NOT NULL,quote_key TEXT NOT NULL,held INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL CHECK(state IN ('current','detached','replaced','retired','closed')),created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS round_match ON round_answers(question_id,slot_id) WHERE state='current';
    CREATE INDEX IF NOT EXISTS round_for_topic ON round_answers(study_id,state);
    CREATE INDEX IF NOT EXISTS round_for_slot ON round_answers(slot_id,state);
    CREATE INDEX IF NOT EXISTS round_for_quote ON round_answers(study_id,session_id,segment);
    CREATE INDEX IF NOT EXISTS round_for_speaker ON round_answers(speaker);
    CREATE TRIGGER IF NOT EXISTS round_slot_changed AFTER UPDATE ON sample_slots
    WHEN NOT(OLD.state='open' AND NEW.state='heard' AND NEW.held=0 AND OLD.held=0
      AND OLD.person_id IS NEW.person_id AND OLD.person_version IS NEW.person_version
      AND OLD.role IS NEW.role AND OLD.due IS NEW.due AND OLD.question IS NEW.question
      AND OLD.topic_version IS NEW.topic_version)
    BEGIN
      UPDATE round_answers SET held=1,revision=revision+1,
        state=CASE WHEN NEW.state='closed' THEN 'closed' ELSE state END
        WHERE slot_id=OLD.id AND state='current';
    END;
  `);
  installSampleOrigins(db);
}

const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const fail=(message,status=400,error="invalid_round")=>({ok:false,status,error,message});
const stale=()=>fail("专题、取样、原话或共同问题已变动。请保留输入并重新核对。",409,"stale_round");
const idOk=v=>typeof v==="string"&&/^[\w-]{1,110}$/.test(v);
const ops={design:["questions","confirmRetire"],match:["questionId","slotId","clip","checked"],detach:["questionId","slotId"]};

function transaction(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=fn(db);
    if(write&&result.ok)db.exec("COMMIT");
    return result;
  } finally {if(db.isTransaction)db.exec("ROLLBACK");}
}

function read(db,studyId){
  if(!idOk(studyId))return fail("请先选择研究专题。");
  const sample=getSampling(studyId,{withContext:true});
  if(!sample.ok)return sample;
  const items=db.prepare("SELECT id,text,revision FROM round_questions WHERE study_id=? AND retired=0 ORDER BY position,id").all(studyId);
  const questions=items.map(({id,text})=>({id,text}));
  const slots=new Map(sample.rows.map(s=>[s.id,s]));
  const clips=new Map(sample.choices.map(c=>[c.version,c]));
  const links=db.prepare(`SELECT a.id,a.slot_id AS slotId,a.question_id AS questionId,a.person_id,a.clip,
    a.session_id,a.segment,a.quote_key,a.revision,a.held FROM round_answers a
    JOIN round_questions q ON q.id=a.question_id AND q.study_id=a.study_id
    WHERE a.study_id=? AND a.state='current' AND q.retired=0 ORDER BY q.position,a.slot_id`).all(studyId);
  const answers=[];
  for(const link of links){
    const {slotId,questionId}=link;
    const slot=slots.get(slotId),clip=clips.get(link.clip);
    if(!slot || slot.state==="closed")continue;
    const paused=Boolean(link.held||slot.paused||!clip||slot.personId!==link.person_id||
      clip.personId!==slot.personId||clip.quoteKey!==link.quote_key||clip.sessionId!==link.session_id||clip.segment!==link.segment);
    answers.push({slotId,questionId,paused,...(paused?{}:{clip:link.clip})});
  }
  const source=db.prepare(`SELECT s.revision,r.revision AS roster,coalesce(t.epoch,0) AS topic FROM studies s
    JOIN roster_revision r ON r.id=1 LEFT JOIN hypothesis_topics t ON s.id=t.study_id WHERE s.id=?`).get(studyId);
  const version=digest([sample.workspaceId,sample.version,source,items,links]);
  return {...sample,version,questions,answers};
}

export function getRounds(studyId){return transaction(false,db=>read(db,studyId));}

function design(db,state,b){
  if(!Array.isArray(b.questions)||b.questions.length<1||b.questions.length>5||
    Array.from(b.questions).some(v=>typeof v!=="string"||!v.trim()||v.trim().length>240||/[\r\n\0]/.test(v)))
    return fail("填写 1 到 5 个共同问题，每题最多 240 字。");
  const text=b.questions.map(v=>v.trim());
  if(new Set(text).size!==text.length)return fail("共同问题不能重复。");
  const keep=new Map(state.questions.map(q=>[q.text,q.id]));
  const removed=new Set(state.questions.filter(q=>!text.includes(q.text)).map(q=>q.id));
  const affected=state.answers.filter(a=>removed.has(a.questionId)).length;
  if(affected&&b.confirmRetire!==true)return {...fail("改写或移出的题目已有原话关联。请确认这些关联退出当前走访，访谈原文保留。",409,"confirm_retire"),affected};
  for(const id of removed){
    db.prepare("UPDATE round_questions SET retired=1 WHERE id=?").run(id);
    db.prepare("UPDATE round_answers SET state='retired' WHERE question_id=? AND state='current'").run(id);
  }
  for(const [position,value] of text.entries()){
    const id=keep.get(value);
    if(id)db.prepare("UPDATE round_questions SET position=?,revision=? WHERE id=?").run(position,randomUUID(),id);
    else db.prepare("INSERT INTO round_questions(id,study_id,text,position,revision,created_at) VALUES(?,?,?,?,?,?)")
      .run(randomUUID(),b.studyId,value,position,randomUUID(),nowIso());
  }
}

function associate(db,state,b){
  const slot=state.rows.find(s=>s.id===b.slotId);
  if(!slot||slot.state==="closed"||!state.questions.some(q=>q.id===b.questionId))return stale();
  const existing=state.answers.find(a=>a.slotId===b.slotId&&a.questionId===b.questionId);
  if(b.op==="detach"&&!existing)return stale();
  if(b.op==="match"){
    const clip=state.choices.find(c=>c.version===b.clip);
    if(b.checked!==true)return fail("请先对照原话并核对受访者。");
    if(slot.paused||!slot.personId||!clip||clip.personId!==slot.personId)return stale();
    const same=new Set(state.choices.filter(c=>c.quoteKey===clip.quoteKey).map(c=>c.version));
    const duplicate=state.answers.some(a=>a.questionId===b.questionId&&a.slotId!==slot.id&&!a.paused&&same.has(a.clip));
    if(duplicate)return fail("同一问题下，这段原话已关联另一个席位。换一个视角不会增加一份回答。",409,"duplicate_quote");
    if(existing)db.prepare("UPDATE round_answers SET state='replaced' WHERE question_id=? AND slot_id=? AND state='current'").run(b.questionId,b.slotId);
    db.prepare(`INSERT INTO round_answers(id,study_id,question_id,slot_id,person_id,session_id,segment,speaker,clip,quote_key,state,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,'current',?)`).run(randomUUID(),b.studyId,b.questionId,b.slotId,slot.personId,
        clip.sessionId,clip.segment,clip.speaker,clip.version,clip.quoteKey,nowIso());
  }else db.prepare("UPDATE round_answers SET state='detached' WHERE question_id=? AND slot_id=? AND state='current'").run(b.questionId,b.slotId);

  db.prepare("UPDATE round_questions SET revision=? WHERE id=?").run(randomUUID(),b.questionId);
}

export function changeRounds(body){
  if(!body||typeof body!=="object"||Array.isArray(body)||typeof body.op!=="string"||!Object.hasOwn(ops,body.op)
    ||!idOk(body.studyId))return fail("请核对专题及操作。");
  const permitted=new Set(["op","workspaceId","studyId","version",...ops[body.op]]);
  if(Object.keys(body).some(k=>!permitted.has(k)))return fail("仅可提交本次共同问题或原话定位。");
  return transaction(true,db=>{
    const data=read(db,body.studyId);
    if(!data.ok)return data;
    if(data.topic.closed)return fail("专题已收起，请重新打开后再核对。",409,"closed_study");
    if(body.workspaceId!==data.workspaceId||body.version!==data.version)return stale();
    const error=body.op==="design"?design(db,data,body):associate(db,data,body);
    return error||read(db,body.studyId);
  });
}
