import {createHash} from "node:crypto";
import {getStudy} from "./studies.js";

const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");

export function installAgreementContext(db){

  const label="replace(replace(speaker,'（','('),'）',')')";
  const left="instr("+label+",'(')";
  const part=query=>"CASE WHEN "+left+">1 AND substr("+label+",-1)=')' THEN trim("+query+") END";
  const primary=part("substr("+label+",1,"+left+"-1)");
  const alias=part("substr("+label+","+left+"+1,length("+label+")-"+left+"-1)");
  const matches=name=>"(speaker="+name+" OR "+primary+"="+name+" OR "+alias+"="+name+")";
  db.exec(`CREATE TABLE IF NOT EXISTS agreement_contexts (
    study_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0)
  );
  CREATE INDEX IF NOT EXISTS agreement_primary ON sample_origins(${primary});
  CREATE INDEX IF NOT EXISTS agreement_alias ON sample_origins(${alias});
  CREATE INDEX IF NOT EXISTS agreement_alias_lookup ON person_aliases(alias,person_id);
  CREATE INDEX IF NOT EXISTS agreement_owner ON speaker_owners(person_id,session_id,label);`);

  const touch=query=>`INSERT INTO agreement_contexts(study_id,revision)
    SELECT DISTINCT study_id,1 FROM (${query}) WHERE study_id IS NOT NULL
    ON CONFLICT(study_id) DO UPDATE SET revision=revision+1;`;
  const origins=where=>"SELECT study_id FROM sample_origins WHERE "+where;
  const byOwner=(id,scope="1")=>`SELECT o.study_id FROM speaker_owners a INNER JOIN sample_origins o
    ON o.session_id=a.session_id AND o.speaker=a.label WHERE a.person_id=${id} AND ${scope}`;
  const triggers=(table,fields,query)=>{
    for(const op of ["INSERT","UPDATE","DELETE"]){
      if(op==="UPDATE"&&!fields.length)continue;
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const guard=op==="UPDATE"?"WHEN "+fields.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR "):"";
      db.exec(`CREATE TRIGGER IF NOT EXISTS agreement_${table}_${op} AFTER ${op} ON ${table} ${guard}
        BEGIN ${touch(refs.map(r=>query(r,op)).join(" UNION "))} END;`);
    }
  };

  triggers("studies",[],r=>"SELECT "+r+".id AS study_id");
  triggers("sample_origins",["study_id","session_id","segment","speaker","fingerprint"],r=>"SELECT "+r+".study_id AS study_id");

  const changedOwner=` AND (NEW.person_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM session_people x WHERE x.session_id=NEW.session_id AND x.person_id=NEW.person_id
      AND (SELECT count(*)=1 AND min(id)=x.person_id FROM (
        SELECT id FROM people WHERE name=NEW.label UNION SELECT person_id FROM person_aliases WHERE alias=NEW.label
      ))
  ))`;
  triggers("speaker_owners",["session_id","label","person_id"],
    (r,op)=>origins("session_id="+r+".session_id AND speaker="+r+".label"+(op==="INSERT"?changedOwner:"")));
  triggers("person_aliases",["person_id","alias"],r=>origins("speaker="+r+".alias"));
  triggers("people",["id","name","employee_id","dept_l1","dept_l2","roster_active","from_roster"],
    r=>[origins(matches(r+".name")),
      origins("speaker IN (SELECT alias FROM person_aliases WHERE person_id="+r+
        ".id OR person_id IN (SELECT id FROM people WHERE name="+r+".name))"),
      byOwner(r+".id")].join(" UNION "));
  triggers("session_people",["session_id","person_id","role"],r=>[
    origins("session_id="+r+".session_id AND ("+matches("(SELECT name FROM people WHERE id="+r+".person_id)")+
      " OR speaker IN (SELECT alias FROM person_aliases WHERE person_id="+r+".person_id))"),
    byOwner(r+".person_id","a.session_id="+r+".session_id")].join(" UNION "));
}

function describe(row,passages,unavailable){
  const {id,title,state,revision,scope,ownership}=row;
  const closed=state==="closed";
  const reason=closed?"专题已收起，请重新打开后核对。":unavailable?"存在失效摘录，请先回到专题核对。":"";
  return {id,title,closed,passages,unavailable,available:!reason,reason,
    stamp:digest(["agreement/v1",id,revision,scope,ownership])};
}

export function agreementContexts(db,studyIds){
  const ids=[...new Set(studyIds)];
  const result=new Map();
  if(!ids.length)return result;
  const rows=db.prepare(`SELECT s.id,s.title,s.state,s.revision,
      coalesce(d.revision,0) AS scope,coalesce(c.revision,0) AS ownership,
      (SELECT count(*) FROM study_passages p WHERE p.study_id=s.id) AS present,
      (SELECT count(*) FROM passage_revisions r WHERE r.study_id=s.id AND r.detached=1) AS missing,
      (SELECT count(*) FROM study_passages p LEFT JOIN passage_revisions r USING(study_id,session_id,segment)
          WHERE p.study_id=s.id AND (r.held=1 OR NOT EXISTS (SELECT 1 FROM sample_origins o
            WHERE o.study_id=p.study_id AND o.session_id=p.session_id AND o.segment=p.segment
              AND o.fingerprint=p.fingerprint))) AS unavailable
    FROM studies s LEFT JOIN discussion_scopes d ON d.id=s.id
    LEFT JOIN agreement_contexts c ON c.study_id=s.id WHERE s.id IN (SELECT value FROM json_each(?))`);
  for(const row of rows.iterate(JSON.stringify(ids)))
    result.set(row.id,describe(row,row.present+row.missing,row.missing+row.unavailable));
  return result;
}

export function agreementContext(db,studyId){
  const meta=agreementContexts(db,[studyId]).get(studyId);
  if(!meta)return null;
  const source=getStudy(studyId);
  if(!source.ok)return null;
  const unavailable=source.passages.filter(p=>p.unavailable).length;
  if(!meta.unavailable&&!unavailable&&meta.passages===source.passages.length)return meta;
  return {...meta,unavailable:Math.max(meta.unavailable,unavailable),available:false,
    reason:meta.reason||"专题摘录的依据有变化，请先回到专题核对。"};
}
