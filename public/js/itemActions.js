import { loadImpact, renderImpact } from "./views/impact.js";
import { recordFields, recordInput, watchProof, lockProof, proofError } from "./eventRecord.js";

import { state, on, get, post, patch, del, toast, toastOk, toastErr, openDrawer, openModal, confirmDialog, esc, icon, errMessage, busy, emit } from "./core.js";
import { render } from "./router.js";
import { inlineMd } from "./markdown.js";
import { renderTranscript, findSegmentByText, indexTranscriptStarts, scrollToSegment, timecodeToSeconds } from "./transcript.js";
import { editItem, evidenceLines } from "./itemEdit.js";
import { TAG_LABEL } from "./components.js";
import { openManualLinkModal } from "./clarify.js";
import { timepointLabels } from "./timecode.js";

function sessionFromHash() {
  const m = location.hash.match(/#\/sessions\/([^/?]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function openEvidence({ sessionId, timecodes = [], focus = "", text = "", title = "原文出处" }) {
  const drawer = openDrawer({ title, wide: true, body: `<div class="skeleton" style="height:260px"></div>` });
  try {
    const {transcript: parsed} = await get("/api/sessions/" + encodeURIComponent(sessionId) + "/transcript");
    if (!drawer.el.isConnected) return;
    const raw = Array.isArray(timecodes) ? timecodes.map(t => typeof t === "string" && t.trim() ? t : "?").join(" ") : timecodes;
    const labels = timepointLabels(raw);
    const {starts, unordered} = indexTranscriptStarts(parsed.segments);
    const groups = [...new Set(labels || [])].map(tc => ({tc, hits: starts.get(timecodeToSeconds(tc)) || []}));
    const missing = groups.filter(g => !g.hits.length).length;
    const repeated = groups.some(g => g.hits.length > 1);
    const state = !labels ? "invalid" : !labels.length ? "none" : missing ? "missing" : repeated ? "ambiguous" : "matched";
    const notes = [];
    if (!labels) notes.push("时间码格式有误，请对照原稿。");
    else if (!labels.length) notes.push("没有时间码，请在原文中查找。");
    else if (missing) notes.push(`${missing} 处时间未命中发言起点。`);
    if (repeated) notes.push("同一秒有多段发言，请逐段核对说话人。");
    if (unordered) notes.push("原文时间有倒序，按原稿顺序展示。");

    const target = focus ? groups.find(g=>g.tc === focus) : state === "matched" ? groups[0] : null;
    const initial = target?.hits.length === 1 ? target.hits[0] : -1;
    const buttons = groups.map(({tc,hits}) => {
      if (!hits.length) return `<span class="chip warn">${esc(tc)} · 未命中</span>`;
      return hits.map(i => {
        const speaker = parsed.segments[i].speaker || "未标注";
        const label = hits.length === 1 ? tc : tc + " · 第 " + (i+1) + " 段 " + speaker;
        return `<button type="button" class="tc" data-evidence-jump="${i}" title="第 ${i+1} 段 · ${esc(speaker)}">${esc(label)}</button>`;
      }).join("");
    }).join("");
    drawer.body.innerHTML = `
      <div data-evidence-state="${state}" style="position:sticky;top:-18px;padding-block:10px;z-index:1;background:var(--surface);max-height:42vh;overflow:auto">
        <div class="row">
          ${buttons}
          <span class="spacer" style="flex:1"></span>
          <a class="btn xs" href="#/sessions/${encodeURIComponent(sessionId)}?tab=transcript" data-action="evidence:close">打开完整文字稿</a>
        </div>
        ${notes.length ? `<p class="help" data-evidence-note>${esc(notes.join(" "))}</p>` : ""}
        <div class="row" style="margin-block:8px">
          <span class="muted" data-evidence-position role="status"></span>
          ${initial < 0 && text ? '<button class="btn xs" data-evidence-similar>按条目文字找相似片段</button>' : ""}
        </div>
        <div class="search-input">${icon("search", 14)}
          <input class="input" id="evidenceSearch" placeholder="在文字稿里搜…" autocomplete="off" />
        </div>
      </div>
      <div id="evidenceBody">${renderTranscript(parsed,{activeIndex:initial})}</div>`;
    const body = drawer.body.querySelector("#evidenceBody");
    const position = drawer.body.querySelector("[data-evidence-position]");
    const search = drawer.body.querySelector("#evidenceSearch");
    const show = i => {
      position.textContent = i < 0 ? "请结合上下文核对。" : "第 " + (i+1) + " 段 · 仅显示发言位置，请核对身份和原意。";
      if (i >= 0) scrollToSegment(body,i);
    };
    let timer;

    for (const button of drawer.body.querySelectorAll("[data-evidence-jump]")) {
      button.onclick = () => {
        clearTimeout(timer);
        if (search.value || body.querySelector("mark")) {
          search.value="";
          body.innerHTML=renderTranscript(parsed);
        }
        show(Number(button.dataset.evidenceJump));
      };
    }
    const locateText = (query, index, label) => {
      body.innerHTML = renderTranscript(parsed,{query});
      position.textContent = index < 0 ? "没有找到匹配的文字。" : label + " · 仅供查找，请核对原话。";
      if (index >= 0) body.querySelector(`[data-i="${index}"]`)?.scrollIntoView({block:"center"});
    };
    const similar = drawer.body.querySelector("[data-evidence-similar]");
    if (similar) similar.onclick = () => {
      clearTimeout(timer);
      const hit=findSegmentByText(parsed.segments,text);
      search.value=hit.snippet;
      locateText(hit.snippet,hit.index,"相似文字");
    };
    search.addEventListener("input",e => {
      clearTimeout(timer);
      if (e.isComposing) return;
      timer=setTimeout(()=>{
        if (!body.isConnected) return;
        const q = search.value.trim();
        if (!q) { body.innerHTML=renderTranscript(parsed); show(initial); return; }
        const first=parsed.segments.findIndex(s=>s.text.toLowerCase().includes(q.toLowerCase()));
        locateText(q,first,"文字匹配");
      },180);
    });
    show(initial);
  } catch (e) {
    drawer.body.innerHTML = `<div class="banner danger">${icon("alert", 16)}<div>${esc(errMessage(e))}</div></div>`;
  }
}

on("evidence:close", el => el.closest(".drawer")?.querySelector("[data-close]")?.click());

on("item:evidence", (el) => {
  const sessionId = el.dataset.session || sessionFromHash();
  if (!sessionId) return toastErr("找不到所属场次");
  const timecodes=el.dataset.times || el.dataset.tc || "";
  openEvidence({ sessionId, timecodes, focus:el.dataset.times ? el.dataset.tc : "", text:el.dataset.text || "" });
});

const proofChanged = "人员、原件或本场资料已变化，请刷新后重新核对。";

async function readProof({type,id,session,revision,stamp}){
  const r=await get("/api/evidence/"+encodeURIComponent(type)+"/"+encodeURIComponent(id)+"/proof");
  if(!revision||r.itemRevision!==revision||r.sessionId!==session||!r.proof||
    (stamp||null)!==(r.attributionRevision||null))throw Object.assign(Error(proofChanged),{status:409});
  return r;
}
function proofView(p){
  return `<div class="stack tight" style="overflow-wrap:anywhere">
    <div class="row"><b>${esc(p.issuer)} · ${esc(p.source)}</b><span class="chip ghost">事件主语 · ${esc(p.subject||"未登记")}</span></div>
    <div class="basis-box stack tight" style="padding:12px 14px;font-size:13px">
      <div><b>原件摘录</b><div style="white-space:pre-wrap">${esc(p.excerpt)}</div></div>
      <div><b>完整上下文</b><div style="white-space:pre-wrap">${esc(p.context||"旧版未封存完整上下文")}</div></div>
    </div>
    <div class="help">原始来源 · ${esc(p.originId||"未登记")}　${p.independence==="independent"?"人工登记为独立来源":"独立性未知"}
      ${p.independenceNote?" · "+esc(p.independenceNote):""}</div>
  </div>`;
}

on("item:attribution", el=>{
  const {type,id,session,revision,stamp,decision}=el.dataset;
  const hold=decision==="hold",workspaceId=state.workspaceId,hash=location.hash;
  const covered=()=>document.hidden||document.body.classList.contains("pc-covered");
  if(covered())return;
  if(!workspaceId||!revision||!stamp||!["hold","confirm"].includes(decision))return toastErr(proofChanged);
  const listeners=new AbortController();
  let observer;
  openModal({
    title:hold?"暂停这条原件的人员归属":"核对这条原件的人员归属",size:"lg",protectEdits:"本条归属确认",
    body:`<div class="stack" data-attribution-modal>
      <p role="status" class="help" data-attr-status></p>
      <div role="alert" class="banner warn" tabindex="-1" data-attr-error hidden></div>
      <div class="stack" data-attr-body hidden></div>
      <label class="check" data-attr-consent hidden>
        <input type="checkbox" data-attr-checked disabled>
        ${hold?"我确认暂停本条人员归属，保留已核的业务原件。":"我已核对本场标注、工号及原件，确认这条业务记录应关联此人。"}
      </label>
    </div>`,
    footer:`<button class="btn" data-cancel data-autofocus>取消</button>
      <button class="btn" data-attr-retry hidden>重新读取</button>
      <button class="btn" data-attr-refresh hidden>刷新本页</button>
      <button class="btn primary" data-attr-save disabled>${hold?"暂停归属":"确认本条归属"}</button>`,
    onClose(){listeners.abort();observer?.disconnect();},
    onMount(root,handle){
      const q=sel=>root.querySelector(sel),panel=q("[data-attr-body]"),status=q("[data-attr-status]"),error=q("[data-attr-error]");
      const tick=q("[data-attr-checked]"),consent=q("[data-attr-consent]"),save=q("[data-attr-save]");
      const retry=q("[data-attr-retry]"),refresh=q("[data-attr-refresh]");
      let seq=0,personId=null,away=false,saving=false,complete;
      const live=()=>root.isConnected&&!covered()&&location.hash===hash;
      const sync=()=>{save.disabled=!live()||!personId||saving||!tick.checked;};
      function clear(){
        seq++;personId=null;tick.disabled=true;tick.checked=false;consent.hidden=true;
        panel.hidden=true;panel.replaceChildren();status.hidden=true;error.hidden=true;error.textContent="";
        retry.hidden=true;refresh.hidden=true;sync();
      }
      function fail(e){
        clear();
        const stale=[404,409,412].includes(e.status);
        error.textContent=stale?(e.status===409?errMessage(e):proofChanged):errMessage(e)+" 请先重新读取，确认当前状态。";
        error.hidden=false;retry.hidden=stale;refresh.hidden=!stale;
        if(live())error.focus();
      }
      async function read(){
        if(!live()||saving)return;
        clear();
        const token=seq;
        status.hidden=false;status.textContent="正在核对当前原件与人员版本…";
        try{
          const {proof,attribution:a}=await readProof({type,id,session,revision,stamp});
          if(token!==seq||!live())return;
          const p=a?.person;
          if(a?.revision!==stamp||a.workspaceId!==workspaceId||!p?.id||!p.employee_id||
            (hold?a.state!=="bound":a.state!=="held"||!a.canConfirm)||!proof.context||!proof.excerpt)
            return fail({status:409,message:proofChanged});
          panel.innerHTML=`<div class="stack tight" style="overflow-wrap:anywhere">
            <div class="row"><span class="chip ghost">本场标注 · ${esc(a.label)}</span>
              <b>${hold?"当前关联":"请核对"}　${esc(p.name)} · 工号 ${esc(p.employee_id)}</b>
              <span class="muted">${esc([p.dept_l1,p.dept_l2].filter(Boolean).join(" / ")||"未记部门")}</span></div>
            <div class="banner ${hold?"warn":"info"}">本条没有发言定位。归属只关联业务记录，不证明此人说过这句话，也不改变其他场次和全局别名。</div>
          </div>
          ${proofView(proof)}
          <div class="help">${hold?"暂停后本条留在本场，退出累计。依赖它的结果可能需重新核对。":"确认后本条可用于累计、简报和后续分析。请先确认工号与业务记录的关系，仅凭同名或在场不能确定归属。"}</div>`;
          status.hidden=true;panel.hidden=false;consent.hidden=false;
          personId=p.id;tick.disabled=false;sync();
        }catch(e){if(token===seq&&live())fail(e);}
      }
      q("[data-cancel]").onclick=()=>handle.dismiss();
      refresh.onclick=()=>{if(live()&&!saving){handle.close();render({keepScroll:true});}};
      retry.onclick=read;tick.onchange=sync;
      save.onclick=async()=>{
        sync();if(save.disabled)return;
        saving=true;tick.disabled=true;
        const restore=busy(save,"处理中…");
        try{
          const result=await post("/api/evidence/attribution",{type,id,decision,personId,workspaceId,revision:stamp,checked:true});
          if(!root.isConnected)return;
          if(!result.ok)throw Error("处理结果不明确。");
          complete=()=>{
            handle.close();toastOk(result.note);emit("status:refresh");
            if(location.hash===hash)render({keepScroll:true});
          };
          if(!covered())complete();
        }catch(e){if(root.isConnected){saving=false;restore();fail(e);}}
      };
      function visibility(){
        if(away===covered())return;
        away=covered();
        if(away){clear();return;}
        if(complete)return complete();
        if(location.hash!==hash&&!saving)return handle.close();
        if(!saving)read();
      }
      observer=new MutationObserver(visibility);
      observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
      document.addEventListener("visibilitychange",visibility,{signal:listeners.signal});
      window.addEventListener("hashchange",()=>{
        if(!covered()&&location.hash!==hash&&!handle.pending())handle.close();
      },{signal:listeners.signal});
      read();
    }
  });
});

on("item:review", async (el) => {
  const { id, type, session } = el.dataset;
  try {
    const detail = await get("/api/sessions/" + encodeURIComponent(session));
    const row = (type === "fact" ? detail.facts : type === "judgment" ? detail.judgments : detail.actions).find(x => x.id === id);
    if (!el.isConnected || !row?.canReview || el.dataset.revision && row.revision !== el.dataset.revision) return toastErr("请刷新场次后核对当前版本。");
    const withdraw = Boolean(row.review_note);
    let preview=withdraw ? await loadImpact(type,row) : null;
    const isAction = type === "action" || type === "promise";
    const reason = row.local_only || row.reviewIssue || row.eventIssue || (row.basis?.some(b=>b.unavailable) && "请先核实全部依据。");
    const eventAllowed = !isAction && !reason && !row.report_only && "eventIssue" in row;
    const unlocated=Boolean(eventAllowed && row.speaker && !row.excerpts.length);
    const speech=Array.isArray(row.speechOptions)?row.speechOptions:row.excerpts.map((_,i)=>i);
    const blocked=!withdraw && (isAction?reason:!eventAllowed&&!speech.length&&!row.speechCheck);
    openModal({protectEdits:withdraw?"撤回操作":"核对信息",
      size:withdraw||eventAllowed?"lg":undefined,
      title: withdraw ? "撤回核实" : "核对发言 / 独立业务事件原件",
      body: `<div class="stack">
        <div class="item-body">${inlineMd(row.content)}</div>
        ${withdraw?`<div data-impact>${renderImpact(preview)}</div>`:""}
        <div class="basis-box">
          <strong>${row.indirectSource ? "原话及上下文，仅供查证假设" : "对应原话与相邻发言"}</strong>
          ${evidenceLines(row)}
        </div>
        ${(row.basis || []).map(b=>`<div class="basis-box"><strong>${b.unavailable ? "依据缺失或未核实" : "已核实依据"}</strong>　${esc(b.content)}</div>`).join("")}
        ${isAction ? `<p>负责人　${esc(row.owner || "未指定")}　期限　${esc(row.due || "未指定")}</p>` : ""}
        ${!withdraw && unlocated ? `<p class="banner warn">本条没有发言定位。原件只用于核对业务事件。人员归属有疑问时将留在本场，需另行核对。</p>` : ""}
        ${!withdraw && row.speechHold ? `<p class="banner warn" data-speech-held>${esc(row.speechHold.reason)} 以前的核对仍在历史中。</p>` : ""}
        ${!withdraw && reason ? `<p class="help">${esc(reason)}</p>` : ""}
        ${!withdraw&&!isAction&&row.excerpts.length&&!speech.length?'<p class="banner warn">发言人和标注无法对应。请先回到原文核对姓名和时间，修正归属。</p>':""}
        ${withdraw ? `<p>原核实依据　${esc(row.review_note)}</p>
          ${row.checkedRecord ? `<p>原件　${esc(row.checkedRecord.issuer)} · ${esc(row.checkedRecord.source)}<button class="btn xs ghost" data-proof-detail>查看已封存的原件上下文</button></p><div data-proof-preview></div>` : ""}`
        : blocked ? "" : `
          ${!isAction && speech.length ? `<label class="field">仅核对以下发言，保留在本场（不会证明业务事件）
            <select class="input" id="utterance">${speech.map(i=>{
              const s=row.excerpts[i];
              return `<option value="${i}">${esc(s.speaker)} · ${esc(s.timecode)}　${esc(s.text.slice(0,32))}</option>`;
            }).join("")}</select></label>` : ""}
          ${row.speechCheck ? `<div>已核对 ${esc(row.speechCheck.speaker)} · ${esc(row.speechCheck.timecode)}　${esc(row.speechCheck.note)}
            <button class="btn xs" data-clear-speech>撤回发言核对</button></div>` : ""}
          <label class="field">核对备注（仅本机）<textarea id="reviewNote" class="textarea" rows="2" maxlength="500" placeholder="写明核对过程和仍待确认的范围"></textarea></label>
          ${row.review_warning ? `<label><input type="checkbox" id="reviewWarning"> ${esc(row.review_warning)} 我已逐项核对最新记录。</label>` : ""}
          ${isAction ? (row.kind==="conditional"?"条件提议不是当场承诺，不会自动转成跟进。":"核实后进入跟进，承诺可进入简报。") : eventAllowed ? recordFields("review") : "仅核对发言，不能用于累计。"}`}
      </div>`,
      footer: `<button class="btn" data-cancel ${withdraw?"data-autofocus":""}>取消</button><button class="btn primary" data-review-save></button>`,
      onMount(root, handle) {
        root.querySelector("[data-cancel]").onclick = () => handle.dismiss();
        root.querySelector("[data-proof-detail]")?.addEventListener("click",async()=>{
          const box=root.querySelector("[data-proof-preview]");
          box.replaceChildren();
          try{
            const {proof}=await readProof({type,id,session,revision:row.revision,stamp:row.attribution?.revision});
            if(root.isConnected)box.innerHTML=proofView(proof);
          }catch(e){if(root.isConnected)toastErr(errMessage(e));}
        });
        const save = root.querySelector("[data-review-save]");
        const refresh=watchProof(root,({event,pending})=>{
          const utterance=root.querySelector("#utterance");
          if(utterance)utterance.disabled=pending||event;
          const clear=root.querySelector("[data-clear-speech]");
          if(clear)clear.disabled=pending||event;
          save.textContent=withdraw ? "确认撤回核实" : blocked ? "暂不可核实" : isAction ? "确认并跟进" :
            pending ? "请先核对原件" : event ? unlocated ? "确认业务事件" : "确认事件并累计" : speech.length ? "仅核对发言" : "请先查验原件";
          save.disabled=Boolean(blocked || pending || (!withdraw && !isAction && !event && (row.speechCheck || !speech.length)));
        });
        const submit = async (clear=false) => {
          const note = root.querySelector("#reviewNote")?.value.trim();
          if(refresh())return;
          const proof=recordInput(root);
          const decision=clear ? "clearSpeech" : withdraw ? "withdraw" : isAction || proof.eventRecord ? "confirm" : "speech";
          if (decision==="confirm" && row.review_warning && !root.querySelector("#reviewWarning")?.checked) return toastErr("请先核对同源记录。");
          if (!clear && !withdraw && !note) return toastErr("请填写核对备注。");
          const restore = lockProof(root,refresh,busy(save));
          try {
            if(withdraw){

              root.dataset.preflight="1";
              let latest;
              try{latest=await loadImpact(type,row);}
              finally{delete root.dataset.preflight;}
              if(!root.isConnected)return;
              if(latest.stamp!==preview.stamp){
                preview=latest;
                const slot=root.querySelector("[data-impact]");
                slot.innerHTML=renderImpact(latest,{changed:true});
                slot.scrollIntoView({block:"nearest"});
                restore();
                return;
              }
            }
            const result = await post("/api/review/" + (type === "promise" ? "action" : type) + "/" + encodeURIComponent(id), {
              decision, note, ...proof, utterance:decision==="speech"?row.excerpts[root.querySelector("#utterance")?.value]:undefined, checkedWarning: row.review_warning, content: row.content, speaker: row.speaker,
              revision:row.revision, basisStamp:row.basisStamp, impactStamp:preview?.stamp,
              kind: row.kind, due: row.due, owner: row.owner, updated_at: row.updated_at,
            });
            handle.close();
            toastOk(result.note);
            emit("status:refresh");
            render({ keepScroll: true });
          } catch (e) { if(!root.isConnected)return;restore(); if(!proofError(root,errMessage(e)))toastErr(errMessage(e)); }
        };
        save.onclick=()=>submit();
        root.querySelector("[data-clear-speech]")?.addEventListener("click",()=>submit(true));
      },
    });
  } catch (e) { toastErr(errMessage(e)); }
});

on("item:edit", editItem);

on("item:pair",el=>{
  const {id,type,revision,session:sessionId}=el.dataset;
  openManualLinkModal({id,type,revision,sessionId,content:el.closest(".item")?.querySelector(".item-body")?.textContent||""});
});

on("item:tag", async (el) => {
  const id = el.dataset.id;
  const type = el.dataset.type;
  const tag = el.dataset.tag || null;
  if(!tag&&!await confirmDialog({title:"取消这条人工标记？",message:"条目将留在累计之外。回到原件重新核实后，才能作为证据使用。",confirmText:"取消标记"}))return;
  const restore = busy(el);
  try {
    const res = await post("/api/" + (type === "fact" ? "facts" : "judgments") + "/" + encodeURIComponent(id) + "/dept-tag", { tag,revision:el.dataset.revision });
    restore();
    toastOk(res.note || (tag ? "已标记为" + (TAG_LABEL[tag] || tag) : "已取消标记"));
    if (tag === "possible_conflict") {
      const card = el.closest(".item");
      const body = card ? card.querySelector(".item-body") : null;
      const sessionId = el.dataset.session || sessionFromHash();
      openManualLinkModal({type,id,revision:res.item.revision,content:res.item.content || body?.textContent || "",sessionId:res.item.session_id||sessionId});
    }
    render({ keepScroll: true });
  } catch (e) {
    restore();
    toastErr(errMessage(e));
  }
});

on("item:delete", async (el) => {
  const id = el.dataset.id;
  const type = el.dataset.type;
  const ok = await confirmDialog({
    title: "删除这条" + (type === "fact" ? "事实" : type === "judgment" ? "判断" : type === "promise" ? "承诺" : "行动"),
    message: "删除后累计视图会重算。这一条会留在版本记录里，可以随时恢复。",
    confirmText: "删除",
    danger: true,
  });
  if (!ok) return;
  try {
    const res = await del("/api/" + (type === "fact" ? "facts" : type === "judgment" ? "judgments" : "actions") + "/" + encodeURIComponent(id));
    toastOk(res.note || "已删除");
    emit("status:refresh");
    render({ keepScroll: true });
  } catch (e) {
    toastErr(errMessage(e));
  }
});

on("action:toggle", async (el) => {
  const id = el.dataset.id;
  const {status,revision} = el.dataset;
  if(!revision)return toastErr("这条行动缺少版本信息，请刷新后再试。");
  const restore = busy(el);
  try {
    const res = await patch("/api/actions/" + encodeURIComponent(id), { status, revision });
    toastOk(res.note || "已更新状态");
    render({ keepScroll: true });
  } catch (e) {
    restore();
    toastErr(errMessage(e));
  }
});
