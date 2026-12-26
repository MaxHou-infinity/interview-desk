import {esc,errMessage,post} from "../core.js";
import {conflictPair} from "../clarify.js";

const limit=16;
const states={open:"待处理",candidate:"待核对",confirmed:"已确认差异",resolved:"已核实澄清",dismissed:"已排除",all:"所有状态"};
const origins={all:"全部来源",manual:"手动关联",auto:"分析候选"};
const options=(map,key)=>Object.entries(map).map(([k,v])=>`<option value="${k}" ${k===key?"selected":""}>${v}</option>`).join("");
function scopeOf(params){
  const {type,id,session,link}=params;
  if("link" in params)return link?{link}:null;
  if("id" in params||"type" in params)return ["fact","judgment"].includes(type)&&id?{type,id}:null;
  if("session" in params)return session?{session}:null;
  return {};
}
function render(ctx){
  const scope=scopeOf(ctx.query);
  if(!scope)return '<p class="card pad">缺少关联条目信息。<a href="#/conflicts">查看冲突核对</a></p>';
  const label=scope.link?"这一组":scope.id?"这条记录的关联":scope.session?"本场关联":"";
  const relation=Object.hasOwn(origins,ctx.query.relation)?ctx.query.relation:"all";
  const status=Object.hasOwn(states,ctx.query.status)?ctx.query.status:label?"all":"open";
  return `<section class="cf-desk" data-cf-desk>
    <div class="cf-guide card">
      <div><h2>两边说的是同一件事吗？</h2>
        <p>先对照对象、时间和口径，再分别回看原话与原件。私人追问只留在这组关联中。</p>
      </div>
      <div><b>人工标记单独处理</b><p>核对一组不会解除其他关联。受标记限制的条目不会自动回到累计。</p></div>
    </div>
    <div class="cf-filters card">
      ${label?`<div class="cf-row cf-scope"><b>${label}</b><a href="#/conflicts">回到全部待处理</a></div>`:""}
      <div class="cf-row">
        <input type="search" class="input" maxlength="100" data-cf-search placeholder="搜索双方正文、场次或发言人" aria-label="搜索冲突关联" autocomplete="off" spellcheck="false">
        <select class="input" aria-label="关联来源" data-cf-relation>${options(origins,relation)}</select>
        <select class="input" aria-label="处理状态" data-cf-status>${options(states,status)}</select>
        <button type="button" class="btn" data-cf-clear>重置筛选</button>
      </div>
    </div>
    <div class="cf-row cf-pages">
      <span data-cf-count role="status"></span><span class="spacer"></span>
      <button type="button" class="btn sm" data-cf-prev disabled>上一页</button>
      <button type="button" class="btn sm" data-cf-next disabled>下一页</button>
    </div>
    <div data-cf-results></div>
    <small>只列双方仍可供核对的关联。未配对的标记请回到原场查看。来源失效时隐藏相关记录。</small>
  </section>`;
}
function mount(ctx,main){
  const root=main.querySelector("[data-cf-desk]");
  if(!root)return;
  const q=k=>root.querySelector("[data-cf-"+k+"]");
  const scope=scopeOf(ctx.query),search=q("search"),relation=q("relation"),status=q("status");
  const list=q("results"),count=q("count"),prev=q("prev"),next=q("next");
  const listeners=new AbortController();
  let seq=0,timer,offset=0;
  const covered=()=>document.hidden||document.body.classList.contains("pc-covered");
  function update(start=0,delay=0,preserve=false){
    const request=++seq;
    clearTimeout(timer);
    const expanded=preserve?Array.from(list.querySelectorAll("[data-link-id][open]"),e=>e.dataset.linkId):[];
    list.replaceChildren();
    prev.disabled=next.disabled=true;
    count.textContent="正在核对关联…";
    if(covered())return;
    const body={...scope,status:status.value,relation:relation.value,q:search.value.trim(),limit,offset:start};
    const active=()=>request===seq&&root.isConnected&&!covered();
    timer=setTimeout(async()=>{
      try{
        const data=await post("/api/links/page",body);
        if(!active())return;
        if(!data.ok||!Array.isArray(data.links)||!Number.isInteger(data.total))throw new Error("未能核对当前关联，请重试。");
        if(start&&start>=data.total)return update(Math.max(0,Math.floor((data.total-1)/limit)*limit));
        offset=start;
        prev.disabled=start===0;next.disabled=start+limit>=data.total;
        count.textContent=data.total?`${data.total} 组 · 第 ${1+Math.floor(start/limit)} / ${Math.ceil(data.total/limit)} 页`:"没有符合条件的关联";
        list.innerHTML=data.links.map(conflictPair).join("")||`<div class="card pad">
          ${body.q||status.value!=="all"||relation.value!=="all"?"可重置筛选，或切换到所有状态。":"可能还未配对，或有一端资料已不可用。请回到原场核对。"}
          <a href="#/sessions">查看访谈记录</a></div>`;
        for(const el of list.querySelectorAll("[data-link-id]")){
          el.open=!!scope.link||expanded.includes(el.dataset.linkId);
        }
      }catch(e){
        if(!active())return;
        count.textContent="暂时无法核对";
        list.innerHTML=`<div class="card pad cf-row" role="alert">${esc(errMessage(e))}<button class="btn" data-cf-retry>重试</button></div>`;
        q("retry").onclick=()=>update(start);
      }
    },delay);
  }
  search.oninput=e=>{if(!e.isComposing)update(0,200);};
  search.oncompositionstart=()=>{++seq;clearTimeout(timer);list.replaceChildren();count.textContent="输入完成后检索";prev.disabled=next.disabled=true;};
  search.oncompositionend=()=>update(0,200);
  relation.onchange=status.onchange=()=>update();
  q("clear").onclick=()=>{search.value="";relation.value="all";status.value="all";update();search.focus();};
  prev.onclick=()=>update(Math.max(0,offset-limit));
  next.onclick=()=>update(offset+limit);
  root.addEventListener("cf:update",()=>update(offset,0,true));
  let hidden=covered();
  const refocus=()=>{
    if(hidden===covered())return;
    hidden=covered();update(offset);
  };
  const watcher=new MutationObserver(refocus);
  watcher.observe(document.body,{attributes:true,attributeFilter:["class"]});
  document.addEventListener("visibilitychange",refocus,{signal:listeners.signal});
  ctx.onCleanup(()=>{++seq;clearTimeout(timer);listeners.abort();watcher.disconnect();});
  update();
}

export const conflictsView={
  title:"冲突核对",subtitle:"逐组处理不同说法，保留仍需追问的问题",render,mount
};
