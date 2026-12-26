import {openDb,workspaceId} from "./db.js";
import {readWithMaterials} from "./analysis-materials.js";
import {reviewedRows,parseBasedOn} from "./review.js";
import {timepointIndex,validateTimepoint} from "./evidence.js";
import {parseTranscript} from "./transcript.js";
import {isStructuralLabel} from "./textsim.js";

const lastRead=new WeakMap();
const pageSize=25;
const filters={
  holds:r=>r.holds>0,
  all:()=>true,
  review:r=>r.total>r.checked,
  timing:r=>r.total>r.located,
  refs:r=>r.referencesToReview>0,
  empty:r=>!r.total
};
const counters=()=>({total:0,checked:0,located:0,missing:0,unmatched:0,unknown:0,
  judgments:0,withReferences:0,referencesToReview:0});
const stampSql="SELECT total_changes() AS local,data_version AS external FROM pragma_data_version";
const same=(a,b)=>a&&b&&a.local===b.local&&a.external===b.external;

function indexes(db,rows,previous){
  const all=new Map(),keep=new Map(),missing=[];
  let points=0;
  const add=(row,index)=>{
    all.set(row.id,index);
    if(row.revision&&keep.size<2000&&points+index.starts.size<=350000){
      keep.set(row.id,{revision:row.revision,index});
      points+=index.starts.size;
    }
  };
  for(const row of rows.values()){
    const saved=previous?.get(row.id);
    if(saved&&saved.revision===row.revision)add(row,saved.index);
    else missing.push(row.id);
  }
  if(missing.length){
    const read=db.prepare("SELECT id,original_text FROM sessions WHERE id IN (SELECT value FROM json_each(?))");
    for(const r of read.iterate(JSON.stringify(missing))){
      const row=rows.get(r.id);
      add(row,timepointIndex(r.original_text?parseTranscript(r.original_text):null));
    }
  }
  return {all,keep};
}

function build(db,previous){
  const counts={...db.prepare(`SELECT
    count(*) FILTER(WHERE archived_at IS NULL) sessionsTotal,
    count(*) FILTER(WHERE archived_at IS NOT NULL) sessionsArchived,
    count(*) FILTER(WHERE archived_at IS NULL AND temporary_view=1) sessionsTemporary,
    count(*) FILTER(WHERE archived_at IS NULL AND status='failed') sessionsFailed,
    (SELECT count(*) FROM people) people,
    (SELECT count(*) FROM versions) versions,
    (SELECT count(*) FROM pending_confirmations WHERE status='pending') pending
    FROM sessions`).get()};
  const rows=new Map();
  for(const r of db.prepare(`SELECT s.id,s.date,s.title,r.transcript revision
    FROM sessions s LEFT JOIN source_revisions r ON r.session_id=s.id
    WHERE s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0
    ORDER BY s.date DESC,s.created_at DESC,s.rowid DESC`).iterate()){
    rows.set(r.id,{...r,...counters()});
  }
  counts.sessionsRollup=rows.size;
  counts.outside=counts.sessionsTotal-counts.sessionsRollup-counts.sessionsTemporary;
  const holds=[];
  for(const table of ["facts","judgments","actions"]){
    const list=db.prepare(`SELECT h.session_id,h.item_id,h.purpose,h.reason FROM reference_holds h
      JOIN ${table} t ON t.id=h.item_id AND t.session_id=h.session_id AND t.analysis_id IS h.analysis_id
      JOIN sessions s ON s.id=t.session_id AND s.current_analysis_id=t.analysis_id
      WHERE h.item_type=? AND h.rechecked_at IS NULL AND t.draft_state='review' AND t.in_rollup=0
      ORDER BY h.session_id,h.item_id,h.purpose`);
    for(const r of list.iterate(table)){
      const row=rows.get(r.session_id);
      if(!row)continue;
      row.holds=(row.holds||0)+1;
      holds.push({id:r.item_id,sessionId:r.session_id,table,purpose:r.purpose,reason:r.reason,date:row.date,title:row.title});
    }
  }
  holds.sort((a,b)=>(b.date||"").localeCompare(a.date||"")||a.sessionId.localeCompare(b.sessionId)||a.id.localeCompare(b.id));
  const {all,keep}=indexes(db,rows,previous);
  for(const table of ["facts","judgments"]){
    const judgment=table==="judgments";
    const checked=new Set(reviewedRows(db,table).filter(r=>!isStructuralLabel(r.content)).map(r=>r.id));
    counts[judgment?"viewJudgments":"viewFacts"]=checked.size;

    const entries=db.prepare(`SELECT t.id,t.session_id,t.content,t.timepoint${judgment?",t.based_on":""}
      FROM ${table} t JOIN sessions s ON t.session_id=s.id
      WHERE s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0
      AND (t.in_rollup=1 OR t.draft_state='review') AND t.draft_state IS NOT 'superseded'
      AND (t.analysis_id=s.current_analysis_id ${judgment?"":"OR (t.origin='clarification' AND t.in_rollup=1)"})`);
    for(const item of entries.iterate()){
      if(isStructuralLabel(item.content))continue;
      const row=rows.get(item.session_id);
      const verified=checked.has(item.id);
      row.total++;
      if(verified)row.checked++;
      if(judgment){
        row.judgments++;

        if(parseBasedOn(item.based_on).length){
          row.withReferences++;
          if(!verified)row.referencesToReview++;
        }
      }
      const point=validateTimepoint(row.id,item.timepoint,all.get(row.id));
      if(point.ok===true)row.located++;
      else if(point.ok===null)row.unknown++;
      else if(point.reason==="timepoint_out_of_range")row.unmatched++;
      else row.missing++;
    }
  }
  const totals=counters(),items=[];
  const keys=Object.keys(totals);
  for(const {revision,...r} of rows.values()){
    items.push(r);
    for(const k of keys)totals[k]+=r[k];
  }
  return {counts,totals,items,holds,keep};
}

