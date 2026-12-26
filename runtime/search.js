import {createHash} from "node:crypto";
import {workspaceId,nowIso} from "./db.js";
import {parsedTranscriptOf,personSubjectKey} from "./views.js";
import {staleInsightJson} from "./review.js";
import {materialSnapshot,materialStatus} from "./analysis-materials.js";
import {analysisHeadersFor} from "./analysis-state.js";

const kinds=["session","item","person","analysis","pending","insight","study"];
const labels={session:"场次",item:"事实 / 判断 / 行动",person:"人员",analysis:"分析稿",pending:"待确认",insight:"洞察",study:"研究专题"};
const encode=encodeURIComponent;
const hash=state=>createHash("sha256").update(JSON.stringify(state)).digest("hex");
const version="(SELECT transcript FROM source_revisions WHERE session_id=s.id) AS source_revision";
const roster="(SELECT revision FROM roster_revision WHERE id=1) AS roster";
const rows={
  session:`SELECT s.id,s.date,s.title,s.status,s.temporary_view,s.in_rollup,s.current_analysis_id,s.original_text,${version}
    FROM sessions s WHERE s.archived_at IS NULL`,
  analysis:`SELECT a.id,a.session_id,a.version,a.status,a.content_md,s.date,s.title,s.current_analysis_id,s.temporary_view,s.in_rollup,${version}
    FROM analyses a JOIN sessions s ON s.id=a.session_id WHERE s.archived_at IS NULL`,
  person:`SELECT p.id,p.name,p.employee_id,p.dept_l1,p.dept_l2,p.roster_active,${roster} FROM people p WHERE 1`,
  pending:`SELECT p.id,p.type,p.payload_json,p.status,p.resolved_at,${roster} FROM pending_confirmations p WHERE 1`,
  insight:`SELECT i.id,i.scope,i.subject_key,i.title,i.claim,i.updated_at,${roster}
    FROM insights i WHERE i.status='confirmed'`,
  study:`SELECT s.id,s.title,s.state,s.revision FROM studies s WHERE s.state<>'closed'`
};

function versions(db,records){
  if(!records.length)return records;
  const snapshot=materialSnapshot(db);
  const sessions=new Map(records.map(r=>[r.session_id,{id:r.session_id,current_analysis_id:r.current_analysis_id,temporary_view:r.temporary_view}]));
  const headers=analysisHeadersFor([...sessions.values()]);
  for(const r of records){
    const {current,candidate}=headers.get(r.session_id);
    const material=materialStatus(snapshot,r.id);
    const report=snapshot.reports.get(r.id);
    r.inputs=[current?.id,candidate?.id,material,report?.refs,report?.correction];
    r.badge=r.temporary_view?"临时查看":current?.id===r.id&&!r.in_rollup?"已退出累计 · 仅回看":
      material.status==="stale"?"依据已失效 · 仅回看":current?.id===r.id&&r.status==="committed"?"当前版":
      candidate?.id===r.id?"候选稿":"历史版 · 仅回看";
    if(material.status==="historical")r.badge+=" · 未记录来源清单";
  }
  return records;
}

function stable(db,fn,onChange){
  if(db.isTransaction)return fn();
  const stamp=db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version");
  for(let attempt=0;attempt<2;attempt++){
    const start=stamp.get(),result=fn(),end=stamp.get();
    if(start.local===end.local&&start.external===end.external)return result;
  }
  return onChange;
}

const recordVersion=`SELECT t.revision,t.session_id,${version} FROM %table% t JOIN sessions s ON s.id=t.session_id
  WHERE t.id=? AND s.archived_at IS NULL`;

export function sessionTarget(db,id,segment){
  if(typeof id!=="string" || !Number.isSafeInteger(segment) || segment<0)return null;
  return targets(db)("session",db.prepare(rows.session+" AND s.id=?").get(id),segment,true);
}

