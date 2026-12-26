import { createHash } from "node:crypto";
import { openDb } from "./db.js";
import { isSelfLabel, SELF_PRIMARY, splitLabelParts } from "./people.js";
import { parseTranscript } from "./transcript.js";

const exercises = new Set(["one", "space", "follow"]);
const results = new Set(["tried", "missed", "unsure"]);
const hash = value => createHash("sha256").update(value).digest("hex");
const bad = message => ({ok:false, error:"invalid_practice", message});
const usable = "archived_at IS NULL AND temporary_view=0 AND original_text IS NOT NULL AND original_text<>''";
const ref = row => ({id:row.id, date:row.date, title:row.title});
const dated = row => /^\d{4}-\d\d-\d\d$/.test(row.date) &&
  Number.isFinite(Date.parse(row.date)) && new Date(row.date).toISOString().slice(0,10) === row.date;
const retained = row => row.in_rollup === 1 || row.status === "imported";
const legacyVersion=(row,name)=>hash(JSON.stringify([row.id,row.date,row.fingerprint,name]));

const version=(row,name)=>row.edition?
  hash(JSON.stringify(["coach-v2",legacyVersion(row,name),row.edition])):legacyVersion(row,name);
const speakerKey=(row,name)=>legacyVersion(row,name).slice(0,20);
const edition="(SELECT edition FROM practice_editions e WHERE e.session_id=sessions.id) AS edition";
const pairVersion=(sourceHash,edition)=>hash(JSON.stringify(["v1",sourceHash,edition||null]));

export function installCoach(db){

  db.exec(`CREATE TABLE IF NOT EXISTS coach_history(
    id INTEGER PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    exercise TEXT NOT NULL,source_hash TEXT NOT NULL,check_hash TEXT,result TEXT,saved_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS coach_history_session ON coach_history(session_id,id);
  CREATE TRIGGER IF NOT EXISTS coach_history_copy BEFORE UPDATE OF source_hash,exercise,result,updated_at ON coach_practice
    WHEN OLD.updated_at IS NOT NEW.updated_at OR OLD.source_hash IS NOT NEW.source_hash OR OLD.exercise IS NOT NEW.exercise
      OR OLD.result IS NOT NEW.result BEGIN
    INSERT INTO coach_history(session_id,exercise,source_hash,check_hash,result,saved_at)
      VALUES(OLD.session_id,OLD.exercise,OLD.source_hash,OLD.check_hash,OLD.result,OLD.updated_at);
  END;`);

  const primary=[...SELF_PRIMARY].filter(n=>n!=="你");
  const contains=(column)=>primary.map(n=>"instr("+column+",'"+n+"')>0").join(" OR ");

  const whitespace="char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)";
  const selfLabel=column=>`EXISTS (SELECT 1 FROM (
    SELECT trim(replace(replace(${column},'（','('),'）',')'),${whitespace}) AS raw
  ) WHERE raw IN ('${[...SELF_PRIMARY].join("','")}') OR (instr(raw,'(')>0 AND (
    trim(substr(raw,1,instr(raw,'(')-1),${whitespace}) IN ('${[...SELF_PRIMARY].join("','")}')
    OR ${[...SELF_PRIMARY].map(n=>"trim(substr(raw,instr(raw,'(')+1),"+whitespace+") GLOB ('"+n+"[)、，,;；/'||"+whitespace+"||']*')").join(" OR ")}
  )))`;
  for(const [table,fields] of [["people",["name","id"]],["person_aliases",["alias","person_id"]],
    ["speaker_owners",["label","session_id","person_id"]]]){
    const specific=table==="speaker_owners";
    for(const op of ["INSERT","UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const changed=op==="UPDATE"?fields.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR "):"1";
      const affected=refs.map(r=>specific?selfLabel(r+".label"):
        r+"."+fields[0]+" IN ('"+primary.join("','")+"')").join(" OR ");
      const scope=specific?"id IN ("+refs.map(r=>r+".session_id").join(",")+")":contains("original_text");
      db.exec(`CREATE TRIGGER IF NOT EXISTS coach_${table}_${op} AFTER ${op} ON ${table}
        WHEN (${changed}) AND (${affected}) BEGIN
          INSERT INTO practice_editions(session_id,edition)
            SELECT id,lower(hex(randomblob(16))) FROM sessions WHERE ${scope}
            ON CONFLICT(session_id) DO UPDATE SET edition=excluded.edition;
        END;`);
    }
  }
}

