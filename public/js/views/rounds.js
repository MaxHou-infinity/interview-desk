import {get,post,esc,errMessage,confirmDialog,toastOk,icon} from "../core.js";
import {perspectives} from "../perspectives.js";
import {openRoundGuide} from "../roundGuide.js";

const drafts=new Map();
const examples=[
  ["还原一次交接",["请从头讲讲最近一次交接，当时要交付什么？","中间发生了什么？接手的人怎么确认结果？","有没有条件相近、结果却不同的一次？"]],
  ["了解一次取舍",["上次遇到两个要求冲突时，发生了什么？","当时有哪些做法可以选？什么影响了你的决定？","事后有什么反馈让你重新考虑当时的选择？"]],
  ["听取不同意见",["最近一次你有不同想法时，当时是什么场景？","你做了什么？在场的人如何回应？","换个场合，你还会这样做吗？有哪些顾虑或期待？"]],
  ["复盘我的带队方式",["回想最近一次我参与的工作，哪一刻让你印象最深？","我当时说了什么、做了什么？对你接下来的行动有何影响？","如果下次我只调整一个动作，你希望是什么？"]]
];
const role=r=>perspectives.find(([id])=>id===r.role)?.[1]||"其他视角";
const enc=encodeURIComponent;
const detail=id=>"#/studies/"+enc(id);
const sample=id=>"#/sampling?study="+enc(id);
const route=id=>"/api/rounds?study="+enc(id);
const action=(attr,label,cls="")=>`<button type="button" class="btn sm ${cls}" ${attr}>${label}</button>`;
const stamp=(d)=>({workspaceId:d.workspaceId,studyId:d.topic.id,version:d.version});
const quoteKind=(c,q)=>c.before?.text===q.text?"前一句与本题逐字相同":"相关摘录 · 未确认当时问过此题";
const neighbor=(title,l)=>l?`<p><b>${title} · ${esc(l.speaker||"未署名")}</b>　${esc(l.text)}</p>`:"";
const number=i=>String(i+1).padStart(2,"0");
const fields=(d)=>d.questions.map(q=>q.text);
function intro(d){
  return `<div class="rv stack"><section class="card pad"><h2>按同一组问题，听不同岗位的经历</h2>
    <p>用相同问法开场，允许对方跳过。回到这里逐题对照亲历、例外与还没听到的部分。</p>
    <a href="#/studies">管理研究专题</a></section><section class="rv-topics">
    ${d.topics.map(t=>`<a class="card pad" href="#/rounds?study=${enc(t.id)}"><strong>${esc(t.title)}</strong>
      <span>${t.state==="closed"?"只读":t.planned+" 个待访安排"} ${icon("chevronRight",14)}</span></a>`).join("")}
    </section></div>`;
}
function index(d){
  const slots=d.rows.filter(r=>r.state!=="closed");
  const people=new Map(d.people.map(r=>[r.id,r]));
  const clips=new Map(d.choices.map(c=>[c.version,c]));
  const paired=new Map(),repeats=new Map();
  const at=(slot,q)=>paired.get(slot.id+"|"+q.id);
  for(const a of d.answers){
    const clip=clips.get(a.clip);
    const active=!a.paused&&clip;
    paired.set(a.slotId+"|"+a.questionId,{...a,paused:!active,line:active||null});
    if(active)repeats.set(clip.quoteKey,(repeats.get(clip.quoteKey)||0)+1);
  }
  return {slots,at,people,repeats};
}
function top(d,editing){
  const t=d.topic;
  return `<div class="rv-head"><div><a href="${detail(t.id)}">← 回到研究专题</a><span> / </span><a href="${sample(t.id)}">访谈取样</a></div>
    <div class="row">${t.closed?'<span class="chip warn">已收起 · 只读</span>':
      !editing&&d.questions.length?action("data-rv-edit","调整问题")+action("data-rv-start","按这套题走访","primary"):""}</div></div>
    <h2>${esc(t.title)}</h2>`;
}
function editor(d,texts){
  return top(d,true)+`<section class="rv-compose">
    <form class="card pad" data-design><h3>所有访谈都想问什么？</h3>
      <p>保留 1–5 个共用问题，现场可以跳过。问具体经历，为反例留空间。不要在问题里写入姓名或个案信息。</p>
      <div data-fields>${texts.map((t,i)=>field(t,i,texts.length)).join("")}</div>
      <footer>${action("data-rv-add"+(texts.length>=5?" disabled":""),"＋ 加一题")}
        <span class="spacer"></span>${d.questions.length?action("data-rv-cancel","返回对照"):""}
        <button class="btn primary" type="submit">保存问题</button></footer></form>
    <aside class="card pad"><h3>从一个场景开始</h3><p>展开后可选用整组，再按自己的语气修改。</p>
      ${examples.map(([title,qs],i)=>`<details><summary>${title}</summary><ol>${qs.map(x=>`<li>${x}</li>`).join("")}</ol>
        ${action(`data-rv-use="${i}"`,"用这三题")}</details>`).join("")}
      <p class="help">仅调整顺序会保留原关联。修改或移走题目后，原有摘录仍在专题中，旧关联不会自动套用。</p></aside></section>`;
}
function field(text,i,n){
  return `<div class="rv-field"><label><span>${number(i)}</span>
    <textarea aria-label="问题 ${i+1}" class="textarea" rows="2" maxlength="240" required placeholder="最近一次……发生了什么？">${esc(text)}</textarea></label>
    <div>${action(`data-rv-up="${i}" aria-label="上移第 ${i+1} 题"${!i?" disabled":""}`,"↑")}
    ${action(`data-rv-minus="${i}" aria-label="移开第 ${i+1} 题"${n===1?" disabled":""}`,"移开")}</div></div>`;
}
function board(d,selected,showGaps){
  const {slots,at,people,repeats}=index(d);
  const q=d.questions[selected],who=r=>r.personId&&people.get(r.personId);
  const all=new Set(slots.filter(r=>!r.paused&&who(r)).map(r=>r.personId));
  const count=x=>new Set(slots.filter(r=>at(r,x)?.line&&who(r)&&!r.paused).map(r=>r.personId)).size;
  const n=count(q),paused=d.answers.filter(a=>a.paused).length;
  const held=slots.filter(r=>r.paused).length;
  const pending=slots.filter(r=>!at(r,q)?.line);
  const visible=showGaps?pending:[...slots].sort((a,b)=>Number(!!at(b,q)?.line)-Number(!!at(a,q)?.line));
  const card=r=>{
    const person=who(r),i=slots.indexOf(r),name=person?person.name+" · "+person.number:r.paused?"归属待核":"待选人";
    const a=at(r,q),c=a?.line;
    const canLink=person&&!r.paused&&d.choices.some(x=>x.personId===person.id&&x.version!==c?.version)&&!d.topic.closed;
    const state=r.paused||a?.paused?"关联待核":c?"已对照":r.state==="heard"?"听过 · 此题空缺":"尚未关联";
    const chosen=!!c&&repeats.get(c.quoteKey)>1;
    const href=sample(d.topic.id)+"&amp;slot="+enc(r.id)+"&amp;space="+enc(d.workspaceId);
    return `<article class="rv-answer ${c?"has-line":""}" data-answer="${i}">
      <div><span>${esc(role(r))}</span><span class="chip ${a?.paused||r.paused?"warn":"ghost"}">${state}</span></div>
      <h4>${esc(name)}</h4>
      ${c?`<div class="rv-prompt"><small>${quoteKind(c,q)}</small>${neighbor("前一句",c.before)}</div>
        <blockquote>${esc(c.text)}</blockquote>
        <div class="rv-ref"><a href="#/sessions/${enc(c.sessionId)}?tab=transcript&amp;seg=${c.segment}">${esc(c.date)} · ${esc(c.timecode||"回原文")} ↗</a>
          ${chosen?'<span class="chip warn" data-repeat>同一段也用于别题</span>':""}</div>`:
        `<p class="help">${r.paused?"先在取样安排中核对问题、对象和来源。":a?.paused?"原来的关联已暂停。重新看过上下文后，再选择本人原话。":!person?"本项尚未指定访谈对象。":canLink?"可从专题摘录中核对与本题有关的回应。":"专题中暂无此人的可用摘录。"}</p>`}
      <footer>${canLink?action(`data-rv-link="${i}"`,c?"换一段":a?"重新核对":"关联原话"):""}
        ${a&&!d.topic.closed?action(`data-rv-unlink="${i}"`,"解除关联"):""}
        ${!c&&!canLink&&person&&!r.paused?`<a href="${detail(d.topic.id)}">去专题摘录</a>`:""}
        <a href="${href}">访谈安排</a></footer></article>`;
  };
  return top(d,false)+`<div class="rv-stats">
    <span><strong>${all.size}</strong> 位在计划中</span><span>${slots.length} 项安排</span>
    <span>${held} 项安排待核</span><span>${paused} 处关联暂停</span>
    ${d.exclusions.conflict?`<span class="chip warn">归属冲突，已排除 ${d.exclusions.conflict} 段</span>`:""}
    <a href="${sample(d.topic.id)}">管理取样</a></div>
    <div class="rv-layout">
      <section class="rv-index card"><h3>逐题对照</h3>
        ${d.questions.map((x,i)=>`<button type="button" data-rv-pick="${i}" aria-pressed="${i===selected}">
          <span>${number(i)}</span><b>${esc(x.text)}</b><small>${count(x)} 位有原话</small></button>`).join("")}
        <p class="help">同一人多次发言只算一位。关联取材于同一专题，不会自动完成取样安排。</p>
        <a href="#/hypotheses?study=${enc(d.topic.id)}">换两种解释看原话 →</a>
      </section>
      <section class="rv-compare"><header><h3>${esc(q.text)}</h3>
        <div><b>${n} 位有原话</b>
          <label><input type="checkbox" data-rv-gaps ${showGaps?"checked":""}> 只看缺口（${pending.length} 项安排）</label></div>
        <p>请核对原来的问法。跨场经历可能来自同一事件，空缺也不能解释为没有意见。</p></header>
        <div class="rv-answers">${visible.map(card).join("")||`<div class="card pad">${slots.length?"本题的每项安排都已关联原话。":`<p>先安排希望听取的视角。可以先带着问题访谈，再回到这里对照。</p><a class="btn" href="${sample(d.topic.id)}">去安排访谈</a>`}</div>`}</div>
      </section>
    </div>`;
}
function choose(d,selected,i){
  const {slots,at,people}=index(d);
  const slot=slots[i],person=people.get(slot.personId),q=d.questions[selected];
  const options=d.choices.filter(c=>c.personId===slot.personId);
  return `<form data-rv-bind data-ready="1" class="card pad"><div class="rv-head">
    <h3>核对 ${esc(person.name)} · ${esc(person.number)} 的原话</h3>
    ${action("data-rv-close","返回逐题对照")}</div>
    <h2>${esc(q.text)}</h2><p>先核对说话人、前后文和问题的关联。每个安排每题可选一段。没有相关回应时留空。</p>
    <div class="rv-options">${options.map(c=>{
      const current=at(slot,q)?.line?.version===c.version;
      const other=slots.some(s=>s!==slot&&at(s,q)?.line?.quoteKey===c.quoteKey);
      return `<div><label><input type="radio" required name="clip" value="${esc(c.version)}" ${current||other?"disabled":""}>
        <span>${esc(c.text)}</span></label><div>
        <a href="#/sessions/${enc(c.sessionId)}?tab=transcript&amp;seg=${c.segment}">${esc(c.date)} · ${esc(c.timecode||"回原文")} ↗</a>
        ${current?"当前已选":other?"本题已在其他安排使用":""}</div><section class="rv-context" data-rv-context><small>${quoteKind(c,q)}</small>${neighbor("前一句",c.before)}${neighbor("后一句",c.after)}</section></div>`;
    }).join("")}</div>
    <footer><label><input type="checkbox" name="checked" required disabled> 我已核对发言人和上下文，确认此人提到了与问题有关的经历。</label>
    <button type="submit" class="btn primary" disabled>保存关联</button></footer></form>`;
}
function mount(ctx,root,d){
  if(!d.topic)return;
  const area=root.querySelector("[data-rv-main]"),alert=root.querySelector("[data-rv-error]");
  const live=()=>area.isConnected&&current;
  let draftKey=[d.workspaceId,d.topic.id,d.version].join("/");
  const remember=()=>{
    if(!live()||stale||!editing)return;
    if(!dirty()){drafts.delete(draftKey);return;}
    drafts.set(draftKey,values());
    while(drafts.size>6)drafts.delete(drafts.keys().next().value);
  };
  let current=true,checking=0,saving=false,stale=false,inGuide=false;
  let editing=!d.questions.length&&!d.topic.closed,selected=0,slot=null,gaps=false;
  const values=()=>Array.from(area.querySelectorAll("textarea"),x=>x.value);
  const dirty=()=>editing&&JSON.stringify(values())!==JSON.stringify(d.questions.length?fields(d):[""]);
  const showError=message=>{alert.hidden=false;alert.textContent=message;};
  function pause(message){
    stale=true;

    if(editing){
      area.querySelectorAll("button").forEach(b=>b.disabled=true);
      area.querySelectorAll("textarea").forEach(x=>x.readOnly=true);
      area.querySelector("h2").textContent="原页面已暂停";
    }else area.replaceChildren();
    showError(message+(editing?" 现有问句可先手工保留。":""));
    alert.insertAdjacentHTML("beforeend",' <button type="button" class="btn sm" data-action="route:reload">重新读取</button>');
  }
  async function validate(){
    if(!live()||stale)return false;
    const fresh=await get(route(d.topic.id)).catch(()=>null);
    return !!(live()&&!stale&&fresh?.workspaceId===d.workspaceId&&fresh?.version===d.version);
  }
  async function holdUntilChecked(){
    if(!live())return;
    area.hidden=true;
    const ok=await validate();
    if(!live()||inGuide)return;
    if(!ok)pause("专题、问题或来源可能已变动，请重新读取后核对。");
    area.hidden=false;
  }
  async function check(){
    if(inGuide||saving||!live()||stale||document.hidden)return;
    const request=++checking;
    const ok=await validate();
    if(live()&&!saving&&!inGuide&&request===checking&&!ok)pause("专题、问题或来源可能已变动，请重新读取后核对。");
  }
  function draw(texts,focus){
    if(!live()||stale)return;
    alert.hidden=true;
    area.innerHTML=editing?editor(d,texts||fields(d)):
      slot!==null?choose(d,selected,slot):
      d.questions.length?board(d,selected,gaps):top(d,false)+'<p class="card pad">本专题还没有共用问题。</p>';
    if(focus)area.querySelector(focus)?.focus({preventScroll:true});
    if(!focus&&drafts.has(draftKey)&&!d.topic.closed){
      area.insertAdjacentHTML("afterbegin",'<div class="banner warn">本标签页还有未保存的问句。<button type="button" data-rv-recover class="btn sm">继续上次编辑</button></div>');
    }
  }
  async function update(input,okMessage){
    if(!live()||saving||stale||inGuide||d.topic.closed)return;
    saving=true;checking++;area.inert=true;alert.hidden=true;
    try{
      const result=await post("/api/rounds",{...stamp(d),...input});
      if(!live())return;
      if(result.workspaceId!==d.workspaceId||result.topic?.id!==d.topic.id)return pause("资料库或专题已变化。");
      const active=d.questions[selected]?.id;
      drafts.delete(draftKey);
      d=result;
      draftKey=[d.workspaceId,d.topic.id,d.version].join("/");
      selected=Math.max(0,d.questions.findIndex(x=>x.id===active));
      slot=null;editing=false;gaps=false;
      draw(null,`[data-rv-pick="${selected}"]`);
      toastOk(okMessage);
    }catch(e){
      if(!live())return;
      if(e.status===409)pause(errMessage(e));else showError(errMessage(e));
    }finally{saving=false;area.inert=false;}
  }
  area.onsubmit=async e=>{
    e.preventDefault();
    if(stale||saving||!live())return;
    if(editing){
      const questions=values().map(x=>x.trim());
      if(!questions.every(Boolean)||new Set(questions).size!==questions.length)return showError("每题都要填写，问题不能重复。");
      const retire=new Set(d.questions.filter(x=>!questions.includes(x.text)).map(x=>x.id));
      const affected=d.answers.filter(a=>retire.has(a.questionId)).length;
      if(affected&&!await confirmDialog({title:"有问题被改写或移出",message:`这会让 ${affected} 处关联退出对照。专题原话仍会保留。再次加入原题也需重新关联。`,confirmText:"保存并退出旧关联"}))return;
      if(!live()||!editing||questions.some((x,i)=>values()[i]?.trim()!==x))return;
      await update({op:"design",questions,confirmRetire:affected>0},"已保存走访问题");
    }else if(slot!==null){
      const form=e.target;
      if(!form.elements.checked.checked||!form.elements.clip.value)return;
      await update({op:"match",slotId:index(d).slots[slot].id,questionId:d.questions[selected].id,
        clip:form.elements.clip.value,checked:true},"已关联本人的原话");
    }
  };
  area.oninput=e=>{
    if(editing&&e.target.matches("textarea"))area.querySelector("[data-rv-recover]")?.closest(".banner")?.remove();
  };
  area.onchange=e=>{
    const el=e.target;
    if(el.hasAttribute("data-rv-gaps")){gaps=el.checked;draw(null,"[data-rv-gaps]");}
    if(slot!==null){
      const form=area.querySelector("[data-rv-bind]"),check=form.elements.checked;
      if(el.name==="clip"){check.disabled=!form.dataset.ready;check.checked=false;}
      form.querySelector("[type=submit]").disabled=!check.checked;
    }
  };
  area.onclick=async e=>{
    const target=e.target.closest("button");
    if(!target||target.type==="submit"||target.disabled||saving||stale||inGuide)return;
    const k=target.dataset;
    if("rvRecover" in k||"rvEdit" in k&&drafts.has(draftKey)){
      editing=true;draw(drafts.get(draftKey),"textarea");
    }else if("rvEdit" in k){editing=true;draw(null,"textarea");}
    if("rvCancel" in k){
      if(dirty()&&!await confirmDialog({title:"放弃未保存的改动？",message:"已保存的问题和原话关联会保留。",confirmText:"放弃修改"}))return;
      drafts.delete(draftKey);
      editing=false;draw(null,"[data-rv-edit]");
    }
    if("rvAdd" in k&&values().length<5)draw([...values(),""],".rv-field:last-child textarea");
    if("rvUse" in k){
      if(values().some(x=>x.trim())&&!await confirmDialog({title:"换成这组三题？",message:"这会替换正在编辑的问句。只有保存时才更新专题。",confirmText:"替换问句"}))return;
      draw(examples[k.rvUse][1],"textarea");
    }
    if("rvUp" in k){
      const texts=values(),i=Number(k.rvUp);
      [texts[i-1],texts[i]]=[texts[i],texts[i-1]];
      draw(texts,`.rv-field:nth-child(${i}) textarea`);
    }
    if("rvMinus" in k&&values().length>1){
      const texts=values();texts.splice(Number(k.rvMinus),1);draw(texts,"textarea");
    }
    if("rvPick" in k){selected=Number(k.rvPick);draw(null,`[data-rv-pick="${selected}"]`);}
    if("rvLink" in k){slot=Number(k.rvLink);draw(null,"[data-rv-close]");}
    if("rvClose" in k){const i=slot;slot=null;draw(null,`[data-rv-link="${i}"]`);}
    if("rvUnlink" in k){
      const r=index(d).slots[k.rvUnlink],questionId=d.questions[selected].id;
      if(await confirmDialog({title:"解除这处关联？",message:"摘录留在专题，其他题目不变。",confirmText:"解除关联"}))
        await update({op:"detach",slotId:r.id,questionId},"已解除本题关联");
    }
    if("rvStart" in k){
      checking++;inGuide=true;
      const opened=openRoundGuide({questions:d.questions.map(({id,text})=>({id,text})),validate,
        onReturn(){inGuide=false;holdUntilChecked();}});
      if(!opened){inGuide=false;showError("当前无法进入专注模式，请先结束其他展示。");}
    }
  };
  const warn=e=>{if(!stale&&dirty()){e.preventDefault();e.returnValue="";}};
  const protect=()=>{if(!inGuide&&!editing&&slot!==null){
    const form=area.querySelector("[data-rv-bind]");
    if(form){form.reset();form.elements.checked.disabled=true;form.querySelector("[type=submit]").disabled=true;}
  }};
  const events=new AbortController(),opts={signal:events.signal};
  window.addEventListener("focus",check,opts);
  window.addEventListener("blur",protect,opts);
  document.addEventListener("visibilitychange",check,opts);
  window.addEventListener("beforeunload",warn,opts);
  ctx.onCleanup(()=>{if(editing&&!area.querySelector("[data-rv-recover]"))remember();current=false;events.abort();area.onclick=area.oninput=area.onsubmit=area.onchange=null;});
  draw(editing?[""]:null);
}
export const roundsView={
  title:"同题走访",subtitle:"逐题对照不同岗位的亲历与例外",
  load:ctx=>get(ctx.query.study?route(ctx.query.study):"/api/sampling"),
  render:(ctx,d)=>d.topic?'<div class="rv stack"><div class="banner warn" data-rv-error role="alert" hidden></div><div data-rv-main></div></div>':intro(d),
  mount
};
