import {randomUUID} from "node:crypto";
import {openDb,workspaceId} from "./db.js";
import {practiceConversation,practiceVersion} from "./coach.js";

export function installPractice(db){

  db.exec(`CREATE TABLE IF NOT EXISTS practice_editions (
    session_id TEXT PRIMARY KEY, edition TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS practice_pairs (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
    first_id TEXT NOT NULL, first_index INTEGER NOT NULL, first_version TEXT NOT NULL,
    second_id TEXT NOT NULL, second_index INTEGER NOT NULL, second_version TEXT NOT NULL,
    notes TEXT NOT NULL,
    UNIQUE(first_id,first_index,first_version,second_id,second_index,second_version)
  );
  CREATE TRIGGER IF NOT EXISTS practice_edited
    AFTER UPDATE OF date,original_text,archived_at,temporary_view,in_rollup,status ON sessions
    WHEN OLD.date IS NOT NEW.date OR OLD.original_text IS NOT NEW.original_text
      OR OLD.archived_at IS NOT NEW.archived_at OR OLD.temporary_view IS NOT NEW.temporary_view
      OR (OLD.in_rollup=1 AND NEW.in_rollup=0)
      OR (OLD.status='imported' AND NEW.status!='imported' AND NEW.in_rollup=0)
    BEGIN
      INSERT INTO practice_editions VALUES (NEW.id,lower(hex(randomblob(16))))
      ON CONFLICT(session_id) DO UPDATE SET edition=excluded.edition;
    END;
  CREATE TRIGGER IF NOT EXISTS practice_removed AFTER DELETE ON sessions
    BEGIN
      INSERT INTO practice_editions VALUES (OLD.id,lower(hex(randomblob(16))))
      ON CONFLICT(session_id) DO UPDATE SET edition=excluded.edition;
    END;`);
}

const invalid=(message,status=400)=>({ok:false,status,message});
const paused="原稿、日期、纳入状态或发言身份已变化。已暂停原话对照，个人练习仍保留。";
const eligible="archived_at IS NULL AND temporary_view=0 AND original_text<>'' AND (in_rollup=1 OR status='imported')";
const exact=(o,keys)=>o && typeof o==="object" && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k));
const validId=s=>typeof s==="string" && s.length>0 && s.length<=150 && !s.includes("\0");
const noteKeys=["goal","beforeChoice","afterChoice","beforeCorrection","afterCorrection","next"];
const line=({speaker,text,index,timecode})=>({speaker,text,index,timecode});
function scene(db,id){
  if(!validId(id))return null;
  const c=practiceConversation(db,id);
  if(!c)return null;
  const pairs=[];
  c.turns.forEach((t,i)=>{
    const reply=c.turns[i+1];
    if(t.speaker!==c.speaker || !reply?.speaker || reply.speaker===t.speaker)return;
    pairs.push({index:t.index,mine:line(t),reply:line(reply)});
  });
  if(!pairs.length)return null;
  const version=practiceVersion(db,id,c.sourceHash);

  const transcript=c.transcript;
  return {id,date:c.date,title:c.title,version,exercise:c.exercise,pairs,transcript};
}
function reason(a,b){
  if(!a || !b)return "请选择两场保留完整原稿、能唯一识别本人且有相邻发言的访谈。";
  if(a.id===b.id || a.date>=b.date)return "请选择日期更晚的一场。同日访谈无法确认先后。";
  if(a.transcript===b.transcript)return "两场的对话内容相同，不能用重复稿作复测。";
  return "";
}
const ref=(row,which)=>({id:row[which+"_id"],index:row[which+"_index"],version:row[which+"_version"]});
const pointer=p=>exact(p,["id","index","version"]) && validId(p.id) && Number.isSafeInteger(p.index) && p.index>=0 &&
  typeof p.version==="string" && /^[a-f0-9]{64}$/.test(p.version);
const binds=(s,p)=>s && s.id===p.id && s.version===p.version && s.pairs.some(t=>t.index===p.index);
const read=(db,id)=>validId(id) && db.prepare("SELECT * FROM practice_pairs WHERE id=?").get(id);
function display(s,p){
  if(!s)return null;
  const {transcript,pairs,...fields}=s;
  return {...fields,pairs:p?pairs.filter(t=>t.index===p.index):pairs};
}

