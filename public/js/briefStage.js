import {openScreenStage} from "./screenStage.js";

const words=s=>typeof s==="string" && s.trim().length;
const fmt=n=>String(n).padStart(2,"0");

export function openBriefStage({sections,validate,onReturn,expiresAt,deadline}={}){
  if([expiresAt,deadline].some(d=>d!==undefined && !Number.isFinite(d)))return false;
  if(typeof validate!=="function" || !Array.isArray(sections) || !sections.length ||
     Array.from(sections).some(s=>!words(s?.label) || !words(s.text)))return false;
  const pages=sections.map(({label,text})=>({label,text}));
  const same=()=>pages.length===sections.length && pages.every((p,i)=>
    p.label===sections[i]?.label && p.text===sections[i]?.text);
  const current=async()=>same() && await validate()===true && same();
  const positions=pages.map(()=>0);

  function show({stage,paint,page}){
    const total=pages.length,last=page===total-1;
    const sheet=pages[page];
    paint(`<div class="bs-screen">
      <header>
        <strong>讨论</strong>
        <span class="bs-scope">供讨论，影响与建议仍需核对</span>
        <button type="button" class="btn" data-bs="pause" aria-keyshortcuts="Escape">遮挡画面 <kbd>Esc</kbd></button>
      </header>
      <article class="bs-reader" tabindex="0" aria-labelledby="bs-heading">
        <div class="bs-sheet">
          <div class="bs-landmark">
            <span aria-hidden="true">${fmt(page+1)}</span>
            <h1 id="bs-heading" tabindex="-1"></h1>
          </div>
          <p data-bs-body></p>
        </div>
      </article>
      <footer>
        <div class="bs-hint">
          <span>← → 切换</span>
          <span data-bs-hint role="status"></span>
        </div>
        <div class="bs-nav">
          <button type="button" class="btn" data-bs="prev" aria-keyshortcuts="ArrowLeft" ${page?"":"disabled"}>上一项</button>
          <nav aria-label="按讨论项切换">${pages.map((_,i)=>`<button type="button" data-bs="to-${i}" aria-label="第 ${i+1} 项" ${i===page?'aria-current="step" disabled':""}>${fmt(i+1)}</button>`).join("")}</nav>
          ${last?'<button type="button" class="btn primary" data-bs="end">结束展示</button>':
          '<button type="button" class="btn primary" data-bs="next" aria-keyshortcuts="ArrowRight">下一项</button>'}
        </div>
        <span class="bs-count">${fmt(page+1)} / ${fmt(total)}</span>
      </footer></div>`,sheet.label);
    const reader=stage.querySelector(".bs-reader");
    const hint=stage.querySelector("[data-bs-hint]");
    stage.querySelector("[data-bs-body]").textContent=sheet.text;
    function locate(){
      if(!reader.isConnected || !reader.clientHeight)return;
      positions[page]=reader.scrollTop;
      const above=reader.scrollTop>1,below=reader.scrollTop+reader.clientHeight<reader.scrollHeight-1;
      const cue=above && below?"↑ ↓ 滚动阅读":above?"↑ 上方还有内容":below?"↓ 下方还有内容":"";
      if(hint.textContent!==cue)hint.textContent=cue;
    }
    function fit(){
      if(!reader.isConnected || !reader.clientHeight)return;
      for(const size of ["large","medium","compact"]){
        reader.dataset.size=size;
        if(reader.scrollHeight<=reader.clientHeight+1)break;
      }
      reader.scrollTop=positions[page];
      locate();
    }
    reader.onscroll=locate;
    fit();
    const observer=new ResizeObserver(fit);
    observer.observe(reader);
    return ()=>{locate();observer.disconnect();};
  }

  function action(key,{page,stage,visit,end}){
    if(key==="end")return end();
    if(key.startsWith("scroll")){
      const reader=stage.querySelector(".bs-reader");
      const step=Math.max(60,reader.clientHeight-94);
      const max=reader.scrollHeight-reader.clientHeight;
      reader.scrollTop+=({
        scrollUp:-75,scrollDown:75,scrollFirst:-max,scrollLast:max,
        scrollPageUp:-step,scrollPageDown:step
      })[key];
      return;
    }
    const next=key==="prev"?page-1:key==="next"?page+1:Number(key.slice(3));
    if(next!==page && pages[next])visit(next);
  }

  return openScreenStage({kind:"brief",validate:current,onReturn,show,action,interval:30000,expiresAt,deadline,
    keys:{ArrowLeft:"prev",ArrowRight:"next",ArrowUp:"scrollUp",ArrowDown:"scrollDown",
      Home:"scrollFirst",End:"scrollLast",PageUp:"scrollPageUp",PageDown:"scrollPageDown"," ":"scrollPageDown"}});
}
