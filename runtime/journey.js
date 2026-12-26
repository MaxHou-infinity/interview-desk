import {createHash,randomUUID} from "node:crypto";
import {openDb,workspaceId,nowIso} from "./db.js";
import {buildLabelResolver} from "./rollups.js";
import {isSelfLabel,CONFIRMED_LINK_ROLE} from "./people.js";
import {parseTranscript} from "./transcript.js";

const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const compact=s=>s.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"");
const sourceKey=lines=>sha(lines.map(s=>compact(s.text)).join(""));
const active="s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0";
const nonce="lower(hex(randomblob(16)))";
const mark=(kind,query)=>`INSERT INTO journey_marks(kind,key,revision)
  SELECT DISTINCT '${kind}',id,${nonce} FROM (${query}) WHERE id IS NOT NULL
  ON CONFLICT(kind,key) DO UPDATE SET revision=excluded.revision;`;
const scope=mark("scope","SELECT 'all' AS id");
const group=(query,includeOld=false)=>mark("source",`SELECT j.source_key AS id FROM journey_sources j
  JOIN sessions s ON s.id=j.session_id WHERE j.session_id IN (${query}) AND ((${active})
  ${includeOld?" OR (OLD.in_rollup=1 AND OLD.archived_at IS NULL AND OLD.temporary_view=0)":""})`);

export function bindJourneySource(db,id,text,revision=null){

  db.prepare("UPDATE journey_sources SET source_key=? WHERE session_id=? AND source_key IS NULL AND (? IS NULL OR revision=?)")
    .run(sourceKey(parseTranscript(text||"").segments),id,revision,revision);
}
const dirtySql=`SELECT s.id,s.original_text,j.revision FROM journey_sources j JOIN sessions s ON s.id=j.session_id
  WHERE j.source_key IS NULL AND ${active}`;
export function syncJourneySources(db){
  for(const row of db.prepare(dirtySql).all())bindJourneySource(db,row.id,row.original_text,row.revision);
}

export function installJourney(db){
  db.exec(`CREATE TABLE IF NOT EXISTS journey_versions(
      id TEXT NOT NULL,person_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
      body TEXT NOT NULL,clips TEXT NOT NULL,saved_at TEXT NOT NULL,PRIMARY KEY(id,revision)
    );
    CREATE INDEX IF NOT EXISTS journey_owner ON journey_versions(person_id,id,revision);
    CREATE TABLE IF NOT EXISTS journey_sources(
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE ON UPDATE CASCADE, source_key TEXT,revision TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS journey_text ON journey_sources(source_key,session_id);
    CREATE TABLE IF NOT EXISTS journey_marks(
      kind TEXT NOT NULL,key TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(kind,key)
    );`);

  const fields=["id","original_text","title","date","archived_at","temporary_view","in_rollup"];
  db.exec(`CREATE TRIGGER IF NOT EXISTS journey_new AFTER INSERT ON sessions BEGIN
      INSERT INTO journey_sources(session_id,revision) VALUES(NEW.id,${nonce})
        ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision,source_key=NULL;
      ${scope}
    END;
    CREATE TRIGGER IF NOT EXISTS journey_changed AFTER UPDATE OF ${fields.join(",")} ON sessions
      WHEN ${fields.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR ")} BEGIN
      ${group("SELECT NEW.id",true)}
      UPDATE journey_sources SET revision=${nonce},
        source_key=CASE WHEN OLD.original_text IS NOT NEW.original_text THEN NULL ELSE source_key END
        WHERE session_id=NEW.id;
      ${scope}
    END;
    CREATE TRIGGER IF NOT EXISTS journey_removed BEFORE DELETE ON sessions BEGIN
      ${group("SELECT OLD.id")}
      DELETE FROM journey_sources WHERE session_id=OLD.id;
      ${scope}
    END;`);
  for(const [table,fields] of [
    ["people",["id","name","employee_id","dept_l1","dept_l2","roster_active","from_roster"]],
    ["person_aliases",["alias","person_id"]],
    ["session_people",["person_id","session_id","role"]],
    ["speaker_owners",["session_id","label","person_id"]]
  ]){
    for(const op of ["INSERT","UPDATE","DELETE"]){
      const refs=op==="INSERT"?["NEW"]:op==="DELETE"?["OLD"]:["OLD","NEW"];
      const when=op==="UPDATE"?"WHEN "+fields.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR "):"";
      const targets=refs.map(ref=>{
        if(table==="people"||table==="person_aliases"){
          const key=ref+(table==="people"?".name":".alias");
          return "SELECT "+ref+(table==="people"?".id":".person_id")+" AS id UNION SELECT id FROM people WHERE name="+key+
            " UNION SELECT person_id AS id FROM person_aliases WHERE alias="+key;
        }
        return "SELECT "+ref+".session_id AS id";
      }).join(" UNION ");
      const affect=table==="people"||table==="person_aliases"?mark("person",targets):group(targets);
      db.exec(`CREATE TRIGGER IF NOT EXISTS journey_${table}_${op} AFTER ${op} ON ${table} ${when}
        BEGIN ${affect} END;`);
    }
  }
  if(!db.prepare("SELECT 1 FROM journey_marks WHERE kind='scope' AND key='all'").get()){
    db.exec(`INSERT INTO journey_sources(session_id,revision) SELECT id,${nonce} FROM sessions WHERE 1
      ON CONFLICT(session_id) DO NOTHING; ${scope}`);
  }
  syncJourneySources(db);
}

