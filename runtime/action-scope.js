import {materialHash,materialSnapshot} from "./analysis-materials.js";
import {reviewedRows} from "./review.js";
import {resolveReferences} from "./time-reference.js";
import {supportsPromise,scopedActionDue,sourceDateDisagrees} from "./action-date.js";
import {parseTranscript} from "./transcript.js";
import {buildLabelResolver,createRecordResolver} from "./rollups.js";
import {speakerOwners} from "./identity.js";
import {speakerMatch,primarySpeaker} from "./speaker-match.js";
import {isSelfLabel,SELF_PRIMARY} from "./people.js";

const unassigned=reason=>({assigned:false,reason,owner:null,self:false,personId:null,personKey:null,
  dept:null,timecode:null,segment:null});
const primarySelf=label=>{
  const name=primarySpeaker(label)||label;
  return name!=="你"&&SELF_PRIMARY.has(name)&&isSelfLabel(label);
};

function unchanged(row){
  if(!row.agreement_seal)return false;
  try{
    const [content,owner,due,kind]=JSON.parse(row.agreement_seal);
    return owner===row.owner&&content===row.content&&kind===row.kind&&(!row.due||row.due===due);
  }catch{return false;}
}

export function assignmentCheck(db){
  let assignments;
  const keyOf=(...xs)=>JSON.stringify(xs);
  function directAssignment(sid,person,label){
    if(!assignments){
      assignments=new Set();
      for(const r of db.prepare("SELECT payload_json FROM pending_confirmations WHERE type='speaker_assign' AND status='assign'").iterate()){
        let p;
        try{p=JSON.parse(r.payload_json);}catch{continue;}
        if(!Array.isArray(p?.sessionIds)||p.sessionIds.length!==1||!Array.isArray(p.confirmedLinkedSessions)||
          p.confirmedLinkedSessions.length!==1||p.sessionIds[0]!==p.confirmedLinkedSessions[0])continue;
        if(p.confirmedEmployeeId)assignments.add(keyOf(p.sessionIds[0],p.confirmedPersonId,p.confirmedEmployeeId,p.label));
      }
    }
    return assignments.has(keyOf(sid,person.id,person.employee_id,label));
  }
  return directAssignment;
}

const locations=new WeakMap();
const evidenceKeys=["owner","due","original_kind","timepoint","analysis_id","analysis_version","agreement_seal","source_times","source_segments"];
function sameItem(row,item) {
  return item?.session_id===row.session_id&&item.revision===row.revision&&item.content===row.content&&item.kind===row.kind&&
    evidenceKeys.every(k=>!Object.hasOwn(item,k)||item[k]===row[k]);
}

function locator(db,snapshot){
  let reader,scene;
  let positions=locations.get(snapshot);
  if(!positions&&snapshot.sources){
    positions=new Map();
    locations.set(snapshot,positions);
  }
  return (row,actor)=>{
    const sid=row.session_id;
    const source=snapshot.sources?.get(sid);
    const key=source?.stamp&&source.transcript&&row.revision
      ?materialHash([sid,source.date,source.stamp,source.transcript,row.id,row.revision,row.content,...evidenceKeys.map(k=>row[k])])
      :null;
    const saved=key&&positions.get(key);
    if(saved)return {raw:actor,...saved};
    if(scene?.id!==sid){
      reader??=db.prepare("SELECT id,date,current_analysis_id,original_text FROM sessions WHERE id=? AND in_rollup=1 AND archived_at IS NULL AND temporary_view=0");
      const session=reader.get(sid);
      if(!session?.original_text)return null;
      scene={id:sid,date:session.date,analysis:session.current_analysis_id,...parseTranscript(session.original_text)};
    }
    const {date,segments,header}=scene;
    const {issue,matched}=resolveReferences("actions",row,segments);
    if(issue||scene.analysis!==row.analysis_id||!matched.length||!supportsPromise(row,matched,segments,date)||
      (row.due&&(sourceDateDisagrees(header?.dateLine,date)||scopedActionDue(row.content,date,matched,segments)!==row.due)))return null;
    const own=matched.filter(s=>speakerMatch(actor,s));
    if(!own.length||new Set(own.map(s=>s.speakerRaw||s.speaker)).size!==1)return null;
    const raw=own[0].speaker;

    const position=own.length===1?{timecode:own[0].timecode,segment:own[0].index}:{timecode:null,segment:null};

    if(key&&raw===actor&&positions.size<4096)positions.set(key,position);
    return {raw,...position};
  };
}

