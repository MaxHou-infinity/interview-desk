import {openScreenStage} from "./screenStage.js";
const opening="我们先说清今天为什么聊、聊多久、记录给谁看、怎么用。你愿意继续吗？";
const closing="我想先复述一下我的理解。哪些地方你想纠正、补充，或者不希望被引用？";
const probes=["你愿意举个具体例子吗？","当时什么对你最重要？","有没有一次经历不太一样？"];

export function openRoundGuide({questions,validate,onReturn}={}){
  if(document.querySelector("[data-guide-stage]") || !Array.isArray(questions) ||
      !questions.length || questions.length>5 || Array.from(questions).some(q=>!q ||
        !(typeof q.id==="string"&&q.id.trim() || Number.isSafeInteger(q.id)) ||
        typeof q.text!=="string" || !q.text.trim()) ||
      new Set(questions.map(q=>q.id)).size!==questions.length)return false;
  const rows=questions.map(q=>({text:q.text,mark:null}));
  function show({page,paint}){
    const first=page===-1,last=page===rows.length;
    const line=first?opening:last?closing:rows[page].text;
    const controls=first?
      '<button type="button" class="btn" data-rg="pause">暂不开始</button><button type="button" class="btn primary" data-rg="begin">对方愿意后开始</button>':
      `<button type="button" class="btn" data-rg="prev" aria-keyshortcuts="ArrowLeft">← 上一页</button>
        ${last?'<button type="button" class="btn primary" data-rg="end">结束展示</button>':
          `<button type="button" class="btn" data-rg="probe" aria-controls="rg-extra" aria-expanded="false" aria-keyshortcuts="ArrowUp">展开追问</button>
           <button type="button" class="btn" data-rg="skip" aria-keyshortcuts="ArrowDown">跳过</button>
           <button type="button" class="btn primary" data-rg="asked" aria-keyshortcuts="ArrowRight Space">已问，继续 →</button>`}`;
    paint(`<div class="rg-screen">
      <header><b>面谈</b><button type="button" class="btn" data-rg="pause" aria-keyshortcuts="Escape">遮挡画面 <kbd>Esc</kbd></button></header>
      <div class="rg-copy">
        <p class="rg-kind">${first?"开始之前":last?"一起核对":"可以按自己的节奏回答"}</p>
        <h1 tabindex="-1"></h1>
        ${first?'<p>你可以跳过任何问题、随时停下或纠正我。录音需要另行征得你的同意。</p>':
          last?'<p>我们再约好哪些内容可以分享、可以告诉谁、什么时候回来核对。</p>':
          '<div id="rg-extra" hidden><p>可选追问</p>'+probes.map(s=>"<div>"+s+"</div>").join("")+'</div>'}
      </div>
      <footer><div class="rg-actions">${controls}</div>
        <p>${first?"此页不记录回答。是否开始，由你决定。":last?"结束展示后会先遮挡画面。":
          "← 上一页　 ↑ 追问　 ↓ 跳过　 → 已问并继续　 ·　标记只用来翻页"}</p>
      </footer></div>`,line);
  }
  function action(key,{page,stage,visit,end}){
    if(page===-1){
      if(key==="begin"){
        for(const row of rows)row.mark=null;
        visit(0);
      }
      return;
    }
    if(key==="prev")return visit(page-1);
    if(page===rows.length){if(key==="end")end();return;}
    if(key==="probe"){
      const extra=stage.querySelector("#rg-extra"),button=stage.querySelector("[data-rg=probe]");
      extra.hidden=!extra.hidden;
      button.textContent=extra.hidden?"展开追问":"收起追问";
      button.setAttribute("aria-expanded",String(!extra.hidden));
      if(extra.hidden)button.removeAttribute("aria-describedby");
      else button.setAttribute("aria-describedby",extra.id);
      if(!extra.hidden)extra.scrollIntoView({block:"nearest"});
    }else if(key==="skip" || key==="asked"){
      rows[page].mark=key;
      let next=page+1;
      while(rows[next]?.mark)next++;
      visit(next);
    }
  }
  return openScreenStage({kind:"round",validate,onReturn,show,action,
    keys:{ArrowLeft:"prev",ArrowUp:"probe",ArrowDown:"skip",ArrowRight:"asked"," ":"asked"}});
}
