const title="访谈资料";
let pending=null;

function restore(){
  if(!pending)return;
  const saved=pending;
  pending=null;
  clearTimeout(saved.timer);
  if(document.title===title && location.href===saved.url)document.title=saved.title;
}
function guard(){
  if(!document.body)return;

  if(getComputedStyle(document.documentElement).getPropertyValue("--print-privacy-ready").trim()!=="1"){
    const fallback=document.createElement("style");
    fallback.textContent="@page{margin:0}@media print{html body,html body > *{display:none!important}}";
    document.head.append(fallback);
  }
  if(pending || document.querySelector("[data-guide-stage],[data-sheet-print],.discussion.printing,.guide-print-approved"))return;
  pending={url:location.href,title:document.title};
  document.title=title;

  pending.timer=setTimeout(function check(){
    if(!matchMedia("print").matches)restore();
    else pending.timer=setTimeout(check,1000);
  },1000);
}
window.addEventListener("beforeprint",guard,true);
for(const name of ["afterprint","pageshow","pointerdown","keydown","click","popstate","hashchange"])
  window.addEventListener(name,restore,true);
