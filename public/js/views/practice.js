import {esc,icon,get,post,errMessage,confirmDialog,toastOk} from "../core.js";
import {echoHref} from "./echo.js";
const api="/api/practice";
const fields=["goal","beforeChoice","afterChoice","beforeCorrection","afterCorrection","next"];
const names=["练习目标","前次给的选择","后次给的选择","前次被纠正","后次被纠正","下一次的做法"];
const exercises={one:"一次只问一件事",space:"先听方案，再给建议",follow:"顺着对方的例子问下去"};
const route=query=>"#/practice?"+new URLSearchParams(Object.entries(query).filter(([,v])=>v));
const sides=["before","after"];
const recordUrl=id=>route({id});
const num=n=>String(n).padStart(2,"0");
const label=(t)=>t.timecode || "第 "+(t.index+1)+" 段";
const pointer=(d,picks,k)=>({id:d[k].id,index:picks[k].index,version:d[k].version});
const text=(name,title,hint,v="")=>`<label class="pr-field"><span>${title}</span>
  <textarea class="textarea" maxlength="1600" rows="2" autocomplete="off" spellcheck="false" name="${name}" placeholder="${hint}">${esc(v)}</textarea></label>`;

async function load(ctx){
  const {session,after,id}=ctx.query;
  const params=new URLSearchParams(Object.entries(id?{id}:{session,after}).filter(([,v])=>v));
  const data=await get(api+"?"+params);
  let first=session||"",second=after||"";
  const {space,turn,version}=ctx.query;
  if(!id && (space || turn!=null || version)){
    const preset=data.before?.pairs.find(t=>String(t.index)===turn);
    if(space!==data.workspaceId || data.before?.version!==version || !preset)
      return {echoStopped:true,reason:data.reason||"这轮原话或资料库已变化，请重新核对。"};
    return {...data,first,second,preset,selection:{space,turn,version}};
  }

  if(!id && session && !after && data.before && !data.sessions.some(s=>s.date>data.before.date)){
    second=first;first="";
    data.after=data.before;data.before=null;
  }
  return {...data,first,second};
}
function top(d){
  const entries=d.history.map(h=>{
    const stamp=new Date(h.updated_at).toLocaleDateString("zh-CN");
    return `<option value="${esc(h.id)}" ${h.id===d.record?.id?"selected":""}>${esc(stamp)} · ${esc(h.goal?.trim().slice(0,50) || "未写目标")}</option>`;
  });
  return `<header class="pr-top">
    <a href="#/coach">← 管理复盘</a><span>已保存 ${entries.length} 组，含暂停记录</span>
    <select class="input" data-pr-history aria-label="回看已存复测" ${!entries.length?"disabled":""}>
      <option value="">回看已存复测</option>${entries.join("")}
    </select><a class="btn sm" href="#/practice">另选一组</a>
  </header>
  <section class="pr-intro"><h2>两次面谈里，我的问法哪里不同？</h2>
    <p>选两场不同日期的访谈，各取一轮自己的发言和紧接着的回应。只看自己的做法，不给员工打分。</p>
    <details><summary>选取范围与记录方式</summary>
      <p>仅限已导入或已纳入的常规访谈。需能唯一识别本人的发言标签，且下一轮有署名。连续同名发言合为一轮，不跨越未署名段落。相邻发言不一定在回答同一个问题。</p>
      <p>保存时仅记下片段位置、版本和你写的练习。换稿、归档、退出累计后暂停对照。原练习与自评保持不变。每对片段保存一次，修改不增加组数。手写内容不参与累计和模型分析。</p>
    </details>
  </section>`;
}
function choose(d){
  const picker=(side,title)=>{
    const chosen=side==="before"?d.first:d.second;
    const other=d.sessions.find(s=>s.id===(side==="before"?d.second:d.first));
    return `<label><b>${title}</b><select class="input" data-pick="${side}">
      <option value="">选择访谈</option>
      ${d.sessions.map(s=>{
        const unavailable=other && (side==="before"?s.date>=other.date:s.date<=other.date);
        return `<option value="${esc(s.id)}" ${s.id===chosen?"selected":""} ${unavailable?"disabled":""}>${esc(s.date||"未注明日期")}　${esc(s.title)}</option>`;
      }).join("")}
    </select></label>`;
  };
  return `<div class="pr-choose">${picker("before","前一次")}${picker("after","后一次")}</div>`;
}
function header(s,k,saved){
  const title=k==="before"?"前一次":"后一次";
  if(!s)return `<h3>${title} · 暂停对照</h3>`;
  const select=saved?"":`<select class="input" data-pair="${k}" aria-label="${title}选一轮发言">
    <option value="">从 ${s.pairs.length} 段对话里选一轮</option>
    ${s.pairs.map((p,i)=>`<option value="${i}">${num(i+1)}　${esc(label(p.mine))} · ${esc(p.mine.text.slice(0,66))}</option>`).join("")}
  </select>`;
  return `<div data-pr-source><div class="pr-scene"><strong>${title}</strong>
    <span>${esc(s.date)}</span>${saved?`<b>${esc(s.title)}</b>`:""}</div>${select}<div data-lines="${k}"></div></div>`;
}
function lines(s,p){
  if(!p)return '<p class="pr-hint">选定后在这里回看两轮原话。</p>';
  const turn=(t,heading)=>`<section><div><b>${heading}</b><span>${esc(t.speaker)}</span>
    <a href="#/sessions/${encodeURIComponent(s.id)}?tab=transcript&amp;seg=${t.index}">${esc(label(t))} ↗</a></div>
    <blockquote>${esc(t.text)}</blockquote></section>`;
  return turn(p.mine,"我说")+turn(p.reply,"紧接着")+
    `<a data-echo-turn href="${esc(echoHref(s.id,p.index,s.version))}" target="_blank" rel="noopener noreferrer">核对我听到的这段话 ↗</a>`;
}
function compose(d){
  const saved=!!d.record;
  const cards=sides.map(k=>`<article class="card pr-pane">
    ${header(d[k],k,saved)}
    ${text(k+"Choice","我给了对方什么选择？","能不同意、补充，或自己决定什么？")}
    ${text(k+"Correction","哪里被纠正了？","对方具体纠正了哪一点？没有可留空。")}
  </article>`);
  const plan=!saved&&exercises[d.before?.exercise];
  return `<section data-pr-edit>
    <section data-pr-pending class="card pad" hidden></section>
    ${plan?`<div class="pr-plan"><span>前一次的练习 · ${plan}</span><button class="btn sm" data-use-plan>用作练习目标</button></div>`:""}
    <div class="pr-goal">${text("goal","我想练什么？","只选一件自己能做到的事，例如先问对方的方案。")}</div>
    <div class="pr-pair">${cards.join("")}</div>
    ${text("next","下一场，我准备怎么改？","写一句你下次真会说的话，或一个想试的动作。")}
    <footer><p data-pr-message role="status"></p><button class="btn primary" data-pr-save>${icon("save",15)} 保存复测</button></footer>
  </section>`;
}
function render(ctx,d){
  if(d.echoStopped)return `<div class="card pad"><p>${esc(d.reason)}</p><a href="#/practice">另选两场</a></div>`;
  const incomplete=!d.before||!d.after;
  const later=d.preset && d.sessions.some(s=>s.date>d.before.date);
  return `<div class="practice-page">${top(d)}
    ${d.preset?`<div class="banner" data-ec-preset>已定位前一次访谈的第 ${d.preset.index+1} 段，未带入复述和私人手记。${d.after?"":later?"请选择日期更晚的一场。":"目前还没有更晚的场次，下次访谈导入后可继续。"}</div>`:""}
    ${d.record?"":choose(d)}
    <div data-pr-notice class="banner warn" ${d.reason?"":"hidden"}>${esc(d.reason)}</div>
    ${!incomplete||d.record?compose(d):
      `<div class="card pr-empty"><h3>${d.sessions.length<2?"还需要两场可用访谈":"先选定前后两场"}</h3>
       <p>${d.sessions.length<2?"导入带本人标签和完整对话的文字稿，再回来复测。":"同一天的两场无法确认先后，重复稿不参与对照。"}</p></div>`}
  </div>`;
}

