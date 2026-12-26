import { randomUUID, createHash } from "node:crypto";
import { nowIso, openDb } from "./db.js";
import { isSelfLabel } from "./people.js";
import { compareSamples } from "../public/js/experiment.js";
import { buildLabelResolver,nameDerivedLink } from "./rollups.js";
import { parseTranscript } from "./transcript.js";
import {bindSampleOrigin} from "./sample-origins.js";

const themes=[
  ["交付与协作","交付 交接 返工 等待 卡住 验收 延期 对齐","什么环节改变了交付时间？","business"],
  ["决策与授权","决定 决策 审批 拍板 授权 权限 负责","什么决定需要升级，什么可以直接做？","leadership"],
  ["资源与节奏","人手 排班 时间不够 加班 负荷 优先级 资源","工作量变化时，哪些事情先被放下？","business"],
  ["表达与反馈","担心 反馈 意见 顾虑 不敢 建议 支持","哪些情境让不同意见更容易被听见？","people"],
  ["成长与选择","成长 发展 机会 学习 转岗 调岗 晋升 留下","面对不同机会，当事人如何做取舍？","people"],
  ["目标与认可","目标 绩效 贡献 评价 表扬 奖励 考核","怎样判断一项工作做得好？","leadership"]
].map(([label,words,question,lens])=>({label,terms:words.split(" "),question,lens}));
const themeMatch=(theme,record)=>!record.self && theme.terms.some(term=>record.search.includes(term));
export function studyMap(offset=0){
  if(!Number.isSafeInteger(offset)||offset<0)return error("页码无效。");
  const sql=" FROM sessions s WHERE "+eligible;
  const db=openDb();
  const total=db.prepare("SELECT COUNT(*) AS n"+sql).get().n;
  const sessions=db.prepare("SELECT "+sessionColumns+sql+" ORDER BY s.date DESC,s.created_at DESC,s.id LIMIT 10 OFFSET ?").all(offset).map(row=>{
    const {id,title,date,records,hash}=indexOfSession(row);
    const entry=indexCache.get(hash);
    const counts=entry?.counts || themes.map(theme=>records.reduce((n,r)=>n+Number(themeMatch(theme,r)),0));
    if(entry)entry.counts=counts;
    return {id,title,date,counts:[...counts]};
  });
  return {ok:true,total,themes,sessions,offset};
}
const fields = ["impact", "need", "alternative", "test", "owner", "measure", "question"];
const roles = ["signal", "contrast", "context"];
const error = (message, status = 400) => ({ok:false, message, status});
const stale = () => error("内容已在其他窗口更新。请保留当前草稿，刷新后重新核对。", 409);
const valid = (s,max) => typeof s === "string" && s.length <= max && !s.includes("\0");
const validDay = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
const compact = x => String(x).normalize("NFKC").toLowerCase().replace(/\s/g,"");
const eligible = "s.archived_at IS NULL AND s.temporary_view=0 AND s.original_text<>''";
const sessionColumns = `s.id,s.title,s.date,s.original_text,
  (SELECT v.transcript FROM source_revisions v WHERE v.session_id=s.id) AS sourceRevision`;
const revision = s => createHash("sha256").update(s.original_text).digest("hex");
const digest = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const hash = (s,i,line) => {

  const key=[s.id,s.date,s.hash,i,line.speaker,line.timecode,line.text];
  if(s.sourceRevision)key.push(s.sourceRevision);
  return digest(key);
};

