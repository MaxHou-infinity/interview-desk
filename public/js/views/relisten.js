import {api,esc,errMessage,state,discardEdits,toastOk} from "../core.js";

const url="/api/relisten";
const plain=s=>s.replace(/[\s\p{Cf}]/gu,"");
const link=params=>"#/relisten?"+new URLSearchParams(params);
const names={
  guess:"我以为下一句会是",alternative:"另一种可能",neutral:"让对方纠正我的问法",
  missed:"我漏听了什么",effect:"我可能带来的影响",next:"下次我给什么选择"
};
const hints={
  guess:"试着写出对方可能会说的一句话。",
  alternative:"还有什么同样说得通、却不同的回答？",
  neutral:"我理解的是……我漏掉了什么？",
  missed:"原话里哪个细节，和我先想到的不一样？",
  effect:"我的说法可能让什么更容易或更难说出口？还有别的解释吗？",
  next:"例如，你想先把经过说完，还是一起想办法？"
};
const predictions=["guess","alternative","neutral"],notes=["missed","effect","next"];
const fields=[...predictions,...notes];
const copy=(values,keys=fields)=>Object.fromEntries(keys.map(k=>[k,(values?.[k]||"").trim()]));
const format=t=>new Date(t).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
const position=x=>`第 ${x.index+1} 段${x.timecode?"　"+esc(x.timecode):""}`;
const request=(path,body)=>api(path,{cache:"no-store",signal:AbortSignal.timeout(15000),
  ...(body?{method:"POST",body:JSON.stringify(body)}:{})});
const privateText=(values,keys=fields)=>`<dl>${keys.filter(k=>values?.[k]?.trim()).map(k=>
  `<dt>${names[k]}</dt><dd>${esc(values[k])}</dd>`).join("")}</dl>`;
const history=d=>d.versions?.length?`<section class="rl-history">
  <h3>私人记录 · 共 ${d.versions.length} 版</h3>
  ${d.versions.map(v=>`<details data-rl-history><summary>第 ${v.revision} 版　${format(v.edited)}</summary>${privateText(v.fields)}</details>`).join("")}
</section>`:"";
const box=(name,values,rows=2)=>`<label class="rl-write">${names[name]}
  <textarea name="${name}" class="textarea" rows="${rows}" maxlength="600" autocomplete="off" spellcheck="false"
    placeholder="${hints[name]}">${esc(values[name])}</textarea></label>`;

async function load(ctx){
  const {space,id,session}=ctx.query;
  if(!space || Boolean(id)===Boolean(session))return {ok:false,message:"请从访谈场次打开本次练习。"};
  try{
    const d=await request(url+"?"+new URLSearchParams(id?{space,id}:{space,session}));
    if(!d.ok || space!==state.workspaceId || d.workspaceId!==space ||
       (id?d.id!==id:!!d.id||d.session?.id!==session))
      return {ok:false,message:"资料库或练习已变化，请从当前场次重新打开。"};
    return d;
  }catch(e){return {ok:false,message:errMessage(e)};}
}

function render(ctx,d){
  if(!d.ok)return `<div class="card pad"><p>${esc(d.message)}</p><a href="#/sessions">查看访谈记录</a></div>`;
  return `<div class="rl">
    <div data-rl-alert class="banner warn" role="alert" hidden></div>
    <div data-rl-pause hidden></div>
    <div data-rl-desk></div>
  </div>`;
}