function mount(ctx,main,d){
  if(d.echoStopped)return;
  const root=main.querySelector(".practice-page");
  const q=s=>root.querySelector(s);
  const area=q("[data-pr-edit]"),save=q("[data-pr-save]"),notice=q("[data-pr-notice]"),message=q("[data-pr-message]");
  const inputs=area?[...area.querySelectorAll("textarea")]:[];
  const picks=d.record&&!d.record.paused?{before:d.before.pairs[0],after:d.after.pairs[0]}:{};
  if(d.preset && area){
    picks.before=d.preset;
    q("[data-pair=before]").value=String(d.before.pairs.indexOf(d.preset));
  }
  const ready=()=>!!picks.before && !!picks.after;
  const current=()=>Object.fromEntries(inputs.map(e=>[e.name,e.value]));
  const draftKey=()=>{
    const id=d.record?"record:"+d.record.id:sides.map(k=>d[k].version+"."+picks[k].index).join(":");
    return "cdd.practice.v1:"+d.workspaceId+":"+id;
  };
  let dirty=false,saving=false,paused=!!d.record?.paused,temporary=false,sequence=0,stored=null,pendingDraft=null;
  function warn(msg){notice.hidden=false;notice.textContent=msg;}
  function available(){
    if(!area)return;
    const blocked=paused || saving || temporary || !ready() || !!pendingDraft;
    for(const field of inputs)field.disabled=blocked;
    if(q("[data-use-plan]"))q("[data-use-plan]").disabled=blocked;
    save.disabled=blocked || !dirty;
    for(const el of root.querySelectorAll("select"))el.disabled=saving || (el.hasAttribute("data-pr-history")&&!d.history.length);
  }
  function pause(msg){
    paused=true;
    for(const el of root.querySelectorAll("[data-pr-source],.pr-plan,.pr-choose,[data-ec-preset]"))el.remove();
    if(message)message.textContent="练习内容仅供本人回看。";
    available();warn(msg);
  }
  function refresh(){
    if(!area)return;
    if(d.preset)q("[data-ec-preset]").hidden=picks.before!==d.preset;
    if(!paused)for(const k of sides)q('[data-lines="'+k+'"]').innerHTML=lines(d[k],picks[k]);
    let values=d.record?.notes;
    dirty=false;stored=null;
    if(ready() || d.record)try{
      const raw=sessionStorage.getItem(draftKey()),old=JSON.parse(raw);
      if(old && fields.every(k=>typeof old.notes?.[k]==="string") && fields.some(k=>old.notes[k]!==values?.[k])){
        stored=raw;
        if(!paused && old.revision===(d.record?.revision || 0)){
          values=old.notes;dirty=true;
        }else{
          pendingDraft=old.notes;
          const panel=q("[data-pr-pending]");
          panel.hidden=false;
          panel.innerHTML=`<details><summary>这份复测还有未保存的草稿，已与本机版本分开。</summary>
            <dl>${fields.map((k,i)=>`<dt>${names[i]}</dt><dd>${esc(old.notes[k] || "未填写")}</dd>`).join("")}</dl>
            ${paused?"":'<button class="btn sm" data-restore>核对后恢复草稿</button> <button class="btn sm ghost" data-discard>放弃草稿</button>'}
          </details>`;
          panel.onclick=async e=>{
            const b=e.target.closest("button");
            if(!b||paused)return;
            const restore=b.hasAttribute("data-restore");
            if(!await confirmDialog({title:restore?"恢复本页草稿？":"放弃未保存的草稿？",
              message:restore?"先恢复到编辑区，点击保存复测后才更新本机版本。":"放弃后仅保留本机已保存版本。",danger:!restore}))return;
            if(!root.isConnected || paused)return;
            if(restore){
              for(const field of inputs)field.value=pendingDraft[field.name];
              changed();
            }else{
              try{if(sessionStorage.getItem(draftKey())===stored)sessionStorage.removeItem(draftKey());}catch{}
            }
            pendingDraft=null;
            panel.hidden=true;available();
          };
        }
      }
    }catch{}
    for(const field of inputs)field.value=values?.[field.name]||"";
    message.textContent=paused?"当前仅可回看个人练习。":!ready()?"先分别选择两段发言。":
      dirty?"已恢复本标签页的未保存内容，请核对。":d.record?"本机已保存，仅供个人回看。":"按需填写。个人练习只保存在本机。";
    available();
  }
  function changed(){
    dirty=true;
    try{
      const raw=JSON.stringify({notes:current(),revision:d.record?.revision || 0});
      sessionStorage.setItem(draftKey(),raw);stored=raw;
      message.textContent="仅暂存在此标签页，完成后请保存。";
    }catch{message.textContent="暂存不可用，离开前请保存。";}
    available();
  }
  const mayLeave=()=>!dirty || confirmDialog({title:"先切换对话？",message:"当前标注尚未保存。可以先取消，保存后再切换。",confirmText:"切换对话"});
  root.onchange=async e=>{
    const el=e.target;
    if(el.tagName!=="SELECT")return;
    const side=el.dataset.pair;
    const previous=side?String(d[side].pairs.indexOf(picks[side])):el.hasAttribute("data-pr-history")?d.record?.id:
      el.dataset.pick==="before"?d.first:d.second;
    if(saving || !await mayLeave()){
      el.value=previous==="-1"?"":previous||"";
      return;
    }
    if(side){
      await verify();
      if(paused || temporary || !root.isConnected){el.value=previous==="-1"?"":previous;return;}
      picks[side]=el.value===""?null:d[side].pairs[Number(el.value)];
      refresh();
    }else if(el.hasAttribute("data-pr-history")){
      ctx.navigate(el.value?recordUrl(el.value):"#/practice");
    }else{
      const carry=el.dataset.pick==="after" && d.preset && (!area || picks.before===d.preset)?d.selection:{};
      ctx.navigate(route({session:q("[data-pick=before]").value,after:q("[data-pick=after]").value,...carry}));
    }
  };
  if(!area)return;
  refresh();
  for(const input of inputs)input.oninput=changed;
  if(q("[data-use-plan]"))q("[data-use-plan]").onclick=async()=>{
    const goal=q("[name=goal]");
    if(goal.value.trim() && !await confirmDialog({title:"替换本次目标？",message:"只更改这一组复测，不修改原练习。",confirmText:"替换"}))return;
    goal.value=exercises[d.before.exercise];changed();
  };
  save.onclick=async()=>{
    if(!ready() || paused || saving || !dirty)return;
    const notes=current();
    if(!Object.values(notes).some(v=>v.trim()))return warn("先记下至少一个自己想练或想改的地方。");
    const body={workspaceId:d.workspaceId,before:pointer(d,picks,"before"),after:pointer(d,picks,"after"),notes};
    if(d.record)Object.assign(body,{id:d.record.id,revision:d.record.revision});
    saving=true;sequence++;available();
    try{
      const result=await post(api,body);
      if(!root.isConnected)return;
      try{if(stored && sessionStorage.getItem(draftKey())===stored)sessionStorage.removeItem(draftKey());}catch{}
      dirty=false;toastOk("复测已保存在本机");
      ctx.navigate(recordUrl(result.record.id),{replace:true});
    }catch(err){
      if(err.status===409)pause(errMessage(err));
      else warn(errMessage(err));
    }finally{saving=false;available();}
  };

  let verifying;
  function verify(){
    if(verifying)return verifying;
    const request=recheck().finally(()=>{if(verifying===request)verifying=null;});
    return verifying=request;
  }
  async function recheck(){
    if(paused || saving || !root.isConnected || document.hidden)return;
    const token=++sequence;
    temporary=true;
    root.classList.add("pr-checking");
    available();
    try{
      const latest=await load(ctx);
      if(token!==sequence||!root.isConnected)return;
      if(sides.some(k=>!latest[k] || d[k].version!==latest[k].version) || latest.record?.revision!==d.record?.revision ||
        (!d.record && latest.before.exercise!==d.before.exercise))
        return pause("资料或练习版本已改变，已暂停对照。请保留本页标注，重新打开复测核对。");
      notice.hidden=true;
      root.classList.remove("pr-checking");
    }catch{
      if(token!==sequence || !root.isConnected)return;
      warn("暂时无法核对这两场，请检查本地服务。切回本页后会重试。");
    }finally{
      if(sequence===token){temporary=root.classList.contains("pr-checking");available();}
    }
  }
  const events=new AbortController();
  const listen=(target,event,fn)=>target.addEventListener(event,fn,{signal:events.signal});
  listen(window,"beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue="";}});
  listen(window,"focus",verify);
  listen(document,"visibilitychange",()=>{
    if(!document.hidden)return verify();
    if(paused||saving)return;
    sequence++;verifying=null;temporary=true;root.classList.add("pr-checking");available();
  });
  ctx.onCleanup(()=>{events.abort();sequence++;});
}
export const practiceView={title:"练习复测",subtitle:"只观察自己的问法与选择",load,render,mount};
