import {api,esc,icon,state} from "../core.js";
const e=encodeURIComponent;
const near=(date,today)=>date&&date<=today;
const feedbackStage={planned:"待反馈",waiting:"等回应",resolved:"已回应",stopped:"已停止"};
const exercises={one:"一次只问一件事",space:"先听方案，再给建议",follow:"回应后再问"};
const href=(s,tab)=>"#/sessions/"+e(s)+"?tab="+tab;
const newFeedback=(s,action)=>"#/feedback?new=1&session="+e(s)+(action?"&action="+e(action):"");
const link=(url,title,style="ghost",data="")=>`<a class="btn sm ${style}" href="${esc(url)}" ${data}>${esc(title)}</a>`;
const more=(rows,n,label)=>rows.slice(0,n).join("")+
  (rows.length>n?`<details class="af-more"><summary>其余 ${rows.length-n} ${label}</summary>${rows.slice(n).join("")}</details>`:"");
const chip=(value,warn=false)=>`<span class="chip ${warn?"warn":"ghost"}">${esc(value)}</span>`;
const line=(body,end,extra="")=>`<div class="af-line" ${extra}><div>${body}</div>${end}</div>`;

export async function loadAfter(id,signal){
  const data=await api("/api/sessions/"+e(id)+"/after",{cache:"no-store",signal});
  if(!data.ok||data.sessionId!==id||data.session.id!==id||data.workspaceId!==state.workspaceId||!data.stamp)
    throw Error("资料已变化，请从访谈记录重新打开。");
  return {id,detail:{session:data.session},tab:"after",data};
}

function actionsPanel(d){
  const {actions:a,today,sessionId}=d;
  const show=r=>{
    const open=r.status==="open",late=open&&near(r.due,today);
    const step=r.status==="done"?"已完成":r.status==="dropped"?"已放下":
      !r.due?"未约期限":r.due===today?"今天到期":r.due+(late?" 已过期":" 到期");
    const current=href(sessionId,"actions")+"&focus="+e(r.id);
    const feedback=!r.feedbackIds.length&&r.status!=="dropped"
      ?link(newFeedback(sessionId,r.id),"要回信吗？","ghost","data-after-offer")
      :r.feedbackIds.length?link("#/feedback/"+e(r.feedbackIds[0]),"看反馈"+(r.feedbackIds.length>1?" × "+r.feedbackIds.length:"")):"";
    return line(`<div class="af-meta">${chip(r.kind==="promise"?"承诺":"建议行动")}${chip(step,late)}</div>
      <a class="af-subject" href="${esc(current)}">${esc(r.label)}</a>`,
      `<div class="af-controls">${open?link("#/followups?focus="+e(r.id),"去跟进","", "data-after-track"):""}${feedback}</div>`);
  };
  const open=a.rows.filter(r=>r.status==="open"),rest=a.rows.filter(r=>r.status!=="open");
  return `<section class="card" data-af-actions>
    <header>${icon("target",18)}<h3>答应的事做到哪了？</h3><span>${a.open} 项未完成</span></header>
    ${more(open.map(show),3,"项跟进")||'<p>本场没有已核实且未完成的跟进。</p>'}
    ${a.pending?`<div class="af-nudge">${link(href(sessionId,"actions"),"回原场核对 "+a.pending+" 项","", "data-after-pending")}<span>未核实的条目不算承诺。</span></div>`:""}
    ${rest.length?`<details class="af-more"><summary>已完成 ${a.done} · 已放下 ${a.dropped}</summary>${rest.map(show).join("")}</details>`:""}
  </section>`;
}
function feedbackPanel(d){
  const {feedback:f,today,sessionId}=d;
  const rows=f.rows.map(r=>{
    const closed=["resolved","stopped"].includes(r.stage),due=!r.paused&&!closed&&near(r.nextDate,today);
    const state=r.paused?"关联待复核":feedbackStage[r.stage]||"回看记录";
    const when=r.paused?"请先检查原场和关联行动":closed?"":r.nextDate?r.nextDate+(due?" 已到回看日":" 回看"):"未设回看日";
    return line(`<div class="af-meta">${chip(state,r.paused||due)}${esc(when)}</div>
      <small>${r.actionId?"关联行动":"访谈反馈"}${r.ask&&!closed?" · 先确认沟通范围":""}</small>`,
      link("#/feedback/"+e(r.id),r.paused?"核对关联":closed?"看记录":"继续反馈","", "data-after-feedback"));
  });
  return `<section class="card" data-af-feedback>
    <header>${icon("message",18)}<h3>对方还在等什么？</h3><span>${f.active} 项进行中</span></header>
    ${more(rows,3,"项反馈")||"<p>本场暂无反馈记录。若说过会回来答复，先约一个能兑现的时间。</p>"}
    <footer>${link(newFeedback(sessionId),"另约一次反馈",f.active||f.paused?"ghost":"","data-after-new")}
      <small>只做本机提醒，不会发给他人。</small></footer>
  </section>`;
}
function studyPanel(d){
  const {studies:s,sessionId}=d;
  const list=s.rows.map((r,i)=>{
    const title=r.title||(r.paused?"需复核的专题 ":"已归档专题 ")+(i+1);
    const state=r.paused?(r.unavailable?"本场有 "+r.unavailable+" 段失效":"关联材料已变化"):
      r.closed?"已归档":r.due?r.due+" 回看":"进行中";
    return line(`<strong>${esc(title)}</strong><div class="af-meta">${chip(state,r.paused)}本场摘录 ${r.passages} 段</div>`,
      link("#/studies/"+e(r.id),r.paused?"回查来源":"看专题","", "data-after-study"));
  });
  return `<section class="card" data-af-studies>
    <header>${icon("split",18)}<h3>业务上还缺哪个视角？</h3><span>${s.active} 个进行中</span></header>
    ${more(list,2,"个专题")||"<p>从一次具体交接出发，找一位接手人，再找一次没有出现同样问题的经历。</p>"}
    <footer>${link("#/studies","已有专题")}<button class="btn sm" data-action="study:start" data-session="${esc(sessionId)}">从本场新建专题</button></footer>
  </section>`;
}
function practicePanel(d){
  const {practice:p,sessionId:id}=d;
  const status=p.held?"旧练习需复核":p.checked?"已有自评":p.exercise?"已选练习":"私人练习";
  const prompt=p.held?"原话、身份或对照场次有变化。回到管理复盘重新核对。":
    !p.eligible?"先在管理复盘里确认自己的发言。保留历史练习时仍可回看个人记录。":
    "挑一句你问过的话，先写自己预料的回应，再看对方当时说了什么。";
  return `<section class="card af-practice" data-af-practice>
    <header>${icon("max",18)}<h3>我的问法留下了什么空间？</h3>${chip(status,p.held)}</header>
    ${p.exercise?`<strong>本场练习　${esc(exercises[p.exercise])}</strong>`:""}<p>${prompt}</p>
    <footer>${link("#/relisten?"+new URLSearchParams({session:id,space:d.workspaceId}),p.eligible?"先猜，再听":"回看练习",p.eligible?"primary":"ghost","data-after-relisten")}
      ${link("#/coach/"+e(id),p.exercise?"继续管理复盘":"管理复盘",p.eligible?"ghost":"")}</footer>
  </section>`;
}

