import {currentSpeakers} from "./speaker-assignment.js";
const key=(...parts)=>JSON.stringify(parts);
const list=v=>Array.isArray(v)?v:[];
function parse(row){
  try{return JSON.parse(row.payload_json)||{};}catch{return {};}
}

export function upgradeIdentities(db){
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='identity_history'").get())return false;
  if(!db.isTransaction)throw Error("请在升级事务中核对人员历史");
  db.exec(`CREATE TABLE identity_history(
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, reason TEXT NOT NULL, person_id TEXT NOT NULL,
    session_id TEXT, label TEXT, previous_json TEXT NOT NULL
  )`);
  const save=db.prepare("INSERT INTO identity_history(kind,reason,person_id,session_id,label,previous_json) VALUES(?,?,?,?,?,?)");
  function remember(kind,r,why){
    const n=save.run(kind,why,r.person_id,r.session_id??null,r.alias??r.label??null,JSON.stringify(r));
    if(n.changes!==1)throw Error("升级时未能留存原归属");
  }
  const old=db.prepare(`SELECT * FROM session_people WHERE role IN
    ('confirmed_same_person','unlabeled_assigned','speaker_confirmed_alias')`).all();
  const recorded=new Set(),independent=new Set(),labels=new Map();

  for(const row of db.prepare("SELECT payload_json FROM pending_confirmations WHERE type='speaker_assign' AND status='assign'").iterate()){
    const p=parse(row),sids=list(p.confirmedLinkedSessions),source=list(p.sessionIds);
    if(sids.length===1&&source.length===1&&sids[0]===source[0]&&p.label&&p.confirmedPersonId)
      recorded.add(key(sids[0],p.confirmedPersonId,p.label));
  }
  const same=new Set();
  for(const row of db.prepare("SELECT payload_json FROM pending_confirmations WHERE type='same_person'").iterate()){
    const p=parse(row);
    if(!p.confirmedPersonId)continue;
    for(const name of [...list(p.names),...list(p.suggestedNames)])
      if(typeof name==="string"&&name.trim())same.add(key(p.confirmedPersonId,name.trim()));
  }

  const reviewed=new Set();
  for(const r of db.prepare(`SELECT c.person_id,c.variants_json FROM clarifications c
    JOIN clarification_proofs p ON p.clarification_id=c.id AND p.held=0
    WHERE c.category='identity' AND c.status='clarified' AND c.person_id IS NOT NULL`).iterate()){
    let names;
    try{names=JSON.parse(r.variants_json);}catch{continue;}
    for(const name of list(names))reviewed.add(key(r.person_id,name));
  }
  const aliases=db.prepare("SELECT * FROM person_aliases").all();
  if(old.length||same.size||aliases.length){
    for(const s of currentSpeakers(db)){
      if(!s.mixed)labels.set(key(s.id,s.label),true);
    }
  }
  const dropAlias=db.prepare("DELETE FROM person_aliases WHERE id=?");
  for(const r of aliases){
    const label=key(r.person_id,r.alias);
    if(!same.has(label)&&reviewed.has(label))continue;
    remember("alias",r,same.has(label)?"旧同人决定曾推广到整份名册":"旧别名无法追溯到有效的姓名澄清");
    same.add(label);
    dropAlias.run(r.id);
  }

  const former=new Set();
  for(const r of db.prepare(`SELECT h.person_id,h.before_json,h.after_json,p.employee_id
    FROM roster_history h JOIN people p ON h.person_id=p.id WHERE trim(p.employee_id)<>''`).iterate()){
    let before,after;
    try{before=JSON.parse(r.before_json);after=JSON.parse(r.after_json);}catch{continue;}
    if(before?.[0]===r.employee_id&&after?.[0]===r.employee_id&&before[1]!==after[1])
      former.add(key(r.person_id,before[1]));
  }
  const release=db.prepare("UPDATE speaker_owners SET person_id=NULL WHERE session_id=? AND label=? AND person_id=?");
  for(const r of db.prepare(`SELECT o.*,p.name FROM speaker_owners o JOIN people p ON o.person_id=p.id`).all()){
    const pair=key(r.session_id,r.person_id),direct=recorded.has(key(r.session_id,r.person_id,r.label));
    if(direct&&labels.has(key(r.session_id,r.label))){
      independent.add(pair);
      continue;
    }
    if(r.label===r.name||former.has(key(r.person_id,r.label)))continue;
    const {name,...original}=r;
    remember("owner",original,"没有独立的本场认领");
    release.run(r.session_id,r.label,r.person_id);
  }
  const exact=db.prepare(`SELECT name FROM people p WHERE id=? AND from_roster=1 AND roster_active=1
    AND trim(employee_id)<>'' AND NOT EXISTS(SELECT 1 FROM people q WHERE q.id<>p.id AND (q.name=p.name OR q.employee_id=p.employee_id))
    AND NOT EXISTS(SELECT 1 FROM person_aliases a WHERE a.person_id<>p.id AND a.alias=p.name)
    AND NOT EXISTS(SELECT 1 FROM speaker_owners o WHERE o.session_id=? AND o.label=p.name AND o.person_id IS NOT p.id)`);
  const retain=db.prepare("UPDATE session_people SET role=? WHERE session_id=? AND person_id=?");
  const remove=db.prepare("DELETE FROM session_people WHERE session_id=? AND person_id=?");
  for(const r of old){
    const sid=r.session_id,pid=r.person_id;
    const name=exact.get(pid,sid)?.name;
    const role=independent.has(key(sid,pid))?"speaker_assigned":name&&labels.has(key(sid,name))?"speaker_exact":null;
    remember("link",r,role?"保留另有明确原场来源的关联":"旧决定不足以授权本场归属");
    if(role)retain.run(role,sid,pid);
    else remove.run(sid,pid);
  }
  return true;
}
