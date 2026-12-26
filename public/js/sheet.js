import {api,esc,state,toastOk,toastErr} from "./core.js";
import {durations,planMinutes} from "./pace.js";
import {perspectives} from "./perspectives.js";

const goals={
  operator:["弄清一件事实际怎样做，哪些条件影响下一步。","能从最近一件你亲手做过的事说起吗？","从开始到完成，你是怎么做的？","哪一步最需要你临时判断？"],
  recipient:["了解接手后看见的结果，以及对下一步工作的影响。","最近一次接手时，你拿到了什么？","当时你怎么决定下一步能不能开始？","这对接下来的工作有什么影响？"],
  decision:["了解一次选择背后的信息、约束和取舍。","能选一次最近需要你做取舍的决定吗？","当时有哪些选项？","哪些信息最影响你的决定？"],
  contrast:["找一个条件相近的例子，看看哪些地方一样，哪些不同。","你经历过哪些相近的情况？","能挑一次从头讲讲吗？","两次经历中，哪些条件值得放在一起比较？"],
  other:["听取另一种经历，补上尚未了解的环节。","从你的角度，哪件事最值得了解？","你在什么环节参与了这件事？","还有哪些情况可能被忽略？"]
};
const followups=[
  "你当时最希望别人理解什么？","那一刻，你觉得自己有哪些选择？",
  "哪些是你亲眼看到的，哪些是后来听到的？","还有哪种解释也说得通？",
  "有没有一次类似的事，结果却不一样？","可以从哪里再核对这件事？"
];
const practices=[
  ["一次只问一件事","问完先等对方说完，下一问只接一个细节。"],
  ["先听方案，再给建议","先问对方想试什么，再问是否需要我的建议。"],
  ["顺着例子追问","沿用对方自己的词，问接下来发生了什么。"],
  ["这次不安排练习",""]
];
const records=[
  ["只记要点","为了方便我们一起回看，可以只记要点吗？我们先约好谁可以看、如何保管。不同意就不记。"],
  ["不做记录","这次不做记录。若之后需要记录，另行征求同意。"],
  ["商量是否录音","先说明用途、谁能接触和如何保管。录音、转写和工具分析分别征求同意，未同意就不做。"]
];
const ending="我先复述一下，哪些理解需要纠正？还有什么要核实？哪些内容可以向谁转述？我们什么时候、用什么方式再看进展？";
const changed="请回到取样安排，核对资料库、问题和对象，再从当前任务打开准备单。";
const offline="暂时无法核对当前资料库或任务。连接恢复后，请重新核对。";
const validId=value=>typeof value==="string" && /^[a-zA-Z0-9_-]{1,110}$/.test(value);
const read=path=>api(path,{cache:"no-store",signal:AbortSignal.timeout(10000)});
export function sheetHref({studyId,id,revision,workspaceId,scene,kind}={}){
  const params=new URLSearchParams({sheet:"1"});
  if(studyId || id || revision!=null || workspaceId){
    for(const [k,v] of Object.entries({study:studyId,slot:id,rev:revision,space:workspaceId}))params.set(k,v??"");
    if(kind==="sample")params.set("from","week");
  }else if(scene)params.set("scene",scene);
  return "#/prepare?"+params;
}

