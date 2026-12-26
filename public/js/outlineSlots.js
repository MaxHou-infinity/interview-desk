import {get,state,toastErr} from "./core.js";
import {localDay} from "./notebookStart.js";

function describe(raw,number,key){
  let day="",time="",valid=false;
  try {
    const data=JSON.parse(raw);
    if(/^\d{4}-\d{2}-\d{2}$/.test(data?.day))day=data.day;
    if(/^\d{2}:\d{2}$/.test(data?.started))time=data.started;
    valid=Array.isArray(data?.rows)&&data.rows.length>0&&data.rows.every(r=>typeof r?.text==="string"&&typeof r.note==="string");
  } catch {}
  return {number,key,valid,day,time};
}

export function outlineSlots(key,workspace){
  if(!workspace)return {list:[],fresh:null};
  try{
    const legacy="cdd.outline.v1:"+key+":"+workspace;
    const prefix="cdd.outline.v2:"+JSON.stringify([workspace,key])+":";
    const list=[];
    for(const k of Object.keys(sessionStorage)){
      const n=k===legacy?1:k.startsWith(prefix)?Number(k.slice(prefix.length)):0;
      if(!n||!Number.isSafeInteger(n)||n<1||n>999999||k!==legacy&&(n===1||k!==prefix+n))continue;
      list.push(describe(sessionStorage.getItem(k),n,k));
    }
    list.sort((a,b)=>b.number-a.number);
    const next=(list[0]?.number||0)+1;
    const fresh=next>999999?null:{key:next===1?legacy:prefix+next,number:next};
    return {list,fresh};
  }catch{return {list:[],fresh:null};}
}

export function offerOutlines(editor,slots,workspace,open){
  const container=document.createElement("div");
  container.className="outline-pick no-print";
  container.innerHTML=`<div class="row between"><div><h3>新面谈，还是继续上次？</h3>
    <p>换了对象，请另开一场。旧稿留在本标签页，专注和打印不会带入上一场的内容。</p></div>
    <button type="button" class="btn primary" data-outline-new>另开一场</button></div>
    <h4>继续之前的面谈</h4>
    <p class="muted">确认已结束共享，再打开问题和私人笔记。保存为手记后，当前草稿会从这里移出。</p>
    <div class="outline-list"></div><p role="status"></p>`;
  const page=editor.cloneNode(true);
  editor.replaceChildren(container);
  const btn=container.querySelector("[data-outline-new]");
  let busy=false;
  async function choose(slot,resume){
    if(busy||!editor.isConnected||document.querySelector("[data-privacy-cover]"))return;
    busy=true;
    try{

      await get("/api/health?view=version");
      if(!editor.isConnected||document.querySelector("[data-privacy-cover]"))return;
      if(!workspace||workspace!==state.workspaceId||(sessionStorage.getItem(slot.key)!==null)!==resume)
        throw Error("stale");
      editor.replaceWith(page);
      await open(page,slot);
    }catch{
      toastErr("暂时无法打开提纲，请核对本机服务和资料库后刷新。");
    }finally{busy=false;}
  }
  btn.disabled=!slots.fresh;
  btn.onclick=()=>choose(slots.fresh,false);
  for(const item of slots.list){
    const li=document.createElement("div");
    const name=document.createElement("b");
    name.textContent="面谈 "+item.number;
    const when=document.createElement("span");
    when.textContent=[item.day===localDay()?"今天":item.day||"日期未知",item.time].join(" ");
    const action=document.createElement("button");
    action.className="btn sm";
    action.type="button";
    action.dataset.outlineResume=item.number;
    action.textContent=item.valid?"继续这次":"无法读取";
    action.disabled=!item.valid;
    action.setAttribute("aria-label",action.textContent+" · 面谈 "+item.number);
    action.onclick=()=>choose(item,true);
    li.append(name,when,action);
    container.querySelector(".outline-list").append(li);
  }
  if(slots.list.some(x=>!x.valid))container.querySelector("[role=status]").textContent="部分旧稿的格式无法读取。原稿保留，可以另开一场。";
}
