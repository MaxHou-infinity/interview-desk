import {api,esc,icon,state} from "../core.js";
import {decisionNames,statusNames} from "../agreements.js";

const url="/api/agreements";
const pending=r=>["open","waiting"].includes(r.status);
const filters=[
  ["all","全部",()=>true],["review","到期或待核",(r,t)=>pending(r)&&(r.paused||r.due<=t)],
  ["open","试行中",r=>!r.paused&&r.status==="open"],["waiting","待再议",r=>!r.paused&&r.status==="waiting"],
  ["closed","已结束",r=>!pending(r)]
];
const sortKey=(r,t)=>!pending(r)?"4":r.paused?"0":r.due<=t?"1"+r.due:"2"+r.due;
const trim=s=>s.normalize("NFKC").toLowerCase().trim();
const date=s=>s.replaceAll("-","/");
function timing(r,today){
  if(!pending(r))return `<span>${statusNames[r.status]}</span>`;
  if(r.paused)return '<span class="agx-attn">先核对来源</span>';
  return `<time datetime="${esc(r.due)}" class="${r.due<=today?"agx-attn":""}">
    ${r.due<today?"已过期 · ":r.due===today?"今天 · ":""}${date(r.due)}</time>`;
}
function line(r,today,i){
  return `<article class="agx-entry" data-agx-id="${esc(r.id)}">
    <div class="agx-grid">
      <span class="agx-when">${timing(r,today)}</span>
      <div class="agx-name">
        <a href="#/agreements/${encodeURIComponent(r.id)}" class="truncate" title="${esc(r.title)}">${esc(r.title)}</a>
        <small>${date(r.meeting)} 开会 · 第 ${r.revision} 版${r.paused&&!pending(r)?" · 依据已变化":""}</small>
      </div>
      <div><span class="chip ${r.paused?"warn":pending(r)?"accent":"ghost"}">${r.paused?"待核 · ":""}${decisionNames[r.decision]}</span></div>
      <div class="agx-ops">
        ${r.paused?"":`<button type="button" class="btn sm ghost" aria-expanded="false" aria-controls="agx-preview-${i}" data-agx-preview>看约定</button>`}
        <a class="btn sm" href="#/agreements/${encodeURIComponent(r.id)}">${r.paused?"核对":pending(r)?"跟进":"回看"} ${icon("chevronRight",13)}</a>
      </div>
    </div>
    <div id="agx-preview-${i}" class="agx-preview" hidden></div>
  </article>`;
}
function main(d){

  return `<div class="agx stack">
    <div class="agx-top"><div><h2>从会上决定，到实际交付</h2>
      <p>记录亲自核对过的会议结果。业务效果要单独回看。</p>
      <div class="agx-counts" data-agx-counts></div></div>
      <div class="agx-start"><label for="agx-topic">选择业务专题</label><div>
        <select id="agx-topic" class="input">
          <option value="">全部专题</option>${d.studies.map(t=>`<option value="${esc(t.id)}">${t.closed?"已收起 · ":t.unavailable?"有失效摘录 · ":""}${esc(t.title)}</option>`).join("")}
        </select>
        <button class="btn primary" data-agx-create>${icon("plus",16)} 记录约定</button></div>
        <p data-agx-hint role="status"></p></div>
    </div>
    <section class="agx-table card">
      <div class="agx-filters"><div data-agx-tabs role="group" aria-label="按状态筛选"></div>
        <input class="input" type="search" data-agx-query placeholder="搜专题或开会日期" aria-label="搜索专题标题或开会日期" maxlength="128" autocomplete="off"></div>
      <div class="agx-grid agx-labels"><span>下次跟进 / 结果</span><span>专题与会议日期</span><span>会议决定</span><span>核对与进展</span></div>
      <div data-agx-list></div>
      <div class="agx-more"><span role="status" data-agx-count></span><button class="btn sm" data-agx-more hidden>再看 30 条</button></div>
    </section>
    <footer class="agx-foot"><a href="#/studies">跨场研究</a><a href="#/week">我的一周</a><a href="#/followups">访谈承诺和行动</a>
      <span>约定只留在本机，不会写入员工事实或模型。</span></footer>
  </div>`;
}
function mount(ctx,main,d){
  const root=main.querySelector(".agx"),q=s=>root.querySelector(s);
  const topic=q("#agx-topic"),create=q("[data-agx-create]"),hint=q("[data-agx-hint]"),tabs=q("[data-agx-tabs]"),list=q("[data-agx-list]");
  const items=new Map(d.rows.map(r=>[r.id,r]));
  const sorted=[...d.rows].sort((a,b)=>sortKey(a,d.today).localeCompare(sortKey(b,d.today))||b.at.localeCompare(a.at));
  let current=filters.find(x=>x[0]===ctx.query.scope)||filters[0];
  let max=30,reading,token=0,timer;
  const events=new AbortController();
  const listen=(el,key,f)=>el.addEventListener(key,f,{signal:events.signal});
  function hide(){
    token++;clearTimeout(timer);reading?.abort();reading=null;
    const old=list.querySelector("[aria-expanded=true]");
    if(old){old.setAttribute("aria-expanded","false");old.textContent="看约定";}
    const box=list.querySelector(".agx-preview:not([hidden])");
    if(box){box.hidden=true;box.replaceChildren();}
  }
  const invalid=ctx.query.study&&!d.studies.some(t=>t.id===ctx.query.study);
  if(ctx.query.study&&!invalid)topic.value=ctx.query.study;
  if(invalid){
    root.innerHTML='<p class="banner warn">专题已变化，请重新选择。</p><a href="#/agreements">全部业务约定</a>';return;
  }
  function paint(reset=true){
    hide();if(reset)max=30;
    const t=d.studies.find(t=>t.id===topic.value);
    create.disabled=!!(t?.closed||t?.unavailable);
    hint.innerHTML=t?`<a href="#/studies/${encodeURIComponent(t.id)}">${create.disabled?"先回专题核对状态或失效摘录":"回到专题"}</a>`:
      '<a href="#/studies">从研究专题开始</a>　会前讨论稿不会自动变成约定。';
    const words=trim(q("[data-agx-query]").value).split(/\s+/);
    const base=sorted.filter(r=>(!t||r.studyId===t.id)&&words.every(w=>trim(r.title+" "+r.meeting+" "+date(r.meeting)).includes(w)));
    const count=f=>base.filter(r=>f(r,d.today)).length;
    const due=count(r=>pending(r)&&!r.paused&&r.due<=d.today);
    const paused=count(r=>pending(r)&&r.paused);
    const done=count(r=>!r.paused&&r.status==="done");
    q("[data-agx-counts]").innerHTML=`<span><b>${due}</b> 到期</span><span><b>${paused}</b> 待核来源</span>
      <span><b>${done}</b> 已核对交付</span>`;
    tabs.innerHTML=filters.map(([k,name,f])=>`<button type="button" data-agx-scope="${k}" aria-pressed="${k===current[0]}">${name} <small>${count(f)}</small></button>`).join("");
    const filtered=base.filter(r=>current[2](r,d.today));
    list.innerHTML=filtered.slice(0,max).map((r,i)=>line(r,d.today,i)).join("")||
      `<div class="agx-blank">${d.rows.length?"当前范围没有约定。":"先选专题，手动记录已经核对的会议决定。"}</div>`;
    q("[data-agx-count]").textContent=`显示 ${Math.min(max,filtered.length)} / ${filtered.length} 条`;
    q("[data-agx-more]").hidden=max>=filtered.length;
  }
  async function peek(b){
    const open=b.getAttribute("aria-expanded")==="true";
    hide();if(open)return;
    const entry=b.closest(".agx-entry"),r=items.get(entry.dataset.agxId),box=entry.querySelector(".agx-preview");
    const receipt=token;
    b.setAttribute("aria-expanded","true");b.textContent="收起";box.hidden=false;box.textContent="正在核对版本…";
    reading=new AbortController();
    try{
      const view=await api(url+"?id="+encodeURIComponent(r.id),{signal:reading.signal});
      if(token!==receipt||!root.isConnected)return;
      const v=view.record;
      if(view.workspaceId!==d.workspaceId||state.workspaceId!==d.workspaceId||v.paused||v.id!==r.id||v.revision!==r.revision||
        v.studyId!==r.studyId||v.historical||view.study.title!==r.title)throw Error();
      box.innerHTML=`<b>会议结果</b><p>${esc(v.outcome)}</p>${pending(r)?
        `<b>下步安排</b><p>${esc(v.owner)}　${esc(v.step)}</p>`:""}`;
      timer=setTimeout(hide,30000);
    }catch{
      if(token===receipt)box.innerHTML='<span>约定或来源可能已变化。</span><button class="btn sm" data-action="route:reload">刷新核对</button>';
    }
  }
  create.onclick=()=>{
    if(!topic.value){
      hint.textContent="先选一个专题，再记录会上实际做出的决定。";topic.focus();
      if(!d.studies.length)ctx.navigate("#/studies");
      return;
    }
    ctx.navigate("#/agreements/new?study="+encodeURIComponent(topic.value));
  };
  topic.onchange=()=>paint();q("[data-agx-query]").oninput=()=>paint();
  tabs.onclick=e=>{
    const b=e.target.closest("[data-agx-scope]");if(!b)return;
    current=filters.find(x=>x[0]===b.dataset.agxScope);paint();
    tabs.querySelector("[aria-pressed=true]").focus({preventScroll:true});
  };
  q("[data-agx-more]").onclick=()=>{
    const first=max;
    max+=30;paint(false);
    list.querySelectorAll(".agx-entry")[first]?.querySelector("a")?.focus();
  };
  list.onclick=e=>{const b=e.target.closest("[data-agx-preview]");if(b)peek(b);};
  listen(window,"blur",hide);listen(document,"visibilitychange",hide);
  listen(window,"keydown",e=>{if(e.key==="Escape")hide();});
  ctx.onCleanup(()=>{events.abort();hide();});
  paint();
}
export const agreementsView={
  title:"业务约定",subtitle:"从专题出发，跟进核对过的会议决定",
  async load(){const d=await api(url);if(d.workspaceId!==state.workspaceId)throw Error("资料库已切换。请刷新后核对。");return d;},
  render:(_,d)=>main(d),mount
};
