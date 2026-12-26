import {post,esc,errMessage,toastOk,toastErr,confirmDialog} from "./core.js";
import {openBriefStage} from "./briefStage.js";

const fields=[
  ["ask","希望业务方做的决定","例如，是否同意选两批同规格订单，先对照两周？"],
  ["scope","目前看到的业务影响","只写获准转述的现象，标明观察时间和样本范围。"],
  ["unknown","还缺什么证据","哪些是当事人的说法？需要哪些记录，什么情况会推翻它？"],
  ["test","建议尝试","谁来协调、先试什么、遇到什么会停止？"],
  ["measure","回看方式","怎样比较前后变化？同时检查哪些额外代价？"],
  ["when","计划回看日","日期未定时可留空。"]
];
const kinds={name:"姓名",alias:"别名",employee:"工号",speaker:"发言人",phone:"电话",email:"邮箱",idcard:"证件号",quote:"与摘录连续相同的文字"};
const title="业务讨论稿";
const notice="供讨论。所列影响与解释仍需验证，试验方案尚待相关方确认。";
const short=s=>({ask:s.title,test:s.notes.test,measure:s.notes.measure,when:s.due});
const fingerprint=f=>JSON.stringify(fields.map(([k])=>f[k]||""));
const unavailable=d=>d.study.state==="closed"||d.passages.some(t=>t.unavailable);
const sections=f=>[{label:title,text:notice},...fields.filter(([k])=>f[k].trim()).map(([k,label])=>({label,text:f[k].trim()}))];
const savingLabel=d=>d.saved?`本机私稿 · 第 ${d.revision} 版${d.saved.stale?" · 来源已变":""}`:"未保存";
const safety="本机仅匹配已知标识和部分连续原话。角色、时间、事件细节的组合也可能指向个人，请再人工核对。";
export function discussion(ctx,d){
  const s=d.study,fill=short(s),closed=s.state==="closed";
  return `<section class="discussion">
    <div class="no-print bd-top">
      <a href="#/studies/${encodeURIComponent(s.id)}">← 返回私人专题</a>
      <div><span data-saving>${savingLabel(d)}</span>
        <button type="button" class="btn sm" data-recall ${d.saved?"":"hidden"}>打开私稿</button>
        <button type="button" class="btn sm" data-save-private ${closed?"hidden":""}>保存本机私稿</button></div>
    </div>
    <div class="no-print study-intro"><div><h2>准备业务讨论稿</h2>
      <p>只带入你选择的内容。离开前可主动保存到此专题，私稿随数据库备份保留。没有保存的编辑会清空。</p></div></div>
    ${unavailable(d)?`<div class="banner warn no-print">${closed?"专题已收起，请先回到专题重新打开。":"有摘录已失效。暂停输出，请回到专题核对原话。"}</div>`:""}
    <div data-bd-alert role="alert" class="banner warn no-print" hidden></div>
    <div class="discussion-columns">
      <form class="discussion-editor no-print" autocomplete="off">
        <h3>拟稿</h3><p>前三项必填。把观察和解释分开，给下一步留出判断空间。</p>
        ${fields.map(([k,label,hint],i)=>`<label>${label} ${i>=3?"<small>选填</small>":""}${fill[k]&&!unavailable(d)?`<button type="button" data-use="${k}" class="study-minor">从专题带入</button>`:""}
          <textarea name="${k}" class="input" rows="2" maxlength="600" placeholder="${hint}" spellcheck="false"></textarea></label>`).join("")}
      </form>
      <div class="discussion-copy">
        <div class="bd-check no-print">
          <div data-bd-state role="status"></div>
          <div data-bd-hits></div>
          <div class="row">
            <button class="btn sm" data-bd-mask hidden>替换标记内容</button>
            <button class="btn sm" data-bd-undo hidden>撤销替换</button>
            <button class="btn sm" data-bd-recheck hidden>重新检查</button>
          </div>
        </div>
        <div data-paper></div>
        <div class="no-print">
          <label><input type="checkbox" data-permission disabled> 已核对接收人、可转述范围和每一处可能识别个人的细节</label>
          <div class="study-flex"><button class="btn" disabled data-output="copy">复制讨论稿</button>
          <button class="btn" disabled data-output="print">打印 / 存 PDF</button>
          <button class="btn primary" disabled data-output="show">只展示讨论稿</button></div>
          <p class="help">${safety} 输出前请关闭浏览器打印页眉和页脚。</p>
        </div>
      </div>
    </div>
  </section>`;
}

