import {get,post,esc,errMessage,icon,toastOk} from "../core.js";

const stages={planned:"待反馈",waiting:"等对方回应",resolved:"对方表示已解决",stopped:"停止跟进"};
const permissions={ask:"尚未约定范围",private:"只和本人沟通",anonymous:"约定可匿名转述"};
const events={create:"约定反馈",progress:"记进展或改日期",shared:"已向对方反馈",change:"重新约定沟通范围",continue:"仍需处理",resolve:"对方表示已解决",stop:"停止跟进",reopen:"重新跟进",rebind:"重新核对来源"};
const help={
 create:"对方希望知道什么？如果事情没有进展，约好什么时候说明现状？",
 progress:"写下已做的事、还在等什么或需要更正的记录。改期不会标记为已反馈。",
 shared:"记下实际反馈过的要点。下次回看时，再问对方哪些地方仍有困难。",
 change:"记下重新约定的范围。变更后回到待反馈，旧记录只供回看。",
 continue:"哪些地方仍未解决？记下双方约定的下一步，重新安排反馈。",
 resolve:"用自己的话记录对方的回应。此处只记录反馈结果，不核实业务事实。",
 stop:"说明为什么停止跟进。不会记成对方已确认解决。",
 reopen:"说明恢复跟进的原因，重新安排反馈。",rebind:"核对来源、回访对象和约定范围，写下发生的变化。重新安排反馈。"
};
const attest={
 shared:"我已按约定范围实际向对方反馈",resolve:"我已收到对方明确表示问题已解决的回复",rebind:"我已重新核对当前来源和回访对象"
};
const ended=r=>["resolved","stopped"].includes(r.stage);
const scopeOf=r=>ended(r)?"closed":r.paused?"paused":"open";
const filters={open:["跟进中",r=>scopeOf(r)==="open"],due:["到期",r=>r.due],paused:["待核对",r=>scopeOf(r)==="paused"],closed:["已结束",ended]};
const options=(labels,keys,value)=>keys.map(k=>`<option value="${k}" ${k===value?"selected":""}>${labels[k]}</option>`).join("");
const href=(id,scope)=>"#/feedback"+(id?"/"+encodeURIComponent(id):"")+"?scope="+scope;
function operations(r,source){
  if(!r)return ["create"];
  if(r.paused)return [...(source?["rebind"]:[]),...(ended(r)?[]:["stop"])];
  if(ended(r))return ["reopen"];
  return ["progress",...(r.permission==="ask"?[]:["shared"]),...(r.stage==="waiting"?["continue","resolve"]:[]),"change","stop"];
}
function context(source){
  if(!source)return "";
  return `<details class="fb-origin"><summary>关联${source.action?"行动":"访谈"} · ${esc(source.date)}　${esc(source.title)}</summary>
    ${source.action?`<p>${esc(source.action.content)} · ${esc(({open:"处理中",done:"已完成",dropped:"已放下"})[source.action.status]||source.action.status)}</p>`:""}
    <a href="#/sessions/${encodeURIComponent(source.sessionId)}${source.action?"?tab=actions":""}">核对场次原文和来源</a></details>`;
}
function formMarkup(d){
  const r=d.thread,ops=operations(r,d.source);
  if(!ops.length)return "";
  return `<form class="fb-edit" autocomplete="off">
    ${!r?`<div class="fb-two"><label>反馈主题<input name="subject" class="input" required maxlength="100" placeholder="例如，交接前确认图纸"></label>
      <label>回访对象<input name="contact" class="input" required maxlength="60" placeholder="可用代称或岗位"></label></div>`:
      `<label>这次要记录什么<select name="op" class="input">${options(events,ops)}</select></label>`}
    <label data-scope>约定的沟通范围<select class="input" name="permission">${options(permissions,Object.keys(permissions),r?.paused?"ask":r?.permission)}</select></label>
    <label><span data-hint></span><textarea class="input" name="note" rows="3" ${r?"required":""} maxlength="1200" placeholder="只写必要内容，避免客户或员工身份细节。${r?"":"（可选）"}"></textarea></label>
    <label class="fb-check" hidden><input name="checked" type="checkbox"> <span></span></label>
    <div class="fb-bottom">
      <label data-date>下次回看<input class="input" name="nextDate" type="date" value="${esc(r?.nextDate||d.today)}"></label>
      <button class="btn sm" type="button" data-week>一周后</button>
      <button class="btn primary" type="submit">${r?"保存更新":"保存反馈安排"}</button>
    </div>
    <div class="fb-draft" aria-live="polite"></div>
    <div class="banner danger" hidden role="alert"></div>
  </form>`;
}
function panel(d){
  const r=d.thread;
  if(d.create){
    const existing=d.source?d.rows.filter(t=>!ended(t)&&t.sessionId===d.source.sessionId&&t.actionId===(d.source.action?.id||null)):[];
    return `<h2>安排一次反馈</h2>${context(d.source)}
     ${existing.length?`<div class="banner info">此来源已有记录，先核对是否重复　${existing.map(t=>`<a href="${href(t.id,scopeOf(t))}">${esc(t.subject)}</a>`).join(" · ")}</div>`:""}
     ${formMarkup(d)}`;
  }
  if(!r)return `<div class="fb-empty"><h2>${d.rows.length?"这组暂时没有记录":"把下一次反馈约下来"}</h2>
    <p>${d.rows.length?"切换左侧分组，或安排新的反馈。":"从跟进事项或访谈详情安排反馈，也可以单独记录。工作完成后，仍可回访对方有没有看到变化。"}</p>
    <a class="btn" href="#/feedback?new=1">安排反馈</a></div>`;
  return `<header><span class="chip ${r.paused?"warn":"info"}">${r.paused&&!ended(r)?"待核对":stages[r.stage]}</span>
   <h2>${esc(r.subject)}</h2></header><div class="fb-sub">${esc(r.contact)}　·　${permissions[r.permission]}${r.nextDate?"　·　"+esc(r.nextDate)+" 回看":""}</div>
   ${r.paused?`<p class="banner warn">${d.source?"来源已变动，请重新核对。":"原来源已不可用。"}${ended(r)?"历史记录只供回看。":"已暂停到期提醒，旧记录不能用于确认解决。"}</p>`:""}
   ${context(d.source)}
   ${!ended(r)&&!r.paused&&r.permission==="ask"?'<div class="help">先选择「重新约定沟通范围」，再记录实际反馈。</div>':""}
   ${formMarkup(d)}
   <h3>往来记录 · ${d.log.length}</h3>
   <ol class="fb-history">${d.log.map(e=>`<li><div><strong>${events[e.event]}</strong>　${new Date(e.created).toLocaleString("zh-CN")} · ${permissions[e.permission]}${e.nextDate?" · "+esc(e.nextDate)+" 回看":""}</div><p>${esc(e.note)}</p></li>`).join("")}</ol>`;
}
function directory(d,query=""){
  const filtered=d.bucket.filter(r=>[r.subject,r.contact].some(x=>x.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  return filtered.map(r=>`<a class="fb-entry" ${d.thread?.id===r.id?'aria-current="true"':""} href="${href(r.id,d.group)}">
    <b>${esc(r.subject)}</b><span>${esc(r.contact)} · ${stages[r.stage]}</span>
    <span class="${r.due?"fb-due":""}">${r.paused?"来源有变化":r.nextDate?esc(r.nextDate)+" 回看":"已结束"}</span></a>`).join("")||'<p class="help">没有匹配的记录</p>';
}
function bindForm(ctx,form,d){
  const r=d.thread,field=n=>form.elements.namedItem(n),op=()=>field("op")?.value||"create";
  const checked=field("checked"),next=field("nextDate"),warn=form.querySelector("[role=alert]");
  const draft=form.querySelector(".fb-draft"),week=form.querySelector("[data-week]");
  const key="cdd.feedback."+JSON.stringify([d.scope,r?.id||"new",d.source?.sessionId,d.source?.action?.id]);
  let id=r?.id||crypto.randomUUID(),pending=false,unsheltered=false;
  function update(){
    const act=op(),needsDate=!(act==="stop"||act==="resolve");
    next.required=needsDate;week.hidden=next.closest("label").hidden=!needsDate;
    form.querySelector("[data-scope]").hidden=!["change","create","rebind"].includes(act);
    form.querySelector("[data-hint]").textContent=help[act];
    checked.checked=false;
    checked.required=Boolean(attest[act]);checked.closest("label").hidden=!checked.required;
    form.querySelector(".fb-check span").textContent=attest[act]||"";
  }
  const values=()=>Object.fromEntries(["subject","contact","permission","op","note","nextDate"].filter(k=>field(k)).map(k=>[k,field(k).value]));
  const version=JSON.stringify([r?.revision,d.source?.stamp,r?.paused]);
  let previous;
  try{previous=JSON.parse(sessionStorage.getItem(key));}catch{}
  if(previous?.values&&previous.version===version){
    if(!r)id=previous.id;
    for(const [k,v] of Object.entries(previous.values))if(field(k)&&typeof v==="string")field(k).value=v;
    draft.textContent="已恢复此标签页的草稿，请核对后重新确认。";
  }else if(previous?.values){
    const details=document.createElement("details"),summary=document.createElement("summary");
    summary.textContent="版本已变化，旧草稿仅供手动核对";
    details.append(summary,document.createTextNode(["subject","contact","note"].map(k=>previous.values[k]).filter(Boolean).join(" · ")));
    form.prepend(details);
  }
  update();
  const initial=JSON.stringify(values());
  ctx.protectEdits("反馈记录",()=>unsheltered&&JSON.stringify(values())!==initial,()=>pending);
  function remember(){
    try{
      sessionStorage.setItem(key,JSON.stringify({id,version,values:values()}));
      unsheltered=false;
      draft.textContent="草稿仅保留在当前标签页。保存后写入本机记录。";
    }catch{unsheltered=true;draft.textContent="浏览器无法暂存草稿，请先保存再离开。";}
  }
  form.addEventListener("input",e=>{if(e.target===field("op"))update();remember();});
  week.onclick=()=>{
    const day=new Date(d.today+"T12:00:00Z");day.setUTCDate(day.getUTCDate()+7);
    next.value=day.toISOString().slice(0,10);remember();
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(pending)return;
    const body={...values(),op:op(),id,revision:r?.revision,checked:checked.checked,scope:d.scope};
    if(!r||body.op==="rebind")Object.assign(body,{stamp:d.source?.stamp,sessionId:d.source?.sessionId,actionId:d.source?.action?.id});
    remember();pending=true;warn.hidden=true;form.inert=true;
    try{
      const {thread}=await post("/api/feedback",body);
      try{
        const saved=JSON.parse(sessionStorage.getItem(key));
        if(saved?.id===id&&saved.version===version&&JSON.stringify(saved.values)===JSON.stringify(values()))sessionStorage.removeItem(key);
      }catch{}
      if(!form.isConnected)return;
      pending=false;unsheltered=false;
      toastOk("已保存到本机");
      ctx.navigate(href(thread.id,scopeOf(thread)));
    }catch(error){
      warn.textContent=errMessage(error);warn.hidden=false;
      if(error.status===409){
        const link=document.createElement("button");link.type="button";link.className="btn sm";link.textContent="读取最新版本";link.onclick=()=>ctx.reload();warn.append(link);
      }
    }finally{form.inert=false;pending=false;}
  };
}
export const feedbackView={
  title:"反馈记录",subtitle:"仅在本机记录，不发送消息，不进入诊断或累计",
  async load({query,params}){
    const create=!params.id&&query.new==="1";
    const queryString=new URLSearchParams({session:query.session||"",...(query.action?{action:query.action}:{})});
    const [list,detail]=await Promise.all([get("/api/feedback"),params.id?get("/api/feedback/"+encodeURIComponent(params.id)):
      create&&(query.session||query.action)?get("/api/feedback/context?"+queryString):null]);
    const group=Object.hasOwn(filters,query.scope)?query.scope:detail?.thread?scopeOf(detail.thread):"open";
    const bucket=list.rows.filter(filters[group][1]);
    const selected=detail||(!create&&bucket.length?await get("/api/feedback/"+encodeURIComponent(bucket[0].id)):null);
    return {...list,...selected,bucket,create,group};
  },
  render(ctx,d){
    return `<div class="fb-work"><aside class="card fb-index">
      <header><h2>回访安排</h2><a href="#/feedback?new=1" class="btn sm primary">${icon("plus",14)} 安排反馈</a></header>
      <nav aria-label="反馈状态">${Object.entries(filters).map(([value,[label,predicate]])=>`<a href="${href("",value)}" ${value===d.group?'aria-current="page"':""}>${label} ${d.rows.filter(predicate).length}</a>`).join("")}</nav>
      <input type="search" aria-label="搜索本组反馈" class="input" placeholder="在本组搜主题或回访对象">
      <div class="fb-rows">${directory(d)}</div>
    </aside><section class="card fb-detail">${panel(d)}</section></div>`;
  },
  mount(ctx,root,d){
    const search=root.querySelector(".fb-index input"),form=root.querySelector(".fb-edit");
    search.oninput=()=>{root.querySelector(".fb-rows").innerHTML=directory(d,search.value);};
    if(form)bindForm(ctx,form,d);
  }
};