function page(data,filter,wanted){
  const {counts,totals,items}=data;
  const sizes=Object.fromEntries(Object.entries(filters).map(([k,f])=>[k,items.filter(f).length]));
  sizes.holds=data.holds.length;
  const recheck=filter==="holds";
  const matches=recheck?data.holds:items.filter(filters[filter]);
  const pages=Math.max(1,Math.ceil(matches.length/pageSize)),number=Math.min(pages,wanted);
  return {ok:true,workspaceId:workspaceId(),counts:{...counts},totals:{...totals},sizes,
    filter,page:number,pageSize,pages,total:matches.length,
    sessions:recheck?[]:matches.slice((number-1)*pageSize,number*pageSize).map(r=>({...r})),
    ...(recheck?{holds:matches.slice((number-1)*pageSize,number*pageSize).map(r=>({...r}))}:{})};
}

export function readDataPage({filter="all",page:wanted=1}={}){
  if(typeof filter!=="string"||!Object.hasOwn(filters,filter)||!Number.isSafeInteger(wanted)||wanted<1)
    return {ok:false,status:400,message:"请检查资料筛选和页码。"};
  const db=openDb();
  if(db.isTransaction)return page(build(db),filter,wanted);
  const version=db.prepare(stampSql);
  for(let attempt=0;attempt<2;attempt++){
    const before=version.get(),prior=lastRead.get(db);
    let snapshot=prior;
    if(!same(before,prior?.stamp)){
      lastRead.delete(db);
      snapshot=readWithMaterials(db,()=>build(db,prior?.keep),()=>null);
      if(!snapshot)continue;
    }
    const result=page(snapshot,filter,wanted);
    if(!same(before,version.get()))continue;
    if(snapshot!==prior&&snapshot.items.length<=20_000&&snapshot.holds.length<=20_000&&
      snapshot.items.reduce((n,r)=>n+r.title.length,0)<=2_000_000)
      lastRead.set(db,{...snapshot,stamp:before});
    return result;
  }
  return {ok:false,status:409,message:"资料正在变化，请刷新后重查。"};
}
