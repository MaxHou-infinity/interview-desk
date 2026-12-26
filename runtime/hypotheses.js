import {createHash} from "node:crypto";
import {openDb,workspaceId,nowIso} from "./db.js";
import {getStudy,listStudies} from "./studies.js";

export function installHypotheses(db){
  db.exec(`CREATE TABLE IF NOT EXISTS hypothesis_versions(
      study_id TEXT NOT NULL REFERENCES studies(id), revision INTEGER NOT NULL CHECK(revision>0),
      topic TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(study_id,revision)
    );
    CREATE TABLE IF NOT EXISTS hypothesis_topics(
      study_id TEXT PRIMARY KEY REFERENCES studies(id), epoch INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS changed_hypothesis_topic AFTER UPDATE OF title,lens,notes ON studies
      WHEN OLD.title IS NOT NEW.title OR OLD.lens IS NOT NEW.lens OR
        json_extract(OLD.notes,'$.question') IS NOT json_extract(NEW.notes,'$.question')
      BEGIN
        INSERT INTO hypothesis_topics(study_id,epoch) VALUES(NEW.id,1)
          ON CONFLICT(study_id) DO UPDATE SET epoch=epoch+1;
      END;`);
}

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text=(s,n)=>typeof s==="string" && s.length<=n && !s.includes("\0");
const validId=s=>text(s,120)&&/^[a-zA-Z0-9_-]+$/.test(s);
const keys=(o,allow)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>allow.includes(k));
const fail=(message,status=400)=>({ok:false,message,status});
const stale=()=>fail("专题、摘录或对照记录已经变更。请保留输入，重新打开核对。",409);
const normalize=s=>s.normalize("NFKC").trim().replace(/\s+/gu,"").toLowerCase();
const fields=["first","second","expectFirst","expectSecond","distinguish","next"];
const choices=["","fit","doubt","unknown"];
const blank=()=>({...Object.fromEntries(fields.map(k=>[k,""])),marks:[]});

function run(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const out=fn(db);
    if(write&&out.ok)db.exec("COMMIT");
    return out;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}
function read(db,studyId,revision){
  const scope=workspaceId(db);
  if(!studyId && !revision)return {ok:true,workspaceId:scope,studies:listStudies().rows.map(({id,title,state})=>({id,title,state}))};
  if(!validId(studyId))return fail("请选择专题。");
  const data=getStudy(studyId);
  if(!data.ok)return data;
  const {study}=data;
  const epoch=db.prepare("SELECT epoch FROM hypothesis_topics WHERE study_id=?").get(studyId)?.epoch||0;
  const topic=digest([study.id,study.lens,study.title,study.notes.question,epoch]);
  const passages=data.passages.filter(p=>!p.unavailable&&p.reference);
  const byText=new Map();
  for(const p of passages){
    const t=normalize(p.text);
    byText.set(t,(byText.get(t)||0)+1);
  }
  const refs=new Set(passages.map(p=>p.reference));
  const history=db.prepare("SELECT revision,created_at FROM hypothesis_versions WHERE study_id=? ORDER BY revision DESC").all(studyId);
  const latest=history[0]?.revision||0;
  const rev=revision==null?latest:Number(revision);
  if(revision!=null&&(!/^[1-9]\d{0,8}$/.test(String(revision))||!Number.isSafeInteger(rev)||rev>latest))
    return fail("找不到该版对照记录。",404);
  const stored=rev?db.prepare("SELECT topic,body FROM hypothesis_versions WHERE study_id=? AND revision=?").get(studyId,rev):null;
  if(rev&&!stored)return fail("找不到这版记录。",404);
  const body=stored?JSON.parse(stored.body):blank();
  const topicChanged=Boolean(stored&&stored.topic!==topic);
  const current=body.marks.filter(m=>!topicChanged&&refs.has(m.ref));
  const paused=body.marks.length-current.length;
  const stamp=digest([scope,studyId,topic,study.revision,study.state,latest,Array.from(refs)]);
  return {ok:true,workspaceId:scope,study:{id:studyId,title:study.title,lens:study.lens,closed:study.state==="closed"},
    stamp,topic,revision:rev,latest,history,topicChanged,paused,
    unavailable:data.passages.length-passages.length,
    body:{...body,marks:current},
    passages:passages.map(p=>({ref:p.reference,text:p.text,speaker:p.speaker,date:p.date,timecode:p.timecode,
      sessionId:p.sessionId,segment:p.segment,sameText:byText.get(normalize(p.text))>1}))};
}
export function getHypotheses(studyId,revision){return run(false,db=>read(db,studyId,revision));}

function validate(input,d){
  const draft=input.body;
  if(!keys(draft,[...fields,"marks"])||!Array.isArray(draft.marks)||draft.marks.length>120)
    return fail("最多逐条对照 120 段原话，请检查输入。");
  const body=blank();
  for(const field of fields){
    if(!text(draft[field],600))return fail("请将每个想法控制在 600 字内。");
    body[field]=draft[field].trim();
  }
  if(!body.first&&!body.second)return fail("至少写下一个可以继续核对的解释。");
  if(normalize(body.first)===normalize(body.second))return fail("两种解释相同。换一个可能的原因，或暂时将其中一项留空。");
  if(!body.first&&body.expectFirst||!body.second&&body.expectSecond)
    return fail("先写解释，再写它可能被什么推翻。");
  if((d.topicChanged||d.paused)&&input.rechecked!==true)
    return fail("原专题或摘录有变化，请先核对当前文字并移出失效标记。",409);
  if(draft.marks.length&&(!body.first||!body.second))
    return fail("要给原话做对照标记，需要两种不同的解释。");
  const available=new Set(d.passages.map(p=>p.ref)),used=new Set();
  const edited=d.body.first!==body.first||d.body.second!==body.second;
  for(const m of draft.marks){
    if(!keys(m,["ref","first","second","note","checked"])||!available.has(m.ref)||used.has(m.ref))
      return fail("这段摘录不可用或已在本次对照中使用。请重新核对。",409);
    if(!choices.includes(m.first)||!choices.includes(m.second)||!m.first&&!m.second||!text(m.note,360)||!m.note.trim())
      return fail("标记一段原话时，请选择至少一个方向，写下依据与局限，限 360 字。");
    const mark={ref:m.ref,first:m.first,second:m.second,note:m.note.trim()};
    const prior=d.body.marks.find(x=>x.ref===m.ref);
    if((edited||!prior||prior.first!==mark.first||prior.second!==mark.second||prior.note!==mark.note)&&m.checked!==true)
      return fail("解释或标记已变化，请重新核对这一段和两个解释之间的关系。",409);
    used.add(m.ref);
    body.marks.push(mark);
  }
  return {ok:true,body};
}
export function changeHypotheses(input){
  if(!keys(input,["studyId","workspaceId","stamp","revision","body","rechecked"])||!validId(input.studyId))
    return fail("请核对专题和输入。");
  return run(true,db=>{
    const d=read(db,input.studyId);
    if(!d.ok)return d;
    if(d.study.closed||input.workspaceId!==d.workspaceId||input.revision!==d.latest||input.stamp!==d.stamp)return stale();
    const check=validate(input,d);
    if(!check.ok)return check;
    const body=JSON.stringify(check.body);
    if(!d.paused&&!d.topicChanged&&body===JSON.stringify(d.body))return {...d,unchanged:true};
    db.prepare("INSERT INTO hypothesis_versions(study_id,revision,topic,body,created_at) VALUES(?,?,?,?,?)")
      .run(input.studyId,d.latest+1,d.topic,body,nowIso());
    return read(db,input.studyId);
  });
}
