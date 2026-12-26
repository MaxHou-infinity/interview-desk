import {openDb} from "./db.js";
import {listItems} from "./analytics.js";
import {isNonObligationKind} from "./parse-facts.js";
import {availableEvidence} from "./review.js";
import {materialSnapshot,materialIssue} from "./analysis-materials.js";
import {localOnlyReason} from "./provenance.js";

const PAGE=12, CHOICES=10, NATIVE_LIMIT=40;
const filters=["q","type","speaker","dept","session_id","tag","origin","rollup","from","to"];
const fail=(message,status=400)=>({ok:false,status,message});
const sessionOrder=" ORDER BY date DESC,created_at DESC,rowid";
const unarchived=" FROM sessions WHERE archived_at IS NULL";
const titles="SELECT id,date,title"+unarchived;

function picker(db,input){
  const q=(input.q||"").trim();
  const clause=q?" AND instr(lower(coalesce(date,'')||' '||title),lower(?))>0":"";
  const args=q?[q]:[];
  const count=db.prepare("SELECT count(*) n"+unarchived+clause).get(...args).n;
  const page=Math.min(input.page||1,Math.max(1,Math.ceil(count/CHOICES)));
  const sessions=db.prepare(titles+clause+sessionOrder+" LIMIT ? OFFSET ?")
    .all(...args,CHOICES,(page-1)*CHOICES);
  return {ok:true,page,count,sessions,limit:CHOICES};
}

function controls(db,input){
  const {count,temporary,legacy}=db.prepare("SELECT count(*) count,count(*) FILTER(WHERE temporary_view=1) temporary,"+
    "count(*) FILTER(WHERE temporary_view=1 AND EXISTS(SELECT 1 FROM analyses a WHERE a.session_id=sessions.id "+
    "AND a.prompt_version='legacy-import-undecided' AND a.content_md IS NOT NULL)) legacy"+unarchived).get();
  const sessions=count<=NATIVE_LIMIT?db.prepare(titles+sessionOrder).all():
    input.session_id?db.prepare(titles+" AND id=?").all(input.session_id):[];
  return {sessions,sessionCount:count,meta:{sandbox:Boolean(input.sandbox&&legacy),
    temporarySessionCount:temporary,legacySessionCount:input.sandbox?legacy:0}};
}

function pageDetails(db,items){
  const meta=new Map();
  for(const [table,types] of [["facts",["fact"]],["judgments",["judgment"]],["actions",["action","promise"]]]){
    const ids=items.filter(it=>types.includes(it.type)).map(it=>it.id);
    if(!ids.length)continue;
    const fields=table==="actions"?"t.original_kind":"coalesce(t.speech_note,'')<>'' AS speech";
    const read=db.prepare("SELECT t.id,t.analysis_id,t.source_ref,t.in_rollup,t.review_warning,"+fields+",s.in_rollup AS included,s.temporary_view,"+
      "t.analysis_id=coalesce((SELECT id FROM analyses WHERE id=s.current_analysis_id AND session_id=s.id),"+
      "(SELECT id FROM analyses WHERE session_id=s.id AND status='committed' AND content_md IS NOT NULL "+
      "ORDER BY version DESC LIMIT 1)) AS adopted FROM "+table+" t JOIN sessions s ON s.id=t.session_id "+
      "WHERE s.archived_at IS NULL AND t.id IN (SELECT value FROM json_each(?))");
    for(const row of read.iterate(JSON.stringify(ids)))meta.set(row.id,{...row,table});
  }
  let materials,valid;
  for(const item of items){
    const row=meta.get(item.id);
    if(row?.review_warning)item.review_warning=row.review_warning;
    if(row){
      item.local_only=localOnlyReason(row.table,{...item,source_ref:row.source_ref});
      if(!item.in_rollup&&(materials??=materialSnapshot(db)).blocked.has(item.id)){
        delete item.attributionHeld;
        item.review_note=false;
        item.draft_state="review";
        item.review_warning=materialIssue(materials,row.table,{...item,...row})||"分析依据已变化。请在本场重新核对。";
      }
    }
    item.editable=Boolean(row&&!row.temporary_view&&item.editable);
    item.canReview=Boolean(item.editable&&row.included&&row.adopted&&item.origin!=="clarification"&&
      (row.in_rollup||item.draft_state==="review")&&!isNonObligationKind(item.kind)&&!isNonObligationKind(row.original_kind));
    if(row?.speech)item.speechCheck=true;
    if(!row?.adopted&&!item.in_rollup&&item.draft_state==="active")
      item.review_warning="当前候选稿尚未采用，仅供本场核对。";
    if(!item.in_rollup&&item.basis?.length){
      valid??=availableEvidence(db);
      item.basis=item.basis.map(x=>valid.has(x.id)?x:{unavailable:true,content:"请回到原场次重新核对。"});
    }

    for(const k of ["outcome","completed_at","based_on","deptKeys"])delete item[k];
    if(item.links?.length)item.links=item.links.map(({id,relation,status,clarification_fact_id,other})=>({
      id,relation,status,clarification_fact_id,other:{id:other.id,date:other.date,session_id:other.session_id,
        session_title:other.session_title,snippet:other.snippet}
    }));
  }
}

function page(db,input){
  const opts={...input,query:input.q,sessionId:input.session_id,limit:PAGE,offset:((input.page||1)-1)*PAGE};
  let data=listItems(opts);
  const page=Math.min(input.page||1,Math.max(1,Math.ceil(data.total/PAGE)));
  if(page!==(input.page||1)&&data.total)data=listItems({...opts,offset:(page-1)*PAGE});
  pageDetails(db,data.items);
  const {speakers,depts}=data.facets;
  data.facets={speakers,depts};
  return {ok:true,data,page,...controls(db,input)};
}

export function itemPage(input={}){
  if(!input||typeof input!=="object"||Array.isArray(input)||
    Object.keys(input).some(k=>!(input.picker?["picker","q","page"]:[...filters,"page","sandbox"]).includes(k))||
    input.picker!==undefined&&input.picker!=="session"||
    input.sandbox!==undefined&&typeof input.sandbox!=="boolean"||
    input.page!==undefined&&(!Number.isSafeInteger(input.page)||input.page<1||input.page>10000000)||
    filters.some(k=>input[k]!==undefined&&(typeof input[k]!=="string"||input[k].length>4096||input[k].includes("\0"))))
    return fail("请核对事实库筛选条件。");
  const db=openDb();
  const read=input.picker?picker:page;
  if(db.isTransaction)return read(db,input);

  const version=db.prepare("SELECT total_changes() AS writes,data_version AS external FROM pragma_data_version");
  for(let i=0;i<2;i++){
    const before=version.get();
    const result=read(db,input);
    const after=version.get();
    if(before.writes===after.writes&&before.external===after.external)return result;
  }
  return fail("资料正在变动，请刷新后再看。",409);
}
