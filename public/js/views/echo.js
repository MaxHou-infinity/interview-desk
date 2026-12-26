import {api,esc,state,errMessage,confirmDialog,toastOk} from "../core.js";

const url="/api/echo";
const go=query=>"#/echo?"+new URLSearchParams(query);
const saved=(id,space)=>go({id,space});
export const echoHref=(session,turn,version)=>go({session,turn,version,space:state.workspaceId});
const names={heard:"我听到的",reading:"我的解释",neutral:"准备怎样复述",said:"我实际怎么说",reply:"对方怎么回应",next:"下次换个做法",tried:"试过后的观察"};
const hints={
  heard:"只记对方说过的事。没听清的地方可以留空。",
  reading:"我猜它意味着什么？还可能有别的解释吗？",
  neutral:"用自己的话复述一件事，再请对方补充或纠正。",
  said:"尽量保留当时的说法，别把准备稿当成说过的话。",
  reply:"对方补充或改正了什么？没有回应就留空。",
  next:"下次遇到什么情境，我会先说哪一句，或做什么不同的动作？",
  tried:"在哪一次面谈换了做法？对方多了什么表达或选择的空间？"
};
const prompts=["听到不同意见时，先等对方说完，再问我漏掉了什么。","提建议前，先问对方想听建议还是一起梳理。","准备下结论时，先复述一件事，邀请对方纠正。"];
const keys=Object.keys(names);
const format=s=>new Date(s).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
const query=ctx=>url+"?"+new URLSearchParams(ctx.query);
const read=ctx=>api(query(ctx),{signal:AbortSignal.timeout(12000),cache:"no-store"});

