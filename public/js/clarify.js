import { recordFields, recordInput, watchProof, lockProof, proofError } from "./eventRecord.js";

import { on, get, post, esc, toastOk, toastErr, openModal, errMessage, busy, emit, fmtDateTime, discardEdits, state } from "./core.js";
import { render } from "./router.js";

const REL_LABEL = { conflict_number: "数字对不上", conflict_polarity: "说法相反", manual: "手动关联", clarifies: "澄清" };
const STATUS_LABEL = { candidate: "待核对", confirmed: "已确认差异", resolved: "已核实澄清", dismissed: "已排除" };
const STATUS_TONE = { candidate: "warn", confirmed: "danger", resolved: "accent", dismissed: "ghost" };
const CAT_LABEL = { identity: "名称与写法（人名 / 系统 / 工具）", transcript: "转写不清（仅参考）", business: "业务与组织事实" };

function reload() {
  emit("status:refresh");
  render({ keepScroll: true });
}

function statement(s){return esc(String(s||"").replace(/^\s*\*\*(事实|判断)\*\*\s*[：:]\s*/u,""));}
function sideHtml(x,side=""){
  const sess=encodeURIComponent(x.session_id);
  const href="#/sessions/"+sess+"?tab=items&focus="+encodeURIComponent(x.id);
  return `<div class="rp-side cf-side">
    <div class="cf-meta"><strong>${x.type==="fact"?"事实":"判断"}</strong>
      ${x.dept_tag?'<b>人工标记 · 暂停累计</b>':""}
      <span>${esc([x.speaker,x.date,x.timepoint].filter(Boolean).join(" · "))}</span>
    </div>
    <p>${statement(x.content)}</p>
    <div class="cf-row"><a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(x.session_title||"原场记录")} ↗</a>
      <button type="button" class="btn xs" data-action="item:evidence" data-id="${esc(x.id)}" data-session="${esc(x.session_id)}"
        data-tc="${esc(x.timepoint)}" data-text="${esc(String(x.content).slice(0,80))}">看原话</button>
      ${side&&x.hasProof?`<button type="button" class="btn xs" data-cf-proof="${side}" aria-expanded="false">看原件</button>`:""}
    </div>
    ${side?`<div data-cf-proof-box="${side}" hidden></div>`:""}
  </div>`;
}
const conflictLabel=l=>l.stale?"依据已变 · 待重核":STATUS_LABEL[l.status]||l.status;
const conflictSource=l=>l.relation==="manual"?"手动关联":"分析提出";
const conflictStatus=l=>`<span class="chip ${l.stale?"warn":STATUS_TONE[l.status]||"ghost"}">${esc(conflictLabel(l))}</span>`;
const conflictOpen=l=>["candidate","confirmed"].includes(l.status);
const inConflict=l=>!!(l.a.dept_tag||l.b.dept_tag);
function compared(l,detail=false){
  return `<div class="rp-columns">
    ${sideHtml(l.a,detail?"a":"")}
    <div class="rp-mid">${conflictStatus(l)}<span>${esc(REL_LABEL[l.relation]||l.relation)}</span></div>
    ${sideHtml(l.b,detail?"b":"")}
  </div>
  ${l.stale?'<p class="cf-notice">至少一端材料或版本有变化。旧处理结果不再沿用，请重新核对。</p>':""}
  ${l.status==="resolved"&&!l.stale&&l.clarification?
    `<div class="rp-reason"><b>已核澄清</b><span>${esc(l.clarification.content)}</span></div>`:""}`;
}
function briefText(s,n=36){
  const t=String(s||"").replace(/\*\*(事实|判断)\*\*/gu,"$1").replace(/\s+/g," ").trim();
  return t.length>n?t.slice(0,n)+"…":t;
}

export function conflictPair(link){
  if(!link?.a||!link.b||link.relation==="clarifies")return "";
  const id=esc(link.id),topic=briefText(link.a.content)+"  ↔  "+briefText(link.b.content);
  return `<details class="related-pair conflict rp-fold cf-pair" data-link-id="${id}" data-ui-key="conflict:${id}" data-ui-anchor="conflict:${id}">
    <summary class="rp-summary">
      ${conflictStatus(link)}<span class="rp-relation">${conflictSource(link)}</span>
      <span class="rp-topic" title="${esc(topic)}">${esc(topic)}</span>
      ${inConflict(link)?'<span class="chip warn">有人工标记</span>':""}
      <span class="rp-dates">${esc(link.a.date)} ↔ ${esc(link.b.date)}</span>
      <span class="rp-chev">对照</span>
    </summary>
    <div class="rp-body">${compared(link)}
      <div class="rp-actions">
        <span class="help">${inConflict(link)?"处理这一组不会解除条目标记。":"两条说法有差异，不说明哪一条属实。"}</span>
        <span class="spacer"></span>
        <button type="button" class="btn sm" data-action="link:decide" data-id="${id}" data-revision="${esc(link.revision)}">${conflictOpen(link)?"核对与追问":"查看处理"}</button>
      </div>
    </div>
  </details>`;
}