export function practicePair(db,p){
  if(!pointer(p))return null;
  const s=scene(db,p.id);
  if(!binds(s,p))return null;
  return {date:s.date,...s.pairs.find(t=>t.index===p.index)};
}

export function getPractice({sessionId,after,id}={}){
  const db=openDb();
  const row=id?read(db,id):null;
  if(id && !row)return invalid("无法找到这组复测。",404);
  const sessions=db.prepare("SELECT id,date,title FROM sessions WHERE "+eligible+" ORDER BY date DESC,created_at DESC,id").all();
  const history=db.prepare("SELECT id,updated_at,json_extract(notes,'$.goal') AS goal FROM practice_pairs ORDER BY updated_at DESC,rowid DESC").all();
  const data={ok:true,workspaceId:workspaceId(),sessions,history,record:null,before:null,after:null,reason:""};
  const first=row?row.first_id:sessionId,second=row?row.second_id:after;
  const a=first&&scene(db,first),b=second&&scene(db,second);
  const issue=((first&&!a) || (second&&!b) || (first&&second)) ? reason(a,b) : "";
  if(row){
    const valid=!issue && binds(a,ref(row,"first")) && binds(b,ref(row,"second"));
    data.record={id:row.id,revision:row.revision,notes:JSON.parse(row.notes),paused:!valid};
    if(!valid)return {...data,reason:paused};
  }else if(issue){
    return {...data,reason:issue};
  }
  return {...data,before:display(a,row&&ref(row,"first")),after:display(b,row&&ref(row,"second"))};
}

export function changePractice(body,{requireWorkspace=false}={}){
  if((requireWorkspace || body?.workspaceId!==undefined) && body?.workspaceId!==workspaceId())return invalid("请回到原资料库后继续。",412);
  if(!exact(body,["id","revision","before","after","notes","workspaceId"]) || !pointer(body.before) || !pointer(body.after))
    return invalid("请重新选择两段对话。");
  const {id,revision,before,after,notes}=body;
  if(!exact(notes,noteKeys))return invalid("只保存本人练习记录。");
  const values={};
  for(const k of noteKeys){
    const v=notes[k]===undefined?"":notes[k];
    if(typeof v!=="string" || v.length>1600 || v.includes("\0"))return invalid("请将每一项控制在 1600 字以内。");
    values[k]=v;
  }
  if(!Object.values(values).some(v=>v.trim()))return invalid("先记下至少一个自己想练或想改的地方。");
  const text=JSON.stringify(values);
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  let done=false;
  try{
    const a=scene(db,before.id),b=scene(db,after.id);
    if(!binds(a,before)||!binds(b,after))return invalid(paused,409);
    const issue=reason(a,b);
    if(issue)return invalid(issue);
    const now=new Date().toISOString();
    let key=id;
    if(id===undefined){
      const args=[before.id,before.index,before.version,after.id,after.index,after.version];
      const old=db.prepare(`SELECT id,notes FROM practice_pairs WHERE first_id=? AND first_index=? AND first_version=?
        AND second_id=? AND second_index=? AND second_version=?`).get(...args);
      if(old){
        if(old.notes!==text)return {...invalid("这两轮已有复测，请打开已存记录核对。",409),existing:old.id};
        key=old.id;
      }else{
        key=randomUUID();
        db.prepare("INSERT INTO practice_pairs VALUES(?,1,?,?,?,?,?,?,?,?)").run(key,now,...args,text);
      }
    }else{
      const old=read(db,id);
      if(!old || !Number.isSafeInteger(revision) || revision<1 ||
         !binds(a,ref(old,"first")) || !binds(b,ref(old,"second")) || before.index!==old.first_index || after.index!==old.second_index)
        return invalid("不能把旧练习套到其他片段，请另选一组。",409);
      if(revision!==old.revision && !(old.revision===revision+1 && old.notes===text))
        return invalid("另一窗口已更新这份复测，请核对原记录。",409);
      if(old.notes!==text)db.prepare("UPDATE practice_pairs SET revision=revision+1,updated_at=?,notes=? WHERE id=?").run(now,text,id);
    }
    const result=getPractice({id:key});
    db.exec("COMMIT");
    done=true;
    return result;
  }finally{if(!done)db.exec("ROLLBACK");}
}
