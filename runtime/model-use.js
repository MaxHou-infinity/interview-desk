import {createHash,randomUUID} from "node:crypto";
import {nowIso,openDb,workspaceId} from "./db.js";
import {parseTranscript} from "./transcript.js";
import {parseBasedOn} from "./provenance.js";
import {recordOrigin} from "./event-record.js";

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const error=(message,status=409,error="model_use_changed")=>({ok:false,error,message,status});
export const restrictedModelInput=()=>error("本场或同文访谈已设为仅限本地使用。请先核对允许的用途。",409,"model_restricted");
export function installModelUse(db){
  db.exec(`CREATE TABLE IF NOT EXISTS model_use_rules (
    session_id TEXT PRIMARY KEY, restricted INTEGER NOT NULL CHECK(restricted IN (0,1)),
    source_key TEXT, revision TEXT NOT NULL, changed_at TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS model_use_revision AFTER UPDATE OF restricted,source_key ON model_use_rules
    WHEN NEW.revision=OLD.revision AND (NEW.restricted IS NOT OLD.restricted OR NEW.source_key IS NOT OLD.source_key)
    BEGIN UPDATE model_use_rules SET revision=lower(hex(randomblob(16))) WHERE session_id=NEW.session_id; END;
  CREATE TABLE IF NOT EXISTS analysis_model_sources (
    analysis_id TEXT PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE,
    sources_json TEXT NOT NULL
  );`);
}

function sourceKey(text){
  const spoken=parseTranscript(text).segments.map(s=>s.text).join("");
  const body=(spoken||text||"").normalize("NFKC").replace(/[\s\p{Cf}]/gu,"");
  return body?digest(body):null;
}
const cachedKeys=new WeakMap();
function indexSources(db){
  const prior=cachedKeys.get(db),index=new Map(),changed=[];
  for(const s of db.prepare(`SELECT s.id,s.title,s.date,v.transcript
    FROM sessions s LEFT JOIN source_revisions v ON v.session_id=s.id`).iterate()){
    const old=prior?.get(s.id);
    if(old && old.transcript===s.transcript)s.key=old.key;
    else changed.push(s.id);
    index.set(s.id,s);
  }
  if(changed.length){
    const rows=db.prepare("SELECT id,original_text FROM sessions WHERE id IN (SELECT value FROM json_each(?))");
    for(const s of rows.iterate(JSON.stringify(changed)))index.get(s.id).key=sourceKey(s.original_text);
    cachedKeys.set(db,new Map([...index].map(([id,s])=>[id,{transcript:s.transcript,key:s.key}])));
  }
  return index;
}

export function modelUse(db=openDb()){
  const rules=db.prepare("SELECT * FROM model_use_rules ORDER BY session_id").all();
  const active=rules.filter(r=>r.restricted);
  const policyStamp=[workspaceId(db),rules.map(r=>[r.session_id,r.restricted,r.source_key,r.revision])];
  let index,policy;
  const sessions=()=>index??=indexSources(db);
  const blocked=new Set(),keys=new Set();
  for(const r of active){
    blocked.add(r.session_id);
    if(r.source_key)keys.add(r.source_key);
    const key=sessions().get(r.session_id)?.key;
    if(key)keys.add(key);
  }
  let blockedSessions=0;
  if(active.length)for(const s of sessions().values()){
    if(keys.has(s.key))blocked.add(s.id);
    if(blocked.has(s.id)){
      blockedSessions++;
      policyStamp.push([s.id,s.transcript,s.key]);
    }
  }
  const revision=digest(policyStamp);
  const filter=row=>{
    if(!policy)policy=dependencies(db,blocked,keys,row?[row.id]:[]);

    else if(row&&!policy.covers(row.id))policy=dependencies(db,blocked,keys,null);
    return policy;
  };
  return {
    revision,blockedSessions,
    allowsSession:id=>!blocked.has(id),
    allows:row=>!active.length||filter(row).allows(row),
    allowsCorrections:id=>!active.length||filter().allowsCorrections(id),
    status(id){
      const session=sessions().get(id);
      if(!session)return error("未找到访谈。",404,"not_found");
      const matches=active.filter(r=>r.session_id===id || session.key &&
        (session.key===r.source_key || session.key===sessions().get(r.session_id)?.key));
      const localOnly=matches.some(r=>r.session_id===id);
      const sources=matches.map(r=>{
        const owner=sessions().get(r.session_id);
        return {sessionId:r.session_id,title:owner?.title??"原访谈已永久移除",date:owner?.date??null,removed:!owner};
      });
      const originalKey=matches.find(r=>r.session_id===id)?.source_key;
      const group=[...sessions().values()].filter(s=>s.id===id || s.key && (s.key===session.key || s.key===originalKey));
      const version=digest([revision,session,group.map(s=>[s.id,s.transcript]).sort(),sources]);
      return {ok:true,sessionId:id,localOnly,blocked:blocked.has(id),fromCopy:matches.some(r=>r.session_id!==id),
        groupCount:group.length,sources,canRelease:localOnly,canRestrict:!blocked.has(id),version};
    }
  };
}