export function clarifyCard(x){
  return `<div class="item clarify"><p>${esc(x.content)}</p>
    <a href="#/sessions/${encodeURIComponent(x.session_id)}?tab=overview&amp;review=1">回到原场核对待核问题</a></div>`;
}
const clRead=id=>get("/api/sessions/"+encodeURIComponent(id)+"/clarifications");
const clCategory=t=>CAT_LABEL[t.category]||"未识别的待核类型";
const clVersion=t=>t.analysisVersion?`第 ${t.analysisVersion} 版`:"未匹配版本";
const clSource=t=>t.analysisId&&t.analysisVersion?
  `<a href="#/sessions/${encodeURIComponent(t.session_id)}?tab=doc&amp;ver=${t.analysisVersion}&amp;analysis=${encodeURIComponent(t.analysisId)}" target="_blank" rel="noopener noreferrer">回看${clVersion(t)} ↗</a>`:"";
const clAddress=t=>({
  workspaceId:state.workspaceId,sessionId:t.session_id,key:t.key,revision:t.revision,
  analysisId:t.analysisId,analysisVersion:t.analysisVersion,category:t.category,content:t.content
});
function clMatch(t,a){
  return t&&t.session_id===a.sessionId&&t.key===a.key&&t.content===a.content&&t.category===a.category&&
    t.analysisId===a.analysisId&&t.analysisVersion===a.analysisVersion&&!!t.revision&&t.revision===a.revision;
}
async function readQuestion(address){
  const current=await clRead(address.sessionId);
  if(!current.ok||current.sessionId!==address.sessionId||current.workspaceId!==address.workspaceId)return null;
  return current.items.find(t=>clMatch(t,address))||null;
}
function questionState(t){
  if(t.stale)return "依据变化 · 暂停";
  if(t.status==="dismissed")return "已取消";
  if(t.status==="open")return t.privateNote?"有私人备注 · 仍待核":"待核对";
  if(t.category==="transcript")return "已记转写说明 · 仅本场";
  if(t.category==="identity")return t.eligibleForReanalysis?"已记录写法对照":"写法对照 · 仅供回看";
  return t.eligibleForReanalysis&&t.hasProof?"原件已核":"仅供回看";
}
function clPending(t){
  return t.canAct&&t.status==="open"&&(!t.historical||t.recheckOnly);
}
export function clarificationItem(t){
  const {category:cat,key}=t;
  const attributes=`data-session="${esc(t.session_id)}" data-key="${esc(key)}" data-revision="${esc(t.revision)}"
    data-analysis="${esc(t.analysisId)}" data-version="${esc(t.analysisVersion)}" data-category="${esc(cat)}" data-content="${esc(t.content)}"`;
  const btn=(op,label,cls="")=>`<button type="button" class="btn xs ${cls}" data-action="clarify:${op}" ${attributes}>${label}</button>`;
  const raw=t.privateNote||(cat==="transcript"?t.note:"");
  const answer=t.status==="clarified"?
    (cat==="identity"?t.canonical_name:cat==="business"&&t.hasProof?t.note:""):"";
  const actions=[];
  if(t.revision&&t.key&&t.analysisId&&t.analysisVersion&&Object.hasOwn(CAT_LABEL,cat)){
    if(t.hasProof&&t.fact_id)actions.push(btn("proof","回查原件"));
    if(t.canReopen)actions.push(btn("reopen",t.historical||t.stale?"撤回旧决定":"重新打开","ghost"));
    if(clPending(t)){
      actions.push(cat==="identity"?btn("identity","核对写法"):btn("open",t.recheckOnly?"按原件重核":cat==="business"?"写澄清或备注":"写转写说明"));
      if(!t.historical&&!t.recheckOnly)actions.push(btn("dismiss","取消这条","ghost"));
    }
  }
  return `<div class="item cl-item ${cat==="business"?"clarify":""}" data-clarify-key="${esc(key)}" data-ui-anchor="clarify:${esc(key)}">
    <div class="item-meta"><span class="chip ghost">${esc(clCategory(t))}</span>
      <span class="chip ${t.eligibleForReanalysis?"accent":t.stale||t.status==="open"?"warn":"ghost"}">${esc(questionState(t))}</span>
      ${t.eligibleForReanalysis?'<span class="chip accent">可用于再分析</span>':""}${clSource(t)}
    </div>
    <div class="item-body">${esc(t.content)}</div>
    ${cat==="identity"&&t.variants?.length?`<p>${t.variants.map(v=>esc(v)).join(" / ")}${answer?" → "+esc(answer):""}</p>`:""}
    ${answer&&cat==="business"?`<p class="cl-answer">${esc(answer)}</p>`:""}
    ${raw?`<details class="cl-private" data-ui-key="private:${esc(key)}:${esc(t.revision)}"><summary>${cat==="transcript"?"本场转写说明":"本场私人备注"}</summary><p>${esc(raw)}</p></details>`:""}
    ${t.pauseReason?`<p class="cl-held">${esc(t.pauseReason)}</p>`:""}
    ${t.decided_at?`<small>${esc(fmtDateTime(t.decided_at))} · ${esc(t.decided_by||"人工处理")}</small>`:""}
    <div class="item-actions">${actions.join("")}</div>
  </div>`;
}
function clFields(t,action){
  if(action==="dismiss")return "<p>只取消这一题。不会把这句话当作已核实的事实。需要时可在本场重新打开。</p>";
  if(action==="reopen"){
    const old=t.historical||t.stale;
    return `<div class="banner warn">${t.hasProof?"此题对应的澄清事实将退出累计，依赖它的其他判断也可能暂停。":
      t.category==="identity"?"本场写法将不再作为澄清使用。已单独登记的全库别名仍会保留。":"这项处理将撤回。"}
      ${old?"历史记录不自动转成当前问题。":"本题将重新待核。"}</div>`;
  }
  if(action==="proof")return '<div data-cl-proof class="cl-answer" role="status">正在按当前版本核对原件…</div>';
  if(action==="identity")return `<div class="cl-identity">
    <p>确认这些写法指向同一对象。默认只用于本场再分析。选人须有题中写明的在册姓名，旧别名不能作为依据。</p>
    <div class="row">${t.variants.map((v,i)=>`<button class="btn sm" type="button" data-cl-variant="${i}">${esc(v)}</button>`).join("")}</div>
    <label class="field">本场标准写法<input class="input" id="clrCanonical" maxlength="40" placeholder="选择题中写法，或从下方选择在册员工" autocomplete="off" data-autofocus></label>
    <input id="clrPersonValue" type="hidden">
    <label class="field">按花名册核对 · 可选<input class="input" type="search" id="clrPerson" autocomplete="off" spellcheck="false" maxlength="100" placeholder="输入姓名、工号或部门"></label>
    <div data-cl-people></div>
    <div data-cl-picked hidden><span></span> <button type="button" class="btn xs" data-cl-clear>取消选人</button>
      <label class="check"><input type="checkbox" data-cl-alias> 另将题中写法登记为此人的全库别名。撤回本场澄清不会撤销此项登记。</label>
    </div>
  </div>`;
  const transcript=t.category==="transcript";
  const text=transcript?"转写说明 · 仅本场":"私人备注 · 问题仍待核";
  const prompt=transcript?"哪一句需要回听？不确定的地方请保留原样。":"还缺什么信息？找谁、看哪份原件可以核对？";
  const memo=t.recheckOnly?"":`<label class="field">${text}
    <textarea class="textarea" id="clrNote" maxlength="1000" rows="3" placeholder="${prompt}" autocomplete="off" spellcheck="false" data-autofocus>${esc(t.privateNote||"")}</textarea>
    <small>不进入累计或模型。${t.privateNote?"再次保存将更新本场备注。":""}</small></label>`;
  if(transcript)return memo;
  return memo+recordFields("clr").replace('<div class="proof-grid">',`<label class="field">独立核实的事件正文
    <textarea id="clrConclusion" class="textarea" rows="2" maxlength="1000" placeholder="只写这份原件直接支持的业务事件。私人备注不会带入。" spellcheck="false" autocomplete="off"></textarea></label>
    <div class="proof-grid">`);
}
function mountClNames(root,t,refresh,available,listeners){
  const q=s=>root.querySelector(s),canonical=q("#clrCanonical"),query=q("#clrPerson");
  const people=q("[data-cl-people]"),picked=q("[data-cl-picked]"),alias=q("[data-cl-alias]"),id=q("#clrPersonValue");
  const label=p=>[p.name,p.employee_id,p.dept_l1,p.dept_l2].filter(Boolean).join(" · ");
  const matches=p=>t.variants.includes(p.name);
  let seq=0,timer;
  function clear(){
    clearTimeout(timer);seq++;query.value="";people.replaceChildren();
  }
  function select(p=null,value=""){
    clear();id.value=p?.id||"";canonical.value=p?.name||value;
    canonical.readOnly=!!p;query.disabled=!!p;alias.checked=false;
    picked.hidden=!p;picked.querySelector("span").textContent=p?"已选 "+label(p):"";
    refresh();
  }
  for(const button of root.querySelectorAll("[data-cl-variant]")){
    button.onclick=()=>select(null,t.variants[Number(button.dataset.clVariant)]);
  }
  q("[data-cl-clear]").onclick=()=>{select();query.focus();};
  async function search(word,offset){
    const token=++seq;
    const fresh=()=>token===seq&&root.isConnected&&available()&&!id.value&&query.value.trim()===word;
    if(!fresh())return;
    people.textContent="正在查看在册员工…";
    try{
      const {rows,total}=await post("/api/clarifications/people",{q:word,offset,limit:8});
      if(!fresh())return;
      if(!rows.length){people.textContent="未找到对应的在册员工，请换个写法查找。";return;}
      people.innerHTML=`<div class="row">${rows.map((p,i)=>`<button data-cl-person="${i}" class="btn sm" type="button" ${matches(p)?"":"disabled"}>${esc(label(p))}${matches(p)?"":" · 题中未写明"}</button>`).join("")}</div>
        <div class="row"><span class="help">${offset+1}–${offset+rows.length} / ${total} 人</span>
          ${offset?'<button class="btn xs" data-prev>上一页</button>':""}
          ${offset+rows.length<total?'<button class="btn xs" data-next>下一页</button>':""}</div>`;
      people.querySelectorAll("[data-cl-person]").forEach((button,i)=>{button.onclick=()=>{if(fresh()&&matches(rows[i]))select(rows[i]);};});
      if(q("[data-prev]"))q("[data-prev]").onclick=()=>search(word,Math.max(0,offset-8));
      if(q("[data-next]"))q("[data-next]").onclick=()=>search(word,offset+rows.length);
    }catch(e){if(fresh())people.textContent=errMessage(e)+" 请重新查找。";}
  }
  query.oninput=e=>{
    const word=query.value.trim();
    clearTimeout(timer);seq++;people.replaceChildren();
    if(word&&!e.isComposing)timer=setTimeout(()=>search(word,0),200);
  };
  query.oncompositionend=()=>query.oninput({});
  listeners.signal.addEventListener("abort",()=>clearTimeout(timer));
  return clear;
}
function clAllowed(t,action){
  if(!t||!t.analysisId||!t.analysisVersion||!Object.hasOwn(CAT_LABEL,t.category))return false;
  if(action==="proof")return t.hasProof&&t.fact_id;
  if(action==="reopen")return t.canReopen;
  if(!clPending(t))return false;
  if(action==="dismiss")return !t.historical&&!t.recheckOnly;
  return action==="identity"?t.category==="identity":action==="open"&&t.category!=="identity";
}
const questionLabels={identity:"确认写法对照",open:"处理待核问题",reopen:"撤回这次处理",dismiss:"取消这条待核",proof:"回查澄清原件"};
async function openQuestion(el,action){
  const {session,key,revision,analysis,version,category,content}=el.dataset;
  const address={workspaceId:state.workspaceId,sessionId:session,key,revision,analysisId:analysis,analysisVersion:Number(version),category,content};
  const route=location.hash,token=++opening;
  const current=()=>el.isConnected&&token===opening&&location.hash===route&&!privacyOn();
  const restore=busy(el);
  let t;
  try{
    t=await readQuestion(address);
    if(!current())return;
    if(!clAllowed(t,action)){toastErr("这一题的内容、稿件或处理结果已变化，请看最新版本。");return reload();}
  }catch(e){if(current())toastErr(errMessage(e));return;}
  finally{restore();}
  const proof=action==="proof",identity=action==="identity";
  const listeners=new AbortController();
  let observer;
  openModal({protectEdits:"本场澄清",title:questionLabels[action],size:action==="open"&&category==="business"?"lg":"",
    body:`<div class="cl-box stack tight">
      <header><div class="row"><span class="chip ghost">${esc(clCategory(t))}</span>${clSource(t)}
        <a href="#/sessions/${encodeURIComponent(session)}?tab=transcript" target="_blank" rel="noopener noreferrer">看本场原话 ↗</a>
      </div><p>${esc(content)}</p></header>
      <div class="banner warn" data-cl-error hidden tabindex="-1" role="alert"></div>
      ${t.recheckOnly?'<p class="cl-held">历史原件只可按原记录重新核对。须再次录入原件和完整事实，不能改写成新口径。</p>':""}
      ${clFields(t,action)}
      <p class="help" data-cl-hint role="status"></p>
    </div>`,
    footer:`<button type="button" class="btn" data-cancel>关闭</button><span class="spacer"></span>
      ${proof?"":'<button type="button" class="btn primary" data-ok disabled>保存</button>'}`,
    onClose(){listeners.abort();observer?.disconnect();},
    onMount(root,handle){
      closeOnDeparture(handle,listeners);
      const q=s=>root.querySelector(s);
      const submit=q("[data-ok]"),hint=q("[data-cl-hint]"),err=q("[data-cl-error]"),box=q("[data-cl-proof]");
      const note=()=>q("#clrNote")?.value.trim()||"",conclusion=()=>q("#clrConclusion")?.value.trim()||"";
      const canonical=()=>q("#clrCanonical")?.value.trim()||"",person=()=>q("#clrPersonValue")?.value||"";
      const changedNote=()=>q("#clrNote")&&note()!==(t.privateNote||"").trim();
      let stopped=false,validating=false,saving=false,seq=0;
      const available=()=>!stopped&&!validating&&!saving&&!privacyOn();
      q("[data-cancel]").onclick=()=>handle.dismiss();
      if(t.recheckOnly&&q("[data-event]")){
        q("[data-event]").open=true;
        q("[data-proof-skip]").hidden=true;
      }
      function error(message){
        err.hidden=!message;err.textContent=message;
        if(message){err.focus();err.scrollIntoView({block:"nearest"});}
      }
      function controls({event,pending}){
        hint.textContent=stopped?"本题已暂停。":validating?"正在核对本场待核版本…":"";
        if(!submit||saving)return;
        submit.textContent=questionLabels[action];
        let needsInput=false,cue="";
        if(identity){
          needsInput=!person()&&!t.variants.includes(canonical());
          if(needsInput&&canonical())cue="请使用题中的原写法或从花名册明确选择。";
          if(person()&&q("[data-cl-alias]").checked)submit.textContent="确认并登记全库别名";
        }else if(action==="open"&&category==="transcript"){
          needsInput=!note();submit.textContent="只存本场转写说明";
        }else if(action==="open"){
          const formal=event||pending||t.recheckOnly;
          needsInput=formal?!event||!conclusion()||changedNote():!note()||!changedNote();
          submit.textContent=formal?"核实澄清并累计":"只存私人备注";
          if(formal&&changedNote())cue="请将私人备注和正式澄清分开保存。";
          else if(formal&&!conclusion())cue="请另填原件支持的完整事件，不能用私人备注替代。";
        }
        submit.disabled=!available()||pending||needsInput;
        if(!hint.textContent)hint.textContent=cue;
      }
      const refresh=q("[data-event]")?watchProof(root,controls):()=>{controls({event:false,pending:false});return false;};
      if(!q("[data-event]")){root.addEventListener("input",refresh);refresh();}
      const clearSearch=identity?mountClNames(root,t,refresh,available,listeners):()=>{};
      function stop(){
        stopped=true;validating=false;clearSearch();if(box)box.replaceChildren();
        refresh();error("问题、稿件、资料库或处理结果已变化，暂不能继续。输入仍在此窗口，请先保留需要的内容，再关闭并刷新。");
      }
      async function recheck(){
        const ticket=++seq;
        const live=()=>ticket===seq&&root.isConnected&&!privacyOn()&&!saving;
        validating=true;refresh();
        try{
          const record=proof?await get("/api/evidence/fact/"+encodeURIComponent(t.fact_id)+"/proof"):null;
          if(!live())return;
          const item=await readQuestion(address);
          if(!live())return;
          if(!clAllowed(item,action)||proof&&item.fact_id!==t.fact_id)return stop();
          if(proof){
            const p=record.proof;
            box.innerHTML=`<b>${esc(p.issuer)} · ${esc(p.source)}</b>
              <p>原始来源　${esc(p.originId||"未登记")} · ${p.independence==="independent"?"人工登记独立":"独立性未明"}</p>
              <p>支持原文　${esc(p.excerpt)}</p>
              <p>完整上下文　${esc(p.context||"未封存完整上下文，请另行查对。")}</p>`;
          }
          validating=false;refresh();
        }catch(e){if(live())stop();}
      }
      let hidden=privacyOn();
      function visibility(){
        if(hidden===privacyOn())return;
        hidden=privacyOn();
        if(stopped||saving)return;
        if(!hidden)return recheck();
        seq++;clearSearch();validating=true;
        if(box)box.replaceChildren();
        for(const c of root.querySelectorAll("#clrFact,[data-cl-alias]"))c.checked=false;
        refresh();
      }
      observer=new MutationObserver(visibility);
      observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
      document.addEventListener("visibilitychange",visibility,{signal:listeners.signal});
      if(proof){recheck();return;}
      submit.onclick=async()=>{
        if(refresh()||submit.disabled||!available())return;
        const decision=({dismiss:"dismissed",reopen:"reopen"})[action]||"clarified";
        const record=recordInput(root),createFact=!!record.eventRecord;
        const payload={...clAddress(t),decision,createFact,...record};
        if(identity)Object.assign(payload,{canonicalName:canonical(),personId:person()||null,addAliases:!!person()&&q("[data-cl-alias]").checked});
        if(action==="open")payload.note=createFact?conclusion():note();
        saving=true;error("");clearSearch();
        const unlock=lockProof(root,refresh,busy(submit,"保存中…"));
        try{
          const result=await post("/api/clarifications/resolve",payload);
          if(!root.isConnected)return;
          if(!result.ok)throw new Error("无法确认处理结果，请核对最新版本。");
          handle.close();
          toastOk(action==="open"&&!createFact?(category==="business"?"私人备注已保存，本题仍待核对。":"转写说明已保留在本场。"):result.note||"已保存本次处理。");
          reload();
        }catch(e){
          if(!root.isConnected)return;
          saving=false;unlock();
          if(closedVersion(e))return stop();
          if(!proofError(root,errMessage(e)))error(errMessage(e)+" 输入已保留。");
        }
      };
    }
  });
}
for(const action of Object.keys(questionLabels))on("clarify:"+action,el=>openQuestion(el,action));

