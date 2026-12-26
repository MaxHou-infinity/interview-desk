import {get,post,esc,toastOk,toastErr,errMessage,confirmDialog} from "../core.js";
import {navigate} from "../router.js";
import {metrics,windows,checks,periodDays,checkPlan,checkRecords,checkReview,describeMeasure} from "../measures.js";

const api="/api/measures";
const stage={main:"主指标",guard:"护栏指标"};
const period={before:"基线期",after:"观察期"};
const events={create:"拟定口径",edit:"修订口径",freeze:"锁定口径",record:"记录读数",review:"人工核对",rebase:"重核来源"};
const checked={same:"可比",different:"有差异",unknown:"待核对"};
const template={
  change:"试行一页交接清单",scope:"同一产品线、同一类已完成订单",source:"交付台账与复核工时记录",
  main:{name:"返工订单占比",kind:"rate",totalLabel:"发生过返工的订单数",nLabel:"已完成订单数",unit:"%",direction:"lte",target:""},
  guard:{name:"每单复核时间",kind:"mean",totalLabel:"复核分钟数合计",nLabel:"已完成订单数",unit:"分钟/单",direction:"lte",target:""}
};
const link=(study,params={})=>"#/measures"+(study?"?"+new URLSearchParams({study,...params}):"");
const back=id=>"#/studies/"+encodeURIComponent(id);
const cardLink=(d,params={})=>link(d.study.id,{card:d.card.id,...params});
const disabled=d=>d.study.closed||d.study.unavailable||d.card?.historical;
const dates=(p,key)=>p[key+"From"]+" 至 "+p[key+"To"]+" · "+periodDays(p[key+"From"],p[key+"To"])+" 天";
const goal=m=>(m.direction==="lte"?"≤ ":"≥ ")+esc(m.target)+esc(m.unit);
const field=(name,title,value="",limit=180,opts="")=>`<label>${esc(title)}<input class="input" name="${name}" maxlength="${limit}" value="${esc(value)}" ${opts}></label>`;
const select=(name,title,values,value)=>`<label>${esc(title)}<select name="${name}" class="input">
  ${Object.entries(values).map(([k,v])=>`<option value="${k}" ${k===value?"selected":""}>${esc(v)}</option>`).join("")}</select></label>`;
function due(today,ended){
  const day=i=>new Date(Date.parse(today)+86400000*i).toISOString().slice(0,10);
  const start=ended?-14:0;
  return {beforeFrom:day(start-14),beforeTo:day(start-1),afterFrom:day(start),afterTo:day(start+13)};
}
function title(d){
  const s=d.study;
  return `<header class="mo-nav"><a href="${back(s.id)}">← 返回专题</a>
    <a href="#/capacity">算一笔业务账</a>
    <a href="#/measures">全部专题的业务观察</a>${d.card||d.mode?`<a href="${esc(link(s.id))}">本专题观察卡</a>`:""}</header>
    <h2>${esc(s.title)}</h2>
    ${s.closed?'<p class="mo-warning">专题已收起，只能回看。</p>':""}
    ${s.unavailable?`<p class="mo-warning">专题中 ${s.unavailable} 段原话失效。请回专题核对，暂停比较和修改。</p>`:""}`;
}
function home(studies){
  return `<h2>把访谈里的问题，带回业务现场核对</h2>
    <p>选一个私人专题，约定要观察的结果和不能突破的代价，再核对前后两期的数据。</p>
    <div class="mo-index">${studies.map(s=>`<a href="${esc(link(s.id))}">
      <b>${esc(s.title)}</b><span>${s.state==="closed"?"已收起 · ":""}${s.total} 张观察卡　→</span></a>`).join("")}</div>
    <a class="btn" href="#/capacity">算一笔业务账</a>
    <a class="btn" href="#/studies">${studies.length?"管理私人专题":"先创建一个专题"}</a>`;
}
function list(d){
  return `<div class="mo-header"><div><h3>业务观察</h3>
    <p>主指标看目标，护栏指标看代价。每张卡记录一组业务调整和两个观察周期。</p></div>
    ${disabled(d)?"":`<a class="btn primary" href="${esc(link(d.study.id,{new:"1"}))}">新建观察卡</a>`}</div>
    ${d.rows.length?`<div class="mo-index">${d.rows.map(x=>`<a href="${esc(link(d.study.id,{card:x.id}))}">
      <div><b>${esc(x.change)}</b><p>${x.beforeFrom} 至 ${x.afterTo}　·　${esc(x.main)} / ${esc(x.guard)}</p></div>
      <span>${x.status}　→</span></a>`).join("")}</div>`:`<div class="mo-box"><b>例如，试行交接清单后，返工订单少了多少？复核时间有没有变长？</b>
      <p>先写清楚计入哪些订单、数据来自哪里。锁定目标后再填真实分子和分母，留意结果不同的个案。</p></div>`}`;
}

