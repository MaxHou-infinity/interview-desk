import {createHash} from "node:crypto";
import {openDb,workspaceId} from "./db.js";
import {readWithMaterials,materialSnapshot} from "./analysis-materials.js";
import {localOnlyReason} from "./provenance.js";
import {reviewedRows} from "./review.js";
import {isNonObligationKind} from "./parse-facts.js";
import {localDateStr,validDue} from "./followups.js";
import {feedbackReader} from "./feedback.js";
import {agreementContexts} from "./agreement-context.js";
import {coachSummary,coachOwnerConflict,validCoachCheck} from "./coach.js";

const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const stale=()=>({ok:false,status:409,message:"本场记录已经变化，请刷新后回看。"});
const missing=()=>({ok:false,status:404,message:"未找到可回看的访谈。"});
const byDate=(a,b)=>(a||"z").localeCompare(b||"z");
const day=value=>typeof value==="string"?validDue(value):null;
const order={open:1,done:2,dropped:3};

function readActions(db,s,verified,versions){
  const result={open:0,done:0,dropped:0,pending:0,rows:[]};
  if(!s.in_rollup||!s.current_analysis_id)return result;
  for(const row of verified){
    const status=row.status||"open";
    if(!Object.hasOwn(order,status))continue;
    result[status]++;
    const label=Array.from(row.content.replace(/\s+/gu," ").trim()).slice(0,80).join("");
    result.rows.push({id:row.id,label,revision:row.revision,kind:row.kind==="promise"?"promise":"action",
      status,due:day(row.due),feedbackIds:[]});
  }

  const {blocked}=materialSnapshot(db);
  const pending=db.prepare(`SELECT id,revision,kind,original_kind,source_ref,content,draft_state,in_rollup FROM actions
    WHERE session_id=? AND analysis_id=? AND draft_state IS NOT 'superseded'
    AND origin!='clarification' AND local_only IS NULL AND status='open' ORDER BY id`);
  for(const r of pending.iterate(s.id,s.current_analysis_id)){
    if(!blocked.has(r.id)&&(r.in_rollup||r.draft_state!=="review"))continue;
    if(isNonObligationKind(r.kind)||isNonObligationKind(r.original_kind)||localOnlyReason("actions",r))continue;
    result.pending++;
    versions.push([r.id,r.revision]);
  }
  result.rows.sort((a,b)=>order[a.status]-order[b.status]||byDate(a.due,b.due)||a.id.localeCompare(b.id));
  return result;
}

function readFeedback(db,s,verified,actions,versions){
  const result={active:0,paused:0,ended:0,rows:[]};
  const active=new Map(actions.rows.map(x=>[x.id,x]));
  const anchor=feedbackReader(db,verified);
  const entries=db.prepare(`SELECT id,action_id,stage,held,anchor,revision,permission='ask' AS ask,next_date
    FROM feedback_threads WHERE session_id=? ORDER BY id`);
  for(const r of entries.iterate(s.id)){

    const action=active.get(r.action_id);
    const paused=!!r.held||!!r.action_id&&!action||anchor(s.id,r.action_id)!==r.anchor;
    const stage=r.stage;
    const ended=stage==="resolved"||stage==="stopped";
    result[paused?"paused":ended?"ended":"active"]++;
    result.rows.push({id:r.id,actionId:action?.id||null,stage,paused,ask:!!r.ask,nextDate:day(r.next_date)});
    versions.push([r.id,r.revision,r.anchor]);
  }
  const priority=r=>r.paused?1:r.stage==="resolved"||r.stage==="stopped"?2:0;
  result.rows.sort((a,b)=>priority(a)-priority(b)||byDate(a.nextDate,b.nextDate)||a.id.localeCompare(b.id));
  for(const row of result.rows)if(row.actionId)active.get(row.actionId).feedbackIds.push(row.id);
  return result;
}

function readStudies(db,s,versions){
  const result={active:0,paused:0,closed:0,rows:[]};

  const selected=db.prepare(`SELECT p.study_id AS id,s.due,count(*) AS passages,
    sum(CASE WHEN v.held=1 OR v.detached=1 OR o.fingerprint IS NOT p.fingerprint THEN 1 ELSE 0 END) AS unavailable
    FROM study_passages p JOIN studies s ON s.id=p.study_id
    LEFT JOIN passage_revisions v USING(study_id,session_id,segment)
    LEFT JOIN sample_origins o USING(study_id,session_id,segment)
    WHERE p.session_id=? GROUP BY p.study_id ORDER BY p.study_id`).all(s.id);
  const contexts=agreementContexts(db,selected.map(r=>r.id));
  for(const {id,passages,unavailable,due} of selected){
    const source=contexts.get(id);
    const closed=!!source?.closed,paused=!closed&&(!source?.available||unavailable>0);
    result[closed?"closed":paused?"paused":"active"]++;
    result.rows.push({id,passages,unavailable,closed,paused,due:day(due),
      title:closed||paused?null:source.title});
    versions.push([id,source?.stamp]);
  }
  const priority=r=>r.closed?2:r.paused?1:0;
  result.rows.sort((a,b)=>priority(a)-priority(b)||byDate(a.due,b.due)||a.id.localeCompare(b.id));
  return result;
}

function readPractice(db,s,source,versions){
  const plan=s.session_id?s:null;
  const info=coachSummary(s,plan,coachOwnerConflict(db,s.id)(s.id));
  versions.push([info.practiceVersion,plan?.updated_at]);
  let checked=false;
  if(info.eligible&&info.exercise&&plan?.check_session){
    const target=source.get(plan.check_session);
    if(target){
      const end=coachSummary(target,target.session_id?target:null,coachOwnerConflict(db,target.id)(target.id));
      checked=validCoachCheck(plan,end,info);
      versions.push([end.practiceVersion,target.updated_at]);
    }
  }

  return {eligible:info.eligible,exercise:info.eligible?info.exercise:null,checked,
    held:!!(info.held||!checked&&(plan?.result||plan?.check_session))};
}

function read(db,id){
  const source=db.prepare(`SELECT s.id,s.title,s.status,s.date,s.in_rollup,s.current_analysis_id,s.original_text,
    v.transcript,v.feedback,v.action_source,e.edition,p.*
    FROM sessions s LEFT JOIN source_revisions v ON v.session_id=s.id
    LEFT JOIN practice_editions e ON e.session_id=s.id LEFT JOIN coach_practice p ON p.session_id=s.id
    WHERE s.id=? AND s.archived_at IS NULL AND s.temporary_view=0`);
  const s=source.get(id);
  if(!s)return missing();
  const versions=[s.date,s.current_analysis_id,s.status,s.in_rollup,s.transcript,s.feedback,s.action_source];
  const verified=s.in_rollup&&s.current_analysis_id?reviewedRows(db,"actions",s.id):[];
  const actions=readActions(db,s,verified,versions);
  const feedback=readFeedback(db,s,verified,actions,versions);
  const studies=readStudies(db,s,versions);
  const practice=readPractice(db,s,source,versions);
  const data={ok:true,workspaceId:workspaceId(db),sessionId:s.id,session:{id:s.id,date:s.date,title:s.title},
    today:localDateStr(),actions,feedback,studies,practice};
  return {...data,stamp:digest([data,versions])};
}

export function getAfterSession(id){
  if(typeof id!=="string"||!/^[\w-]{1,128}$/.test(id))return missing();
  const db=openDb();
  return readWithMaterials(db,()=>read(db,id),stale);
}
