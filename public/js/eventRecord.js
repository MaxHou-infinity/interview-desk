export function recordFields(id) {
  return `<details class="basis-box" data-event>
    <summary>另行查验原件，确认事件并纳入累计</summary>
    <p class="proof-cue">请检查原件末尾、补充说明和最新版本，留意作废、更正、不同主体、数量与日期。如有冲突，请先暂停核实。</p>
    <div class="proof-grid">
      <p class="help">只接受出具方的原件。聊天、语音转写和截图不能独立作证。相同原件沿用相同编号，转交人不算出具方。</p>
      <label class="field">原件类型<select class="input" data-kind>
        <option value="">请选择</option><option value="ledger">业务台账</option>
        <option value="policy">正式文件</option><option value="signed">签署记录</option>
      </select></label>
      <label class="field">出具方<input class="input" data-issuer maxlength="60" placeholder="填写统一名称，如财务部"></label>
      <label class="field">原件编号<input id="${id}Source" class="input" maxlength="120" placeholder="原件名称及至少两位连续数字"></label>
      <label class="field">支持该事件的完整原文<textarea data-excerpt class="textarea" rows="3" maxlength="4000" placeholder="逐字摘录，保留条件、主体和否定。与正文一致，无需抄入分类及录音定位。"></textarea></label>
      <label class="field">事件主语<input data-subject class="input" maxlength="100" placeholder="原文中的明确主体"></label>
      <label class="field">原始来源编号<input data-origin class="input" maxlength="120" placeholder="重复转述使用同一原始来源编号"></label>
      <label class="field">完整原件上下文<textarea data-context rows="4" maxlength="8000" class="textarea" placeholder="包含支持事件的原文及必要上下文，不得删除限定"></textarea></label>
      <label class="field">来源独立性<select data-independence class="input"><option value="unknown">未知（不增加独立计数）</option><option value="independent">人工核实为独立来源</option></select></label>
      <label class="field">独立性依据<textarea data-independence-note class="textarea" rows="2" maxlength="500" placeholder="如独立来源，请说明如何排除共同上游"></textarea></label>
      <div role="alert" tabindex="-1" class="banner warn" hidden data-proof-error></div>
      <div role="status" data-proof-status></div>
      <label class="check"><input type="checkbox" id="${id}Fact">我已查验原件，确认原文支持整条内容，允许累计和后续分析引用。</label>
    </div>
  </details>
  <div data-proof-return hidden class="proof-cue">原件信息尚未提交。可重新展开核对，或<button class="btn xs" type="button" data-proof-skip>${id==="review"?"改为只核对发言":"改为仅保存备注"}</button></div>`;
}

export function recordInput(root) {
  const box=root.querySelector("[data-event]");
  if (!box?.open || !box.querySelector("input[type=checkbox]").checked) return {};
  return {
    source:box.querySelector("input[id$=Source]").value.trim(),
    eventRecord:{kind:box.querySelector("[data-kind]").value,issuer:box.querySelector("[data-issuer]").value,
      excerpt:box.querySelector("[data-excerpt]").value,subject:box.querySelector("[data-subject]").value,
      originId:box.querySelector("[data-origin]").value,sourceContext:box.querySelector("[data-context]").value,
      assertionKind:"event",independence:box.querySelector("[data-independence]").value,
      independenceNote:box.querySelector("[data-independence-note]").value,checked:true}
  };
}

export function watchProof(root,onChange){
  const box=root.querySelector("[data-event]");
  if(!box){onChange({event:false,pending:false});return ()=>false;}
  const q=s=>box.querySelector(s),tick=q('[type="checkbox"]');
  const status=q("[data-proof-status]"),back=root.querySelector("[data-proof-return]");
  const fields=[["[data-kind]","原件类型"],["[data-issuer]","出具方"],['input[id$="Source"]',"原件编号"],
    ["[data-excerpt]","完整原文"],["[data-subject]","事件主语"],["[data-origin]","原始来源编号"],["[data-context]","原件上下文"]];
  const v=sel=>q(sel).value.trim();
  let changed=false,skip=false;
  function refresh(){
    if(root.dataset.proofSaving)return true;
    const missing=fields.filter(([key])=>!v(key)).map(([,label])=>label);
    if(v("[data-independence]")==="independent"&&v("[data-independence-note]").replace(/\s+/gu," ").length<8)
      missing.push("独立性依据（至少 8 字）");
    const issue=missing.length?"还需填写"+missing.join("、")+"。":"请确认整份原件仍支持这句话。系统无法验证文件真伪。";
    tick.disabled=missing.length>0;
    if(tick.disabled||!box.open)tick.checked=false;
    const event=box.open&&tick.checked;
    const paused=!box.open&&changed&&!skip;
    status.textContent=issue;back.hidden=!paused;
    const pending=paused||box.open&&!event;
    onChange({event,pending});
    return pending;
  }
  box.addEventListener("toggle",()=>{
    if(box.open){skip=false;tick.checked=false;}
    refresh();
  });
  const input=e=>{
    q("[data-proof-error]").hidden=true;
    if(e.target===tick){refresh();return;}
    if(box.contains(e.target)){changed=true;skip=false;}
    if(box.open||!skip)tick.checked=false;
    refresh();
  };
  root.addEventListener("input",input);
  root.addEventListener("change",input);
  back.querySelector("button").onclick=()=>{skip=true;tick.checked=false;refresh();};
  refresh();
  return refresh;
}

export function lockProof(root,refresh,restore){
  root.dataset.proofSaving="true";
  const controls=[...root.querySelectorAll("select,textarea,input,button:not([data-cancel])")].filter(el=>!el.disabled);
  for(const c of controls)c.disabled=true;
  return ()=>{
    delete root.dataset.proofSaving;
    for(const c of controls)c.disabled=false;
    restore();
    refresh();
  };
}

export function proofError(root,message){
  const warning=root.querySelector("[data-event][open] [data-proof-error]");
  if(!root.isConnected||!warning)return false;
  const tick=root.querySelector("[data-event] [type=checkbox]");
  tick.checked=false;
  tick.dispatchEvent(new Event("change",{bubbles:true}));
  warning.textContent=message;
  root.querySelector("[data-proof-status]").textContent="请对照最新原件修正内容，重新核对后再提交。";
  warning.hidden=false;
  warning.focus();
  warning.scrollIntoView({block:"center"});
  return true;
}
