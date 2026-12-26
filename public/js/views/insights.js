import { get, post, esc, icon, state, on } from "../core.js";
import { navigate, render } from "../router.js";
import { openSpeakerAssignment } from "./speakerAssignment.js";
import { bindTips } from "../charts.js";
import { itemCard, emptyState, sandboxRibbon, relatedPair, scorePill, avatar } from "../components.js";
import { conflictPair, clarifyCard } from "../clarify.js";
import { issueSection } from "../issueUi.js";
import { insightSection, insightTabs } from "../insightUi.js";

const pageSize=24;
const historyViews=new Map();
let nextFilter=null;
const normalized=x=>String(x??"").normalize("NFKC").toLowerCase().trim();
const personHref=p=>"#/insights/person/"+encodeURIComponent(p.id)+"?person=1";

async function loadDesk(ctx,scope){
  const key=ctx.params.key||ctx.query.key||"";
  const strict=scope==="person"&&ctx.query.person==="1";
  const params=new URLSearchParams({desk:"2",key,grouped:"1",sandbox:state.sandbox?"1":"0"});
  if(strict)params.set("person","1");
  const d=await get("/api/views/"+scope+"?"+params);
  if(!d.workspaceId||d.workspaceId!==state.workspaceId||!Array.isArray(d.views)||
    key&&d.key!==key||strict&&d.detail?.person?.id!==key)
    throw new Error("工作区或所选资料已变化，请返回目录重新选择。");
  return {...d,scope,list:d.views};
}

function directory({scope,list,sharedNames=[]}){
  const person=scope==="person",label=person?"员工":"部门";
  const hint=person?"姓名、工号或部门":"查找部门";
  return `<aside class="card flush sticky-top sd-nav" aria-label="${label}目录">
    <div class="card-head"><h3>${label}</h3><span class="sub" role="status" aria-atomic="true" data-sd-total>${list.length}</span>
      <span class="spacer"></span><span class="dim" title="事实、判断与洞察的总数包含待核内容">含待核</span></div>
    ${sharedNames.length?`<details class="sd-names" data-ui-key="shared-names"><summary class="help">${sharedNames.length} 组同名，已隐藏按姓名汇总的资料</summary>
      <div class="row">${sharedNames.map(n=>`<a class="chip" href="#/insights/person/${encodeURIComponent(n)}">${esc(n)}</a>`).join("")}</div></details>`:""}
    <div class="search-input">${icon("search",14)}<input class="input" id="${scope}Q" type="search" maxlength="120"
      aria-label="${hint}" aria-controls="${scope}List" placeholder="${hint}" autocomplete="off" spellcheck="false"></div>
    <div class="list" id="${scope}List"></div>
    <nav aria-label="${label}目录翻页" hidden>
      <button type="button" class="btn sm ghost" data-sd-step="-1">上一页</button>
      <span class="dim num" data-sd-page></span>
      <button type="button" class="btn sm ghost" data-sd-step="1">下一页</button>
    </nav></aside>`;
}

function directoryRow(v,scope,active){
  const {counts:c={},person:p,self}=v.content,person=scope==="person";
  const href=person?p?.id?personHref(p):"#/insights/person/"+encodeURIComponent(v.subject_key):
    "#/insights/dept?key="+encodeURIComponent(v.subject_key);
  const before=person?p?[p.dept_l1,p.dept_l2].filter(Boolean).join("/")||"无部门":self?"本人（分析者）":"仅说话人标签":"";
  const conflicts=v.openConflicts??c.conflictCandidates??0;
  return `<a class="list-item${active?" active":""}" href="${href}" ${active?'aria-current="page"':""}>
    ${person?avatar(v.subject_label,p?"":"mono"):`<span class="dim">${icon(v.subject_key==="_unassigned"?"inbox":"dept",15)}</span>`}
    <div class="li-main">
      <div class="li-title" title="${esc(v.subject_label)}">${esc(v.subject_label)}</div>
      <div class="li-sub">${before?`<span>${esc(before)}${p?.employee_id&&!v.content.ambiguousIdentity?" · "+esc(p.employee_id):""}</span>`:""}
        ${recordCounts(v)}${!person&&c.needsClarification?`<span class="num" style="color:var(--warn)">${c.needsClarification} 待澄清</span>`:""}</div>
    </div>
    ${conflicts?`<span class="chip danger" aria-label="待处理的冲突 ${conflicts} 组" title="待处理的冲突">${conflicts}</span>`:""}
  </a>`;
}

function batch(d,name,rows,paint,{lazy=false,size=24,grid="",target=false}={}){
  const first=Math.min(rows.length,Math.max(size,d.restore?.limits.get(name)||0));
  let ordered=rows;
  if(target&&d.focus){
    const i=rows.findIndex(x=>x.id===d.focus);
    if(i>=first)ordered=[rows[i],...rows.slice(0,i),...rows.slice(i+1)];
  }
  const id=String(d.parts.size);
  const more=end=>end<rows.length?`<div class="sd-more">
      <span role="status">已显示 ${end} / ${rows.length} 条</span>
      <button type="button" class="btn sm" data-sd-more>再看 ${Math.min(size,rows.length-end)} 条</button></div>`:"";
  const segment=(start,end)=>paint(ordered.slice(start,end));
  const page=end=>`<div class="${grid}">${segment(0,end)}</div>${more(end)}`;
  if(!lazy&&first>=rows.length)return page(first);
  d.parts.set(id,{name,first,size,length:rows.length,page,segment,more,end:lazy?0:first});
  return `<div data-sd-batch="${id}">${lazy?"":page(first)}</div>`;
}
function insights(d){
  if(!d.subjectKey)return "";
  return insightSection({ready:d.ready,scope:d.scope,key:d.subjectKey,items:d.detail?.insights||[],
    counts:d.detail?.insightCounts||{},renderGrid:(rows,card,paused)=>
      batch(d,paused?"paused":"insights",rows,rs=>rs.map(x=>card(x)).join(""),
        {size:12,grid:"insight-grid",target:!paused,lazy:paused})});
}