export function actionScope(db,{approvedRows}={}){
  let valid,allowed,locate,resolve,labels,owners,knownNames,history;
  let check,stamp,snapshot;
  const directAssignment=assignmentCheck(db);
  function originalName(person,label){
    history??=db.prepare("SELECT 1 FROM roster_history WHERE person_id=? AND json_valid(before_json) AND json_extract(before_json,'$[1]')=? LIMIT 1");
    return Boolean(history.get(person.id,label));
  }
  function prepareRoster(){
    const people=db.prepare("SELECT id,name,employee_id,dept_l1,dept_l2 FROM people").all();
    const aliases=db.prepare("SELECT person_id,alias FROM person_aliases").all();
    const links=db.prepare("SELECT session_id,person_id,role FROM session_people").all();
    owners=speakerOwners(db);
    knownNames=new Set([...people.map(p=>p.name),...aliases.map(a=>a.alias)]);
    labels=buildLabelResolver(people,aliases,owners);
    resolve=createRecordResolver({links,confirmedOwner:directAssignment},labels);
  }
  function current(item){

    check??=db.prepare(`SELECT total_changes() local,data_version external,r.revision roster,
      a.revision,v.transcript FROM actions a JOIN sessions s ON s.id=a.session_id
      LEFT JOIN source_revisions v ON v.session_id=s.id
      CROSS JOIN roster_revision r CROSS JOIN pragma_data_version
      WHERE a.id=? AND r.id=1 AND a.in_rollup=1 AND a.draft_state IS NULL
        AND a.analysis_id=s.current_analysis_id AND s.in_rollup=1 AND s.archived_at IS NULL`);
    const v=check.get(item.id);
    if(!v||v.revision!==item.revision)return false;
    const source=snapshot?.sources?.get(item.session_id);
    if(source&&source.transcript!==v.transcript)return false;
    const now=[db.isTransaction,v.local,v.external,v.roster].join("/");
    stamp??=now;
    return now===stamp;
  }
  function assign(item){
    if(!valid){
      if(approvedRows!==undefined){
        const rows=Array.isArray(approvedRows)?approvedRows:[];
        allowed=new Map(rows.filter(r=>r?.kind==="promise").map(r=>[r.id,r]));
      }
      const only=allowed?.size===1?item.session_id:null;
      valid=new Map(reviewedRows(db,"actions",only).filter(x=>x.kind==="promise").map(x=>[x.id,x]));
      snapshot=materialSnapshot(db);
      locate=locator(db,snapshot);
    }
    const row=valid.get(item.id);
    if(!row||allowed&&!allowed.has(item.id))return unassigned("not_reviewed");
    if(!sameItem(row,item)||allowed&&!sameItem(row,allowed.get(item.id))||
       row.original_kind!=="promise"||!unchanged(row))return unassigned("changed");
    const actor=row.owner?.trim();
    if(!actor)return unassigned("missing_owner");
    if(actor.includes("、"))return unassigned("joint");
    const sid=row.session_id;
    const hit=locate(row,actor);
    if(!hit)return unassigned("source");
    const {raw,...position}=hit;
    if(!resolve)prepareRoster();
    if(isSelfLabel(actor)||isSelfLabel(raw)){
      if(![raw,actor].every(s=>primarySelf(s)&&!knownNames.has(s)&&!knownNames.has(primarySpeaker(s))&&!owners.get(sid)?.has(s)))return unassigned("identity");
      return {assigned:true,self:true,owner:"访谈人",personKey:"访谈人",personId:null,dept:null,reason:null,...position};
    }
    const {person,key,dept}=resolve({speaker:actor,session_id:sid});
    if(!person||!person.employee_id?.trim())return unassigned("identity");

    const name=primarySpeaker(actor)||actor;
    const bound=owners.get(sid)?.get(actor)===person.id;
    const explicit=bound&&directAssignment(sid,person,actor);
    if(labels.shared(person.name)&&!explicit)return unassigned("identity");
    if(name!==person.name&&!explicit&&(!bound||!originalName(person,name)))return unassigned("identity");
    if(raw!==actor){
      const other=labels.resolve(raw,sid);
      if(other.ambiguous||other.person&&other.person.id!==person.id)return unassigned("identity");
    }
    const owner=labels.shared(person.name)?person.name+" · "+person.employee_id:person.name;
    return {assigned:true,self:false,owner,personKey:key,personId:person.id,dept,reason:null,...position};
  }
  return item=>{
    if(item?.kind!=="promise")return unassigned("not_promise");
    if(typeof item.id!=="string"||typeof item.session_id!=="string")return unassigned("not_reviewed");
    if(!current(item))return unassigned(stamp?"changed":"not_reviewed");
    const result=assign(item);
    return result.assigned&&!current(item)?unassigned("changed"):result;
  };
}

export function actionOwner(scope){
  return {owner:scope.owner,ownerId:scope.personId,ownerAssigned:scope.assigned,ownerSelf:scope.self,ownerReason:scope.reason};
}
