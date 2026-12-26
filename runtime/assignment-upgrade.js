import {currentSpeakers} from "./speaker-assignment.js";

export function upgradeAssignments(db){
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assignment_history'").get())return;
  if(!db.isTransaction)throw Error("人员归属迁移必须在升级事务内执行");
  db.exec(`CREATE TABLE assignment_history(
    id INTEGER PRIMARY KEY, pending_id TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL,
    session_id TEXT, person_id TEXT NOT NULL, label TEXT NOT NULL, previous_json TEXT NOT NULL
  );`);
  const rows=db.prepare("SELECT id,payload_json FROM pending_confirmations WHERE type='speaker_assign' AND status='assign'").all();
  if(!rows.length)return;
  db.exec("INSERT INTO meta(key,value) VALUES('speaker_rollup_dirty','1') ON CONFLICT(key) DO UPDATE SET value='1'");
  const remember=db.prepare(`INSERT INTO assignment_history(pending_id,kind,reason,session_id,person_id,label,previous_json)
    VALUES(?,?,?,?,?,?,?)`);
  const people=new Map(db.prepare("SELECT id,name,employee_id,from_roster,roster_active FROM people").all().map(r=>[r.id,r]));
  const key=(...parts)=>JSON.stringify(parts);
  const accepted=new Set(),known=new Set(),pending=new Map(),aliases=new Map();
  const labels=new Map();
  for(const proof of currentSpeakers(db)){
    if(!labels.has(proof.id))labels.set(proof.id,new Set());
    labels.get(proof.id).add(proof.label);
  }
  const payload=r=>{try{return JSON.parse(r.payload_json)||{};}catch{return {};}};
  const ids=value=>Array.isArray(value)?[...new Set(value.filter(x=>typeof x==="string"&&x))]:[];
  for(const p of db.prepare("SELECT payload_json FROM pending_confirmations WHERE type='same_person' AND status='same_person'").iterate()){
    const {names,confirmedPersonId:pid,confirmedLinkedSessions}=payload(p);
    for(const name of ids(names)){
      known.add(key(pid,name));
      for(const sid of ids(confirmedLinkedSessions))if(labels.get(sid)?.has(name))accepted.add(key(sid,pid));
    }
  }
  const owner=db.prepare("SELECT * FROM speaker_owners WHERE session_id=? AND label=?");
  for(const row of rows){
    const data=payload(row),pid=data.confirmedPersonId,p=people.get(pid),name=data.label;
    if(!p||!name||typeof name!=="string")continue;
    const recorded=ids(data.sessionIds),linked=ids(data.confirmedLinkedSessions);
    if(name!==p.name&&!known.has(key(pid,name)))aliases.set(key(pid,name),{row,pid,name});
    for(const sid of linked){
      const labelsHere=labels.get(sid),bound=owner.get(sid,name);
      const exact=labelsHere?.has(p.name)&&[...people.values()].filter(x=>x.name===p.name).length===1;
      const otherClaim=db.prepare(`SELECT 1 FROM people WHERE name=? AND id<>?
        UNION SELECT 1 FROM person_aliases WHERE alias=? AND person_id<>?`).get(name,pid,name,pid);
      const unique=linked.length===1&&recorded.length===1&&recorded[0]===sid&&labelsHere?.has(name)&&
        p.from_roster===1&&p.roster_active===1&&p.employee_id?.trim()&&!otherClaim&&(!bound||bound.person_id===pid);
      if(unique){
        db.prepare("INSERT OR IGNORE INTO speaker_owners(session_id,label,person_id) VALUES(?,?,?)").run(sid,name,pid);
        accepted.add(key(sid,pid));
      }else{
        if(exact&&(!owner.get(sid,p.name)||owner.get(sid,p.name)?.person_id===pid))accepted.add(key(sid,pid));
        pending.set(key(sid,pid,name),{row,sid,pid,name,bound});
      }
    }
  }

  function archive(row,kind,reason,sid,pid,name,old){
    const result=remember.run(row.id,kind,reason,sid,pid,name,JSON.stringify(old));
    if(result.changes!==1)throw Error("无法完整保存旧版归属");
  }
  for(const {row,sid,pid,name,bound} of pending.values()){
    const reason="旧认领缺少单场原标签或被扩到多场";
    if(bound?.person_id===pid&&!known.has(key(pid,name))&&(!labels.get(sid)?.has(name)||name!==people.get(pid).name)){
      archive(row,"owner",reason,sid,pid,name,bound);
      db.prepare("UPDATE speaker_owners SET person_id=NULL WHERE session_id=? AND person_id=? AND label=?").run(sid,pid,name);
    }
    if(accepted.has(key(sid,pid)))continue;
    const link=db.prepare("SELECT * FROM session_people WHERE session_id=? AND person_id=?").get(sid,pid);
    if(link?.role==="confirmed_same_person"){
      archive(row,"link",reason,sid,pid,name,link);
      db.prepare("DELETE FROM session_people WHERE session_id=? AND person_id=? AND role=?").run(sid,pid,link.role);
    }
  }
  for(const {row,pid,name} of aliases.values()){
    const old=db.prepare("SELECT * FROM person_aliases WHERE person_id=? AND alias=?").get(pid,name);
    if(!old)continue;
    archive(row,"alias","旧版把单场认领登记为全局别名",null,pid,name,old);
    db.prepare("DELETE FROM person_aliases WHERE id=? AND person_id=? AND alias=?").run(old.id,pid,name);
  }
}