function body(d){
  const {feedback:f,studies:s,actions:a,practice:p,today}=d;
  const due=f.rows.filter(r=>!r.paused&&["planned","waiting"].includes(r.stage)&&near(r.nextDate,today));
  const target=due[0]||f.rows.find(r=>r.paused);
  const next=a.rows.find(r=>r.status==="open"&&near(r.due,today));
  const urgent=target?link("#/feedback/"+e(target.id),due.length?"回看到期反馈":"复查反馈关联","primary"):
    next?link("#/followups?focus="+e(next.id),"核对到期安排","primary"):
    a.pending?link(href(d.sessionId,"actions"),"核对原始约定","primary"):link(href(d.sessionId,"transcript"),"回看原话","");
  const held=f.paused+s.paused+Number(p.held);
  return `<div class="af-top">
     <div><h2>这场谈完，接下来做什么？</h2>
       <p>${due.length?"有 "+due.length+" 项反馈已到回看日。":"只看你在这场访谈里关联的记录。"}${held?"另有 "+held+" 处关联需要复查。":"不自动建立任务。"}</p></div>
     ${urgent}</div>
     <div class="af-grid">${feedbackPanel(d)}${actionsPanel(d)}${studyPanel(d)}${practicePanel(d)}</div>
     <div class="af-bottom">${link("#/week","看本周安排")}${link("#/notebooks","打开面谈手记")}
       <small>手记独立保存。不会按姓名、标题或日期猜测属于哪一次访谈。</small></div>`;
}

export function renderAfter({data:d},tabs){
  return `<div class="stack af-desk"><div class="row between">
    <a href="#/sessions">返回访谈记录</a><button type="button" data-after-refresh class="btn sm">重新核对</button>
    </div>${tabs}<div data-after-body>${body(d)}</div></div>`;
}
export function mountAfter(ctx,root,initial){
  const pane=root.querySelector("[data-after-body]");
  const refresh=root.querySelector("[data-after-refresh]");
  const hash=location.hash;
  let stamp=initial.data.stamp,request;
  const check=async()=>{
    if(!pane.isConnected||document.hidden||location.hash!==hash)return;
    request?.abort();
    request=new AbortController();
    const {signal}=request;
    pane.inert=true;
    pane.setAttribute("aria-busy","true");
    try{
      const {data}=await loadAfter(initial.id,signal);
      if(signal.aborted||!pane.isConnected||location.hash!==hash)return;
      if(stamp!==data.stamp){
        pane.innerHTML=body(data);
        stamp=data.stamp;
        if(data.session.title!==initial.data.session.title)ctx.reload();
      }
    }catch{
      if(signal.aborted||!pane.isConnected||location.hash!==hash)return;
      pane.innerHTML='<p class="banner warn" role="alert">未能核对本场关联，已隐藏旧记录。请重新核对或返回访谈记录。</p>';
      stamp=null;
    }finally{
      if(!signal.aborted){pane.inert=false;pane.removeAttribute("aria-busy");}
    }
  };
  refresh.onclick=check;
  const controller=new AbortController();
  const {signal}=controller;
  window.addEventListener("focus",check,{signal});
  document.addEventListener("visibilitychange",check,{signal});
  ctx.onCleanup(()=>{request?.abort();controller.abort();});
}
