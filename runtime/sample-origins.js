import {createHash} from "node:crypto";
import {speakerOf} from "./compare.js";
import {parseTranscript} from "./transcript.js";

const digest=x=>createHash("sha256").update(x).digest("hex");
function quoteKeys(lines){
  const bodies=lines.map(t=>t.text.normalize("NFKC").replace(/[\s\p{Cf}]/gu,""));
  const source=digest(bodies.join(""));
  let offset=0;
  return bodies.map(body=>{
    const key=digest(source+":"+offset+":"+body.length);
    offset+=body.length;
    return key;
  });
}

export function ambiguousQuotes(choices){
  const owners=new Map(),conflicts=new Set();
  for(const {quoteKey,personId} of choices){
    if(owners.has(quoteKey)&&owners.get(quoteKey)!==personId)conflicts.add(quoteKey);
    owners.set(quoteKey,personId);
  }
  return conflicts;
}

const keyColumns="(study_id,session_id,segment)";
const hold=(where)=>`
  UPDATE round_answers SET held=1,revision=revision+1 WHERE state='current' AND ${where};`;
const suspendGroup=where=>`
  UPDATE sample_slots SET held=1,revision=revision+1 WHERE state='heard' AND ${where};
  ${hold(where)}`;

function reviewCopies(db,groups){
  let identify,people;
  const query=db.prepare(`SELECT m.session_id,m.speaker FROM sample_origins m
    JOIN study_passages p USING(study_id,session_id,segment,fingerprint)
    JOIN sessions s ON s.id=m.session_id LEFT JOIN passage_revisions r USING(study_id,session_id,segment)
    WHERE m.study_id=? AND m.quote_key=? AND s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0
      AND coalesce(r.held,0)=0 AND coalesce(r.detached,0)=0`);
  for(const {study_id,quote_key} of groups){
    const clips=query.all(study_id,quote_key);
    if(clips.length<2)continue;
    identify??=speakerOf(db);
    people??=new Set(db.prepare("SELECT id FROM people WHERE roster_active=1 AND from_roster=1 AND trim(employee_id)<>''").all().map(p=>p.id));
    const ids=new Set(clips.map(c=>identify(c.session_id,c.speaker)?.person).filter(id=>people.has(id)));
    const where=`${keyColumns} IN (SELECT study_id,session_id,segment FROM sample_origins WHERE study_id=? AND quote_key=?)`;
    if(ids.size<=1 && db.prepare("SELECT count(*) n FROM sample_slots WHERE state='heard' AND held=0 AND "+where).get(study_id,quote_key).n<2)continue;

    db.prepare("UPDATE sample_origins SET epoch=epoch+1 WHERE study_id=? AND quote_key=?").run(study_id,quote_key);
    db.prepare("UPDATE sample_slots SET held=1,revision=revision+1 WHERE state='heard' AND "+where).run(study_id,quote_key);
    db.prepare(hold(where)).run(study_id,quote_key);
  }
}

const insert=`INSERT INTO sample_origins(study_id,session_id,segment,fingerprint,speaker,quote_key)
  VALUES(?,?,?,?,?,?) ON CONFLICT(study_id,session_id,segment)
  DO UPDATE SET fingerprint=excluded.fingerprint,speaker=excluded.speaker,quote_key=excluded.quote_key`;

const originCache=new WeakMap();
export function bindSampleOrigin(db,studyId,source,t){
  let keys=originCache.get(source.records);
  if(!keys){
    keys=quoteKeys(source.records.map(r=>r.line));
    originCache.set(source.records,keys);
  }
  const quote=keys[t.segment];
  db.prepare(insert).run(studyId,t.sessionId,t.segment,t.fingerprint,t.speaker||"",quote);
  reviewCopies(db,[{study_id:studyId,quote_key:quote}]);
}

