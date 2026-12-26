import {on} from "./core.js";

const hold="#/prepare?standby=1&privacy=1",key="cdd.screen.covered";
const action="privacy:cover";
const title="画面已遮挡";
let installed=false,active=null;

const remember=on=>{

  try{if(on)sessionStorage.setItem(key,"1");else sessionStorage.removeItem(key);}catch{}
};
function held(){
  try{return sessionStorage.getItem(key)==="1";}catch{return false;}
}
function focusSnapshot(){
  const el=document.activeElement;
  const range=typeof el?.selectionStart==="number"?[el.selectionStart,el.selectionEnd,el.selectionDirection]:null;
  return ()=>{
    if(!el?.isConnected || el.disabled || el.closest("[inert]")){
      document.getElementById("main")?.focus({preventScroll:true});
      return;
    }
    el.focus({preventScroll:true});
    if(range && typeof el.setSelectionRange==="function")el.setSelectionRange(...range);
  };
}
function cover(fresh=false){
  if(active)return;
  const stage=document.querySelector("[data-guide-stage]");

  if(stage)return stage.dispatchEvent(new Event("privacy:pause"));
  const original=fresh?null:{
    url:location.href,state:history.state,title:document.title,focus:focusSnapshot(),
    x:window.scrollX,y:window.scrollY
  };
  const mask=location.origin+location.pathname+hold;
  const dialog=document.createElement("dialog");
  dialog.dataset.privacyCover="";
  dialog.dataset.guideStage="";
  dialog.setAttribute("aria-labelledby","pc-title");
  dialog.setAttribute("aria-describedby","pc-info");
  dialog.innerHTML=`<div class="pc-message">
    <svg aria-hidden="true" viewBox="0 0 80 80" width="74" height="74" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
      <circle cx="40" cy="40" r="39" fill="var(--accent-soft)" stroke="none"/>
      <path d="M18 38Q40 62 62 38M27 45l-5 7m18-2v8m13-13 5 7"/>
    </svg>
    <h1 tabindex="-1" id="pc-title" autofocus>画面已遮挡</h1>
    <p id="pc-info">${fresh?"页面已重新加载。确认后将回到工作台，未保存的编辑可能已丢失。":
      "本页和弹窗已暂时隐藏。请先停止共享，再恢复显示。"}</p>
    <button type="button" class="btn primary" data-privacy-return>我已回到私人环境</button>
    <p>任何人都可以点开。离开电脑时，请锁定系统。</p>
  </div>`;
  active=dialog;
  const btn=dialog.querySelector("button"),heading=dialog.querySelector("h1");
  const events=new AbortController();
  const listen=(el,name,fn)=>el.addEventListener(name,fn,{capture:true,signal:events.signal});
  let switched=false;

  const replace=history.replaceState.bind(history);
  function maskUrl(){
    if(location.href===mask && history.state===null)return;
    try{replace(null,"",mask);}
    catch{heading.textContent="页面已遮挡，地址可能仍可见";}
  }
  const restoreMethods=[];
  function guardHistory(){
    for(const name of ["replaceState","pushState"]){
      const old=Object.getOwnPropertyDescriptor(history,name);
      const quiet=()=>{};
      try{
        Object.defineProperty(history,name,{value:quiet,configurable:true,writable:true});
        restoreMethods.push(()=>{
          if(history[name]!==quiet)return;
          if(old)Object.defineProperty(history,name,old);else delete history[name];
        });
      }catch{   }
    }
  }
  const observer=new MutationObserver(()=>{
    if(document.title!==title)document.title=title;
  });
  function present(){
    if(active!==dialog)return;
    if(!dialog.isConnected)document.body.append(dialog);
    if(!dialog.open){
      try{dialog.showModal();}catch{dialog.setAttribute("open","");}
    }
    heading.focus({preventScroll:true});
  }
  function resume(){
    if(active!==dialog || document.hidden)return;
    try{replace(original?.state??null,"",original?.url||location.pathname+"#/today");}
    catch{heading.textContent="暂时无法恢复。请稍后重试。";return;}
    events.abort();observer.disconnect();
    for(const restore of restoreMethods)restore();
    remember(false);
    active=null;
    document.title=original?.title||"工作台";
    if(dialog.open)dialog.close();
    dialog.remove();
    document.body.classList.remove("pc-covered");
    if(!original){
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      return;
    }

    if(switched)document.dispatchEvent(new Event("visibilitychange"));
    original.focus();
    window.scrollTo(original.x,original.y);
  }
  remember(true);
  document.body.classList.add("pc-covered");

  if(getComputedStyle(document.body).getPropertyValue("--pc-ready").trim()!=="1"){
    const fallback=document.createElement("style");
    fallback.textContent=`body.pc-covered{--pc-ready:1}
      body.pc-covered>:not([data-privacy-cover]){display:none!important}
      html body.pc-covered::before,html body.pc-covered::after{content:none!important}
      @media print{html body.pc-covered>[data-privacy-cover]{display:none!important}}`;
    document.head.append(fallback);
  }
  window.getSelection()?.removeAllRanges();
  maskUrl();guardHistory();
  document.title=title;
  observer.observe(document.head,{subtree:true,childList:true,characterData:true});
  listen(dialog,"cancel",e=>e.preventDefault());
  listen(dialog,"close",present);
  listen(btn,"click",resume);
  listen(document,"visibilitychange",()=>{switched=true;});
  for(const name of ["popstate","hashchange"])listen(window,name,e=>{
    e.stopImmediatePropagation();maskUrl();
  });
  for(const name of ["pageshow","beforeprint"])listen(window,name,maskUrl);
  for(const name of ["copy","cut","paste","dragover","drop","contextmenu"])listen(window,name,e=>{
    e.preventDefault();e.stopImmediatePropagation();
  });
  present();
}
function shortcut(e){
  return (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey &&
    (e.code==="Period" || [".",">","。"].includes(e.key));
}
function keys(e){
  if(shortcut(e)){
    e.preventDefault();e.stopImmediatePropagation();
    if(!e.repeat)cover();
    return;
  }
  if(!active)return;
  e.stopImmediatePropagation();
  if(e.key==="Tab"){
    e.preventDefault();
    active.querySelector("button").focus();
  }else if(e.key==="Escape" || (e.ctrlKey||e.metaKey) && ["p","k","s","r","c","x","v"].includes(e.key.toLowerCase()) ||
          ["Enter"," "].includes(e.key)&&(e.repeat||e.target!==active.querySelector("button"))){
    e.preventDefault();
  }
}
export function installPrivacyCover(){
  if(installed)return;
  installed=true;
  const label="遮挡画面 · "+(/Mac/.test(navigator.platform)?"⌘ ⇧ .":"Ctrl + Shift + .");
  const floating=document.createElement("button");
  floating.className="btn pc-floating";
  floating.type="button";floating.dataset.action=action;floating.textContent="遮挡画面";
  document.body.append(floating);
  const selector='[data-action="'+action+'"]';
  for(const b of document.querySelectorAll(selector)){
    b.title=label;
    b.setAttribute("aria-keyshortcuts","Control+Shift+. Meta+Shift+.");
  }

  window.addEventListener("mousedown",e=>{if(e.target.closest?.(selector))e.preventDefault();},true);
  window.addEventListener("keydown",keys,true);
  on(action,()=>cover());
  if(location.hash===hold || held())cover(true);
  window.addEventListener("pageshow",e=>{if(e.persisted && held())cover();});
}
