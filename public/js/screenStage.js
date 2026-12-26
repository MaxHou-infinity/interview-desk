const layouts={
  round:{title:"面谈",prefix:"rg",first:-1,resume:"继续面谈",back:"回到收尾",invalid:"暂时无法核对本次问题。"},
  brief:{title:"业务讨论",prefix:"bs",first:0,resume:"继续展示",back:"回到讨论稿",invalid:"暂时无法核对这份讨论稿。"}
};

export function openScreenStage({kind,validate,onReturn,show,action,keys,interval=0,expiresAt,deadline}){
  if(document.querySelector("[data-guide-stage]"))return false;
  const {title,prefix,first,resume,back,invalid}=layouts[kind];
  const original={url:location.href,title:document.title,state:history.state,y:window.scrollY,focus:document.activeElement};
  const stage=document.createElement("section");
  stage.dataset.guideStage="";
  stage.dataset[kind+"Stage"]="";
  stage.setAttribute("role","dialog");
  stage.setAttribute("aria-label",title);
  stage.setAttribute("aria-modal","true");
  const app=document.getElementById("app"),inert=app?.inert;
  const mask=location.pathname+"#/prepare?standby=1";
  function protect(){
    history.replaceState({guideReturn:"#/studies"},"",mask);
    document.title=title;
  }
  document.body.append(stage);
  document.body.classList.add("guide-projecting","screen-running");
  function remove(){
    stage.remove();
    document.body.classList.remove("guide-projecting","screen-running");
    if(app)app.inert=inert;
  }
  const css=getComputedStyle(stage);
  if(!app || app.getClientRects().length || css.getPropertyValue("--screen-active").trim()!=="1" ||
      css.getPropertyValue("--"+prefix+"-active").trim()!=="1"){
    remove();return false;
  }
  try{protect();}catch{remove();return false;}
  app.inert=true;
  window.getSelection()?.removeAllRanges();
  const masked=location.href,events=new AbortController();
  const listen=(el,event,fn)=>el.addEventListener(event,fn,{capture:true,signal:events.signal});
  const observer=new MutationObserver(()=>{if(document.title!==title)document.title=title;});
  observer.observe(document.querySelector("title"),{childList:true,subtree:true,characterData:true});

  let page=first,mode="ready",epoch=0,monitor,expiry,cleanup;
  const remaining=()=>Math.min((expiresAt??Infinity)-Date.now(),(deadline??Infinity)-performance.now());
  const ctx={stage,paint,visit,end:()=>cover("end"),get page(){return page;}};
  function paint(html,heading){
    cleanup?.();cleanup=null;
    stage.removeAttribute("aria-busy");
    stage.innerHTML=html;
    const h=stage.querySelector("h1");
    h.textContent=heading;
    h.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  function cover(state="pause"){
    if(mode==="invalid" || !stage.isConnected)return;
    ++epoch;mode=state;clearTimeout(monitor);
    const failed=state==="invalid",ending=state==="end";
    paint(`<div class="rg-cover">
      <h1 tabindex="-1"></h1>
      <p>${failed?invalid:""}请先停止屏幕共享，再返回工作页。</p>
      <div class="rg-actions">
        ${failed?"":`<button type="button" class="btn primary" data-${prefix}="resume">${ending?back:resume}</button>`}
        <button type="button" class="btn" data-${prefix}="leave">已停止共享，返回工作页</button>
      </div></div>`,ending?"展示已结束":failed?"展示已停止":"画面已遮挡");
  }
  const pause=()=>{if(mode==="show" || mode==="checking")cover();};
  async function check(id){
    let timeout,ok=false;
    try{
      ok=validate===undefined || await Promise.race([
        validate(),new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),12000);})
      ]);
    }catch{   }
    finally{clearTimeout(timeout);}
    if(epoch!==id || !stage.isConnected)return false;
    if(ok!==true || location.href!==masked || remaining()<=0){cover("invalid");return false;}
    if(document.hidden){cover();return false;}
    return true;
  }
  function watch(id){
    if(!interval)return;
    const due=Date.now()+interval;
    monitor=setTimeout(async()=>{
      if(epoch!==id)return;

      if(Math.abs(Date.now()-due)>interval || document.hidden)return pause();
      if(await check(id) && epoch===id)watch(id);
    },interval);
  }
  async function visit(next){
    const id=++epoch;
    clearTimeout(monitor);
    mode="checking";
    stage.setAttribute("aria-busy","true");
    for(const b of stage.querySelectorAll("button"))b.disabled=b.dataset[prefix]!=="pause";
    const wait=setTimeout(()=>{
      if(epoch===id)paint(`<div class="rg-cover"><h1 tabindex="-1"></h1><button type="button" class="btn" data-${prefix}="pause">暂停</button></div>`,"准备中…");
    },180);
    try{
      if(!await check(id) || id!==epoch)return;
      page=next;mode="show";cleanup=show(ctx);
      watch(id);
    }catch{if(epoch===id)cover("invalid");}
    finally{clearTimeout(wait);}
  }
  function leave(){
    if(!stage.isConnected)return;
    try{history.replaceState(original.state,"",original.url);}
    catch{return cover("invalid");}
    ++epoch;clearTimeout(monitor);clearTimeout(expiry);events.abort();observer.disconnect();cleanup?.();remove();
    document.title=original.title;
    if(original.focus?.isConnected)original.focus.focus({preventScroll:true});
    window.scrollTo(0,original.y);
    onReturn?.();
  }
  function act(key){
    if(key==="pause")return pause();
    if(["pause","end","invalid"].includes(mode)){
      if(key==="leave")return leave();
      if(key==="resume" && mode!=="invalid")return visit(page);
      return;
    }
    if(remaining()<=0)return cover("invalid");
    if(mode==="show")action(key,ctx);
  }
  stage.onclick=e=>{
    const b=e.target.closest("[data-"+prefix+"]");
    if(b && !b.disabled && e.detail<=1)act(b.dataset[prefix]);
  };
  listen(window,"keydown",e=>{
    e.stopImmediatePropagation();
    if(e.isComposing)return;
    if(e.metaKey || e.ctrlKey || e.altKey){
      if((e.metaKey || e.ctrlKey) && ["p","k","s"].includes(e.key.toLowerCase()))e.preventDefault();
      return;
    }
    if(e.key==="Tab"){
      const targets=[...stage.querySelectorAll("button:enabled,[tabindex='0']")];
      const index=targets.indexOf(document.activeElement);
      if(index<0 || (e.shiftKey?index===0:index===targets.length-1)){
        e.preventDefault();
        targets.at(e.shiftKey?-1:0)?.focus();
      }
      return;
    }
    if(e.key===" " && e.target.tagName==="BUTTON")return;
    const key=e.key==="Escape"?"pause":keys[e.key];
    if(key){e.preventDefault();if(!e.repeat || key.startsWith("scroll"))act(key);}
  });
  listen(stage,"privacy:pause",pause);
  listen(window,"blur",e=>{if(e.target===window)pause();});
  for(const name of ["beforeprint","pagehide"])listen(window,name,pause);
  listen(document,"visibilitychange",()=>{if(document.hidden)pause();});
  for(const name of ["popstate","hashchange"])listen(window,name,e=>{
    e.stopImmediatePropagation();pause();
    if(location.href!==masked)try{protect();}catch{cover("invalid");}
  });
  for(const name of ["dragover","drop","paste","copy","cut"])listen(window,name,e=>{e.stopImmediatePropagation();e.preventDefault();});

  const ms=remaining();
  if(ms<=0)cover("invalid");
  else{
    if(Number.isFinite(ms))expiry=setTimeout(()=>cover("invalid"),Math.ceil(ms));
    visit(page);
  }
  return true;
}