function targets(db){
  let revisions,outdated;
  return (kind,r,segment,fromCoverage=false)=>{
    if(!r)return null;
    let base,stamp=r;
    switch(kind){
      case "session":
        base="#/sessions/"+encode(r.id);
        if(segment!==undefined)base+="?tab=transcript"+(segment===null?"":"&seg="+segment);
        break;
      case "analysis":
        base="#/sessions/"+encode(r.session_id)+"?tab=doc&ver="+r.version+"&analysis="+encode(r.id);
        break;
      case "item": {
        revisions??=db.prepare(["facts","judgments","actions"].map(t=>recordVersion.replace("%table%",t)).join(" UNION ALL "));
        const sources=revisions.all(r.id,r.id,r.id);
        if(sources.length!==1||sources[0].session_id!==r.session_id)return null;
        stamp=[r.id,r.type,r.content,r.speaker,r.session_title,r.status,r.due,sources[0]];
        const tab=r.type==="promise"||r.type==="action"?"actions":"items";
        base="#/sessions/"+encode(r.session_id)+"?tab="+tab+"&focus="+encode(r.id);
        break;
      }
      case "person":base="#/insights/person/"+encode(r.id);break;
      case "pending":base="#/pending?focus="+encode(r.id);break;
      case "study":base="#/studies/"+encode(r.id);break;
      case "insight":{
        outdated??=new Set(JSON.parse(staleInsightJson(db)));
        if(outdated.has(r.id))return null;
        if(r.scope==="dept")base="#/insights/dept?key="+encode(r.subject_key)+"&focus="+encode(r.id);
        else if(r.scope==="person"){
          const people=db.prepare("SELECT id FROM people WHERE id=? OR name=? LIMIT 2").all(r.subject_key,r.subject_key);
          if(people.length!==1||personSubjectKey(db,people[0].id)!==r.subject_key)return null;
          base="#/insights/person/"+encode(people[0].id)+"?focus="+encode(r.id);
        }else return null;
        break;
      }
      default:return null;
    }
    if(fromCoverage){

      const meta=db.prepare(`SELECT revision,(SELECT revision FROM journey_marks WHERE kind='scope' AND key='all') AS scope
        FROM roster_revision WHERE id=1`).get();
      const decisions=db.prepare(`SELECT id,payload_json FROM pending_confirmations
        WHERE type='speaker_assign' AND status='assign' ORDER BY id`).all();
      stamp=["coverage",stamp,nowIso().slice(0,10),meta,hash(decisions)];
    }
    const proof=hash([workspaceId(db),kind,base,stamp]);
    return base+(base.includes("?")?"&":"?")+"found="+kind+"&proof="+proof;
  };
}

export function verifyTarget(db,{href}={},active){
  if(typeof href!=="string"||href.length>8192||!href.startsWith("#/"))return false;
  const [path,query]=href.split("?");
  const params=new URLSearchParams(query),kind=params.get("found");
  if(!kinds.includes(kind)||!/^[0-9a-f]{64}$/.test(params.get("proof")||""))return false;
  let id;
  try{
    id=kind==="analysis"?params.get("analysis"):["item","insight","pending"].includes(kind)?
      params.get("focus"):decodeURIComponent(path.split("/").at(-1));
  }catch{return false;}
  if(!id)return false;
  const segment=params.get("tab")==="transcript"?params.get("seg"):undefined;
  return stable(db,()=>{
    const alias={session:"s",analysis:"a",person:"p",pending:"p",study:"s",insight:"i"}[kind];
    const record=kind==="item"?active().find(r=>r.id===id):db.prepare(rows[kind]+" AND "+alias+".id=?").get(id);
    if(kind==="analysis"&&record)versions(db,[record]);
    const target=targets(db);
    if(target(kind,record,segment)===href)return true;
    return kind==="session"&&/^\d+$/.test(segment)&&target(kind,record,segment,true)===href;
  },false);
}

