import {createHash} from "node:crypto";
import {openDb} from "./db.js";
import {analysisHeadersFor} from "./analysis-state.js";
import {materialSnapshot,materialIssue,materialStatus} from "./analysis-materials.js";
import {reviewedRows} from "./review.js";
import {parseBasedOn} from "./provenance.js";
import {evidenceGraph} from "./lineage.js";
import {listIssues} from "./issues.js";
import {listLinks} from "./links.js";
import {feedbackContext} from "./feedback.js";

const tables={fact:"facts",judgment:"judgments",action:"actions",promise:"actions"};
const failure=(message,status=409)=>({ok:false,status,message});
const stale=()=>failure("记录或依据已改变，请刷新场次后再核对。");
const short=text=>{
  const value=String(text||"").replace(/\s+/g," ").trim();
  return value.length>68?value.slice(0,68)+"…":value;
};
const category=(table,row)=>table==="facts"?"fact":table==="judgments"?"judgment":row.kind==="promise"?"promise":"action";
function index(map,id,value) {
  if(!map.has(id))map.set(id,[]);
  map.get(id).push(value);
}

function addIssueImpacts(db,effects,add){
  const hits=db.prepare(`WITH ids AS (SELECT value FROM json_each(?))
    SELECT DISTINCT i.scope,i.subject_key,i.id FROM issue_events e JOIN issues i ON i.id=e.issue_id
    WHERE e.action_id IN ids OR EXISTS(
      SELECT 1 FROM json_each(e.refs) r WHERE json_extract(r.value,'$.id') IN ids
    ) OR EXISTS(
      SELECT 1 FROM json_each(e.candidate_refs) r WHERE json_extract(r.value,'$.id') IN ids
    )`).all(JSON.stringify([...effects.keys()]));
  const scopes=new Map();
  for(const {scope,subject_key:key,id} of hits){
    const token=JSON.stringify([scope,key]);
    if(!scopes.has(token))scopes.set(token,{scope,key,ids:new Set()});
    scopes.get(token).ids.add(id);
  }
  for(const {scope,key,ids} of scopes.values())for(const issue of listIssues(scope,key)){
    if(!ids.has(issue.id))continue;

    const start=Math.max(0,issue.events.findLastIndex(e=>e.kind==="result"));
    let depth=Infinity,evidence=false,action=false,candidate=false;
    const events=[];
    for(const [i,e] of issue.events.entries()){
      let hit=false;
      const include=id=>{
        if(!effects.has(id))return false;
        hit=true;
        depth=Math.min(depth,effects.get(id).depth+1);
        return true;
      };
      if(i>=start){
        for(const ref of e.refs)if(ref.available&&include(ref.id))evidence=true;
        if(e.action_available&&include(e.action_id))action=true;
      }
      for(const ref of e.candidate_refs)if(ref.available&&include(ref.id))candidate=true;
      if(hit)events.push(e.id);
    }
    if(events.length)add({kind:"issue",id:issue.id,scope,key,events:events.length,evidence,action,candidate},
      depth,action||evidence?"issue":"pointer",[issue.updated_at,events]);
  }
}

function addLinkImpacts(db,effects,add){
  if(!db.prepare(`WITH ids AS (SELECT value FROM json_each(?))
    SELECT 1 FROM fact_links WHERE status!='dismissed' AND (a_id IN ids OR b_id IN ids) LIMIT 1`)
    .get(JSON.stringify([...effects.keys()])))return;

  for(const link of listLinks()){
    if(link.status==="dismissed")continue;
    const ends=[link.a,link.b].filter(r=>effects.has(r.id));
    if(!ends.length)continue;
    const focus=ends.sort((a,b)=>effects.get(a.id).depth-effects.get(b.id).depth)[0];
    add({kind:"link",id:link.id,sessionId:focus.session_id,focus:focus.id,date:focus.date},
      effects.get(focus.id).depth+1,"link",[link.status,link.decided_at,link.a.revision,link.b.revision]);
  }
}

function followup(node){
  return node?.table==="actions"?{followup:true,scheduled:node.row.status==="open"}:{};
}

