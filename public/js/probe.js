const prompts = [
  ["还原一件事", "最近有没有一件具体的小事，是你愿意聊聊的？", "从那一刻开始，接下来发生了什么？"],
  ["当时的选择", "回到当时，你觉得自己有哪些选择？", "那一刻，对你来说最重要的是什么？"],
  ["我的影响", "刚才我这样问，给你什么感觉？", "你更希望我接下来怎么听，或者怎么问？"],
  ["可以跳过", "这件事可以先不说。你想换个话题，还是先停一下？", "不用解释原因。接下来的时间，你想怎么安排？"],
  ["分享边界", "关于我会记录什么、分享给谁，哪些地方需要我先说清楚？", "关于记录和转述，你希望我们先约定什么？"],
  ["结束前核对", "我想把刚才听到的说一遍，你愿意听听看吗？", "有哪句话是我理解偏了，或是你想换个说法的？"],
];

export function mountProbe(stage) {
  const screen=stage.querySelector(".guide-screen");
  const area=screen.querySelector(".guide-stage-body");
  const original=area.querySelector("h1");
  const mark=screen.querySelector("[data-mark]");
  const hint=screen.querySelector("footer p");
  const button=document.createElement("button");
  button.type="button";
  button.className="btn probe-open";
  button.dataset.probeOpen="";
  button.setAttribute("aria-keyshortcuts","ArrowUp");
  button.setAttribute("aria-controls","guide-probe");
  button.innerHTML='换个问法 <kbd aria-hidden="true">↑</kbd>';
  screen.querySelector(".guide-control").append(button);
  const panel=document.createElement("div");
  panel.className="probe-panel";
  panel.id="guide-probe";
  panel.tabIndex=-1;
  panel.setAttribute("role","group");
  panel.setAttribute("aria-label","换个问法");
  area.append(panel);
  const help=document.createElement("p");
  help.className="probe-hint";
  help.textContent="← → 切换原题，退格键回到原题，Esc 暂停";
  hint.after(help);

  let selected=null, follow=false;
  const active=()=>selected!==null;
  function render(choice, next=false) {
    selected=choice;
    follow=next;
    const open=active();
    original.hidden=mark.hidden=mark.disabled=hint.hidden=open;
    panel.hidden=help.hidden=!open;
    button.setAttribute("aria-expanded",String(open));
    button.hidden=open;
    panel.replaceChildren();
    if(!open)return;
    const back='<button class="btn" type="button" data-probe="back" aria-keyshortcuts="Backspace">回到原题</button>';
    if(selected===-1) {
      panel.innerHTML=`<p class="probe-title">从哪里聊起？</p>
        <div class="probe-grid">${prompts.map(([label],i)=>`<button type="button" data-choice="${i}" aria-keyshortcuts="${i+1}"><kbd aria-hidden="true">${i+1}</kbd>${label}</button>`).join("")}</div>
        <div class="probe-actions">${back}</div>`;
      panel.querySelector("button").focus();
    } else {
      panel.innerHTML=`<p class="probe-question" role="heading" aria-level="1" tabindex="-1">${prompts[selected][follow?2:1].split(/(?<=[，。？、])/).map(clause=>`<span>${clause}</span>`).join("")}</p>
        <div class="probe-actions">${back}
          <button class="btn" type="button" data-probe="menu" aria-keyshortcuts="ArrowUp">换个方向 ↑</button>
          ${follow?'<button class="btn" type="button" data-probe="previous">回上一句</button>'
          :'<button class="btn primary" type="button" data-probe="next" aria-keyshortcuts="ArrowDown">再问一句 ↓</button>'}
        </div>`;
      panel.querySelector(".probe-question").focus();
    }
  }
  function reset() { render(null); }
  function back() { reset(); stage.focus(); }
  button.onclick=e=>{
    e.stopPropagation();
    if(!screen.hidden && !active())render(-1);
  };
  panel.onclick=e=>{
    e.stopPropagation();
    const b=e.target.closest("button");
    if(!b || screen.hidden || !active())return;
    if(b.hasAttribute("data-choice"))render(Number(b.dataset.choice));
    else if(b.dataset.probe==="menu")render(-1);
    else if(b.dataset.probe==="back")back();
    else render(selected,b.dataset.probe==="next");
  };
  function key(e) {
    if(e.shiftKey || screen.hidden)return false;
    let act;
    if(e.key==="ArrowUp")act=()=>render(-1);
    else if(!active())return false;
    else if(e.key==="Backspace")act=back;
    else if(selected===-1 && /^[1-9]$/.test(e.key) && prompts[Number(e.key)-1])act=()=>render(Number(e.key)-1);
    else if(e.key==="ArrowDown" && selected>=0)act=()=>{ if(!follow)render(selected,true); };
    else if(e.key!==" " || e.target.tagName==="BUTTON")return false;
    e.preventDefault();
    if(!e.repeat)act?.();
    return true;
  }

  const events=new AbortController();
  function pause(){
    if(active() && stage.isConnected)stage.dispatchEvent(new Event("privacy:pause"));
  }
  for(const name of ["blur","beforeprint"])window.addEventListener(name,pause,{signal:events.signal});
  function destroy(){
    events.abort();
    reset();
    for(const el of [button,panel,help])el.remove();
  }
  reset();
  return {reset,active,key,destroy};
}