async function context(q,inspect=false){
  const task=["study","slot","rev","space"].some(k=>k in q);
  if(!task){
    const {workspaceId}=await read("/api/health?view=version");
    return workspaceId&&workspaceId===state.workspaceId?{key:workspaceId}:null;
  }
  if(!validId(q.study)||!validId(q.slot)||!/^[1-9]\d*$/.test(q.rev)||!validId(q.space))return null;
  if(!state.workspaceId)await read("/api/health?view=version");
  if(q.space!==state.workspaceId)return null;
  const d=await read("/api/sampling?study="+encodeURIComponent(q.study));
  const t=d.topic,r=d.rows?.find(r=>r.id===q.slot);
  if(d.workspaceId!==q.space || t?.id!==q.study || t.closed || !t.version || !r || r.state!=="open" ||
     r.paused || String(r.revision)!==q.rev || !Object.hasOwn(goals,r.role))return null;
  const person=r.personId?d.people.find(p=>p.id===r.personId):null;
  if(r.personId && !person?.version)return null;
  const key=JSON.stringify([d.workspaceId,t.id,t.version,r.id,r.revision,r.due,r.role,r.personId,person?.version]);
  const info={key,role:r.role,due:r.due,assigned:!!person};
  if(inspect)info.privateLines=[t.title,person?[person.name,person.number].filter(Boolean).join(" · "):"还没有指定对象",r.question];
  return info;
}
export async function loadSheet(ctx){
  try{
    const source=await context(ctx.query);
    return {sheet:true,source,warning:source?"":changed};
  }catch(e){return {sheet:true,warning:[404,409].includes(e.status)?changed:offline};}
}
const choices=(list,selected=0)=>list.map(([name],i)=>`<option value="${i}" ${i===selected?"selected":""}>${esc(name)}</option>`).join("");
const template=(ctx,scenes)=>scenes.find(s=>s[0]===ctx.query.scene)||scenes.find(s=>s[0]==="business");
export function renderSheet(ctx,d,scenes){
  if(d.warning)return `<section class="card pad sheet" data-sheet-blocked><h2>暂缓准备</h2><p>${d.warning}</p>
    <div class="row"><a class="btn" href="#/sampling">取样安排</a><button class="btn" data-action="route:reload">重新核对</button></div></section>`;
  const {role,due,assigned}=d.source;
  const [scene,title]=template(ctx,scenes);
  const label=perspectives.find(([key])=>key===role)?.[1];
  const back=role?"#/sampling?"+new URLSearchParams({study:ctx.query.study,slot:ctx.query.slot,space:ctx.query.space}):"#/prepare?scene="+scene;
  const weekly=!!role && ctx.query.from==="week";
  return `<div class="sheet">
    <div class="sh-top">
      <a href="${weekly?"#/week":esc(back)}">← ${weekly?"我的一周":role?"取样安排":"访谈提纲"}</a>
      ${role?`<b>补听 · ${esc(label)}</b><span>${esc(due)} 回看　·　${assigned?"已选对象":"待选对象"}</span>
        <button type="button" class="btn sm" data-sheet-inspect aria-expanded="false">私下核对安排</button>`:`<b>${title}</b>`}
      <small>仅留在当前页面，离开即清空</small>
    </div>
    <section data-sheet-private hidden></section>
    <section class="banner warn" role="alert" data-sheet-warning hidden><span></span>
      <button type="button" class="btn sm" data-sheet-retry>重新核对</button><a href="#/sampling">查看取样</a>
    </section>
    <section class="sh-layout" data-sheet-content>
      <aside class="card sh-controls">
        <h3>这次想弄清什么？</h3>
        <textarea class="textarea" rows="2" maxlength="130" autocomplete="off" spellcheck="false" aria-label="面谈目标" data-sheet-goal></textarea>
        <div class="sh-settings">
          <label>时长<select class="input" data-sheet-minutes>${durations.map(m=>`<option value="${m}" ${m===20?"selected":""}>${m} 分钟</option>`).join("")}</select></label>
          <label>记录意向<select class="input" data-sheet-mode>${choices(records)}</select></label>
        </div>
        <label>我的练习<select class="input" data-sheet-practice>${choices(practices)}</select></label>
        <div class="sh-extra">
          <h3>补一问</h3>
          <select class="input" aria-label="选择问题模板" data-sheet-bank>
            <option value="follow">开放追问</option>${scenes.map(([id,name])=>`<option value="${id}">${name}</option>`).join("")}
          </select>
          <div data-sheet-options></div>
        </div>
      </aside>
      <article class="card sh-paper">
        <header><h2>准备单预览</h2><div class="row">
          <button type="button" class="btn sm" data-sheet-output="questions">复制问题</button>
          <button type="button" class="btn sm" data-sheet-output="copy">复制整单</button>
          <button type="button" class="btn sm" data-sheet-output="print">打印整单</button>
          <button type="button" class="btn primary sm" data-sheet-output="focus">面谈专注</button>
        </div></header>
        <p class="sh-help" data-sheet-help role="status"></p>
        <section class="sh-part"><div class="sh-label"><span>开场</span><small data-sh-time></small></div>
          <div><p data-sh-intent></p><p data-sh-consent></p></div></section>
        <section class="sh-part"><div class="sh-label"><span>倾听</span><small data-sh-time></small></div>
          <div><div data-sheet-questions></div><button type="button" class="btn sm ghost" data-sheet-add>＋ 自写追问</button>
            <button type="button" class="btn sm ghost" data-sheet-undo hidden>撤销移除</button></div></section>
        <section class="sh-part"><div class="sh-label"><span>收尾</span><small data-sh-time></small></div><p>${ending}</p></section>
        <div class="sh-practice" data-sh-practice></div>
      </article>
      <footer class="sh-end">
        <strong>会后</strong>
        ${role?`<a href="${esc(back)}" target="_blank" rel="noopener noreferrer">回原任务核对回应 ↗</a>`:""}
        <a href="#/feedback?new=1" target="_blank" rel="noopener noreferrer">约定反馈 ↗</a>
        <a href="#/practice" target="_blank" rel="noopener noreferrer">练习复测 ↗</a>
        <small>另开标签页，不带入准备单，也不自动更新进度。</small>
      </footer>
    </section>
  </div>`;
}