function planForm(d){
  const p=d.card?.plan||due(d.today,false);
  return `<div class="mo-header"><h3>1　约定两期的观察口径</h3>
    <button type="button" class="btn sm" data-template>试填交接清单示例</button></div>
    ${field("change","计划观察哪一项业务调整",p.change,150,'required placeholder="如，试行新的交接流程"')}
    <div class="mo-grid">${field("scope","纳入哪些样本，排除哪些",p.scope,180,"required")}
      ${field("source","计划从哪些台账取数",p.source,180,"required")}</div>
    <div class="mo-header"><b>两期都含首尾日期</b><div>
      <button type="button" class="btn sm" data-window="future">从今天起观察 14 天</button>
      <button type="button" class="btn sm" data-window="ended">回看已结束的两期</button></div></div>
    <div class="mo-grid">${windows.map(k=>`<div class="mo-grid">
      ${field(k+"From",period[k]+"开始",p[k+"From"],10,'type="date" required')}
      ${field(k+"To",period[k]+"结束",p[k+"To"],10,'type="date" required')}</div>`).join("")}</div>
    <div class="mo-grid">${metrics.map(key=>{
      const m=p[key]||{kind:key==="main"?"rate":"mean",unit:key==="main"?"%":""};
      return `<section class="mo-box" data-metric="${key}">
        <h4>${stage[key]} · ${key==="main"?"希望达到什么目标":"不能突破的代价或底线"}</h4>
        <div class="mo-grid">${field(key+".name","指标名",m.name,60,"required")}
          ${select(key+".kind","计算方式",{rate:"发生占比",mean:"平均值"},m.kind)}</div>
        <div class="mo-grid">${field(key+".totalLabel","分子 · 发生数或合计",m.totalLabel,80,"required")}
          ${field(key+".nLabel","分母 · 样本量",m.nLabel,80,"required")}</div>
        <div class="mo-triple">${select(key+".direction","方向",{lte:"不超过 ≤",gte:"不低于 ≥"},m.direction)}
          ${field(key+".target","界限",m.target,14,'required inputmode="decimal"')}
          ${field(key+".unit","结果单位",m.unit,20,"required")}</div></section>`;
    }).join("")}</div>`;
}
function recordsForm(d){
  const {plan:p,records}=d.card;
  return `<h3>2　对照台账，填写两期读数</h3>
    <p>可以先填基线。某项没有数据时两格都留空，确实没有样本时两格都填 0。修改读数或出处后需要重新核对。</p>
    <div class="mo-grid">${windows.map(k=>{
      const w=records?.[k];
      return `<section class="mo-box"><h4>${period[k]}</h4><p>${dates(p,k)}</p>
        ${field(k+".source","本期实际数据出处与版本",w?.source,180,'placeholder="例如，交付台账 3 月 31 日快照"')}
        ${metrics.map(name=>{
          const m=p[name],v=w?.[name];
          return `<h4>${stage[name]} · ${esc(m.name)}（${esc(m.unit)}）</h4>
            <div class="mo-grid">
              ${field(k+"."+name+".total",m.totalLabel,v?.total,14,'inputmode="decimal"')}
              ${field(k+"."+name+".n",m.nLabel,v?.n,9,'inputmode="numeric"')}</div>`;
        }).join("")}</section>`;
    }).join("")}</div>`;
}