function personalLabel(label) {
  const primary = name => name !== "你" && SELF_PRIMARY.has(name);
  if (primary(label)) return true;
  const [name,alias] = splitLabelParts(label);
  return primary(name) && (primary(alias) || ["访谈人","访谈者","主持人","HR","HRBP"].includes(alias));
}
export function coachOwnerConflict(db,sessionId=null) {
  const labels=JSON.stringify([...SELF_PRIMARY].filter(n=>n!=="你"));
  const global=db.prepare("SELECT COUNT(*) n FROM (SELECT id FROM people WHERE name IN (SELECT value FROM json_each(?)) "+
    "UNION SELECT person_id FROM person_aliases WHERE alias IN (SELECT value FROM json_each(?)))").get(labels,labels).n>1;
  const held=new Set();
  const owners="SELECT session_id,label FROM speaker_owners";
  const rows=sessionId===null?db.prepare(owners).iterate():db.prepare(owners+" WHERE session_id=?").iterate(sessionId);
  for(const row of rows){
    if(isSelfLabel(row.label))held.add(row.session_id);
  }
  return id=>global||held.has(id);
}
const source = (db, id) => {
  const row = db.prepare("SELECT id,title,date,in_rollup,status,original_text,"+edition+" FROM sessions WHERE id=? AND "+usable).get(id);
  if (!row) return null;
  row.fingerprint = hash(row.original_text);
  return row;
};

export function conversationTurns(segments) {
  const turns = [];
  for (const seg of segments) {
    const last = turns.at(-1);
    if (seg.speaker && last?.speaker === seg.speaker) last.text += "\n"+seg.text;
    else turns.push({speaker:seg.speaker, text:seg.text, index:seg.index, timecode:seg.timecode});
  }
  return turns.map(t=>({...t,
    marks:(t.text.match(/[?？]+/gu) || []).length,
    chars:t.text.replace(/\s/gu,"").length
  }));
}

export function measureConversation(turns, speaker) {
  const own = [], questions = [], multiple = [], after = [], again = [];
  let chars=0, total=0;
  turns.forEach((t,i)=>{
    total+=t.chars;
    if (!speaker || t.speaker!==speaker) return;
    own.push(i);
    chars+=t.chars;
    if (!t.marks) return;
    questions.push(i);
    if (t.marks>1) multiple.push(i);
    if (turns[i+1]?.speaker && turns[i+2]?.speaker===speaker) {
      after.push(i);
      if (turns[i+2].marks) again.push(i);
    }
  });
  return {
    stats:{own:own.length, turns:turns.length, questions:questions.length, multiple:multiple.length,
      chars, total, after:after.length, again:again.length},

    targets:{
      one:multiple.length ? multiple : questions,
      space:own.sort((a,b)=>turns[b].chars-turns[a].chars),
      follow:after
    }
  };
}

const turnCache = new Map();
function readTurns(row) {
  const hit = turnCache.get(row.fingerprint);
  if (hit) return hit;
  const parsed = parseTranscript(row.original_text);
  const turns = conversationTurns(parsed.segments);
  const names = parsed.speakers.filter(p=>p.aliases.length && p.name).map(p=>p.name);

  const transcript = hash(turns.map(t=>t.text).join("").normalize("NFKC").replace(/[\s\p{Cf}]/gu,""));
  const value = {names,turns,transcript,warnings:parsed.warnings};
  if (row.original_text.length <= 100000) {
    if (turnCache.size >= 16) turnCache.delete(turnCache.keys().next().value);
    turnCache.set(row.fingerprint,value);
  }
  return value;
}

