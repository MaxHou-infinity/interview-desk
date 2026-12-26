import {createHash} from "node:crypto";
const agenda=new WeakMap();
const changed=()=>({ok:false,status:409,error:"review_changed",message:"待核资料已变化。请刷新列表后重新展开。"});
function directory(group,scope,key,sessions,roster){
  const cached=agenda.get(group);
  if(cached&&cached.roster===roster&&cached.scope===scope&&cached.key===key)return cached;
  const index=new Map(),summary={};
  for(const type of ["fact","judgment"]){
    const rows=group[type+"s"],bySession=new Map();
    for(const item of rows){
      const {priority,session_id:sid}=item.row;
      let map=bySession.get(priority);
      if(!map)bySession.set(priority,map=new Map());
      if(!map.has(sid))map.set(sid,[]);
      map.get(sid).push(item);
    }
    const buckets=[];
    for(const [priority,map] of bySession)for(const [sessionId,batch] of map){
      const {title:session,date}=sessions.get(sessionId)||{};

      const versions=batch.map(({row,attribution})=>[row.id,row.rowVersion,row.state,attribution]);
      const stamp=createHash("sha256").update(JSON.stringify([scope,key,roster,type,priority,sessionId,date,session,versions])).digest("base64url");
      buckets.push({sessionId,session,date,priority,count:batch.length,stamp});
      index.set(stamp,{type,priority,sessionId,batch});
    }
    summary[type+"s"]={length:rows.length,buckets};
  }

  const value={roster,scope,key,summary,index};
  agenda.set(group,value);
  return value;
}
export function groupedWaiting(db,group,scope,key,sessions,project,request){
  if(!group)return request?changed():null;
  const roster=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;
  const {summary,index}=directory(group,scope,key,sessions,roster);
  if(!request)return Object.fromEntries(Object.entries(summary).map(([k,v])=>[k,{length:v.length,buckets:v.buckets.map(x=>({...x}))}]));
  const part=index.get(request.stamp);
  if(!part||["type","priority","sessionId"].some(k=>request[k]!==part[k]))return changed();
  return {ok:true,stamp:request.stamp,rows:part.batch.map(project)};
}
export {changed as waitingChanged};
