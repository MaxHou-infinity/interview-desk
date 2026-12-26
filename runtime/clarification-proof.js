import {createHash} from "node:crypto";
import {parsePendingReviewItemsDetailed} from "./parse-facts.js";
import {primarySpeaker} from "./speaker-match.js";
import {validRecord} from "./event-record.js";
import {unsupportedAssertion,uncertainty} from "./source-policy.js";

export const questionHash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
export function clarificationKey(sessionId,content,category,analysisId){
  if(analysisId)return questionHash([sessionId,analysisId,category,content]).slice(0,32);
  return createHash("sha256").update(String(sessionId)+"\n"+String(content).trim()).digest("hex").slice(0,16);
}
export function extractVariants(text){
  return [...new Set([...String(text||"").matchAll(/\x60([^\x60]+)\x60/g)].map(m=>m[1].trim()).filter(Boolean))];
}
const normalized=x=>x.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
function validName(s){
  return typeof s==="string"&&s.length<=40&&primarySpeaker(s)===s&&
    (!/[\p{Script=Han}]/u.test(s)||s.length<=5)&&!uncertainty(s)&&!unsupportedAssertion(s,"")&&
    !/直觉|闲聊|拍脑袋|车贴|得砍|三成|百分之|待遇|工资|津贴|补助|减发|报销|七毛|报损|超温|夜线|竞聘|猜测|辞职|转岗|离职|停办|证实|宣布|决定|确认|已获|减半|发放|调薪|拒绝|找工作/.test(s);
}
const fail=(error,message)=>({ok:false,error,message});
export function identityDecision(db,sid,content,canonical,personId,addAliases=false){
  const variants=extractVariants(content);
  const invalid=()=>fail("canonical_required","请核对原问题中的姓名写法。只有同一人的明确名字才能建立对照。");
  const person=personId&&typeof personId==="string"&&db.prepare(
    "SELECT id,name FROM people WHERE id=? AND from_roster=1 AND roster_active=1 AND trim(employee_id)<>''").get(personId);
  if(personId&&!person)return fail("person_not_in_roster","请选择当前在岗名册中的人员。");
  if(person&&canonical&&person.name!==canonical)return invalid();
  if(person)canonical=person.name;
  if(!variants.length||!variants.every(validName)||!validName(canonical)||
     (!person&&(!variants.includes(canonical)||addAliases)))return invalid();

  const seen=new Set();
  const names=new Set([canonical,...variants].map(normalized));
  const remember=(label,id)=>{
    const k=normalized(label);
    if(!names.has(k))return;
    seen.add(id);
  };
  for(const r of db.prepare("SELECT name,id FROM people UNION ALL SELECT alias,person_id FROM person_aliases").iterate())
    remember(r.name,r.id);
  for(const r of db.prepare("SELECT label,person_id FROM speaker_owners WHERE session_id=?").iterate(sid))
    remember(r.label,r.person_id);
  if(seen.has(null)||seen.size>1||person&&!variants.includes(person.name))
    return fail("identity_conflict","写法与当前人员不对应、存在重名或另有归属，请在名册和本场中核对。");
  return {ok:true,canonical,variants,person:person||null};
}
const token="lower(hex(randomblob(16)))";
export function installClarificationProofs(db){
  db.exec(`CREATE TABLE IF NOT EXISTS clarification_proofs(
    clarification_id TEXT PRIMARY KEY REFERENCES clarifications(id) ON DELETE CASCADE,
    revision TEXT NOT NULL, analysis_id TEXT, analysis_version INTEGER,
    source TEXT, fact_revision TEXT, former_id TEXT, held INTEGER NOT NULL DEFAULT 0,
    legacy INTEGER NOT NULL DEFAULT 0, private_note TEXT
  );
  CREATE TABLE IF NOT EXISTS clarification_inputs(
    analysis_id TEXT PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE, revisions TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS clarification_proof_report ON clarification_proofs(analysis_id);
  CREATE TRIGGER IF NOT EXISTS question_new AFTER INSERT ON clarifications BEGIN
    INSERT INTO clarification_proofs(clarification_id,revision,held) VALUES(NEW.id,${token},1);
  END;
  CREATE TRIGGER IF NOT EXISTS question_changed AFTER UPDATE ON clarifications BEGIN
    UPDATE clarification_proofs SET revision=${token},held=1,former_id=coalesce(OLD.fact_id,former_id)
      WHERE clarification_id=NEW.id;
  END;`);
  if(!db.prepare("PRAGMA table_info(clarification_proofs)").all().some(r=>r.name==="private_note"))
    db.exec("ALTER TABLE clarification_proofs ADD COLUMN private_note TEXT");

  const pause=where=>`
    UPDATE facts SET in_rollup=0,draft_state='superseded'
      WHERE origin='clarification' AND in_rollup=1 AND id IN (
        SELECT c.fact_id FROM clarifications c JOIN clarification_proofs p ON p.clarification_id=c.id
        WHERE c.fact_id IS NOT NULL AND ${where});
    UPDATE clarifications SET status='open',decided_at=NULL WHERE id IN (
        SELECT c.id FROM clarifications c JOIN clarification_proofs p ON p.clarification_id=c.id WHERE ${where});`;
  db.exec(`CREATE TRIGGER IF NOT EXISTS question_session AFTER UPDATE OF original_text,date,archived_at,temporary_view,in_rollup ON sessions
    WHEN OLD.original_text IS NOT NEW.original_text OR OLD.date IS NOT NEW.date OR OLD.archived_at IS NOT NEW.archived_at
      OR OLD.temporary_view IS NOT NEW.temporary_view OR (OLD.in_rollup=1 AND NEW.in_rollup IS NOT 1)
    BEGIN ${pause("c.session_id=NEW.id")} END;`);
  for(const op of ["DELETE","UPDATE"])db.exec(`CREATE TRIGGER IF NOT EXISTS question_analysis_${op} AFTER ${op} ON analyses
    WHEN OLD.status IN ('committed','superseded') ${op==="DELETE"?"":`AND (OLD.content_md IS NOT NEW.content_md OR OLD.session_id IS NOT NEW.session_id
      OR OLD.version IS NOT NEW.version OR NEW.status NOT IN ('committed','superseded'))`} BEGIN
    INSERT INTO meta(key,value) VALUES('question_changed:'||OLD.id,${token}) ON CONFLICT(key) DO UPDATE SET value=excluded.value;
    ${pause("p.analysis_id=OLD.id")} END;`);

  for(const [table,fields,label,id] of [
    ["people",["id","name","employee_id","roster_active","from_roster","dept_l1","dept_l2"],"name","id"],
    ["person_aliases",["person_id","alias"],"alias","person_id"],
    ["speaker_owners",["session_id","person_id","label"],"label","person_id"]
  ])for(const op of ["INSERT","UPDATE","DELETE"]){
    const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
    const conditions=refs.map(r=>`(${table==="speaker_owners"?"c.session_id="+r+".session_id AND ":""}
       (${table==="people"?"c.person_id="+r+"."+id+" OR ":""} c.canonical_name=${r}.${label} COLLATE NOCASE OR
       EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(c.variants_json) THEN c.variants_json ELSE '[]' END)
         WHERE value=${r}.${label} COLLATE NOCASE)))`).join(" OR ");
    const changed=op==="UPDATE"?"WHEN "+fields.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR "):"";
    db.exec(`CREATE TRIGGER IF NOT EXISTS question_${table}_${op} AFTER ${op} ON ${table} ${changed} BEGIN
      UPDATE clarification_proofs SET held=1,revision=${token} WHERE held=0 AND clarification_id IN
        (SELECT c.id FROM clarifications c WHERE c.category='identity' AND c.status='clarified' AND (${conditions}));
    END;`);
  }
  upgrade(db);
}

