import {api,esc,errMessage,icon} from "../core.js";

const cards=[
  ["items","items","证据库","按场次、说话人或部门追溯记录。",c=>"已核实 "+fmt(c.viewFacts)+" 条事实 · "+fmt(c.viewJudgments)+" 条判断"],
  ["pending","pending","待确认","处理同名、别名和未匹配的说话人。",c=>fmt(c.pending)+" 条待确认"],
  ["roster","roster","花名册","按工号更新姓名、部门和在职状态。",c=>fmt(c.people)+" 条人员记录"],
  ["versions","versions","版本记录","追查一次修改前后的内容和原因。",c=>fmt(c.versions)+" 次变更"],
  ["settings","settings","设置","管理分析、七维占比和本地备份。",()=>"备份与导出"]
];
const options={all:"全部场次",review:"有未核实条目",timing:"有定位缺口",refs:"有引用且待核",empty:"没有条目",holds:"升级后待复查"};
const format=new Intl.NumberFormat("zh-CN");
const fmt=value=>format.format(value);

function navigation(){
  return `<div class="grid grid-3">${cards.map(([path,symbol,label,description])=>`
    <a class="data-entry card" href="#/${path}">
      <span class="data-entry-icon">${icon(symbol,19)}</span>
      <div><h3>${label}</h3><p class="muted">${description}</p><span class="data-entry-n" data-quantity="${path}">正在统计…</span></div>
      <span class="data-entry-go">${icon("chevronRight",16)}</span>
    </a>`).join("")}</div>`;
}

function pager({page,pages,pageSize,total,filter}){
  const n=(page-1)*pageSize;
  if(!total)return "";
  const shown=[...new Set([1,page-1,page,page+1,pages].filter(i=>i>=1&&i<=pages))];
  return `<nav aria-label="核查记录分页" class="row" style="justify-content:space-between">
    <span class="dim num">显示 ${fmt(n+1)}–${fmt(Math.min(n+pageSize,total))} / ${fmt(total)} ${filter==="holds"?"项":"场"}</span>
    ${pages===1?"":`<div class="row" style="gap:4px">
      <button class="btn sm" data-jump="${page-1}" ${page===1?"disabled":""}>上一页</button>
      ${shown.map((p,i)=>`${i&&p>shown[i-1]+1?"…":""}<button class="btn sm ${page===p?"primary":"ghost"}" data-jump="${p}"
        aria-label="第 ${p} 页" ${page===p?'aria-current="page" disabled':""}>${p}</button>`).join("")}
      <button class="btn sm" data-jump="${page+1}" ${page===pages?"disabled":""}>下一页</button></div>`}
  </nav>`;
}

function summary({counts:c}){
  return `<span>未归档 <strong>${fmt(c.sessionsTotal)}</strong> 场 · 已纳入 ${fmt(c.sessionsRollup)} 场 ·
    临时查看 ${fmt(c.sessionsTemporary)} 场 · 其余未纳入 <a href="#/sessions?filter=pending">${fmt(c.outside)} 场</a></span>
    ${c.sessionsFailed?`<a class="btn xs" href="#/sessions?filter=failed">查看失败场次 ${fmt(c.sessionsFailed)}</a>`:""}
    <span class="spacer"></span><a href="#/sessions?filter=archived">回收站 ${fmt(c.sessionsArchived)} 场</a>`;
}

