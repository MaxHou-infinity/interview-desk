import {randomUUID} from "node:crypto";
import {openDb,workspaceId} from "./db.js";
import {localDateStr,addDays} from "./followups.js";

export function installCycles(db){
  db.exec(`CREATE TABLE IF NOT EXISTS growth_cycles(
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, lens TEXT NOT NULL,
    starts TEXT NOT NULL, due TEXT NOT NULL, trigger_note TEXT NOT NULL,
    move TEXT NOT NULL, observed TEXT, exception_note TEXT, choice TEXT, closed TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS growth_active ON growth_cycles((1)) WHERE closed IS NULL;`);
}
const lenses=new Set(["one","space","follow"]);
const choices=new Set(["keep","change","unsure"]);
const fail=(message,status=400)=>({ok:false,status,message});
const changed=()=>fail("另一窗口已改变练习周期，或已跨日。保留手头输入，重新打开核对。",409);
const exact=(body,fields)=>Object.keys(body).every(k=>fields.includes(k))&&fields.every(k=>Object.hasOwn(body,k));
const line=(v,min=1)=>typeof v==="string"&&v.trim().length>=min&&v.length<=240&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const latest=db=>db.prepare("SELECT * FROM growth_cycles ORDER BY seq DESC LIMIT 1").get();
const project=row=>({id:row.id,lens:row.lens,start:row.starts,end:row.due,trigger:row.trigger_note,move:row.move,
  observed:row.observed,exception:row.exception_note,choice:row.choice,closed:row.closed});
function summary(db,today=localDateStr()){
  const top=latest(db);
  return {ok:true,today,workspaceId:workspaceId(db),revision:top?top.seq*2-Number(!top.closed):0,
    active:top&&!top.closed?{id:top.id,lens:top.lens,start:top.starts,end:top.due}:null,previous:db.prepare("SELECT count(*) n FROM growth_cycles WHERE closed IS NOT NULL").get().n};
}
export function getCycles(query={}){
  const db=openDb();
  if(!query||typeof query!=="object"||Array.isArray(query))return fail("请重新打开个人练习。");
  db.exec("BEGIN");
  try{
    const data=summary(db);
    if(exact(query,[]))return data;
    if(exact(query,["workspaceId","revision","active"])){
      if(!data.active||query.workspaceId!==data.workspaceId||String(data.revision)!==query.revision||
        query.active!==data.active.id)return changed();
      return {...data,active:project(latest(db))};
    }
    if(!exact(query,["workspaceId","revision","before"])||!/^\d+$/.test(query.before)||!Number.isSafeInteger(+query.before))return fail("请选择有效的练习页。");
    if(query.workspaceId!==data.workspaceId||String(data.revision)!==query.revision)return changed();
    const rows=db.prepare("SELECT * FROM growth_cycles WHERE closed IS NOT NULL AND seq<? ORDER BY seq DESC LIMIT 11")
      .all(Number(query.before)||Number.MAX_SAFE_INTEGER);
    return {...data,history:rows.slice(0,10).map(project),before:rows.length>10?rows[9].seq:null};
  }finally{db.exec("COMMIT");}
}
export function changeCycle(b){
  if(!b||typeof b!=="object"||Array.isArray(b))return fail("请选择练习。");
  const db=openDb();
  const keys=["workspaceId","revision","today","op"];
  db.exec("BEGIN IMMEDIATE");
  try{
    const prev=summary(db),a=prev.active;
    if(b.workspaceId!==prev.workspaceId)return fail("资料库已切换，无法保存。",412);
    if(b.revision!==prev.revision||b.today!==prev.today)return changed();
    if(b.op==="start"&&!a){
      if(!exact(b,[...keys,"lens","days","trigger","move"])||!lenses.has(b.lens)||![7,14,28].includes(b.days)||
        !line(b.trigger)||!line(b.move))return fail("请选择练习和天数，填写情境与动作，各限 240 字。");
      db.prepare("INSERT INTO growth_cycles (id,lens,starts,due,trigger_note,move) VALUES(?,?,?,?,?,?)")
        .run(randomUUID(),b.lens,b.today,addDays(b.today,b.days-1),b.trigger.trim(),b.move.trim());
    }else if(b.op==="reflect"&&a){
      if(!exact(b,[...keys,"id","choice","observed","exception"])||!choices.has(b.choice)||
        !line(b.observed)||!line(b.exception,b.choice==="unsure"?0:1))
        return fail("请记录自己的行为。决定保留或换做法前，也写下例外或观察限制。每项限 240 字。");
      if(a.id!==b.id||a.start>b.today)return changed();
      const result=db.prepare(`UPDATE growth_cycles SET observed=?,exception_note=?,choice=?,closed=?
         WHERE id=? AND closed IS NULL`).run(b.observed.trim(),b.exception.trim(),b.choice,b.today,b.id);
      if(result.changes!==1)return changed();
    }else return changed();
    const data=summary(db);
    db.exec("COMMIT");
    return data;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}