const notes={exception:"同期反例或已查范围",alternative:"还有什么同时发生的变化",next:"下一步如何核对"};
function reviewForm(d){
  const r=d.card.review;
  return `<h3>3　先核对可比性，再找反例</h3>
    <p>口径有差异或还不确定时，仅并列读数。务必核对两期都已结算，访谈中的猜测不算业务数据。</p>
    ${readings(d,false)}
    ${Object.entries(checks).map(([key,label])=>select(key,label,{unknown:"暂不确定",same:"已核对，可比",different:"有差异"},r?.[key])).join("")}
    <div class="mo-grid">${Object.entries(notes).map(([key,label])=>`<label>${label}
      <textarea rows="2" class="input" name="${key}" maxlength="500" required>${esc(r?.[key])}</textarea></label>`).join("")}</div>`;
}
function editor(d){
  const edit=d.mode,form=edit==="plan"?planForm(d):edit==="records"?recordsForm(d):reviewForm(d);
  return `<form autocomplete="off" class="mo-form" data-step="${edit}">${form}
    <footer><output aria-live="polite"></output>
      <a class="btn" href="${esc(d.card?cardLink(d):link(d.study.id))}">返回</a>
      <button type="submit" class="btn primary">${{plan:"保存口径",records:"保存读数",review:"保存核对"}[edit]}</button>
    </footer></form>`;
}

function readings(d,show=true){
  const {plan:p,records}=d.card;
  const {readings:values}=describeMeasure(d.card,d.today);
  return `<div class="mo-grid">${metrics.map(name=>{
    const m=p[name],v=values[name];
    return `<section class="mo-box" data-metric="${name}">
      <div class="mo-header"><h4>${stage[name]} · ${esc(m.name)}</h4><b>${goal(m)}</b></div>
      <p>${esc(m.totalLabel)} / ${esc(m.nLabel)}　·　${m.kind==="rate"?"占比":"平均值"}</p>
      <div class="mo-grid">${windows.map(k=>{
        const sample=records?.[k]?.[name];
        return `<div><small>${period[k]}</small><strong>${esc(v[k])}</strong>
          ${sample?.n?`<span>${sample.total} / ${sample.n}</span>`:""}</div>`;
      }).join("")}</div>
      ${show && v.change?`<div class="mo-outcome ${v.within?"":"alert"}">
        <span>${esc(v.change)}</span><b>${name==="guard"?(v.within?"护栏内":"超出护栏"):(v.within?"达到数值目标":"未达数值目标")}</b></div>`:""}</section>`;
  }).join("")}</div>`;
}

function sheet(d){
  const {card:c,study:s}=d;
  const {plan:p,review,records}=c;
  const {blocked,reminders}=describeMeasure(c,d.today);
  const go=(edit,label,primary="")=>`<a class="btn ${primary}" href="${esc(cardLink(d,{edit}))}">${label}</a>`;
  return `<div class="mo-header"><h3>${esc(p.change)}</h3>
    <div>${disabled(d)?"":c.sourceIssue?'<button class="btn" data-rebase>重新核对来源</button>':
      !c.frozenDay?go("plan","调整口径")+'<button class="btn primary" data-freeze>锁定并录入</button>':
      go("records",records?"修订读数":"录入读数",records?"":"primary")+
      (records && p.afterTo<d.today?go("review",review?"修订核对":"核对条件与反例",review?"":"primary"):"")}
    </div></div>
    <p>${c.frozenDay?"口径锁定于 "+c.frozenDay:"口径草案 · 锁定后方可录入读数"}</p>
    <p>样本范围　${esc(p.scope)}<br>计划来源　${esc(p.source)}</p>
    <div class="mo-grid">${windows.map(k=>`<p>${period[k]}　${dates(p,k)}
      ${records?.[k].source?`<br>取数　${esc(records[k].source)}`:""}</p>`).join("")}</div>
    ${c.historical?`<p class="mo-warning">历史版本 ${c.revision}　<a href="${esc(cardLink(d))}">回到当前版本</a></p>`:""}
    ${c.sourceIssue&&!s.unavailable?`<p class="mo-warning">${esc(c.sourceIssue)}</p>`:""}
    ${readings(d)}
    ${blocked.length?`<p class="mo-warning">仅列读数　${esc(blocked.join(" "))}</p>`:
      "<p>以上比较只描述这两批样本中的同期变化，不能证明由这项调整引起。显示值取近似数，界限用原始分子和分母核对。</p>"}
    ${reminders.length?`<p>${esc(reminders.join(" "))}</p>`:""}
    ${review&&!c.sourceIssue?`<section class="mo-box"><h4>人工核对</h4>
      <p>${Object.entries(checks).map(([k,label])=>label+" · "+checked[review[k]]).join("<br>")}</p>
      ${Object.entries(notes).map(([k,label])=>`<h4>${label}</h4><p>${esc(review[k])}</p>`).join("")}</section>`:""}
    <div class="mo-history">${select("version","版本回看",Object.fromEntries(d.history.map(v=>[v.revision,
      "版本 "+v.revision+" · "+events[v.event]+" · "+new Date(v.created_at).toLocaleString("zh-CN")])),String(c.revision))}
    ${!disabled(d)&&!c.sourceIssue?`<a class="btn" href="${esc(cardLink(d,{copy:"1"}))}">沿用口径另开一期</a>`:""}</div>`;
}
const drafts=new Map();
function currentDraft(d){
  return JSON.stringify([d.workspaceId,d.study.id,d.study.stamp,d.card?.id,d.card?.revision,d.mode,d.copy]);
}
const dataFor=form=>{
  const obj={};
  for(const [name,v] of new FormData(form)){
    const keys=name.split("."),key=keys.pop();
    const container=keys.reduce((o,k)=>o[k]??={},obj);
    container[key]=v;
  }
  return obj;
};
function resolve(d,query){
  if(!d.study || disabled(d) || d.card?.sourceIssue)return {};
  if(!d.card)return query.new==="1"?{mode:"plan"}:{};
  if(query.copy==="1")return {mode:"plan",copy:true};
  if(query.edit==="plan" && !d.card.frozenDay)return {mode:"plan"};
  if(query.edit==="records" && d.card.frozenDay)return {mode:"records"};
  if(query.edit==="review" && d.card.records && d.card.plan.afterTo<d.today)return {mode:"review"};
  return {};
}

