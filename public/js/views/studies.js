import {get,post,esc,icon,h as element,openModal,on,toastOk,toastErr,errMessage,confirmDialog,state} from "../core.js";
import {compareSamples} from "../experiment.js";
import {navigate,currentPath} from "../router.js";
import {questionEditor,mountEditor} from "./prepare.js";

const lenses = {
  business: {
    label:"业务协作", example:"哪些交付需要返工，差别在哪一步？",
    hint:"追一件事怎样走完，找出成本落在哪里。",
    words:["交接","返工","审批","延期"],
    prompts:["挑最近一次交付讲讲，哪些环节实际花的时间跟预期不同？","当时谁掌握了哪些信息？下一步由谁决定？","有没有一次过程不同、结果也不同？当时多了或少了什么？","我们可以从哪里核对实际等待时间和返工量？"]
  },
  people: {
    label:"人的选择", example:"什么条件会影响大家主动提意见？",
    hint:"区分主动表达的顾虑和我们对动机的猜测。",
    words:["担心","选择","反馈","支持"],
    prompts:["最近一次你有不同看法时，当时发生了什么？","当时有哪些做法可以选？你最需要顾及什么？","换到什么情境，你的选择可能会不同？","你希望我怎么支持你？哪些内容可以带去沟通？"]
  },
  leadership: {
    label:"管理方式", example:"我怎样介入，团队更容易独立做决定？",
    hint:"把自己的具体行为和对方的回应放在一起。",
    words:["决定","建议","确认","授权"],
    prompts:["回到最近一次需要我参与的决定，我做了什么？","哪些做法给了你空间？哪些地方需要我更早介入？","能不能再讲一次情况不同的经历？","下次你希望我先问什么、保留哪些决定给你？"]
  },
};
const roles={signal:"线索",contrast:"反例",context:"背景"};
const results={better:"有改善",same:"未见变化",worse:"出现代价",unknown:"信息不足"};
const api="/api/studies";
const href=id=>"#/studies/"+encodeURIComponent(id);
const status=s=>s.state==="closed"?"已收起":s.paused?"待核对摘录":s.state==="trial"?"试验中":"研究中";
const localDay=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};
const meta=s=>`<span class="study-state ${s.state}">${status(s)}</span>
  ${s.due && !s.paused && s.state!=="closed"?`<span class="${s.due<=localDay()?"study-due":""}">${s.due<localDay()?"已到期 · ":s.due===localDay()?"今天回看 · ":"回看日 "}${esc(s.due)}</span>`:""}`;
const options=(xs,value)=>xs.map(([id,title])=>`<option value="${esc(id)}" ${id===value?"selected":""}>${esc(title)}</option>`).join("");
const studyList=rows=>rows.map(s=>`<a class="study-index-row" href="${href(s.id)}">
  <div>${lenses[s.lens].label}</div><strong>${esc(s.title)}</strong><div>${meta(s)}</div>${icon("chevronRight")}</a>`).join("");