export function bindQuestion(db,id,analysis,fact=null,legacy=false){
  db.prepare(`UPDATE clarification_proofs SET analysis_id=?,analysis_version=?,source=?,fact_revision=?,held=0,legacy=?
    WHERE clarification_id=?`).run(analysis.id,analysis.version,analysis.source,fact?.revision??null,+legacy,id);
}
function sourceReport(a){
  a.source=questionHash([a.session_id,a.id,a.version,a.content_md]);
  a.questions=new Map();
  for(const q of parsePendingReviewItemsDetailed(a.content_md)){
    const key=clarificationKey(a.session_id,q.content,q.category,a.id);
    if(!a.questions.has(key))a.questions.set(key,{...q,key});
  }
  delete a.content_md;
  return a;
}
function reports(db,sid,currentOnly=false){
  return new Map(db.prepare(`SELECT id,session_id,version,status,content_md FROM analyses WHERE session_id=?
    AND status IN ('committed','superseded') AND content_md IS NOT NULL
    ${currentOnly?"AND id=(SELECT current_analysis_id FROM sessions WHERE id=analyses.session_id)":""} ORDER BY version DESC`).all(sid).map(a=>[a.id,sourceReport(a)]));
}
function validIdentity(db,row){
  let variants;
  try{variants=JSON.parse(row.variants_json);}catch{return false;}
  if(!Array.isArray(variants)||JSON.stringify(variants)!==JSON.stringify(extractVariants(row.content)))return false;
  const d=identityDecision(db,row.session_id,row.content,row.canonical_name,row.person_id);
  return d.ok&&d.canonical===row.canonical_name;
}
function upgrade(db){

  const missing=db.prepare(`SELECT c.* FROM clarifications c LEFT JOIN clarification_proofs p ON c.id=p.clarification_id
    WHERE p.clarification_id IS NULL ORDER BY c.session_id`).all();
  if(!missing.length)return;
  const add=db.prepare(`INSERT INTO clarification_proofs(clarification_id,revision,held,legacy,former_id,private_note)
    VALUES(?,${token},1,1,?,?)`);
  let previous,docs;
  for(const c of missing){
    add.run(c.id,c.fact_id,c.category==="business"&&!c.fact_id?c.note:null);
    if(previous!==c.session_id){docs=reports(db,c.session_id);previous=c.session_id;}
    const matches=[...docs.values()].filter(a=>a.questions.has(clarificationKey(c.session_id,c.content,c.category,a.id)));
    const original=matches.length===1&&c.item_key===clarificationKey(c.session_id,c.content)?matches[0]:null;
    const fact=c.fact_id&&db.prepare("SELECT * FROM facts WHERE id=? AND session_id=? AND origin='clarification'").get(c.fact_id,c.session_id);
    let valid=original&&c.status!=="open"&&!c.fact_id;
    if(c.status==="clarified")valid=original&&(c.category==="business"?
      fact?.content===c.note&&fact?.id&&fact.in_rollup&&!fact.dept_tag&&validRecord(fact):
      !c.fact_id&&(c.category==="transcript"||c.category==="identity"&&validIdentity(db,c)));
    if(original)bindQuestion(db,c.id,original,fact,true);
    if(valid)continue;

    if(fact)db.prepare("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE id=?").run(fact.id);
    db.prepare("UPDATE clarifications SET status='open',decided_at=NULL WHERE id=?").run(c.id);
  }
}

