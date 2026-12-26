import {createHash} from "node:crypto";
import {openDb,nowIso,workspaceId} from "./db.js";
import {buildLabelResolver,createRecordResolver,nameDerivedLink} from "./rollups.js";
import {isSelfLabel} from "./people.js";
import {assignmentCheck} from "./action-scope.js";
import {speakerOwners} from "./identity.js";
import {currentSpeakers} from "./speaker-assignment.js";
import {parseTranscript} from "./transcript.js";
import {primarySpeaker} from "./speaker-match.js";
import {sessionTarget} from "./search.js";

const sha=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stale=()=>({ok:false,status:409,message:"名册、原稿或发言归属已有变化。请刷新覆盖页后重新定位。"});
const valid=(days,group)=>[30,90,180,365].includes(days)&&["team","department"].includes(group);
const dated=d=>d&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const own=label=>isSelfLabel(String(label||"").replace(/访谈人/g,"访谈人"));

const indexes=new WeakMap();
function sourceReader(db,cacheable){
  const previous=cacheable?indexes.get(db):null,next=new Map();
  const read=db.prepare("SELECT original_text FROM sessions WHERE id=?");
  let size=0;
  function scan(s){
    const lines=parseTranscript(read.get(s.id)?.original_text||"").segments;
    const raw=new Map(),mixed=new Set();
    let body="",cost=1;
    const turns=lines.map(x=>{
      const label=x.speaker||"",start=body.length;
      if(raw.has(label)&&x.speakerRaw!==raw.get(label))mixed.add(label);
      raw.set(label,x.speakerRaw);
      const text=x.text.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"");
      body+=text;
      cost+=1+Math.ceil(label.length/40);
      return {start,end:body.length,segment:x.index,label,
        usable:/[\p{L}\p{N}]/u.test(text)&&(!x.timecode||x.seconds!==null)};
    });
    for(const t of turns)if(mixed.has(t.label))t.usable=false;
    return {turns,key:s.source_key||sha(body),revision:s.revision,cost};
  }
  return {
    at(s){
      const old=previous?.get(s.id);
      const profile=old&&s.revision&&old.revision===s.revision?old:scan(s);
      if(cacheable&&s.revision&&size+profile.cost<=350000){
        next.set(s.id,profile);size+=profile.cost;
      }
      return profile;
    },
    done(){if(cacheable)indexes.set(db,next);}
  };
}

function conflicting(turns){
  const sorted=turns.filter(t=>t.claim&&t.start<t.end).sort((a,b)=>a.start-b.start);
  function sweep(rows,from,to){
    let first,second;
    for(const t of rows){
      const other=t.claim===first?.claim?second:first;
      if(other&&to(other)>from(t))t.conflict=true;
      if(!first||to(t)>to(first)){
        if(first?.claim!==t.claim)second=first;
        first=t;
      }else if(t.claim!==first.claim&&(!second||to(t)>to(second)))second=t;
    }
  }
  sweep(sorted,t=>t.start,t=>t.end);
  sweep(sorted.reverse(),t=>-t.end,t=>-t.start);
}

function currentAssignments(db){
  const checked=assignmentCheck(db),perSession=new Map();
  let evidence;
  return (sid,p,label)=>{
    if(!checked(sid,p,label))return false;
    if(!evidence){
      evidence=new Set();
      for(const {payload_json} of db.prepare("SELECT payload_json FROM pending_confirmations WHERE type='speaker_assign' AND status='assign'").iterate()){
        let r;
        try{r=JSON.parse(payload_json);}catch{continue;}
        if(r?.basis&&r.assignmentStamp)evidence.add(sha([r.basis,r.confirmedPersonId,r.confirmedEmployeeId,r.label]));
      }
    }
    if(!perSession.has(sid))perSession.set(sid,currentSpeakers(db,{sessionId:sid}).filter(s=>!s.mixed));
    return perSession.get(sid).some(s=>s.label===label&&evidence.has(sha([s.basis,p.id,p.employee_id,label])));
  };
}

