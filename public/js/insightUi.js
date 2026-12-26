import { get, post, patch, esc, icon, toast, toastOk, toastErr, errMessage, openDrawer, openModal, confirmDialog, busy, on, emit } from "./core.js";
import { render, currentPath } from "./router.js";
import { inspectInsights } from "./insightPreview.js";
import { timecodeChips } from "./components.js";

let generationTimer = null;
let watchingJobId = null;

const STATUS_LABEL = { review: "需复核", candidate: "待确认", confirmed: "已确认", ignored: "已忽略" };
const SCOPE_LABEL = { dept: "部门", person: "人员" };

function evidenceSentence(ins) {
  if (!ins || !ins.evidence_count) return "还没有有效证据";
  return originLabel(ins)+" · "+ins.evidence_count+" 条记录";
}
function originLabel(ins) {
  return ins.source_sessions+" 场 · "+(ins.multi_source ? (ins.independent_sources||0)+" 个经人工登记的独立来源" : "缺少独立佐证");
}

function validityChip(v) {
  if (!v) return "";
  if (v.ok === true) return `<span class="chip accent" title="时间码命中发言起点。可能有多人同秒发言，请核对说话人和原意。">时间匹配</span>`;
  if (v.ok === false) {
    const msg = v.reason === "no_timepoint" ? "这条没有时间点" : v.message || "未定位原文";
    return `<span class="chip warn" title="${esc(msg)}">未定位原文</span>`;
  }
  return `<span class="chip ghost">未校验</span>`;
}

export function insightCard(ins, { hero = false } = {}) {
  const status = ins.status || "candidate";
  const e = ins.evidence || [];
  const showEv = e.slice(0, hero ? 2 : 0);
  const actions = [];
  actions.push(`<button type="button" class="btn xs ${status === "candidate" ? "primary" : "ghost"}" data-action="insight:show" data-id="${esc(ins.id)}">${icon("quote", 13)} 看 ${ins.evidence_count} 条证据</button>`);
  if (status === "review") {
    actions.push(`<span class="chip warn">暂停引用 · 请复核全部证据</span>`);
  } else if (status === "candidate") {
    actions.push(`<button type="button" class="btn xs ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="confirmed">${icon("check", 13)} 确认</button>`);
    actions.push(`<button type="button" class="btn xs ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="ignored">忽略</button>`);
  } else if (status === "confirmed") {
    actions.push(`<button type="button" class="btn xs ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="candidate">重新打开</button>`);
  } else {
    actions.push(`<button type="button" class="btn xs ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="candidate">恢复</button>`);
  }
  actions.push(`<button type="button" class="btn xs ghost" data-action="insight:edit" data-id="${esc(ins.id)}">${icon("edit", 12)} 编辑</button>`);

  return `
    <article class="insight-card${hero ? " hero" : ""} status-${esc(status)}" data-insight-id="${esc(ins.id)}">
      <div class="ic-top">
        <span class="ic-status">${esc(STATUS_LABEL[status] || status)}</span>
        <span class="ic-src${ins.multi_source ? " multi" : ""}">${esc(originLabel(ins))}</span>
        <span class="ic-count">${esc(ins.evidence_count)} 条记录</span>
        <span class="spacer"></span>
        <span class="ic-date">${esc(ins.last_seen || ins.updated_at || "").slice(0, 10)}</span>
      </div>
      <h3 class="ic-title">${esc(ins.title)}</h3>
      <p class="ic-claim">${esc(ins.claim)}</p>
      ${ins.implication ? `<p class="ic-implication">${esc(ins.implication)}</p>` : ""}
      ${showEv.length ? `<div class="ic-evidence">
        ${showEv.map((x) => `<span class="ic-ev" title="${esc(x.content || "")}">${icon("quote", 12)} ${esc(String(x.content || "").slice(0, 42))}${x.missing ? "（证据已删除）" : ""}</span>`).join("")}
      </div>` : ""}
      <div class="ic-foot">
        <span class="ic-meta">${esc(ins.scope === "dept" ? "部门洞察" : "员工洞察")}${ins.first_seen ? " · " + esc(ins.first_seen.slice(0, 10)) + " → " + esc((ins.last_seen || "").slice(0, 10)) : ""}</span>
        <span class="spacer"></span>
        <div class="ic-actions">${actions.join("")}</div>
      </div>
    </article>`;
}

