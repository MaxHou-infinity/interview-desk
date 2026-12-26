import {createHash} from "node:crypto";
import {workspaceId} from "./db.js";

export function installIdentity(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS speaker_owners (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    label TEXT NOT NULL, person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    PRIMARY KEY(session_id,label)
  );
  CREATE TABLE IF NOT EXISTS roster_history (
    roster_id TEXT NOT NULL, person_id TEXT NOT NULL,
    before_json TEXT NOT NULL, after_json TEXT NOT NULL,
    PRIMARY KEY(roster_id,person_id)
  );
  CREATE TABLE IF NOT EXISTS roster_revision (
    id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO roster_revision(id,revision) VALUES(1,0);
  CREATE TABLE IF NOT EXISTS roster_decisions (
    roster_id TEXT NOT NULL REFERENCES roster_imports(id), employee_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('rename','restore','new')),
    previous_id TEXT, selected_id TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL,
    preview_stamp TEXT NOT NULL, PRIMARY KEY(roster_id,employee_id)
  );`);

  for(const table of ["people","person_aliases","session_people","speaker_owners","roster_imports"]){
    for(const op of ["INSERT","UPDATE","DELETE"])db.exec(`CREATE TRIGGER IF NOT EXISTS roster_${table}_${op}
      AFTER ${op} ON ${table} BEGIN UPDATE roster_revision SET revision=revision+1 WHERE id=1; END;`);
  }
}

const group=(map,key,item)=>{
  if(!map.has(key))map.set(key,[]);
  map.get(key).push(item);
};

export function speakerOwners(db) {
  const map=new Map();
  for(const r of db.prepare("SELECT * FROM speaker_owners").iterate()){
    if(!map.has(r.session_id))map.set(r.session_id,new Map());
    map.get(r.session_id).set(r.label,r.person_id);
  }
  return map;
}
export function captureOwners(db,resolve) {
  const links=new Map();
  for(const r of db.prepare("SELECT session_id,person_id FROM session_people").iterate())
    group(links,r.session_id,r.person_id);
  const save=db.prepare("INSERT OR IGNORE INTO speaker_owners(session_id,label,person_id) VALUES(?,?,?)");
  const query=db.prepare(`SELECT session_id,trim(speaker) label FROM facts WHERE speaker IS NOT NULL
    UNION SELECT session_id,trim(speaker) label FROM judgments WHERE speaker IS NOT NULL`);
  const seen=new Map();
  for(const {session_id:sid,label} of query.iterate()){
    if(!seen.has(label))seen.set(label,resolve(label));
    const {person,ambiguous}=seen.get(label);
    if(person && links.get(sid)?.includes(person.id))save.run(sid,label,person.id);
    else if(ambiguous)save.run(sid,label,null);
  }
}

const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const staleRoster=()=>({ok:false,error:"stale_roster",status:409,message:"花名册、归属或导入内容已经变化。未写入，请重新预检。"});
const invalidChoice=()=>({ok:false,error:"invalid_roster_choice",status:409,message:"人员选择与这份名单不符，请重新预检并逐行核对。"});
const visiblePerson=({id,name,dept_l1,dept_l2,roster_active,created_at})=>({id,name,dept_l1,dept_l2,roster_active,created_at});

export function rosterPlan(db,rows,{decisions=[],basis,skipped=0}={}){
  const revision=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;
  const current=hash([workspaceId(db),revision,rows,skipped]);
  if(basis!==undefined && basis!==current)return staleRoster();
  if(!Array.isArray(decisions) || decisions.length>rows.length)return invalidChoice();
  const selection=new Map();
  for(const d of decisions){
    if(!d || typeof d.employee_id!=="string" || selection.has(d.employee_id) ||
      !["rename","restore","new"].includes(d.mode) ||
      (d.mode==="new"?d.personId!=null:typeof d.personId!=="string"))return invalidChoice();
    selection.set(d.employee_id,d);
  }
  const previous=db.prepare("SELECT * FROM people ORDER BY id").all();
  const byNumber=new Map(),seen=new Set(),matches=new Map(),reused=[],choices=[],pending=new Set(),approved=[];
  for(const p of previous)if(p.employee_id)group(byNumber,p.employee_id,p);
  for(const [number,name,dept_l1,dept_l2] of rows){
    if(seen.has(number))return {ok:false,error:"duplicate_employee_id",message:"同一份花名册里工号 "+number+" 出现多次，请核对后再导入。"};
    seen.add(number);
    const history=byNumber.get(number) || [];
    const active=history.filter(p=>p.roster_active!==0);
    if(active.length>1)return {ok:false,error:"ambiguous_employee_id",message:"工号 "+number+" 有多条在册记录，请先核对。"};
    let owner=active[0];
    if(history.length && owner?.name!==name){
      const options=history.map(visiblePerson).sort((a,b)=>b.roster_active-a.roster_active||String(b.created_at||"").localeCompare(String(a.created_at||"")));
      choices.push({employee_id:number,name,dept_l1,dept_l2,options});
      const d=selection.get(number);
      if(!d){
        pending.add(number);
        continue;
      }
      const target=d.mode==="new" ? null : history.find(p=>p.id===d.personId);
      if(d.mode!=="new" && (!target || (d.mode==="rename")!==(target===owner)))return invalidChoice();
      if(d.mode!=="rename")reused.push({employee_id:number,name});
      approved.push({employee_id:number,mode:d.mode,personId:target?.id||null});
      owner=target;
      selection.delete(number);
    }
    if(owner)matches.set(number,owner);
  }
  if(selection.size)return invalidChoice();
  return {ok:true,previous,matches,reused,choices,pending,approved,basis:current,stamp:pending.size?null:hash([current,approved])};
}

export function authorizeRoster(plan,{stamp,requirePreview=false}={}){
  if(!plan.ok)return plan;
  if(plan.pending.size)return {ok:false,error:"roster_choice_required",status:409,
    message:"同一工号涉及姓名变化或重新使用，请逐人选择保留哪份档案，或建立新档案。"};
  if((requirePreview || plan.choices.length || stamp!==undefined) && stamp!==plan.stamp)return staleRoster();
  return null;
}

export function recordRosterDecisions(db,plan,rosterId) {
  if(!plan.approved.length)return;
  const save=db.prepare(`INSERT INTO roster_decisions(roster_id,employee_id,mode,previous_id,selected_id,before_json,after_json,preview_stamp)
    VALUES(?,?,?,?,?,?,?,?)`);
  const active=db.prepare("SELECT id,name,dept_l1,dept_l2,roster_active FROM people WHERE employee_id=? AND roster_active=1");
  for(const [index,choice] of plan.approved.entries()){
    const prior=plan.choices[index].options;
    const next=active.get(choice.employee_id);
    if(!next || (choice.personId && next.id!==choice.personId))throw new Error("人员归属核验失败，已撤销本次导入。");
    save.run(rosterId,choice.employee_id,choice.mode,prior.find(p=>p.roster_active)?.id||null,next.id,
      JSON.stringify(prior),JSON.stringify(next),plan.stamp);
  }
}

const profile=p=>JSON.stringify([p.employee_id,p.name,p.dept_l1,p.dept_l2,p.roster_active]);

export const nextCheckTime=before=>new Date(Math.max(Date.now(),(Date.parse(before)||0)+1)).toISOString();

export function finishRoster(db,previous,rosterId) {
  const oldNames=new Map(),nextNames=new Map();
  const current=new Map();
  for(const p of previous)group(oldNames,p.name,p);
  for(const p of db.prepare("SELECT * FROM people").iterate()){
    current.set(p.id,p);
    group(nextNames,p.name,p);
  }
  const save=db.prepare("INSERT INTO roster_history(roster_id,person_id,before_json,after_json) VALUES(?,?,?,?)");
  for(const p of previous){
    const after=profile(current.get(p.id));
    if(profile(p)!==after)save.run(rosterId,p.id,profile(p),after);
  }

  for(const table of ["insights","issues"]){
    const move=db.prepare("UPDATE "+table+" SET subject_key=?,updated_at=?"+
      (table==="insights"?",status=CASE WHEN status='ignored' THEN status ELSE 'review' END":"")+" WHERE id=?");
    for(const row of db.prepare("SELECT id,subject_key,updated_at FROM "+table+" WHERE scope='person'").all()){
      const now=nextCheckTime(row.updated_at);
      const key=row.subject_key, names=oldNames.get(key);
      const person=current.get(key) || (names?.length===1 && current.get(names[0].id));
      if(!person){

        if(names?.length>1 && nextNames.get(key)?.length===1)
          move.run("原同名待核 · "+key+" · "+row.id,now,row.id);
        continue;
      }
      const dest=nextNames.get(person.name).length>1?person.id:person.name;
      if(dest!==key)move.run(dest,now,row.id);
    }
  }
}

export function safeForModel(db) {
  const owners=speakerOwners(db), names=new Map(),aliases=new Map();
  for(const p of db.prepare("SELECT id,name FROM people").iterate())group(names,p.name,p.id);
  for(const a of db.prepare("SELECT person_id,alias FROM person_aliases").iterate())group(aliases,a.alias,a.person_id);
  return row=>{
    const label=row.speaker?.trim();
    if(!label)return true;
    const owner=owners.get(row.session_id)?.get(label);
    if(owner===null)return false;
    const ids=new Set([...(names.get(label)||[]),...(aliases.get(label)||[])]);
    return ids.size<=1 && (!owner || !ids.size || ids.has(owner));
  };
}
