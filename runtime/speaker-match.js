import {parseTranscript} from "./transcript.js";

const normalize=s=>String(s||"").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
const role=/^(?:项目协调员|协调员|记录者|记录人|助理|组长|负责人|经理|主管|总监|专员|主管助理|工程师|主任|主持人|访谈人|访谈者|受访人|受访者|记录员|hr|hrbp)$/i;
const generic=/(?:同事|伙伴|对方|本人|我们|你们|他们|大家|领导|老师|老板|同学|员工|客户|代表|嘉宾|发言人|说话人|部门|团队|经理|主管|组长|负责人|(?:总)?监|主任|专员|工程师|助理|总裁|总经理|会计|财务|运营|采购|销售|人事|人力|研发|设计|客服|法务|总|某|甲方|乙方)$/;

export function primarySpeaker(label){
  const raw=String(label||"").normalize("NFKC").trim();
  const pair=raw.match(/^([^()]+?)\s*\(\s*([^()]+?)\s*\)$/);
  const value=pair?(role.test(pair[1])?pair[2]:pair[1]):raw;
  if(role.test(value)||generic.test(value)||/^(?:他|她|你|我|未标注|匿名|讲者|主管|部门|工号|同事|说话人|speaker|staff|id|ceo|coo|cto|cfo|pm|qa)$/i.test(value))return null;
  return /^(?:[\p{Script=Han}·]{2,16}|[a-z][a-z .'-]{1,38})$/iu.test(value)?value:null;
}
const nameOf=s=>/[（(]/.test(s)?primarySpeaker(s):null;

export function speakerMatch(label,segment) {
  const expected=normalize(label),actual=normalize(segment?.speaker);
  return Boolean(expected&&actual&&(expected===actual||expected===normalize(nameOf(actual))));
}

function primaryIndex(segments){
  const labels=new Map();
  for(const s of segments){
    const actual=normalize(s.speaker);
    if(!actual)continue;
    const name=nameOf(actual)||actual;
    if(!labels.has(name))labels.set(name,new Set());

    labels.get(name).add(s.speaker.trim());
  }
  return labels;
}

export function speakerMatcher(db,sessionId,segments=[]) {
  const labels=primaryIndex(segments),seen=new Map();
  let owner,names,linked,priorName;
  function participates(id){
    linked??=db.prepare("SELECT 1 FROM session_people WHERE session_id=? AND person_id=?");
    return !!linked.get(sessionId,id);
  }
  function identify(label) {
    const key=String(label||"").trim();
    if(seen.has(key))return seen.get(key);
    owner??=db.prepare("SELECT person_id AS id FROM speaker_owners WHERE session_id=? AND label=?");
    names??=db.prepare("SELECT id FROM people WHERE name=? UNION SELECT person_id AS id FROM person_aliases WHERE alias=? LIMIT 2");
    const old=owner.get(sessionId,key);

    const rows=old?[old]:names.all(key,key);
    const value=rows.length?{id:rows[0].id,ambiguous:rows.length!==1||!rows[0].id}:
      nameOf(key)?identify(nameOf(key)):{id:null};
    if(old?.id){
      const primary=nameOf(key)||key;
      const expected=names.all(primary,primary);
      if(!participates(old.id))value.ambiguous=true;
      else if(expected.length&&!expected.some(x=>x.id===old.id)){
        priorName??=db.prepare("SELECT 1 FROM roster_history WHERE person_id=? AND json_valid(before_json) AND json_extract(before_json,'$[1]')=? LIMIT 1");
        if(!priorName.get(old.id,primary))value.ambiguous=true;
      }
    }
    seen.set(key,value);
    return value;
  }
  function resolve(label,segment) {
    const raw=segment?.speaker;
    if(!label||!raw)return null;
    const want=identify(label),actual=identify(raw);
    if(want.ambiguous||actual.ambiguous||want.id&&actual.id&&want.id!==actual.id)return null;

    if(!speakerMatch(label,segment))return null;
    if(String(label).trim()!==raw.trim()&&labels.get(normalize(nameOf(raw)||raw))?.size>1)return null;
    return {reported:label,actual:raw,primary:nameOf(raw)||raw,personId:actual.id||want.id||null};
  }
  const match=(label,segment)=>Boolean(resolve(label,segment));
  match.resolve=resolve;
  return match;
}

export const speakerWarning="发言人归属或引用已变化，请重新对照姓名、发言与原件。";
const dirty="INSERT INTO meta(key,value) VALUES('speaker_rollup_dirty','1') ON CONFLICT(key) DO UPDATE SET value='1';";

export function holdOffLabelBindings(db){
  const rows=db.prepare(`SELECT rowid AS id,session_id,reported,actual FROM speaker_bindings
    WHERE held=0 AND reported<>actual ORDER BY session_id`).all();
  const read=db.prepare("SELECT original_text FROM sessions WHERE id=?");
  const hold=db.prepare("UPDATE speaker_bindings SET held=1 WHERE rowid=? AND held=0");
  let sid,match,segments;
  for(const row of rows){
    if(row.session_id!==sid){
      sid=row.session_id;
      const parsed=parseTranscript(read.get(sid)?.original_text||"").segments;
      segments=new Map(parsed.map(s=>[s.speaker,s]));
      match=speakerMatcher(db,sid,parsed);
    }
    if(!match(row.reported,segments.get(row.actual)))hold.run(row.id);
  }
}

export function installSpeakerContract(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS speaker_bindings(
    item_id TEXT NOT NULL, item_type TEXT NOT NULL, session_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK(purpose IN ('speech','event')), reported TEXT NOT NULL,
    actual TEXT NOT NULL, primary_label TEXT NOT NULL, person_id TEXT, held INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(item_id,purpose,actual)
  );
  CREATE INDEX IF NOT EXISTS speaker_bound_session ON speaker_bindings(session_id,actual);
  CREATE INDEX IF NOT EXISTS speaker_bound_person ON speaker_bindings(person_id);
  CREATE INDEX IF NOT EXISTS speaker_bound_report ON speaker_bindings(reported);
  CREATE INDEX IF NOT EXISTS speaker_bound_primary ON speaker_bindings(primary_label);
  CREATE INDEX IF NOT EXISTS speaker_bound_actual ON speaker_bindings(actual);
  CREATE TABLE IF NOT EXISTS speech_review_holds(
    id INTEGER PRIMARY KEY,item_id TEXT NOT NULL,session_id TEXT NOT NULL,speech_note TEXT NOT NULL,
    reason TEXT NOT NULL,held_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS speech_holds_by_session ON speech_review_holds(session_id,id);`);
  for(const table of ["facts","judgments"]){

    db.exec(`CREATE TRIGGER IF NOT EXISTS unbind_${table} AFTER UPDATE OF speaker,content,timepoint,review_note,speech_note ON ${table}
      WHEN OLD.speaker IS NOT NEW.speaker OR OLD.content IS NOT NEW.content OR OLD.timepoint IS NOT NEW.timepoint
        OR OLD.review_note IS NOT NEW.review_note OR OLD.speech_note IS NOT NEW.speech_note
      BEGIN
        DELETE FROM speaker_bindings WHERE item_id=OLD.id AND (
          OLD.speaker IS NOT NEW.speaker OR OLD.content IS NOT NEW.content OR OLD.timepoint IS NOT NEW.timepoint
          OR (purpose='speech' AND OLD.speech_note IS NOT NEW.speech_note)
          OR (purpose='event' AND OLD.review_note IS NOT NEW.review_note));
      END;
      CREATE TRIGGER IF NOT EXISTS unbind_removed_${table} AFTER DELETE ON ${table} BEGIN
        DELETE FROM speaker_bindings WHERE item_id=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS speaker_hold_${table} AFTER UPDATE OF held ON speaker_bindings
        WHEN NEW.item_type='${table}' AND OLD.held=0 AND NEW.held=1 BEGIN
        INSERT INTO speech_review_holds(item_id,session_id,speech_note,reason,held_at)
          SELECT id,session_id,speech_note,'${speakerWarning}',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM ${table}
            WHERE NEW.purpose='speech' AND id=NEW.item_id AND speech_note IS NOT NULL;
        UPDATE ${table} SET speech_note=NULL WHERE NEW.purpose='speech' AND id=NEW.item_id AND speech_note IS NOT NULL;
        UPDATE ${table} SET in_rollup=0, draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,
          legacy_review_note=CASE WHEN coalesce(legacy_review_note,'')='' THEN review_note
            WHEN legacy_review_note=review_note THEN legacy_review_note ELSE legacy_review_note||char(10)||review_note END,
          review_note='',review_warning='${speakerWarning}'
          WHERE NEW.purpose='event' AND id=NEW.item_id AND length(trim(review_note))>0;
        ${dirty}
      END;`);
  }
  const label=name=>"(reported="+name+" OR actual="+name+" OR primary_label="+name+")";
  const bound=label=>"EXISTS(SELECT 1 FROM speaker_owners WHERE session_id=speaker_bindings.session_id AND label="+
    label+" AND person_id=speaker_bindings.person_id AND person_id IS NOT NULL)";
  const guard=expr=>"UPDATE speaker_bindings SET held=1 WHERE held=0 AND ("+expr+");";
  for(const [table,fields,test] of [
    ["speaker_owners",["session_id","person_id","label"],(r,op)=>
      "session_id="+r+".session_id AND (reported="+r+".label OR actual="+r+".label)"+
      (op==="INSERT"?" AND ("+r+".person_id IS NULL OR person_id IS NOT "+r+".person_id)":"")],
    ["session_people",["session_id","person_id"],r=>r==="OLD"?
      "session_id=OLD.session_id AND person_id=OLD.person_id":"0"],
    ["person_aliases",["alias","person_id"],(r,op)=>label(r+".alias")+
      (op==="INSERT"?" AND person_id IS NOT "+r+".person_id":"")],
    ["people",["name","id"],r=>label(r+".name")+" AND NOT ("+bound("reported")+" AND "+bound("actual")+")"]
  ]){
    for(const op of ["INSERT","UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const when=op==="UPDATE"?"WHEN "+fields.map(f=>"OLD."+f+" IS NOT NEW."+f).join(" OR "):"";
      const clauses=refs.map(r=>test(r,op)).filter(x=>x!=="0");
      if(clauses.length)db.exec(`CREATE TRIGGER IF NOT EXISTS speaker_guard_${table}_${op} AFTER ${op} ON ${table}
        ${when} BEGIN ${guard(clauses.join(" OR "))} END;`);
    }
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS speaker_guard_source AFTER UPDATE OF original_text ON sessions
    WHEN OLD.original_text IS NOT NEW.original_text BEGIN ${guard("session_id=NEW.id")} END;`);
}

export function bindSpeaker(db,table,row,purpose,anchors,match) {
  const seen=new Set();
  for(const seg of anchors){
    if(seen.has(seg.speaker))continue;
    const binding=match.resolve(row.speaker||seg.speaker,seg);
    if(!binding)continue;
    seen.add(seg.speaker);
    db.prepare(`INSERT OR REPLACE INTO speaker_bindings(item_id,item_type,session_id,purpose,reported,actual,primary_label,person_id)
      VALUES(?,?,?,?,?,?,?,?)`).run(row.id,table,row.session_id,purpose,binding.reported,binding.actual,binding.primary,binding.personId);
  }
}