export function insightSection({ scope, key, items = [], counts = {}, ready=true, renderGrid=null }) {
  const c = counts || {};
  const grid=(rows,paused=false)=>renderGrid
    ? renderGrid(rows,insightCard,paused)
    : `<div class="insight-grid">${rows.map(x=>insightCard(x)).join("")}</div>`;
  const paused = items.filter(x => x.status === "review");
  items = items.filter(x => x.status !== "review");
  return `
    <section class="insight-section" data-insight-scope="${esc(scope)}" data-insight-key="${esc(key)}">
      <div class="insight-section-head">
        <div>
          <div class="eyebrow">洞察</div>
          <h2>洞察 · ${items.length + paused.length} 条</h2>
          <p class="help">${paused.length ? "需复核 "+paused.length+" 条。暂停期间不参与推荐。" : "逐条核实证据后再确认洞察。"}${c.confirmed ? " 已确认 " + c.confirmed + " 条。" : ""}${c.candidate ? " 待确认 " + c.candidate + " 条。" : ""}${c.ignored ? " 已忽略 " + c.ignored + " 条。" : ""}</p>
        </div>
        <div class="row">
          ${ready ? `<button type="button" class="btn sm" data-action="insight:generate">${icon("sparkles", 14)} 核对材料并生成候选</button>
          <button type="button" class="btn sm ghost" data-action="insight:new" data-scope="${esc(scope)}" data-key="${esc(key)}">${icon("plus", 14)} 新洞察</button>
          ` : '<span class="help">核实首条事实或判断后可生成候选</span>'}
        </div>
      </div>
      ${paused.length ? `<details class="card pad" data-ui-key="insights:paused:${esc(key)}" open><summary>需复核 · ${paused.length} 条已暂停引用</summary>
        <p class="help">请核对全部依据和结论。恢复证据后仍需重新确认洞察。</p>
        <div class="insight-grid">${paused.slice(0,2).map(x=>insightCard(x)).join("")}</div>
        ${paused.length>2 ? `<details class="review-more" data-ui-key="insights:more:${esc(key)}"><summary>展开其余 ${paused.length-2} 条待复核洞察</summary>${grid(paused.slice(2),true)}</details>` : ""}</details>` : ""}
      ${items.length
        ? grid(items)
        : paused.length ? "" : `<div class="insight-empty card pad">${emptyInsightCopy(scope)}</div>`}
    </section>`;
}

