import {assignmentHash} from "./speaker-assignment.js";

export function installSamePerson(db){
  db.exec(`CREATE TABLE IF NOT EXISTS same_person_hints(
      pending_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,analysis_id TEXT NOT NULL,
      basis TEXT NOT NULL,seal TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS same_hint_basis ON same_person_hints(basis);
    CREATE TABLE IF NOT EXISTS people_merge_archive(
      source_id TEXT PRIMARY KEY,target_id TEXT NOT NULL,original_json TEXT NOT NULL,merged_at TEXT NOT NULL,stamp TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS same_merge_target ON people_merge_archive(target_id);`);
  for(const op of ["UPDATE","DELETE"])db.exec(`CREATE TRIGGER IF NOT EXISTS same_person_form_${op}
    AFTER ${op} ON pending_confirmations WHEN OLD.type='same_person'
    BEGIN INSERT INTO meta(key,value) VALUES ('same_form:'||OLD.id,lower(hex(randomblob(16))))
      ON CONFLICT(key) DO UPDATE SET value=excluded.value; END;`);
}

export function sameBasis(sessionId,names,sources){
  const sorted=rows=>rows.slice().sort();
  const candidates=sources.filter(s=>names.includes(s.label));
  if(!sessionId||!candidates.length)return null;
  return assignmentHash([sessionId,sorted(names),sorted(candidates.map(x=>x.basis))]);
}

export const sameStale=()=>({ok:false,status:409,error:"stale",message:"资料库、原场、人员或处理结果已经变化。请刷新后重新核对。"});
export const sameError=(error,message)=>({ok:false,status:400,error,message});

const normalized=s=>String(s||"").normalize("NFKC").replace(/[\s\p{Cf}]/gu,"").toLowerCase();

function mergeCounts(db,source){
  const {id,name}=source;
  const count=(table,where,...params)=>db.prepare("SELECT count(*) n FROM "+table+" WHERE "+where).get(...params).n;
  const links=count("session_people","person_id=?",id);
  const aliases=count("person_aliases","person_id=?",id);
  const names=new Set([normalized(id),normalized(name)]);
  const conflicts=db.prepare(`SELECT id,name,employee_id FROM people WHERE id<>?
    UNION ALL SELECT person_id,alias,NULL FROM person_aliases WHERE person_id<>?`).all(id,id)
    .filter(p=>[p.id,p.name,p.employee_id].some(x=>x&&names.has(normalized(x)))).length;
  const pending=count("pending_confirmations",`EXISTS(SELECT 1 FROM json_tree(
    CASE WHEN json_valid(payload_json) THEN payload_json ELSE 'null' END) j WHERE j.atom IN (?,?))
    OR (NOT json_valid(payload_json) AND (instr(payload_json,?) OR instr(payload_json,?)))`,id,name,id,name);
  let references=0;
  for(const table of ["journey_versions","sample_slots","round_answers","roster_history"])
    references+=count(table,"person_id=?",id);
  for(const [table,fields] of [
    ["speaker_owners",["label"]],["attribution_bindings",["label"]],
    ["speaker_bindings",["actual","reported","primary_label"]],["assignment_history",["label"]],
    ["identity_history",["label"]],["clarifications",["canonical_name"]]
  ])references+=count(table,"person_id=? OR "+fields.map(f=>f+"=?").join(" OR "),id,...fields.map(()=>name));
  for(const table of ["facts","judgments","sample_origins"])references+=count(table,"instr(speaker,?)>0",name);
  references+=count("people_merge_archive","source_id=? OR target_id=?",id,id);
  references+=count("roster_decisions","previous_id=? OR selected_id=?",id,id);
  references+=count("insights","scope='person' AND subject_key IN (?,?)",id,name);
  references+=count("versions","entity_id=? OR instr(before_json,?) OR instr(after_json,?)",id,id,id);
  return {links,aliases,conflicts,pending,references};
}

export function mergePlan(db,workspaceId,body){
  if(!body||workspaceId!==body.workspaceId)return sameStale();
  const {sourceId,targetId}=body;
  if([sourceId,targetId].some(id=>typeof id!=="string"||!id.trim()))return sameError("not_found","先选两份要核对的档案。");
  if(sourceId===targetId)return sameError("same_person","不能跟自己合并。");
  const source=db.prepare("SELECT * FROM people WHERE id=?").get(sourceId);
  const target=db.prepare(`SELECT id,name,employee_id,dept_l1,dept_l2 FROM people WHERE id=? AND from_roster=1 AND roster_active=1
    AND length(trim(employee_id))>0 AND (SELECT count(*) FROM people p WHERE trim(p.employee_id)=trim(people.employee_id)
    AND from_roster=1 AND roster_active=1)=1`).get(targetId);
  if(!source)return sameError("not_found","找不到要合并的档案。");
  if(source.from_roster!==0||source.employee_id?.trim())return sameError("source_in_roster","有工号或花名册记录的人员不能并入别人。");
  if(!target)return sameError("person_not_in_roster","请选择有唯一工号的在册员工。");
  const counts=mergeCounts(db,source);
  const {links,aliases,conflicts,pending,references}=counts;
  const reason=!normalized(source.name)||["访谈人","访谈者","你"].includes(normalized(source.name))?"姓名缺失或与访谈人冲突。":
    conflicts?"源名称或编号与其他员工的身份冲突。请先在花名册核对。":
    links?"源档案已有挂接访谈。请回到各场逐条核对，不能把访谈整体移给另一位员工。":
    aliases?"源档案已有别名，无法仅折叠空档案。":
    pending?"旧待办仍引用这份档案。处理记录需要保留。":
    references?"源档案有关联资料或历史记录。请保留原有归属。":"";
  const revision=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;
  const stamp=assignmentHash([workspaceId,source,target,counts,reason,revision]);
  return {ok:true,workspaceId,source:{id:source.id,name:source.name},target,stamp,blocked:!!reason,reason,counts,links,aliases};
}

export function archiveEmptyPerson(db,page,at){
  const {source,target,stamp}=page;
  const original=db.prepare("SELECT * FROM people WHERE id=?").get(source.id);
  const saved=db.prepare("INSERT INTO people_merge_archive(source_id,target_id,original_json,merged_at,stamp) VALUES(?,?,?,?,?)")
    .run(source.id,target.id,JSON.stringify(original),at,stamp);
  if(saved.changes!==1)throw Error("未能完整保存原档案。");
  if(db.prepare("DELETE FROM people WHERE id=? AND from_roster=0").run(source.id).changes!==1)throw Error("未能收起原档案。");
  return {ok:true,source,target,addedAliases:[],movedSessions:[],note:"已收起空档案，保留原始记录。未新增别名或移交访谈。"};
}