export const measuresView={
  title:"业务观察",subtitle:"对照两期业务数据，同时看目标和代价",
  async load({query}){
    const path=query.card?"/"+encodeURIComponent(query.card)+(query.v?"?revision="+encodeURIComponent(query.v):""):
      query.study?"?study="+encodeURIComponent(query.study):"";
    const data=await get(api+path);
    if(data.card && query.study && query.study!==data.study.id)throw new Error("观察卡和专题不匹配。请从专题重新进入。");
    return {...data,path,...resolve(data,query)};
  },
  render(ctx,d){
    return `<section class="mo-view">
      <div data-changed hidden class="mo-warning">来源或版本已变化。请保留未保存内容，<button class="btn sm" data-refresh>重新核对</button></div>
      ${d.studies?home(d.studies):title(d)+(d.mode?editor(d):d.card?sheet(d):list(d))}
      <p class="mo-private">个人工作记录 · 只在本机保存，不进入员工档案、累计或 AI 输入。手工核对同期差异，不能据此判断因果。</p>
    </section>`;
  },
  mount(ctx,root,d){
    const host=root.querySelector(".mo-view");
    const q=s=>host.querySelector(s),form=q("form");
    let waiting=false,dirty=false,stale=false;
    const markChanged=()=>{
      stale=true;q("[data-changed]").hidden=false;
      for(const x of host.querySelectorAll(".mo-outcome"))x.hidden=true;
      for(const x of host.querySelectorAll("[type=submit],[data-freeze],[data-rebase]"))x.disabled=true;
    };
    const refresh=async()=>{
      if(waiting||stale||document.hidden||!host.isConnected)return;
      try{
        const next=await get(api+d.path);
        if(!host.isConnected || waiting)return;
        if(next.workspaceId!==d.workspaceId || next.study?.stamp!==d.study?.stamp ||
          next.today!==d.today || next.history?.[0]?.revision!==d.history?.[0]?.revision ||
          (!d.card && JSON.stringify(next.rows||next.studies)!==JSON.stringify(d.rows||d.studies))){
          if(dirty)markChanged();
          else ctx.reload({keepScroll:true});
        }
      }catch{if(host.isConnected)markChanged();}
    };
    const events=new AbortController();
    const signal=events.signal;
    window.addEventListener("focus",refresh,{signal});
    document.addEventListener("visibilitychange",refresh,{signal});
    window.addEventListener("beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue=true;}},{signal});
    ctx.onCleanup(()=>events.abort());
    q("[data-refresh]").onclick=()=>ctx.reload({keepScroll:true});
    if(!d.study)return;
    const key=currentDraft(d);
    const action=async(op,extra={})=>{
      if(waiting||stale)return;
      const body={op,stamp:d.study.stamp,...extra,...(op==="create"?{studyId:d.study.id}:
        {id:d.card.id,revision:d.card.revision})};
      waiting=true;host.inert=true;
      try{
        const next=await post(api,body);
        drafts.delete(key);dirty=false;
        if(!host.isConnected)return;
        toastOk(eventsText(op));
        navigate(cardLink(next,op==="freeze"?{edit:"records"}:{}));
      }catch(err){
        if(host.isConnected){
          toastErr(errMessage(err));
          if(err.status===409)markChanged();
        }
      }finally{waiting=false;host.inert=false;}
    };
    if(!form){
      const version=q("[name=version]"),freeze=q("[data-freeze]"),rebase=q("[data-rebase]");
      if(version)version.onchange=()=>navigate(cardLink(d,+version.value===d.history[0].revision?{}:{v:version.value}));
      if(freeze)freeze.onclick=async()=>{
        if(await confirmDialog({title:"锁定业务观察口径？",message:"范围、日期、指标和目标锁定后不能改写。后续可修订读数和核对记录，需更换口径时另开一期。",confirmText:"锁定并录入"})&&host.isConnected)action("freeze");
      };
      if(rebase)rebase.onclick=async()=>{
        if(await confirmDialog({title:"已核对专题和最新原话？",message:"保留现有口径，重新填写读数与反例。旧记录可在历史版本中查看。",confirmText:"确认，重新取数"})&&host.isConnected)action("rebase");
      };
      return;
    }
    const status=q("output");
    const syncKind=()=>{
      if(d.mode!=="plan")return;
      for(const k of metrics){
        const rate=form.elements[k+".kind"].value==="rate",unit=form.elements[k+".unit"];
        unit.readOnly=rate;
        if(rate)unit.value="%";
        else if(unit.value==="%")unit.value="";
      }
    };
    const remember=()=>{
      dirty=true;
      drafts.set(key,Object.fromEntries(new FormData(form)));
      if(drafts.size>8)drafts.delete(drafts.keys().next().value);
      status.textContent="未保存 · 暂留在本标签页";
    };
    const fill=values=>{
      for(const [k,v] of Object.entries(values)){
        if(form.elements[k])form.elements[k].value=v;
      }
      syncKind();remember();
    };
    if(drafts.has(key)){
      fill(drafts.get(key));
      status.textContent="已恢复本页未保存的输入";
    }else if(d.copy){
      const p=d.card.plan;
      const end=new Date(Date.parse(p.afterTo)+86400000*periodDays(p.afterFrom,p.afterTo)).toISOString().slice(0,10);
      fill({beforeFrom:p.afterFrom,beforeTo:p.afterTo,afterFrom:new Date(Date.parse(p.afterTo)+86400000).toISOString().slice(0,10),afterTo:end});
    }else syncKind();
    form.oninput=()=>{syncKind();remember();};
    form.onchange=()=>{syncKind();remember();};
    form.onclick=async e=>{
      const b=e.target.closest("button[type=button]");
      if(!b)return;
      if(b.hasAttribute("data-template")){
        if((dirty||d.card) && !await confirmDialog({title:"试填示例？",message:"会替换当前表单中的业务调整和指标，不改动保存的版本。",confirmText:"试填"}))return;
        if(!host.isConnected)return;
        const {main,guard,...base}=template;
        for(const k of metrics)for(const [name,value] of Object.entries(template[k]))base[k+"."+name]=value;
        fill(base);
        status.textContent="请按实际业务修改示例，填写两个界限。";
      }
      if(b.dataset.window)fill(due(d.today,b.dataset.window==="ended"));
    };
    form.onsubmit=e=>{
      e.preventDefault();
      const v=dataFor(form);
      const check=d.mode==="plan"?checkPlan(v):d.mode==="records"?checkRecords(d.card.plan,v,d.today):checkReview(v);
      if(!check.ok){status.textContent=check.message;return;}
      const op=d.mode==="plan"?(!d.card||d.copy?"create":"edit"):d.mode==="records"?"record":"review";
      action(op,{[d.mode]:check.value});
    };
  }
};
const eventsText=op=>({create:"口径已保存",edit:"口径已更新",freeze:"口径已锁定",record:"读数已保存，需重新核对",review:"核对记录已保存",rebase:"来源已更新，请重新取数"}[op]);
