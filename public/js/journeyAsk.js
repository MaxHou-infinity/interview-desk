import {openRoundGuide} from "./roundGuide.js";

const examples=[
  ["回到现场","如果只讲一次，你愿意从哪一刻说起？"],
  ["两次经历","把这两次经历放在一起看，可能会漏掉什么？"],
  ["请本人纠正","我担心自己把前后顺序听错了。你会怎么讲当时的经过？"],
  ["听到不同意见","关于我当时的回应，有什么是你希望我知道的？"]
];
const practice=[
  ["对方可能纠正我","先把这句话念一遍。如果我记错了顺序，或把先后当成了因果，对方能在哪里打断我？","试着请本人按自己的顺序讲。"],
  ["如果两次不可比","要是当时的目标、职责或资源不同，这一问是否仍要求对方解释一段“变化”？","先让对方选一次经历，不急着比较。"],
  ["如果对方不想谈","假如只愿意谈其中一部分，能否跳过其余内容，不必说明理由？","把选择说清楚，也允许这次不回答。"],
  ["如果问题在我","如果我的决定也影响了当时的选择，这一问给不同意见留了多少空间？","问我的具体做法带来什么影响，先听完。"]
];
const mounted=new WeakMap();
let serial=0;
export function mountJourneyAsk(host,{question="",maxLength=240,onChange,validate,onStart,onReturn}={}){
  mounted.get(host)?.();
  const id="ja-"+(++serial);
  const limit=Number.isSafeInteger(maxLength)&&maxLength>0?maxLength:240;
  const box=document.createElement("section");
  box.className="ja-box";
  box.setAttribute("aria-label","准备下一问");
  box.innerHTML=`
    <div class="ja-head">
      <h3>下次想怎样问本人？</h3>
      <div class="ja-tools">
        <button type="button" class="btn sm" data-ja="examples" aria-controls="${id}-examples" aria-expanded="false">看示例</button>
        <button type="button" class="btn sm" data-ja="practice" aria-controls="${id}-practice" aria-expanded="false">自己练问</button>
      </div>
    </div>
    <div class="ja-examples" id="${id}-examples" hidden>
      <p>选一句作起点，再按实际情境改写。</p>
      ${examples.map(([name,text],i)=>`<button type="button" data-ja-example="${i}" ${text.length>limit?"disabled":""}><b>${name}</b><span>${text}</span></button>`).join("")}
      <div class="ja-confirm" hidden>
        <p>用这句替换当前问题？</p>
        <p data-ja-pending></p>
        <div class="ja-tools"><button type="button" class="btn sm primary" data-ja="use">采用这句</button>
          <button type="button" class="btn sm" data-ja="cancel">保留当前问题</button></div>
      </div>
    </div>
    <div class="ja-practice" id="${id}-practice" hidden>
      <div class="ja-before"><span>练习前</span><p data-ja-before></p></div>
      <p>换种情境试问。这里只帮你练习，不替对方作答。</p>
      <div class="ja-tools" role="group" aria-label="选择预演情境">
        ${practice.map(([name],i)=>`<button type="button" data-ja-try="${i}" aria-pressed="false">${name}</button>`).join("")}
      </div>
      <div class="ja-hint" aria-live="polite"><p></p><b></b></div>
    </div>
    <div class="ja-label">
      <label for="${id}-input">我的问题</label>
      <span data-ja-count id="${id}-count"></span>
    </div>
    <textarea class="input" data-ja-question id="${id}-input" rows="3" autocomplete="off" spellcheck="false"
      aria-describedby="${id}-count ${id}-note" placeholder="用自己的话，先问一件事。"></textarea>
    <div class="ja-tools ja-history">
      <button type="button" class="btn sm ghost" data-ja="restore" hidden>回到练习前</button>
      <button type="button" class="btn sm" data-ja="undo" hidden>撤销替换</button>
    </div>
    <p class="ja-status" role="status"></p>
    <div class="ja-foot"><p id="${id}-note">展示时原样呈现这句话。请先核对姓名、原话和可能暴露身份的细节。</p>
      <button type="button" class="btn" data-ja="show">只展示这一题</button></div>`;
  host.replaceChildren(box);
  const q=s=>box.querySelector(s),btn=k=>q("[data-ja="+k+"]");
  const input=q("[data-ja-question]"),count=q("[data-ja-count]"),status=q(".ja-status");
  const samples=q(".ja-examples"),lesson=q(".ja-practice"),decision=q(".ja-confirm");
  const events=new AbortController(),options={signal:events.signal};
  let baseline=null,pending=null,last=null,revision=0,started=false,overlay=null,composing=false;
  input.value=typeof question==="string"?question:"";
  let value=input.value;
  const live=()=>!events.signal.aborted && box.isConnected && box.parentElement===host;
  function scenario(index){
    box.querySelectorAll("[data-ja-try]").forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
    q(".ja-hint p").textContent=practice[index][1];
    q(".ja-hint b").textContent=practice[index][2];
  }
  function draw(){
    const over=value.length>limit,empty=!value.trim(),locked=started||composing;
    count.textContent=(over?"超出 "+(value.length-limit)+"　":"")+value.length+" / "+limit;
    count.classList.toggle("ja-over",over);
    input.setAttribute("aria-invalid",String(over));
    input.readOnly=started;
    q(".ja-label label").textContent=lesson.hidden?"我的问题":"我想这样重问";
    btn("examples").textContent=samples.hidden?"看示例":"收起示例";
    btn("practice").textContent=lesson.hidden?"自己练问":"收起练问";
    btn("examples").setAttribute("aria-expanded",String(!samples.hidden));
    btn("practice").setAttribute("aria-expanded",String(!lesson.hidden));
    btn("practice").disabled=locked || lesson.hidden && empty;
    btn("examples").disabled=locked;
    btn("show").disabled=locked || empty || over || !!pending || typeof validate!=="function";
    btn("restore").hidden=lesson.hidden || baseline===value;
    btn("undo").hidden=last===null;
    q(".ja-history").hidden=btn("restore").hidden && btn("undo").hidden;
    decision.hidden=!pending;
    q("[data-ja-pending]").textContent=pending?.text||"";
  }
  function changed(previous=null){
    if(!live())return;
    pending=null;status.textContent="";
    if(value===input.value){draw();return;}
    revision++;value=input.value;last=previous;
    if(lesson.hidden){baseline=null;q("[data-ja-before]").textContent="";}
    if(started)overlay?.querySelector("[data-rg=pause]")?.click();
    draw();onChange?.(value);
  }
  function put(next,remember=true){
    const before=value;
    input.value=next;
    changed(remember?before:null);
    if(live()){
      input.focus({preventScroll:true});
      input.scrollIntoView({block:"nearest"});
    }
  }
  function project(){
    if(btn("show").disabled || started || value!==input.value || document.querySelector("[data-guide-stage]"))return;
    const source=value,at=revision;
    started=true;draw();
    const current=()=>live() && started && at===revision && input.value===source;
    const finish=()=>{
      if(!started)return;
      started=false;overlay=null;
      if(live()){draw();btn("show").focus({preventScroll:true});}
      onReturn?.();
    };
    let opened=false;
    try{
      onStart?.();
      opened=current()&&openRoundGuide({
        questions:[{id:"question",text:source}],
        validate:async()=>current() && await validate()===true && current(),
        onReturn:finish
      });
      if(opened)overlay=document.querySelector("[data-round-stage]");
    }catch{

      opened=false;
    }finally{
      if(!opened){status.textContent="暂时无法开始展示，请先核对当前页面。";finish();}
    }
  }
  input.addEventListener("input",()=>changed(),options);
  input.addEventListener("compositionstart",()=>{composing=true;draw();},options);
  input.addEventListener("compositionend",()=>{composing=false;changed();},options);
  box.addEventListener("click",e=>{
    const b=e.target.closest("button");
    if(!live() || !b || b.disabled || composing || started)return;
    const {ja:key,jaExample,jaTry}=b.dataset;
    if(key==="show")return project();
    if(jaTry!==undefined)return scenario(Number(jaTry));
    if(key==="undo" && last!==null)return put(last,false);
    if(key==="restore" && baseline!==null)return put(baseline);
    if(jaExample!==undefined){
      const text=examples[Number(jaExample)][1];
      if(value.trim() && text!==value){
        pending={text,before:value};draw();btn("use").focus();return;
      }
      samples.hidden=true;put(text);return;
    }
    if(key==="use" && pending && input.value===pending.before){
      samples.hidden=true;put(pending.text);return;
    }
    pending=null;
    if(key==="examples")samples.hidden=!samples.hidden;
    else if(key==="practice"){
      lesson.hidden=!lesson.hidden;
      if(!lesson.hidden){
        samples.hidden=true;
        if(baseline===null)baseline=value;
        q("[data-ja-before]").textContent=baseline;
      }
    }
    draw();
    if(key==="cancel")btn("examples").focus();
    if((key==="practice"&&!lesson.hidden) || (key==="examples"&&!samples.hidden))
      box.scrollIntoView({block:"nearest"});
  },options);
  box.addEventListener("keydown",e=>{
    if(e.key!=="Escape" || e.isComposing || started || (samples.hidden&&lesson.hidden))return;
    e.preventDefault();e.stopPropagation();
    pending=null;
    const back=samples.hidden?"practice":"examples";
    if(!samples.hidden)samples.hidden=true;
    else lesson.hidden=true;
    draw();btn(back).focus();
  },options);
  function destroy(){
    if(events.signal.aborted)return;
    events.abort();
    if(overlay?.isConnected)overlay.querySelector("[data-rg=pause]")?.click();
    box.remove();mounted.delete(host);
  }
  mounted.set(host,destroy);
  scenario(0);
  draw();
  return destroy;
}