function closeOnDeparture(handle,listeners){
  const route=location.hash;
  window.addEventListener("hashchange",()=>{
    if(!privacyOn()&&location.hash!==route&&!handle.pending())handle.close();
  },{signal:listeners.signal});
}
function refreshConflicts(){
  const page=document.querySelector("[data-cf-desk]");
  if(page){emit("status:refresh");page.dispatchEvent(new Event("cf:update"));}
  else reload();
}
const readPair=id=>get("/api/links/"+encodeURIComponent(id)).then(d=>d.link);
const privacyOn=()=>document.hidden||document.body.classList.contains("pc-covered");
const stopMessage="关联、资料库或一端的材料已经变化。已保留本页输入，请重新打开核对。";
function closedVersion(e){return [404,409,412].includes(e?.status)||e?.data?.error==="stale";}
function linkInputs(link){
  if(!conflictOpen(link))return `<p class="help">重新打开后将作为候选重新核对。${link.status==="resolved"?"原澄清将退出累计，请先检查其引用。":""}</p>`;
  return `<label class="field"><b>私人追问或备注</b>
    <textarea class="textarea" id="lnkNote" rows="2" autocomplete="off" spellcheck="false" maxlength="1000"
      placeholder="可以分别问：当时说的是哪批、哪一天，按什么口径算？"></textarea>
    <span class="help">${link.privateNote?"将更新原备注。":""}仅存于这组关联，不会结束核对、解除标记或进入累计。</span></label>
    ${inConflict(link)?'<p class="cf-notice">有人工标记，暂不能把澄清写成事实。确实需要重查时，先将已确认的分歧退回候选。逐组处理后，回原场解除标记、重核材料，再作比对。</p>':
      recordFields("lnk").replace('<div class="proof-grid">',`<label class="field">单独填写原件支持的事实
        <textarea id="lnkEvent" class="textarea" rows="2" autocomplete="off" maxlength="1000" placeholder="只填可从原件直接核对的内容。私人备注不会带入。"></textarea></label>
        <div class="proof-grid">`) }`;
}