function annotated(text,hits){
  let offset=0,result="";
  for(const h of hits){
    result+=esc(text.slice(offset,h.start))+`<mark>${esc(text.slice(h.start,h.end))}</mark>`;
    offset=h.end;
  }
  return result+esc(text.slice(offset));
}
function replace(text,hits){
  let offset=0,result="";
  for(const h of hits){
    result+=text.slice(offset,h.start)+(h.kind==="quote"?"〔请概括可转述的现象〕":"〔隐去〕");
    offset=h.end;
  }
  return result+text.slice(offset);
}
const complete=f=>fields.slice(0,3).every(([k])=>f[k].trim())&&!fields.some(([k])=>f[k].includes("〔请概括可转述的现象〕"));
const endpoint="/api/discussion";
export function mountDiscussion(ctx,root,d){
  const q=sel=>root.querySelector(sel),form=q("form"),paper=q("[data-paper]");
  const permitted=q("[data-permission]"),badges=q("[data-bd-hits]"),status=q("[data-bd-state]");
  const save=q("[data-save-private]"),recall=q("[data-recall]"),warn=q("[data-bd-alert]");
  const read=()=>Object.fromEntries(fields.map(([k])=>[k,form.elements[k].value]));
  const show=f=>{for(const [key] of fields)form.elements[key].value=f[key]||"";};
  let baseline=fingerprint(read());
  const base=()=>({workspaceId:d.workspaceId,studyId:d.study.id,stamp:d.stamp});
  const live=()=>root.isConnected&&!gone;
  const hitFor=(key)=>hits.filter(h=>h.field===key);
  let checking=0,preview=null,hits=[],timer,age,gone=false,showing=false,writing=false,sending=false;
  let beforeMask=null,recheck=false,stale=false;
  function clear(){
    ++checking;clearTimeout(timer);clearTimeout(age);
    hits=[];preview=null;permitted.checked=false;
    q("[data-bd-recheck]").hidden=true;
    q("[data-bd-mask]").hidden=true;
    badges.replaceChildren();
    root.querySelector(".bd-check").classList.remove("flagged");
  }
  function error(message,permanent=false){
    if(!live())return;
    clear();warn.textContent=message;warn.hidden=false;
    stale=stale||permanent;
    if(stale){
      warn.insertAdjacentHTML("beforeend",' 离开前请手动保留尚未保存的内容。<button type="button" class="btn sm" data-action="route:reload">重新读取</button>');
      recall.disabled=true;save.disabled=true;
      root.querySelectorAll("[data-use]").forEach(b=>b.disabled=true);
    }
    status.textContent="请重新核对";
    q("[data-bd-recheck]").hidden=stale||recheck;
    controls();
  }
  function render(f){
    const blocks=fields.filter(([k])=>f[k].trim()).map(([k,label])=>`<section data-section="${k}"><h3>${label}</h3><p>${annotated(f[k],hitFor(k))}</p></section>`);
    paper.innerHTML=`<h2>${title}</h2><p>${notice}</p>${blocks.join("")}`;
  }
  function current(p=preview){
    return !!(p&&p===preview&&live()&&!stale&&p.stamp===d.stamp&&p.until>Date.now()&&
      p.deadline>performance.now()&&fingerprint(p.fields)===fingerprint(read()));
  }
  function controls(){
    permitted.disabled=writing||sending||showing||!current();
    root.querySelectorAll("[data-output]").forEach(b=>b.disabled=permitted.disabled||!permitted.checked);
    save.disabled=writing||sending||showing||stale||!Object.values(read()).some(x=>x.trim());
    recall.disabled=writing||sending||showing||stale;
    q("[data-bd-undo]").hidden=!beforeMask||stale;
    form.inert=writing||sending;
  }
  async function check(f,id){
    if(!live()||id!==checking||stale)return;
    try{
      const result=await post(endpoint,{...base(),op:"check",fields:f});
      if(!live()||id!==checking||fingerprint(f)!==fingerprint(read()))return;
      if(!Array.isArray(result.hits))throw new Error("未取得可用的检查结果。");
      hits=result.hits;
      if(hits.length){
        root.querySelector(".bd-check").classList.add("flagged");
        status.textContent=`有 ${hits.length} 处需要改写，点标记定位原文`;
        badges.innerHTML=hits.map((h,i)=>`<button type="button" class="btn sm" data-hit="${i}">${i+1} · ${kinds[h.kind]||"请复核"}</button>`).join("");
        q("[data-bd-mask]").hidden=false;
      }else{
        if(!result.ticket||!Number.isFinite(Date.parse(result.expiresAt)))throw new Error("未取得本次检查凭证。");
        preview={fields:Object.freeze(f),ticket:result.ticket,stamp:d.stamp,until:Date.parse(result.expiresAt),deadline:performance.now()+600000};
        status.textContent="未匹配到已知标识。仍需逐项核对。";
        age=setTimeout(()=>error("本次检查已过十分钟，请重新检查。"),Math.max(0,preview.until-Date.now()));
      }
      render(f);
      controls();
    }catch(e){
      if(!live()||id!==checking)return;
      recheck=e.data?.error==="recheck_discussion";
      error(errMessage(e),e.status===409&&!recheck);
    }
  }
  function refresh(instant=false,undo=false){
    if(!live()||stale)return;
    clear();
    if(!undo)beforeMask=null;
    warn.hidden=true;
    const f=read();render(f);controls();
    if(unavailable(d))status.textContent="已暂停输出";
    else if(recheck)status.textContent="来源已更新。请核对当前资料，另存本机新版后再准备输出。";
    else if(!complete(f))status.textContent=Object.values(f).join("").includes("〔请概括可转述的现象〕")?"请用自己的话概括标记处的现象。":"填完前三项后，自动在本机检查可能暴露身份的内容。";
    else{
      status.textContent="正在本机检查…";
      const id=checking;
      timer=setTimeout(()=>check(f,id),instant?0:280);
    }
  }
  form.oninput=()=>refresh();
  form.onsubmit=e=>e.preventDefault();
  permitted.onchange=controls;

  async function saveDraft(){
    if(save.disabled||stale||!live())return;
    const f=read(),checked=!!(recheck||d.saved?.stale);
    if(checked&&!await confirmDialog({title:"核对后另存本机新版",message:"资料或来源已变化。请确认已逐段核对当前资料和可转述范围。保存不会恢复失效摘录。",confirmText:"已核对，另存新版"}))return;
    if(!live()||save.disabled||fingerprint(f)!==fingerprint(read()))return;
    writing=true;clear();controls();
    try{
      const result=await post(endpoint,{...base(),op:"save",revision:d.revision,checked,fields:f});
      if(!live())return;
      if(!result.saved||result.workspaceId!==d.workspaceId||result.study?.id!==d.study.id)throw new Error("未确认本次保存，请重新读取。");
      baseline=fingerprint(f);
      d=result;recall.hidden=false;recheck=!!d.saved.stale;
      q("[data-saving]").textContent=savingLabel(d);
      toastOk("本机私稿已保存，重新输出仍需核对");
      refresh(true);
    }catch(e){
      recheck=e.data?.error==="recheck_discussion";
      error(errMessage(e),e.status===409&&!recheck);
    }finally{writing=false;if(live())controls();}
  }
  async function output(kind){
    const p=preview;
    if(!current(p)||!permitted.checked||showing||writing||sending)return;
    const valid=async()=>{
      if(!current(p))return false;
      try{
        const result=await post(endpoint,{...base(),op:"validate",ticket:p.ticket});
        return result.ok===true&&current(p);
      }catch{return false;}
    };
    sending=true;controls();
    try{
      if(!await valid()){
        if(live()&&preview===p)error("稿件或来源可能已经变化，请重新检查。");
        return;
      }
      if(!permitted.checked||!current(p)||document.hidden)return;
      const pages=sections(p.fields);
      permitted.checked=false;
      if(kind==="show"){
        showing=true;
        const opened=openBriefStage({sections:pages,expiresAt:p.until,deadline:p.deadline,validate:valid,onReturn(){
          showing=false;if(live())refresh(true);
        }});
        if(!opened){showing=false;error("无法开始展示，请重新检查。");}
      }else if(kind==="copy"){
        await navigator.clipboard.writeText(pages.flatMap(x=>[x.label,x.text]).join("\n\n"));
        if(live())toastOk("已复制讨论稿。剪贴板内容由系统管理。");
      }else if(kind==="print"){

        render(p.fields);
        const prev=document.title,href=location.href,state=history.state;
        history.replaceState({guideReturn:"#/studies"},"",location.pathname+"#/prepare?standby=1");
        document.title=title;root.classList.add("printing");
        try{window.print();}finally{
          root.classList.remove("printing");
          if(live()){document.title=prev;history.replaceState(state,"",href);}
        }
      }
    }catch(e){if(live()){showing=false;toastErr(errMessage(e));}}
    finally{sending=false;if(live())controls();}
  }
  root.onclick=async e=>{
    const b=e.target.closest("button");
    if(!b||!live()||b.disabled||showing||writing||sending||stale)return;
    const {use,output:kind,hit}=b.dataset;
    if(use){
      const el=form.elements[use],text=short(d.study)[use];
      if(!el||!text)return;
      if(text.length>600)return toastErr("专题文字超过 600 字，请提炼后手动填写。");
      if(el.value.trim()&&!await confirmDialog({title:"替换这段文字？",message:"仅替换讨论稿中的这一项，不改动私人专题。",confirmText:"替换"}))return;
      if(!live()||stale)return;
      el.value=text;refresh();el.focus();
    }else if(hit!==undefined){
      const range=hits[hit];if(!range)return;
      const input=form.elements[range.field];
      input.focus();input.setSelectionRange(range.start,range.end);
    }else if(b.hasAttribute("data-bd-mask")&&hits.length){
      const original=read();
      for(const [k] of fields)form.elements[k].value=replace(original[k],hitFor(k));
      beforeMask=original;refresh(true,true);
    }else if(b.hasAttribute("data-bd-undo")&&beforeMask){show(beforeMask);refresh(true);}
    else if(b.hasAttribute("data-bd-recheck"))refresh(true);
    else if(b===save)await saveDraft();
    else if(b===recall&&d.saved){
      if(Object.values(read()).some(x=>x.trim())&&!await confirmDialog({title:"打开本机私稿？",message:"本页未保存的文字将被替换。",confirmText:"打开私稿"}))return;
      if(!live()||stale)return;
      show(d.saved.fields);baseline=fingerprint(read());recheck=d.saved.stale;refresh(true);form.elements.ask.focus();
    }else if(kind)await output(kind);
  };
  const conceal=()=>{
    if(!live()||showing)return;
    permitted.checked=false;controls();
  };
  ctx.protectEdits("业务讨论稿",()=>baseline!==fingerprint(read()),()=>writing||sending);
  window.addEventListener("blur",conceal);
  document.addEventListener("visibilitychange",conceal);
  ctx.onCleanup(()=>{
    gone=true;clear();beforeMask=null;
    window.removeEventListener("blur",conceal);document.removeEventListener("visibilitychange",conceal);
  });
  refresh();
}