export function questionScope(db,sid,{readOnly=false,currentOnly=false}={}){
  const docs=reports(db,sid,currentOnly);
  const s=db.prepare("SELECT id,current_analysis_id,in_rollup,archived_at,temporary_view FROM sessions WHERE id=?").get(sid);
  const active=!!s&&s.in_rollup===1&&!s.archived_at&&!s.temporary_view;
  const current=docs.get(s?.current_analysis_id);
  const analysis=current?.status==="committed"?current:null;
  const records=new Map(),history=[];
  if(!readOnly){
    const rows=db.prepare(`SELECT c.*,p.revision,p.analysis_id,p.analysis_version,p.fact_revision,p.former_id,p.source,p.held,p.legacy,p.private_note,
      f.revision AS actual_revision,f.dept_tag AS tagged FROM clarifications c JOIN clarification_proofs p ON p.clarification_id=c.id
      LEFT JOIN facts f ON f.id=c.fact_id AND f.session_id=c.session_id AND f.origin='clarification'
      WHERE c.session_id=? ${currentOnly?"AND p.analysis_id=(SELECT current_analysis_id FROM sessions WHERE id=c.session_id)":""} ORDER BY c.created_at,c.rowid`).all(sid);
    for(const r of rows){
      const doc=docs.get(r.analysis_id),key=clarificationKey(sid,r.content,r.category,r.analysis_id);
      const sourced=Boolean(doc&&doc.version===r.analysis_version&&doc.source===r.source&&doc.questions.has(key));
      const valid=active&&!r.held&&sourced&&(r.status!=="clarified"||
        (r.category==="business"?r.actual_revision&&r.fact_revision===r.actual_revision&&!r.tagged:
          r.category==="identity"?validIdentity(db,r):r.category==="transcript"));
      Object.assign(r,{key,sourced,valid:Boolean(valid)});
      const sameQuestion=doc?.questions.has(key)&&r.analysis_id===analysis?.id;
      if(sourced||sameQuestion)records.set(key,r);
      if(!sameQuestion)history.push(r);
    }
  }
  return {sid,analysis,docs,records,history,active};
}

export function approvedCorrections(scope,valid,identitySource=undefined){
  return [...scope.records.values()].filter(r=>r.valid&&r.status==="clarified"&&
    (r.category==="identity"&&(identitySource===undefined||!r.legacy&&identitySource===r.analysis_id)||
     r.category==="business"&&valid.has(r.fact_id))).map(r=>({
      category:r.category,status:r.status,variants:r.category==="identity"?extractVariants(r.content):[],
      canonical_name:r.canonical_name||null,person_id:r.person_id||null,note:r.category==="business"?r.note:null,
      revision:r.category==="business"?valid.get(r.fact_id):r.legacy?undefined:r.revision
    }));
}
