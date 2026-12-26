import {RELEASE} from "./release.js";
import {get,post,esc,on,state,openModal,toastOk,toastErr,errMessage,busy} from "./core.js";
import {render} from "./router.js";
const names={candidate_note:"共同备注 · 非证据",hypothesis:"待验证假设",evidence:"证据核对",next:"下一步",result:"验证结果",reopen:"重新打开"};
export function issueSection(issues,scope,key,readOnly=false) {
  if(!key || state.status?.appVersion!==RELEASE)return "";
  return `<section class="card pad"><div class="row"><h3>组织议题 · 行动闭环</h3><span class="spacer"></span><button class="btn sm" ${readOnly?"disabled":""} data-action="issue:new" data-scope="${esc(scope)}" data-key="${esc(key)}">新建议题</button></div>
    <p class="help">议题供 HR 手工跟进。只可引用当前版本的已核证据。假设、行动和结果留在这里，不送入模型。</p>
    ${issues.map(i=>`<details data-ui-key="issue:${esc(i.id)}"><summary>${esc(i.title)} · ${i.needsReview?"依据需复核":i.candidateNeedsReview?"候选来源已变化":i.status==="reviewed"?"已记录结果":"跟进中"}</summary>
      ${i.events.map(e=>`<div class="basis-box"><b>${esc(names[e.kind]||e.kind)} · ${esc(e.created_at.slice(0,10))}</b><p>${esc(e.note)}</p>
      ${e.refs.map(r=>`<p class="help">${r.direction==="supports"?"支持":"反对"} · ${r.available?"已核实":"已失效或待核"} · ${esc(r.content||"原记录不可用")} ${r.session_id?`<a href="#/sessions/${esc(r.session_id)}?tab=items&focus=${esc(r.id)}">原记录 ↗</a>`:""}</p>`).join("")}
      ${(e.candidate_refs||[]).map(r=>`<p class="help">候选指针 · 非证据 · ${r.available?"当前版本":"已变化，需重新关联"} · ${esc(r.content)} ${r.available&&r.session_id&&r.type!=="question"?`<a href="#/sessions/${esc(r.session_id)}?tab=${r.type==="action"?"actions":"items"}&focus=${esc(r.id)}">候选记录 ↗</a>`:""}</p>`).join("")}
      ${e.action_id?`<span class="chip">${e.action_available?"关联已核承诺":"关联承诺需复核"}</span>`:""}</div>`).join("")}
      <button class="btn xs" ${readOnly?"disabled":""} data-action="issue:event" data-id="${esc(i.id)}" data-updated="${esc(i.updated_at)}" data-scope="${esc(scope)}" data-key="${esc(key)}">记录进展</button></details>`).join("")||'<p class="dim">还没有人工追踪的议题。</p>'}</section>`;
}
on("issue:new",el=>{
  openModal({protectEdits:"议题",title:"新建待验证议题",body:`<div class="stack"><label class="field">议题标题<input class="input" id="issueTitle" maxlength="100"></label><label class="field">待验证假设<textarea class="textarea" id="issueHyp"></textarea></label><label class="field">下一步<textarea class="textarea" id="issueNext"></textarea></label></div>`,
  footer:'<button class="btn primary" data-save>登记议题</button>',onMount(root,handle){const btn=root.querySelector("[data-save]");btn.onclick=async()=>{const restore=busy(btn);try{await post("/api/issues",{scope:el.dataset.scope,key:el.dataset.key,title:root.querySelector("#issueTitle").value,hypothesis:root.querySelector("#issueHyp").value,nextAction:root.querySelector("#issueNext").value});handle.close();toastOk("已建立人工议题");render({keepScroll:true});}catch(e){restore();toastErr(errMessage(e));}};}});
});
on("issue:event",async el=>{
  try {
    const issueData=await get("/api/issues/"+encodeURIComponent(el.dataset.scope)+"/"+encodeURIComponent(el.dataset.key));
    openModal({protectEdits:"进展",title:"记录议题进展",body:`<div class="stack"><label class="field">类型<select id="ieKind" class="input">${Object.entries(names).filter(([k])=>k!=="candidate_note").map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select></label>
    <label class="field">进展 / 验证说明<textarea id="ieNote" class="textarea"></textarea></label><label class="field">关联承诺（可选）<select id="ieAction" class="input"><option value="">不关联</option>${(issueData.actions||[]).map(a=>`<option value="${esc(a.id)}">${esc(a.status==="done"&&a.hasOutcome?"已完成有结果":a.status==="open"?"进行中":"无结果")} · ${esc(a.owner||"")} · ${esc(a.content)}</option>`).join("")}</select></label><p class="help">登记结果时，引用已核证据或已完成且有结果的承诺。变更后请重新打开核对。</p>
    <div class="stack">${(issueData.evidenceOptions||[]).map(r=>`<label class="field">${esc(r.content)} <select class="input" data-evidence="${esc(r.id)}" data-version="${esc(r.version)}"><option value="">不引用</option><option value="supports">支持</option><option value="opposes">反对</option></select></label>`).join("")}</div></div>`,
    footer:'<button class="btn primary" data-save>记录</button>',onMount(root,handle){const btn=root.querySelector("[data-save]");btn.onclick=async()=>{const restore=busy(btn);try{const refs=[...root.querySelectorAll("[data-evidence]")].filter(x=>x.value).map(x=>({id:x.dataset.evidence,version:x.dataset.version,direction:x.value}));await post("/api/issues/"+encodeURIComponent(el.dataset.id)+"/events",{kind:root.querySelector("#ieKind").value,note:root.querySelector("#ieNote").value,refs,actionId:root.querySelector("#ieAction").value||null,actionVersion:issueData.actions?.find(a=>a.id===root.querySelector("#ieAction").value)?.version,expectedUpdatedAt:el.dataset.updated});handle.close();toastOk("已登记进展");render({keepScroll:true});}catch(e){restore();toastErr(errMessage(e));}};}});
  }catch(e){toastErr(errMessage(e));}
});