function rechecks({holds}){
  return `<div class="banner warn">只列当前已纳入场次里，本次升级因发言、原件或约定需要复查而暂停的核对。同一条目可有两项。相关洞察与后续引用须另行核对。
    找不到依据时，可保留待核。不要用确认发言代替核实事件。</div>
    ${holds.length?`<div class="table-wrap"><table class="table" data-rechecks><thead>
      <tr><th>原场次</th><th>暂停的核对</th><th>当时原因</th><th>下一步</th></tr></thead>
      <tbody>${holds.map(r=>{
        const speech=r.purpose==="speech",action=r.purpose==="action";
        const link="#/sessions/"+encodeURIComponent(r.sessionId)+"?tab="+(action?"actions":"items")+"&focus="+encodeURIComponent(r.id);
        return `<tr><td class="wrap">${esc(r.title)}<br><span class="dim">${esc(r.date||"未填日期")}</span></td>
          <td class="nowrap">${speech?"发言归属":action?"行动约定":r.table==="facts"?"事实原件":"判断依据"}</td>
          <td style="max-width:44ch;white-space:normal;overflow-wrap:anywhere">${esc(r.reason)}</td>
          <td><a class="btn sm" href="${esc(link)}">${speech?"核对发言":action?"核对交付":"核对依据"}</a></td></tr>`;
      }).join("")}</tbody></table></div>`:"<p>当前没有升级后仍待复查的核对。</p>"}`;
}
function audit(data){
  const {totals:t,sizes,filter,page,counts:c}=data;
  const nav=pager(data);
  const rows=data.sessions.map(r=>`<tr>
    <td class="nowrap dim">${esc(r.date||"未填日期")}</td>
    <td><a class="title" href="#/sessions/${encodeURIComponent(r.id)}?tab=items"
      style="overflow-wrap:anywhere">${esc(r.title||"未命名场次")}</a></td>
    <td class="num">${r.total||"—"}</td>
    <td class="num">${r.total?fmt(r.checked):"—"}</td>
    <td class="num">${r.total?fmt(r.located):"—"}</td>
    <td class="num">${r.total?fmt(r.total-r.located):"—"}</td>
    <td class="num">${r.withReferences?fmt(r.referencesToReview)+" / "+fmt(r.withReferences):"—"}</td>
  </tr>`).join("");
  return `<div class="card-head"><h3>按场核查</h3><span class="sub">已纳入的 ${fmt(c.sessionsRollup)} 场 · 只看当前版本，不含试算</span>
    <span class="spacer"></span>${sizes.holds&&filter!=="holds"?`<button class="btn sm" data-audit-filter="holds">升级暂停 · 复查 ${fmt(sizes.holds)} 项</button>`:""}
    <button type="button" class="btn xs" data-refresh>刷新</button></div>
    <div class="card-body stack" data-active-filter="${filter}" data-active-page="${page}">
      <div class="q-summary" style="margin-bottom:0">
        <div><span>已核实并计入累计 / 全部条目</span><strong class="q-num num">${fmt(t.checked)}<small> / ${fmt(t.total)}</small></strong></div>
        <div><span>时间码命中发言起点 / 全部条目</span><strong class="q-num num">${fmt(t.located)}<small> / ${fmt(t.total)}</small></strong></div>
        <div><span>有引用标记的判断中，待核实 / 总数</span><strong class="q-num num">${fmt(t.referencesToReview)}<small> / ${fmt(t.withReferences)}</small></strong></div>
      </div>
      <div class="help">可定位发言不等于核实事件，条目数量不能衡量结论的可信度。引用标记可能缺失原件，需打开场次逐条核对。<br>
        定位缺口包括时间码缺失或格式不明 ${fmt(t.missing)} 条、未匹配发言 ${fmt(t.unmatched)} 条、原文无可校验时间码 ${fmt(t.unknown)} 条。</div>
      <div class="seg" style="align-self:start;flex-wrap:wrap" role="group" aria-label="筛选核查记录">
        ${Object.entries(options).filter(([k])=>k!=="holds"||sizes.holds||filter===k).map(([k,label])=>`<button type="button" class="${filter===k?"active":""}" data-audit-filter="${k}"
          aria-pressed="${filter===k}">${label} <span class="num">${fmt(sizes[k])}</span></button>`).join("")}
      </div>
      ${nav}
      ${filter==="holds"?rechecks(data)+(data.pages>1?nav:""):rows?`<div class="table-wrap"><table class="table">
        <thead><tr><th>日期</th><th>打开场次核对</th><th class="num">条目</th><th class="num">已核实</th>
        <th class="num">命中起点</th><th class="num">定位缺口</th><th class="num">有引用的判断 · 待核 / 总数</th></tr></thead>
        <tbody>${rows}</tbody></table></div>${data.pages>1?nav:""}`:`<div class="banner">
          ${c.sessionsRollup?'当前筛选下没有场次。<button class="btn xs" data-audit-filter="all">查看全部场次</button>':
            '暂无已纳入的场次。<a href="#/sessions">去访谈检查导入和分析进度</a>'}</div>`}
    </div>`;
}

export const dataView={
  title:"资料",
  subtitle:"查原件、核归属、追踪修改",
  render(){
    return `<div class="stack data-hub">${navigation()}
      <div class="row" data-collection>正在核对本地资料…</div>
      <div class="card flush" data-audit aria-busy="true"><div class="card-body"><div class="skeleton" style="height:200px"></div></div></div></div>`;
  },
  mount(ctx,root){
    const host=root.querySelector(".data-hub");
    const auditBox=host.querySelector("[data-audit]"),collection=host.querySelector("[data-collection]");
    let filter=Object.hasOwn(options,ctx.query.filter)?ctx.query.filter:"all";
    let page=Number(ctx.query.page);
    if(!Number.isSafeInteger(page)||page<1)page=1;
    let controller;
    const refresh=async(scroll=false)=>{
      controller?.abort();
      controller=new AbortController();
      const {signal}=controller,hash=location.hash;
      auditBox.setAttribute("aria-busy","true");
      auditBox.inert=true;
      try{
        const params=new URLSearchParams({filter,page:String(page)});
        const data=await api("/api/data-page?"+params,{signal,cache:"no-store"});
        if(signal.aborted||!host.isConnected||location.hash!==hash)return;
        page=data.page;
        if(filter==="all")params.delete("filter");
        if(page===1)params.delete("page");else params.set("page",String(page));
        history.replaceState(history.state,"","#/data"+(params.size?"?"+params:""));
        for(const [path,,,,label] of cards)host.querySelector(`[data-quantity="${path}"]`).textContent=label(data.counts);
        collection.innerHTML=summary(data);
        auditBox.innerHTML=audit(data);
        if(scroll)auditBox.scrollIntoView({block:"start"});
      }catch(error){
        if(signal.aborted||!host.isConnected||location.hash!==hash)return;
        for(const field of host.querySelectorAll("[data-quantity]"))field.textContent="";
        collection.textContent="资料统计未更新";
        auditBox.innerHTML=`<div class="banner warn" role="alert">${esc(errMessage(error))}<button class="btn sm" data-refresh>重试</button></div>`;
      }finally{
        if(!signal.aborted){auditBox.inert=false;auditBox.removeAttribute("aria-busy");}
      }
    };
    host.onclick=e=>{
      const b=e.target.closest("button");
      if(!b)return;
      if(b.dataset.auditFilter){filter=b.dataset.auditFilter;page=1;refresh();}
      else if(b.dataset.jump){page=Number(b.dataset.jump);refresh(true);}
      else if(b.hasAttribute("data-refresh"))refresh();
    };
    const recheck=()=>{if(!document.hidden)refresh();};
    document.addEventListener("visibilitychange",recheck);
    window.addEventListener("focus",recheck);
    ctx.onCleanup(()=>{controller?.abort();document.removeEventListener("visibilitychange",recheck);window.removeEventListener("focus",recheck);});
    refresh();
  }
};