function inspect(row, practice, speaker,conflict=false) {
  const {names,turns,transcript,warnings}=readTurns(row);
  const known = names.filter(isSelfLabel);
  const disputed=conflict||known.length>1;
  const validPlan = practice && exercises.has(practice.exercise) && names.includes(practice.speaker)
    && !(disputed&&isSelfLabel(practice.speaker))
    && practice.source_hash===version(row,practice.speaker);
  const personal = !conflict && known.length===1 && personalLabel(known[0]) ? known[0] : "";
  const assumed = validPlan ? practice.speaker : personal;
  const selected = speaker ? names.find(n=>speakerKey(row,n)===speaker) : assumed;
  const identityBlocked=disputed && (!selected||isSelfLabel(selected)||isSelfLabel(practice?.speaker));
  return {row, identityBlocked, crossIdentity:!!personal && selected===personal, practice:validPlan ? practice : null, assumed, selected, transcript, turns, names,
    warnings:disputed ? [...warnings,"本人标签归属需核对，已暂停跨场对照和自评"] : warnings,
    ...measureConversation(turns,selected)};
}

const ready = entry => entry && entry.selected && entry.names.length>=2;
const comparable = entry => ready(entry) && dated(entry.row) && retained(entry.row) && entry.crossIdentity && entry.selected===entry.assumed;
const profile = entry => ({...ref(entry.row),speaker:entry.selected,sourceHash:version(entry.row,entry.selected),stats:entry.stats});
const stored = (db,id) => db.prepare("SELECT * FROM coach_practice WHERE session_id=?").get(id);

function summary(entry,plan) {
  const {row,selected,crossIdentity,practice,stats,transcript}=entry;
  const eligible=Boolean(comparable(entry)&&!row.archived_at&&!row.temporary_view);
  return {id:row.id,date:row.date,eligible,reason:eligible?null:!crossIdentity?"identity":"other",
    transcriptKey:transcript,stats,selected,sourceHash:version(row,selected),
    practiceVersion:pairVersion(legacyVersion(row,selected),row.edition),
    exercise:practice?.exercise||null,held:Boolean(plan?.session_id&&!practice)};
}

export function coachSummary(row,plan,identityConflict=false){
  const source={...row,original_text:row.original_text||"",fingerprint:hash(row.original_text||"")};
  return summary(inspect(source,plan,undefined,identityConflict),plan);
}

export function validCoachCheck(plan,target,start){
  return Boolean(start?.eligible&&target?.eligible&&start.exercise&&plan?.exercise===start.exercise&&
    plan.session_id===start.id&&plan.speaker===start.selected&&plan.source_hash===start.sourceHash&&
    plan.check_session===target.id&&plan.check_speaker===target.selected&&plan.check_hash===target.sourceHash&&
    results.has(plan.result)&&target.date>start.date&&target.id!==start.id&&target.transcriptKey!==start.transcriptKey);
}

function checked(db, plan,start,conflict) {
  if (!plan?.check_session || !results.has(plan.result)) return null;
  const target = source(db,plan.check_session);
  if (!target) return null;
  const actual=coachSummary(target,stored(db,target.id),conflict(target.id));
  if(!validCoachCheck(plan,actual,summary(start,plan)))return null;
  return {...ref(target),result:plan.result,speaker:plan.check_speaker};
}

function otherOwner(db,entry,conflict) {
  if (entry.selected === entry.assumed) return null;
  if (entry.practice) return entry.practice.speaker;
  const links = db.prepare("SELECT * FROM coach_practice WHERE check_session=?").all(entry.row.id);
  for (const link of links) {
    if (link.check_speaker===entry.selected) continue;
    const start=source(db,link.session_id);
    const previous=start && inspect(start,link,undefined,conflict(start.id));
    if (previous?.practice && checked(db,link,previous,conflict)) return link.check_speaker;
  }
  return null;
}

export function getCoach(input={}) {
  const db=openDb();
  if(db.isTransaction)return readCoach(db,input);
  db.exec("BEGIN");
  try{return readCoach(db,input);}
  finally{db.exec("ROLLBACK");}
}

