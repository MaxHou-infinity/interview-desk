import {esc,confirmDialog} from "../core.js";
import {labScenes} from "./lab-scenes.js";

const steps=["接第一句","换位听","接下一句","回看两种走向"];
const pick=ctx=>labScenes.find(s=>s.id===(ctx.query.scene??labScenes[0].id));
const button=(op,label,cls="")=>`<button type="button" class="btn ${cls}" data-lab="${op}">${label}</button>`;
const link=s=>"#/lab?scene="+s.id;
const mark=(line,range)=>range?
  esc(line.slice(0,range[0]))+"<mark>"+esc(line.slice(...range))+"</mark>"+esc(line.slice(range[1])):esc(line);
const answer=(line,range)=>line.trim()?mark(line,range):'<i>已口头练习，没有录音</i>';
const example=s=>`<details class="lab-example"><summary>看一种说法</summary>
  <blockquote>${esc(s.example)}</blockquote><p>${esc(s.why)}</p></details>`;
function render(ctx){
  const scene=pick(ctx);
  if(!scene)return '<section class="card pad"><p>没有找到这场练习。</p><a href="#/lab">回到情境选择</a></section>';
  return `<div class="lab" data-lab-scene="${scene.id}">
    <header class="lab-head"><a href="#/coach">← 管理复盘</a>
      <span>${labScenes.length} 个虚构场景　·　只练自己的回应</span>
      ${button("reset","清空重练","sm ghost")}</header>
    <nav class="lab-nav" aria-label="选择对话情境">${labScenes.map((s,i)=>`<a href="${link(s)}" ${s===scene?'aria-current="page"':""}>
      <span>0${i+1}</span><b>${esc(s.title)}</b><small>${esc(s.focus)}</small></a>`).join("")}</nav>
    <section class="lab-board card" data-lab-board aria-label="对话练习"></section>
    <footer><b>仅在这页练习</b>　不用真实姓名或经历。输入不发送、不保存，离开后清空。口头练习不会打开麦克风。</footer>
  </div>`;
}
function line(s,d){
  return `<aside class="lab-scene">
    <span>你是${esc(s.role)}</span>
    <p>${esc(s.context)}</p>
    <div class="lab-line"><b>${esc(s.other)}</b><blockquote>${esc(s.line)}</blockquote></div>
    ${d.stage?`<div class="lab-mine"><div class="lab-row"><b>我先说</b>${button("back","重写第一句","xs ghost")}</div>
      <p>${answer(d.first,d.range)}</p></div>`:
    `<div class="lab-goal"><b>这一轮练什么</b><p>${esc(s.goal)}</p></div>`}
  </aside>`;
}
function composer(d){
  const opening=d.stage===0,text=opening?d.first:d.replies[d.path].text;
  return `<label class="lab-pad" for="labLine">${opening?"我的第一句":"这次，我接着说"}
    <textarea class="textarea" id="labLine" autocomplete="off" spellcheck="false" maxlength="300" rows="3"
      placeholder="像面对面一样，用自己的话试一句。">${esc(text)}</textarea></label>
    <div class="lab-row lab-submit">
      ${button("advance",opening?"换到对面听听 →":"回看这轮对话 →","primary")}
      ${button("spoken","我已口头说过","ghost")}
    </div>`;
}
function first(s,d){
  return `<h2 tabindex="-1">你会怎么接这句话？</h2>
    <p>先按平常的习惯来。写一句，或者直接说出声。</p>
    ${composer(d)}
    ${d.accepted!==null?button("original","保留原开场，回到换位","sm ghost"):""}
    <p class="lab-hint">接下来有两种预写的回应。它们不会根据你的输入变化，也不预测任何人的想法。</p>`;
}
function turn(s,d){
  return `<h2 tabindex="-1">坐到对面，再听一遍。</h2>
    <p>${esc(s.listen)}</p>
    ${d.first.trim()?`<section class="lab-read">
      <label for="labRead">选中几个想留意的字，或直接往下练</label>
      <textarea id="labRead" readonly spellcheck="false" rows="2" autocomplete="off">${esc(d.first)}</textarea>
      <div class="lab-row">${button("mark","标出这几个字","xs")}
        ${button("unmark","取消标记","xs ghost")}<span data-lab-selected role="status"></span></div>
    </section>`:""}
    ${example(s)}
    <div class="lab-ways"><b>换一种理解，选一条往下练</b>
      <p>两种可能都由剧本预设。真实想法要向本人求证。</p>
      ${s.branches.map((b,i)=>`<button type="button" data-lab-path="${i}"><strong>${i?"乙":"甲"}</strong><span>${esc(b.reading)}</span><span aria-hidden="true">→</span></button>`).join("")}
    </div>`;
}
function follow(s,d){
  const b=s.branches[d.path];
  return `<div class="lab-row lab-tabs" role="group" aria-label="切换后续剧本">${s.branches.map((p,i)=>
      `<button type="button" class="btn sm" data-lab-path="${i}" aria-pressed="${i===d.path}">${i?"乙":"甲"} · ${esc(p.label)}</button>`).join("")}
      ${button("listen","回到换位","xs ghost")}</div>
    <p class="lab-hint">剧本中的另一种理解　·　${esc(b.reading)}</p>
    <h2 tabindex="-1">“${esc(b.line)}”</h2>
    ${composer(d)}
    <p class="lab-observe"><b>旁听时留意</b>　${esc(b.observe)}</p>
    ${example(b)}`;
}
function compare(s,d){
  const both=d.replies.every(r=>r.spoken||r.text.trim());
  return `<section class="lab-summary">
    <h2 tabindex="-1">同一个开场，下一句有什么不同？</h2>
    <div class="lab-opening"><span>${esc(s.other)}</span><p>${esc(s.line)}</p>
      <span>我先说</span><p>${answer(d.first,d.range)}</p>${button("back","重写第一句","xs ghost")}</div>
    <div class="lab-compare">${s.branches.map((b,i)=>{
      const r=d.replies[i],done=!!r.text.trim()||r.spoken;
      return `<section>
        <div class="lab-row"><b>${i?"乙":"甲"} · ${esc(b.label)}</b>
          <button type="button" class="btn sm ${done?"ghost":"primary"}" data-lab-path="${i}">${done?"再练这一句":"换这条试试"} →</button></div>
        <blockquote>${esc(b.line)}</blockquote>
        ${done?`<div class="lab-mine"><b>我接着说</b><p>${answer(r.text)}</p></div><p class="lab-hint">${esc(b.observe)}</p>${example(b)}`:
        '<p class="lab-hint">另一份虚构剧本。换到这里，已经写下的内容会留在本页。</p>'}
      </section>`;
    }).join("")}</div>
    <div class="lab-review">
      <button class="btn sm" type="button" data-lab-contrast aria-expanded="false" aria-controls="labMirror" ${both?"":"disabled"}>把两种走向对照看</button>
      ${both?"":'<span class="lab-hint">两边都回应后，再看哪种猜测容易误导我。</span>'}
      <section id="labMirror" data-lab-mirror hidden>
        <p><b>容易过早下的结论</b>　${esc(s.mirror.guess)}</p>
        <div>${s.branches.map((b,i)=>`<section><blockquote>“${esc(b.line)}”</blockquote><p>${esc(s.mirror.notes[i])}</p></section>`).join("")}</div>
        <p><b>问问自己</b>　${esc(s.mirror.question)}</p>
        <small>两种走向都是虚构的。这里不判断真实动机，也不评价你输入的回答。</small>
      </section>
    </div>
    <div class="lab-carry"><b>${both?"再把两段对话念一遍。":""}下次只试一件事</b>
      <div class="lab-row" role="group" aria-label="选择一句行动提醒，离开后清空">${s.carry.map((v,i)=>
       `<button type="button" data-lab-carry="${i}" class="btn sm" aria-pressed="${i===d.carry}">${esc(v)}</button>`).join("")}</div>
      <div class="lab-row"><span role="status" data-lab-reminder></span>${button("end","结束并清空","primary sm")}</div>
    </div></section>`;
}
function fresh(){
  return {stage:0,first:"",accepted:null,range:null,path:0,replies:[{text:"",spoken:false},{text:"",spoken:false}],carry:null};
}
function mount(ctx,main){
  const s=pick(ctx);
  if(!s)return;
  const container=main.querySelector(".lab"),board=container.querySelector("[data-lab-board]");
  let d=fresh(),asking=false;
  const q=sel=>board.querySelector(sel);
  const action=name=>container.querySelector('[data-lab="'+name+'"]');
  const dirty=()=>!!(d.first||d.accepted||d.carry!=null||d.replies.some(r=>r.text));
  ctx.protectEdits("对话练习",dirty,()=>asking);
  function update(){
    const input=q("#labLine");
    if(input){
      action("advance").disabled=!input.value.trim();
      action("spoken").hidden=!!input.value.trim();
    }
    const reminder=q("[data-lab-reminder]");
    if(reminder)reminder.textContent=d.carry===null?"提醒只在本页，离开前可以默念一遍。":"下次我会试着"+s.carry[d.carry]+"。";
    action("reset").disabled=!dirty()&&!d.stage;
  }
  function show(stage,focus=true){
    d.stage=stage;
    board.setAttribute("data-lab-step",String(stage));
    board.innerHTML=`<ol class="lab-steps" aria-label="练习步骤">${steps.map((text,i)=>`<li ${i===stage?'aria-current="step"':""}>
      <span>${i+1}</span> ${text}</li>`).join("")}</ol>
      ${stage===3?compare(s,d):`<div class="lab-duo">${line(s,d)}<section class="lab-task">${[first,turn,follow][stage](s,d)}</section></div>`}`;
    const input=q("#labLine");
    if(input){
      input.oninput=()=>{
        if(stage===0)d.first=input.value;
        else {
          const row=d.replies[d.path];row.text=input.value;row.spoken=false;
        }
        update();
      };
    }
    const reader=q("#labRead");
    if(reader){
      function selection(){
        if(!reader.isConnected)return;
        action("mark").disabled=!reader.value.slice(reader.selectionStart,reader.selectionEnd).trim();
        action("unmark").hidden=!d.range;
      }
      selection();
      for(const event of ["select","selectionchange","mouseup","keyup","focus"])reader.addEventListener(event,selection);
      for(const k of ["mark","unmark"])action(k).onclick=()=>{
        if(k==="mark"&&reader.selectionStart===reader.selectionEnd)return;
        d.range=k==="mark"?[reader.selectionStart,reader.selectionEnd]:null;
        q(".lab-mine p").innerHTML=answer(d.first,d.range);
        q("[data-lab-selected]").textContent=d.range?"已在我的第一句标出":"已取消标记";
        selection();
      };
    }
    update();
    if(focus){
      q("h2").focus({preventScroll:true});
      if(board.getBoundingClientRect().top<70)board.scrollIntoView({block:"start"});
    }
  }
  async function confirmChange(title,message,confirmText){
    if(asking)return false;
    asking=true;
    try{
      return await confirmDialog({title,message,confirmText,cancelText:"继续练习",danger:true})&&container.isConnected;
    }finally{asking=false;}
  }
  container.onclick=async e=>{
    const control=e.target.closest("button");
    if(asking||!control||control.disabled||!container.isConnected)return;
    const {lab:op,labPath:path,labCarry:carry}=control.dataset;
    if(control.hasAttribute("data-lab-contrast")){
      const mirror=q("[data-lab-mirror]");
      mirror.hidden=!mirror.hidden;
      control.setAttribute("aria-expanded",String(!mirror.hidden));
      control.textContent=mirror.hidden?"把两种走向对照看":"收起对照";
      if(!mirror.hidden)mirror.scrollIntoView({block:"nearest"});
      return;
    }
    if(path!==undefined){d.path=Number(path);return show(2);}
    if(carry!==undefined){
      d.carry=d.carry===Number(carry)?null:Number(carry);
      for(const b of board.querySelectorAll("[data-lab-carry]"))b.setAttribute("aria-pressed",String(Number(b.dataset.labCarry)===d.carry));
      update();return;
    }
    if(op==="end"||op==="reset"){
      if(dirty()&&!await confirmChange("清空这轮练习？","本轮的回应、标记和行动提醒会一起清空，不能恢复。","清空本轮"))return;
      d=fresh();show(0);
      if(op==="end"){
        q(".lab-task").innerHTML=`<h2 tabindex="-1">本轮已清空。</h2><p>也可以换个场景，练习不同的回应。</p>${button("back","再练一遍")}`;
        q("h2").focus({preventScroll:true});
      }
    }else if(op==="back")show(0);
    else if(op==="listen")show(1);
    else if(op==="original"){
      if(d.first!==d.accepted&&!await confirmChange("保留原来的开场？","只放弃刚才对开场的改写，保留原来的标记与后续回应。","保留原句"))return;
      d.first=d.accepted;show(1);
    }
    else if(op==="advance"||op==="spoken"){
      if((op==="advance")!==!!q("#labLine").value.trim())return;
      if(d.stage===0){
        const first=d.first.trim()?d.first:"";
        if(d.accepted!==null&&d.accepted!==first){
          if((d.range||d.carry!==null||d.replies.some(r=>r.text||r.spoken))&&
            !await confirmChange("用新开场重新练？","换了开场，原来的标记、后续回应和提醒会清空。","按新开场练")){
            return;
          }
          d=fresh();
        }
        d.first=d.accepted=first;show(1);
      }else if(d.stage===2){
        const row=d.replies[d.path];row.spoken=op==="spoken";
        if(row.spoken)row.text="";
        show(3);
      }
    }
  };
  show(0,false);

  const forget=()=>{d=fresh();show(0,false);};
  window.addEventListener("pagehide",forget);
  ctx.onCleanup(()=>{window.removeEventListener("pagehide",forget);container.onclick=null;d=fresh();});
}

export const labView={title:"难谈的那句话",subtitle:"换个位置听，再试着接下一句",render,mount};
