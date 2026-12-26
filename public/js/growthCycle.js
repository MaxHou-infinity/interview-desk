import {get,post,icon,esc,openModal,toastOk,errMessage} from "./core.js";
import {lens} from "./views/coach.js";

const choices={keep:"保留这个动作",change:"换个做法",unsure:"还需要观察"};
const examples={
  one:["想一口气问完几个原因时","只问最近一次发生了什么，听完例子再提第二个问题。"],
  space:["我想直接给建议时","先请对方讲一个可选做法，再问是否需要听我的建议。"],
  follow:["对方刚说完困难，我准备换话题时","先接住对方用过的一个词，问一次具体的经历。"]
};
const day=(s,today)=>s.slice(0,4)===today.slice(0,4)?s.slice(5).replace("-","/"):s;
const span=a=>a.start+" 至 "+a.end;
const series=(a,d)=>"#/growth?"+new URLSearchParams({lens:a.lens,start:a.start,end:[a.end,d.today,a.closed||d.today].sort()[0]});
const note=(label,value)=>`<div class="gc-pair"><span>${label}</span><p>${esc(value)}</p></div>`;
const input=(name,label,placeholder)=>`<label>${label}
  <textarea name="${name}" rows="2" maxlength="240" placeholder="${placeholder}"></textarea></label>`;