function outputText(p,questionsOnly){
  const list=p.questions.map((q,i)=>(i+1)+". "+q.text).join("\n");
  if(questionsOnly)return list;
  return [
    "面谈准备单 · "+p.total+" 分钟",
    "开场 · "+p.times[0]+" 分钟\n"+p.intent+"\n"+p.consent,
    "倾听 · "+p.times[1]+" 分钟\n"+list,
    "收尾 · "+p.times[2]+" 分钟\n"+ending,p.exercise
  ].filter(Boolean).join("\n\n");
}
function printSheet(text){
  const href=location.href,prior=history.state,title=document.title;
  const page=document.createElement("article");
  page.dataset.sheetPrint="";
  page.textContent=text;
  try{
    history.replaceState(null,"",location.pathname+"#/prepare?sheet=1");
    document.title="面谈准备单";
    document.body.append(page);
    window.print();
  }finally{
    page.remove();document.title=title;
    if(location.hash==="#/prepare?sheet=1")history.replaceState(prior,"",href);
  }
}

export function mountSheet(ctx,main,d,scenes,present){
  if(d.warning)return;
  const root=main.querySelector(".sheet"),q=selector=>root.querySelector(selector);
  const {source}=d,role=source.role,scene=template(ctx,scenes);
  const [goal,...initial]=role?goals[role]:[scene[2],...scene[3].slice(0,3)];
  const inp=q("[data-sheet-goal]"),list=q("[data-sheet-questions]"),bank=q("[data-sheet-bank]");
  const inspect=q("[data-sheet-inspect]"),panel=q("[data-sheet-private]");
  const content=q("[data-sheet-content]"),warn=q("[data-sheet-warning]");
  const href=location.href;
  const events=new AbortController();
  let busy=false,blocked=false,epoch=0;
  const questions=initial.map(text=>({text,asked:false})),removed=[];
  inp.value=goal;
  const extras=()=>scenes.find(s=>s[0]===bank.value)?.[3]||followups;
  function snapshot(){
    const total=Number(q("[data-sheet-minutes]").value);
    const choice=practices[Number(q("[data-sheet-practice]").value)];
    const target=inp.value.trim();
    return {total,times:planMinutes(total),intent:"今天想用 "+total+" 分钟，"+target+(/[。！？!?]$/.test(target)?"":"。")+"可以吗？",
      consent:"任何问题都可以跳过，也可以随时停下。"+records[Number(q("[data-sheet-mode]").value)][1],
      questions:questions.map((row,i)=>({text:row.text.trim(),asked:row.asked,i})).filter(r=>r.text),
      exercise:choice[1]?"我的练习 · "+choice[0]+"。"+choice[1]:""};
  }
  function refresh(){
    const p=snapshot();
    q("[data-sh-intent]").textContent=p.intent;
    q("[data-sh-consent]").textContent=p.consent;
    q("[data-sh-practice]").textContent=p.exercise;
    q("[data-sh-practice]").hidden=!p.exercise;
    root.querySelectorAll("[data-sh-time]").forEach((el,i)=>el.textContent=p.times[i]+" 分钟");
    const incomplete=!inp.value.trim() || !p.questions.length || p.questions.length!==questions.length;
    root.querySelectorAll("[data-sheet-output]").forEach(b=>b.disabled=incomplete || blocked || busy);
    const hint=q("[data-sheet-help]");
    hint.textContent=incomplete?"请补齐目标和问题，或移除空白问题。":
      p.questions.length>Math.ceil(p.times[1]/3)?"时间较紧，可删去次要问题。手动填写的文字会进入输出。":
      "可直接改写问题。请勿填写姓名、原话或未经核实的判断。专注只显示问题。";
    hint.classList.toggle("sh-warn",incomplete || p.questions.length>Math.ceil(p.times[1]/3));
    q("[data-sheet-add]").disabled=questions.length>=10;
    q("[data-sheet-add]").textContent=questions.length>=10?"已达 10 问上限":"＋ 自写追问";
    q("[data-sheet-undo]").hidden=!removed.length;
    q("[data-sheet-undo]").disabled=questions.length>=10;
    root.querySelectorAll("[data-sh-option]").forEach((b,i)=>{
      const added=p.questions.some(q=>q.text===extras()[i]);
      b.disabled=added||questions.length>=10;
      b.querySelector("span").textContent=added?"✓":"＋";
    });
  }
  function draw(){
    list.innerHTML=questions.map((r,i)=>`<div class="sh-question ${r.asked?"asked":""}">
      <span title="${r.asked?"已问":"未问"}">${r.asked?"✓":String(i+1).padStart(2,"0")}</span>
      <textarea autocomplete="off" spellcheck="false" maxlength="280" rows="1" aria-label="第 ${i+1} 问">${esc(r.text)}</textarea>
      <button class="btn sm ghost" type="button" data-sh-remove aria-label="移除第 ${i+1} 问">×</button>
      </div>`).join("");
    refresh();
  }
  function add(text){
    if(questions.length>=10)return;
    questions.push({text,asked:false});draw();
    list.lastElementChild.querySelector("textarea").focus();
  }
  function options(){
    q("[data-sheet-options]").innerHTML=extras().map((text,i)=>`<button type="button" data-sh-option="${i}"><span>＋</span>${esc(text)}</button>`).join("");
    refresh();
  }
  list.oninput=e=>{
    const el=e.target.closest(".sh-question"),r=questions[[...list.children].indexOf(el)];
    r.text=e.target.value;r.asked=false;el.classList.remove("asked");
    el.firstElementChild.textContent=String(questions.indexOf(r)+1).padStart(2,"0");
    el.firstElementChild.title="未问";
    refresh();
  };
  list.onclick=e=>{
    const b=e.target.closest("[data-sh-remove]");if(!b)return;
    const at=[...list.children].indexOf(b.parentElement);
    removed.push({at,row:questions.splice(at,1)[0]});
    draw();
  };
  q("[data-sheet-undo]").onclick=()=>{
    const item=removed.pop();if(!item)return;
    questions.splice(item.at,0,item.row);draw();
    list.children[item.at].querySelector("textarea").focus();
  };
  q("[data-sheet-add]").onclick=()=>add("");
  q("[data-sheet-options]").onclick=e=>{
    const b=e.target.closest("[data-sh-option]");
    if(b&&!b.disabled)add(extras()[Number(b.dataset.shOption)]);
  };
  inp.oninput=refresh;
  bank.oninput=options;
  q("[data-sheet-minutes]").oninput=q("[data-sheet-practice]").oninput=q("[data-sheet-mode]").oninput=refresh;
  function hide(){
    epoch++;
    panel.hidden=true;panel.replaceChildren();
    if(inspect){inspect.textContent="私下核对安排";inspect.setAttribute("aria-expanded","false");}
  }
  async function check({privateView=false,stage=null}={}){
    let current,reason=changed;
    try{current=await context(ctx.query,privateView);}
    catch(e){if(![404,409].includes(e.status))reason=offline;}
    if(!root.isConnected || events.signal.aborted || (stage?!stage.isConnected:location.href!==href))return null;
    blocked=!current || current.key!==source.key;
    if(blocked)hide();
    warn.hidden=!blocked;content.hidden=blocked;
    warn.querySelector("span").textContent=blocked?reason:"";
    if(inspect)inspect.disabled=blocked;
    refresh();
    return blocked?null:current;
  }
  async function act(mode){
    if(busy)return;
    if(mode==="inspect"&&!panel.hidden){hide();return;}
    hide();
    const token=epoch;
    const before=JSON.stringify(snapshot());
    busy=true;refresh();
    try{
      const latest=await check({privateView:mode==="inspect"});
      if(!latest||mode==="retry")return;
      if(mode==="inspect"){
        if(token!==epoch)return;
        panel.innerHTML="<b>仅供私下核对 · 不进入准备单</b>　原问题可能带有假设，请结合本场目标改成开放问题。";
        for(const [i,line] of latest.privateLines.entries()){
          const node=document.createElement("p");
          node.textContent=["专题　","对象　","原问题　"][i]+line;
          panel.append(node);
        }
        panel.hidden=false;inspect.textContent="收起安排";inspect.setAttribute("aria-expanded","true");return;
      }
      const p=snapshot();
      if(token!==epoch || JSON.stringify(p)!==before)return;
      if(mode==="focus"){
        present(root,p.questions,row=>{questions[row.i].asked=row.asked;draw();},false,stage=>check({stage}),p.total);
      }else if(mode==="print")printSheet(outputText(p,false));
      else{
        await navigator.clipboard.writeText(outputText(p,mode==="questions"));
        toastOk(mode==="questions"?"已复制问题":"已复制整单，未带取样安排");
      }
    }catch{toastErr(mode==="print"?"未能打开打印，请检查浏览器设置。":"未能输出，请检查浏览器权限。");}
    finally{busy=false;refresh();}
  }
  if(inspect)inspect.onclick=()=>act("inspect");
  root.querySelectorAll("[data-sheet-output]").forEach(b=>b.onclick=()=>act(b.dataset.sheetOutput));
  q("[data-sheet-retry]").onclick=()=>act("retry");
  const optionsForWindow={signal:events.signal};
  window.addEventListener("blur",hide,optionsForWindow);
  window.addEventListener("focus",()=>{
    if(location.href===href && !document.querySelector("[data-guide-stage]"))act("retry");
  },optionsForWindow);
  window.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&!e.isComposing&&!panel.hidden)hide();
  },optionsForWindow);
  document.addEventListener("visibilitychange",hide,optionsForWindow);
  ctx.onCleanup(()=>{events.abort();hide();});
  draw();options();
}
