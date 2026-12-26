import { esc, icon, state, post, del, toastOk, toastErr, errMessage, confirmDialog, emit, fmtDateTime } from "../core.js";
import { navigate, render } from "../router.js";
import { statusChips, emptyState, scorePill } from "../components.js";
import { openImportModal } from "../importer.js";

const FILTERS = [
  { id: "all", label: "全部" },
  { id: "rollup", label: "已累计" },
  { id: "candidate", label: "有新候选" },
  { id: "pending", label: "未进累计" },
  { id: "imported", label: "待分析" },
  { id: "temporary", label: "临时查看" },
  { id: "failed", label: "分析失败" },
  { id: "archived", label: "回收站" },
];

const searches=new Map();
function remember({q,sort,filter,page}){
  const u=new URLSearchParams();
  if(filter!=="all")u.set("filter",filter);
  if(sort!=="date_desc")u.set("sort",sort);
  if(page>1)u.set("page",page);
  const next={...history.state};
  if(q){
    const key=next.sessionSearch||crypto.randomUUID();
    next.sessionSearch=key;
    searches.delete(key);
    searches.set(key,{workspace:state.workspaceId,q});
    if(searches.size>8)searches.delete(searches.keys().next().value);
  }else delete next.sessionSearch;
  history.replaceState(next,"","#/sessions"+(u.size?"?"+u:""));
}
async function fetchPage(args){
  const data=await post("/api/sessions/page",args);
  return {...args,...data};
}
function pager({page,total,pages,pageSize}){
  const n=(page-1)*pageSize;
  if(!total)return "";
  const nums=[...new Set([1,page-1,page,page+1,pages].filter(i=>i>0&&i<=pages))];
  return `<div class="row" style="justify-content:space-between">
    <span class="dim num">显示 ${n+1}–${Math.min(total,n+pageSize)} / ${total} 场</span>
    ${pages>1?`<nav class="row" aria-label="访谈记录分页" style="gap:5px">
      <button class="btn sm" data-page="${page-1}" ${page===1?"disabled":""}>上一页</button>
      ${nums.map((i,k)=>`${k && i>nums[k-1]+1?"…":""}<button data-page="${i}" class="btn sm ${i===page?"primary":"ghost"}"
        aria-label="第 ${i} 页" ${i===page?'aria-current="page" disabled':""}>${i}</button>`).join("")}
      <button class="btn sm" data-page="${page+1}" ${page>=pages?"disabled":""}>下一页</button>
    </nav>`:""}</div>`;
}
function table(data){
  const {sessions,filter,q,page}=data;
  if(data.expired)return `<p class="banner warn">上一次查找已过期。重新输入检索词，或<button class="btn sm" data-reset>查看全部</button></p>`;
  const rows=sessions.map((s)=>{
      const w = s.weighted;
      const total = w && w.status === "ok" ? scorePill(w.score) : w ? `<span class="dim" title="${esc(w.message || "")}">${w.status === "incomplete" ? "缺维" : w.status === "dimension_mismatch" ? "旧维度" : "—"}</span>` : `<span class="dim">—</span>`;
      const archivedRow = s.archived_at!=null;
      return `
        <tr class="clickable" data-action="session:open" data-id="${esc(s.id)}">
          <td class="nowrap" style="font-variant-numeric:tabular-nums">${esc(s.date || "—")}</td>
          <td>
            <div class="title">${esc(s.title)}</div>
            <div class="row" style="gap:5px;margin-top:4px">${statusChips(s)}${s.pending_count ? `<span class="chip warn">待确认 ${s.pending_count}</span>` : ""}${s.note ? `<span class="dim truncate" style="max-width:340px;font-size:11.5px" title="${esc(s.note)}">${esc(s.note)}</span>` : ""}</div>
          </td>
          <td class="num">${s.fact_count}</td>
          <td class="num">${s.judgment_count}</td>
          <td class="num">${total}</td>
          <td class="num">${s.people_count || "—"}</td>
          <td class="num nowrap dim" style="font-size:11.5px">${esc(fmtDateTime(s.updated_at))}</td>
          <td class="shrink">
            <div class="row" style="gap:4px;flex-wrap:nowrap">
              ${archivedRow
                ? `<button class="btn xs" data-action="session:restore" data-id="${esc(s.id)}">恢复</button><button class="btn xs danger" data-action="session:purge" data-id="${esc(s.id)}" data-title="${esc(s.title)}">彻底删除</button>`
                : `${Number(s.temporary_view) === 1 ? "" : `<a class="btn xs ghost" href="#/sessions/${encodeURIComponent(s.id)}?tab=after" data-after-link>访后回看</a><button class="btn xs" data-action="session:analyze" data-id="${esc(s.id)}">${icon("play", 12)} ${s.analysis_count ? "重新分析" : "分析"}</button>`}
                   <button class="btn xs ghost" data-action="session:archive" data-id="${esc(s.id)}" data-title="${esc(s.title)}" title="移入回收站">${icon("archive", 13)}</button>`}
            </div>
          </td>
        </tr>`;

  }).join("");
  const empty=q||filter!=="all";
  const zero=empty?`<div class="card-body">${emptyState({iconName:"sessions",
    title:q?"没有符合当前条件的访谈":filter==="archived"?"回收站为空":"这个筛选下没有场次",
    desc:q?"可按标题、备注或原文件名查找，试试缩短关键词。":"可以切换到全部记录查看其他访谈。",
    action:'<button class="btn sm" data-reset>查看全部</button>'})}</div>`:
    `<div class="card-body">${emptyState({iconName:"sessions",title:"还没有场次",desc:"将 TXT 或 Markdown 文字稿拖到这里，也可以点导入。",action:'<button class="btn primary" data-action="import:open">导入文字稿</button>'})}</div>`;
  const nav=pager(data);
  return `<div class="stack" data-active-page="${page}">
    ${nav}<div class="card flush">
    ${rows?`<div class="table-wrap"><table class="table">
      <thead><tr><th>日期</th><th>场次</th><th class="num">事实</th><th class="num">判断</th><th class="num">访谈者评分</th><th class="num">人员</th><th class="num">最近修改</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`:zero}
    </div>${data.pages>1?nav:""}</div>`;
}
function filters(data){
  return FILTERS.map(f=>`<button data-action="session:filter" data-filter="${f.id}"
    aria-pressed="${f.id===data.filter}" class="${f.id===data.filter?"active":""}">${f.label}<span class="dim num">${data.counts?.[f.id]??"—"}</span></button>`).join("");
}

