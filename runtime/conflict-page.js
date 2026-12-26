import {openDb} from "./db.js";
import {reviewedRows} from "./review.js";
import {listLinks} from "./links.js";

const invalid=()=>({ok:false,status:400,message:"请核对类型、页码和筛选条件。"});
const stale=()=>({ok:false,status:409,message:"原条目或证据已变化，请关闭窗口，重新核对后再关联。"});
const typeOk=t=>t==="fact"||t==="judgment";
const idOk=x=>typeof x==="string"&&x.length>0&&x.length<=180;
const norm=x=>String(x??"").normalize("NFKC").toLowerCase().trim();
const match=(row,q)=>!q||[row?.content,row?.session_title,row?.speaker].some(s=>norm(s).includes(q));
const wrap=(input,work,defaultLimit)=>{
  const {offset=0,limit=defaultLimit,q=""}=input??{};
  if(!input||typeof input!=="object"||Array.isArray(input)||!Number.isSafeInteger(offset)||offset<0||
     !Number.isSafeInteger(limit)||limit<1||limit>defaultLimit||typeof q!=="string"||q.length>100)return invalid();
  const db=openDb(),own=!db.isTransaction;
  if(own)db.exec("BEGIN");
  try{return work(db,offset,limit,norm(q));}
  finally{if(own)db.exec("ROLLBACK");}
};
const same=(a,type,id)=>a.type===type&&a.id===id;
export function conflictPage(b){
  return wrap(b,(_,offset,limit,q)=>{
    const {type,id,session,status="open",relation="all",link}=b;
    if(!["open","all","candidate","confirmed","resolved","dismissed"].includes(status)||
        !["manual","auto","all"].includes(relation)||
        ((type||id)&&(!typeOk(type)||!idOk(id)))||(link&&!idOk(link))||(session&&!idOk(session)))return invalid();
    const results=listLinks({sessionId:session||""}).filter(r=>
      r.relation!=="clarifies"&&(!link||r.id===link)&&(!id||same(r.a,type,id)||same(r.b,type,id))&&
      (relation==="all"||(r.relation==="manual")===(relation==="manual"))&&
      (status==="all"||r.status===status||status==="open"&&["candidate","confirmed"].includes(r.status))&&
      (match(r.a,q)||match(r.b,q)));
    return {ok:true,total:results.length,links:results.slice(offset,offset+limit)};
  },20);
}
export function conflictOptions(b){
  return wrap(b,(db,offset,limit,q)=>{
    const {type,id,revision,includeSame=false}=b;
    if(!typeOk(type)||!idOk(id)||typeof includeSame!=="boolean")return invalid();
    const current=db.prepare("SELECT session_id,revision FROM "+type+"s WHERE id=?").get(id);
    if(!current||!revision||revision!==current.revision||
       !reviewedRows(db,type+"s",current.session_id,{includeTagged:true}).some(r=>r.id===id))return stale();
    const excluded=new Set([type+":"+id]);
    for(const x of db.prepare(`SELECT a_type,a_id,b_type,b_id FROM fact_links
        WHERE (a_type=? AND a_id=?) OR (b_type=? AND b_id=?)`).all(type,id,type,id)){
      excluded.add(x.a_type+":"+x.a_id);excluded.add(x.b_type+":"+x.b_id);
    }
    const sessions=new Map(db.prepare("SELECT id,title,date FROM sessions WHERE in_rollup=1 AND archived_at IS NULL AND temporary_view=0")
      .all().map(s=>[s.id,s]));
    const found=[];
    for(const t of ["fact","judgment"]){
      for(const r of reviewedRows(db,t+"s",null,{includeTagged:true})){
        if(excluded.has(t+":"+r.id)||!includeSame&&r.session_id===current.session_id)continue;
        const s=sessions.get(r.session_id);
        if(!s)continue;
        const row={type:t,id:r.id,revision:r.revision,speaker:r.speaker,content:r.content,tag:r.dept_tag||null,
          session_id:s.id,session_title:s.title,date:s.date};
        if(match(row,q))found.push(row);
      }
    }
    found.sort((a,b)=>(b.date||"").localeCompare(a.date||"")||a.id.localeCompare(b.id));
    return {ok:true,rows:found.slice(offset,offset+limit),total:found.length};
  },8);
}
