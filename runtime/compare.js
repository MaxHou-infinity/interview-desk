import {createHash} from "node:crypto";
import {openDb} from "./db.js";
import {parsedTranscriptOf} from "./views.js";
import {isSelfLabel} from "./people.js";
import {buildLabelResolver} from "./rollups.js";
import {speakerOwners} from "./identity.js";
import {searchPassages} from "./studies.js";

const PAGE=6;
const failure=message=>({ok:false,status:400,message});
const clean=x=>x.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
const list=x=>[...new Set(x.trim().split(/\s+/u).map(clean).filter(Boolean))];
const valid=(x,n=180)=>typeof x==="string" && x.length<=n && !x.includes("\0");
const validDay=x=>!x || (/^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x);
const digest=x=>createHash("sha256").update(x).digest("hex");

function scope(input){
  if(!input || typeof input!=="object" || Array.isArray(input))return null;
  const {from="",to="",sessionId="",dept="",role="other",speaker="",view="hits",offset=0}=input;
  if(![from,to,sessionId,dept,speaker].every(s=>valid(s) && (!s || s.trim())) ||
    !validDay(from) || !validDay(to) || (from && to && from>to) ||
    !["other","self","all","speaker"].includes(role) || (role==="speaker")!==!!speaker ||
    !["hits","misses","other","excluded"].includes(view) || !Number.isSafeInteger(offset) || offset<0)return null;
  return {from,to,sessionId,dept,role,speaker,view,offset};
}

export function speakerOf(db){
  const people=db.prepare("SELECT id,name,dept_l1,dept_l2 FROM people").all();
  const aliases=db.prepare("SELECT person_id,alias FROM person_aliases").all();
  const resolver=buildLabelResolver(people,aliases,speakerOwners(db));
  const names=new Set(people.map(p=>p.name));
  const ambiguous=new Set(aliases.filter(a=>names.has(a.alias) &&
    resolver.personById.get(a.person_id)?.name!==a.alias).map(a=>a.alias));
  const links=new Map();
  for(const p of db.prepare("SELECT session_id,person_id FROM session_people").iterate()){
    if(!links.has(p.session_id))links.set(p.session_id,new Set());
    links.get(p.session_id).add(p.person_id);
  }
  return (id,speaker)=>{
    if(ambiguous.has(speaker))return null;
    const {person,via}=resolver.resolve(speaker,id);
    if(!person || resolver.shared(person.name) || resolver.shared(speaker) ||
      !["name","confirmed_alias","historical"].includes(via) || !links.get(id)?.has(person.id))return null;
    return {person:person.id,dept:[person.dept_l1,person.dept_l2].filter(Boolean).join("/")};
  };
}

function bucket(filter){
  return {filter,selected:0,sources:new Map(),ids:new Set(),labels:new Set(),voices:new Map(),people:new Map(),
    matched:0,unlabeled:0,withoutTime:0,duplicates:[],hits:[],misses:[],other:[],excluded:[]};
}
function inRange(f,s){
  return (!f.sessionId || f.sessionId===s.id) && (!f.from || (s.date && s.date>=f.from)) &&
    (!f.to || (s.date && s.date<=f.to));
}
function eligible(f,line){
  if(f.dept && f.dept!==line.dept)return false;
  if(f.role==="self")return line.self;
  if(f.role==="speaker")return f.speaker===line.speaker;
  if(f.role==="other")return !!line.speaker && !line.self;
  return true;
}
function add(side,s,source,turns){
  side.selected++;
  const rows=turns.filter(t=>eligible(side.filter,t));
  if(!rows.length)return;
  side.ids.add(s.id);
  if(side.sources.has(source)){
    side.duplicates.push({id:s.id,title:s.title,date:s.date,kept:side.sources.get(source)});
    return;
  }
  side.sources.set(source,s.id);
  let firstOther=null, matched=false;
  for(const t of rows){
    const {speaker,segment,kind}=t;
    const ref={id:s.id,segment,speaker,kind};
    if(speaker)side.labels.add(speaker);
    else side.unlabeled++;
    if(!t.timed)side.withoutTime++;
    if(kind==="hits"){
      matched=true;
      if(speaker)side.voices.set(speaker,(side.voices.get(speaker)||0)+1);
      if(t.person){
        if(!side.people.has(t.person))side.people.set(t.person,new Set());
        side.people.get(t.person).add(s.id);
      }
      if(t.repeat)ref.repeat=t.repeat;
    }else if(kind==="other" && !firstOther)firstOther=ref;
    side[kind].push(ref);
  }
  if(matched)side.matched++;

  else side.misses.push(firstOther || {id:s.id,title:s.title,date:s.date,filtered:true});
}