const indexCache = new Map();
const MAX_WEIGHT = 48 * 1024 * 1024;
const MAX_SOURCES = 384;
let indexWeight = 0;
function retainIndex(key,entry) {
  if(entry.weight>MAX_WEIGHT)return;
  while(indexWeight+entry.weight>MAX_WEIGHT || indexCache.size>=MAX_SOURCES){
    const [oldKey,old]=indexCache.entries().next().value;
    if(entry.scan && old.scan===entry.scan)return;
    indexWeight-=old.weight;
    indexCache.delete(oldKey);
  }
  indexCache.set(key,entry);
  indexWeight+=entry.weight;
}
function indexOfSession(s,scan=null) {
  const key = revision(s);
  let entry = indexCache.get(key);
  if (entry) {
    indexCache.delete(key);
    entry.scan=scan;
    indexCache.set(key,entry);
  } else {
    let weight=512+2*s.original_text.length;
    const records=parseTranscript(s.original_text).segments.map(({speaker,timecode,text})=>{
      const search=compact(text);

      const self=isSelfLabel(speaker.replace(/访谈人/g,"访谈人"));
      weight+=256+2*(speaker.length+text.length+search.length+(timecode?.length||0));
      return {line:{speaker,timecode,text},search,self};
    });
    entry={records,weight,scan};
    retainIndex(key,entry);
  }
  return { id:s.id, title:s.title, date:s.date, sourceRevision:s.sourceRevision, hash:key, records:entry.records };
}
function turn(s,i) {
  const line = s.records[i]?.line;
  if (!line) return null;
  const part = ({speaker,timecode,text}) => ({speaker,timecode,text});
  return {
    ...part(line), sessionId:s.id,title:s.title,date:s.date,segment:i,fingerprint:hash(s,i,line),
    before:i ? part(s.records[i-1].line) : null,
    after:i+1<s.records.length ? part(s.records[i+1].line) : null,
  };
}
function getSource(sessionId) {
  const row=openDb().prepare("SELECT "+sessionColumns+" FROM sessions s WHERE "+eligible+" AND s.id=?").get(sessionId);
  return row && indexOfSession(row);
}
export function studyChoices() {
  const db=openDb();
  const sessions=db.prepare("SELECT s.id,s.date,s.title FROM sessions s WHERE "+eligible+" ORDER BY s.date DESC,s.created_at DESC").all();
  const {shared}=buildLabelResolver(db.prepare("SELECT id,name FROM people").all());
  const people=db.prepare("SELECT sp.session_id,sp.role,p.name,p.dept_l1,p.dept_l2 FROM session_people sp JOIN people p ON p.id=sp.person_id JOIN sessions s ON s.id=sp.session_id WHERE "+eligible).all();
  const roster = new Map();
  for(const p of people){
    if(shared(p.name)&&nameDerivedLink(p.role))continue;
    if(!roster.has(p.session_id))roster.set(p.session_id,[]);
    roster.get(p.session_id).push({name:p.name,dept:[p.dept_l1,p.dept_l2].filter(Boolean).join("/")});
  }
  return {ok:true,sessions:sessions.map(s=>({...s,people:roster.get(s.id)||[]}))};
}

const lastSearch=new WeakMap();
const PAGE=24, MAX_HITS=4096;
function cachedPage(saved,key,stamp,offset) {
  if(!stamp || saved?.key!==key || saved.local!==stamp.local || saved.external!==stamp.external)return;
  const {hits,total,matched}=saved;
  if(offset<total && Math.min(offset+PAGE,total)>hits.length)return;
  const rows=[];
  let source;
  for(const hit of hits.slice(offset,offset+PAGE)){
    if(source?.id!==hit.id)source=getSource(hit.id);
    if(!source || source.hash!==hit.hash)return;
    rows.push(turn(source,hit.index));
  }
  return {ok:true,total,matched,rows};
}

export function searchPassages(input) {
  const {query="",sessionId="",dept="",from="",to="",speaker="",offset=0,segment=null}=input || {};
  if(![query,sessionId,dept,speaker,from,to].every(s=>valid(s,180)) || (from && !validDay(from)) || (to && !validDay(to)) ||
    (from && to && from>to) || (sessionId && !sessionId.trim()) || (dept && !dept.trim()) ||
    !Number.isSafeInteger(offset) || offset<0)
    return error("请检查日期先后和搜索范围。");
  if(segment!==null) {
    const s=getSource(sessionId);
    const row=s && Number.isInteger(segment) && turn(s,segment);
    return row ? {ok:true,rows:[row],total:1,matched:1} : error("该段原文已不可用。",404);
  }
  const theme=themes.find(x=>x.label===input?.theme);
  if(input?.theme && !theme)return error("该组检索词不存在。");
  const words=query.trim().split(/\s+/).map(compact).filter(Boolean);
  const name=compact(speaker);
  if(words.length>10)return error("一次最多搜索 10 个词。");
  if(!theme && !sessionId && !words.length && !name && !dept && !from && !to)return error("输入关键词、说话人或选定范围后查找。");
  const db=openDb();
  const stamp=db.isTransaction===false
    ? db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version").get()
    : null;
  const key=createHash("sha256").update(JSON.stringify([theme?.label,words,name,sessionId,dept,from,to])).digest("hex");
  const page=cachedPage(lastSearch.get(db),key,stamp,offset);
  if(page)return page;
  const ids=dept ? new Set(studyChoices().sessions.filter(x=>x.people.some(p=>p.dept===dept)).map(x=>x.id)) : null;
  const clauses=[eligible],params=[];
  if(sessionId){clauses.push("s.id=?");params.push(sessionId);}
  if(from){clauses.push("s.date>=?");params.push(from);}
  if(to){clauses.push("s.date<>'' AND s.date<=?");params.push(to);}
  const stmt=db.prepare("SELECT "+sessionColumns+" FROM sessions s WHERE "+clauses.join(" AND ")+" ORDER BY s.date DESC,s.created_at DESC,s.id");
  const rows=[],hits=[],scan=Symbol();
  let total=0, matched=0;
  for(const x of stmt.iterate(...params)){
    if(ids && !ids.has(x.id)) continue;
    const s=indexOfSession(x,scan);
    let found=false;
    for(let i=0;i<s.records.length;i++){
      const record=s.records[i];
      if(theme && !themeMatch(theme,record))continue;
      if(name && compact(record.line.speaker)!==name)continue;
      if(words.length && !words.every(w=>record.search.includes(w)))continue;
      if(total>=offset && rows.length<PAGE)rows.push(turn(s,i));
      if(stamp && total<MAX_HITS && hits.length===total && x.id?.length<=120)hits.push({id:x.id,hash:s.hash,index:i});
      total++;
      found=true;
    }
    if(found)matched++;
  }
  if(stamp)lastSearch.set(db,{...stamp,key,hits,total,matched});
  return {ok:true,total,matched,rows};
}