const url="/api/growth-cycle";
const currentLens=root=>root.querySelector("[data-growth-lens][aria-pressed=true]")?.dataset.growthLens||"one";
const header=a=>`<b>${esc(lens[a.lens].title)}</b> <span>${esc(span(a))}</span>`;
function card(d){
  const a=d.active;
  return `<section class="gc-bar" aria-label="我的练习周期">
    <div>${icon("target",18)}<div>${a?`<b>${esc(lens[a.lens].title)}</b>
      <span>${esc(a.end<=d.today?"已到回看日":day(a.end,d.today)+" 回看")} · 私人练习</span>`:
      "<b>下一场，只改一个动作</b><span>选一个会反复遇到的情境，到期提醒自己回看。</span>"}</div></div>
    <div>${d.previous?`<button class="btn sm ghost" type="button" data-gc-log>历次自评 · ${d.previous}</button>`:""}
    ${a&&a.start<=d.today?`<a class="btn sm" data-gc-window href="${esc(series(a,d))}">只看这段时间</a>`:""}
    <button type="button" class="btn sm" data-gc-edit>${a?"看计划与自评":"开始练习周期"}</button></div>
  </section>`;
}
function controls(d,l){
  const a=d.active;
  return `<form class="gc-form" autocomplete="off">
    ${a?`<div class="gc-plan">${header(a)}${note("每当",a.trigger)}${note("我会",a.move)}</div>
      <p>${a.end>d.today?"还未到回看日，也可以提前结束。":""}写下自己做了什么。场次变化、问题难度和转写质量也可能影响图表。</p>
      ${input("observed","我的实际做法","回想一个具体时刻。我等对方说完了吗？")}
      ${input("exception","例外或限制","在哪一场没有这样做，或有哪些信息还缺失？")}
      <label>下一步<select name="choice">${["unsure","keep","change"].map(k=>`<option value="${k}">${choices[k]}</option>`).join("")}</select></label>`:
      `<div class="gc-row"><label>练习方向<select name="lens">${Object.entries(lens).map(([k,m])=>
        `<option value="${k}"${l===k?" selected":""}>${esc(m.title)}</option>`).join("")}</select></label>
      <label>从今天起<select name="days"><option value="7">7 天</option><option value="14" selected>14 天</option><option value="28">28 天</option></select></label></div>
      <button class="btn xs" type="button" data-gc-example>用一个例子起步</button>
      ${input("trigger","每当遇到什么情境","描述一个自己能觉察到的时刻。")}
      ${input("move","我会先做什么","写一个能在原话里找到的动作。")}
      <p>到期时在今日和我的一周提醒。记录你自己的动作，避免写下姓名和访谈原话。</p>`}
    <p>仅保存在本机个人复盘中。不进入员工资料、模型或累计。保存后保留当时记录。</p>
    <div role="status" data-gc-status></div>
    <div class="gc-buttons"><button type="button" class="btn" data-gc-cancel>取消</button>
      <button class="btn primary" type="submit">${a?"保存自评并结束":"保存练习"}</button></div>
  </form>`;
}
function historyRow(a,d){
  return `<details><summary>${esc(a.closed)} · ${esc(lens[a.lens].title)} · ${choices[a.choice]}</summary>
    <small>计划期间　${esc(span(a))}</small>
    ${note("每当",a.trigger)}${note("我会",a.move)}${note("实际",a.observed)}${note("限制",a.exception||"未记录")}
    ${a.start<=d.today?`<a href="${esc(series(a,d))}">重看这段日期的现有场次 →</a>`:""}</details>`;
}
export function mountCycle(ctx,root,d){
  const host=root.querySelector("[data-growth-cycle]");
  let cycle=d.cycle,layer;
  const render=()=>{host.innerHTML=card(cycle);};
  function box(title,body,opener){
    const app=document.getElementById("app"),inert=app.inert;
    const listeners=new AbortController();
    let done=false;
    const current=openModal({title,body,closable:false,onClose(){
      if(done)return;
      done=true;listeners.abort();app.inert=inert;
      if(layer===current)layer=null;
      if(opener?.isConnected)opener.focus();
      else host.querySelector("button[data-gc-edit]")?.focus();
    }});
    layer=current;app.inert=true;
    const q=s=>current.body.querySelector(s);
    const listen=(el,k,f)=>el.addEventListener(k,f,{signal:listeners.signal});
    const modal=current.el.querySelector(".modal");
    modal.setAttribute("aria-label",title);
    listen(modal,"keydown",e=>{
      if(e.isComposing)return;
      if(e.key==="Escape"){e.preventDefault();q("[data-gc-cancel]")?.click();}
      if(e.key!=="Tab")return;
      const tabs=[...modal.querySelectorAll("summary,a,select,textarea,button:not(:disabled)")];
      if(e.shiftKey&&e.target===tabs[0]||!e.shiftKey&&e.target===tabs.at(-1)){
        e.preventDefault();(e.shiftKey?tabs.at(-1):tabs[0]).focus();
      }
    });
    modal.querySelector("select,textarea,button")?.focus();
    return {q,listen,current};
  }
  function history(opener){
    const {current,q}=box("历次自评",`<div class="gc-log"><p>这里只保留当时的个人自评。按日期重新查看时，场次会按当前资料重新筛选。</p>
      <div data-gc-rows></div><p role="status"></p><div class="gc-buttons">
      <button type="button" class="btn" data-gc-more>再看十条</button>
      <button type="button" class="btn primary" data-gc-cancel>关闭</button></div></div>`,opener);
    const more=q("[data-gc-more]"),status=q('[role="status"]');
    q("[data-gc-cancel]").onclick=()=>current.close();
    q("[data-gc-cancel]").focus();
    current.body.onclick=e=>{if(e.target.closest("a"))current.close();};
    let before=0;
    more.onclick=async()=>{
      more.disabled=true;
      try{
        const page=await get(url+"?"+new URLSearchParams({workspaceId:cycle.workspaceId,revision:cycle.revision,before}));
        if(current!==layer||!host.isConnected)return;
        q("[data-gc-rows]").insertAdjacentHTML("beforeend",page.history.map(a=>historyRow(a,cycle)).join(""));
        before=page.before;
        if(!before)more.remove();else more.disabled=false;
      }catch(e){status.textContent=errMessage(e);more.disabled=false;}
    };
    more.click();
  }
  async function edit(opener){
    let a=cycle.active;
    if(a){
      const expected=cycle;
      opener.disabled=true;
      try{
        const fresh=await get(url+"?"+new URLSearchParams({workspaceId:cycle.workspaceId,revision:cycle.revision,active:a.id}));
        if(!host.isConnected||expected!==cycle||layer||document.hidden||document.querySelector("[data-guide-stage]"))return;
        if(fresh.workspaceId!==expected.workspaceId||fresh.active?.id!==a.id||fresh.today!==expected.today)
          throw Error("请刷新练习周期后继续。");
        a=fresh.active;
      }catch(error){
        if(host.isConnected){
          const alert=host.querySelector('[role="alert"]')||host.appendChild(document.createElement("p"));
          alert.setAttribute("role","alert");alert.textContent=errMessage(error);
        }
        return;
      }finally{opener.disabled=false;}
    }
    const {current,q,listen}=box(a?"回看这次练习":"计划一次练习",controls({...cycle,active:a},currentLens(root)),opener);
    const form=q("form"),cancel=q("[data-gc-cancel]"),save=q("[type=submit]"),notice=q("[data-gc-status]");
    const fields=()=>Object.fromEntries(new FormData(form));
    const initial=JSON.stringify(fields());
    const dirty=()=>JSON.stringify(fields())!==initial;
    let discard=false,busy=false;
    function touched(){
      cancel.textContent="取消";discard=false;notice.textContent="";
      const v=fields();
      save.disabled=a?!v.observed.trim()||(v.choice!=="unsure"&&!v.exception.trim()):!v.trigger.trim()||!v.move.trim();
      if(!a)q("[data-gc-example]").disabled=!!(v.trigger||v.move);
      if(a&&v.choice!=="unsure"&&!v.exception.trim())notice.textContent="请补充一个例外或观察限制。";
    }
    if(!a)q("[data-gc-example]").onclick=()=>{
      const [trigger,move]=examples[fields().lens];
      form.elements.trigger.value=trigger;form.elements.move.value=move;touched();form.elements.trigger.focus();
    };
    form.oninput=touched;
    cancel.onclick=()=>{
      if(busy)return;
      if(dirty()&&!discard){
        discard=true;notice.textContent="还没有保存。再次点击才会放弃修改。";cancel.textContent="放弃修改";return;
      }
      current.close();
    };
    listen(window,"beforeunload",e=>{if(busy||dirty()){e.preventDefault();e.returnValue="";}});
    form.onsubmit=async e=>{
      e.preventDefault();
      if(busy||save.disabled||current!==layer||!host.isConnected)return;
      const v=fields();
      const changes=a?{op:"reflect",id:a.id,...v}:{op:"start",...v,days:Number(v.days)};
      busy=true;
      for(const input of form.elements)input.disabled=true;
      notice.textContent="正在保存…";
      try{
        const {workspaceId,today,revision}=cycle;
        const fresh=await post(url,{workspaceId,today,revision,...changes});
        if(current!==layer||!host.isConnected)return;
        cycle=fresh;render();current.close();
        toastOk(a?"已保存个人自评。":"已开始练习，到期会提醒。");
      }catch(error){
        for(const input of form.elements)input.disabled=false;
        busy=false;touched();notice.textContent=errMessage(error);
      }
    };
    touched();
  }
  host.onclick=e=>{
    if(layer)return;
    const b=e.target.closest("button");
    if(b?.hasAttribute("data-gc-edit"))edit(b);
    if(b?.hasAttribute("data-gc-log"))history(b);
  };
  ctx.onCleanup(()=>layer?.close());
  render();
}