function intro(){
  return `<section class="rl-intro">
    <small>五分钟 · 从自己的话开始</small>
    <h2>停在对方开口前。</h2>
    <p>左边选一句，或抽一轮。先写自己想到的回应，再对照下一句原话。</p>
    <div class="rl-example">
      <b>虚构示例</b><blockquote>“什么时候可以开始试？”</blockquote>
      <span>一种可能</span>等排期定下来就能开始。<br>
      <span>另一种可能</span>我还没决定要不要试。
    </div>
    <p class="help">你可能看过原访谈。试着分清自己记得的回答和期待听见的回答。</p>
  </section>`;
}
function list(turns,index){
  const more=turns.some(x=>!x.savedId && x.index!==index);
  return `<aside class="rl-pick">
    <header><b>我说过的话</b>
      <button type="button" class="btn sm" data-rl-draw ${more?"":"disabled"}>抽一轮</button></header>
    <div class="rl-scroll">
      ${turns.map(t=>`<button type="button" data-rl-turn="${t.index}" aria-pressed="${index===t.index}">
        <small>${position(t)} <em>${t.savedId?"已保存":t.seen?"近期看过回应":""}</em></small>
        <span>${esc(t.text)}</span></button>`).join("")}
    </div>
  </aside>`;
}
function quote(t,title){
  return `<div class="rl-quote"><small>${title}　${position(t)}</small><blockquote>${esc(t.text)}</blockquote></div>`;
}
function guess(turn,values){
  return `<section class="rl-expect">
    ${quote(turn,"我说")}
    <h2>对方接着会怎么说？</h2>
    <p>先写一种就好。看过原稿也没关系，这里不算命中率。</p>
    ${box("guess",values,3)}
    <details class="rl-more" ${values.alternative||values.neutral?"open":""}>
      <summary>再想一种可能，或练一句能被纠正的问法</summary>
      <div>${box("alternative",values)}${box("neutral",values)}</div>
    </details>
    <footer><span data-rl-hint role="status">看过回应后，本轮预期不能再改。</span>
      <button type="button" class="btn primary" data-rl-reveal>看实际回应</button></footer>
  </section>`;
}
function compare(clip,fields,step,id,repeated){
  return `<section class="rl-review">
    <div class="rl-pair">
      <div class="rl-left">
        ${quote(clip.mine,"我说")}
        <div class="rl-frozen" data-rl-frozen><small>本轮对照前写下 · 已锁定${repeated?" · 近期看过这轮回应":""}</small>${privateText(fields,predictions)}</div>
      </div>
      <div class="rl-right" data-rl-reply>
        ${quote(clip.reply,"对方紧接着说")}
        <p>这两句在原稿中相邻，无法证明回应由我的话引起。也可能有我没听到的背景。</p>
      </div>
    </div>
    ${step===2?`<footer><span>你原本在等什么答案？对方把话接到了哪里？</span>
      <button type="button" class="btn primary" data-rl-reflect>记下一个发现</button></footer>`:
    `<section class="rl-think">
      <div class="rl-tabs" role="group" aria-label="选一项回看">
        ${notes.map((k,i)=>`<button type="button" data-rl-note="${k}">${["漏听的细节","我可能的影响","下次给出选择"][i]}<span></span></button>`).join("")}
      </div>
      ${notes.map(k=>`<div data-rl-field="${k}">${box(k,fields,3)}</div>`).join("")}
      <footer><span>${id?"已保存的预期不会改变，补充记录会保留旧版。":"任选一项写一句，保存后可随时补充。"}</span>
        <button type="button" class="btn primary" data-rl-save>${id?"保存新版本":"保存私人练习"}</button></footer>
    </section>`}
  </section>`;
}