export const sessionsView = {
  title:"访谈记录",subtitle:"按场次查找、分析、复核与归档",
  async load(ctx){
    const {filter="all",sort="date_desc",page="1",q=""}=ctx.query;
    const key=history.state?.sessionSearch,previous=searches.get(key);
    if(key && (!previous || previous.workspace!==state.workspaceId))return {expired:true,filter,sort};
    return fetchPage({filter,sort,page:Number(page),q:previous?.q||q});
  },
  skeleton(){
    return '<div class="stack"><div class="skeleton" style="height:44px;border-radius:10px"></div><div class="skeleton" style="height:320px;border-radius:15px"></div></div>';
  },
  render(ctx,data){
    return `<section class="stack" data-session-list>
      <div class="row">
        <div class="search-input">${icon("search",15)}
          <input type="search" class="input" id="sessQ" value="${esc(data.q)}" placeholder="搜标题、备注、原文件名…" aria-label="检索访谈" maxlength="240" autocomplete="off" />
        </div>
        <select class="select" id="sessSort" aria-label="列表排序" style="width:165px">
          ${Object.entries({date_desc:"按日期（新→旧）",date_asc:"按日期（旧→新）",updated:"按最近修改",title:"按标题"}).map(([k,v])=>
            `<option value="${k}" ${k===data.sort?"selected":""}>${v}</option>`).join("")}
        </select>
        <button class="btn primary" data-action="import:open">${icon("upload",14)} 导入文字稿</button>
      </div>
      <div class="seg" role="group" aria-label="访谈状态" data-flags style="align-self:start;flex-wrap:wrap">${filters(data)}</div>
      <div data-results>${table(data)}</div>
      <p class="help">把文件拖到这里也可以导入。${state.sandbox?"试算视图不影响访谈列表。":""}</p>
    </section>`;
  },
  mount(ctx,root,data){
    const host=root.querySelector("[data-session-list]"),q=host.querySelector("#sessQ"),sort=host.querySelector("#sessSort");
    const result=host.querySelector("[data-results]"),flags=host.querySelector("[data-flags]");
    let timer,seq=0,filter=data.filter,composing=false;
    if(!data.expired)remember(data);
    const refresh=async(page=1,scroll=false)=>{
      const token=++seq;
      clearTimeout(timer);
      const focused=document.activeElement;
      const hadPage=result.contains(focused);
      result.inert=true;
      result.setAttribute("aria-busy","true");
      try{
        const next=await fetchPage({q:q.value.trim(),sort:sort.value,filter,page});
        if(!host.isConnected||token!==seq)return;
        const hadFilter=flags.contains(document.activeElement);
        remember(next);
        flags.innerHTML=filters(next);
        result.innerHTML=table(next);
        if(hadFilter)flags.querySelector("[aria-pressed=true]")?.focus({preventScroll:true});
        if(hadPage && document.activeElement===document.body){
          result.inert=false;
          result.querySelector("button:not(:disabled)")?.focus({preventScroll:true});
        }
        if(scroll && host.getBoundingClientRect().top<0)window.scrollTo(0,0);
      }catch(err){
        if(token!==seq||!host.isConnected)return;
        flags.innerHTML=filters({filter});
        result.innerHTML=`<div class="banner warn" role="alert">${esc(errMessage(err))}
          <button class="btn sm" data-page="${page}">重试</button>
          <button class="btn sm" data-reset>重置筛选</button></div>`;
      }finally{
        if(token===seq){result.inert=false;result.removeAttribute("aria-busy");}
      }
    };
    const schedule=()=>{
      clearTimeout(timer);seq++;result.inert=true;
      if(!composing)timer=setTimeout(()=>refresh(),140);
    };
    q.addEventListener("compositionstart",()=>{composing=true;schedule();});
    q.addEventListener("compositionend",()=>{composing=false;schedule();});
    q.oninput=schedule;
    q.onkeydown=e=>{if(e.key==="Enter"&&!composing&&!e.isComposing)refresh();};
    sort.onchange=()=>refresh();
    host.onclick=e=>{
      const button=e.target.closest("button");
      if(!button)return;
      if(button.dataset.filter){filter=button.dataset.filter;refresh();}
      if(button.dataset.page)refresh(Number(button.dataset.page),true);
      if(button.hasAttribute("data-reset")){q.value="";filter="all";sort.value="date_desc";refresh();}
    };
    host.ondragover=e=>e.preventDefault();
    host.ondrop=e=>{
      e.preventDefault();
      if(e.dataTransfer?.files?.length)openImportModal(e.dataTransfer.files);
    };
    ctx.onCleanup(()=>{clearTimeout(timer);seq++;});
  },
};

