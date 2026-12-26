export const durations=[10,20,30,45,60];

export function planMinutes(total){
  const side=total===10?2:total===20?3:5;
  return [side,total-2*side,side];
}

export function phaseAt(total,elapsed,extra=0){
  const [intro,,wrap]=planMinutes(total),end=total+extra;
  if(elapsed>=end)return {label:"约定时间已到",remaining:0,wrap:true};
  return {label:elapsed<intro?"开场":elapsed<end-wrap?"交流":"留给收尾",
    remaining:Math.ceil(end-elapsed),wrap:elapsed>=end-wrap};
}

export function mountPace(stage,planned){
  const group=document.createElement("div");
  group.className="guide-pace";
  group.innerHTML=`<select class="input" aria-label="约定面谈时长" data-pace-minutes>
    ${durations.map(n=>`<option value="${n}">${n} 分钟</option>`).join("")}</select>
    <button type="button" class="btn sm ghost" data-pace-start>开始计时</button>
    <span data-pace-readout role="timer" hidden></span>
    <button type="button" class="btn sm" data-pace-more title="和对方商量好再延长" hidden>加 5 分钟</button>
    <button type="button" class="btn sm ghost" data-pace-end hidden>停止计时</button>`;
  stage.querySelector("[data-guide-count]").after(group);
  const [select,start,readout,more,end]=group.children;
  select.value=String(durations.includes(planned)?planned:20);
  let timer=null,total=0,elapsed=0,extra=0,from=null;
  function render(){
    const ms=elapsed+(from===null?0:Math.max(0,performance.now()-from));
    const phase=phaseAt(total,ms/60000,extra);
    const text=phase.label+(phase.remaining?" · 还剩 "+phase.remaining+" 分钟":"");
    if(readout.textContent!==text)readout.textContent=text;
    readout.classList.toggle("wrap",phase.wrap);
    more.disabled=total+extra>=120||ms>=120*60000;
  }
  function run(){
    if(!total||from!==null)return;
    from=performance.now();
    render();
    timer=setInterval(render,1000);
  }
  function pause(){
    if(from===null)return;
    elapsed+=Math.max(0,performance.now()-from);
    from=null;
    clearInterval(timer);timer=null;
  }
  function show(running){
    select.hidden=start.hidden=running;
    readout.hidden=more.hidden=end.hidden=!running;
    stage.focus({preventScroll:true});
  }
  group.onclick=e=>e.stopPropagation();
  start.onclick=()=>{
    total=Number(select.value);
    if(!durations.includes(total)){total=0;return;}
    elapsed=extra=0;
    show(true);
    run();
  };
  more.onclick=()=>{
    if(total&&total+extra<120){
      extra+=5;
      render();
    }
  };
  end.onclick=()=>{
    pause();total=0;
    show(false);
    readout.textContent="";
  };
  return {pause,resume:run,destroy(){pause();group.remove();}};
}