function mount(ctx,main,d){
  if(!d.ok)return;
  const root=main.querySelector(".rl"),q=selector=>root.querySelector(selector);
  const desk=q("[data-rl-desk]"),pause=q("[data-rl-pause]"),alert=q("[data-rl-alert]");
  const workspaceId=d.workspaceId,session=d.session.id,version=d.version,id=d.id;
  const fromSession=link({session,space:workspaceId});
  const open=id=>link({id,space:workspaceId});
  const initial=copy(d.versions[0]?.fields);
  let values={...initial},turn=null,clip=d.clip,index=d.index,step=id?3:1;
  let ticket="",deadline=0,expiry=0,note=notes.find(k=>values[k])||notes[0];
  let busy=false,dirty=false,away=document.hidden||document.body.classList.contains("pc-covered"),checking=false,queued=false;
  let blurred=false,repeated=false,editing=null;
  let stale=d.paused?d.reason||"这轮原话的来源已变化。":"",offline="",different=false,conflict="";
  const events=new AbortController();
  const current=()=>root.isConnected && !events.signal.aborted;
  const common={workspaceId,session,version};
  const send=(op,payload)=>request(url,{...common,op,...payload});
  const empty=!d.turns?.length && !id;
  const expired=()=>ticket && (Date.now()>=expiry || performance.now()>=deadline);
  const unset=()=>{ticket="";deadline=expiry=0;};
  const hidden=()=>blurred || document.hidden || document.body.classList.contains("pc-covered");
  const locked=()=>busy || away || stale || checking || offline;
  const warn=text=>{alert.hidden=!text;alert.textContent=text;};
  const touch=()=>{
    dirty=!redirect && fields.some(k=>values[k]!==initial[k]);
    const discard=q("[data-rl-discard]");
    if(discard){discard.hidden=!dirty;discard.textContent=id?"放弃修改":"放弃草稿";}
    const reveal=q("[data-rl-reveal]");
    if(reveal){
      const duplicate=!!plain(values.guess)&&plain(values.guess)===plain(values.alternative);
      reveal.disabled=!!locked() || !plain(values.guess) || duplicate;
      q("[data-rl-hint]").textContent=duplicate?"试试不同的回答，或留空第二种可能。":"看过回应后，本轮预期不能再改。";
    }
    const save=q("[data-rl-save]");
    if(save)save.disabled=!!locked() || !notes.some(k=>plain(values[k])) || !notes.some(k=>values[k].trim()!==initial[k]);
    for(const el of desk.querySelectorAll("[data-rl-note]")){
      const k=el.dataset.rlNote;
      el.setAttribute("aria-pressed",String(k===note));
      el.querySelector("span").textContent=values[k].trim()?" · 已写":"";
      q('[data-rl-field="'+k+'"]').hidden=k!==note;
    }
  };
  function output(){
    if(stale || offline || away || checking){
      desk.hidden=true;
      pause.hidden=false;
      if(stale)desk.replaceChildren();
      if(away || checking){
        pause.innerHTML='<div class="card pad" role="status">已暂时隐藏。正在核对原话和练习版本…</div>';
        return;
      }
      pause.innerHTML=`<div class="card pad rl-paused"><h2>暂停对照</h2><p>${esc(offline||stale)}</p>
        ${dirty?`<details><summary>查看本页未保存的输入</summary>${privateText(values,fields.filter(k=>initial[k]!==values[k]))}</details>
          <button class="btn sm" data-rl-discard>放弃本页修改</button>`:""}
        ${!different && !offline && stale?history(d):""}
        ${d.paused && !id?`<p>请先确认自己的发言身份，并选择有相邻回应的场次。<a href="#/coach/${encodeURIComponent(session)}">回到管理复盘</a></p>`:""}
        ${!different && !offline && stale && d.items?.length?`<div class="row">${d.items.filter(x=>x.id!==id).map(x=>`<a class="btn sm" href="${esc(open(x.id))}">回看第 ${x.index+1} 段 · 第 ${x.revision} 版</a>`).join("")}</div>`:""}
        <div class="row">${offline?'<button class="btn" data-rl-retry>重新核对</button>':""}
          ${!different?`<a class="btn" href="${esc(conflict?open(conflict):fromSession)}" target="_blank" rel="noopener noreferrer">另开最新练习 ↗</a>`:""}
          <a class="btn" href="#/sessions">返回访谈记录</a></div>
        </div>`;
      return;
    }
    pause.hidden=true;
    pause.replaceChildren();
    desk.hidden=false;
    desk.innerHTML=`<header class="rl-top">
      <a href="#/sessions/${encodeURIComponent(session)}">← 返回场次</a>
      <span>${esc(d.session.date)}</span>
      <div class="rl-steps">${["先猜","再听","换个做法"].map((v,i)=>`<span ${step===i+1?'aria-current="step"':""}>0${i+1}　${v}</span>`).join("")}</div>
      <button class="btn sm ghost" data-rl-discard hidden>放弃修改</button>
      ${id?`<a class="btn sm" href="${esc(fromSession)}">另选一轮</a>`:""}
      ${d.items?.length?`<select class="input" data-rl-open aria-label="本场已保存的练习">
        <option value="">已保存的练习</option>
        ${d.items.map(x=>`<option value="${esc(x.id)}" ${id===x.id?"selected":""}>第 ${x.index+1} 段 · 第 ${x.revision} 版${x.paused?" · 已暂停":""}</option>`).join("")}</select>`:""}
    </header>
    ${empty?`<div class="card pad"><h2>还没有可对照的一轮</h2><p>${esc(d.reason||"需要确认自己的发言，并有下一位说话人回应。")}</p>
       <a href="#/coach/${encodeURIComponent(session)}">去管理复盘核对发言身份</a></div>`:
    `<div class="rl-paper">
      ${step===1?`<div class="rl-first">${list(d.turns,index)}${turn?guess(turn,values):intro()}</div>`:compare(clip,values,step,id,repeated)}
    </div>`}
    <p class="rl-boundary">${ticket?`本轮对照至 ${new Date(expiry).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false})}，请及时保存。`:""}私人练习仅在本机保存，不进员工档案、累计或模型。不评人，不计命中率。</p>
    ${history(d)}`;
    desk.inert=busy;
    touch();
  }

  let serial=0,redirect="",timer;
  const revision=id?{id,revision:d.revision}:{};
  const payload=()=>({...revision,...(Number.isInteger(index)?{index}:{}),...(ticket?{ticket}:{})});
  function hold(message,permanent=true){
    if(permanent){
      stale=message;offline="";
      clip=null;turn=null;unset();clearTimeout(timer);
    }else offline=message;
    warn("");
    output();
  }
  function failure(e,check=false){
    const message=errMessage(e);
    different=e.status===412||message.includes("资料库已切换");
    if(different || [404,409,412].includes(e.status)){
      conflict=different?"":e.data?.existing||id;
      hold(message);
    }else if(check)hold(message,false);
    else warn(message+" 本页输入已保留。");
  }
  async function validate(background=false){
    if(!current()||away||different)return;
    if(redirect){ctx.navigate(redirect,{replace:true});return;}
    if(busy){queued=true;return;}
    if(expired())return hold("本轮对照已过期。请保留本页记录，再重新选择发言。");
    const seq=++serial;
    checking=!background;
    if(checking)output();
    try{
      const r=stale?await request("/api/health?view=version"):await send("validate",payload());
      if(!current()||seq!==serial)return;
      checking=false;
      if(stale && r.workspaceId!==workspaceId){
        different=true;
        return hold("资料库已切换，请刷新页面核对资料库。");
      }
      if(!stale && !r.ok)return hold("无法确认当前原话版本。");
      offline="";
      if(!background){
        const field=editing;
        output();
        if(field && !stale && document.activeElement===document.body){
          const el=q('[name="'+field.name+'"]');
          if(el?.getClientRects().length){
            el.focus({preventScroll:true});
            el.setSelectionRange(field.selectionStart,field.selectionEnd,field.selectionDirection);
          }
        }
      }
    }catch(e){
      if(!current()||seq!==serial)return;
      checking=false;failure(e,true);
    }
  }
  function visible(){
    const next=hidden();
    if(next===away)return;
    away=next;
    ++serial;
    checking=false;
    if(away||different)output();
    else validate();
  }
  async function submit(reveal){
    if(locked() || (reveal?step!==1:step!==3))return;
    if(expired())return hold("本轮对照已过期。请保留本页记录，再重新选择发言。");
    ++serial;
    busy=true;
    desk.inert=true;
    touch();
    warn("");
    try{
      const body={...payload(),fields:copy(values,reveal?predictions:fields)};
      const r=await send(reveal?"reveal":"save",body);
      if(!current())return;
      if(reveal){
        if(!r.ok||!r.ticket||!r.clip?.reply||r.clip.mine?.index!==index||
          r.clip.mine.text!==turn.text||!Number.isFinite(Date.parse(r.expiresAt)))
          return hold("本轮发言已变化，请重新打开。");
        values=copy(body.fields);
        clip=r.clip;repeated=!!r.seen;turn.seen=true;
        ticket=r.ticket;
        expiry=Date.parse(r.expiresAt);
        deadline=performance.now()+Math.max(0,expiry-Date.now());
        timer=setTimeout(()=>hold("本轮对照已过期。请保留本页记录，再重新选择发言。"),Math.max(0,expiry-Date.now()));
        step=2;
        output();
        q("[data-rl-reply]")?.scrollIntoView({block:"nearest"});
      }else{
        if(!r.ok || !r.id || (id && r.id!==id) || r.workspaceId!==workspaceId || r.session?.id!==session ||
           r.index!==index || r.version!==version)return hold("尚未确认这条记录，请核对最新练习。");
        clearTimeout(timer);dirty=false;redirect=open(r.id);
        toastOk("私人练习已保存 · 第 "+r.revision+" 版");
      }
    }catch(e){if(current())failure(e);}
    finally{
      busy=false;
      if(current()){
        desk.inert=false;
        touch();
        if(redirect && !hidden())ctx.navigate(redirect,{replace:true});
        else if(queued){queued=false;validate();}
        else if(step===2&&!locked())q("[data-rl-reflect]")?.focus({preventScroll:true});
      }
    }
  }

  async function choose(next){
    if(dirty && !await discardEdits("回听练习"))return;
    if(!current()||busy||away)return;
    values={...initial};dirty=false;
    clearTimeout(timer);unset();index=d.index;
    if(stale||offline){output();return;}
    if(next?.savedId){ctx.navigate(open(next.savedId));return;}
    ++serial;
    turn=next;index=next?.index??d.index;clip=d.clip;step=id?3:1;
    note=notes.find(k=>values[k])||notes[0];
    warn("");output();
    q('[data-rl-turn][aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
    q("[name=guess]")?.focus({preventScroll:true});
  }
  root.addEventListener("focusin",e=>{editing=e.target.matches("textarea")?e.target:null;});
  root.oninput=e=>{
    const k=e.target.name;
    if(locked() || !(step===1?predictions:step===3?notes:[]).includes(k))return;
    values[k]=e.target.value;
    touch();
  };
  root.onchange=e=>{
    if(!e.target.matches("[data-rl-open]"))return;
    const target=e.target.value;
    e.target.value=id||"";
    if(target && target!==id)ctx.navigate(open(target));
  };
  root.onclick=e=>{
    const b=e.target.closest("button");
    if(!b||b.disabled||busy)return;
    const x=b.dataset;
    if("rlRetry" in x)return validate();
    if("rlDiscard" in x)return choose(null);
    if(locked())return;
    if("rlDraw" in x){
      const available=d.turns.filter(t=>!t.savedId && t.index!==index);
      return choose(available[Math.floor(Math.random()*available.length)]);
    }
    if("rlTurn" in x){
      const next=d.turns.find(t=>t.index===Number(x.rlTurn));
      if(next && next!==turn)return choose(next);
    }
    if("rlReveal" in x)return submit(true);
    if("rlReflect" in x){step=3;output();q("[name=missed]")?.focus();}
    if("rlNote" in x){note=x.rlNote;touch();q("[name="+note+"]").focus();}
    if("rlSave" in x)return submit(false);
  };
  const observer=new MutationObserver(visible);
  observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
  document.addEventListener("visibilitychange",visible,{signal:events.signal});
  window.addEventListener("blur",()=>{blurred=true;visible();},{signal:events.signal});
  window.addEventListener("focus",()=>{
    blurred=false;
    if(away)visible();
    else if(!hidden()&&!busy&&!checking&&!offline)validate(true);
  },{signal:events.signal});
  const periodic=setInterval(()=>{if(!away&&!busy&&!checking&&!offline)validate(true);},30000);
  ctx.protectEdits("回听练习",()=>dirty,()=>busy);
  ctx.onCleanup(()=>{events.abort();observer.disconnect();clearInterval(periodic);clearTimeout(timer);});
  output();
}

export const relistenView={
  title:"先猜，再听",subtitle:"把预期和原话放在一起，给下一次回应留点空间",
  load,render,mount
};