function fairPage(refs,offset){
  const byLabel=new Map();
  for(const ref of refs){
    if(!byLabel.has(ref.speaker))byLabel.set(ref.speaker,[]);
    byLabel.get(ref.speaker).push(ref);
  }
  const rows=[];
  let pos=0,remaining=[...byLabel.values()];
  for(let i=0;remaining.length && rows.length<PAGE;i++){
    const next=[];
    for(const bucket of remaining){
      if(pos++>=offset)rows.push(bucket[i]);
      if(rows.length===PAGE)break;
      if(bucket.length>i+1)next.push(bucket);
    }
    remaining=next;
  }
  return rows;
}
function overlap(a,b){
  let n=0;
  for(const key of a.keys())if(b.has(key))n++;
  return n;
}
function repeatedLines(left,right){
  const seen=new Map(),repeats=new Set();
  for(const side of [left,right])for(const {id,repeat} of side.hits){
    if(!repeat)continue;
    if(!seen.has(repeat))seen.set(repeat,id);
    else if(seen.get(repeat)!==id)repeats.add(repeat);
  }
  return repeats;
}

function page(side,repeated,read){
  const {hits,misses,excluded,other,filter}=side;
  const refs=side[filter.view],total=refs.length;
  const offset=filter.offset<total ? filter.offset : Math.max(0,Math.ceil(total/PAGE)-1)*PAGE;
  const slice=filter.view==="misses"?refs.slice(offset,offset+PAGE):fairPage(refs,offset);
  const rows=slice.map(ref=>ref.filtered ? ref : {...read(ref),repeated:repeated.has(ref.repeat)});
  let most=0;
  for(const count of side.voices.values())most=Math.max(most,count);
  return {selected:side.selected,eligible:side.ids.size,samples:side.sources.size,matched:side.matched,
    turns:hits.length+other.length+excluded.length,labels:side.labels.size,matchedLabels:side.voices.size,most,
    returning:[...side.people.values()].filter(ids=>ids.size>1).length,
    unlabeled:side.unlabeled,withoutTime:side.withoutTime,duplicates:side.duplicates.slice(0,12),
    counts:{hits:hits.length,misses:misses.length,other:other.length,excluded:excluded.length},
    view:filter.view,offset,total,pageSize:PAGE,rows};
}

function compare(db,left,right,include,exclude,match){
  const sides=[bucket(left),bucket(right)];
  const identify=speakerOf(db);
  const params=[];
  const ranges=[left,right].map(f=>{
    const parts=[];
    if(f.sessionId){parts.push("id=?");params.push(f.sessionId);}
    if(f.from){parts.push("date>=?");params.push(f.from);}
    if(f.to){parts.push("date<>'' AND date<=?");params.push(f.to);}
    return "("+ (parts.join(" AND ") || "1") +")";
  });
  const sql="SELECT id,title,date,original_text FROM sessions WHERE archived_at IS NULL AND temporary_view=0 "+
    "AND original_text<>'' AND ("+ranges.join(" OR ")+") ORDER BY date DESC,created_at DESC,id";
  for(const s of db.prepare(sql).iterate(...params)){
    const segments=parsedTranscriptOf(s)?.segments || [];

    const source=digest(JSON.stringify(segments.map(t=>[t.speaker,t.text])));
    const tags=new Map();
    const turns=segments.map((t,segment)=>{
      const speaker=t.speaker||"";
      if(!tags.has(speaker)){
        const self=isSelfLabel(speaker.replace(/访谈人/g,"访谈人"));
        tags.set(speaker,{speaker,self,...(!self && speaker && identify(s.id,speaker))});
      }
      const text=clean(t.text);
      const hit=match==="all" ? include.every(w=>text.includes(w)) : include.some(w=>text.includes(w));
      const kind=exclude.some(w=>text.includes(w))?"excluded":hit?"hits":"other";
      return {...tags.get(speaker),segment,timed:t.seconds!=null,kind,
        repeat:kind==="hits" && text.length>=12 ? digest(text) : null};
    });
    for(const side of sides)if(inRange(side.filter,s))add(side,s,source,turns);
  }
  const [a,b]=sides, repeated=repeatedLines(a,b);
  const visible=new Map();
  const read=({id,segment})=>{
    const k=id+":"+segment;
    if(!visible.has(k)){

      const [turn]=searchPassages({sessionId:id,segment}).rows;
      const {before,after,...row}=turn;
      visible.set(k,row);
    }
    return visible.get(k);
  };
  return {ok:true,left:page(a,repeated,read),right:page(b,repeated,read),
    overlap:{sessions:overlap(a.ids,b.ids),sources:overlap(a.sources,b.sources),
      labels:overlap(a.voices,b.voices),people:overlap(a.people,b.people),repeated:repeated.size}};
}

export function compareInterviews(input){
  const {query="",exclude="",match="any"}=input || {};
  if(!valid(query) || !valid(exclude) || !["any","all"].includes(match))return failure("请检查检索词和排除词。");
  const include=list(query),skip=list(exclude);
  if(!include.length || include.length>10 || skip.length>10)return failure("请填写检索词，每栏最多 10 个词。");
  const left=scope(input.left),right=scope(input.right);
  if(!left || !right)return failure("请检查两组的日期先后、说话人和检索范围。");
  const db=openDb();

  if(db.isTransaction)return compare(db,left,right,include,skip,match);
  db.exec("BEGIN");
  try{return compare(db,left,right,include,skip,match);}
  finally{db.exec("ROLLBACK");}
}