function archive(d){
  if(!d.versions.length)return "";
  return `<section class="card ec-history"><h3>我的修改记录</h3>
    <p>每次保存保留一版，较早的理解只供回看。</p>
    ${d.versions.map(({revision,edited,fields},i)=>{
      const prior=d.versions[i+1]?.fields||{};
      const changed=keys.filter(k=>fields[k]!== (prior[k]||""));
      return `<details><summary>第 ${revision} 版　${format(edited)}<small>${changed.map(k=>names[k]).join("、")}</small></summary>
        <dl>${keys.filter(k=>fields[k]||prior[k]).map(k=>`<dt>${names[k]}</dt><dd>${esc(fields[k]||"本版已留空")}</dd>`).join("")}</dl></details>`;
    }).join("")}</section>`;
}
function sourceCard(d){
  if(!d.clip)return "";
  const {mine,reply,date}=d.clip;
  return `<section class="card ec-origin" data-ec-source>
     <header><b>${esc(date)} · 这轮对话</b><a href="#/coach/${encodeURIComponent(d.source.id)}">回看本场</a></header>
     ${[[mine,"我说"],[reply,"紧接着"]].map(([t,name])=>`<div><strong>${name}　${esc(t.timecode||"第 "+(t.index+1)+" 段")}</strong>
       <blockquote>${esc(t.text)}</blockquote></div>`).join("")}
     <p>相邻发言只供对照，不能推断对方接受了哪种理解。</p></section>`;
}
function editor(d){
  if(d.paused)return `<div class="banner warn" data-ec-paused>${esc(d.reason)}</div>${archive(d)}`;
  const row=d.versions[0],v=row?.fields||{};
  const input=(key,rows=2)=>`<textarea name="${key}" class="textarea" rows="${rows}" aria-label="${names[key]}" maxlength="1200" autocomplete="off" spellcheck="false" placeholder="${hints[key]}">${esc(v[key]||"")}</textarea>`;
  const compare=d.source?"#/practice?"+new URLSearchParams({session:d.source.id,turn:d.source.index,version:d.source.version,space:d.workspaceId}):"#/practice";
  return `<form class="card ec-form" autocomplete="off">
     <section><h3>把听到的和想到的分开</h3>
       <div class="ec-two">
         <label>我听到的${input("heard",3)}</label><label>我的解释 <small>只是假设</small>${input("reading",3)}</label>
       </div>
       <div class="ec-line"><b>准备怎样复述？</b><button class="btn sm ghost" data-ec-compose type="button">用听记起草</button></div>
       ${input("neutral")}
       <p>只用听记起草，请检查是否夹带了解释。允许对方纠正或暂不回答。</p>
     </section>
     <details class="ec-actual" ${v.said||v.reply?"open":""}><summary>记下实际核对的这一轮 <small>没有交流就留空</small></summary>
       <p>回应只记录对方当时怎么表达，不能核实事件。改准备稿不会改动这轮记录。</p>
       <div class="ec-line"><b>我实际怎么说？</b><button type="button" class="btn sm ghost" data-ec-used>我当时用了准备稿</button></div>
       ${input("said")}
       <label>对方怎么回应？${input("reply")}</label>
       <label data-ec-attest hidden><input type="checkbox" name="actual"> 我已核对这是实际说法和回应，没有把沉默当成同意。</label>
     </details>
     <section><h3>我准备怎么改变？</h3>
       ${input("next")}
       <div class="ec-prompts">${["先听完","给选择","请纠正"].map((name,i)=>`<button type="button" class="btn sm ghost" data-ec-example="${i}" title="${prompts[i]}">＋ ${name}</button>`).join("")}</div>
       ${v.next?`<div class="ec-checkback">
         <div data-ec-try>
           <div class="ec-line"><b>试过后，回来看看</b>
            <a href="${esc(compare)}" target="_blank" rel="noopener noreferrer" data-ec-compare>跨场复测 ↗</a></div>
           ${input("tried")}
           <p>${d.source?"另开页面定位本轮，选择日期更晚的一场。":"可另选两场访谈对照自己的做法。"}不会带入这里的手记。</p>
         </div>
         <p data-ec-next hidden>保存新做法后，原先的观察保留在原版本。</p>
       </div>`:""}
     </section>
     <footer><div><span data-ec-notice role="status">${row?"第 "+row.revision+" 版 · "+format(row.edited):"只写一句也可以。保存后可接着补充。"}</span>
       <small>只存本机私人记录，不进入员工资料、累计或模型。</small></div>
       <button type="submit" class="btn primary" disabled data-ec-save>保存这一版</button>
     </footer>
   </form>${archive(d)}`;
}
function render(ctx,d){
  if(!d.ok)return `<div class="echo card pad"><p>${esc(d.message)}</p><a href="#/echo">回到私人练习</a></div>`;
  return `<div class="echo">
    <header><a href="#/coach">← 管理复盘</a>
      <span>只练习我如何理解和回应，不评价对方。</span>
      <select class="input" data-ec-open aria-label="回看私人练习" ${!d.items.length?"disabled":""}>
       <option value="">回看已存练习</option>
       ${d.items.map(x=>`<option value="${esc(x.id)}" ${x.id===d.id?"selected":""}>${format(x.edited)} · ${esc(x.next|| (x.anchored?"对话练习":"独立手记"))}</option>`).join("")}
      </select>
      <button type="button" class="btn sm" data-ec-new>新建独立手记</button>
    </header>
    <div role="alert" class="banner warn" hidden data-ec-guard></div>
    <div class="ec-layout">
      <div class="ec-main">${editor(d)}</div>
      <aside>${sourceCard(d)}
        <div class="ec-guide"><h3>再听一次</h3>
          <p>对方亲口说过在意什么？哪些感受或原因只是我的推测？</p>
          <p>如果对方不同意我的理解，我愿意改掉哪个问法或动作？</p>
          <p>每次保存会保留旧版。请只写必要细节，不记录无关隐私。</p>
        </div>
      </aside>
    </div>
  </div>`;
}
function mount(ctx,main,d){
  if(!d.ok)return;
  const root=main.querySelector(".echo"),q=s=>root.querySelector(s);
  const initial=d.versions[0],v=initial?.fields||{};
  const form=q("form"),pick=q("[data-ec-open]"),guard=q("[data-ec-guard]");
  const revision=initial?.revision||0,id=d.id||crypto.randomUUID(),anchor=location.href;
  let dirty=false,saving=false,stale=false,checking=false,token=0;
  const current=()=>root.isConnected && location.href===anchor;
  const canLeave=()=>!saving&&current();
  pick.onchange=async()=>{
    const to=pick.value;pick.value=d.id||"";
    if(to!==d.id && canLeave())ctx.navigate(to?saved(to,d.workspaceId):"#/echo");
  };
  q("[data-ec-new]").onclick=async()=>{if(canLeave())ctx.navigate("#/echo");};
  for(const link of root.querySelectorAll("a:not([target])"))link.onclick=async e=>{
    if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    if(canLeave())ctx.navigate(link.hash);
  };
  if(!form)return;
  const field=k=>form.elements.namedItem(k);
  const label=q("[data-ec-notice]"),save=q("[data-ec-save]"),initialStatus=label.textContent;
  const values=()=>Object.fromEntries(keys.map(k=>[k,field(k)?.value.trim()||""]));
  function review(){
    const value=values();
    const newPlan=v.next&&v.next!==value.next;
    if(newPlan && value.tried===v.tried)value.tried="";
    const changedReply=value.reply && (value.said!==v.said || value.reply!==v.reply);
    const missing=value.reply&&!value.said;
    const unresolved=changedReply&&!field("actual").checked;
    dirty=keys.some(k=>value[k]!== (v[k]||""));
    if(q("[data-ec-try]")){
      q("[data-ec-try]").hidden=!!newPlan;
      q("[data-ec-next]").hidden=!newPlan;

      field("next").readOnly=field("tried").value.trim()!==v.tried&&!!value.tried;
      if(field("next").readOnly && newPlan)field("next").readOnly=false;
    }
    q("[data-ec-compose]").disabled=stale||!value.heard;
    q("[data-ec-used]").disabled=stale||!value.neutral;
    for(const b of root.querySelectorAll("[data-ec-example]"))b.disabled=stale||field("next").readOnly;
    q("[data-ec-attest]").hidden=!changedReply;
    const invalid=missing?"先写下当时实际怎么说。":unresolved?"请先核对实际说法和回应。":
      !Object.values(value).some(Boolean)?"至少留下一句自己想练的内容。":"";
    save.disabled=!!invalid || !dirty || stale || checking || saving;
    label.textContent=saving?"正在保存…":stale?"保留手上的文字，核对后再继续。":checking?"正在核对最新版本…":
      !dirty?initialStatus:invalid|| (field("next").readOnly?"先保存这次观察，再修改做法。":"修改未保存");
    return value;
  }
  async function fill(k,text){
    const dest=field(k);
    if(dest.readOnly)return;
    if(dest.value.trim() && !await confirmDialog({title:"替换这栏文字？",message:"只改这一栏，其他手记不变。",confirmText:"替换"}))return;
    if(!current()||stale||saving)return;
    dest.value=text;
    dest.dispatchEvent(new Event("input",{bubbles:true}));dest.focus();
  }
  q("[data-ec-compose]").onclick=()=>{
    const heard=field("heard").value.trim();
    const text="我想核对一下自己听到的。"+heard+(/[。！？!?]$/.test(heard)?"":"。")+"哪里需要我再听一听或改一改？";
    if(text.length>1200){label.textContent="听记较长，请挑一个细节手写复述。";return;}
    fill("neutral",text);
  };
  q("[data-ec-used]").onclick=()=>fill("said",field("neutral").value.trim());
  for(const b of root.querySelectorAll("[data-ec-example]"))b.onclick=()=>fill("next",prompts[b.dataset.ecExample]);
  form.oninput=e=>{
    if(["said","reply"].includes(e.target.name))field("actual").checked=false;
    review();
  };
  function cover(hidden){
    for(const el of root.querySelectorAll("[data-ec-source],[data-ec-compare]"))el.hidden=hidden;
  }
  function pause(message,locked){
    stale=locked;
    guard.hidden=false;guard.textContent=message+" ";
    const el=document.createElement(locked?"a":"button");
    if(locked){
      el.href=anchor;el.textContent="另开最新记录";el.target="_blank";el.rel="noopener noreferrer";
    }else{
      el.className="btn sm";el.textContent="重试";el.onclick=verify;
    }
    guard.append(el);
    cover(true);
    if(locked)form.querySelectorAll("input,textarea,button").forEach(b=>b.disabled=true);
  }
  async function verify(){
    if(!current()||saving||stale||document.hidden)return;
    const seq=++token;
    checking=true;cover(true);review();
    try{
      const fresh=await read(ctx);
      if(seq!==token||!current())return;
      if(!fresh.ok||fresh.workspaceId!==d.workspaceId||fresh.paused||fresh.id!==d.id||
        (fresh.versions[0]?.revision||0)!==revision || fresh.source?.version!==d.source?.version){
        pause("原话、身份或练习已变化。原话已隐藏，当前编辑暂停。",true);
      }else{
        guard.hidden=true;cover(false);
      }
      checking=false;
    }catch(e){
      if(seq!==token||!current())return;
      pause(errMessage(e),[404,409,412].includes(e.status));
    }finally{if(seq===token)review();}
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    const fields=review();
    if(!current()||save.disabled)return;
    saving=true;form.inert=true;review();
    try{
      const data=await api(url,{method:"POST",signal:AbortSignal.timeout(15000),
        body:JSON.stringify({id,revision,fields,source:d.source,workspaceId:d.workspaceId,actual:field("actual").checked})});
      if(!current())return;
      dirty=false;saving=false;
      toastOk("已保存第 "+data.versions[0].revision+" 版");
      ctx.navigate(saved(id,d.workspaceId),{replace:true});
    }catch(e){
      if(!current())return;
      if([404,409,412].includes(e.status))pause(errMessage(e),true);
      else{guard.hidden=false;guard.textContent="尚未确认保存。"+errMessage(e)+" 请保留输入后重试。";}
    }finally{saving=false;form.inert=false;review();}
  };
  const events=new AbortController(),listen=(target,event,fn)=>target.addEventListener(event,fn,{signal:events.signal});
  ctx.protectEdits("复述练习",()=>dirty,()=>saving);
  listen(window,"focus",verify);
  listen(document,"visibilitychange",()=>{
    if(!document.hidden)return verify();
    if(!saving){token++;checking=true;cover(true);review();}
  });
  ctx.onCleanup(()=>{events.abort();token++;});
  review();
}
export const echoView={
  title:"复述与纠偏",subtitle:"给对方纠正我的机会，也给自己一个新的做法",
  async load(ctx){try{return await read(ctx);}catch(e){return {ok:false,message:errMessage(e)};}},
  render,mount
};
