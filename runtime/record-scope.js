import {speakerOwners} from "./identity.js";
import {createRecordResolver} from "./rollups.js";
import {reviewedRows,suspendInsights} from "./review.js";

export function recordScope(db) {
  const bindings=new Map();
  for(const row of db.prepare("SELECT item_id,person_id,held FROM attribution_bindings").iterate())
    bindings.set(row.item_id,row);
  const resolve=createRecordResolver({
    people:db.prepare("SELECT id,name,dept_l1,dept_l2 FROM people").all(),
    aliases:db.prepare("SELECT person_id,alias FROM person_aliases").all(),
    owners:speakerOwners(db),
    links:db.prepare("SELECT session_id,person_id,role FROM session_people").all()
  });
  return row=>{
    const binding=bindings.get(row.id);
    if(binding?.held)return {held:true};
    return resolve(binding?{...row,attributedPersonId:binding.person_id}:row);
  };
}

export function containsRecord(resolve,subject,row){
  const {key,person,dept,self}=resolve(row);
  return subject.scope==="person"?Boolean((person||self)&&key===subject.subject_key):
    subject.scope==="dept"&&Boolean(dept&&dept===subject.subject_key);
}

export function suspendMisattributedInsights(db) {
  db.exec("INSERT INTO meta(key,value) VALUES('speaker_rollup_dirty','1') ON CONFLICT(key) DO UPDATE SET value='1'");
  if(!db.prepare("SELECT 1 FROM insights WHERE status IN ('candidate','confirmed') LIMIT 1").get())return 0;
  const resolve=recordScope(db),scopes=new Map();
  function add(key,id){
    if(!scopes.has(key))scopes.set(key,new Set());
    scopes.get(key).add(id);
  }
  for(const table of ["facts","judgments"])for(const row of reviewedRows(db,table)){
    const {key,person,dept,self}=resolve(row);
    if(person||self)add("person|"+key,row.id);
    if(dept)add("dept|"+dept,row.id);
  }
  return suspendInsights(db,scopes);
}