export function priorPassageGaps(db) {
  const gaps=[];
  const references=db.prepare("SELECT study_id,session_id,segment,fingerprint FROM study_passages WHERE session_id=?");
  const rows=db.prepare("SELECT "+sessionColumns+",("+eligible+") AS available FROM sessions s WHERE s.id IN (SELECT session_id FROM study_passages)");
  for(const row of rows.iterate()){
    const source=row.available&&indexOfSession(row);
    for(const ref of references.iterate(row.id)){
      if(!source || turn(source,ref.segment)?.fingerprint!==ref.fingerprint)gaps.push(ref);
    }
  }
  return gaps;
}

export function listStudies() {
  const rows=openDb().prepare(`
    SELECT id,title,lens,state,due,revision,updated_at,
      EXISTS(SELECT 1 FROM passage_revisions p WHERE p.study_id=s.id AND (p.held=1 OR p.detached=1)) AS paused
    FROM studies s ORDER BY state='closed',due IS NULL,due,updated_at DESC,id`).all();
  return {ok:true,rows:rows.map(s=>({...s,paused:Boolean(s.paused)}))};
}

const snapshotStudy=new WeakMap();
export function readStudyBatch(db,fn){
  if(!db.isTransaction||snapshotStudy.has(db))return fn();
  snapshotStudy.set(db,{});
  try{return fn();}
  finally{snapshotStudy.delete(db);}
}

export function getStudy(id){
  const cache=snapshotStudy.get(openDb());
  if(!cache)return readStudy(id);
  if(cache.id!==id||!cache.data){cache.id=id;cache.data=readStudy(id);}
  return cache.data;
}
function readStudy(id) {
  const db=openDb();
  const study=db.prepare("SELECT * FROM studies WHERE id=?").get(id);
  if(!study)return error("没有找到该专题。",404);
  study.notes=JSON.parse(study.notes);

  const refs=db.prepare(`SELECT p.*,v.revision,v.held FROM study_passages p LEFT JOIN passage_revisions v
    USING(study_id,session_id,segment) WHERE p.study_id=? ORDER BY p.created_at DESC,p.rowid DESC`).all(id);
  const positions=new Map();
  const passages=refs.map((r,i)=>{
    if(!positions.has(r.session_id))positions.set(r.session_id,[]);
    positions.get(r.session_id).push(i);
    return {unavailable:true,sessionId:r.session_id,segment:r.segment,role:r.role};
  });
  if(refs.length){
    const sources=db.prepare("SELECT "+sessionColumns+" FROM sessions s WHERE "+eligible+
      " AND s.id IN (SELECT session_id FROM study_passages WHERE study_id=?)");
    const scan=Symbol();
    for(const row of sources.iterate(id)){
      const source=indexOfSession(row,scan);
      for(const i of positions.get(row.id)||[]){
        const r=refs[i], t=turn(source,r.segment);
        if(t && !r.held && t.fingerprint===r.fingerprint) {
          const reference=digest([id,r.session_id,r.segment,r.role,r.fingerprint,r.revision]);
          passages[i]={...t,role:r.role,reference,versioned:Boolean(r.revision)};
        } else if(t)passages[i].recoverable=true;
      }
    }
  }

  for(const row of db.prepare("SELECT session_id,segment FROM passage_revisions WHERE study_id=? AND detached=1").iterate(id))
    passages.push({sessionId:row.session_id,segment:row.segment,unavailable:true,detached:true});
  const reviews=db.prepare("SELECT * FROM study_reviews WHERE study_id=? ORDER BY created_at DESC,rowid DESC").all(id);
  return {ok:true,study,passages,reviews};
}

