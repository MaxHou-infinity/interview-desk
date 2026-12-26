import {openDb} from "./db.js";
import {speakerOwners} from "./identity.js";
import {buildLabelResolver,nameDerivedLink} from "./rollups.js";
import {reviewedRows} from "./review.js";
import {isStructuralLabel} from "./textsim.js";

function directory(db){
  const dates=new Map();
  for(const s of db.prepare(`SELECT id,date FROM sessions WHERE in_rollup=1
      AND archived_at IS NULL AND temporary_view=0`).iterate())dates.set(s.id,s.date);
  if(!dates.size)return [];
  const resolver=buildLabelResolver(
    db.prepare("SELECT id,name,employee_id,dept_l1,dept_l2,roster_active FROM people").all(),
    db.prepare("SELECT person_id,alias FROM person_aliases").all(),speakerOwners(db));
  const groups=new Map();
  function add(p,sid){
    const key=resolver.personKey(p);
    if(key==="访谈人")return;
    if(!groups.has(key))groups.set(key,{p,sessions:new Set()});
    groups.get(key).sessions.add(sid);
  }
  const uncertain=new Set();
  for(const {session_id,person_id,role} of db.prepare("SELECT session_id,person_id,role FROM session_people").iterate()){
    if(!dates.has(session_id)||role==="unlabeled_assigned")continue;
    const p=resolver.personById.get(person_id);
    if(!p)continue;
    if(resolver.shared(p.name)&&nameDerivedLink(role)){
      uncertain.add(JSON.stringify([session_id,person_id]));
      continue;
    }
    add(p,session_id);
  }

  if(uncertain.size){
    const sessions=new Set();
    for(const r of db.prepare("SELECT session_id,person_id FROM attribution_bindings WHERE held=0").iterate()){
      if(uncertain.has(JSON.stringify([r.session_id,r.person_id])))sessions.add(r.session_id);
    }
    if(sessions.size)for(const table of ["facts","judgments"]){
      for(const row of reviewedRows(db,table)){
        if(!row.attributedPersonId||!sessions.has(row.session_id)||isStructuralLabel(row.content))continue;
        if(uncertain.has(JSON.stringify([row.session_id,row.attributedPersonId])))
          add(resolver.personById.get(row.attributedPersonId),row.session_id);
      }
    }
  }
  const people=[];
  for(const {p,sessions} of groups.values()){
    let lastDate=null;
    for(const id of sessions){
      const date=dates.get(id);
      if(date&&(!lastDate||date>lastDate))lastDate=date;
    }
    people.push({id:p.id,name:p.name,employeeId:p.employee_id||null,
      dept:[p.dept_l1,p.dept_l2].filter(Boolean).join(" / "),active:p.roster_active==null||p.roster_active===1,
      ambiguous:resolver.shared(p.name),sessions:sessions.size,lastDate});
  }
  return people.sort((a,b)=>(b.lastDate||"").localeCompare(a.lastDate||"")||
    a.name.localeCompare(b.name,"zh-Hans-CN")||a.id.localeCompare(b.id));
}

export function briefPeople(){
  const db=openDb();
  if(db.isTransaction)return {ok:true,people:directory(db)};
  const version=db.prepare("PRAGMA data_version");
  for(let attempt=0;attempt<2;attempt++){
    const before=version.get().data_version;
    let people;
    db.exec("BEGIN");
    try{people=directory(db);}
    finally{db.exec("ROLLBACK");}
    if(version.get().data_version===before)return {ok:true,people};
  }
  return {ok:false,status:409,error:"stale_brief_people",message:"名册或访谈刚有变更，请刷新后再选。"};
}