export function studyToday(rows) {
  const active=rows.filter(s=>s.state!=="closed"&&!s.paused);
  const paused=rows.filter(s=>s.state!=="closed"&&s.paused);
  return `<section class="card desk-block study-today"><header><h2>研究与回看</h2>
      <a class="desk-link" href="#/studies">全部专题 ${icon("chevronRight",14)}</a></header>
      ${paused.length?`<p><a class="desk-link" href="${paused.length===1?href(paused[0].id):"#/studies"}">${paused.length} 个专题待核对摘录</a> · 暂停回看提醒，其他有效原话仍可查看。</p>`:""}
      ${active.length?studyList(active.slice(0,3)):paused.length?"":`<p>同一个问题，在不同访谈里有哪些说法？</p>
      <a class="btn sm" href="#/studies">从研究问题开始</a>`}
    </section>`;
}
function index(rows){
  const active=rows.filter(s=>s.state!=="closed"),past=rows.filter(s=>s.state==="closed");
  return `<section class="study-home">
    <div class="study-intro"><div>
      <h2>${active.length?"正在研究的问题":"从一次访谈，追到一个值得改变的问题"}</h2>
      <p>${active.length?"到期的试验排在前面。回看当时的判断，再记录实际变化。":"把不同场次的原话摆到一起，找反例、问当事人，再做一次小范围试验。"}</p></div>
      <div class="study-flex"><a class="btn" href="#/agreements">业务约定</a><a class="btn" href="#/coverage">查看访谈覆盖</a><button class="btn primary" data-action="study:start">${icon("plus")} 新建专题</button></div>
    </div>
    ${active.length?`<div class="study-index">${studyList(active)}</div>`:""}
    <div data-map></div>
    <h3>用一个具体问题起步</h3>
    <div class="study-lenses">${Object.entries(lenses).map(([id,l])=>`<button class="study-lens" data-action="study:start" data-lens="${id}">
      <span>${icon(id==="business"?"split":id==="people"?"users":"max",21)} ${l.label}</span>
      <strong>${l.example}</strong><small>${l.hint}</small><b>用这个问题开始 ${icon("chevronRight",14)}</b></button>`).join("")}</div>
    ${past.length?`<details><summary>已收起的专题（${past.length}）</summary>${studyList(past)}</details>`:""}
    <p class="study-privacy">${icon("shield")} 专题只存在本机。摘录只说明原话出现过，笔记不写入员工档案、累计或 AI 输入。</p>
  </section>`;
}
const requestPassage=(study,t,role)=>post(api,{id:study.id,revision:study.revision,op:"passage",sessionId:t.sessionId,segment:t.segment,fingerprint:t.fingerprint,role});

function studyModal(options) {
  const events=new AbortController();
  return openModal({...options,closable:false,onClose:()=>events.abort(),onMount(root,h){
    options.onMount(root,h);
    const close=element(`<button class="icon-btn" type="button" data-close aria-label="关闭">${icon("x",18)}</button>`);
    root.querySelector(".modal-head").append(close);
    const submit=root.querySelector("[data-start-study],[data-reviewed]");
    let edited=false,confirming=false;
    root.addEventListener("input",()=>{edited=true;});
    async function cancel(){
      if (submit.disabled || confirming) return;
      if (!edited) return h.close();
      confirming=true;
      const yes=await confirmDialog({title:"放弃本次填写？",message:"尚未保存的内容会丢失。",confirmText:"放弃并关闭",cancelText:"继续填写",danger:true});
      confirming=false;
      if (yes) h.close();
    }
    root.querySelector("[data-cancel]").onclick=close.onclick=cancel;
    root.addEventListener("mousedown",e=>{if(e.target===root) cancel();});
    window.addEventListener("keydown",e=>{
      if(e.key==="Escape" && root===root.parentElement?.lastElementChild){
        e.preventDefault();e.stopImmediatePropagation();cancel();
      }
    },{capture:true,signal:events.signal});
    window.addEventListener("beforeunload",e=>{if(edited){e.preventDefault();e.returnValue="";}},{signal:events.signal});
  }});
}
function start({lens,title,session,theme,quote,rows=[]}){
  const initial=lenses[lens]?lens:"business";
  const list=rows.filter(r=>r.state!=="closed");
  studyModal({title:quote?"摘录完整发言":"从问题开始研究",
    body:`<div class="stack study-modal">
      ${quote?`<blockquote>${esc(quote.speaker)}　${esc(quote.timecode)}<p>${esc(quote.text)}</p></blockquote>
        <label>放入<select class="input" name="existing">${options([...list.map(r=>[r.id,r.title]),["","新建专题"]],list[0]?.id)}</select></label>
        <label>用途<select name="role" class="input">${options(Object.entries(roles))}</select></label>`:""}
      <div data-new-study class="stack">
        <label>希望弄清的问题<input name="title" class="input" maxlength="100" placeholder="${lenses[initial].example}" value="${esc((title||lenses[lens]?.example||"").slice(0,100))}"></label>
        <label>访谈视角<select class="input" name="lens">${options(Object.entries(lenses).map(([k,v])=>[k,v.label]),initial)}</select></label>
      </div>
      <p class="help">${title&&!theme?"标题来自本场议题，请改成不预设答案的问题。":""}只用于本机研究，不确认事件，也不自动用于员工评价。</p>
    </div>`,
    footer:`<button class="btn" data-cancel>取消</button><button class="btn primary" data-start-study>${quote?"摘录并打开":"创建专题"}</button>`,
    onMount(root,h){
      const q=s=>root.querySelector(s), listInput=q("[name=existing]"), input=q("[name=title]");
      const toggle=()=>q("[data-new-study]").hidden=!!listInput?.value;
      listInput?.addEventListener("change",toggle);toggle();
      q("[name=lens]").onchange=e=>input.placeholder=lenses[e.target.value].example;
      if(!listInput?.value)input.focus();
      q("[data-start-study]").onclick=async e=>{
        const btn=e.currentTarget;
        btn.disabled=true;
        let study=list.find(s=>s.id===listInput?.value);
        try{
          if(!study)study=(await post(api,{op:"create",title:input.value,lens:q("[name=lens]").value})).study;
          if(quote)await requestPassage(study,quote,q("[name=role]").value);
          const query=new URLSearchParams();
          if(session)query.set("session",session);
          if(theme)query.set("theme",theme);
          h.close(); navigate(href(study.id)+(query.size?"?"+query:""));
        }catch(err){
          if(study&&!listInput?.value){h.close();navigate(href(study.id));}
          toastErr(errMessage(err));
        }finally{btn.disabled=false;}
      };
      input.onkeydown=e=>{if(e.key==="Enter"&&!e.isComposing)q("[data-start-study]").click();};
    }
  });
}
on("study:start",el=>start(el.dataset));
on("study:clip",async el=>{
  const sessionId=decodeURIComponent(currentPath().split("/")[2]||"");
  try{
    const [index,source]=await Promise.all([get(api),post(api+"/search",{sessionId,segment:Number(el.dataset.segment)})]);
    const quote=source.rows[0];
    const copy=el.parentNode?.cloneNode(true);
    copy?.querySelector("button")?.remove();
    if(!el.isConnected||copy?.textContent!==quote.text)return toastErr("原文已变化，请刷新。");
    start({quote,rows:index.rows});
  }catch(err){toastErr(errMessage(err));}
});
import {discussion,mountDiscussion} from "../discussion.js";
export const studiesView={
  title:"跨场研究", subtitle:"用原话对照想法，让一次小试验有结果",
  async load(ctx) {
    if(!ctx.params.id)return get(api);
    if(ctx.query.discuss==="1")return get("/api/discussion?study="+encodeURIComponent(ctx.params.id));
    const [record,choices]=await Promise.all([get(api+"/"+encodeURIComponent(ctx.params.id)),get(api+"/choices")]);
    return {...record,...choices};
  },
  render(ctx,d) {
    if(!d.study)return index(d.rows);
    if(ctx.query.discuss==="1")return discussion(ctx,d);
    if(ctx.query.guide==="1")return `<article class="card guide-page study-guide">
      <a class="no-print" href="${href(d.study.id)}">返回专题</a><h2>${lenses[d.study.lens].label}访谈提纲</h2>
      <p>开始前先确认用途、保密范围与可用时间。可以跳过任何问题。</p>
      ${d.passages.some(t=>t.unavailable)?'<p class="banner warn no-print">有摘录已失效。暂时只提供通用问题，已隔离专题中的自拟问题和旧草稿。请回专题重新核对。</p>':""}
      ${questionEditor()}</article>`;
    return desk(ctx,d);
  },
  mount(ctx,root,d){
    if(!d.study)return mountMap(root.querySelector("[data-map]"));
    if(ctx.query.discuss==="1")return mountDiscussion(ctx,root.querySelector(".discussion"),d);
    if(ctx.query.guide==="1"){
      const questions=[...lenses[d.study.lens].prompts];
      const limited=d.passages.some(t=>t.unavailable);
      if(!limited && d.study.notes.question)questions.splice(1,0,d.study.notes.question);
      const key=(limited?"study-generic:":"study:")+d.study.id;
      return mountEditor(root,key,questions.map(text=>({text})),[d.study.revision,d.passages.map(t=>t.fingerprint)],{
        ctx,origin:"study",title:"专题面谈",validate:async()=>{
          const current=await get(api+"/"+encodeURIComponent(d.study.id));
          return current.study.revision===d.study.revision && JSON.stringify(current.passages)===JSON.stringify(d.passages);
        }
      });
    }
    return mountDesk(ctx,root.querySelector(".study-work"),d);
  }
};

function passageRow(x,i,origin,disabled) {
  const source=`data-source="${origin}" data-i="${i}"`;
  const around=(s,label)=>s?`<p><b>${label}　${esc(s.speaker)}　${esc(s.timecode)}</b><br>${esc(s.text)}</p>`:"";
  const remove=disabled?"":`<button type="button" ${source} data-role="remove" class="study-minor" title="保留原始访谈">移出专题</button>`;
  if(x.unavailable){
    const locate=x.recoverable&&!disabled?`<button type="button" class="btn" data-check-segment="${i}">核对当前位置</button>`:"";
    return `<article class="study-passage muted">${x.detached?"原访谈已永久删除。":"原文已归档、撤回或版本变化，旧摘录已停用。"}请检查笔记。
      <div class="study-role">${locate}${remove}</div></article>`;
  }
  return `<article data-fingerprint="${esc(x.fingerprint)}" class="study-passage ${x.role||""}">
    <div class="study-source"><strong>${esc(x.speaker||"未标注")}</strong><span>${esc(x.timecode||"第 "+(x.segment+1)+" 段")}</span>
      <a href="#/sessions/${encodeURIComponent(x.sessionId)}?tab=transcript&seg=${x.segment}" title="定位原文">${esc(x.date)}　${esc(x.title)}</a></div>
    ${x.timecode?"":'<small class="study-due">无时间码，请先核对分段和说话人。</small>'}<p>${esc(x.text)}</p>
    ${x.before||x.after?`<details><summary>对照前后发言</summary>${around(x.before,"前")}${around(x.after,"后")}</details>`:""}
    <div class="study-role">${Object.entries(roles).map(([id,v])=>`<button type="button" data-role="${id}" ${source}
        aria-pressed="${id===x.role}" ${disabled||id===x.role?"disabled":""}>${id===x.role?"✓ ":x.role?"":"+ "}${v}</button>`).join("")}
      ${x.role?remove:""}</div>
  </article>`;
}
function reviewRows(reviews){
  if(!reviews.length)return "";
  return `<section class="study-history"><h3>试验记录</h3>${reviews.map(r=>{
    const exp=JSON.parse(r.experiment),comparison=compareSamples(exp.sample);
    return `<details><summary>${esc(r.created_at.slice(0,10))}　${results[r.result]}　${esc(exp.test.slice(0,34))}</summary>
      <p>原计划　${esc(exp.test)}</p><p>回看　${esc(exp.owner)}　${esc(exp.due)}　${esc(exp.measure)}</p>
      ${comparison.text?'<p class="study-comparison">'+esc(comparison.text)+'<br>只描述两组样本，无法单独证明试验效果。</p>':""}
      <p>变化　${esc(r.observation)}</p><p>下一步　${esc(r.next_step)}</p></details>`;
  }).join("")}</section>`;
}
function desk(ctx,{study:s,passages,sessions,reviews}){
  const lens=lenses[s.lens], closed=s.state==="closed";
  const areas=(name,label,placeholder)=>`<label>${label}
    <textarea class="input" rows="2" maxlength="1500" name="${name}" placeholder="${placeholder}">${esc(s.notes[name])}</textarea></label>`;
  const departments=[...new Set(sessions.flatMap(x=>x.people.map(p=>p.dept)).filter(Boolean))].sort();
  const choices=sessions.map(x=>[x.id,[x.date,x.title,...x.people.map(p=>p.name)].filter(Boolean).join("　")]);
  return `<div class="study-work">
    <header class="study-nav"><a href="#/studies">全部专题</a> / ${lens.label} <span data-study-meta>${meta(s)}</span>
      <button type="button" class="study-minor" data-change-state>${closed?"重新打开":"收起专题"}</button>
    </header>
    <nav aria-label="专题工作" class="study-nav topic-tools">
      <div><b>走访</b>      <a href="#/sampling?study=${encodeURIComponent(s.id)}" data-guide class="btn sm">访谈取样</a>      <a href="#/rounds?study=${encodeURIComponent(s.id)}" data-guide class="btn sm">同题走访</a>      <a href="${href(s.id)}?guide=1" data-guide class="btn sm">${icon("book",15)} 准备访谈提纲</a></div>
      <div><b>讨论</b><a href="#/handoffs?study=${encodeURIComponent(s.id)}" data-guide class="btn sm">一单一交接</a><a href="#/hypotheses?study=${encodeURIComponent(s.id)}" data-guide class="btn sm">两种解释</a>      <a href="${href(s.id)}?discuss=1" data-guide class="btn sm">准备业务讨论稿</a></div>
      <div><b>落实</b>      <a href="#/agreements?study=${encodeURIComponent(s.id)}" data-guide class="btn sm">业务约定</a>      <a href="#/measures?study=${encodeURIComponent(s.id)}" data-guide class="btn sm">业务观察</a></div>
    </nav>
    <input name="title" form="study-note" class="study-title" value="${esc(s.title)}" maxlength="100" aria-label="研究问题" ${closed?"readonly":""}>
    <div class="study-spread">
      <section class="study-left">
        <div class="study-switch"><button data-pane="clips">摘录对照 <b data-count></b></button>
          ${closed?"":`<button data-pane="find">${icon("search",15)} 查找原话</button>`}</div>
        <div data-clips></div>
        <div data-find hidden>
          <form class="study-search">
            <div data-theme-filter></div>
            <div class="study-flex"><input type="search" name="query" maxlength="180" class="input" placeholder="搜索原话，空格分隔多个必含词" aria-label="搜索原话">
            <button class="btn sm primary">查找</button></div>
            <div class="study-suggest">试试 ${lens.words.map(w=>`<button type="button" data-query="${w}">${w}</button>`).join("")}</div>
            <select class="input" name="sessionId" aria-label="限定场次"><option value="">全部 ${sessions.length} 场访谈</option>${options(choices,ctx.query.session)}</select>
            <details><summary>限定部门、说话人和日期</summary>
              <div class="study-pair">
                <label>关联部门<select class="input" name="dept"><option value="">不限部门</option>${options(departments.map(d=>[d,d]))}</select></label>
                <label>说话人<input class="input" placeholder="原文中的完整称谓" name="speaker"></label>
                <label>起始日<input type="date" class="input" name="from"></label>
                <label>截至日<input type="date" class="input" name="to"></label>
              </div>
            </details>
          </form>
          <div data-found aria-live="polite"></div>
        </div>
      </section>
      <section class="study-right">
        <form id="study-note">
        <div class="study-notetitle"><h3>研究笔记</h3>
          <small data-save-label aria-live="polite">仅本机 · 不进累计</small>
          ${closed?"":'<button class="btn sm primary">保存</button>'}
        </div>
        <fieldset ${closed?"disabled":""}>
          ${areas("impact","业务影响","哪一步受影响？用等待时间、成本或返工量核对。")}
          ${areas("need","人的选择与限制","当事人说了什么？哪些取舍还只是我的推测？")}
          ${areas("alternative","换一个解释","如果我的判断有误，还可能是什么？找谁核对反例？")}
          ${areas("question","下次想问　·　加入访谈提纲","只写可直接问出的问题，不包含其他人的身份或私密原话。")}
          <h3>安排一次小试验</h3>
          ${areas("test","先改变什么","例如，挑一个项目，把验收标准提前到开工前确认。")}
          ${areas("measure","怎样判断有效","和上次比，交付后的返工次数和等待时长有什么变化？")}
          <div class="study-pair"><label>协调人<input class="input" name="owner" maxlength="80" value="${esc(s.notes.owner)}"></label>
            <label>回看日<input class="input" type="date" name="due" value="${esc(s.due)}"></label></div>
          <p class="help">填好试验、指标和回看日，今日工作台会提醒你。不会生成员工承诺。</p>
        </fieldset>
        </form>
        <div data-trial></div>${reviewRows(reviews)}
      </section>
    </div>
  </div>`;
}

function review(study,done){
  studyModal({title:"回看这次小试验",body:`<form class="stack study-modal">
    <p>${esc(study.notes.test)}</p><p class="help">原观察指标　${esc(study.notes.measure)}</p>
    <label>比较方式<select class="input" name="kind">
      <option value="">只记观察</option><option value="rate">发生率，例如返工订单占比</option>
      <option value="mean">平均值，例如每单等待小时</option></select></label>
    <fieldset data-samples disabled hidden>
      <label>指标与单位<input name="metric" class="input" maxlength="80" placeholder="例如，同种产品的返工订单占比" required></label>
      <div class="study-pair">${["before","after"].map((key,i)=>`<div>
        <strong>试验${i?"后":"前"}</strong>
        <label><span data-total>发生件数</span><input name="${key}Total" inputmode="decimal" maxlength="14" required class="input"></label>
        <label>样本量<input name="${key}N" inputmode="numeric" maxlength="9" class="input" required></label>
      </div>`).join("")}</div>
      <output class="study-comparison" aria-live="polite"></output>
      <p class="help">请核对前后两组的范围和口径。样本量、季节及其他变化也可能影响结果。</p>
    </fieldset>
    <label>你的观察<select name="result" class="input">${options(Object.entries(results),"unknown")}</select></label>
    <label>发生了什么变化？<textarea name="observation" class="input" maxlength="1500" required placeholder="写下与原计划不同的地方、范围和证据限制。"></textarea></label>
    <label>下一步<textarea name="nextStep" class="input" maxlength="1500" required placeholder="继续、调整或停止？"></textarea></label>
    <p class="help">保存后保留这轮试验，清空本次回看日。可再安排下一轮。</p>
  </form>`,footer:'<button class="btn" data-cancel>取消</button><button class="btn primary" data-reviewed>保存回看</button>',
  onMount(root,h){
    const form=root.querySelector("form"), samples=form.querySelector("[data-samples]");
    function compare(){
      const {kind,metric,beforeTotal,beforeN,afterTotal,afterN}=Object.fromEntries(new FormData(form));
      return compareSamples(kind?{kind,metric,beforeTotal,beforeN,afterTotal,afterN}:null);
    }
    form.oninput=()=>{
      const kind=form.elements.kind.value;
      samples.disabled=samples.hidden=!kind;
      for(const el of samples.querySelectorAll("[data-total]"))el.textContent=kind==="rate"?"发生件数":"合计值";
      const r=compare();
      samples.querySelector("output").textContent=r.text||r.message||"";
    };
    root.querySelector("[data-reviewed]").onclick=async e=>{
      const button=e.currentTarget;
      if(!form.reportValidity())return;
      button.disabled=true;
      form.inert=true;
      try{
        const {result,observation,nextStep}=Object.fromEntries(new FormData(form));
        const r=compare();
        if(!r.ok)return toastErr(r.message);
        await post(api,{op:"review",id:study.id,revision:study.revision,result,observation,nextStep,sample:r.sample});
        h.close();done();
      }catch(err){toastErr(errMessage(err));}finally{button.disabled=false;form.inert=false;}
    };
  }});
}

function mountDesk(ctx,root,d){
  const q=s=>root.querySelector(s);
  const note=q("#study-note"),search=q(".study-search"),titleInput=q(".study-title");
  const closed=d.study.state==="closed";
  const label=q("[data-save-label]");
  const key=state.workspaceId && "cdd.study.draft:"+d.study.id+":"+state.workspaceId;
  let dirty=false, manual=false, epoch=0, timer, token=0, pending=Promise.resolve(), found=null, filters;
  let waiting=false, backupText=null;
  const serial=(fn,button)=>{
    if (waiting) return toastErr("请先处理未保存草稿，再继续编辑专题。");
    if(button)button.disabled=true;
    const next=pending.then(()=>fn()).finally(()=>{if(button)button.disabled=false;});
    pending=next.catch(err=>{label.textContent=backupText?"草稿保留，请检查":"未保存，请保留输入";toastErr(errMessage(err));});
    return next;
  };
  const edit=()=>{
    const {title,due,...notes}=Object.fromEntries(new FormData(note));
    return {title:titleInput.value,due,notes};
  };
  const update=next=>{
    const changed=next===d || JSON.stringify(next.passages)!==JSON.stringify(d.passages);
    Object.assign(d,next);
    q("[data-study-meta]").innerHTML=meta({...d.study,paused:d.passages.some(t=>t.unavailable)});
    q("[data-trial]").innerHTML=d.study.state!=="trial"?"":d.passages.some(t=>t.unavailable)?
      '<p class="banner warn">有摘录已停用。请重新定位或移出失效摘录，再核对笔记和试验结果。</p>':
      '<button class="btn" data-review-trial>记录试验结果</button>';
    if(changed){
      const open=Array.from(root.querySelectorAll("article[data-fingerprint] details[open]"),el=>el.parentElement.dataset.fingerprint);
      clips();
      if(found)showResults();
      root.querySelectorAll("article[data-fingerprint] details").forEach(el=>{el.open=open.includes(el.parentElement.dataset.fingerprint);});
    }
  };
  function backup(){
    if (!key || waiting || !root.isConnected) return;
    try {
      const text=JSON.stringify({...edit(),revision:d.study.revision});
      sessionStorage.setItem(key,text);
      backupText=text;
    } catch {backupText=null;}
  }

  function clearBackup(){
    try {
      if (backupText && sessionStorage.getItem(key)===backupText) sessionStorage.removeItem(key);
    } catch {}
    backupText=null;
  }
  async function save(explicit=false){
    clearTimeout(timer);
    if(!dirty)return;
    if(manual&&!explicit)throw Error("请核对恢复的内容并主动保存，再继续其他操作。");
    const start=epoch;
    label.textContent="正在保存…";
    update(await post(api,{op:"edit",id:d.study.id,revision:d.study.revision,...edit()}));
    if(start===epoch){
      dirty=false;manual=false;
      clearBackup();
      label.textContent="已保存在本机";
    }else backup();
  }
  function changed(e){
    if (waiting) {
      e.target.value=e.target.defaultValue;
      return;
    }
    dirty=true;epoch++;backup();
    clearTimeout(timer);
    if(manual){label.textContent="恢复草稿，待确认";return;}
    label.textContent=backupText?"待保存":"无法暂存，正在准备保存";
    timer=setTimeout(()=>serial(save),700);
  }
  if(!closed){
    for(const el of note.elements)if(el.name)el.addEventListener("input",changed);
    note.onsubmit=e=>{e.preventDefault();serial(()=>save(true));};
    const unload=e=>{if(dirty){e.preventDefault();e.returnValue=true;}};
    window.addEventListener("beforeunload",unload);
    ctx.onCleanup(()=>{
      window.removeEventListener("beforeunload",unload);
      clearTimeout(timer);
      if(dirty&&!manual)serial(()=>{if(dirty&&!manual)return save();});
    });
    try {
      backupText=key && sessionStorage.getItem(key);
      const draft=JSON.parse(backupText);
      if (draft?.notes && typeof draft.title==="string") {
        const fields={title:"研究问题",impact:"业务影响",need:"人的选择",alternative:"其他解释",question:"复访问题",test:"试验",measure:"指标",owner:"协调人",due:"回看日"};
        const current=edit(), stored={...draft.notes,title:draft.title,due:draft.due || ""};
        const diff=Object.entries(fields).map(([k,v])=>{
          const old=(current.notes[k]??current[k])||"",value=stored[k]??old;
          return old===value?"":`<p><strong>${v}</strong><br>本机保存　${esc(old||"空")}<br>标签页草稿　${esc(value||"空")}</p>`;
        }).join("");
        if (diff) {

          const notice=element(`<div class="study-recover banner warn"><div>
            <strong>此标签页有未保存草稿</strong><p>核对差异后再编辑。离开此页会保留草稿。</p>
            <div class="study-flex"><button class="btn sm" type="button" data-restore>核对并恢复</button>
            <button class="btn sm ghost" type="button" data-discard-draft>放弃草稿</button></div>
          </div></div>`);
          q(".study-notetitle").after(notice);
          function lock(value) {
            waiting=value;
            titleInput.readOnly=value;
            note.querySelector("fieldset").disabled=value;
            note.querySelector(".study-notetitle .primary").disabled=value;
            label.textContent=value?"请先核对草稿":"仅本机 · 不进累计";
          }
          lock(true);
          notice.onclick=async e=>{
            const b=e.target.closest("button");
            if(!b)return;
            const restore=b.hasAttribute("data-restore");
            const yes=await confirmDialog({
              title:restore?"核对未保存的草稿":"放弃未保存的草稿？",
              html:`<div class="study-modal"><p>${restore?"恢复到编辑区后，需主动保存才会写入专题。":"放弃后将使用已保存的版本，此标签页草稿无法恢复。"}</p>${diff}</div>`,
              confirmText:restore?"恢复到编辑区":"放弃草稿",danger:!restore
            });
            if(!yes || !root.isConnected)return;
            lock(false);
            notice.remove();
            if(!restore){clearBackup();return;}
            for(const [k,v] of Object.entries(stored)) {
              const field=note.elements.namedItem(k);
              if(field && Object.hasOwn(fields,k))field.value=v;
            }
            manual=true;epoch++;dirty=true;
            label.textContent="请核对后保存";
          };
        }
      }
    } catch {}
  }
  function clips(){
    const valid=d.passages.filter(t=>!t.unavailable),n=new Set(valid.map(t=>t.sessionId)).size;
    q("[data-count]").textContent=valid.length;
    const prompt=!valid.length?"先摘一段完整发言，再去另一场找不同的说法。":
      n===1?"当前只有一场访谈，试着从另一方的经历看同一个问题。":
      !valid.some(t=>t.role==="contrast")?"留意哪些情境下事情不同，试着找一个反例。":"对照差异时先核对时间、分工和样本范围。";
    q("[data-clips]").innerHTML=`<div class="study-prompt"><strong>${valid.length} 段原话，来自 ${n} 场</strong>${prompt}<small>场次数不代表独立来源数。分类由你标记。</small></div>`+
      d.passages.map((t,i)=>passageRow(t,i,"clips",closed)).join("");
  }
  function pane(name){
    q("[data-clips]").hidden=name!=="clips";
    q("[data-find]").hidden=name!=="find";
    root.querySelectorAll("[data-pane]").forEach(btn=>btn.setAttribute("aria-pressed",btn.dataset.pane===name));
  }
  function showResults(){
    q("[data-found]").innerHTML=`<p class="study-tally">${found.matched} 场访谈 · ${found.total} 段原话${found.total?"":"，请换词或放宽条件"}</p>`+
    found.rows.map((t,i)=>{
      const hit=d.passages.find(p=>p.fingerprint===t.fingerprint);
      return passageRow({...t,role:hit?.role},i,"results",closed);
    }).join("")+(found.total>found.rows.length?'<button data-more class="btn">再看 24 段</button>':"");
  }
  async function find(more=false){
    const seq=++token;
    const prev=more&&found ? found.rows : [];
    if(!more)filters=Object.fromEntries(new FormData(search));
    const target=q("[data-found]");
    target.setAttribute("aria-busy","true");
    try{
      const res=await post(api+"/search",{...filters,offset:prev.length});
      if(token!==seq)return;
      found={...res,rows:prev.concat(res.rows)};
      showResults();
    }catch(e){
      if(token===seq){found=null;target.textContent=errMessage(e);}
    }finally{if(token===seq)target.removeAttribute("aria-busy");}
  }
  root.onclick=async e=>{
    const b=e.target.closest("button,[data-guide]");
    if(!b||b.disabled)return;
    const x=b.dataset;
    if(x.pane){pane(x.pane);if(x.pane==="find")search.elements.query.focus();}
    if(x.query){search.elements.query.value=x.query;find();}
    if("clearTheme" in x){
      q("[data-theme-filter]").replaceChildren();
      if(search.elements.sessionId.value||search.elements.query.value||search.elements.from.value||search.elements.to.value||search.elements.speaker.value||search.elements.dept.value)find();
      else {token++;found=null;q("[data-found]").textContent="已取消主题限定，请输入检索词。";}
    }
    if("more" in x)find(true);
    if("checkSegment" in x){
      const t=d.passages[Number(x.checkSegment)];
      if(!t?.recoverable || closed)return;
      const seq=++token;
      try{
        const res=await post(api+"/search",{sessionId:t.sessionId,segment:t.segment});
        if(seq!==token||!root.isConnected)return;

        found=res;
        pane("find");
        showResults();
        const result=q("[data-found]");
        result.removeAttribute("aria-busy");
        result.insertAdjacentHTML("afterbegin",'<p class="banner warn">这是当前原文相同位置的发言，发言人和内容可能已变。请对照上下文，确认对应后重新选择用途，或重新搜索。</p>');
        result.scrollIntoView({block:"nearest"});
      }catch(err){if(seq===token)toastErr(errMessage(err));}
    }
    if(x.role){
      const t=(x.source==="clips"?d.passages:found.rows)[Number(x.i)];
      serial(async()=>{
        await save();
        update(await requestPassage(d.study,t,x.role));
        if(dirty)backup();
        toastOk(x.role==="remove"?"原文保留，已移出专题":"已标为"+roles[x.role]);
      },b);
    }
    if("guide" in x){
      e.preventDefault();
      serial(async()=>{await save();if(!dirty && root.isConnected)navigate(b.hash);});
    }
    if("changeState" in x){
      serial(async()=>{
        await save();
        if(dirty)return;
        await post(api,{op:closed?"reopen":"close",id:d.study.id,revision:d.study.revision});
        if(root.isConnected)ctx.reload();
      },b);
    }
    if("reviewTrial" in x)serial(async()=>{
      await save();
      if(!dirty && d.study.state==="trial" && root.isConnected)review(d.study,()=>ctx.reload());
    },b);
  };
  search.onsubmit=e=>{e.preventDefault();find();};
  search.oninput=()=>{
    token++;found=null;
    q("[data-found]").removeAttribute("aria-busy");
    q("[data-found]").textContent="条件已改变，点击查找或按回车。";
  };
  search.onchange=e=>{if(e.target.tagName==="SELECT"||e.target.type==="date")find();};
  update(d);
  if(ctx.query.theme)q("[data-theme-filter]").innerHTML=`<input type="hidden" name="theme" value="${esc(ctx.query.theme)}">
    <div class="study-flex"><span class="study-state">限于「${esc(ctx.query.theme)}」词组</span><button type="button" data-clear-theme class="study-minor">取消限定</button></div>`;
  pane(!closed&&(ctx.query.theme||ctx.query.session||!d.passages.length)?"find":"clips");
  if(!closed && (ctx.query.theme || ctx.query.session && search.elements.sessionId.value))find();
  else q("[data-found]").innerHTML=d.sessions.length?
    '<p class="study-prompt">选择场次可读完整访谈。关键词按同一段发言匹配，关联部门指参会人员所在部门。</p>':
    '<p class="study-prompt">还没有文字稿。<button class="btn sm" data-action="import:open">导入第一场访谈</button></p>';
}

function mountMap(root){
  let seq=0;
  async function page(offset){
    const version=++seq;
    try{
      const {sessions:cols,total,themes}=await get(api+"/map?offset="+offset);
      if(version!==seq||!root.isConnected||!cols.length)return;
      const day=s=>esc(s.date?.slice(5).replace("-","/")||"无日期");
      root.innerHTML=`<div class="study-map">
        <div class="study-flex"><h3>原话分布</h3><small>第 ${offset+1}–${offset+cols.length} 场，共 ${total} 场</small>
          ${total>10?`<button class="btn xs" data-page="${Math.max(offset-10,0)}" ${offset===0?"disabled":""}>较新</button>
          <button class="btn xs" data-page="${offset+10}" ${offset+cols.length>=total?"disabled":""}>更早</button>`:""}
        </div>
        <p>点数字读原话，点主题跨场查找。按访谈日期从新到旧，数字是含任一检索词的发言段数，已排除识别为 访谈人 的发言。</p>
        <div class="study-map-grid">
          <table><thead><tr><th scope="col">主题与用词</th>${cols.map((s,i)=>`<th scope="col"><a href="#/sessions/${encodeURIComponent(s.id)}?tab=transcript" title="${esc(s.title)}" aria-label="${esc(s.title)}">${day(s)}</a></th>`).join("")}</tr></thead>
          <tbody>${themes.map((theme,i)=>`<tr><th scope="row"><button data-topic="${i}" title="${esc(theme.terms.join("、"))}">${theme.label} ${cols.length<6?`<small>${theme.terms.slice(0,3).join("、")}等</small>`:""} ${icon("chevronRight",12)}</button></th>
            ${cols.map((s,j)=>`<td>${s.counts[i]?`<button class="density-${Math.min(3,s.counts[i])}" data-topic="${i}" data-column="${j}" title="${esc(s.title)}" aria-label="${esc(s.title)}，${theme.label}，${s.counts[i]} 段">${s.counts[i]}</button>`:"·"}</td>`).join("")}</tr>`).join("")}</tbody></table>
        </div><small>仅按用词定位，同一段可出现在多行。发言次数不代表问题严重程度或独立证据数量。</small>
        <div data-topic-preview aria-live="polite"></div></div>`;
      root.onclick=async e=>{
        const btn=e.target.closest("button");
        if(!btn||btn.disabled)return;
        if(btn.dataset.page)return page(Number(btn.dataset.page));
        const theme=themes[btn.dataset.topic];
        if(!theme)return;
        const request=++seq, sessionId=cols[btn.dataset.column]?.id||"";
        root.querySelectorAll("[data-topic]").forEach(el=>el.setAttribute("aria-pressed",String(el===btn)));
        const preview=root.querySelector("[data-topic-preview]");
        try{
          const res=await post(api+"/search",{theme:theme.label,sessionId});
          if(request!==seq)return;
          preview.innerHTML=`<div class="study-focus">
            <div class="study-flex"><h4>${theme.question}</h4>
            <button class="btn sm primary" data-action="study:start" data-session="${esc(sessionId)}" data-theme="${theme.label}" data-lens="${theme.lens}" data-title="${theme.question}">研究这个问题</button></div>
            <small>${theme.terms.join("、")}　·　${sessionId?"本场":"全部场次"}命中 ${res.total} 段${res.total>3?"，先看 3 段":""}</small>
            ${res.rows.slice(0,3).map(t=>`<div class="study-preview-line">
              <a href="#/sessions/${encodeURIComponent(t.sessionId)}?tab=transcript&seg=${t.segment}">${esc(t.speaker)}　${esc(t.timecode)}　${esc(t.title)}</a>
              <p>${esc(t.text)}</p></div>`).join("")}</div>`;
        }catch(err){preview.textContent=errMessage(err);}
      };
    }catch(err){root.textContent="无法读取原话分布。"+errMessage(err);}
  }
  page(0);
}
