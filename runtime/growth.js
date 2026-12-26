import {createHash} from "node:crypto";
import {openDb,workspaceId} from "./db.js";
import {localDateStr,validDue,addDays} from "./followups.js";
import {coachSummary,coachOwnerConflict,validCoachCheck} from "./coach.js";

const snapshots=new WeakMap();
const MAX_SUMMARIES=2048;
const invalid=message=>({ok:false,status:400,message});
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const dated=x=>typeof x==="string"&&validDue(x)===x;
const statsOf=({own,turns,questions,multiple,chars,total,after,again})=>
  ({own,turns,questions,multiple,chars,total,after,again});
const priority=row=>row.check?4:row.exercise&&!row.held?3:row.held?2:1;

function collect(db,range,cache){
  const {start,end}=range;
  const excluded={identity:0,duplicate:0,undated:0,other:0};
  const eligible=new Map(),window=[],needed=new Set();

  const metadata=db.prepare(`SELECT s.id,s.date,s.status,s.in_rollup,e.edition,v.transcript,p.*
    FROM sessions s LEFT JOIN practice_editions e ON e.session_id=s.id
    LEFT JOIN source_revisions v ON v.session_id=s.id
    LEFT JOIN coach_practice p ON p.session_id=s.id
    WHERE s.archived_at IS NULL AND s.temporary_view=0 AND octet_length(s.original_text)>0
    AND (s.in_rollup=1 OR s.status='imported') ORDER BY s.date,s.id`);
  for(const row of metadata.iterate()){
    if(!dated(row.date)){excluded.undated++;continue;}
    eligible.set(row.id,row);
    if(row.date<start||row.date>end)continue;
    window.push(row);
    needed.add(row.id);

    if(row.check_session)needed.add(row.check_session);
  }

  const conflict=coachOwnerConflict(db),summaries=new Map(),missing=[];
  for(const id of needed){
    const row=eligible.get(id);
    if(!row)continue;
    const stamp=digest([row,conflict(id)]);
    const prior=cache?.get(id);
    if(prior?.stamp===stamp)summaries.set(id,prior);
    else{
      summaries.set(id,{stamp});
      missing.push(id);
    }
  }
  if(missing.length){
    const sources=db.prepare("SELECT id,original_text FROM sessions WHERE id IN (SELECT value FROM json_each(?))");
    for(const {id,original_text} of sources.iterate(JSON.stringify(missing))){
      const row=eligible.get(id);
      const info=coachSummary({...row,original_text},row.session_id?row:null,conflict(id));

      summaries.get(id).info=info.eligible?info:{eligible:false,reason:info.reason};
    }
  }

  const distinct=new Map();
  for(const p of window){
    const info=summaries.get(p.id).info;
    if(!info.eligible){
      excluded[info.reason==="identity"?"identity":"other"]++;
      continue;
    }
    const target=summaries.get(p.check_session)?.info;
    const check=info.exercise&&target?.eligible&&validCoachCheck(p,target,info)?
      {id:target.id,date:target.date,result:p.result}:null;
    const row={id:p.id,date:p.date,practiceVersion:info.practiceVersion,stats:statsOf(info.stats),
      exercise:info.exercise||null,check,held:Boolean(info.held||!check&&(p.result||p.check_session))};
    const existing=distinct.get(info.transcriptKey);

    if(existing)excluded.duplicate++;
    if(!existing||priority(row)>priority(existing))distinct.set(info.transcriptKey,row);
  }
  const rows=[...distinct.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  rows.forEach((row,i)=>{row.title="访谈 "+String(i+1).padStart(2,"0");});
  return {summaries,result:{ok:true,workspaceId:workspaceId(db),...range,rows,excluded,total:window.length}};
}

export function getGrowth(input={}){
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!["start","end"].includes(k)))
    return invalid("请核对复盘日期。");
  const db=openDb(),version=db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version");
  for(let attempt=0;attempt<2;attempt++){
    const today=localDateStr(),end=input.end??today;
    if(!dated(end))return invalid("请填写有效的结束日期。");
    const start=input.start??addDays(end,-89);
    if(!dated(start)||start>end||Date.parse(end)-Date.parse(start)>365*86400000)
      return invalid("请选择有效的起止日期，含首尾最多 366 天。");
    const range={start,end,today};

    if(db.isTransaction)return collect(db,range,null).result;
    const before=version.get();
    let data;
    db.exec("BEGIN");
    try{data=collect(db,range,snapshots.get(db));}
    finally{db.exec("ROLLBACK");}
    const after=version.get();
    if(before.local!==after.local||before.external!==after.external||today!==localDateStr())continue;
    const cache=new Map();
    for(const [id,entry] of data.summaries){
      if(cache.size>=MAX_SUMMARIES)break;
      cache.set(id,entry);
    }
    snapshots.set(db,cache);
    return data.result;
  }
  return {ok:false,status:409,message:"复盘资料刚有变化，请刷新后再查看。"};
}