export function insightTabs(active = "dept") {
  const tabs = [["dept", "部门", "/insights/dept"], ["person", "员工", "/insights/person"], ["max", "访谈人", "/insights/max"]];
  return `<nav class="insight-tabs" aria-label="洞察视角">${tabs.map(([id, label, href]) =>
    `<a class="itab${active === id ? " active" : ""}" href="#${href}"${active === id ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
}

function emptyInsightCopy(scope) {
  return `<div class="empty" style="padding:20px 12px">
    <div class="empty-icon">${icon("sparkles", 22)}</div>
    <div class="empty-title">还没有${scope === "dept" ? "部门" : "员工"}洞察候选</div>
    <div class="empty-desc">先在场次的「事实与判断」查验原件。仅核对发言或填写澄清备注不会用于生成洞察。</div>
  </div>`;
}

function evRow(x, i) {
  if (x.unavailable) return `<div class="ev-row missing">依据 ${i+1} 已暂停　<a href="#/sessions/${encodeURIComponent(x.session_id)}?tab=items&focus=${encodeURIComponent(x.id)}">回到场次核实</a></div>`;
  if (x.missing) return `<div class="ev-row missing"><span class="ev-index">${i + 1}</span><div>证据已删除（${esc(x.id)}）</div></div>`;
  return `<div class="ev-row">
    <span class="ev-index">${i + 1}</span>
    <div class="ev-main">
      <div class="ev-meta">
        <span class="chip ghost">${esc(x.type === "fact" ? "事实" : "判断")}</span>
        <a href="#/sessions/${encodeURIComponent(x.session_id)}">${esc(x.date || "")} · ${esc(x.session_title || "场次")}</a>
        ${x.speaker ? `<span>${esc(x.speaker)}</span>` : ""}
        ${validityChip(x.validity)}
      </div>
      <div class="ev-content">${esc(x.content || "")}</div>
      ${x.source ? `<div class="help">${esc(x.source)} · 版本 ${esc(x.version.slice(0,8))}</div>` : ""}
      ${x.excerpts?.length ? `<details class="review-more" open><summary>对照原话 · ${x.excerpts.length} 段</summary>
        ${x.excerpts.map(s=>`<p><b>${esc(s.speaker)} · ${esc(s.timecode)}</b>　${esc(s.text)}</p>`).join("")}</details>` : ""}
      <div class="row">
        ${timecodeChips(x.timepoint, x.session_id)}
        <a class="btn xs ghost" href="#/sessions/${encodeURIComponent(x.session_id)}?tab=items&focus=${encodeURIComponent(x.id)}">打开这条</a>
      </div>
    </div>
  </div>`;
}

export async function openInsightDrawer(id) {
  const drawer = openDrawer({ title: "洞察证据", wide: true, body: `<div class="skeleton" style="height:260px"></div>` });
  try {
    const r = await get("/api/insights/" + encodeURIComponent(id)+"?verify=1");
    const ins = r.insight;
    const e = ins.evidence || [];
    drawer.body.addEventListener("click", event => {
      if (event.target.closest('a[href^="#/sessions/"]')) drawer.close();
    });
    drawer.body.innerHTML = `
      <div class="insight-detail">
        <div class="ic-top">
          <span class="ic-status">${esc(STATUS_LABEL[ins.status] || ins.status)}</span>
          <span class="ic-src${ins.multi_source ? " multi" : ""}">${esc(originLabel(ins))}</span>
          <span class="ic-count">${esc(ins.evidence_count)} 条记录</span>
          <span class="spacer"></span>
          <span class="dim">${esc(SCOPE_LABEL[ins.scope] || ins.scope)} · ${esc(ins.subject_key)}</span>
        </div>
        <h2 class="insight-detail-title">${esc(ins.title)}</h2>
        <p class="insight-detail-claim">${esc(ins.claim)}</p>
        ${ins.implication ? `<p class="insight-detail-imp">${esc(ins.implication)}</p>` : ""}
        <p class="help">${esc(ins.first_seen || "")}${ins.last_seen && ins.last_seen !== ins.first_seen ? " → " + esc(ins.last_seen) : ""} · 证据 ${e.length} 条、来自 ${ins.source_sessions || 0} 场</p>
        <div class="ic-actions" style="margin:14px 0 18px">
          ${ins.status === "review" ? `${ins.evidence_count && !ins.unavailable_count ? `<button class="btn sm primary" data-action="insight:status" data-id="${esc(ins.id)}" data-status="confirmed">已复核，重新确认</button>` : "证据未全部恢复"}<button class="btn sm ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="ignored">忽略</button>` : ""}
          ${ins.status === "candidate" ? `<button type="button" class="btn sm primary" data-action="insight:status" data-id="${esc(ins.id)}" data-status="confirmed">${icon("check", 14)} 确认这条洞察</button><button type="button" class="btn sm ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="ignored">忽略</button>` : ""}
          ${ins.status === "confirmed" ? `<button type="button" class="btn sm ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="candidate">重新打开</button>` : ""}
          ${ins.status === "ignored" ? `<button type="button" class="btn sm ghost" data-action="insight:status" data-id="${esc(ins.id)}" data-status="candidate">恢复为候选</button>` : ""}
          <button type="button" class="btn sm ghost" data-action="insight:edit" data-id="${esc(ins.id)}">${icon("edit", 13)} 编辑</button>
          <button type="button" class="btn sm ghost" data-action="insight:merge" data-id="${esc(ins.id)}" data-scope="${esc(ins.scope)}" data-key="${esc(ins.subject_key)}">合并到另一条</button>
        </div>
        <div class="section-title"><h2>证据</h2><span class="hint">点时间码看原文；校验失败只标出，不删数据</span></div>
        <div class="ev-list">${e.length ? e.map(evRow).join("") : emptyInsightCopy(ins.scope)}</div>
      </div>`;
  } catch (err) {
    drawer.body.innerHTML = `<div class="banner danger">${icon("alert", 16)}<div>${esc(errMessage(err))}</div></div>`;
  }
}

function closeLastLayer() {
  const all = document.querySelectorAll("#drawerRoot .backdrop, #modalRoot .backdrop");
  const last = all[all.length - 1];
  if (!last) return;
  const btn = last.querySelector("[data-close]");
  if (btn) btn.click();
}

export function openInsightEdit(id, fallback = null) {
  const bodyFrom = (ins) => `<div class="stack">
    <div class="banner">${icon("info", 15)}<div>编辑只改洞察的文字；证据链接不变。会记入版本记录。</div></div>
    <label class="field"><span class="field-label">标题</span><input class="input" id="insTitle" maxlength="60" value="${esc(ins.title || "")}" data-autofocus /></label>
    <label class="field"><span class="field-label">一句话判断</span><textarea class="textarea" id="insClaim" rows="3">${esc(ins.claim || "")}</textarea></label>
    <label class="field"><span class="field-label">建议 / 影响（可选）</span><textarea class="textarea" id="insImp" rows="2">${esc(ins.implication || "")}</textarea></label>
  </div>`;
  const open = (ins) => openModal({
    title: "编辑洞察", size: "sm", body: bodyFrom(ins),
    footer: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-save>保存</button>`,
    onMount(root, handle) {
      root.querySelector("[data-cancel]").addEventListener("click", () => handle.close());
      root.querySelector("[data-save]").addEventListener("click", async () => {
        const title = root.querySelector("#insTitle").value.trim();
        const claim = root.querySelector("#insClaim").value.trim();
        if (!title || !claim) return toastErr("标题和判断都不能为空");
        const restore = busy(root.querySelector("[data-save]"), "保存中…");
        try {
          await patch("/api/insights/" + encodeURIComponent(id), { title, claim, implication: root.querySelector("#insImp").value.trim() });
          handle.close();
          closeLastLayer();
          toastOk("洞察已更新");
          render({ keepScroll: true });
        } catch (err) { restore(); toastErr(errMessage(err)); }
      });
    },
  });
  if (fallback) return open(fallback);
  get("/api/insights/" + encodeURIComponent(id)).then((r) => open(r.insight)).catch((err) => toastErr(errMessage(err)));
}