let opening=0;
async function openLinkModal(id,trigger){
  const token=++opening,url=location.hash;
  const current=()=>token===opening&&location.hash===url&&trigger.isConnected&&!privacyOn();
  const reset=busy(trigger);
  let link;
  try{
    link=await readPair(id);
    if(!current())return;
    if(!link?.revision||!link.a?.revision||!link.b?.revision||link.id!==id||link.relation==="clarifies"||
      (trigger.dataset.revision&&link.revision!==trigger.dataset.revision)){
      toastErr("关联或材料已变化，请先看最新版本。");
      return refreshConflicts();
    }
  }catch(e){if(current())toastErr(errMessage(e));return;}
  finally{reset();}
  const open=conflictOpen(link);
  const same=x=>x&&x.id===link.id&&x.revision===link.revision&&x.a?.revision===link.a.revision&&x.b?.revision===link.b.revision;
  const listeners=new AbortController();
  let observer;
  openModal({protectEdits:"关联核对",title:"核对两边的说法 · "+conflictSource(link),size:"lg",
    body:`<div class="stack tight cf-modal">
      <div data-cf-error role="alert" class="cf-error banner warn" tabindex="-1" hidden></div>
      <div data-cf-panel class="related-pair conflict rp-modal-pair">${compared(link,true)}</div>
      ${link.privateNote||link.privateReason?`<details class="cf-private">
        <summary>查看本组私人记录${link.stale?" · 旧版，仅供回看":""}</summary>
        ${link.privateReason?`<p><b>关联说明</b>　${esc(link.privateReason)}</p>`:""}
        ${link.privateNote?`<p><b>私人备注</b>　${esc(link.privateNote)}</p>`:""}</details>`:""}
      ${linkInputs(link)}
      <label class="check cf-check"><input type="checkbox" data-cf-reviewed>
        我已核对本组的对象、时间和口径。确认差异不等于确认哪一方属实。</label>
      <p class="help" data-cf-hint role="status"></p>
    </div>`,
    footer:`<button type="button" class="btn" data-cancel>关闭</button><span class="spacer"></span>
      ${open?`<button class="btn" data-dismiss>排除这组</button>
        ${link.status==="candidate"?'<button class="btn" data-confirm>确认有差异</button>':'<button class="btn" data-reopen>退回候选</button>'}
        <button class="btn primary" data-clarify>只存私人备注</button>`:
        '<button class="btn" data-reopen>重新打开为候选</button>'}`,
    onClose(){listeners.abort();observer?.disconnect();},
    onMount(root,handle){
      const q=s=>root.querySelector(s);
      const checked=q("[data-cf-reviewed]"),err=q("[data-cf-error]"),panel=q("[data-cf-panel]");
      const note=()=>q("#lnkNote")?.value.trim()||"",eventText=()=>q("#lnkEvent")?.value.trim()||"";
      const proofBoxes=()=>root.querySelectorAll("[data-cf-proof-box]");
      let stopped=false,saving=false,validating=false,proofRead=0,verification=0;
      q("[data-cancel]").onclick=()=>handle.dismiss();
      closeOnDeparture(handle,listeners);
      const error=msg=>{err.hidden=!msg;err.textContent=msg;if(msg){err.focus();err.scrollIntoView({block:"nearest"});}};
      function controls({event,pending}){
        const wait=stopped||saving||validating||pending||privacyOn();
        const clarify=q("[data-clarify]");
        if(clarify){
          clarify.disabled=wait||(event?(!eventText()||!!note()):!note());
          clarify.textContent=pending?"请先核对原件":event?"核实澄清并累计":"只存私人备注";
        }
        for(const btn of root.querySelectorAll("[data-confirm],[data-dismiss],[data-reopen]"))
          btn.disabled=wait||event||!!note()||!checked.checked;
        q("[data-cf-hint]").textContent=stopped?"当前版本已暂停处理。":validating?"核对双方版本…":
          note()&&(pending||event)?"请分开保存私人备注与正式澄清。":
          event?"只会累计单独填写的事实，无法由系统验证原件真伪。":
          note()?"为保留你的输入，请先存下这条备注。":
          open?"不同批次或口径能解释差异时，可排除本组。每组单独处理，条目标记仍保留。":"请核对材料后再重新打开。";
      }
      const refresh=q("[data-event]")?watchProof(root,controls):()=>{controls({event:false,pending:false});return false;};
      if(!q("[data-event]")){root.addEventListener("input",refresh);refresh();}
      function clearProofs(){
        ++proofRead;
        for(const box of proofBoxes()){box.hidden=true;box.replaceChildren();}
        for(const b of root.querySelectorAll("[data-cf-proof]")){
          b.textContent="看原件";b.setAttribute("aria-expanded","false");
        }
      }
      function stop(){
        stopped=true;validating=false;clearProofs();panel.hidden=true;
        if(q(".cf-private"))q(".cf-private").hidden=true;
        checked.checked=false;refresh();error(stopMessage);
      }
      for(const b of root.querySelectorAll("[data-cf-proof]")){
        b.onclick=async()=>{
          const side=b.dataset.cfProof,x=link[side];
          const box=q('[data-cf-proof-box="'+side+'"]');
          const opened=!box.hidden;
          clearProofs();
          if(opened||saving||stopped||validating||privacyOn())return;
          const seq=proofRead;
          b.setAttribute("aria-expanded","true");b.textContent="收起原件";
          box.hidden=false;box.textContent="正在核对已封存的原件…";
          const live=()=>root.isConnected&&seq===proofRead&&!privacyOn()&&!saving;
          try{
            const {proof}=await get("/api/evidence/"+encodeURIComponent(x.type)+"/"+encodeURIComponent(x.id)+"/proof");
            if(!live())return;
            const fresh=await readPair(id);
            if(!live())return;
            if(!same(fresh))return stop();
            box.innerHTML=`<div class="cf-proof">
              <p><b>${esc(proof.issuer)} · ${esc(proof.source)}</b></p>
              <p>来源编号　${esc(proof.originId||"未登记")} · ${proof.independence==="independent"?"人工登记独立":"独立性未明"}</p>
              <p>${esc(proof.context||"未封存完整上下文，请另行查对。")}</p>
            </div>`;
          }catch(e){if(live()){if(closedVersion(e))stop();else box.textContent=errMessage(e);}}
        };
      }
      let hidden=privacyOn();
      function visibility(){
        if(hidden===privacyOn())return;
        hidden=privacyOn();clearProofs();
        if(stopped||saving)return;
        const token=++verification;
        panel.hidden=true;
        if(q(".cf-private"))q(".cf-private").hidden=true;
        checked.checked=false;
        const tick=q("#lnkFact");
        if(tick)tick.checked=false;
        validating=true;refresh();
        if(hidden)return;
        readPair(id).then(fresh=>{
          if(token!==verification||!root.isConnected)return;
          if(!same(fresh))return stop();
          validating=false;panel.hidden=false;
          if(q(".cf-private"))q(".cf-private").hidden=false;
          refresh();
        }).catch(()=>{if(token===verification&&root.isConnected)stop();});
      }
      observer=new MutationObserver(visibility);
      observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
      document.addEventListener("visibilitychange",visibility,{signal:listeners.signal});
      window.addEventListener("blur",clearProofs,{signal:listeners.signal});
      const decide=async(decision,btn)=>{
        if(refresh()||btn.disabled||stopped||saving||validating||privacyOn())return;
        const proof=decision==="clarify"?recordInput(root):{};
        const value=decision==="clarify"?(proof.eventRecord?eventText():note()):"";
        if(decision==="clarify"&&!value)return;
        if(decision!=="clarify"&&(!checked.checked||note()))return;
        clearProofs();error("");
        saving=true;
        const unlock=lockProof(root,refresh,busy(btn,"保存中…"));
        try{
          const result=await post("/api/links/"+encodeURIComponent(id)+"/decide",{
            decision,revision:link.revision,versions:[link.a.revision,link.b.revision],
            note:value,...proof,createFact:!!proof.eventRecord
          });
          if(!root.isConnected)return;
          if(!result.ok)throw new Error("未能确认处理结果，请核对最新关联。");
          handle.close();
          toastOk(decision==="clarify"&&!proof.eventRecord?"私人备注已保存，处理状态不变。":result.note||"已处理这一组");
          refreshConflicts();
        }catch(e){
          if(!root.isConnected)return;
          saving=false;unlock();
          if(closedVersion(e))return stop();
          if(!proofError(root,errMessage(e)))error(errMessage(e)+" 本页输入已保留。");
        }
      };
      for(const type of ["confirm","dismiss","clarify","reopen"]){
        const button=q("[data-"+type+"]");if(button)button.onclick=()=>decide(type,button);
      }
    }
  });
}
on("link:decide",el=>openLinkModal(el.dataset.id,el));