export function changeStudy(input) {
  if(!input || typeof input!=="object")return error("缺少专题信息。");
  const db=openDb(), now=nowIso();
  const {op,title,lens="business",id,revision:expected}=input;
  if(op==="create"){
    if(!valid(title,100) || !title.trim() || !["business","people","leadership"].includes(lens))return error("请输入 1 至 100 字的研究问题，并选择视角。");
    const key="study_"+randomUUID();
    db.prepare("INSERT INTO studies VALUES(?,?,?,'open',NULL,1,'{}',?,?)").run(key,title.trim(),lens,now,now);
    return getStudy(key);
  }
  if(!valid(id,120))return error("缺少专题编号。");
  db.exec("BEGIN IMMEDIATE");
  let outcome;
  try {
    const study=db.prepare("SELECT * FROM studies WHERE id=?").get(id);
    if(!study || expected!==study.revision)return stale();
    const notes=JSON.parse(study.notes);
    if(study.state==="closed" && op!=="reopen")return error("专题已收起，请先重新打开。");
    const updated={...study};
    if(op==="edit"){
      if(!valid(title,100) || !title.trim())return error("请输入研究问题。");
      if(input.due && (!valid(input.due,10)||!validDay(input.due)))return error("请核对回看日期。");
      for(const field of fields){
        const val=input.notes?.[field]??"";
        if(!valid(val,field==="owner"?80:1500))return error("请缩短笔记内容。");
        notes[field]=val.trim();
      }
      updated.title=title.trim();
      updated.due=input.due||null;
      updated.state=notes.test && notes.measure && updated.due?"trial":"open";
    } else if(op==="passage"){
      const {role,sessionId,segment,fingerprint}=input;
      if(!valid(sessionId,120)||!Number.isSafeInteger(segment)||segment<0)return error("原文定位无效。");
      if(role==="remove"){
        db.prepare("DELETE FROM study_passages WHERE study_id=? AND session_id=? AND segment=?").run(id,sessionId,segment);
        db.prepare("DELETE FROM passage_revisions WHERE study_id=? AND session_id=? AND segment=? AND detached=1").run(id,sessionId,segment);
      }else{
        if(!roles.includes(role))return error("请选择原话的用途。");
        const s=getSource(sessionId), t=s && turn(s,segment);
        if(!t || fingerprint!==t.fingerprint)return error("原文已经变化，请重新定位后再摘录。",409);
        db.prepare(`INSERT INTO study_passages VALUES(?,?,?,?,?,?)
          ON CONFLICT(study_id,session_id,segment) DO UPDATE SET role=excluded.role,
          fingerprint=excluded.fingerprint,created_at=excluded.created_at`).run(id,sessionId,segment,fingerprint,role,now);
        db.prepare("UPDATE passage_revisions SET held=0 WHERE study_id=? AND session_id=? AND segment=? AND held=1").run(id,sessionId,segment);
        bindSampleOrigin(db,id,s,t);
      }
    } else if(op==="review"){
      const {result,observation,nextStep}=input;
      if(study.state!=="trial" || !["better","same","worse","unknown"].includes(result) ||
        !valid(observation,1500)||!observation.trim()||!valid(nextStep,1500)||!nextStep.trim())
        return error("请先设置试验、观察指标和回看日期，再填实际变化与下一步。");
      if(getStudy(id).passages.some(p=>p.unavailable))return error("有摘录已失效。请核对原文和笔记后再记录试验结果。",409);
      const check=compareSamples(input.sample);
      if(!check.ok)return error(check.message);
      const experiment=JSON.stringify({test:notes.test,measure:notes.measure,owner:notes.owner,due:study.due,sample:check.sample});
      db.prepare("INSERT INTO study_reviews VALUES(?,?,?,?,?,?,?)").run(randomUUID(),id,result,observation.trim(),nextStep.trim(),experiment,now);
      updated.due=null;
      updated.state="open";
    } else if(op==="close"){
      updated.state="closed";
    } else if(op==="reopen" && study.state==="closed"){
      updated.state=notes.test && notes.measure && updated.due?"trial":"open";
    } else return error("未知操作。");
    db.prepare("UPDATE studies SET title=?,state=?,due=?,revision=revision+1,notes=?,updated_at=? WHERE id=?")
      .run(updated.title,updated.state,updated.due,JSON.stringify(notes),now,id);
    db.exec("COMMIT");
    outcome=true;
  }finally{ if(!outcome)db.exec("ROLLBACK"); }
  return getStudy(id);
}
