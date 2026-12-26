import {createHash} from "node:crypto";
import {workspaceId} from "./db.js";
import {validRecord} from "./event-record.js";
import {parseTranscript} from "./transcript.js";
import {speakerMatch} from "./speaker-match.js";

const dirty="INSERT INTO meta(key,value) VALUES('speaker_rollup_dirty','1') ON CONFLICT(key) DO UPDATE SET value='1';";
export const hasAttribution=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attribution_bindings'").get();

export function installAttribution(db) {
  const first=!hasAttribution(db);
  db.exec(`CREATE TABLE IF NOT EXISTS attribution_bindings(
    item_id TEXT PRIMARY KEY, item_type TEXT NOT NULL, session_id TEXT NOT NULL, label TEXT NOT NULL,
    person_id TEXT, held INTEGER NOT NULL CHECK(held IN (0,1)), explicit INTEGER NOT NULL DEFAULT 0,
    CHECK(held=1 OR person_id IS NOT NULL)
  );
  CREATE INDEX IF NOT EXISTS attribution_name ON attribution_bindings(label);
  CREATE INDEX IF NOT EXISTS attribution_person ON attribution_bindings(person_id);
  CREATE INDEX IF NOT EXISTS attribution_session ON attribution_bindings(session_id,label);`);
  installGuards(db);
  if(first)upgradeAttribution(db);
}