function readCoach(db,{sessionId,speaker}) {
  const sessions = db.prepare("SELECT id,date,title FROM sessions WHERE "+usable+" ORDER BY date DESC,created_at DESC,id DESC").all();
  const current = source(db,sessionId || sessions[0]?.id || "");
  if (!current) return {ok:true,sessions,current:null,pastReflections:[]};
  const plan = stored(db,current.id);
  const conflict=coachOwnerConflict(db);
  const entry = inspect(current,plan,speaker,conflict(current.id));
  const selection = entry.names.map(name=>({name,key:speakerKey(current,name)}));
  const lockedTo = otherOwner(db,entry,conflict);
  const data = {ok:true,sessions,pastReflections:[],current:{...ref(current),
    choices:selection, speaker:entry.selected || "", preview:entry.selected!==entry.assumed,
    lockedTo, crossIdentity:entry.crossIdentity,identityBlocked:entry.identityBlocked,
    revision:lockedTo ? null : plan?.updated_at || null, warnings:entry.warnings, ready:Boolean(ready(entry)),
    stalePlan:!!plan && !entry.practice, retained:retained(current), dated:dated(current),
    plan:entry.practice && !lockedTo ? {exercise:plan.exercise,speaker:plan.speaker,check:comparable(entry) ? checked(db,plan,entry,conflict) : null,
      checkedBefore:!!plan.result} : null
  },history:[], recentPractices:[], practiceToCheck:null, examined:0};
  if (!ready(entry)) return data;
  Object.assign(data.current,profile(entry),{targets:entry.targets,turns:entry.turns.map(t=>({
    ...t,text:t.text.length>420 ? t.text.slice(0,420)+"…" : t.text
  }))});
  if (!comparable(entry)) return data;
  data.current.practiceVersion=pairVersion(legacyVersion(current,entry.selected),current.edition);
  data.pastReflections=db.prepare("SELECT exercise,result,saved_at AS savedAt FROM coach_history "+
    "WHERE session_id=? AND result IS NOT NULL ORDER BY id DESC").all(current.id)
    .filter(x=>exercises.has(x.exercise)&&results.has(x.result)&&
      Number.isFinite(Date.parse(x.savedAt))&&new Date(x.savedAt).toISOString()===x.savedAt);

  const prior = db.prepare("SELECT id,title,date,status,in_rollup,original_text,exercise,speaker,source_hash,"+edition+" FROM sessions "+
    "LEFT JOIN coach_practice ON sessions.id=coach_practice.session_id WHERE "+usable+
    " AND (in_rollup=1 OR status='imported') AND date<? ORDER BY date DESC,created_at DESC,id DESC LIMIT 8").all(current.date);
  data.examined=prior.length;
  const seen = new Set([entry.transcript]);
  for (const row of prior) {
    row.fingerprint=hash(row.original_text);
    const previous=inspect(row,row,undefined,conflict(row.id));
    if (!comparable(previous) || seen.has(previous.transcript)) continue;
    seen.add(previous.transcript);
    data.history.push(profile(previous));
  }

  const past = db.prepare("SELECT id,title,date,status,in_rollup,original_text,p.*,"+edition+" FROM coach_practice p "+
    "JOIN sessions ON sessions.id=p.session_id WHERE "+usable+
    " AND (in_rollup=1 OR status='imported') AND date<? "+
    "ORDER BY CASE WHEN p.check_session=? THEN 0 ELSE 1 END,date DESC,created_at DESC,id DESC LIMIT 8")
    .all(current.date,current.id);
  const seenPlans=new Set([entry.transcript]);
  for (const row of past) {
    row.fingerprint=hash(row.original_text);
    const previous=inspect(row,row,undefined,conflict(row.id));
    if (!comparable(previous) || !previous.practice || seenPlans.has(previous.transcript)) continue;
    seenPlans.add(previous.transcript);
    const check=checked(db,row,previous,conflict);
    data.recentPractices.push({...ref(row),exercise:row.exercise,check});
    if (!data.practiceToCheck && (!check || check.id===current.id))
      data.practiceToCheck={...profile(previous),exercise:row.exercise,revision:row.updated_at,result:check?.result || null};
  }
  data.recentPractices.sort((a,b)=>b.date.localeCompare(a.date));
  return data;
}