export function openInsightNew(scope, key) {
  const m = openModal({
    title: "新建一条洞察", size: "lg", body: `<div class="skeleton" style="height:220px"></div>`,
  });
  get("/api/insights/options?scope=" + encodeURIComponent(scope) + "&key=" + encodeURIComponent(key)).then((r) => {
    const opts = r.items || [];
    m.body.innerHTML = `<div class="stack">
      <div class="banner">${icon("info", 15)}<div>自己写一条；至少勾 1 条本范围的证据。写出来的洞察是候选，确认后才算已确认。</div></div>
      <label class="field"><span class="field-label">标题</span><input class="input" id="newInsTitle" maxlength="60" placeholder="例如：访谈记录、交付时间、材料来源" data-autofocus /></label>
      <label class="field"><span class="field-label">一句话判断</span><textarea class="textarea" id="newInsClaim" rows="3"></textarea></label>
      <label class="field"><span class="field-label">建议 / 影响（可选）</span><textarea class="textarea" id="newInsImp" rows="2"></textarea></label>
      <div class="field"><span class="field-label">证据（至少选 1 条）</span>
        <div class="new-ins-evs">${opts.slice(0, 20).map((x) => `<label class="check new-ins-ev"><input type="checkbox" value="${esc(x.id)}" /> <span class="chip ghost">${x.type === "fact" ? "事实" : "判断"}</span> <span>${esc(String(x.content || "").slice(0, 130))}</span></label>`).join("") || `<span class="dim">这个范围还没有已纳入的证据。</span>`}</div>
      </div>
      <div class="row"><button type="button" class="btn primary" data-save>${icon("check", 14)} 存为候选</button><button type="button" class="btn" data-cancel>取消</button></div>
    </div>`;
    m.body.querySelector("[data-cancel]").addEventListener("click", () => m.close());
    m.body.querySelector("[data-save]").addEventListener("click", async () => {
      const title = m.body.querySelector("#newInsTitle").value.trim();
      const claim = m.body.querySelector("#newInsClaim").value.trim();
      const evidence = [...m.body.querySelectorAll(".new-ins-ev input:checked")].map((x) => x.value);
      if (!title || !claim) return toastErr("标题和判断都不能为空");
      if (!evidence.length) return toastErr("至少选 1 条证据");
      try {
        await post("/api/insights", { scope, key, title, claim, implication: m.body.querySelector("#newInsImp").value.trim(), evidence });
        m.close(); toastOk("已新建洞察候选"); render({ keepScroll: true });
      } catch (err) { toastErr(errMessage(err)); }
    });
  }).catch((err) => toastErr(errMessage(err)));
}

