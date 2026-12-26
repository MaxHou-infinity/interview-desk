import {openDb,workspaceId} from "./db.js";
import {practicePair} from "./practice.js";

export function installEcho(db){
  db.exec(`CREATE TABLE IF NOT EXISTS echo_versions(
    id TEXT NOT NULL, revision INTEGER NOT NULL, edited_at TEXT NOT NULL,
    session_id TEXT, segment INTEGER, source_version TEXT,
    fields TEXT NOT NULL, PRIMARY KEY (id,revision)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS echo_anchor
    ON echo_versions(session_id,segment,source_version) WHERE revision=1 AND session_id IS NOT NULL;`);
}
const keys=["heard","reading","neutral","said","reply","next","tried"];
const err=(message,status=400)=>({ok:false,status,message});
const changed=()=>err("另一窗口已更新记录。请先保留手上的文字，打开最新记录核对。",409);
const wrong=()=>err("资料库已切换，请回到原资料库继续。",412);
const stopped="访谈、发言身份或原文版本已变化。暂停对照和修改，私人记录仍可回看。";
const validId=s=>typeof s==="string" && /^[a-zA-Z0-9_-]{1,120}$/.test(s);
const only=(o,fields)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>fields.includes(k));
const valid=p=>only(p,["id","index","version"])&&validId(p.id)&&Number.isSafeInteger(p.index)&&p.index>=0&&
  typeof p.version==="string"&&/^[a-f0-9]{64}$/.test(p.version);
const same=(a,b)=>a?.id===b?.id && a?.index===b?.index && a?.version===b?.version;
const fromRow=r=>r?.session_id?{id:r.session_id,index:r.segment,version:r.source_version}:null;
const bySource=(db,p)=>db.prepare(`SELECT id FROM echo_versions WHERE session_id=? AND segment=? AND source_version=? AND revision=1`)
  .get(p.id,p.index,p.version)?.id;
function transaction(write,run){
  const db=openDb();
  if(db.isTransaction)return run(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=run(db);
    db.exec(result.ok?"COMMIT":"ROLLBACK");
    return result;
  }catch(error){db.exec("ROLLBACK");throw error;}
}
function detail(db,id,p=null){
  const saved=id?db.prepare("SELECT * FROM echo_versions WHERE id=? ORDER BY revision DESC").all(id):[];
  if(id&&!saved.length)return err("找不到这条私人练习，请重新选择。",404);
  const record=saved[0];
  const source=record?fromRow(record):p;
  const clip=source?practicePair(db,source):null;
  const paused=Boolean(source&&!clip);
  const items=db.prepare(`SELECT id,edited_at AS edited,revision,session_id IS NOT NULL AS anchored,
    substr(json_extract(fields,'$.next'),1,32) AS next FROM echo_versions e
    WHERE NOT EXISTS(SELECT 1 FROM echo_versions v WHERE v.id=e.id AND v.revision>e.revision)
    ORDER BY edited_at DESC,rowid DESC`).all();
  return {ok:true,workspaceId:workspaceId(db),items,id:id||null,source,clip,paused,reason:paused?stopped:"",
    versions:saved.map(r=>({revision:r.revision,edited:r.edited_at,fields:JSON.parse(r.fields)}))};
}
export function getEcho(q={}){
  if(!only(q,["space","id","session","turn","version"]))return err("请选择一条私人练习。");
  return transaction(false,db=>{
    const linked=q.session!=null || q.turn!=null || q.version!=null;
    if((q.space!=null || linked || q.id!=null) && q.space!==workspaceId(db))return wrong();
    if(q.id!=null && (!validId(q.id)||linked))return err("请选择一条私人练习。");
    if(!linked)return detail(db,q.id);
    const source={id:q.session,index:Number(q.turn),version:q.version};
    if(!/^(0|[1-9]\d*)$/.test(q.turn) || !valid(source))return err("请重新选择对话。");
    return detail(db,bySource(db,source),source);
  });
}
export function changeEcho(body,{requireWorkspace=false}={}){
  if(!only(body,["workspaceId","id","revision","source","fields","actual"]) || !validId(body.id) ||
     !Number.isSafeInteger(body.revision) || body.revision<0 || (body.source!==null && !valid(body.source)) ||
     !only(body.fields,keys))return err("请核对练习版本和原话位置。");
  const {id,revision,source}=body;
  const fields={};
  for(const k of keys){
    const v=body.fields[k]===undefined?"":body.fields[k];
    if(typeof v!=="string" || v.length>1200 || v.includes("\0"))return err("每栏最多 1,200 字。");
    fields[k]=v.trim();
  }
  if(!Object.values(fields).some(Boolean))return err("写下一句你听到的，或一个准备改变的做法。");
  if(fields.reply&&!fields.said)return err("请记下当时实际说了什么，再记录对方回应。");
  return transaction(true,db=>{
    if((requireWorkspace||body.workspaceId!==undefined)&&body.workspaceId!==workspaceId(db))return wrong();
    const previous=db.prepare("SELECT * FROM echo_versions WHERE id=? ORDER BY revision DESC LIMIT 1").get(id);
    if(previous&&!same(source,fromRow(previous)))return changed();
    if(source){
      if(!practicePair(db,source))return err(stopped,409);
      if(!previous && bySource(db,source))return changed();
    }
    const encoded=JSON.stringify(fields);
    const last=previous?.revision||0;
    if(previous?.fields===encoded && (last===revision+1 || last===revision))return detail(db,id);
    if(last!==revision)return changed();
    const old=previous?JSON.parse(previous.fields):{};
    if(fields.reply && (old.said!==fields.said || old.reply!==fields.reply) && body.actual!==true)
      return err("请先核对当时的说法与回应。没有回应时留空。");
    if(fields.tried && (!fields.next || fields.next!==old.next))
      return err("先保存打算改变的做法。试过以后，回来记录实际观察。");
    db.prepare(`INSERT INTO echo_versions(id,revision,edited_at,session_id,segment,source_version,fields)
      VALUES(?,?,?,?,?,?,?)`).run(id,revision+1,new Date().toISOString(),source?.id??null,source?.index??null,source?.version??null,encoded);
    return detail(db,id);
  });
}
