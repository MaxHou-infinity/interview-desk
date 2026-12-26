import {post} from "./core.js";

export async function verifyTarget(href,query){
  if(!/^[0-9a-f]{64}$/.test(query.proof||"")||!query.found)return false;

  if(query.found==="analysis"&&query.raw==="1")href=href.replace(/&raw=1$/,"");
  const result=await post("/api/search-target",{href});
  return result.ok===true&&result.valid===true;
}

export function targetAvailable({params,query},d){
  const {found,focus,seg}=query;
  if(["analysis","session","item"].includes(found)){
    const s=d.detail?.session;
    if(!s||s.id!==params.id||s.archived_at)return false;
    if(found==="session")return d.tab==="overview"||d.tab==="transcript"&&d.transcript&&
      (seg===undefined||/^\d+$/.test(seg)&&d.transcript.segments[Number(seg)]!=null);
    if(found==="analysis"){
      const a=d.analysis;
      return d.tab==="doc"&&a?.session_id===s.id&&a.id===query.analysis&&String(a.version)===query.ver&&
        a.content_md&&d.detail.analyses.some(x=>x.id===a.id&&x.version===a.version&&x.status===a.status);
    }
    const rows=d.tab==="actions"?d.detail.actions:d.tab==="items"?[...d.detail.facts,...d.detail.judgments]:[];
    return rows.some(x=>x.id===focus&&x.session_id===s.id);
  }
  if(found==="pending")return d.items?.some(x=>x.id===focus);
  if(found==="person")return d.detail?.person?.id===params.key;
  if(found==="insight"){
    if(params.key&&d.detail?.person?.id!==params.key)return false;
    return d.detail?.insights?.some(x=>x.id===focus&&x.status==="confirmed");
  }
  return found==="study"&&d.study?.id===params.id;
}

export function targetFragment(html,query){
  const template=document.createElement("template");
  template.innerHTML=html;
  const selectors={item:".item[data-id]",pending:"[data-pending-id]",insight:".insight-card[data-insight-id]"};
  const selector=selectors[query.found];
  let el;
  if(selector){
    const found=Array.from(template.content.querySelectorAll(selector))
      .filter(x=>(x.dataset.id||x.dataset.pendingId||x.dataset.insightId)===query.focus);
    if(found.length!==1)return null;
    el=found[0];
  }else if(query.found==="session"&&query.seg!==undefined){
    el=template.content.getElementById("tseg-"+query.seg);
    if(!el)return null;
  }
  if(el){
    el.dataset.searchTarget="";
    for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true;
  }
  return template.content;
}

export function focusTarget(ctx,el){
  if(!el)return;
  const frame=requestAnimationFrame(()=>{
    if(!el.isConnected||el.closest("[inert]")||document.querySelector("[data-guide-stage]"))return;
    el.classList.add("flash");
    el.style.outline="2px solid var(--warn)";
    el.style.outlineOffset="2px";
    el.scrollIntoView({block:"center",behavior:"instant"});
  });
  ctx.onCleanup(()=>cancelAnimationFrame(frame));
}
