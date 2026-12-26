import {createHash,randomUUID} from "node:crypto";
import {openDb,workspaceId} from "./db.js";

export function installNotebooks(db){
  db.exec(`CREATE TABLE IF NOT EXISTS notebooks (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, date TEXT NOT NULL,
    title TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    total INTEGER NOT NULL, asked INTEGER NOT NULL, noted INTEGER NOT NULL, pending INTEGER NOT NULL,
    receipt TEXT NOT NULL, entries TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notebooks_recency ON notebooks(date DESC,updated_at DESC);`);
}
const info="id,revision,date,title,origin,created_at,updated_at,total,asked,noted,pending";
const error=(message,status=400)=>({ok:false,message,status});
const conflict=()=>error("另一窗口已更新这份手记。当前内容尚未覆盖本机记录。",409);
const validId=id=>typeof id==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const valid=(s,n)=>typeof s==="string" && s.length<=n && !s.includes("\0");
const day=s=>valid(s,10) && /^[1-9]\d{3}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
const shape=(x,keys)=>x!==null && typeof x==="object" && !Array.isArray(x) && Object.keys(x).every(k=>keys.includes(k));
const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};

export function listNotebooks(){

  return {ok:true,workspaceId:workspaceId(),rows:openDb().prepare(`SELECT ${info} FROM notebooks ORDER BY date DESC,updated_at DESC,id`).all()};
}
function read(db,id){
  if(!validId(id))return null;
  const row=db.prepare(`SELECT ${info},entries FROM notebooks WHERE id=?`).get(id);
  if(!row)return null;
  const {entries,...book}=row;
  return {...book,rows:JSON.parse(entries)};
}
export function getNotebook(id){
  const book=read(openDb(),id);
  return book?{ok:true,workspaceId:workspaceId(),book}:error("没有找到这份私人手记。",404);
}
function clean(input){
  if(!Array.isArray(input)||!input.length||input.length>120)return error("每份手记可记录 1 至 120 个问题。");
  const rows=[];
  for(const item of input){
    if(!shape(item,["text","note","asked","follow","next"]))return error("只可保存问题、笔记和补问。");
    const {text="",note="",asked=false,follow=false,next=""}=item;
    if(!valid(text,3000)||!valid(note,30000)||!valid(next,3000))
      return error("问题与追问限 3000 字，每条笔记限 30000 字。请分段再试。");
    if(typeof asked!=="boolean" || typeof follow!=="boolean")return error("请核对已问和待补问标记。");
    rows.push({text,note,asked,follow,next});
  }
  return {ok:true,rows};
}
const allowed={
  create:["op","id","workspaceId","date","title","origin","rows"],
  edit:["op","id","workspaceId","date","title","revision","rows"],
  followup:["op","id","workspaceId","date","title","from","revision"]
};
export function changeNotebook(body,{requireWorkspace=false}={}){
  if((requireWorkspace || body?.workspaceId!==undefined) && body?.workspaceId!==workspaceId())
    return error("当前资料库已切换，请回到原资料库继续。",412);
  const op=body?.op;
  if(typeof op!=="string" || !Object.hasOwn(allowed,op) || !shape(body,allowed[op]))return error("不支持这项手记操作。");
  const editing=op==="edit";
  const {date=editing?null:today(),title=editing?null:"未命名面谈",revision}=body;
  const id=body.id===undefined && !editing ? randomUUID() : body.id;
  if(!validId(id))return error("手记编号无效。");
  if(!day(date))return error("请核对面谈日期。");
  if(!valid(title,120) || !title.trim() || /[\r\n]/.test(title))return error("标题需填写 1 至 120 字。");
  if(op!=="create" && (!Number.isSafeInteger(revision)||revision<1))return error("缺少有效版本，请重新打开手记。");
  const origin=op==="followup"?"followup":body.origin===undefined?"manual":body.origin;
  if(op==="create" && !["manual","scene","brief","study","recovery"].includes(origin))return error("请核对手记来源。");

  const receipt=editing?null:createHash("sha256").update(JSON.stringify([op,date,title,origin,body.rows,body.from,revision])).digest("hex");
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  let done=false;
  try{
    let input=body.rows;
    if(!editing){
      const prior=db.prepare("SELECT receipt FROM notebooks WHERE id=?").get(id);
      if(prior)return prior.receipt===receipt?getNotebook(id):conflict();
    }
    if(op==="followup"){
      const from=read(db,body.from);
      if(!from || from.revision!==revision)return conflict();

      input=from.rows.filter(r=>r.follow && r.next.trim()).map(r=>({text:r.next.trim()}));
      if(!input.length)return error("先标记待补问，写下至少一个下次想问的问题。");
    }
    const result=clean(input);
    if(!result.ok)return result;
    const rows=result.rows, entries=JSON.stringify(rows);
    const now=new Date().toISOString();
    const values=[date,title,now,rows.length,rows.filter(r=>r.asked).length,rows.filter(r=>r.note.trim()).length,rows.filter(r=>r.follow).length,entries];
    if(editing){
      const current=read(db,id);
      if(!current)return error("没有找到这份私人手记。",404);
      const same=title===current.title && date===current.date && entries===JSON.stringify(current.rows);
      if(revision!==current.revision && !(same && revision+1===current.revision))return conflict();
      if(!same)db.prepare(`UPDATE notebooks SET revision=revision+1,date=?,title=?,updated_at=?,
        total=?,asked=?,noted=?,pending=?,entries=? WHERE id=? AND revision=?`).run(...values,id,revision);
    }else{
      db.prepare(`INSERT INTO notebooks(id,revision,origin,created_at,receipt,date,title,updated_at,total,asked,noted,pending,entries)
        VALUES(?,1,?,?,?,?,?,?,?,?,?,?,?)`).run(id,origin,now,receipt,...values);
    }
    const record=getNotebook(id);
    db.exec("COMMIT");
    done=true;
    return record;
  }finally{if(!done)db.exec("ROLLBACK");}
}