function installGuards(db) {
  for(const table of ["facts","judgments"]){
    db.exec(`CREATE INDEX IF NOT EXISTS attribution_initial_${table} ON ${table}(speaker)
        WHERE timepoint IS NULL AND in_rollup=0 AND draft_state='review';
      CREATE TRIGGER IF NOT EXISTS attribution_change_${table}
      AFTER UPDATE OF held,person_id ON attribution_bindings
      WHEN NEW.item_type='${table}' AND (NEW.held<>OLD.held OR NEW.person_id IS NOT OLD.person_id) BEGIN
        UPDATE ${table} SET revision=lower(hex(randomblob(16))) WHERE id=NEW.item_id;
        ${dirty}
      END;
      CREATE TRIGGER IF NOT EXISTS attribution_change_source_${table}
      AFTER UPDATE OF session_id,analysis_id,content,speaker,timepoint ON ${table}
      WHEN OLD.session_id IS NOT NEW.session_id OR OLD.analysis_id IS NOT NEW.analysis_id OR
           OLD.content IS NOT NEW.content OR OLD.speaker IS NOT NEW.speaker OR OLD.timepoint IS NOT NEW.timepoint
      BEGIN UPDATE attribution_bindings SET held=1 WHERE item_id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS attribution_removed_${table}
      AFTER DELETE ON ${table} BEGIN DELETE FROM attribution_bindings WHERE item_id=OLD.id; END;`);
  }

  for(const [table,fields,where] of [
    ["people",["id","employee_id","name","dept_l1","dept_l2","roster_active","from_roster"],
      r=>"person_id="+r+".id OR label="+r+".name"],
    ["person_aliases",["alias","person_id"],r=>"label="+r+".alias"],
    ["speaker_owners",["session_id","label","person_id"],
      r=>"session_id="+r+".session_id AND label="+r+".label AND ("+(r==="NEW"?"person_id IS NOT NEW.person_id":"1")+")"],
    ["session_people",["session_id","person_id","role"],r=>"session_id="+r+".session_id AND person_id="+r+".person_id"],
    ["sessions",["original_text","date","archived_at","temporary_view","current_analysis_id","in_rollup"],r=>"session_id="+r+".id"]
  ]){
    for(const op of table==="sessions"?["UPDATE"]:["INSERT","UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const when=op==="UPDATE"?"WHEN "+fields.map(f=>"OLD."+f+" IS NOT NEW."+f).join(" OR "):"";

      const affected=refs.map(r=>table==="people"?"speaker="+r+".name":table==="person_aliases"?"speaker="+r+".alias":
        table==="sessions"?"session_id="+r+".id":table==="speaker_owners"?"session_id="+r+".session_id AND speaker="+r+".label":"session_id="+r+".session_id");
      const pending=["facts","judgments"].map(t=>`UPDATE ${t} SET revision=lower(hex(randomblob(16)))
        WHERE timepoint IS NULL AND in_rollup=0 AND draft_state='review' AND length(trim(speaker))>0
          AND (${affected.join(" OR ")});`).join("\n");
      db.exec(`CREATE TRIGGER IF NOT EXISTS attribution_guard_${table}_${op} AFTER ${op} ON ${table}
        ${when} BEGIN UPDATE attribution_bindings SET held=1 WHERE held=0 AND (${refs.map(where).join(" OR ")});
        ${pending} END;`);
    }
  }
}

function candidate(db,sid,label) {
  const owned=db.prepare("SELECT person_id FROM speaker_owners WHERE session_id=? AND label=?").get(sid,label);
  const matches=db.prepare("SELECT id FROM people WHERE name=? UNION SELECT person_id FROM person_aliases WHERE alias=?").all(label,label);
  const id=owned ? owned.person_id : matches.length===1 ? matches[0].id : null;
  if(!id || (matches.length && !matches.some(p=>p.id===id)))return null;
  const person=db.prepare(`SELECT p.id,p.name,p.employee_id,p.dept_l1,p.dept_l2
    FROM people p JOIN session_people sp ON sp.person_id=p.id
    WHERE sp.session_id=? AND p.id=? AND p.from_roster=1 AND p.roster_active=1 AND trim(p.employee_id)<>''`).get(sid,id);
  if(!person)return null;

  if(person.name!==label&&db.prepare("SELECT 1 FROM people WHERE name=?").get(label))return null;
  if(owned&&db.prepare("SELECT 1 FROM person_aliases WHERE alias=? AND person_id<>?").get(label,id))return null;
  return {person,exact:person.name===label&&matches.length===1};
}

const unnamed=new Set(["","对方","他","她","他们","她们","未标注说话人"]);
export function bindAttribution(db,table,row,anchored=false,segments=[]) {
  const label=row.speaker?.trim()||"";
  if(anchored||unnamed.has(label)){

    db.prepare("DELETE FROM attribution_bindings WHERE item_id=?").run(row.id);
    return false;
  }
  const before=db.prepare("SELECT * FROM attribution_bindings WHERE item_id=?").get(row.id);
  const choice=candidate(db,row.session_id,label);
  const sources=new Set(segments.filter(s=>s.text?.trim()&&speakerMatch(label,s)).map(s=>s.speakerRaw||s.speaker));
  const stable=choice?.exact&&sources.size===1&&sources.has(label)&&(!before||(!before.held&&before.person_id===choice.person.id&&before.label===label));
  db.prepare(`INSERT INTO attribution_bindings(item_id,item_type,session_id,label,person_id,held) VALUES(?,?,?,?,?,?)
     ON CONFLICT(item_id) DO UPDATE SET session_id=excluded.session_id,label=excluded.label,held=excluded.held,
     person_id=excluded.person_id,explicit=0`).run(row.id,table,row.session_id,label,stable?choice.person.id:null,stable?0:1);
  return !stable;
}

function upgradeAttribution(db) {
  let changed=false,sid,segments;
  const read=db.prepare("SELECT original_text FROM sessions WHERE id=?");
  for(const table of ["facts","judgments"]){
    for(const row of db.prepare(`SELECT t.* FROM ${table} t WHERE t.origin!='clarification' AND
      t.event_record IS NOT NULL AND length(trim(t.review_note))>0 AND length(trim(t.speaker))>0
      AND length(trim(coalesce(t.timepoint,'')))=0
      AND NOT EXISTS(SELECT 1 FROM speaker_bindings b WHERE b.item_id=t.id AND b.purpose='event') ORDER BY t.session_id`).all()){
      if(sid!==row.session_id){
        sid=row.session_id;
        segments=parseTranscript(read.get(sid)?.original_text||"").segments;
      }
      bindAttribution(db,table,row,false,segments);
      changed=true;
    }
  }
  if(changed)db.exec(dirty);
}

export function attributionStatus(db,table,row,session) {
  if(!row.in_rollup||!row.review_note||row.draft_state||row.report_only||row.dept_tag||!row.speaker||
     row.local_only||row.review_warning||row.origin==="clarification"||!row.event_record||
     !session?.in_rollup||session.archived_at||session.temporary_view||session.current_analysis_id!==row.analysis_id)return null;
  const b=db.prepare("SELECT * FROM attribution_bindings WHERE item_id=? AND item_type=?").get(row.id,table);
  if(!b||!validRecord(row)||b.session_id!==row.session_id||b.label!==row.speaker.trim())return null;
  const choice=candidate(db,b.session_id,b.label),person=choice?.person;
  const space=workspaceId(db);
  const roster=db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision;
  const source=db.prepare("SELECT transcript,action_source FROM source_revisions WHERE session_id=?").get(b.session_id);
  const revision=createHash("sha256").update(JSON.stringify([space,roster,row.revision,b,person,source])).digest("hex");
  const state=b.held?(person||b.person_id?"held":"unassigned"):"bound";
  const reason=!b.held?"已按本场人员核对归属，仅证明业务事件，未核实原话。":
    !person?"本场业务原件保留。请先核对该写法对应的在册人员和本场关联。":
    "业务原件已核，但缺少发言定位。核对本场人员与原件前，不进入累计、简报或模型。";
  return {state,reason,label:b.label,person,revision,workspaceId:space,canConfirm:!!(person&&b.held)};
}