function signatureReader(db,people,aliases,resolver,owners,links,lookup){
  const signed=currentAssignments(db);
  const assign=createRecordResolver({links,confirmedOwner:signed},resolver);
  const claims=new Map(),byNumber=new Map();
  function add(label,id){
    if(!claims.has(label))claims.set(label,new Set());
    claims.get(label).add(id);
  }
  for(const p of people){
    add(p.name,p.id);
    if(p.from_roster&&p.roster_active&&p.employee_id){
      const n=p.employee_id.trim();
      if(n)byNumber.set(n,(byNumber.get(n)||0)+1);
    }
  }
  for(const a of aliases)add(a.alias,a.person_id);
  const prior=db.prepare("SELECT 1 FROM roster_history WHERE person_id=? AND json_valid(before_json) AND json_extract(before_json,'$[1]')=? LIMIT 1");
  return (s,label)=>{
    if(!label)return {};
    if(own(label))return {claim:"self"};
    const primary=primarySpeaker(label);
    const names=primary&&primary!==label?[label,primary]:[label];
    const possible=new Set(),bound=new Set();
    for(const n of names){
      for(const id of claims.get(n)||[])possible.add(id);
      const history=owners.get(s.id);
      if(history?.has(n)){
        bound.add(history.get(n));
        if(history.get(n))possible.add(history.get(n));
      }
    }
    let {person}=assign({speaker:label,session_id:s.id});
    if(!person&&primary&&primary!==label){
      const alt=assign({speaker:primary,session_id:s.id}).person;
      if(alt&&owners.get(s.id)?.get(primary)===alt.id&&signed(s.id,alt,primary))person=alt;
    }
    const id=person?.id;
    const explicit=id&&(!names.includes(person.name)||resolver.shared(person.name)||possible.size!==1)&&
      names.some(n=>owners.get(s.id)?.get(n)===id&&signed(s.id,person,n));
    const realName=person&&names.includes(person.name);
    const oldName=id&&!realName&&bound.has(id)&&prior.get(id,primary||label);

    const reliable=id&&primary&&!bound.has(null)&&bound.size<=1&&(!bound.size||bound.has(id))&&(
      explicit||possible.size===1&&!resolver.shared(person.name)&&(realName||oldName));
    const active=reliable&&lookup.has(id)&&byNumber.get(person.employee_id?.trim())===1;

    const named=possible.size===1&&!bound.has(null)&&resolver.resolve(label,s.id).person;
    const claim=(!reliable&&named&&names.includes(named.name))?named.id:reliable?id:null;
    return {claim:claim?"person:"+claim:"label:"+label,reason:reliable?"number":"owner",
      owner:active?id:null,review:[...possible].filter(pid=>s.members.has(pid))};
  };
}

function voices(db,scenes,links,lookup,people,aliases,resolver,owners,cacheable){
  const reader=sourceReader(db,cacheable),identify=signatureReader(db,people,aliases,resolver,owners,links,lookup);
  const groups=new Map();
  const selected=s=>s.inWindow&&s.members.size;
  for(const s of scenes){
    if(!selected(s))continue;
    const profile=reader.at(s);
    if(!groups.has(profile.key))groups.set(profile.key,[]);
    groups.get(profile.key).push({s,profile});
  }

  if(groups.size)for(const s of scenes){
    if(selected(s)||s.source_key&&!groups.has(s.source_key))continue;
    const profile=reader.at(s);
    groups.get(profile.key)?.push({s,profile});
  }
  reader.done();
  for(const [source,copies] of groups){
    const turns=[];
    for(const {s,profile} of copies){
      const identities=new Map();
      for(const t of profile.turns){
        if(!identities.has(t.label))identities.set(t.label,identify(s,t.label));
        turns.push({...t,...identities.get(t.label),s});
      }
    }
    if(copies.length>1)conflicting(turns);
    for(const {owner,review,conflict,usable,s,segment,reason} of turns){
      if(!selected(s))continue;
      const who=owner&&lookup.get(owner);
      if(!who||!usable||conflict||!s.members.has(owner)){
        for(const pid of review||[]){
          const member=lookup.get(pid);
          member.pending.add(s.id);
          member.reasons.add(conflict?"conflict":!usable?"source":reason);
        }
        continue;
      }
      who.sources.add(source);
      who.seen.add(s.id);
      const at=who.point;
      if(!at||at.date<s.date||at.date===s.date&&at.id<s.id)
        who.point={id:s.id,date:s.date,segment,revision:s.revision,source};
    }
  }
}

function totals(members){
  const counts={signed:0,linked:0,identity:0,none:0};
  for(const m of members)counts[m.voice]++;
  return counts;
}