export function openManualLinkModal({type,id,revision,content,sessionId}){
  if(!revision||!id||!["fact","judgment"].includes(type))return toastErr("缺少当前条目版本，请刷新后再关联。");
  let sequence=0,timer,observer;
  const listeners=new AbortController(),limit=8;
  return openModal({protectEdits:"关联选择",title:"这条和哪一条需要一起核对？",size:"lg",
    body:`<div class="stack tight cf-manual">
      <div class="cf-original"><small>已标记 · ${type==="fact"?"事实":"判断"}</small><p>${statement(content)}</p></div>
      <div class="cf-row">
        <input type="search" class="input" id="mlQ" maxlength="100" aria-label="查找关联对象" placeholder="搜索正文、发言人或场次" spellcheck="false" autocomplete="off" data-autofocus>
        <label class="check"><input type="checkbox" id="mlSame"> 包含本场</label>
      </div>
      <div class="cf-row cf-pages"><span role="status" data-ml-count></span><span class="spacer"></span>
        <button class="btn sm" data-ml-prev>上一页</button>
        <button class="btn sm" data-ml-next>下一页</button>
      </div>
      <div data-ml-error class="cf-error banner warn" role="alert" hidden></div>
      <div id="mlList"></div>
      <input type="hidden" data-ml-selection>
      <label class="field">私人关联说明 · 可空
        <textarea id="mlReason" class="textarea" rows="2" maxlength="1000" autocomplete="off" spellcheck="false" placeholder="有哪处值得核对？只留在这组关联中。"></textarea>
      </label>
      <p class="help">只记录两条说法有差异，不表示任一方为真。原有人工标记仍在，私人说明不进入累计或模型。</p>
    </div>`,
    footer:`<button class="btn" data-skip>不关联，保留标记</button><span class="spacer"></span>
      <button class="btn primary" data-ok disabled>确认两条有分歧</button>`,
    onClose(){++sequence;clearTimeout(timer);listeners.abort();observer?.disconnect();},
    onMount(root,handle){
      const q=s=>root.querySelector(s);
      const search=q("#mlQ"),include=q("#mlSame"),list=q("#mlList"),ok=q("[data-ok]");
      const prev=q("[data-ml-prev]"),next=q("[data-ml-next]"),count=q("[data-ml-count]");
      const selection=q("[data-ml-selection]"),alert=q("[data-ml-error]"),reason=q("#mlReason");
      let rows=[],offset=0,picked=null,author=null,saving=false,stale=false,hidden=privacyOn();
      const warn=(text,retry=false)=>{
        alert.hidden=!text;alert.textContent=text;
        if(retry){
          const b=document.createElement("button");b.type="button";b.className="btn sm";b.textContent="重试";
          b.dataset.mlRetry="";b.onclick=()=>update(offset);alert.appendChild(b);
        }
      };
      function clear(){
        ++sequence;clearTimeout(timer);
        rows=[];picked=null;selection.value="";reason.disabled=!reason.value;
        list.replaceChildren();prev.disabled=next.disabled=ok.disabled=true;
      }
      function fail(e,reading){
        if(closedVersion(e)){
          clear();stale=true;count.textContent="需要重新打开";
          search.disabled=include.disabled=true;
          q(".cf-original").hidden=true;
          warn(stopMessage);
        }else warn(errMessage(e)+(reading?"":" 资料已保留，请核对后重试。"),reading);
      }
      function update(start=0,delay=0,retained=null){
        if(stale||saving)return;
        clear();warn("");
        if(privacyOn())return;
        const token=sequence;
        const body={type,id,revision,q:search.value.trim(),includeSame:include.checked,offset:start,limit};
        const live=()=>token===sequence&&root.isConnected&&!privacyOn();
        offset=start;count.textContent="查找中…";
        timer=setTimeout(async()=>{
          try{
            const result=await post("/api/links/options",body);
            if(!live())return;
            if(!result.ok||!Array.isArray(result.rows)||!Number.isInteger(result.total))
              throw new Error("无法核对当前可关联条目。");
            const total=result.total;
            if(start&&start>=total)return update(Math.max(0,Math.floor((total-1)/limit)*limit));
            rows=result.rows.filter(r=>r.revision&&!(r.id===id&&r.type===type)&&(body.includeSame||r.session_id!==sessionId));
            prev.disabled=!start;next.disabled=start+limit>=total;
            count.textContent=total?`${total} 条可选 · 第 ${start/limit+1} / ${Math.ceil(total/limit)} 页`:"没有可选条目，试试其他关键词或包含本场。";
            list.innerHTML=rows.map(r=>`<button type="button" data-pick="${esc(r.id)}" data-type="${esc(r.type)}" aria-pressed="false">
              <small>${r.type==="fact"?"事实":"判断"}${r.tag?" · 有标记，暂停累计":""} · ${esc([r.speaker,r.date,r.session_title].filter(Boolean).join(" · "))}</small>
              <span>${statement(r.content)}</span></button>`).join("");
            if(retained){
              const i=rows.findIndex(r=>r.id===retained.id&&r.type===retained.type&&r.revision===retained.revision);
              if(i>=0)select(i);else warn("刚才选中的条目已变化，请重新选择。");
            }
          }catch(e){if(live()){count.textContent="暂时无法查找";fail(e,true);}}
        },delay);
      }
      async function select(index){
        const target=rows[index],token=sequence;
        if(!target)return;
        if(author&&reason.value&&(target.id!==author.id||target.type!==author.type||target.revision!==author.revision)){
          if(!await discardEdits("上一组的私人关联说明"))return;
          if(token!==sequence||!root.isConnected||stale||saving||privacyOn())return;
          reason.value="";
        }
        author=picked=target;reason.disabled=false;selection.value=picked.id;
        [...list.children].forEach((el,i)=>el.setAttribute("aria-pressed",String(index===i)));
        ok.disabled=false;
      }
      list.onclick=e=>{
        const el=e.target.closest("[data-pick]");
        if(el&&!saving&&!stale)select([...list.children].indexOf(el));
      };
      prev.onclick=()=>update(Math.max(0,offset-limit));
      next.onclick=()=>update(offset+limit);
      search.oninput=e=>{if(!e.isComposing)update(0,200);};
      search.oncompositionstart=()=>{clear();count.textContent="输入完成后检索";};
      search.oncompositionend=()=>update(0,200);
      include.onchange=()=>update();
      q("[data-skip]").onclick=()=>handle.dismiss();
      closeOnDeparture(handle,listeners);
      const visibility=()=>{
        if(hidden===privacyOn())return;
        hidden=privacyOn();
        if(stale||saving)return;
        q(".cf-original").hidden=hidden;
        if(hidden){++sequence;clearTimeout(timer);list.replaceChildren();ok.disabled=true;}
        else update(offset,0,picked);
      };
      observer=new MutationObserver(visibility);
      observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
      document.addEventListener("visibilitychange",visibility,{signal:listeners.signal});
      ok.onclick=async()=>{
        if(!picked||saving||stale||ok.disabled||privacyOn())return;
        saving=true;
        const unlock=lockProof(root,()=>{},busy(ok,"关联中…"));
        try{
          const result=await post("/api/links/manual",{aType:type,aId:id,bType:picked.type,bId:picked.id,
            versions:[revision,picked.revision],reason:reason.value.trim()});
          if(!root.isConnected)return;
          if(!result.ok)throw new Error("未能确认关联结果。");
          handle.close();
          toastOk("已记录分歧。可在「冲突核对」继续追问。");
          refreshConflicts();
        }catch(e){if(root.isConnected){saving=false;unlock();fail(e,false);}}
      };
      update();
    }
  });
}

export { REL_LABEL, STATUS_LABEL, STATUS_TONE, CAT_LABEL };