export function getModelUse(sessionId){
  const db=openDb(),nested=db.isTransaction;
  if(!nested)db.exec("BEGIN");
  try{return modelUse(db).status(sessionId);}
  finally{if(!nested)db.exec("ROLLBACK");}
}

export function setModelUse({sessionId,localOnly,version}={}){
  if(typeof sessionId!=="string"||typeof localOnly!=="boolean"||typeof version!=="string")
    return error("请核对访谈和用途。",400,"invalid_model_use");
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try{
    const before=modelUse(db).status(sessionId);
    if(!before.ok)return before;
    if(version!==before.version)return error("访谈或用途已变化，请重新核对。");
    if(localOnly?!before.canRestrict:!before.canRelease)
      return error("请在实际设置限制的原访谈中核对。",409,"model_use_owner");
    const key=localOnly?sourceKey(db.prepare("SELECT original_text FROM sessions WHERE id=?").get(sessionId).original_text):null;
    db.prepare(`INSERT INTO model_use_rules(session_id,restricted,source_key,revision,changed_at) VALUES(?,?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET restricted=excluded.restricted,source_key=excluded.source_key,
        revision=excluded.revision,changed_at=excluded.changed_at`).run(sessionId,Number(localOnly),key,randomUUID(),nowIso());
    const result=modelUse(db).status(sessionId);
    db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

const unknown="unknown";
const report=id=>"report:"+id;
const evidence=id=>"item:"+id;
const session=id=>"session:"+id;
const proof=id=>"proof:"+id;
function dependencies(db,blocked,keys,roots){

  const required=db.isTransaction&&roots?new Set(roots.map(String)):null;
  let pending=required?[...required]:[];
  const need=id=>{
    if(required&&!required.has(id)){
      required.add(id);
      pending.push(id);
    }
  };
  function *inputRows(){
    const tables=["facts","judgments"];
    const sql="SELECT id,session_id,analysis_id,origin,based_on,source_key,event_record FROM ";

    let all=!required;
    if(!all)for(const table of tables){
      for(const {id} of db.prepare(`SELECT id FROM ${table} WHERE in_rollup=1 OR origin='clarification'
          OR event_record IS NOT NULL OR source_key IS NOT NULL OR typeof(id)<>'text'`).iterate()){
        if(typeof id!=="string"||id.includes("\uFFFD")){all=true;break;}
        need(id);
      }
      if(all)break;
    }
    if(all){
      for(const table of tables)yield* db.prepare(sql+table).iterate();
      return;
    }

    const queries=tables.map(t=>db.prepare(sql+t+" WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid"));
    while(pending.length){
      const ids=JSON.stringify(pending);
      pending=[];
      for(const q of queries)yield* q.iterate(ids);
    }
  }
  const inputs=new Map(),bySession=new Map(),known=new Set(),corrections=new Map();
  const liveCorrections=new Set(db.prepare("SELECT fact_id FROM clarifications WHERE status='clarified' AND category='business' AND fact_id IS NOT NULL")
    .all().map(r=>r.fact_id));
  const add=(map,id,value)=>{
    if(!map.has(id))map.set(id,new Set());
    map.get(id).add(value);
  };
  const edge=(node,parent)=>{
    if(parent.startsWith("item:"))need(parent.slice(5));
    add(inputs,node,parent);
  };
  const invalid=new Set([unknown]);
  for(const id of blocked)invalid.add(session(id));
  for(const a of db.prepare(`SELECT a.id,a.session_id,a.status,m.prior_refs,m.context_mode,m.correction_stamp,x.sources_json
      FROM analyses a LEFT JOIN analysis_materials m ON m.analysis_id=a.id
      LEFT JOIN analysis_model_sources x ON x.analysis_id=a.id WHERE a.status<>'failed'`).iterate()){
    const node=report(a.id);
    known.add(node);
    edge(node,session(a.session_id));
    if(["committed","superseded"].includes(a.status))add(bySession,a.session_id,node);

    if(!a.context_mode || !["solo","reviewed"].includes(a.context_mode)){
      edge(node,unknown);
      continue;
    }
    try{
      const refs=JSON.parse(a.prior_refs);
      if(!Array.isArray(refs)||a.context_mode==="solo"&&refs.length)edge(node,unknown);
      else for(const row of refs){
        if(!Array.isArray(row)||![2,3].includes(row.length)||typeof row[0]!=="string"||typeof row[1]!=="string")
          edge(node,unknown);
        else edge(node,evidence(row[0]));
      }
      if(a.sources_json!=null){
        const saved=JSON.parse(a.sources_json);
        if(saved.uncertain!==false||!Array.isArray(saved.sessions)||!saved.sessions.length)edge(node,unknown);
        for(const [id,key] of saved.sessions){
          if(typeof id!=="string" || !id)edge(node,unknown);
          else edge(node,session(id));
          if(key&&keys.has(key))edge(node,unknown);
        }
      }else if(a.correction_stamp)edge(node,unknown);
    }catch{edge(node,unknown);}
  }
  const links=db.prepare(`SELECT a_id,b_id,clarification_fact_id FROM fact_links
      WHERE status='resolved' AND clarification_fact_id IS NOT NULL`).all();
  for(const r of links){need(String(r.a_id));need(String(r.b_id));}

  for(const r of inputRows()){
    const node=evidence(r.id);
    known.add(node);
    edge(node,session(r.session_id));
    if(r.analysis_id)edge(node,report(r.analysis_id));
    else if(r.origin==="clarification"){
      if(liveCorrections.has(r.id))add(corrections,r.session_id,node);
      for(const source of bySession.get(r.session_id)||[])edge(node,source);
    }else edge(node,unknown);
    for(const id of parseBasedOn(r.based_on))edge(node,evidence(id));
    for(const key of [r.event_record&&recordOrigin(r),r.source_key])if(key){
      edge(node,proof(key));
      edge(proof(key),session(r.session_id));
    }
  }
  for(const r of links){
    const node=evidence(r.clarification_fact_id);
    edge(node,evidence(r.a_id));edge(node,evidence(r.b_id));
  }

  const downstream=new Map();
  for(const [child,parents] of inputs){
    for(const parent of parents){
      if((parent.startsWith("item:")||parent.startsWith("report:"))&&!known.has(parent))invalid.add(parent);
      add(downstream,parent,child);
    }
  }
  for(const node of invalid)for(const child of downstream.get(node)||[])invalid.add(child);
  const correctionInputs=id=>[...bySession.get(id)||[],...corrections.get(id)||[]];
  return {
    covers:id=>!required||required.has(String(id)),
    allows:r=>known.has(evidence(r.id))&&!invalid.has(evidence(r.id))&&!blocked.has(r.session_id),
    allowsCorrections:id=>!blocked.has(id)&&!correctionInputs(id).some(k=>invalid.has(k)),
    collect(id,refs,replace){
      const nodes=new Set([session(id),...refs.map(([key])=>evidence(key)),...(replace?correctionInputs(id):[])]);
      const origins=new Set();
      let uncertain=false;
      for(const node of nodes){
        if(node.startsWith("session:"))origins.add(node.slice(8));
        else if(invalid.has(node)||!inputs.has(node))uncertain=true;
        for(const parent of inputs.get(node)||[])nodes.add(parent);
      }
      return {origins,uncertain};
    }
  };
}

export function captureModelSources(db,analysisId,input,replace){
  const id=input.s.id;
  const {origins,uncertain}=input.included.length||replace?
    dependencies(db,new Set(),new Set(),input.included.map(([key])=>key)).collect(id,input.included,replace):{origins:new Set([id]),uncertain:false};
  let index;
  const sessions=[...origins].map(sid=>[sid,sid===id?sourceKey(input.s.original_text):(index??=indexSources(db)).get(sid)?.key||null]);
  db.prepare("INSERT INTO analysis_model_sources(analysis_id,sources_json) VALUES(?,?)")
    .run(analysisId,JSON.stringify({sessions,uncertain}));
}