function coverage(db,days,group,cacheable){
  const end=nowIso().slice(0,10),space=workspaceId(db);
  const start=new Date(Date.parse(end)-(days-1)*86400000).toISOString().slice(0,10);
  const people=db.prepare("SELECT id,name,employee_id,dept_l1,dept_l2,from_roster,roster_active FROM people").all();
  const aliases=db.prepare("SELECT person_id,alias FROM person_aliases").all(),owners=speakerOwners(db);
  const resolver=buildLabelResolver(people,aliases,owners);
  const groups=new Map(),lookup=new Map(),sessions=new Set();
  for(const p of people){
    if(!p.from_roster||!p.roster_active||isSelfLabel(p.name))continue;
    const labels=[p.dept_l1||"未分部门"];
    if(group==="team"&&p.dept_l2)labels.push(p.dept_l2);
    const key=JSON.stringify(labels);
    if(!groups.has(key))groups.set(key,{dept:labels.join(" / "),members:[],sessions:new Set()});
    const bucket=groups.get(key);
    const row={id:p.id,name:p.name,number:p.employee_id,shared:resolver.shared(p.name),count:0,last:null};
    bucket.members.push(row);
    lookup.set(p.id,{bucket,row,sources:new Set(),seen:new Set(),point:null,pending:new Set(),reasons:new Set()});
  }
  const scenes=new Map();
  let undated=0,candidates=0,ambiguous=0;
  for(const s of db.prepare(`SELECT s.id,s.date,j.revision,j.source_key FROM sessions s
    LEFT JOIN journey_sources j ON j.session_id=s.id WHERE s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0`).iterate()){
    if(!dated(s.date))undated++;
    else if(s.date>=start&&s.date<=end){s.inWindow=true;candidates++;}
    s.members=new Set();
    scenes.set(s.id,s);
  }
  const links=db.prepare("SELECT session_id,person_id,role FROM session_people").all();
  for(const {session_id,person_id,role} of links){
    const s=scenes.get(session_id),p=lookup.get(person_id);
    if(!s?.inWindow||!p)continue;
    if(p.row.shared&&nameDerivedLink(role)){ambiguous++;p.pending.add(s.id);p.reasons.add("owner");continue;}
    sessions.add(s.id);
    p.bucket.sessions.add(s.id);
    p.row.count++;
    if(!p.row.last||s.date>p.row.last.date)p.row.last={id:s.id,date:s.date};
    s.members.add(person_id);
    if(role==="unlabeled_assigned"){p.pending.add(s.id);p.reasons.add("owner");}
  }
  voices(db,[...scenes.values()],links,lookup,people,aliases,resolver,owners,cacheable);
  const version=db.prepare(`SELECT revision,(SELECT revision FROM journey_marks WHERE kind='scope' AND key='all') AS scope
    FROM roster_revision WHERE id=1`).get();
  for(const {row,sources,seen,point,pending,reasons} of lookup.values()){
    row.voice=seen.size?"signed":pending.size?"identity":row.count?"linked":"none";
    row.voiceCount=sources.size;
    row.voiceSessions=seen.size;
    row.pending=pending.size;
    row.checks=[...reasons].sort();
    row.point=point?{date:point.date,stamp:sha([space,version,days,group,end,row.id,point])}:null;
  }
  const rowsOut=Array.from(groups.values(),({dept,members,sessions})=>{
    members.sort((a,b)=>a.name.localeCompare(b.name,"zh-CN")||String(a.number).localeCompare(String(b.number)));
    return {dept,members,linked:members.filter(m=>m.count>0).length,sessions:sessions.size,
      repeated:members.filter(m=>m.count>=2).length,voices:totals(members)};
  }).sort((a,b)=>a.dept.localeCompare(b.dept,"zh-CN"));
  const data={ok:true,workspaceId:space,days,group,start,end,total:lookup.size,linked:rowsOut.reduce((n,g)=>n+g.linked,0),
    sessions:sessions.size,undated,unlinked:candidates-sessions.size,ambiguous,groups:rowsOut,
    voices:totals(rowsOut.flatMap(g=>g.members))};
  return {data,lookup};
}

function stable(read){
  const db=openDb();
  if(db.isTransaction)return read(db,false);
  const stamp=db.prepare("PRAGMA data_version"),before=stamp.get().data_version;
  db.exec("BEGIN");
  let result;
  try{result=read(db,true);}finally{db.exec("ROLLBACK");}
  return before===stamp.get().data_version?result:stale();
}

export function rosterCoverage(days=90,group="team"){
  if(!valid(days,group))return {ok:false,message:"请选择有效的时间范围和部门层级。"};
  return stable((db,cacheable)=>coverage(db,days,group,cacheable).data);
}

export function coverageSource(body){
  const {days,group,personId,workspaceId:space,stamp}=body||{};
  if(!valid(days,group)||typeof personId!=="string"||!personId||!stamp||!space)return stale();
  return stable((db,cacheable)=>{
    if(space!==workspaceId(db))return stale();
    const entry=coverage(db,days,group,cacheable).lookup.get(personId);
    if(!entry?.point||entry.row.point?.stamp!==stamp)return stale();
    const href=sessionTarget(db,entry.point.id,entry.point.segment);
    return href?{ok:true,href}:stale();
  });
}
