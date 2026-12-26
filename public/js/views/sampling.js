import {get,post,esc,errMessage,toastOk,icon} from "../core.js";
import {perspectives} from "../perspectives.js";
import {sheetHref} from "../sheet.js";
const label=role=>perspectives.find(x=>x[0]===role)?.[1]||"其他视角";
const labelOf=p=>[p.name,p.number,p.dept,p.team].filter(Boolean).join(" · ");
const link=id=>"#/sampling?study="+encodeURIComponent(id);
const status=(r,today)=>r.state==="closed"?"已搁置":r.paused?"需核对":r.state==="heard"?"已听取":!r.personId?"待选人":r.due<=today?"到期":"待访谈";
function topicList(d){
  return `<section class="sample stack">
    <div class="card pad"><h2>先选一个研究问题</h2>
      <p>从亲手经历、接手结果、做取舍和有不同经历的人中，挑选需要听取的视角。只安排与你的问题有关的访谈。</p>
      <a href="#/studies">管理研究专题</a>　<a href="#/coverage">看名册覆盖</a></div>
    <div class="sp-topics">${d.topics.map(t=>`<a href="${link(t.id)}" class="card pad"><b>${esc(t.title)}</b><span>${t.state==="closed"?"已收起":t.planned||t.checkCount?[t.planned+" 项待访谈",t.due+" 项到期",t.checkCount+" 项需核对"].join(" · "):"查看计划"} ${icon("chevronRight",14)}</span></a>`).join("")}</div>
  </section>`;
}
function agenda(d){
  return `<nav class="sp-agenda" aria-label="计划进度">${perspectives.map(([key,title])=>{
    const rs=d.rows.filter(r=>r.state!=="closed"&&r.role===key);
    const heard=rs.filter(r=>!r.paused&&r.state==="heard").length;
    return `<button type="button" data-add="${key}" ${d.topic.closed?"disabled":""}>
      <b>${title}</b><span>${rs.length?"已听取 "+heard+" / "+rs.length:"未安排"}</span>
      <i aria-hidden="true"><i style="width:${rs.length?Math.round(heard/rs.length*100):0}%"></i></i>
      <small>${d.topic.closed?"只读":"＋ 安排"}</small></button>`;
  }).join("")}</nav>`;
}
function row(d,r){
  const who=d.people.find(p=>p.id===r.personId),clip=d.choices.find(c=>c.version===r.clip);
  const due=!r.paused&&r.state==="open"&&r.due<=d.today;
  const canHear=who&&r.state==="open"&&!r.paused;
  const n=canHear?d.choices.filter(c=>c.personId===who.id).length:0;
  return `<article class="sp-row" data-row="${esc(r.id)}">
    <header><span class="chip ${r.paused||due?"warn":"ghost"}">${status(r,d.today)}</span>
      <b>${label(r.role)}</b> ${who?esc(who.name)+" · "+esc(who.number):""}
      ${r.state==="open"?`<time>${esc(r.due)} 回看</time>`:""}</header>
    <p>${esc(r.question)}</p>
    ${r.paused?'<p class="help">问题、名册或来源变动，已暂停统计。先核对问题和对象，再重新关联原话。</p>':""}
    <footer>
      ${clip&&!r.paused&&r.state==="heard"?`<a href="#/sessions/${encodeURIComponent(clip.sessionId)}?tab=transcript&amp;seg=${clip.segment}">回看 ${esc(clip.date)} · ${esc(clip.timecode||"原话")}</a>`:""}
      ${!d.topic.closed && r.state==="open" && !r.paused?`<a class="btn sm" href="${esc(sheetHref({studyId:d.topic.id,id:r.id,revision:r.revision,workspaceId:d.workspaceId}))}" data-open-sheet>面谈准备单</a>`:""}
      ${who&&canHear?`<a href="#/brief/${encodeURIComponent(who.id)}">访谈简报</a>`:""}
      ${!d.topic.closed&&canHear&&n?`<button type="button" class="btn sm" data-hear>核对原话 · ${n}</button>`:""}
      ${canHear&&!n?`<a href="#/studies/${encodeURIComponent(d.topic.id)}">去专题摘录</a>`:""}
      ${!d.topic.closed?`<button type="button" class="btn sm" data-edit>${r.paused?"重新核对":r.state!=="open"?"重新安排":"调整"}</button>
      ${r.state!=="closed"?'<button type="button" class="btn sm ghost" data-close>搁置</button>':""}`:""}
    </footer></article>`;
}
function view(d){
  const {topic:t,counts:c}=d;
  const active=d.rows.filter(r=>r.state!=="closed").sort((a,b)=>Number(b.paused)-Number(a.paused)||Number(a.state==="heard")-Number(b.state==="heard"));
  const closed=d.rows.filter(r=>r.state==="closed");
  const {missing,self,unresolved,uncommitted}=d.exclusions;
  return `<div class="sample stack">
    <div class="row between"><a href="#/sampling">← 选择研究问题</a>
      <div class="row"><a href="#/coverage">看名册覆盖</a><a class="btn sm" href="#/rounds?study=${encodeURIComponent(t.id)}">同题走访</a><a class="btn sm" href="#/studies/${encodeURIComponent(t.id)}">回研究专题</a></div></div>
    <section class="card sp-overview">
      <div class="row between"><h2>${esc(t.title)}</h2>${t.closed?'<span class="chip warn">已收起 · 只读</span>':""}</div>
      <p>已核对 <strong>${c.heard}</strong> 项回应，来自 <strong>${c.people}</strong> 位同事　·　${c.open} 项待访谈　·　${c.due} 项已到期　·　${c.paused} 项需核对</p>
      ${agenda(d)}
      <details><summary>专题摘录涉及 ${c.voices} 位可识别的当前同事，哪些材料没有算入？</summary>
        <p>只可从已纳入场次选择本人发言，且姓名或已确认别名须唯一并与本场关联。本人在两处发言只计一人。对原话的确认不证明事件发生，也不能说明样本有代表性。</p>
        <p>未纳入的摘录　来源不可用 ${missing} 段　·　场次未纳入 ${uncommitted} 段　·　访谈者或无署名 ${self} 段　·　无法唯一对应当前名册 ${unresolved} 段　·　同稿归属冲突 ${d.exclusions.conflict||0} 段</p>
      </details>
    </section>
    <div class="sp-split"><section class="card sp-sheet">
      <header><h3>访谈安排</h3><span>按需选择视角，无需填满</span></header>
      ${active.map(r=>row(d,r)).join("")||'<p class="help">从右侧为这个问题安排第一场访谈。</p>'}
      ${closed.length?`<details><summary>已搁置 · ${closed.length}</summary>${closed.map(r=>row(d,r)).join("")}</details>`:""}
    </section>
    <section class="card sp-sheet sp-editor"></section></div>
  </div>`;
}
function mount(ctx,root,d){
  const {topic:t,workspaceId}=d,editor=root.querySelector(".sp-editor");
  if(!t)return;
  if(t.closed){editor.textContent="请到研究专题重新打开后再安排访谈。";return;}
  const base={workspaceId,topicVersion:t.version,studyId:t.id};
  let writing=false;
  const setPanel=(html,handler)=>{
    editor.innerHTML=html+'<div hidden role="alert" class="banner danger"></div>';
    const form=editor.querySelector("form");
    form.onsubmit=async e=>{
      e.preventDefault();if(writing)return;
      const warning=editor.querySelector("[role=alert]");
      const {body,clear}=handler(form);
      warning.hidden=true;
      writing=true;root.querySelector(".sample").inert=true;
      try{
        await post("/api/sampling",{...base,...body});
        clear?.();if(!editor.isConnected)return;
        toastOk("取样计划已更新");ctx.reload();
      }catch(error){
        warning.hidden=false;warning.textContent=errMessage(error);
        if(error.status===409){
          const btn=document.createElement("button");btn.className="btn sm";btn.textContent="查看最新";btn.onclick=()=>ctx.reload();warning.append(btn);
        }
      }finally{writing=false;if(editor.isConnected)root.querySelector(".sample").inert=false;}
    };
    return form;
  };
  const actions=title=>`<div class="row between"><button type="button" class="btn ghost" data-new>返回新建</button><button class="btn primary" type="submit">${title}</button></div>`;
  function select(r){

    for(const item of root.querySelectorAll("[data-row]"))item.classList.toggle("sp-selected",item.dataset.row===r?.id);
  }
  function plan(r,role){
    select(r);
    const confirm=r&&(r.paused||r.state!=="open");
    const key="cdd.sampling."+workspaceId+"."+t.id+"."+(r?.id||"new");
    let draft;
    try{draft=JSON.parse(sessionStorage.getItem(key));}catch{}
    const fresh=draft&&draft.revision===r?.revision&&draft.topicVersion===t.version;
    const id=r?.id||(fresh?draft.id:crypto.randomUUID());
    const choice=role||(fresh?draft.role:r?.role)||"operator";
    const placeholder=perspectives.find(x=>x[0]===choice)?.[2]||"";
    const question=(fresh?draft.question:r?.question)??placeholder;
    const due=(fresh?draft.due:r?.due)||d.today;
    const form=setPanel(`<header><h3>${r?"调整取样":"安排下一场"}</h3><span>只存本机，不发送邀请</span></header>
      <form autocomplete="off">
      ${draft&&!fresh?`<details><summary>旧草稿，需手工核对</summary>${esc(draft.question)}</details>`:""}
      <label>需要补充的视角<select class="input" name="role">${perspectives.map(([k,name])=>`<option value="${k}" ${k===choice?"selected":""}>${name}</option>`).join("")}</select></label>
      <div class="sp-question"><b>想向对方了解什么？</b><button type="button" class="btn xs ghost" data-example>使用示例问题</button></div>
      <textarea name="question" aria-label="面谈问题" class="input" required rows="3" maxlength="280">${esc(question)}</textarea>
      <label>在当前名册查找<input class="input" type="search" placeholder="姓名、工号或部门" name="search"></label>
      <label>访谈对象<select name="who" class="input"></select></label>
      <label>回看日期<input class="input" type="date" name="due" required value="${esc(due)}"></label>
      ${confirm?'<label class="sp-check"><input type="checkbox" name="check" required> 我已重新核对范围和对象，改为待访谈，原来的听取记录退出统计。</label>':""}
      <small aria-live="polite">${fresh?"已恢复本标签页草稿，请核对对象。":"可以先留空对象，带着问题找人。"}</small>
      <div class="row between">${r?'<button class="btn ghost" type="button" data-new>返回新建</button>':""}<button class="btn primary" type="submit">${r?"保存调整":"加入安排"}</button></div></form>`,()=>{
        const p=person();
        return {body:{op:r?"plan":"create",id,revision:r?.revision,role:f.role.value,question:f.question.value,
          personId:p?.id||null,personVersion:p?.version,due:f.due.value,checked:!!f.check?.checked},
          clear:()=>{try{sessionStorage.removeItem(key);}catch{}}};
      });
    const f=form.elements,person=()=>d.people.find(p=>p.id===f.who.value);
    const current=fresh?d.people.find(p=>p.id===draft.personId&&p.version===draft.personVersion)?.id:r?.personId;
    const draw=(selected)=>{
      const q=f.search.value.trim().toLowerCase();
      const choices=d.people.filter(p=>p.id===selected||labelOf(p).toLowerCase().includes(q));
      f.who.innerHTML='<option value="">暂不指定</option>'+choices.map(p=>`<option value="${esc(p.id)}" ${p.id===selected?"selected":""}>${esc(labelOf(p))}${d.choices.some(c=>c.personId===p.id)?" · 有摘录":""}</option>`).join("");
    };
    draw(current);
    const remember=()=>{
      const p=person();
      try{sessionStorage.setItem(key,JSON.stringify({id,revision:r?.revision,topicVersion:t.version,role:f.role.value,
        question:f.question.value,personId:p?.id,personVersion:p?.version,due:f.due.value}));
        form.querySelector("small").textContent="草稿暂存在本标签页。";
      }catch{form.querySelector("small").textContent="浏览器不能暂存草稿，请在离开前保存。";}
    };
    form.oninput=e=>{
      if(e.target===f.search){draw(f.who.value);return;}
      if(e.target===f.role&&perspectives.some(p=>p[2]===f.question.value))f.question.value=perspectives.find(p=>p[0]===f.role.value)[2];
      remember();
    };
    form.querySelector("[data-example]").onclick=()=>{f.question.value=perspectives.find(([k])=>k===f.role.value)[2];remember();};
  }
  function hear(r){
    select(r);
    const available=d.choices.filter(c=>c.personId===r.personId);
    setPanel(`<header><h3>核对回应</h3></header>
      <form><p>${esc(r.question)}</p>
      ${available.map(c=>`<label class="sp-quote"><input required type="radio" name="clip" value="${c.version}" ${d.rows.some(other=>other.state==="heard"&&other.clip===c.version)?"disabled":""}>
        <span><b>${esc(c.speaker)} · ${esc(c.date)}</b>${esc(c.text)}
          <a href="#/sessions/${encodeURIComponent(c.sessionId)}?tab=transcript&amp;seg=${c.segment}">查看上下文</a></span></label>`).join("")}
      <label class="sp-check"><input type="checkbox" name="check" required> 我已核对说话人、上下文和问题，确认听到了这个视角。只记录有过发言。</label>
      ${actions("记为已听取")}</form>`,form=>({body:{op:"hear",id:r.id,revision:r.revision,clip:form.elements.clip.value,checked:form.elements.check.checked}}));
  }
  root.querySelector(".sample").onclick=e=>{
    const b=e.target.closest("button[type=button]");if(!b||writing)return;
    const r=d.rows.find(r=>r.id===b.closest("[data-row]")?.dataset.row);
    if(b.hasAttribute("data-add"))plan(null,b.dataset.add);
    else if(b.hasAttribute("data-new"))plan();
    else if(b.hasAttribute("data-edit"))plan(r);
    else if(b.hasAttribute("data-hear"))hear(r);
    else if(b.hasAttribute("data-close")){
      select(r);
      setPanel(`<h3>暂时搁置这项安排？</h3><form><p>${esc(r.question)}</p><p>保留计划，退出当前统计。没有回应不能解释为同意或拒绝。</p>${actions("确认搁置")}</form>`,()=>({body:{op:"close",id:r.id,revision:r.revision}}));
    }else return;
    editor.querySelector("select,input,button")?.focus({preventScroll:true});
    if(editor.getBoundingClientRect().top<80||editor.getBoundingClientRect().top>innerHeight*.55)editor.scrollIntoView({block:"center"});
  };
  plan();
  if(ctx.query.slot && ctx.query.space===workspaceId){
    const task=d.rows.find(r=>r.id===ctx.query.slot);
    if(task){
      select(task);
      const row=root.querySelector(".sp-selected");
      if(row?.closest("details"))row.closest("details").open=true;
      requestAnimationFrame(()=>{if(row?.isConnected)row.scrollIntoView({block:"center"});});
    }
  }
  const check=async()=>{
    if(writing||!editor.isConnected)return;
    const fresh=await get("/api/sampling?study="+encodeURIComponent(t.id)).catch(()=>null);
    if(!editor.isConnected||writing||fresh?.version===d.version)return;
    if(fresh)ctx.reload();
    else root.querySelector(".sample").innerHTML='<div class="card pad"><p>未能核对当前资料库，已隐藏旧内容。草稿保留在本标签页。</p><button class="btn" data-action="route:reload">重新读取</button></div>';
  };
  window.addEventListener("focus",check);ctx.onCleanup(()=>window.removeEventListener("focus",check));
}
export const samplingView={
  title:"访谈取样",subtitle:"按问题安排视角，只记录听过谁的回应",
  async load(ctx){
    const data=await get("/api/sampling"+(ctx.query.study?"?study="+encodeURIComponent(ctx.query.study):""));
    if(ctx.query.space && ctx.query.space!==data.workspaceId)throw new Error("资料库已切换，请重新打开取样安排。");
    return data;
  },
  render:(ctx,d)=>d.topic?view(d):topicList(d),mount
};