function restoreDesk(ctx,d){
  const scope=JSON.stringify([d.workspaceId,d.scope,state.sandbox]);
  const identity=JSON.stringify([scope,d.key,d.detail?.person?.id]);
  const old=historyViews.get(globalThis.history?.state?.subjectDesk);
  d.identity=identity;
  d.parts=new Map();
  d.groups=new Map();
  d.scopeKey=scope;
  d.restore=old?.identity===identity?old:null;
  d.focus=ctx.query?.found==="insight"?ctx.query.focus:null;
}

function mountDesk(ctx,root,d){
  const {scope,list,restore}=d;
  const side=root.querySelector(".sd-nav"),search=side.querySelector("input");
  const results=side.querySelector(".list"),nav=side.querySelector("nav");
  const container=side.parentElement;
  const href=location.hash;
  const coming=nextFilter?.scope===d.scopeKey&&nextFilter.href===location.hash?nextFilter:null;
  nextFilter=null;
  const saved=restore||coming;
  search.value=saved?.q??ctx.query.q??"";
  const nonce=restore?history.state.subjectDesk:crypto.randomUUID();
  if(!document.querySelector("[data-guide-stage]"))history.replaceState({...history.state,subjectDesk:nonce},"");

  const active=list.find(v=>d.detail?.person?.id&&v.content.person?.id===d.detail.person.id)||
    list.find(v=>v.subject_key===(d.subjectKey||d.key));
  const indexed=list.map(v=>{
    const p=v.content.person;
    return {v,fields:[v.subject_label,p?.name,p?.employee_id,p?.dept_l1,p?.dept_l2].map(normalized)};
  });
  let filtered=[],page=1;
  function draw(){
    const n=filtered.length,pages=Math.max(1,Math.ceil(n/pageSize));
    page=Math.max(1,Math.min(page,pages));
    const start=(page-1)*pageSize;
    results.innerHTML=filtered.slice(start,start+pageSize).map(v=>directoryRow(v,scope,v===active)).join("")||
      `<div class="card-body">${emptyState({title:list.length?"没有符合条件的记录":scope==="dept"?"暂无部门":"暂无员工",
        desc:list.length?"可缩短查找内容。":"还没有关联的访谈。",action:list.length?'<button type="button" class="btn sm" data-sd-clear>清除筛选</button>':""})}</div>`;
    side.querySelector("[data-sd-total]").textContent=search.value.trim()?"匹配 "+n+" / "+list.length:list.length+(scope==="person"?" 人":" 个部门");
    nav.hidden=pages<=1;
    nav.querySelector("[data-sd-page]").textContent=page+" / "+pages;
    nav.firstElementChild.disabled=page===1;
    nav.lastElementChild.disabled=page===pages;
    results.scrollTop=0;
  }
  function apply(initial=false){
    const words=normalized(search.value).split(/\s+/).filter(Boolean);
    filtered=indexed.filter(x=>words.every(word=>x.fields.some(f=>f.includes(word)))).map(x=>x.v);
    const selected=filtered.indexOf(active);
    page=initial?saved?.page||(selected>=0?1+Math.floor(selected/pageSize):1):1;
    draw();
    if(!initial)return;
    if(saved)results.scrollTop=saved.top;
    else if(selected>=0){
      const link=results.querySelector(".active");
      if(link)results.scrollTop=link.offsetTop-results.offsetTop-(results.clientHeight-link.offsetHeight)/2;
    }
  }
  function reset(){search.value="";apply();search.focus({preventScroll:true});}
  search.oninput=e=>{if(!e.isComposing)apply();};
  search.oncompositionend=()=>apply();
  side.onkeydown=e=>{
    if(e.isComposing||e.metaKey||e.altKey||e.ctrlKey||e.shiftKey)return;
    if(e.target===search){
      if(e.key==="Escape"&&search.value){e.preventDefault();reset();}
      if(e.key==="Enter"&&filtered.length===1){e.preventDefault();results.querySelector("a")?.click();}
      if(e.key==="ArrowDown"){e.preventDefault();results.querySelector("a")?.focus();}
      return;
    }
    if(!e.target.matches("a.list-item")||!["ArrowDown","ArrowUp"].includes(e.key))return;
    e.preventDefault();
    const next=e.key==="ArrowDown"?e.target.nextElementSibling:e.target.previousElementSibling;
    if(next)next.focus();
    else if(e.key==="ArrowDown"&&!nav.lastElementChild.disabled){page++;draw();results.firstElementChild.focus();}
    else if(e.key==="ArrowUp"){
      if(page>1){page--;draw();results.lastElementChild.focus();}
      else search.focus();
    }
  };
  let destination="";
  side.onclick=e=>{
    const a=e.target.closest("a");
    if(a&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey)destination=a.hash;
    if(e.target.closest("[data-sd-clear]"))reset();
    const btn=e.target.closest("[data-sd-step]");
    if(btn){
      page+=Number(btn.dataset.sdStep);
      draw();
      results.querySelector("a")?.focus({preventScroll:true});
    }
  };
  apply(true);

  const all=selector=>[...container.querySelectorAll(selector)];
  for(const el of all("details[data-ui-key]")){
    if(restore?.disclosures.has(el.dataset.uiKey))el.open=restore.disclosures.get(el.dataset.uiKey);
  }
  const covered=()=>document.hidden||document.body.classList.contains("pc-covered");
  const activeGroup=el=>el.isConnected&&container.contains(el)&&href===location.hash&&
    d.workspaceId===state.workspaceId&&!el.closest("details:not([open])")&&!covered();
  let closed=false;
  async function readGroup(el){
    const group=d.groups.get(el.dataset.waitingGroup);
    if(!group||group.fetched||group.loading||closed||!activeGroup(el))return;
    const {part,type,entry}=group;
    group.loading=true;
    el.textContent="正在读取本场待核记录…";
    try{
      const {stamp,sessionId,priority,count}=part;
      const data=await post("/api/views/review-group",{scope:d.scope,key:d.key,workspaceId:d.workspaceId,
        type,priority,sessionId,stamp});
      if(closed||!activeGroup(el))return;
      if(!data.ok||data.workspaceId!==d.workspaceId||data.key!==d.key||data.scope!==d.scope||
         data.stamp!==stamp||data.rows?.length!==count||
         data.rows.some(x=>x.session_id!==sessionId||x.priority!==priority))throw Error();
      el.innerHTML=batch(d,"waiting:"+stamp,data.rows,rs=>rs.map(entry).join(""));
      group.fetched=true;
    }catch{
      if(!closed&&activeGroup(el)){
        group.fetched=true;
        el.innerHTML='<div class="banner">待核资料已变化或暂时不可用。<button class="btn xs" data-sd-refresh>重新载入</button></div>';
      }
    }finally{
      group.loading=false;
      if(!group.fetched&&el.isConnected)el.textContent="";
    }
  }
  function reveal(host){
    for(const el of host.querySelectorAll("[data-waiting-group]"))if(!el.closest("details:not([open])"))readGroup(el);
    for(const el of host.querySelectorAll("[data-sd-batch]")){
      const part=d.parts.get(el.dataset.sdBatch);
      if(!part||part.end||el.closest("details:not([open])"))continue;
      part.end=part.first;
      el.innerHTML=part.page(part.end);
    }
  }
  reveal(container);
  const resume=()=>{if(!closed&&!covered())reveal(container);};
  const coverWatch=new MutationObserver(resume);
  coverWatch.observe(document.body,{attributes:true,attributeFilter:["class"]});
  document.addEventListener("visibilitychange",resume);
  container.addEventListener("toggle",e=>{if(e.target.open)reveal(e.target);},true);
  container.addEventListener("click",e=>{
    if(e.target.closest("[data-sd-refresh]"))return render({keepScroll:true});
    const btn=e.target.closest("[data-sd-more]");
    if(!btn)return;
    const el=btn.closest("[data-sd-batch]"),part=d.parts.get(el.dataset.sdBatch);
    const start=part.end,grid=el.firstElementChild,offset=grid.childElementCount;
    part.end=Math.min(part.length,part.end+part.size);

    grid.insertAdjacentHTML("beforeend",part.segment(start,part.end));
    el.lastElementChild.outerHTML=part.more(part.end);
    const item=grid.children[offset]||grid;
    item.tabIndex=-1;
    item.focus({preventScroll:true});
  });
  const frame=requestAnimationFrame(()=>{
    if(!container.isConnected||container.closest("[inert]")||document.querySelector("[data-guide-stage]"))return;

    if(restore?.navigated&&!ctx.query.found&&href===location.hash&&document.activeElement===root){
      window.scrollTo({top:restore.y,behavior:"instant"});
      if(restore.focus==="find")search.focus({preventScroll:true});
      else if(restore.focus)[...results.children].find(a=>a.hash===restore.focus)?.focus({preventScroll:true});
    }
  });
  ctx.onCleanup(()=>{
    closed=true;coverWatch.disconnect();document.removeEventListener("visibilitychange",resume);
    cancelAnimationFrame(frame);
    const filter={q:search.value,page,top:results.scrollTop};
    if(destination&&location.hash===destination)nextFilter={...filter,href:destination,scope:d.scopeKey};
    const disclosures=new Map(all("details[data-ui-key]").map(x=>[x.dataset.uiKey,x.open]));
    const limits=new Map([...d.parts.values()].map(x=>[x.name,x.end]));
    const focus=document.activeElement===search?"find":results.contains(document.activeElement)?document.activeElement.hash:destination;
    historyViews.set(nonce,{...filter,identity:d.identity,disclosures,limits,navigated:href!==location.hash,y:window.scrollY,focus});
    if(historyViews.size>24)historyViews.delete(historyViews.keys().next().value);
  });
  bindTips(root);
}