export function previewEvidenceImpact(request) {
  const {type,id,revision}=request || {};
  if (typeof type!=="string" || !Object.hasOwn(tables,type) || typeof id!=="string" || !/^[\w-]{1,128}$/.test(id) ||
      typeof revision!=="string" || !revision || revision.length>128)
    return failure("请提供要撤回的记录及当前版本。",400);
  const db=openDb();
  const version=db.prepare("SELECT data_version AS version FROM pragma_data_version");
  const before=version.get().version;
  const table=tables[type];
  const target=db.prepare(`SELECT t.* FROM ${table} t JOIN sessions s ON s.id=t.session_id
    WHERE t.id=? AND t.analysis_id=s.current_analysis_id AND s.in_rollup=1
    AND s.archived_at IS NULL AND s.temporary_view=0 AND t.origin!='clarification'
    AND (t.in_rollup=1 OR t.draft_state='review') AND length(trim(t.review_note))>0`).get(id);
  if(!target || target.revision!==revision || (type==="promise" && target.kind!=="promise"))return stale();
  const projected=project(db,table,target);

  return before===version.get().version?projected:stale();
}

function project(db,table,target) {
  const materials=materialSnapshot(db);

  const sessions=db.prepare(`SELECT id,date,title,current_analysis_id FROM sessions
    WHERE temporary_view=0 AND archived_at IS NULL ORDER BY date,id`).all();
  const names=new Map(sessions.map(s=>[s.id,{sessionId:s.id,title:short(s.title),date:s.date}]));
  const headers=analysisHeadersFor(sessions);
  const visible=new Map(),scoreRows=new Map();
  for(const [sid,{current,candidate}] of headers) {
    if(current)visible.set(current.id,{...current,kind:"report"});
    if(candidate)visible.set(candidate.id,{...candidate,kind:"candidate"});
  }
  for(const r of db.prepare("SELECT session_id,analysis_id,count(*) n FROM scores GROUP BY session_id,analysis_id").iterate()) {
    const aid=headers.get(r.session_id)?.current?.id;
    if(aid && (!r.analysis_id || r.analysis_id===aid))scoreRows.set(aid,(scoreRows.get(aid)||0)+r.n);
  }

  const records=new Map(),byReport=new Map(),dependents=new Map(),uses=new Map();
  for(const t of ["facts","judgments","actions"]) {
    for(const r of reviewedRows(db,t)){
      records.set(r.id,{table:t,row:r});
      index(byReport,r.analysis_id,r.id);
      for(const ref of parseBasedOn(r.based_on))index(dependents,ref,{id:r.id,reason:"reference"});
    }
  }
  for(const link of db.prepare("SELECT a_id,b_id,clarification_fact_id FROM fact_links WHERE status='resolved' AND clarification_fact_id IS NOT NULL").iterate()) {
    for(const ref of [link.a_id,link.b_id])index(dependents,ref,{id:link.clarification_fact_id,reason:"resolution"});
  }

  const agreements=new Set(JSON.parse(target.agreement_ids||"[]"));
  if(agreements.size && target.analysis_id)for(const key of byReport.get(target.analysis_id)||[]) {
    const {row,table:t}=records.get(key);
    if(key===target.id || row.origin==="clarification" || (table!=="actions" && t!=="actions"))continue;
    if(JSON.parse(row.agreement_ids||"[]").some(k=>agreements.has(k)))
      index(dependents,target.id,{id:key,reason:"agreement"});
  }
  const clarifications=new Map();
  for(const r of db.prepare("SELECT session_id,fact_id FROM clarifications WHERE category='business' AND status='clarified' AND fact_id IS NOT NULL").iterate())
    if(records.has(r.fact_id))index(clarifications,r.session_id,r.fact_id);
  for(const report of materials.reports.values()){
    for(const ref of report.refIds)index(uses,ref,{report,reason:"prior"});
    if(report.correction)for(const ref of clarifications.get(report.session)||[])
      index(uses,ref,{report,reason:"corrections"});
  }

  const effects=new Map(),reports=new Map(),queue=[];
  const hold=(id,depth,reason)=>{
    if(effects.has(id) || (id!==target.id && !records.has(id)))return;
    effects.set(id,{depth,reason});
    queue.push({id,depth});
  };
  hold(target.id,0,"source");
  for(const {id,depth,report,reason} of queue){
    if(report) {
      const next={...report,badRefs:new Set(report.badRefs),reasons:new Set(report.reasons)};
      next.reasons.add(reason);
      if(reason==="prior")next.badRefs.add(id);
      const simulated={reports:new Map([[report.id,next]])};
      for(const key of byReport.get(report.id)||[]){
        const node=records.get(key);
        if(!effects.has(key) && materialIssue(simulated,node.table,node.row))
          hold(key,depth+1,reason==="corrections"?"corrections":"context");
      }
      continue;
    }
    for(const link of dependents.get(id)||[])hold(link.id,depth+1,link.reason);
    for(const use of uses.get(id)||[]) {
      const key=use.report.id;
      if(!reports.has(key))reports.set(key,{depth:depth+1,reason:use.reason});
      if(reports.get(key)[use.reason])continue;
      reports.get(key)[use.reason]=true;
      queue.push({id,depth:depth+1,...use});
    }
  }

  const groups={direct:[],indirect:[],retained:[]},versions=new Map();
  const counts={report:0,candidate:0,fact:0,judgment:0,action:0,promise:0,insight:0,score:0,feedback:0};
  const add=(data,depth,reason,revision)=>{
    if(revision!=null)versions.set(data.kind+":"+data.id,revision);
    if(depth)counts[data.kind]=(counts[data.kind]||0)+1;
    groups[!depth?"retained":depth===1?"direct":"indirect"].push({...data,depth,reason});
  };
  for(const [aid,info] of reports){
    const a=visible.get(aid);
    if(!a || materialStatus(materials,aid).status==="stale")continue;
    add({...names.get(a.session_id),id:a.id,kind:a.kind,version:a.version},info.depth,info.reason);
  }
  for(const [key,{row,table:t}] of records){
    if(key===target.id || !(effects.has(key) || reports.has(row.analysis_id)))continue;
    const effect=effects.get(key);
    if(!effect && materialStatus(materials,row.analysis_id).status==="stale")continue;
    const kept=t==="actions"?"pledge":row.based_on?"other":"independent";
    add({...names.get(row.session_id),id:key,kind:category(t,row),text:short(row.content),...followup(records.get(key))},
      effect?.depth || 0,effect?.reason || kept,row.revision);
  }
  for(const [aid,count] of scoreRows){
    if(materialStatus(materials,aid).scoresStale)continue;
    const source=materials.scoreSources?.get(aid)?.source_id;
    const self=reports.get(aid),cause=self || reports.get(source);
    if(!cause)continue;
    const a=visible.get(aid);
    add({...names.get(a.session_id),id:aid,kind:"score",version:a.version,dimensions:count},
      cause.depth+(self?1:2),self?"score":"carried");
  }
  const graph=evidenceGraph(db);
  const linked=new Map();
  for(const x of db.prepare(`SELECT i.id,i.title,i.scope,i.subject_key,i.status,i.updated_at,e.evidence_id,e.checked_version
    FROM insights i JOIN insight_evidence e ON e.insight_id=i.id WHERE i.status IN ('confirmed','candidate')`).iterate())
    index(linked,x.id,x);
  for(const rows of linked.values()){
    const i=rows[0];
    const depth=Math.min(...rows.map(r=>effects.get(r.evidence_id)?.depth ?? Infinity));
    if(!Number.isFinite(depth) || rows.some(r=>!records.has(r.evidence_id) ||
      (r.status==="confirmed" && r.checked_version!==graph.version(r.evidence_id))))continue;
    add({id:i.id,title:short(i.title),scope:i.scope,key:i.subject_key,kind:"insight",status:i.status},depth+1,"insight",i.updated_at);
  }
  addIssueImpacts(db,effects,add);
  addLinkImpacts(db,effects,add);

  const anchors=new Map();
  for(const r of db.prepare("SELECT id,action_id,session_id,revision,anchor FROM feedback_threads WHERE action_id IS NOT NULL AND held=0").iterate()){
    const cause=effects.get(r.action_id);
    if(!cause || records.get(r.action_id)?.row.session_id!==r.session_id)continue;
    if(!anchors.has(r.action_id))
      anchors.set(r.action_id,feedbackContext({sessionId:r.session_id,actionId:r.action_id}).source?.stamp);
    if(anchors.get(r.action_id)!==r.anchor)continue;
    add({id:r.id,kind:"feedback",date:names.get(r.session_id)?.date},cause.depth+1,"feedback",r.revision);
  }
  const order=Object.keys(counts);
  for(const values of Object.values(groups))values.sort((a,b)=>a.depth-b.depth ||
    order.indexOf(a.kind)-order.indexOf(b.kind) || String(b.date||"").localeCompare(String(a.date||"")) || a.id.localeCompare(b.id));

  const current={id:target.id,kind:category(table,target),revision:target.revision,...followup(records.get(target.id))};
  const stamp=createHash("sha256").update(JSON.stringify([current,groups,[...versions].sort()])).digest("hex");
  return {ok:true,stamp,target:current,
    counts,groups,total:groups.direct.length+groups.indirect.length};
}