function snippet(content,q){
  const i=content.toLowerCase().indexOf(q);
  if(i<0)return content.slice(0,92);
  const start=Math.max(0,i-46),end=Math.min(content.length,i+q.length+46);
  return (start?"…":"")+content.slice(start,end)+(end<content.length?"…":"");
}
function find(db,q,limit,include,active){
  const groups=[],needle=q.toLowerCase(),target=targets(db);

  const direct=/^\p{Script=Han}+$/u.test(q);
  const term=direct?q:"%"+q.replace(/[\\%_]/g,c=>"\\"+c)+"%";
  function collect(kind,columns,order,render){
    if(!include.has(kind))return;
    const clause=columns.map(c=>direct?"instr("+c+",?)>0":c+" LIKE ? ESCAPE '\\'").join(" OR ");
    const sql=rows[kind]+" AND ("+clause+") ORDER BY "+order+(kind==="insight"?"":" LIMIT ?");
    const args=columns.map(()=>term);
    if(kind!=="insight")args.push(limit);
    const items=[];
    const stmt=db.prepare(sql);
    const matches=kind==="analysis"?versions(db,stmt.all(...args)):stmt.iterate(...args);
    for(const row of matches){
      const {segment,...card}=render(row);
      const href=target(kind,row,segment);
      if(href)items.push({id:row.id,...card,href});
      if(items.length===limit)break;
    }
    if(items.length)groups.push({kind,label:labels[kind],items});
  }
  collect("session",["s.title","s.original_text"],"s.date DESC",r=>{
    let segment,info="";
    if(!r.title.toLowerCase().includes(needle)){
      const hit=parsedTranscriptOf(r)?.segments.find(x=>[x.text,x.speakerRaw,x.timecode].some(v=>v?.toLowerCase().includes(needle)));
      segment=hit?.index??null;
      info=hit?["原话位置",hit.timecode].filter(Boolean).join(" · "):"命中在原始文字中";
    }
    return {title:r.title,sub:[r.date,r.temporary_view?"临时查看":r.in_rollup?"已累计":r.status].filter(Boolean).join(" · "),snippet:info,segment};
  });
  if(include.has("item")){
    const items=[];
    for(const it of active(q)){
      if(![it.content,it.speaker,it.session_title].some(x=>x?.toLowerCase().includes(needle)))continue;
      const href=target("item",it);
      if(!href)continue;
      const type={fact:"事实",judgment:"判断",promise:"承诺",action:"行动"}[it.type];
      const safeTitle=["已核实"+type,/^\d{1,2}:\d{2}(?::\d{2})?$/.test(it.timepoint)?it.timepoint:null].filter(Boolean).join(" · ");
      items.push({id:it.id,title:it.content.slice(0,40),safeTitle,sub:[it.date,it.session_title,it.speaker].filter(Boolean).join(" · "),
        snippet:snippet(it.content,needle),type:it.type,href});
      if(items.length===limit)break;
    }
    if(items.length)groups.push({kind:"item",label:labels.item,items});
  }
  collect("person",["p.name","p.employee_id","p.dept_l1","p.dept_l2"],"p.name",r=>({
    title:r.name,sub:[r.employee_id,[r.dept_l1,r.dept_l2].filter(Boolean).join("/"),r.roster_active===0?"已不在当前花名册":""].filter(Boolean).join(" · "),snippet:""
  }));
  collect("analysis",["a.content_md"],"a.created_at DESC",r=>({
    title:r.title+" · 第 "+r.version+" 版",sub:[r.date,r.badge].filter(Boolean).join(" · "),snippet:"命中在单场分析稿中，请核对原文"
  }));
  collect("pending",["p.payload_json"],"p.created_at DESC",r=>{
    const safeTitle=r.type==="speaker_assign"?"说话人归属":r.type==="same_person"?"同一人确认":"人员确认";
    let title=safeTitle;
    try{
      const p=JSON.parse(r.payload_json);
      if(Array.isArray(p.names))title=p.names.filter(x=>typeof x==="string").join(" / ")||title;
      else if(typeof p.label==="string")title=p.label||title;
    }catch{}
    return {title,safeTitle,sub:r.status==="pending"?"待确认":"已处理",snippet:""};
  });
  collect("insight",["i.title","i.claim"],"i.updated_at DESC",r=>({
    title:r.title,safeTitle:r.scope==="dept"?"部门洞察":"员工洞察",
    sub:[r.scope==="dept"?"部门":"人员",r.subject_key,"已确认"].join(" · "),snippet:r.claim
  }));
  collect("study",["s.title"],"s.updated_at DESC",r=>({title:r.title,sub:r.state==="trial"?"试验中":"研究中",snippet:""}));
  return {ok:true,query:q,groups,total:groups.reduce((n,g)=>n+g.items.length,0)};
}

export function queryLocal(db,b,active){
  const limit=b?.limit===undefined?8:b.limit,include=b?.kinds===undefined?kinds:b.kinds;
  if(typeof b?.q!=="string"||b.q.length>120||b.q.includes("\0")||!Number.isSafeInteger(limit)||limit<1||limit>30||
     (b.sandbox!==undefined&&typeof b.sandbox!=="boolean")||!Array.isArray(include)||!include.length||
     include.length>kinds.length||new Set(include).size!==include.length||include.some(k=>!kinds.includes(k))||
     Object.keys(b).some(k=>!["q","limit","sandbox","kinds"].includes(k)))
    return {ok:false,status:400,error:"invalid_search",message:"请核对搜索范围和关键词，最多 120 字。"};
  const q=b.q.trim();
  if(!q)return {ok:true,query:q,groups:[],total:0};
  return stable(db,()=>find(db,q,limit,new Set(include),active),{
    ok:false,status:409,error:"changed_search",message:"资料刚有变化，请重新查找。"
  });
}