function recordCounts(v) {
  if (v.content.ambiguousIdentity) return `${v.content.counts?.sessions || 0} 场 · 同名分开显示`;
  const c=v.content.counts || {}, w=v.waiting || {};
  const count=(k)=>(c[k] || 0)+(w[k] || 0);
  return `<span class="num">${count("facts")} 事实 · ${count("judgments")} 判断 · ${v.insightTotal || 0} 洞察</span>`;
}

function totalBadge(label,verified,pending) {
  const total=(verified || 0)+(pending || 0);
  return `<span class="chip">${label} ${total} 条 · 已核实 ${verified || 0}</span>`;
}

function reviewRecords(d) {
  const data=d.waiting;
  if (!data || !(data.facts.length+data.judgments.length)) return "";
  function group(rows,type,label) {
    if (!rows.length) return "";
    const entry=x=>`<article class="review-entry" data-ui-anchor="review:${esc(x.id)}">
      <div class="row"><span class="chip warn">${esc(x.state)}</span>
        <b>${esc(x.attribution==="session" ? "场次关联 · 发言人未确定" : x.speaker || "未标注发言人")}</b>
        <a class="dim" href="#/sessions/${encodeURIComponent(x.session_id)}?tab=items&focus=${encodeURIComponent(x.id)}">${esc(x.date)} · ${esc(x.session)} ↗</a>
        <span class="spacer"></span><button class="btn xs ghost" data-action="item:review" data-session="${esc(x.session_id)}" data-id="${esc(x.id)}" data-type="${type}">核对原话</button></div>
      <p>${esc(x.content.replace(/\*\*/g,""))}</p></article>`;
    const buckets=[["conflict","冲突或依据变化"],["source","缺少原件"],["hypothesis","待验证假设或转述"],["ordinary","普通核对"]];
    return `<details class="review-group" data-ui-key="pending:${type}" ${type==="fact" || !data.facts.length ? "open" : ""}><summary>${label} · ${rows.length}</summary>
      ${buckets.map(([key,title])=>{
        const selected=rows.buckets.filter(x=>x.priority===key);
        if(!selected.length)return "";
        return `<details class="review-more" data-ui-key="pending:${type}:${key}" ${key==="conflict"?"open":""}>
          <summary>${title} · ${selected.reduce((n,x)=>n+x.count,0)}</summary>
          ${selected.map(part=>{
            const slot=String(d.groups.size);
            d.groups.set(slot,{part,type,entry});
            return `<details data-ui-key="review:${type}:${key}:${esc(part.sessionId)}">
              <summary>${esc(part.date)} · ${esc(part.session)} · ${part.count} 条</summary>
              <div data-waiting-group="${slot}" aria-live="polite"></div>
            </details>`;
          }).join("")}</details>`;
      }).join("")}
    </details>`;
  }
  return `<section class="card pad review-desk"><h3>待核实的访谈记录</h3>
    <p class="help">以下资料保留在本场，不参与累计、简报或后续 AI 分析。仅核对发言不会进入累计。查验原件后才能引用，假设和传闻仅供查证。</p>
    ${group(data.facts,"fact","事实记录")}${group(data.judgments,"judgment","判断与假设")}</section>`;
}

