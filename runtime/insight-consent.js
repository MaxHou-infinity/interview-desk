import {createHash,randomUUID} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {getAgyStatus} from "./agy.js";
import {getConfig} from "./config.js";
import {openDb,workspaceId} from "./db.js";
import {readWithMaterials} from "./analysis-materials.js";

const pending=new WeakMap();
const timely=(t,now=Date.now())=>t&&now>=t.at&&now<t.until&&performance.now()<t.deadline;
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const bad=(message,status=400,error="invalid_selection")=>({ok:false,status,error,message});
const changed=()=>bad("对象、依据、模型或资料库有变化，请重新选择并核对。",409,"stale_evidence");
const denied=()=>bad("需要重新核对本次清单并授权。上次预览可能已使用或超过十分钟。",409,"preview_required");
const only=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const tokens=(list,max)=>Array.isArray(list)&&list.length>0&&list.length<=max&&
  new Set(list).size===list.length&&list.every(v=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v));
export const renderInsightPrompt=(template,{inputPath,outputPath})=>template
  .replaceAll("{{INPUT_PATH}}",inputPath).replaceAll("{{OUTPUT_PATH}}",outputPath);
const promptPaths={inputPath:"input.txt",outputPath:"output.json"};
export function delivery(cfg){
  const status=getAgyStatus(cfg);
  let file=null;
  if(status.configured){
    const st=fs.statSync(cfg.agyPath);
    file=[fs.realpathSync(cfg.agyPath),st.ino,st.ctimeMs,st.size];
  }
  return {configured:status.configured,model:status.model,identity:hash([cfg.dataDir,status.path,file])};
}
function transaction(fn){
  const db=openDb();
  return readWithMaterials(db,()=>fn(db),changed);
}

export function insightConsent(build){
  function insightOptions(input={}){
    if(!only(input,[]))return bad("请从对象清单开始选择。");
    return transaction(db=>{
      const {configured,model}=delivery(getConfig());
      const {options,blockedSessions}=build();
      return {ok:true,workspaceId:workspaceId(db),configured,model,options,blockedSessions};
    });
  }
  function selected(db,input,full){
    if(!tokens(input.selection,200)||full&&!tokens(input.items,3000))
      return bad("请选择 1 至 200 个对象，逐项核对材料。本次最多使用 3000 条记录。");
    if(input.workspaceId!==workspaceId(db))return changed();
    const data=build({selection:new Set(input.selection),items:full?new Set(input.items):null});
    if(data.options.length!==input.selection.length||data.options.some(s=>!s.total)||
       (full&&data.materials.length!==input.items.length))return changed();
    return {ok:true,data};
  }
  function insightMaterials(input){
    if(!only(input,["workspaceId","selection"]))return bad("请选择有效对象。");
    return transaction(db=>{
      const result=selected(db,input,false);
      if(!result.ok)return result;
      return {ok:true,workspaceId:input.workspaceId,selection:input.selection,items:result.data.materials};
    });
  }
  function prepare(input){
    return transaction(db=>{
      const result=selected(db,input,true);
      if(!result.ok)return result;
      const cfg=getConfig(),target=delivery(cfg);
      const template=fs.readFileSync(path.join(cfg.promptsDir,"insight-prompt-template.md"),"utf8");
      const prompt=renderInsightPrompt(template,promptPaths);
      const {data}=result;
      return {ok:true,data,prompt,template,target,
        stamp:hash([input.workspaceId,input.selection,input.items,data.snapshot,data.text,target,prompt])};
    });
  }
  function previewInsights(input){
    if(!only(input,["workspaceId","selection","items"]))return bad("请核对本次对象与材料。");
    const result=prepare(input);
    if(!result.ok)return result;
    const db=openDb(),at=Date.now();
    const queue=pending.get(db)||new Map();
    for(const [k,d] of queue)if(!timely(d,at))queue.delete(k);
    if(queue.size>=64)queue.delete(queue.keys().next().value);
    const ticket=randomUUID(),until=at+600000;
    queue.set(ticket,{at,until,deadline:performance.now()+600000,stamp:result.stamp});
    pending.set(db,queue);
    return {ok:true,workspaceId:input.workspaceId,selection:input.selection,items:input.items,
      configured:result.target.configured,model:result.target.model,text:result.data.text,prompt:result.prompt,
      scopeCount:result.data.scopeMap.size,evidenceCount:result.data.materials.length,
      ticket,expiresAt:new Date(until).toISOString()};
  }
  function claimInsightConsent(input){
    if(!only(input,["ticket","authorized","workspaceId","selection","items"])||
      input.authorized!==true||typeof input.ticket!=="string")return denied();
    const queue=pending.get(openDb()),ticket=queue?.get(input.ticket);
    if(!ticket)return denied();
    queue.delete(input.ticket);
    if(!timely(ticket))return denied();
    const query={workspaceId:input.workspaceId,selection:input.selection,items:input.items};
    const result=prepare(query);
    if(!result.ok||result.stamp!==ticket.stamp)return changed();
    return {ok:true,grant:{...ticket,query:structuredClone(query)}};
  }
  function checkInsightPlan(grant,{started=false}={}){
    if(!grant || !started&&!timely(grant))return denied();
    const result=prepare(grant.query);
    return result.ok&&result.stamp===grant.stamp?result:changed();
  }
  return {insightOptions,insightMaterials,previewInsights,claimInsightConsent,checkInsightPlan};
}