function openInsightMerge(insightId, scope, key) {
  get("/api/insights?scope=" + encodeURIComponent(scope) + "&key=" + encodeURIComponent(key) + "&all=1").then((r) => {
    const others = (r.items || []).filter((x) => x.id !== insightId);
    if (!others.length) return toastErr("这个范围里没有别的洞察可以合并");
    const m = openModal({
      title: "合并到另一条洞察", size: "sm",
      body: `<div class="stack"><div class="banner">${icon("info", 15)}<div>把这条的证据并到目标洞察，原条会被移除。只允许同范围合并。</div></div>
        <label class="field"><span class="field-label">合并到</span><select class="select" id="mergeTarget">
          ${others.map((x) => `<option value="${esc(x.id)}">${esc(x.title)} · ${esc(STATUS_LABEL[x.status] || x.status)}</option>`).join("")}
        </select></label></div>`,
      footer: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-ok>确认合并</button>`,
      onMount(root, h) {
        root.querySelector("[data-cancel]").addEventListener("click", () => h.close());
        root.querySelector("[data-ok]").addEventListener("click", async () => {
          try {
            await post("/api/insights/" + encodeURIComponent(insightId) + "/merge", { targetId: root.querySelector("#mergeTarget").value });
            h.close(); closeLastLayer(); toastOk("已合并"); render({ keepScroll: true });
          } catch (err) { toastErr(errMessage(err)); }
        });
      },
    });
    return m;
  }).catch((err) => toastErr(errMessage(err)));
}

function showJobRibbon(text) {
  let box = document.querySelector("#main .insight-job-ribbon");
  if (!box) {
    box = document.createElement("div");
    box.className = "banner info insight-job-ribbon";
    box.innerHTML = `<span class="job-spin">${icon("sparkles", 16)}</span><div></div>`;
    const main = document.querySelector("#main");
    if (main) main.prepend(box);
  }
  const div = box.querySelector("div");
  if (div) div.innerHTML = text;
}

function stopWatching() {
  if (generationTimer) clearInterval(generationTimer);
  generationTimer = null; watchingJobId = null;
}

export function watchInsightJob(jobId) {
  if (!jobId || watchingJobId === jobId) return;
  stopWatching();
  watchingJobId = jobId;
  const tick = async () => {
    try {
      const r = await get("/api/jobs/" + encodeURIComponent(jobId));
      if(watchingJobId!==jobId)return;
      const j = r.job;
      if (j.status === "running") {
        const elapsed = j.started_at ? Math.max(0, Math.round((Date.now() - new Date(j.started_at).getTime()) / 1000)) : 0;
        const mm = String(Math.floor(elapsed / 60)).padStart(2, "0"), ss = String(elapsed % 60).padStart(2, "0");
        showJobRibbon(`<strong>正在生成洞察候选</strong> · ${esc(j.stage_label || j.stage || "")} · ${mm}:${ss}。可以继续看别的。`);
        return;
      }
      stopWatching();
      if (j.status === "done") {
        const res = j.result || {};
        toastOk("候选生成完成：新增 " + (res.created || 0) + " 条" + (res.duplicates ? "，跳过重复 " + res.duplicates + " 条" : "") + (res.rejected ? "，作废 " + res.rejected + " 条" : "") + "。请逐条确认。");
      } else {
        toastErr(j.error || "洞察生成失败");
      }
      const box = document.querySelector("#main .insight-job-ribbon");
      if (box) box.remove();
      emit("status:refresh");

      if((currentPath()==="/today" || currentPath().startsWith("/insights/")) &&
         !document.querySelector("#modalRoot>*,#drawerRoot>*,#paletteRoot>*") &&
         !document.activeElement?.matches("input,textarea,select,[contenteditable=true]"))render({keepScroll:true});
    } catch (e) { if(watchingJobId===jobId){stopWatching();toastErr(errMessage(e));} }
  };
  tick();
  generationTimer = setInterval(tick, 1500);
}

export async function resumeInsightGeneration() {
  try {
    const r = await get("/api/jobs?kind=insight_generation&limit=5");
    const running = (r.jobs || []).find((j) => j.status === "running");
    if (running) watchInsightJob(running.id);
  } catch {   }
}

export function startInsightGeneration(trigger) {
  return inspectInsights(trigger,r=>{
    toast(r.alreadyRunning?"已有洞察生成任务在运行，本次没有重复提交。":"已提交所选材料。候选生成后仍需逐条核实。",{type:"info"});
    if(r.jobId)watchInsightJob(r.jobId);
  });
}

on("insight:show", (el) => openInsightDrawer(el.dataset.id));
on("insight:generate", el => startInsightGeneration(el));
on("insight:new", (el) => openInsightNew(el.dataset.scope, el.dataset.key));
on("insight:edit", (el) => openInsightEdit(el.dataset.id));
on("insight:merge", (el) => openInsightMerge(el.dataset.id, el.dataset.scope, el.dataset.key));

on("insight:status", async (el) => {
  const id = el.dataset.id;
  const status = el.dataset.status;
  if (status === "confirmed") {
    try {
      const {insight:ins} = await get("/api/insights/" + encodeURIComponent(id)+"?verify=1");
      if (!ins.evidence_count || ins.unavailable_count) return toastErr("请先恢复全部证据。");
      openModal({
        title:"逐条核对洞察依据",
        body:`<div class="stack"><strong>${esc(ins.title)}</strong><p>${esc(ins.claim)}</p>
          <p>${esc(ins.implication)}</p>
          <p class="help">核对说话人、否定、纠正和时间范围。标题可写“访谈记录”，判断须由每条证据完整支持。建议可写“核对原件”。转述不能相互印证，推断请留在候选。</p>
          ${ins.evidence.map((e,i)=>`<div class="basis-box">${evRow(e,i)}
            <label>这条证据与判断的关系
            <select class="select" data-support><option value="">请选择</option><option value="supports">支持</option><option value="opposes">相反</option><option value="unknown">不足或无关</option></select></label></div>`).join("")}</div>`,
        footer:'<button class="btn" data-cancel>保留待核</button><button class="btn primary" disabled data-check>确认洞察</button>',
        onMount(root,handle) {
          const save = root.querySelector("[data-check]");
          const selects = [...root.querySelectorAll("[data-support]")];
          root.querySelector("[data-cancel]").onclick = ()=>handle.close();
          root.onchange = ()=>{ save.disabled = !selects.every(s=>s.value==="supports"); };
          save.onclick = async ()=>{
            const {title,claim,implication,updated_at} = ins;
            const items = ins.evidence.map((e,i)=>({id:e.id,version:e.version,updated_at:e.updated_at,content:e.content,direction:selects[i].value}));
            const reset = busy(save);
            try {
              await post("/api/insights/"+encodeURIComponent(id)+"/status",{status,support:{title,claim,implication,updated_at,items}});
              handle.close();
              closeLastLayer();
              toastOk("已逐条确认洞察依据");
              render({keepScroll:true});
            } catch(e) { reset(); toastErr(errMessage(e)); }
          };
        }
      });
    } catch(e) { toastErr(errMessage(e)); }
    return;
  }
  const restore = busy(el);
  try {
    const r = await post("/api/insights/" + encodeURIComponent(id) + "/status", { status });
    toastOk(status === "confirmed" ? "已确认洞察" : status === "ignored" ? "已忽略" : "已重新打开");
    closeLastLayer();
    render({ keepScroll: true });
    void r;
  } catch (e) { restore(); toastErr(errMessage(e)); }
});

void confirmDialog;