export function installSampleOrigins(db){
  const fresh=!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sample_origins'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS sample_origins(
      study_id TEXT NOT NULL, session_id TEXT NOT NULL, segment INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,speaker TEXT NOT NULL,quote_key TEXT NOT NULL,epoch INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(study_id,session_id,segment),
      FOREIGN KEY(study_id,session_id,segment) REFERENCES study_passages(study_id,session_id,segment) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS sample_positions ON sample_origins(study_id,quote_key);
    CREATE INDEX IF NOT EXISTS sample_session_voice ON sample_origins(session_id,speaker);
    CREATE INDEX IF NOT EXISTS sample_label ON sample_origins(speaker);
  `);
  if(!fresh&&!db.prepare("SELECT 1 FROM pragma_table_info('sample_origins') WHERE name='epoch'").get())
    db.exec("ALTER TABLE sample_origins ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0");
  if(fresh){
    const save=db.prepare(insert);
    const clips=db.prepare("SELECT * FROM study_passages WHERE session_id=?");
    for(const s of db.prepare("SELECT id,original_text FROM sessions WHERE id IN (SELECT session_id FROM study_passages)").iterate()){
      const lines=parseTranscript(s.original_text).segments,keys=quoteKeys(lines);
      for(const p of clips.iterate(s.id)){
        if(keys[p.segment])save.run(p.study_id,s.id,p.segment,p.fingerprint,lines[p.segment].speaker||"",keys[p.segment]);
      }
    }
    reviewCopies(db,db.prepare("SELECT study_id,quote_key FROM sample_origins GROUP BY study_id,quote_key HAVING count(*)>1").all());
  }

  const copies=where=>`${keyColumns} IN (SELECT b.study_id,b.session_id,b.segment FROM sample_origins a
    JOIN sample_origins b ON b.study_id=a.study_id AND b.quote_key=a.quote_key
    WHERE b.session_id<>a.session_id AND (${where}))`;
  for(const [name,table,fields,filter,direct,add] of [
    ["alias","person_aliases",["person_id","alias"],"a.speaker=*.alias","speaker=*.alias",true],
    ["owner","speaker_owners",["person_id","label","session_id"],"a.session_id=*.session_id AND a.speaker=*.label",
      "session_id=*.session_id AND speaker=*.label",true],
    ["member","session_people",["person_id","session_id","role"],"a.session_id=*.session_id",
      "session_id=*.session_id AND person_id=*.person_id",true],
    ["enroll","sessions",["in_rollup"],"a.session_id=*.id","session_id=*.id",false],
  ]){
    const condition=(expr,refs)=>refs.map(k=>expr.replaceAll("*",k)).join(" OR ");
    const update=(...refs)=>hold("("+condition(direct,refs)+")")+suspendGroup(copies(condition(filter,refs)));

    const onAdd=name==="owner"
      ?hold("("+condition(direct,["NEW"])+") AND person_id IS NOT NEW.person_id")
       +suspendGroup(copies(condition(filter,["NEW"]))+" AND person_id IS NOT NEW.person_id")
      :update("NEW");
    db.exec(`CREATE TRIGGER IF NOT EXISTS rounds_${name}_update AFTER UPDATE OF ${fields.join(",")} ON ${table}
      WHEN ${fields.map(f=>"OLD."+f+" IS NOT NEW."+f).join(" OR ")}
      BEGIN ${update("OLD","NEW")} END;
      CREATE TRIGGER IF NOT EXISTS rounds_${name}_remove AFTER DELETE ON ${table} BEGIN ${update("OLD")} END;
      ${add?`CREATE TRIGGER IF NOT EXISTS rounds_${name}_add AFTER INSERT ON ${table} BEGIN ${onAdd} END;`:""}`);
  }
  const changed=hold("person_id<>NEW.id AND (speaker=NEW.name OR person_id IN (SELECT id FROM people WHERE name=NEW.name))");
  const related=copies(`a.session_id IN (SELECT session_id FROM session_people WHERE person_id=NEW.id)
    AND (a.speaker IN (OLD.name,NEW.name) OR a.speaker IN (SELECT alias FROM person_aliases WHERE person_id=NEW.id))`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS rounds_copy_person AFTER UPDATE OF name,employee_id,roster_active,from_roster ON people
    WHEN OLD.name IS NOT NEW.name OR OLD.employee_id IS NOT NEW.employee_id OR OLD.roster_active IS NOT NEW.roster_active
      OR OLD.from_roster IS NOT NEW.from_roster BEGIN ${suspendGroup(related)} END;
    CREATE TRIGGER IF NOT EXISTS rounds_new_name AFTER INSERT ON people BEGIN ${changed} END;
    CREATE TRIGGER IF NOT EXISTS rounds_changed_name AFTER UPDATE OF name ON people
      WHEN OLD.name IS NOT NEW.name BEGIN ${changed} END;`);
}