function toItem(x, type) {
  return { ...x, type, editable: !x.legacy, session_title: x.session, legacy: Boolean(x.legacy), in_rollup: true };
}

function pendingNotes(notes, uiKey = "") {
  if (!notes || !notes.length) return "";
  return `<details class="card" style="padding:0"${uiKey ? ` data-ui-key="${esc(uiKey)}"` : ""}><summary class="card-head" style="cursor:pointer;list-style:none"><h3>口径说明</h3><span class="sub">${notes.length} 条 · 仍有待定项</span></summary><div class="card-body"><ul class="stack tight" style="padding-left:1.1em;font-size:12.5px;color:var(--text-2)">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div></details>`;
}

function groupBySession(items) {
  const map = new Map();
  for (const it of items) {
    const k = it.session_id || it.session || "";
    if (!map.has(k)) map.set(k, { key: k, title: it.session || it.session_title || "场次", date: it.date || "", items: [] });
    map.get(k).items.push(it);
  }
  return [...map.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function factsBySession(d,items,type,title) {
  if (!items.length) return emptyState({title,desc:""});

  const groups=groupBySession(items);
  const totals=new Map(groups.map(g=>[g.key,g.items]));
  return batch(d,type,groups.flatMap(g=>g.items),rows=>groupBySession(rows).map(g=>{
    const all=totals.get(g.key),start=all.indexOf(g.items[0]);
    const count=g.items.length===all.length?all.length:`${start+1}–${start+g.items.length} / ${all.length}`;
    return `<div class="group-head"><b>${esc(g.date||"未填日期")}</b> · <a href="#/sessions/${encodeURIComponent(g.key)}">${esc(g.title)}</a> <span class="num">${count}</span></div>
      <div class="items-group">${g.items.map(x=>itemCard(toItem(x,type),{showSession:false})).join("")}</div>`;
  }).join(""),{lazy:true});
}

export const deptView = {
  title: "部门视角",
  subtitle: "业务事实、可能冲突、需要进一步澄清",
  load:ctx=>loadDesk(ctx,"dept"),
  skeleton() {
    return `<div class="split"><div class="skeleton" style="height:420px;border-radius:15px"></div><div class="skeleton" style="height:520px;border-radius:15px"></div></div>`;
  },
  render(ctx,d) {
    restoreDesk(ctx,d);
    const {list,key,meta,detail,waiting,issues}=d;
    const cur=list.find(v=>v.subject_key===key);
    const side=directory(d);
    let main = `<div class="card pad">${emptyState({ iconName: "dept", title: "选一个部门", desc: "左侧点一个部门看它的业务事实、冲突与待澄清。" })}</div>`;
    if (cur) {
      const c = detail?.view || cur.content;
      const counts = c.counts || {};

      const conflictLinks = c.conflictLinks || [];
      const openLinks = conflictLinks.filter((l) => l.status === "candidate" || l.status === "confirmed");
      const resolvedLinks = conflictLinks.filter((l) => l.status === "resolved");
      const dismissedLinks = conflictLinks.filter((l) => l.status === "dismissed");
      const linkedIds = new Set(openLinks.flatMap((l) => [l.a.id, l.b.id]));
      const conflicts = (c.possibleConflicts || []).map((x) => toItem(x, x.entity === "judgment" ? "judgment" : "fact")).filter((x) => !linkedIds.has(x.id));
      const clarify = (x) => x.entity === "analysis_pending"
        ? clarifyCard(x)
        : itemCard(toItem(x, x.entity === "judgment" ? "judgment" : "fact"), { showSession: true });

      const related = (c.related || []).filter((r) => !String(r.relation).startsWith("conflict"));
      main = `
        <div class="stack">
          ${insightTabs("dept")}
          <div class="card pad">
            <div class="row between">
              <div>
                <h2 style="font-family:var(--font-serif);font-size:20px">${esc(cur.subject_label)}</h2>
                <div class="row" style="margin-top:6px">
                  ${(c.people || []).map((p) => `<a class="chip info" href="${p.id?personHref(p):"#/insights/person/"+encodeURIComponent(p.name)}">${esc(p.name)}${p.ambiguousIdentity ? " · "+esc(p.employee_id || "未登记工号") : ""}</a>`).join("") || `<span class="dim">没有挂接人员</span>`}
                </div>
              </div>
              <div class="row">
                <span class="chip">${counts.sessions || 0} 场</span>
                ${totalBadge("事实",counts.facts,waiting?.facts.length)}
                ${totalBadge("判断",counts.judgments,waiting?.judgments.length)}
              </div>
            </div>
            ${(c.topics || []).length ? `<div class="pill-row" style="margin-top:12px">${c.topics.map((t) => `<a class="topic" href="#/items?q=${encodeURIComponent(t.phrase)}">${esc(t.phrase)}<b>${t.count}</b></a>`).join("")}</div>` : ""}
          </div>
          ${reviewRecords(d)}
          ${issueSection(issues||[],"dept",cur.subject_key)}
          ${insights(d)}
          ${pendingNotes(c.pendingNotes, "dept:notes:" + key)}
          <details class="card collapse-card" data-ui-key="dept:conflict:${esc(key)}">
            <summary class="card-head"><h3>可能冲突的细节</h3><span class="sub">待处理 ${openLinks.length} 组 · 已澄清 ${resolvedLinks.length} 组 · 已排除 ${dismissedLinks.length} 组 · 点击展开</span></summary>
            <div class="card-body">
              <a class="btn sm" href="#/conflicts">查看全库冲突并核对</a>
              ${openLinks.length ? `<div class="stack tight">${openLinks.map(conflictPair).join("")}</div><p class="help" style="margin-top:8px">先区分口径差异和事实分歧。仅写备注不会改变证据状态，正式澄清需要核对双方版本和独立原件。</p>` : ""}
              ${!openLinks.length && !conflicts.length ? emptyState({ title: "没有待处理的冲突", desc: "一场分析进入累计时，系统会自动拿它的条目与已有累计条目比对；你也可以在事实卡片上把一条标为「可能冲突」并选跟哪一条冲突。" }) : ""}
              ${conflicts.length ? `<div class="group-head" style="margin-top:10px"><b>你标记过的条目</b><span class="num">${conflicts.length}</span></div><div class="items-group">${conflicts.map((x) => itemCard(x, { showSession: true })).join("")}</div>` : ""}
              ${resolvedLinks.length ? `<details style="margin-top:10px" data-ui-key="dept:conflict-resolved:${esc(key)}"><summary class="muted" style="cursor:pointer;font-size:12.5px">已澄清的冲突（${resolvedLinks.length}）</summary><div class="stack tight" style="margin-top:8px">${resolvedLinks.map(conflictPair).join("")}</div></details>` : ""}
              ${dismissedLinks.length ? `<details style="margin-top:6px" data-ui-key="dept:conflict-dismissed:${esc(key)}"><summary class="muted" style="cursor:pointer;font-size:12.5px">已排除的候选（${dismissedLinks.length}）</summary><div class="stack tight" style="margin-top:8px">${dismissedLinks.map(conflictPair).join("")}</div></details>` : ""}
            </div>
          </details>
          <details class="card collapse-card" data-ui-key="dept:clarify:${esc(key)}">
            <summary class="card-head"><h3>需要进一步澄清的细节</h3><span class="sub">${(c.needsClarification || []).length} 条 · 点击展开</span></summary>
            <div class="card-body"><a class="btn sm" href="#/clarifications">查看所有人工标记</a>${c.needsClarification?.length ? batch(d,"clarify",c.needsClarification,rs=>rs.map(clarify).join(""),{lazy:true,grid:"items-group"}) : emptyState({ title: "暂无", desc: "分析稿里的问题请回到原场核对。人工标记单独保留，不计入部门累计。" })}</div>
          </details>
          <details class="card collapse-card" data-ui-key="dept:facts:${esc(key)}">
            <summary class="card-head"><h3>已核实的业务事实</h3><span class="sub">${(c.facts || []).length} 条 · 按场次展开</span></summary>
            <div class="card-body">${factsBySession(d,c.facts||[],"fact","这个部门还没有已累计的事实")}</div>
          </details>
          <details class="card collapse-card" data-ui-key="dept:judgments:${esc(key)}">
            <summary class="card-head"><h3>已核实的判断</h3><span class="sub">${(c.judgments || []).length} 条 · 按场次展开</span></summary>
            <div class="card-body">${factsBySession(d,c.judgments||[],"judgment","还没有已核实的判断")}</div>
          </details>
          <details class="card collapse-card" data-ui-key="dept:actions:${esc(key)}">
            <summary class="card-head"><h3>本部门成员的承诺</h3><span class="sub">${(c.promises||[]).length} 条 · 点击展开</span></summary>
            <div class="card-body">
              <p class="help">只列有本部门成员原话支持的承诺。其他行动见<a href="#/followups">跟进看板</a>。</p>
              ${(c.promises||[]).length?batch(d,"promises",c.promises,rs=>rs.map(a=>itemCard({...a,type:"promise",editable:!a.legacy},{showSession:true})).join(""),{lazy:true,grid:"items-group"}):emptyState({title:"尚无可核对的成员承诺"})}
            </div>
          </details>
          ${related.length ? `<details class="card" style="padding:0" data-ui-key="dept:related:${esc(key)}"><summary class="card-head" style="cursor:pointer;list-style:none"><h3>跨场相关条目</h3><span class="sub">${related.length} 组 · 机器比对</span></summary>
            <div class="card-body"><div class="stack tight">${batch(d,"related",related,rs=>rs.map(relatedPair).join(""),{lazy:true,grid:"stack tight"})}</div><p class="help" style="margin-top:8px">${esc(c.relatedNote || "")}</p></div></details>` : ""}
        </div>`;
    }
    return `<div class="stack">${sandboxRibbon(meta, (meta && meta.temporarySessionCount) || 0)}<div class="split wide">${side}${main}</div></div>`;
  },
  mount:mountDesk,
};

export const personView = {
  title: (ctx, d) => d.detail?.person?.name || d.key || "员工视角",
  subtitle: "对这个人的分析、判断与洞察；前后说法有没有变化",
  load:ctx=>loadDesk(ctx,"person"),
  skeleton() {
    return `<div class="split"><div class="skeleton" style="height:420px;border-radius:15px"></div><div class="skeleton" style="height:520px;border-radius:15px"></div></div>`;
  },
  render(ctx,d) {
    restoreDesk(ctx,d);
    const {key,detail,meta,waiting,issues}=d;
    const side=directory(d);
    let main;
    if (!key || !detail) {
      main = `<div class="card pad">${emptyState({ iconName: "person", title: "选一个人", desc: "左侧点一个人，看他的事实、判断、说法变化，以及 访谈人 在这些场次里的分数。" })}</div>`;
    } else if (detail.ambiguousIdentity) {
      const p=detail.person;
      main=`<div class="stack">${insightTabs("person")}
        <section class="card pad">
          <h2>${p ? esc(p.name)+" · "+esc(p.employee_id || "未登记工号") : "有多位员工叫「"+esc(key)+"」"}</h2>
          <p class="help">${p ? esc([p.dept_l1,p.dept_l2].filter(Boolean).join(" / ") || "未关联部门")+" · 只列单独挂接的访谈。" : "请核对工号和部门后选择。"}同名汇总的资料及仅凭姓名匹配的访谈已隐藏。</p>
          ${p ? `<a class="btn sm" href="#/insights/person/${encodeURIComponent(p.name)}">查看同名员工</a>
            ${detail.sessions.some(s=>s.in_rollup && !s.temporary_view)?`<a class="btn sm" href="#/brief/${encodeURIComponent(p.id)}?person=1">准备下一次访谈</a>`:""}`:
            detail.identityOptions.map(m=>`<a class="list-item" href="${personHref(m)}">
              <b>${esc(m.employee_id || "未登记工号")}</b>
              <span>${esc([m.dept_l1,m.dept_l2].filter(Boolean).join(" / ") || "未关联部门")}</span>${icon("chevronRight",14)}</a>`).join("")}
        </section>
        ${p ? `<section class="card pad"><h3>单独挂接的场次</h3>${detail.sessions.map(s=>`<a class="list-item" href="#/sessions/${encodeURIComponent(s.id)}">
          <span>${esc(s.date || "未填日期")} · ${esc(s.title || "未命名访谈")}</span>
          <span class="chip">${s.temporary_view?"临时":s.in_rollup?"已纳入":"未纳入"}</span></a>`).join("")||'<p class="dim">还没有单独挂接的场次。</p>'}</section>`:""}
      </div>`;
    } else {
      const p = detail.person;
      const unlabeled=!p&&!detail.isSelf&&key==="未标注说话人";
      const g = detail.group;
      const facts = g ? g.facts || [] : [];
      const judgments = g ? g.judgments || [] : [];

      const related = (detail.related || []).filter((r) => !String(r.relation).startsWith("conflict"));
      const corroborated = related.filter((r) => r.relation === "corroborated" || r.relation === "same");
      const topicCount = related.filter((r) => r.topic).length;
      const personLinks = ((g && g.conflictLinks) || []).filter((l) => l.status === "candidate" || l.status === "confirmed");
      main = `
        <div class="stack">
          ${insightTabs("person")}
          <div class="card pad">
            <div class="row between">
              <div class="row" style="gap:12px">
                ${avatar(p?.name || key, "lg")}
                <div>
                  <h2 style="font-family:var(--font-serif);font-size:20px">${esc(p?.name || key)}</h2>
                  <div class="muted" style="font-size:12.5px;margin-top:3px">
                    ${p
                      ? `${esc(p.employee_id || "无工号")} · ${esc([p.dept_l1, p.dept_l2].filter(Boolean).join("/") || "花名册无部门")} · ${p.roster_active ? "在当前花名册" : "已不在当前花名册"}`
                      : detail.isSelf
                        ? "本人（分析者）：你说的话与对你的洞察都留在这里。不挂接花名册、不进部门视角；访谈人 本人视角看你的评分、改进点与承诺。"
                        : key === "未标注说话人"
                          ? "发言人未确定。只能回原场逐条核对，不会按整场分配给员工。"
                        : "不是花名册人员：只是分析稿里的说话人标签。归到花名册人员之前，不合并、不挂部门。"}
                  ${detail.isSelf && detail.selfRoster ? `<div class="muted" style="font-size:12.5px;margin-top:3px">花名册记录：${esc(detail.selfRoster.name)} · ${esc([detail.selfRoster.dept_l1, detail.selfRoster.dept_l2].filter(Boolean).join("/") || "无部门")}${detail.selfRoster.employee_id ? " · " + esc(detail.selfRoster.employee_id) : ""}（仅作展示）</div>` : ""}
                  </div>
                  ${p && p.aliases && p.aliases.length ? `<div class="row" style="margin-top:6px">${p.aliases.map((a) => `<span class="chip ghost">别名：${esc(a)}</span>`).join("")}</div>` : ""}
                </div>
              </div>
              <div class="row">
                <span class="chip">${(detail.sessions || []).length} 场</span>
                ${totalBadge("事实",facts.length,waiting?.facts.length)}
                ${totalBadge("判断",judgments.length,waiting?.judgments.length)}
                ${!unlabeled && (detail.sessions || []).length ? `<a class="btn sm" href="#/brief/${encodeURIComponent(p?.id||key)}${p?.id?"?person=1":""}">${icon("book", 14)} 准备下一次访谈</a>` : ""}
                ${p && !p.from_roster && !p.employee_id ? `<button type="button" class="btn xs ghost" data-action="person:merge" data-id="${esc(p.id)}" data-name="${esc(p.name)}">检查空档案合并</button>` : ""}
              </div>
            </div>
          </div>
          ${reviewRecords(d)}
          ${issueSection(issues||[],"person",d.subjectKey)}
          ${insights(d)}
          ${detail.pendings && detail.pendings.length ? `<div class="banner warn">${icon("pending", 16)}<div>有 ${detail.pendings.length} 条待确认项涉及${p?"这个人":"这个标签"}：${esc(detail.pendings.map((x) => (x.type === "same_person" ? "疑似同一人 " + (x.names || []).join(" / ") : "未匹配说话人 " + (x.label || ""))).join("；"))}。<a href="#/pending?focus=${encodeURIComponent(detail.pendings[0].id)}">去处理</a></div></div>` : ""}
          ${unlabeled?`<section class="card pad" data-no-speaker>
            <strong>无发言标签的原件仅作业务记录。不能凭参会名单推断谁说过这句话。</strong>
            <div class="help">请回原场逐条核对。条目如有需要更正的标注，请先对照文字稿。</div>
            <div class="row">${(detail.sessions||[]).slice(0,3).map(s=>`<a class="btn sm" href="#/sessions/${encodeURIComponent(s.id)}?tab=items">${esc(s.title||s.date||"回到原场")} ↗</a>`).join("")||
              '<a class="btn sm" href="#/sessions">回到访谈记录</a>'}</div>
          </section>` : !p && !detail.isSelf ? `<div class="card pad"><div class="row between"><div><strong>相同标签的身份要按场次区分</strong>
            <div class="help">请先核对原场的当前标签和原话，再按工号确认。一次只处理一场，不登记全局别名。</div></div>
            <button class="btn primary" data-action="speaker:assign-label" data-label="${esc(key)}">${icon("plus", 14)} 逐场核对归属</button>
          </div></div>` : ""}
          <div class="card">
            <div class="card-head"><h3>场次</h3><span class="sub">按日期</span></div>
            <div class="card-body">
              ${(detail.sessions || []).length ? `<div class="timeline">${detail.sessions.map((s) => `
                <div class="tl-item${Number(s.temporary_view) === 1 ? " legacy" : ""}">
                  <div class="tl-date">${esc(s.date || "未填日期")}</div>
                  <div class="tl-title"><a href="#/sessions/${esc(s.id)}">${esc(s.title)}</a> ${s.legacy ? '<span class="chip warn">历史稿</span>' : Number(s.temporary_view) === 1 ? '<span class="chip warn">临时查看</span>' : Number(s.in_rollup) === 1 ? '<span class="chip accent">已累计</span>' : ""}${s.linked ? '<span class="chip ghost">已挂接</span>' : s.id ? '<span class="chip ghost">条目来自这场</span>' : ""}</div>
                </div>`).join("")}</div>` : emptyState({ title: "没有场次" })}
            </div>
          </div>
          ${g ? `
            <div class="card statement-card" data-ui-anchor="person:statement:${esc(key)}">
              <div class="card-head"><h3>说法变化与跨场对照</h3><span class="sub">待你确认 ${personLinks.length} 组 · 相关候选 ${related.length} 条 · 机器比对</span></div>
              <div class="card-body">
                <div class="statement-guide">
                  <span><b>说法变化</b>：与之前说过的对不上，等你确认。</span>
                  <span><b>跨场对照</b> 同一来源的复述不能互证。${corroborated.length ? "措辞相近 " + corroborated.length + " 组" : "暂无相近表述"} · ${topicCount} 条话题相关（未判方向）。</span>
                </div>
                ${personLinks.length ? `<div class="statement-group"><div class="sg-head"><h4>说法对不上</h4><span class="chip warn">${personLinks.length} 组待确认</span><span class="spacer"></span><span class="dim">展开一条看两边原话</span></div><div class="stack tight">${personLinks.map(conflictPair).join("")}</div></div>` : ""}
                ${related.length ? `<div class="statement-group"><div class="sg-head"><h4>跨场相关</h4><span class="dim">同话题，机器候选</span><span class="spacer"></span><span class="dim">${related.length} 条</span></div><div class="stack tight">${related.slice(0, 12).map(relatedPair).join("")}</div>${related.length > 12 ? `<details class="statement-more" data-ui-key="person:statement-more:${esc(key)}"><summary>还有 ${related.length - 12} 条话题相关 · 展开</summary><div class="stack tight" style="margin-top:8px">${batch(d,"related",related.slice(12),rs=>rs.map(relatedPair).join(""),{lazy:true,grid:"stack tight"})}</div></details>` : ""}<p class="help" style="margin-top:8px">${esc(g.relatedNote || "")}</p></div>` : (personLinks.length ? "" : emptyState({ title: (detail.sessions || []).length < 2 ? "只有 1 场访谈，还比不了说法" : "暂未找到跨场相关条目", desc: (detail.sessions || []).length < 2 ? "「说法变化 / 跨场对照」要把同一个人的两场以上说法放在一起看；等有第二场再来。" : `已比对 ${(detail.sessions || []).length} 场；同一话题、方向一致或说法对不上时才会出现在这里。` }))}
              </div>
            </div>
            <details class="card collapse-card" data-ui-key="person:facts:${esc(key)}">
              <summary class="card-head"><h3>已核实的事实</h3><span class="sub">${facts.length} 条 · 点击展开</span></summary>
              <div class="card-body">${facts.length ? batch(d,"facts",facts,rs=>rs.map(x=>itemCard(toItem(x,"fact"),{showSession:true})).join(""),{lazy:true,grid:"items-group"}) : emptyState({ title: "暂无已核实的事实" })}</div>
            </details>
            <details class="card collapse-card" data-ui-key="person:judgments:${esc(key)}">
              <summary class="card-head"><h3>已核实的判断</h3><span class="sub">${judgments.length} 条 · 点击展开</span></summary>
              <div class="card-body">${judgments.length ? batch(d,"judgments",judgments,rs=>rs.map(x=>itemCard(toItem(x,"judgment"),{showSession:true})).join(""),{lazy:true,grid:"items-group"}) : emptyState({ title: "没有判断" })}</div>
            </details>
            <div class="grid grid-2">
              <div class="card"><div class="card-head"><h3>访谈人 在这些场次的总分</h3></div>
                <div class="card-body">${(g.maxScores || []).length ? (g.maxScores || []).map((r) => `
                  <div class="stat-line" style="margin-bottom:8px"><span class="sl-label" style="width:160px" title="${esc((r.date || "") + " " + (r.title || ""))}"><a href="#/sessions/${esc(r.session_id)}">${esc(r.date || "")} ${esc(r.title)}</a></span>
                    <span style="flex:1"></span>${r.total && r.total.status === "ok" ? scorePill(r.total.score) : `<span class="dim" title="${esc((r.total && r.total.message) || "")}">${r.total && r.total.status === "incomplete" ? "缺维" : r.total && r.total.status === "dimension_mismatch" ? "旧维度" : "—"}</span>`}</div>`).join("") : emptyState({ title: "没有分数" })}</div></div>
              <details class="card collapse-card" data-ui-key="person:actions:${esc(key)}"><summary class="card-head"><h3>本人作出的承诺</h3><span class="sub">${(g.promises||[]).length} 条 · 点击展开</span></summary>
                <div class="card-body">
                  <p class="help">共同参会不能证明责任归属。需要向对方反馈的事项，请查阅会前简报。</p>
                  ${g.promises?.length?batch(d,"person-promises",g.promises,rs=>rs.map(a=>itemCard({...a,type:"promise",editable:!a.legacy},{showSession:true})).join(""),{lazy:true,grid:"items-group"}):emptyState({title:"尚无可核对的本人承诺"})}
                </div></details>
            </div>
            ${pendingNotes(g.pendingNotes, "person:notes:" + key)}` : `<div class="card pad">${emptyState({ iconName: "person", title: "这个人还没有累计内容", desc: "他还没有进入累计的场次，或场次里没有抽出条目。" })}</div>`}
        </div>`;
    }
    return `<div class="stack">${sandboxRibbon(meta, (meta && meta.temporarySessionCount) || 0)}<div class="split wide">${side}${main}</div></div>`;
  },
  mount:mountDesk,
};

on("person:merge",el=>openSpeakerAssignment(el,r=>navigate(personHref(r.target))));