const PAGE=8;
const validId=id=>typeof id==="string"&&/^[\w-]{1,120}$/.test(id);
const validText=(s,n)=>typeof s==="string"&&s.length<=n&&!s.includes("\0");
const fail=(message,status=400,error="invalid_journey")=>({ok:false,status,error,message});
const stale=()=>fail("访谈、人员归属或情境卡已变动。请保留输入，重新核对。",409,"stale_journey");
const self=s=>isSelfLabel(s.replace(/访谈人/g,"访谈人"));
const words=s=>compact(s).toLowerCase();

function transaction(write,fn){
  const db=openDb();
  if(!write&&db.isTransaction)return fn(db);
  db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
  try{
    const result=fn(db);
    if(write&&result.ok)db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

function heading(db,id){
  const row=db.prepare(`SELECT p.id,p.name,p.employee_id AS number,p.dept_l1 AS dept,p.dept_l2 AS team,
    p.from_roster,p.roster_active,r.revision AS roster,
    (SELECT revision FROM journey_marks WHERE kind='person' AND key=p.id) AS changed,
    (SELECT revision FROM journey_marks WHERE kind='scope' AND key='all') AS scope,
    (SELECT max(rowid) FROM journey_versions WHERE person_id=p.id) AS latest
    FROM people p JOIN roster_revision r ON r.id=1 WHERE p.id=?`).get(id);
  if(!row||self(row.name))return null;
  const workspace=workspaceId(db),stamp=sha([workspace,row]);
  const {from_roster,roster_active,roster,scope,latest,changed,...person}=row;
  person.active=from_roster?Boolean(roster_active):null;
  const identity=sha([workspace,person,changed,from_roster,roster_active]);
  return {ok:true,workspaceId:workspace,person,stamp,identity};
}

const pendingKeys=new WeakMap();
function unsynced(db){
  const prior=pendingKeys.get(db),keys=new Map(),needed=[];
  for(const row of db.prepare(`SELECT j.session_id AS id,j.revision FROM journey_sources j JOIN sessions s ON s.id=j.session_id
    WHERE j.source_key IS NULL AND ${active}`).iterate()){
    const old=prior?.get(row.id);
    if(old?.revision===row.revision)keys.set(row.id,old);
    else{keys.set(row.id,{revision:row.revision});needed.push(row.id);}
  }
  if(needed.length){
    const q=db.prepare("SELECT id,original_text FROM sessions WHERE id IN (SELECT value FROM json_each(?))");
    for(const row of q.iterate(JSON.stringify(needed)))keys.get(row.id).key=sourceKey(parseTranscript(row.original_text||"").segments);
  }
  pendingKeys.set(db,keys);
  return keys;
}

function related(db,id){
  const pending=unsynced(db);
  const shared=new Set();
  const mine=db.prepare(`SELECT s.id,j.source_key FROM session_people p JOIN sessions s ON s.id=p.session_id
    JOIN journey_sources j ON j.session_id=s.id WHERE p.person_id=? AND ${active}`);
  for(const s of mine.iterate(id))shared.add(s.source_key||pending.get(s.id)?.key);
  if(!shared.size)return [];
  const ids=[];
  for(const [key,row] of pending)if(shared.has(row.key))ids.push(key);
  const sql=`SELECT j.session_id FROM journey_sources j WHERE j.source_key IN (SELECT value FROM json_each(?))`;
  for(const s of db.prepare(sql).iterate(JSON.stringify([...shared])))ids.push(s.session_id);
  const groups=new Map();
  for(const row of db.prepare(`SELECT key,revision FROM journey_marks WHERE kind='source'
    AND key IN (SELECT value FROM json_each(?))`).iterate(JSON.stringify([...shared])))groups.set(row.key,row.revision);
  const rows=db.prepare(`SELECT s.id,s.title,s.date,j.source_key,j.revision FROM sessions s
    JOIN journey_sources j ON j.session_id=s.id WHERE ${active} AND s.id IN (SELECT value FROM json_each(?))
    ORDER BY s.date DESC,s.created_at DESC,s.id`).all(JSON.stringify(ids));
  return rows.map(s=>{
    const key=s.source_key||pending.get(s.id)?.key;
    return {...s,key,epoch:groups.get(key),links:new Map(),turns:[]};
  });
}

function assign(db,sessions,id,exclusions){
  const selected=new Map(sessions.map(s=>[s.id,s]));
  const ids=JSON.stringify(Array.from(selected.keys()));
  const people=db.prepare("SELECT id,name FROM people").all();
  const aliases=db.prepare("SELECT person_id,alias FROM person_aliases").all();
  const owners=new Map(),mates=new Map();
  const known=new Set([...people.filter(p=>p.id===id).map(p=>p.name),...aliases.filter(a=>a.person_id===id).map(a=>a.alias)]);
  for(const row of db.prepare(`SELECT x.session_id,x.person_id,x.role,m.revision FROM session_people x
    LEFT JOIN journey_marks m ON m.kind='person' AND m.key=x.person_id
    WHERE x.session_id IN (SELECT value FROM json_each(?)) ORDER BY x.person_id,x.session_id`).iterate(ids)){
    const s=selected.get(row.session_id);
    s.links.set(row.person_id,row.role);
    if(!mates.has(s.key))mates.set(s.key,[]);
    mates.get(s.key).push([row.session_id,row.person_id,row.role,row.revision]);
  }
  for(const x of db.prepare("SELECT * FROM speaker_owners WHERE session_id IN (SELECT value FROM json_each(?))").iterate(ids)){
    if(!owners.has(x.session_id))owners.set(x.session_id,new Map());
    owners.get(x.session_id).set(x.label,x.person_id);
  }
  const resolver=buildLabelResolver(people,aliases,owners);
  const sources=new Map(),get=db.prepare("SELECT original_text FROM sessions WHERE id=?");
  for(const s of sessions){
    const lines=parseTranscript(get.get(s.id).original_text||"").segments;
    if(!sources.has(s.key))sources.set(s.key,{label:sha(mates.get(s.key)),copies:[]});
    const source=sources.get(s.key);
    source.copies.push(s);
    let offset=0;
    for(const [i,line] of lines.entries()){
      const label=line.speaker.trim(),text=compact(line.text),start=offset;
      offset+=text.length;
      const {person,via,ambiguous}=resolver.resolve(label,s.id);
      let owner=null;
      if(person&&s.links.has(person.id)&&["name","confirmed_alias","historical"].includes(via))owner=person.id;

      if(ambiguous&&resolver.shared(label)&&!owners.get(s.id)?.has(label)){
        const matches=people.filter(p=>p.name===label&&s.links.has(p.id));
        if(matches.length===1&&s.links.get(matches[0].id)===CONFIRMED_LINK_ROLE&&!aliases.some(a=>a.alias===label&&a.person_id!==matches[0].id))owner=matches[0].id;
      }
      if(self(label)||!text)owner=null;
      if(!owner&&s.links.has(id)&&known.has(label))exclusions.unresolved++;
      s.turns.push({line,i,start,end:offset,owner,claim:self(label)?"@self":owner||person?.id,
        text:text.toLowerCase(),conflict:false});
    }
  }
  return sources;
}

function conflicts(copies){
  for(let i=0;i<copies.length-1;i++)for(let j=i+1;j<copies.length;j++){
    const a=copies[i].turns,b=copies[j].turns;
    let x=0,y=0;
    while(x<a.length&&y<b.length){
      const left=a[x],right=b[y];
      if(left.start<right.end&&left.end>right.start&&left.claim&&right.claim&&left.claim!==right.claim)
        left.conflict=right.conflict=true;
      if(left.end<=right.end)x++;
      if(left.end>=right.end)y++;
    }
  }
}
function part(t){
  if(!t||t.conflict)return null;
  const {speaker,timecode,text}=t.line;
  return {speaker,timecode,text};
}
function clip(s,t,key){
  return {version:sha([key,t.i]),sourceKey:s.key,sessionId:s.id,title:s.title,date:s.date,segment:t.i,
    ...part(t),before:part(s.turns[t.i-1]),after:part(s.turns[t.i+1])};
}

function materials(db,id){
  const exclusions={conflict:0,duplicate:0,unresolved:0};
  const sessions=related(db,id),choices=[],list=[];
  if(sessions.length){
    const sources=assign(db,sessions,id,exclusions);
    for(const {copies,label} of sources.values()){
      conflicts(copies);
      let kept=false;
      for(const s of copies){
        const own=s.turns.filter(t=>t.owner===id);
        const available=own.filter(t=>!t.conflict);
        exclusions.conflict+=own.length-available.length;
        if(!available.length)continue;
        if(kept){exclusions.duplicate+=available.length;continue;}
        kept=true;
        const key=sha([id,s.id,s.revision,s.key,s.epoch,label]);
        list.push({id:s.id,title:s.title,date:s.date,count:available.length});
        for(const t of available)choices.push({row:clip(s,t,key),search:t.text});
      }
    }
  }
  return {exclusions,sessions:list,choices};
}

function latest(db,id){
  return db.prepare(`SELECT v.id,v.revision,v.saved_at AS savedAt,v.body,v.clips FROM journey_versions v
    JOIN (SELECT id,max(revision) AS revision FROM journey_versions WHERE person_id=? GROUP BY id)
    USING(id,revision) WHERE v.person_id=? ORDER BY v.rowid DESC`).all(id,id);
}
function read(db,head,material,{sessionId="",query="",offset=0}={}){
  const cards=[],rows=[],lookup=new Map(material.choices.map(x=>[x.row.version,x.row]));
  for(const {body,clips,...card} of latest(db,head.person.id)){
    const lines=JSON.parse(clips).map(v=>lookup.get(v));
    if(!lines.length||lines.some(v=>!v))cards.push({...card,paused:true});
    else cards.push({...card,paused:false,...JSON.parse(body),clips:lines});
  }
  const terms=query.trim().split(/\s+/u).map(words).filter(Boolean);
  let total=0;
  for(const {row,search} of material.choices){
    if(sessionId&&row.sessionId!==sessionId||!terms.every(word=>search.includes(word)))continue;
    if(total>=offset&&rows.length<PAGE)rows.push(row);
    total++;
  }
  return {...head,sessions:material.sessions,rows,total,offset,pageSize:PAGE,exclusions:material.exclusions,cards};
}

export function getJourney(personId){
  if(!validId(personId))return fail("请选择具体人员。");
  return transaction(false,db=>{
    const head=heading(db,personId);
    if(!head)return fail("找不到可用的人员档案。",404);
    return read(db,head,materials(db,personId));
  });
}

const lengths={title:100,choices:360,context:600,alternative:360,question:240};
function resume(db,b,head){
  if(!head||head.workspaceId!==b.workspaceId||head.identity!==b.identity||
    !Array.isArray(b.clips)||b.clips.length>2||new Set(b.clips).size!==b.clips.length||
    (b.id!=null&&!validId(b.id)))return stale();
  const material=materials(db,b.personId);
  if(Array.from(b.clips).some(v=>!material.choices.some(x=>x.row.version===v)))return stale();
  const current=read(db,head,material);
  if(b.id==null)return b.revision===0?current:stale();
  const stored=current.cards.find(c=>c.id===b.id);
  return stored&&!stored.paused&&b.revision===stored.revision?current:stale();
}

const ops={resume:["identity","clips","id","revision"],search:["query","offset","sessionId"],save:["id","revision","clips","checked",...Object.keys(lengths)],validate:[]};
function save(db,b,material){
  if(b.checked!==true)return fail("请先核对本人发言及上下文。");
  const existing=b.id!=null;
  if(existing&&!validId(b.id))return stale();
  const row=existing?db.prepare("SELECT person_id,revision FROM journey_versions WHERE id=? ORDER BY revision DESC LIMIT 1").get(b.id):null;
  if(existing&&row?.person_id!==b.personId||b.revision!==(row?.revision||0))return stale();
  if(!Array.isArray(b.clips)||b.clips.length<1||b.clips.length>2||new Set(b.clips).size!==b.clips.length)
    return fail("请选择一至两段不同的本人原话。");
  if(Array.from(b.clips).some(version=>!material.choices.some(x=>x.row.version===version)))return stale();
  const body={};
  for(const [key,n] of Object.entries(lengths)){
    const value=b[key]===undefined?"":b[key];
    if(!validText(value,n))return fail("请核对情境卡文本和长度。");
    body[key]=value.trim();
  }
  if(!compact(body.title)||!compact(body.question))return fail("请填写情境标题和下次核实问题。");
  db.prepare(`INSERT INTO journey_versions(id,person_id,revision,body,clips,saved_at)
    VALUES(?,?,?,?,?,?)`).run(b.id??randomUUID(),b.personId,b.revision+1,JSON.stringify(body),JSON.stringify(b.clips),nowIso());
}
export function changeJourney(b){
  if(!b||typeof b.op!=="string"||!Object.hasOwn(ops,b.op)||!validId(b.personId))return fail("请选择人员及操作。");
  const allowed=new Set(["op","personId","workspaceId",...(b.op==="resume"?[]:["stamp"]),...ops[b.op]]);
  if(Object.keys(b).some(k=>!allowed.has(k)))return fail("请核对本次请求。");
  if(b.op==="search"){
    const {sessionId="",query="",offset=0}=b;
    if(!validText(query,180)||query.trim().split(/\s+/u).length>10||!Number.isSafeInteger(offset)||offset<0||
      (sessionId!==""&&!validId(sessionId)))return fail("请检查场次和页码，每次最多检索 10 个词、180 字。");
  }
  const write=b.op==="save";
  return transaction(write,db=>{
    const head=heading(db,b.personId);
    if(b.op==="resume")return resume(db,b,head);
    if(!head||head.workspaceId!==b.workspaceId||head.stamp!==b.stamp)return stale();
    if(b.op==="validate")return {ok:true};
    if(write)syncJourneySources(db);
    const material=materials(db,b.personId);
    if(!write)return read(db,head,material,b);
    const error=save(db,b,material);
    return error||read(db,heading(db,b.personId),material);
  });
}
