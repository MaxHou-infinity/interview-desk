import {get,post,esc,errMessage,state,confirmDialog,toastOk} from "../core.js";
import {decisionNames,opNames,statusNames} from "../agreements.js";

const api="/api/agreements";
const names={meeting:"会议日期",authority:"有决定权的角色",decision:"明确答复",outcome:"会上作出的决定",
  owner:"负责角色",step:"下一步",due:"约定日期",note:"本次说明",proof:"交付凭据的位置"};
const certify={
  try:"已核对实际会议和决策权限。对方明确同意试行，负责角色已确认下一步。",
  defer:"会上明确暂缓。已核对再议安排，未把暂缓记为同意试行。",
  decline:"已核对实际会议和决策权限。对方明确决定不做。",
  progress:"已核对实际进展、负责角色与下一步安排。",
  deliver:"我已核对约定内容和交付凭据。只确认交付，业务效果仍需另外验证。",
  recheck:"已对照现在的专题和会议记录，与负责角色核对过，原约定仍然适用。",
  stop:"我确认停止跟进，不记录为已交付。"
};
const notes={
  progress:["核实了哪些进展","具体做了什么？尚未处理的部分是什么？"],
  deliver:["实际交付了什么","写明核对时间、交付内容和范围。"],
  stop:["为什么停止跟进","写清原因和尚未完成的部分，保留原有轨迹。"],
  recheck:["这次重新核对了什么","哪些材料变了？你如何确认原决定和下一步仍有效？"],
  correct:["为什么替换上一版","更正哪处记录，或会议重新作出了什么决定？"]
};
const meeting=op=>op==="create"||op==="correct";
const agenda=["decision","meeting","authority","outcome"];
const steps=["owner","step","due"];
const endpoint=(id,rev)=>"#/agreements/"+encodeURIComponent(id)+(rev?"?revision="+rev:"");
const ready=s=>s&&!s.closed&&!s.unavailable;
const old=d=>d.record?.historical||d.snapshot;
const version=d=>JSON.stringify([d.study.stamp,d.study.closed,d.study.unavailable,d.record?.revision,d.record?.paused,d.today]);
function actions(d){
  const r=d.record,valid=ready(d.study);
  if(old(d))return [];
  if(!r)return valid?["create"]:[];
  const result=[];
  if(r.status==="open"||r.status==="waiting"){
    if(r.paused||!valid){
      if(valid)result.push("recheck");
    }else{
      result.push("progress");
      if(r.status==="open"&&r.decision==="try")result.push("deliver");
    }
    result.push("stop");
  }
  if(valid)result.push("correct");
  return result;
}
async function load(ctx){
  const id=ctx.params.id,rev=ctx.query.revision,study=ctx.query.study;
  const create=!id||id==="new";
  if(create&&(!study||rev!=null)||rev!=null&&!/^[1-9]\d*$/.test(rev))return {missing:true};
  const url=api+"?"+new URLSearchParams(create?{study}:rev?{id,revision:rev}:{id});
  const d=await get(url).catch(error=>{
    if([400,404].includes(error.status))return null;
    throw error;
  });
  if(!d)return {missing:true};
  if(!d.workspaceId||d.workspaceId!==state.workspaceId)throw new Error("资料库已切换，请刷新后核对。");
  if(!d.study?.id||!d.study.stamp||(create?d.record||d.study.id!==study:
    d.record?.id!==id||d.record.studyId!==d.study.id||rev&&String(d.record.revision)!==rev))
    return {missing:true};
  return {...d,url,snapshot:rev!=null};
}
function summary(r){
  const items=[
    ["会上决定",r.outcome],["会议日期",r.meeting],["决策角色",r.authority],
    ["负责角色",r.owner],["约定日期",r.due],["约定的下一步",r.step],
    [notes[r.op]?.[0]||"说明",r.note],["核对凭据",r.proof]
  ];
  return `<div class="ag-summary">
    <div class="ag-row"><span class="chip ${r.paused?"warn":"accent"}">${r.paused&&["open","waiting"].includes(r.status)?"已暂停 · 原为":""}${statusNames[r.status]}</span>
      <h2>${decisionNames[r.decision]}</h2><span>第 ${r.revision} 版</span></div>
    <dl>${items.filter(([,value])=>value).map(([label,value])=>
      `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>
    ${r.status==="done"?"<p>已交付只表示核对过交付。业务效果仍需另行验证。</p>":
      r.status==="waiting"?"<p>暂缓期间只跟进再议安排。决定试行后，再用修订记录新的决定。</p>":""}
  </div>`;
}
function trail(d){
  const r=d.record;
  if(!r)return `<section class="card ag-side">
    <h3>什么可以记在这里？</h3>
    <p>先核对真实的会议记录，再用自己的话写决定。讨论稿、行动建议和 AI 分析都不会自动带入。</p>
    <p>没有明确答复，就先找有决定权的人确认。沉默、缺席或口头转告都不足以认定同意。</p>
    ${d.rows?.length?`<p>此专题已有 ${d.rows.length} 条约定，请先<a href="#/agreements">核对是否重复</a>。</p>`:""}
  </section>`;
  return `<section class="card ag-side">
    <h3>记录轨迹 <small>${d.history.length} 版</small></h3>
    <ol class="ag-trail">${d.history.map(e=>`<li><a href="${endpoint(r.id,e.revision===r.lastRevision?null:e.revision)}"
      ${e.revision===r.revision?'aria-current="true"':""}>
      <strong>${opNames[e.op]}</strong><span>第 ${e.revision} 版 · ${statusNames[e.status]}</span>
      <time>${esc(new Date(e.at).toLocaleString("zh-CN",{hour12:false}))}</time>
    </a></li>`).join("")}</ol>
  </section>`;
}
function source(d){
  const s=d.study,r=d.record;
  const alert=s.closed?"专题已收起。请先重新打开专题，再核对来源。":
    s.unavailable?`专题有 ${s.unavailable} 段材料不可用，请先回到专题核对。`:
    r?.paused?"来源发生变化，旧记录暂不作为当前安排。请先核对原决定是否还适用。":
    "专题只作背景。这里的依据来自你对业务会议的核对。";
  return `<section class="card ag-side">
    <h3>关联私人专题</h3>
    <a href="#/studies/${encodeURIComponent(s.id)}" target="_blank" rel="noopener noreferrer">${esc(s.title)} ↗</a>
    <p class="${ready(s)&&!r?.paused?"":"ag-alert"}">${alert}</p>
    <p>这是你的本机记录，不代表负责人签字。不通知他人，不写入事实、访谈承诺或模型。</p>
  </section>`;
}
function render(ctx,d){
  const back='<a href="#/agreements">← 全部业务约定</a>';
  if(d.missing)return `<section class="card pad">${back}<p>请从私人专题新建业务约定，或从列表打开一条已有记录。</p></section>`;
  const r=d.record,ops=actions(d),held=r?.paused||!ready(d.study);
  return `<section class="agreement">
    <nav class="ag-row">${back}<span>仅本机 · 私人会议记录</span></nav>
    ${old(d)?`<div class="ag-alert">第 ${r.revision} 版仅供回看，不能直接更新。<a href="${endpoint(r.id)}">查看当前记录 →</a></div>`:""}
    ${held?`<div class="ag-alert">${esc(r?.reason||"来源需要核对，暂停推进。")}${!ready(d.study)&&ops.includes("stop")?" 可以停止跟进。":""}</div>`:""}
    <div class="ag-grid">
      <article class="card ag-main">
        ${r?summary(r):'<div><h2>会上明确了什么？</h2><p>只记录一次已经发生的业务会议。写角色即可，不必填姓名。</p></div>'}
        ${r&&ops.length?`<div class="ag-actions" role="group" aria-label="本次记录">
          ${ops.map(op=>`<button type="button" class="btn sm" data-ag-op="${op}" aria-pressed="false">${opNames[op]}</button>`).join("")}
        </div>`:""}
        <div data-ag-warn role="alert" class="ag-alert" hidden></div>
        <div data-ag-editor></div>
      </article>
      <aside>${source(d)}<div data-ag-drafts></div>${trail(d)}</aside>
    </div>
  </section>`;
}

function field(name,label,hint="",attrs=""){
  const date=["meeting","due"].includes(name);
  return `<label>${label}
    <input class="input" name="${name}" type="${date?"date":"text"}" required ${date?"":'maxlength="80"'}
      placeholder="${esc(hint)}" ${attrs}>
  </label>`;
}
function memo(name,label,hint){
  return `<label>${label}
    <textarea name="${name}" class="input" required rows="2" maxlength="500" placeholder="${esc(hint)}"></textarea>
  </label>`;
}
function formMarkup(d,op){
  const decision=meeting(op),progress=op==="progress";
  return `<form class="ag-edit" data-ag-form="${op}" autocomplete="off" spellcheck="false">
    ${op==="correct"?'<p class="ag-alert">本次会替换当前决定并重新确定状态。以前的版本仍可回看。</p>':""}
    ${op==="recheck"?'<p>原约定完全不变才重新核对。决定、安排或负责角色已有变化，请改用修订。</p>':""}
    ${decision?`<div class="ag-pair">
      ${field("meeting",names.meeting,"",'max="'+esc(d.today)+'"')}
      ${field("authority",names.authority,"如，负责此次排产的运营主管")}
    </div>
    <fieldset class="ag-decisions"><legend>有决定权的人作出了哪种明确答复？</legend>
      ${Object.entries(decisionNames).map(([value,text])=>`<label><input type="radio" name="decision" required value="${value}"> ${text}</label>`).join("")}
    </fieldset>
    ${memo("outcome",names.outcome,"写明实际决定和适用范围。不要把会前设想写成共识。")}`:""}
    ${op==="deliver"?`<fieldset class="ag-owner"><legend>交付由谁负责？</legend>
      <label><input type="radio" name="verifiedBy" required value="self"> 我负责，已直接核对实物或记录</label>
      <label><input type="radio" name="verifiedBy" required value="other"> 其他人负责，我已向负责人核对交付及凭据</label>
      <label><input type="radio" name="verifiedBy" required value="unknown"> 尚未核实，请改记进展</label>
    </fieldset>`:""}
    ${notes[op]?memo("note",...notes[op]):""}
    ${op==="deliver"?memo("proof","核实交付的凭据在哪里","只记可以回查的台账、版本或验收记录位置。无需粘贴私密原文。"):""}
    ${decision||progress?`<fieldset class="ag-next" hidden disabled>
      <div class="ag-row"><h3 data-ag-next>下一步</h3>
        ${progress?'<button type="button" class="btn sm" data-ag-carry>沿用原安排</button>':""}
      </div>
      <div class="ag-pair">${field("owner",names.owner,"如，仓库值班主管")}${field("due",names.due)}</div>
      ${memo("step","准备怎么做","约定一个可回看的具体动作和范围。")}
    </fieldset>`:""}
    <label class="ag-confirm"><input name="checked" type="checkbox" required><span></span></label>
    <div class="ag-row ag-submit">
      <span data-ag-help role="status"></span>
      <button type="submit" class="btn primary" disabled>${op==="create"?"记录会议决定":"保存"+opNames[op]}</button>
    </div>
    <p class="ag-private">文字暂留本标签页内存，刷新或关闭会丢失。每次保存都要重新核对。</p>
  </form>`;
}

const drafts=new Map();
const leaving=e=>{if(drafts.size){e.preventDefault();e.returnValue="";}};
function store(key,item){
  if(item)drafts.set(key,item);else drafts.delete(key);
  if(drafts.size)window.addEventListener("beforeunload",leaving);
  else window.removeEventListener("beforeunload",leaving);
}
const missing=v=>!v?.replace(/[\s\p{Cf}]/gu,"");
function mount(ctx,main,d){
  if(d.missing||old(d))return;
  const root=main.querySelector(".agreement"),q=s=>root.querySelector(s);
  const r=d.record,s=d.study,ops=actions(d);
  const scope=JSON.stringify([d.workspaceId,s.id,r?.id||"new"]),base=version(d);
  const key=op=>JSON.stringify([scope,base,op]);
  const editor=q("[data-ag-editor]"),aside=q("[data-ag-drafts]"),warn=q("[data-ag-warn]");
  let op,form,blocked=false,sending=false,disposed=false,request=0,observer,completed=false;
  let variants,confirmed;
  const live=()=>root.isConnected&&!disposed;
  function explain(message,stale=false){
    if(!live())return;
    blocked||=stale;
    warn.textContent=message;
    warn.hidden=false;
    if(blocked){
      const reload=document.createElement("button");
      reload.type="button";reload.className="btn sm";reload.textContent="保留输入，读取最新记录";
      reload.onclick=()=>ctx.reload();
      warn.append(" ",reload);
      if(form)form.elements.checked.checked=false;
      update();
    }
  }
  function buttons(){
    for(const b of root.querySelectorAll("[data-ag-op]")){
      const action=b.dataset.agOp;
      b.setAttribute("aria-pressed",String(action===op));
      b.classList.toggle("ag-dirty",drafts.has(key(action)));
      b.disabled=sending||blocked;
    }
  }
  function pending(){
    buttons();
    const entries=[...drafts].filter(([,item])=>item.scope===scope);
    aside.innerHTML=entries.length?`<section class="card ag-side"><h3>未提交的输入</h3>
      ${entries.map(([,item],i)=>`<details>
        <summary>${opNames[item.op]} · ${item.base!==base?"旧稿，仅供核对":"本页暂留"}</summary>
        ${item.unresolved?"<p>上次提交未收到确认。请先核对是否已入库。</p>":""}
        ${Object.entries(item.values).filter(([,v])=>v).map(([key,val])=>`<p><b>${names[key]}</b> ${key==="decision"?decisionNames[val]:esc(val)}</p>`).join("")}
        <button type="button" class="btn sm" data-ag-discard="${i}">放弃这份输入</button>
      </details>`).join("")}</section>`:"";
    aside.onclick=async e=>{
      const b=e.target.closest("[data-ag-discard]");
      if(!b||sending)return;
      const [id,item]=entries[Number(b.dataset.agDiscard)];
      if(!await confirmDialog({title:"放弃未提交的输入？",message:"只放弃本标签页内这份输入，已保存的版本不会改变。",confirmText:"放弃输入"}))return;
      if(!live()||drafts.get(id)!==item||sending)return;
      store(id,null);
      if(id===key(op))edit(op);else pending();
    };
  }
  const field=n=>form?.elements.namedItem(n);
  const value=n=>field(n)?.value||"";
  const values=()=>Object.fromEntries(Object.keys(names).filter(field).map(k=>[k,value(k)]));
  const signature=()=>JSON.stringify([op,values(),value("verifiedBy")]);
  function remember(){
    if(!form||sending)return;
    const data=values(),id=key(op),last=drafts.get(id);
    if(JSON.stringify(last?.values)===JSON.stringify(data))return;

    const keep=last?.unresolved||Object.values(data).some(Boolean);
    store(id,keep?{...last,scope,op,base,values:data,variants}:null);
    pending();
  }
  function check(){
    if(blocked)return "请先读取最新记录。";
    if(sending)return "正在保存…";
    const need=meeting(op)?[...agenda]:["note"];
    if(op==="correct")need.push("note");
    if(op==="progress"||meeting(op)&&value("decision")!=="decline")need.push(...steps);
    if(op==="deliver"){
      if(!value("verifiedBy"))return "请选择实际核对方式。";
      if(value("verifiedBy")==="unknown")return "请先回到「记录进展」。";
      need.push("proof");
    }
    for(const name of need){
      const v=value(name);
      if(missing(v))return "请填写"+names[name]+"。";
      if(name==="meeting"&&v>d.today)return "会议日期不能晚于今天。";
      if(name==="due"&&v<field("due").min)return op==="progress"?"约定日期应在今天或以后。":"约定日期不能早于会议。";
      if(field(name).maxLength>0&&v.length>field(name).maxLength)return names[name]+"过长。";
    }
    return "";
  }
  function update(){
    buttons();
    if(!form)return;
    const decision=value("decision"),next=form.querySelector(".ag-next");
    if(next){
      next.hidden=next.disabled=op!=="progress"&&!["try","defer"].includes(decision);
      field("due").min=op==="progress"?d.today:value("meeting");
      q("[data-ag-next]").textContent=op==="progress"?"接下来怎么做":decision==="defer"?"下次再议前，谁来准备什么？":"试行的下一步";
      const carry=q("[data-ag-carry]");
      if(carry)carry.disabled=steps.some(n=>value(n))||blocked||sending;
    }
    const ack=field("checked"),error=check();
    ack.disabled=!!error;
    q(".ag-confirm span").textContent=(meeting(op)?certify[decision]:certify[op])||"请先选择明确答复。";
    q("[data-ag-help]").textContent=error||(ack.checked?"已核对，保存后写入本机。":"请确认这次记录的依据。");
    q("[type=submit]").disabled=!!error||!ack.checked;
  }
  function edit(action){
    if(action&&!ops.includes(action))return;
    op=action;
    editor.innerHTML=op?formMarkup(d,op):"";
    form=editor.querySelector("form");
    pending();
    if(!form)return;
    const draft=drafts.get(key(op));
    confirmed=null;
    variants={...draft?.variants};
    if(draft){
      for(const [n,val] of Object.entries(draft.values))if(field(n))field(n).value=val;
      if(draft.inFlight)explain("上次提交仍在进行。请稍后重新读取，勿重复创建。",true);
      else if(draft.unresolved)explain("上次未收到确认。可核对后原样重试，切勿另建重复记录。");
    }
    let previous=value("decision");
    form.oninput=form.onchange=e=>{
      if(e.target===field("checked"))confirmed=e.target.checked?signature():null;
      else{
        if(e.target.name==="decision"&&previous!==value("decision")){

          if(previous){
            const fields=["outcome",...steps];
            variants[previous]=Object.fromEntries(fields.map(k=>[k,value(k)]));
            for(const key of fields)field(key).value=variants[value("decision")]?.[key]||"";
          }
          previous=value("decision");
        }
        field("checked").checked=false;
        if(e.target.name!=="verifiedBy")remember();
      }
      update();
    };
    const carry=q("[data-ag-carry]");
    if(carry)carry.onclick=()=>{
      if(carry.disabled)return;
      for(const n of steps)field(n).value=r[n];
      field("checked").checked=false;
      remember();update();
    };
    form.onsubmit=submit;
    update();
  }
  async function submit(event){
    event.preventDefault();
    if(!live()||!form||check()||!field("checked").checked||!form.reportValidity()||document.querySelector("[data-guide-stage]"))return;
    if(confirmed!==signature()){
      field("checked").checked=false;
      remember();update();return;
    }
    remember();
    const id=key(op),item=drafts.get(id);
    if(!item)return;
    const data=Object.fromEntries(Object.entries(item.values).map(([k,v])=>[k,v.trim()]));
    if(data.decision==="decline")for(const name of steps)data[name]="";
    item.requestId??=crypto.randomUUID();
    const body={workspaceId:d.workspaceId,studyId:s.id,stamp:s.stamp,op,checked:true,
      requestId:item.requestId,...(r?{id:r.id,revision:r.revision}:{}),...data};
    ++request;sending=true;form.inert=true;warn.hidden=true;item.inFlight=true;update();
    try{
      const saved=await post(api,body);
      if(!saved.record?.id||saved.workspaceId!==d.workspaceId||saved.study?.id!==s.id||
        r&&saved.record.id!==r.id)throw new Error("请回到列表核对版本。");
      if(drafts.get(id)===item)store(id,null);
      if(!live())return;
      completed=true;
      const show=()=>{
        if(!live()||document.querySelector("[data-guide-stage]"))return;
        observer?.disconnect();
        toastOk("本机已记录第 "+(saved.appliedRevision||saved.record.revision)+" 版");
        ctx.navigate(endpoint(saved.record.id),{replace:true});
      };

      if(document.querySelector("[data-guide-stage]")){
        observer=new MutationObserver(show);
        observer.observe(document.body,{childList:true});
      }else show();
    }catch(error){
      item.unresolved||=!error.status||error.status>=500;
      if(!live())return;
      field("checked").checked=false;
      for(const radio of form.querySelectorAll("[name=verifiedBy]"))radio.checked=false;
      explain(item.unresolved?"暂时无法确认结果，请保留原输入，核对后原样重试。":errMessage(error),[404,409,412].includes(error.status));
      pending();
    }finally{
      item.inFlight=false;
      if(live()&&!completed){
        sending=false;form.inert=false;update();
      }
    }
  }

  async function verify(){
    if(!live()||document.hidden||blocked||sending||document.querySelector("[data-guide-stage]"))return;
    const token=++request;
    try{
      const fresh=await get(d.url);
      if(live()&&token===request&&(fresh.workspaceId!==d.workspaceId||version(fresh)!==base))
        explain("会议记录、日期或专题依据有变化。请重新核对。",true);
    }catch{if(live()&&token===request)explain("暂时无法核对最新版本。请保留输入并重试。",true);}
  }
  const remembered=ops.find(action=>drafts.has(key(action)));
  edit(remembered||ops.find(action=>["create","progress","recheck"].includes(action)));
  root.addEventListener("click",e=>{
    const b=e.target.closest("[data-ag-op]");
    if(!b||b.disabled||sending||blocked||b.dataset.agOp===op)return;
    warn.hidden=true;
    edit(b.dataset.agOp);
  });
  window.addEventListener("focus",verify);
  document.addEventListener("visibilitychange",verify);
  ctx.onCleanup(()=>{
    disposed=true;observer?.disconnect();
    window.removeEventListener("focus",verify);
    document.removeEventListener("visibilitychange",verify);
  });
}

export const agreementView={
  title:"业务约定",subtitle:"核对会上决定，追踪下一步与实际交付",
  skeleton:()=>'<div class="skeleton" style="height:270px"></div>',
  load,render,mount
};