function goSession(id) { navigate("/sessions/" + id); }

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action='session:open']");
  if (el && !e.target.closest("button, a")) goSession(el.dataset.id);
});

export function registerSessionListActions() {
  document.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-action='session:archive'], [data-action='session:restore'], [data-action='session:purge'], [data-action='session:analyze']");
    if (!el) return;
    const act = el.dataset.action;
    const id = el.dataset.id;
    if (act === "session:archive") {
      const ok = await confirmDialog({ title: "移入回收站", message: `「${el.dataset.title}」会从列表和累计视图里消失，条目和分数都保留，可随时恢复。`, confirmText: "移入回收站" });
      if (!ok) return;
      try { const r = await post("/api/sessions/" + id + "/archive"); toastOk(r.note); emit("status:refresh"); render({ keepScroll: true }); } catch (err) { toastErr(errMessage(err)); }
    } else if (act === "session:restore") {
      try { const r = await post("/api/sessions/" + id + "/restore"); toastOk(r.note); emit("status:refresh"); render({ keepScroll: true }); } catch (err) { toastErr(errMessage(err)); }
    } else if (act === "session:purge") {
      const ok = await confirmDialog({ title: "彻底删除", message: `「${el.dataset.title}」的原文、分析稿、条目、分数和导出文件都会被删除，相关摘录和本场练习也会移除。版本记录、另写的专题笔记与试验记录会保留。`, confirmText: "彻底删除", danger: true, requireText: el.dataset.title });
      if (!ok) return;
      try { const r = await del("/api/sessions/" + id); toastOk(r.note); emit("status:refresh"); render({ keepScroll: true }); } catch (err) { toastErr(errMessage(err)); }
    } else if (act === "session:analyze") {
      goSession(id + "?analyze=1");
    }
  });
}