function save(db, body) {
  const {mode,sessionId,sourceHash,speaker,exercise,revision}=body;
  if (!["plan","reflect"].includes(mode) || !exercises.has(exercise) ||
      typeof sessionId!=="string" || typeof speaker!=="string" || !speaker)
    return bad("请选择本人的发言标签和一项练习。");
  const row=source(db,sessionId);
  if (!row || !retained(row) || !dated(row)) return bad("场次已退出或暂不可用。");
  const plan=stored(db,sessionId);
  const conflict=coachOwnerConflict(db);
  const entry=inspect(row,plan,speakerKey(row,speaker),conflict(row.id));
  if (entry.identityBlocked) return bad("本人标签归属需核对，仅可回看。");
  if (otherOwner(db,entry,conflict)) return bad("已有其他发言标签的练习或自评，仅可回看。");
  if (!ready(entry) || speaker!==entry.selected || sourceHash!==version(row,speaker) || revision!==(plan?.updated_at || null))
    return bad("发言标签、原文或练习已变化，请刷新后重新核对。");
  const stamp = new Date(Math.max(Date.now(),(Date.parse(plan?.updated_at) || 0)+1)).toISOString();
  if (mode==="plan") {
    if (entry.practice && (checked(db,plan,entry,conflict) || (plan.speaker===speaker && plan.exercise===exercise)))
      return bad("这项练习已保存。已有自评的练习请保留在原场次。");
    db.prepare("INSERT INTO coach_practice(session_id,speaker,exercise,source_hash,updated_at) VALUES(?,?,?,?,?) "+
      "ON CONFLICT(session_id) DO UPDATE SET speaker=excluded.speaker,exercise=excluded.exercise,"+
      "source_hash=excluded.source_hash,updated_at=excluded.updated_at,check_session=NULL,check_speaker=NULL,check_hash=NULL,result=NULL")
      .run(sessionId,speaker,exercise,sourceHash,stamp);
  } else {
    const {targetId,targetHash,targetSpeaker,result}=body;
    if (!entry.practice || plan.speaker!==speaker || plan.exercise!==exercise ||
      !results.has(result) || typeof targetId!=="string" || typeof targetSpeaker!=="string")
      return bad("请从原练习选择一项自评结果。");
    const target=source(db,targetId);
    const targetPlan=target && stored(db,target.id);
    const targetEntry=target && inspect(target,targetPlan,undefined,conflict(target.id));
    if (!comparable(entry) || !comparable(targetEntry) || targetSpeaker!==targetEntry.selected ||
       target.date<=row.date || targetEntry.transcript===entry.transcript || targetHash!==version(target,targetSpeaker))
      return bad("请选择日期更晚、内容不同且已识别本人发言的访谈。");
    const check=checked(db,plan,entry,conflict);
    if (check && check.id!==targetId) return bad("这项练习已在另一场完成自评。");
    db.prepare("UPDATE coach_practice SET check_session=?,check_speaker=?,check_hash=?,result=?,updated_at=? WHERE session_id=?")
      .run(targetId,targetSpeaker,targetHash,result,stamp,sessionId);
  }
  return {ok:true};
}

export function saveCoach(body) {
  if (!body || typeof body!=="object") return bad("无效的复盘请求。");
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const response=save(db,body);
    db.exec("COMMIT");
    return response;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function practiceVersion(db,id,sourceHash) {
  const edition=db.prepare("SELECT edition FROM practice_editions WHERE session_id=?").get(id)?.edition || null;
  return pairVersion(sourceHash,edition);
}
export function practiceConversation(db,id) {
  const row=source(db,id);
  if(!row)return null;
  const entry=inspect(row,stored(db,id),undefined,coachOwnerConflict(db,id)(id));
  if(!comparable(entry))return null;
  return {...profile(entry),sourceHash:legacyVersion(row,entry.selected),transcript:entry.transcript,turns:entry.turns,exercise:entry.practice?.exercise || null};
}
