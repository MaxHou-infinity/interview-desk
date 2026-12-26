import {loadAfter,renderAfter,mountAfter} from "./afterSession.js";
import {beginAnalysis,seenAnalysis,resumeAnalyses} from "../analysisActivity.js";
import {attachModelUse} from "../modelUse.js";
import {inspectInput} from "../analysisPreview.js";

import { state, get, post, patch, esc, icon, on, toastOk, toastErr, errMessage, confirmDialog, openModal, openDrawer, busy, emit, listen, debounce, secToTime } from "../core.js";
import { navigate, render } from "../router.js";
import {focusTarget} from "../searchTarget.js";
import { STATUS_LABEL } from "../components.js";
import { renderHeader, renderTabs, renderOverview, renderTranscriptTab, renderDocTab, renderItemsTab, renderScoresTab, renderActionsTab, renderVersionsTab, candidateBanner } from "./sessionParts.js";
import { mountRhythm } from "./rhythm.js";
import { mountTranscriptSearch, findSegmentByText, segmentIndexAt, timecodeToSeconds } from "../transcript.js";

function tabUrl(id, tab, extra = {}) {
  const u = new URLSearchParams();
  u.set("tab", tab);
  for (const [k, v] of Object.entries(extra)) if (v) u.set(k, v);
  return "/sessions/" + encodeURIComponent(id) + "?" + u.toString();
}

async function startRun(id, root, { path: apiPath, title, hint, okTitle, body = {} }) {
  const box = root.querySelector("#analyzeBox");
  if (!box) return;
  const t0 = Date.now();
  const finish=beginAnalysis(id);
  box.innerHTML = `
    <div class="analysis-progress">
      <div class="ap-row">${icon("sparkles", 16)} <strong>${title}</strong><span class="ap-time" id="apTime">00:00</span></div>
      <div class="progress"><i></i></div>
      <div class="ap-row" style="font-size:12px;color:var(--text-2)">${hint}</div>
    </div>`;
  box.scrollIntoView({ block: "nearest" });
  const timer = setInterval(() => {
    const el = box.querySelector("#apTime");
    if (el) el.textContent = secToTime((Date.now() - t0) / 1000);
  }, 1000);

  const stillHere = () => box.isConnected && currentSessionId()===id && !document.querySelector(".modal, .drawer, .guide-screen") &&
    !["after","transcript","items","scores","actions","versions"].includes(new URLSearchParams(location.hash.split("?")[1]).get("tab"));
  try {
    const res = await post("/api/sessions/" + encodeURIComponent(id) + apiPath, body);
    finish(res.ok);
    clearInterval(timer);
    box.innerHTML = "";
    emit("status:refresh");
    if (res.ok) {
      toastOk(res.note || "分析成功", { title: okTitle });
      if (stillHere()) navigate(tabUrl(id, "overview"), { replace: true });
    } else {
      toastErr(res.message || "分析未成功");
      if (stillHere()) render({ keepScroll: true });
    }
  } catch (e) {
    finish(false);
    clearInterval(timer);
    box.innerHTML = "";
    emit("status:refresh");
    toastErr(errMessage(e), { title: "分析失败" });
    if (stillHere()) render({ keepScroll: true });
  }
}

function startAnalyze(id,root,options={}){
  inspectInput(id,options,(body,model)=>{
    if(id!==currentSessionId())return;
    startRun(id,root,{
      path:options.replace?"/reanalyze":"/analyze",
      title:options.replace?"正在按澄清重新分析…":"正在分析这场访谈…",
      hint:"模型 "+esc(model)+"，通常需要几分钟。可以离开这个页面，结果会保存在本机。"+(body.candidateOnly?"本轮只生成候选版。":""),
      okTitle:"分析完成",body
    });
  });
}

on("sess:reanalyze",()=>{
  const id=currentSessionId();
  if(id)startAnalyze(id,document.getElementById("main"),{replace:true,candidateOnly:true});
});

on("sess:restore", async (el) => {
  const id = currentSessionId();
  const ver = el.dataset.ver;
  if (!id || !ver) return;
  const ok = await confirmDialog({
    title: "撤回为第 " + ver + " 版",
    message: "第 " + ver + " 版会重新成为累计版本，当前版本退出累计（保留在版本记录里）。三个视图会重算。",
    confirmText: "撤回",
  });
  if (!ok) return;
  try {
    const r = await post("/api/sessions/" + encodeURIComponent(id) + "/analysis/" + encodeURIComponent(ver) + "/restore", {});
    toastOk(r.note || "已撤回");
    emit("status:refresh");
    render({ keepScroll: true });
  } catch (e) { toastErr(errMessage(e)); }
});

on("sess:adopt", async (el) => {
  const id = currentSessionId();
  const ver = el.dataset.ver;
  if (!id || !ver) return;
  const ok = await confirmDialog({
    title: "采用第 " + ver + " 版候选",
    message: "采用后，第 " + ver + " 版成为当前版本并进入累计；三个视图按这一版重算。仅沿用依据仍有效的评分。如有旧版，仍可在版本记录中找到。事实、判断、行动与承诺需要逐条核实。",
    confirmText: "采用这一版",
  });
  if (!ok) return;
  try {
    const r = await post("/api/sessions/" + encodeURIComponent(id) + "/adopt", { version: Number(ver) });
    toastOk(r.note || "已采用候选版");
    emit("status:refresh");
    render({ keepScroll: true });
  } catch (e) { toastErr(errMessage(e)); }
});
export const sessionView = {
  title: (ctx, d) => (d && d.detail && d.detail.session ? d.detail.session.title : "单场"),
  subtitle: (ctx, d) => {
    if (!d || !d.detail || !d.detail.session) return "";
    const s = d.detail.session;
    if(d.tab==="after")return [s.date,"访后回看"].filter(Boolean).join(" · ");
    const st = Number(s.temporary_view) === 1 ? "临时查看" : Number(s.in_rollup) === 1 ? "已纳入访谈记录" : (STATUS_LABEL[s.status] || "");
    return [s.date, st].filter(Boolean).join(" · ");
  },
  async load(ctx) {
    const id = ctx.params.id;
    let tab = ctx.query.tab || "overview";
    if(tab==="after")return loadAfter(id);
    const byVersion=Object.hasOwn(ctx.query,"ver");
    const requested=byVersion||Object.hasOwn(ctx.query,"analysis");
    const ver = byVersion&&/^[1-9]\d*$/.test(ctx.query.ver)?Number(ctx.query.ver):null;
    const base="/api/sessions/" + encodeURIComponent(id);
    const [detail,transcript,desk,versions,clarifications]=await Promise.all([
      get(["versions","doc"].includes(tab) ? base+"?historyMaterials=1" : base),
      tab === "transcript" || tab === "overview"
      ? get(base + "/transcript").then((r) => r.transcript).catch(() => null)
      : null,
      tab === "overview" ? get(base + "/decision-desk").catch(() => null) : null,
      tab==="versions"?get("/api/versions?session_id=" + encodeURIComponent(id)).catch(() => ({versions:[]})):{versions:[]},
      tab==="overview"?get(base + "/clarifications").catch(() => null):null,
    ]);
    const withContent = (detail.analyses || []).filter((a) => a.content_len > 0);
    const current = (detail.analyses || []).find((a) => a.id === detail.currentAnalysisId) || null;

    const focus=ctx.query.focus;
    if(Object.hasOwn(ctx.query,"mark")){
      const marked=(ctx.query.type==="fact"?detail.facts:ctx.query.type==="judgment"?detail.judgments:[])
        ?.find(r=>r.id===focus&&r.revision===ctx.query.mark&&r.dept_tag);
      if(!marked||tab!=="items"||detail.session.archived_at||!detail.session.in_rollup||
          detail.session.temporary_view||marked.analysis_id&&marked.analysis_id!==detail.currentAnalysisId)
        return {staleMark:true};
    }
    if(!ctx.query.found&&tab==="items"&&focus&&detail.actions?.some(a=>a.id===focus)&&
      ![...detail.facts,...detail.judgments].some(x=>x.id===focus))tab="actions";
    const selected=requested&&detail.analyses.find(a=>(!byVersion||a.version===ver)&&
      (!Object.hasOwn(ctx.query,"analysis")||ctx.query.analysis===a.id));
    const target = requested?selected?.version:(current ? current.version : (withContent.length ? withContent[withContent.length - 1].version : null));
    const analysis = ["overview","actions","doc"].includes(tab)&&target
      ? await get("/api/sessions/" + encodeURIComponent(id) + "/analysis?version=" + target).then((r) => r.analysis).catch(() => null)
      : null;

    const expected=requested?selected:detail.analyses.find(a=>a.version===target);

    if(tab==="overview"&&requested&&(!current||selected?.id!==current.id))tab="doc";
    const missingVersion=(tab==="doc"||tab==="overview")&&(requested||target)&&
      (!expected||!analysis||analysis.id!==expected.id||analysis.session_id!==id||
        analysis.version!==expected.version||analysis.status!==expected.status);
    return { id, detail, versions:versions.versions || [], analysis:missingVersion?null:analysis, transcript, tab, ver,
      missingVersion,
      clarifications:!missingVersion&&clarifications?.ok&&clarifications.sessionId===id&&
        clarifications.workspaceId===state.workspaceId&&clarifications.analysisId===current?.id&&
        clarifications.analysisVersion===analysis?.version&&analysis?.id===current?.id?clarifications:null,
      desk:!missingVersion&&desk?.sessionId===id&&desk.analysisId===current?.id&&analysis?.id===current?.id?desk:null };
  },
  skeleton() {
    return `<div class="stack"><div class="skeleton" style="height:64px;border-radius:12px"></div><div class="skeleton" style="height:38px;border-radius:12px"></div><div class="skeleton" style="height:420px;border-radius:15px"></div></div>`;
  },
  render(ctx, d) {
    if(d.staleMark)return '<section class="card pad"><p role="status">这条标记已处理或内容已变化，请重新选择。</p><a href="#/clarifications">返回人工标记</a></section>';
    if(d.tab==="after")return renderAfter(d,renderTabs(ctx,d));
    if(d.tab==="overview"&&d.missingVersion)return '<section class="card pad"><p role="status">暂时无法核对当前分析版本，待核问题已收起。</p><button class="btn" data-action="route:reload">重新核对</button></section>';
    const body = d.tab === "transcript" ? renderTranscriptTab(ctx, d)
      : d.tab === "doc" ? renderDocTab(ctx, d)
      : d.tab === "items" ? renderItemsTab(ctx, d)
      : d.tab === "scores" ? renderScoresTab(ctx, d)
      : d.tab === "actions" ? renderActionsTab(ctx, d)
      : d.tab === "versions" ? renderVersionsTab(ctx, d)
      : renderOverview(ctx, d);
    return `
      <div class="stack">
        <div id="analyzeBox"></div>
        ${renderHeader(ctx, d)}
        <div class="banner warn model-restricted" role="status" data-model-restricted hidden>${icon("shield",16)} 本场或同文访谈禁止用于模型。已有记录可在本机核对。</div>
        ${d.tab==="doc"&&(d.missingVersion||d.detail.candidate?.id!==d.analysis?.id)?"":candidateBanner(d)}
        ${d.detail.activeJob ? `<div class="banner info analysis-job"><span class="job-spin">${icon("sparkles", 16)}</span><div><strong>${d.detail.activeJob.kind === "reanalyze" ? "按澄清再分析" : "分析"}进行中</strong>：${esc(d.detail.activeJob.stage_label || d.detail.activeJob.stage || "")} <span class="analysis-job-elapsed dim"></span></div></div>` : ""}
        ${renderTabs(ctx, d)}
        <div id="sessBody">${body}</div>
      </div>`;
  },
  mount(ctx, root, d) {
    const id = d.id;
    if(d.staleMark||d.tab==="overview"&&d.missingVersion)return;
    if(d.tab==="after")return mountAfter(ctx,root,d);
    attachModelUse(ctx,root,d.detail);
    mountRhythm(root, d);
    const target = d.tab === "transcript" && /^\d+$/.test(ctx.query.seg)
      ? root.querySelector("#tseg-" + ctx.query.seg)
      : ctx.query.review === "1" && (root.querySelector("details[data-review]")||root.querySelector("[data-review]"));
    if (target) {
      if (target.tagName === "DETAILS") target.open = true;
      else target.classList.add("active");

      const frame = requestAnimationFrame(() => target.scrollIntoView({ block: target.tagName === "DETAILS" ? "start" : "center" }));
      ctx.onCleanup(() => cancelAnimationFrame(frame));
    }
    if(d.tab==="overview" && !d.detail.activeJob)seenAnalysis(id);
    if (d.detail.activeJob) {
      resumeAnalyses([d.detail.activeJob]);
      const el=root.querySelector(".analysis-job-elapsed");
      const started=Date.parse(d.detail.activeJob.started_at)||Date.now();
      const timer=setInterval(()=>{
        if(el?.isConnected)el.textContent="已用 "+secToTime((Date.now()-started)/1000);
      },1000);
      const stop=listen("analysis:settled",event=>{
        if (event.id!==id || !el?.isConnected) return;
        clearInterval(timer);
        if(d.tab==="overview" && !document.querySelector(".modal, .drawer")){
          render({keepScroll:true});
        } else {
          const link=document.createElement("a");
          link.href="#"+tabUrl(id,"overview");
          link.textContent=event.ok?"分析已完成，查看结果 ↗":"查看分析状态 ↗";
          el.closest(".analysis-job").replaceChildren(link);
        }
      });
      ctx.onCleanup(()=>{stop();clearInterval(timer);});
    }
    if (ctx.query.analyze === "1" && Number(d.detail.session.temporary_view) !== 1 && d.detail.session.status !== "analyzing") {
      history.replaceState(null, "", "#" + tabUrl(id, ctx.query.tab || "overview"));
      startAnalyze(id, root, { candidateOnly: ctx.query.candidate === "1" });
    }

    const docVersion = root.querySelector("#docVersion");
    if (docVersion) docVersion.addEventListener("change", () => navigate(tabUrl(id, "doc", { ver: docVersion.value })));
    if (d.tab==="transcript"&&d.transcript)mountTranscriptSearch(root,d.transcript,ctx);
    const itemQ = root.querySelector("#itemQ");
    const pushItems = () => {
      const u = new URLSearchParams();
      u.set("tab", "items");
      if (itemQ && itemQ.value.trim()) u.set("iq", itemQ.value.trim());
      const sp = root.querySelector("#itemSpeaker");
      const tg = root.querySelector("#itemTag");
      const rl = root.querySelector("#itemRollup");
      if (sp && sp.value) u.set("speaker", sp.value);
      if (tg && tg.value) u.set("tag", tg.value);
      if (rl && rl.checked) u.set("rollup", "1");
      else if (ctx.query.reviewOnly === "1") u.set("reviewOnly", "1");
      const stEl = root.querySelector("#itemStructural");
      if (stEl && stEl.checked) u.set("structural", "1");
      navigate("/sessions/" + encodeURIComponent(id) + "?" + u.toString(), { replace: true });
    };
    if (itemQ) {
      itemQ.addEventListener("input", debounce(pushItems, 320));
      ["#itemSpeaker", "#itemTag", "#itemRollup", "#itemStructural"].forEach((sel) => {
        const el = root.querySelector(sel);
        if (el) el.addEventListener("change", pushItems);
      });
    }
    const focus = ctx.query.focus;
    if (focus&&!ctx.query.found)focusTarget(ctx,root.querySelector('.item[data-id="' + CSS.escape(focus) + '"]'));
  },
};

function currentSessionId() {
  const m = location.hash.match(/\/sessions\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

on("doc:anchor", (el) => {
  const target = document.getElementById(el.dataset.id);
  if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
});

on("transcript:seek", (el) => {
  const tc = (el.textContent || "").trim();
  if (!tc || !navigator.clipboard) return;
  navigator.clipboard.writeText(tc).then(() => toastOk("已复制时间码 " + tc)).catch(() => {});
});

on("sess:tab", (el) => {
  const id = currentSessionId();
  if (id) navigate(tabUrl(id, el.dataset.tab));
});

on("sess:analyze", async () => {
  const id = currentSessionId();
  if (!id) return;
  const root = document.getElementById("main");
  startAnalyze(id, root);
});

on("sess:edit", async () => {
  const id = currentSessionId();
  if (!id) return;
  const detail = await get("/api/sessions/" + encodeURIComponent(id));
  const s = detail.session;
  openModal({
    title: "编辑场次信息",
    size: "sm",
    body: `
      <div class="stack">
        <label class="field"><span class="field-label">标题</span><input class="input" id="esTitle" value="${esc(s.title)}" data-autofocus /></label>
        <label class="field"><span class="field-label">日期</span><input class="input" type="date" id="esDate" value="${esc(s.date || "")}" /></label>
        <label class="field"><span class="field-label">备注</span><textarea class="textarea" id="esNote" rows="3">${esc(s.note || "")}</textarea></label>
      </div>`,
    footer: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-save>保存</button>`,
    onMount(root, handle) {
      root.querySelector("[data-cancel]").addEventListener("click", () => handle.close());
      root.querySelector("[data-save]").addEventListener("click", async () => {
        const restore = busy(root.querySelector("[data-save]"), "保存中…");
        try {
          const r = await patch("/api/sessions/" + encodeURIComponent(id), {
            title: root.querySelector("#esTitle").value,
            date: root.querySelector("#esDate").value || null,
            note: root.querySelector("#esNote").value,
          });
          handle.close();
          toastOk(r.note || "已保存");
          render({ keepScroll: true });
        } catch (e) { restore(); toastErr(errMessage(e)); }
      });
    },
  });
});

on("sess:archive", async () => {
  const id = currentSessionId();
  if (!id) return;
  const ok = await confirmDialog({ title: "移入回收站", message: "这场会从列表和累计视图里消失，条目和分数都保留，可在回收站恢复。", confirmText: "移入回收站" });
  if (!ok) return;
  try { const r = await post("/api/sessions/" + encodeURIComponent(id) + "/archive"); toastOk(r.note); emit("status:refresh"); navigate("/sessions"); } catch (e) { toastErr(errMessage(e)); }
});

on("sess:uncommit", async () => {
  const id = currentSessionId();
  if (!id) return;
  const ok = await confirmDialog({ title: "移出累计", message: "已累计的条目会退回草稿（不删除、不改分数），三个视图重算。重新分析成功后可以再次进入累计。", confirmText: "移出累计" });
  if (!ok) return;
  try { const r = await post("/api/sessions/" + encodeURIComponent(id) + "/remove-from-rollup"); toastOk(r.note); emit("status:refresh"); render({ keepScroll: true }); } catch (e) { toastErr(errMessage(e)); }
});

on("sess:promote", async () => {
  const id = currentSessionId();
  if (!id) return;
  const ok = await confirmDialog({
    title: "原样纳入累计",
    message: "按旧稿提取陈述、判断、行动与承诺。事实、判断、行动与承诺均需逐条核实后才纳入累计；旧维度分数原样保留、不折算；参与人按稿子标题与花名册姓名完全一致匹配。不调用 agy，不重新分析。",
    note: "这是显式操作：随时可以在本场页「撤回纳入」，回到临时查看。",
    confirmText: "原样纳入累计",
  });
  if (!ok) return;
  try { const r = await post("/api/history/" + encodeURIComponent(id) + "/promote"); toastOk(r.note, { title: "已纳入累计" }); emit("status:refresh"); render({ keepScroll: true }); } catch (e) { toastErr(errMessage(e)); }
});

on("sess:demote", async () => {
  const id = currentSessionId();
  if (!id) return;
  const ok = await confirmDialog({ title: "撤回纳入", message: "删除按旧稿写入的条目与挂接，回到临时查看；累计视图重算。", confirmText: "撤回" });
  if (!ok) return;
  try { const r = await post("/api/history/" + encodeURIComponent(id) + "/demote"); toastOk(r.note); emit("status:refresh"); render({ keepScroll: true }); } catch (e) { toastErr(errMessage(e)); }
});

on("sess:convert", async () => {
  const id = currentSessionId();
  if (!id) return;
  const ok = await confirmDialog({
    title: "按新框架重新分析",
    message: "把这场转成普通场次（旧稿保留为第 1 版），随后预览分析材料。确认后调用本机 agy 生成候选版；你看了差异再决定是否采用。本轮不自动纳入。",
    note: "转换后仍可取消分析。旧稿不会被改动。",
    confirmText: "转换并预览",
  });
  if (!ok) return;
  try {
    const r = await post("/api/history/" + encodeURIComponent(id) + "/convert");
    toastOk(r.note);
    emit("status:refresh");
    navigate(tabUrl(id, "overview"), { replace: true });
    const root = document.getElementById("main");
    setTimeout(() => startAnalyze(id, root, { candidateOnly: true }), 120);
  } catch (e) { toastErr(errMessage(e)); }
});

on("sess:raw", () => {
  const id = currentSessionId();
  if (!id) return;
  const u = new URLSearchParams(location.hash.split("?")[1] || "");
  if(u.get("found")==="analysis"){
    const href=location.hash;
    navigate(href.endsWith("&raw=1")?href.slice(0,-6):href+"&raw=1",{replace:true});
    return;
  }
  if (u.get("raw") === "1") u.delete("raw"); else u.set("raw", "1");
  navigate("/sessions/" + encodeURIComponent(id) + "?" + u.toString(), { replace: true });
});

on("sess:log", async (el) => {
  const aid = el.dataset.analysis;
  const drawer = openDrawer({ title: "agy 日志", wide: true, body: `<div class="skeleton" style="height:220px"></div>` });
  try {
    const r = await get("/api/analyses/" + encodeURIComponent(aid) + "/log");
    const a = r.analysis;
    drawer.body.innerHTML = `
      <div class="stack">
        <dl class="kv">
          <dt>版本</dt><dd>第 ${a.version} 版 · ${esc(a.status)}</dd>
          <dt>模型</dt><dd>${esc(a.model_resolved || "—")}</dd>
          <dt>耗时</dt><dd>${a.duration_ms ? Math.round(a.duration_ms / 1000) + " 秒" : "—"}</dd>
          <dt>提示词</dt><dd class="mono">${esc(a.prompt_path || "—")}</dd>
          <dt>日志文件</dt><dd class="mono">${esc(a.log_path || "—")}</dd>
          ${a.error_reason ? `<dt>失败原因</dt><dd>${esc(a.error_reason)}</dd>` : ""}
        </dl>
        <pre class="codeblock" style="max-height:60vh">${esc(r.log || "（没有日志内容）")}</pre>
        ${r.truncated ? `<p class="help">只显示日志最后约 20 KB。</p>` : ""}
      </div>`;
  } catch (e) {
    drawer.body.innerHTML = `<div class="banner danger">${icon("alert", 16)}<div>${esc(errMessage(e))}</div></div>`;
  }
});

on("version:restore", async (el) => {
  const id = el.dataset.id;
  const ok = await confirmDialog({ title: "恢复到此版本", message: "把这条记录改回该版本记录里的内容；会再写一条版本记录，累计视图重算。", confirmText: "恢复" });
  if (!ok) return;
  try { const r = await post("/api/versions/" + encodeURIComponent(id) + "/restore"); toastOk(r.note || "已恢复"); emit("status:refresh"); render({ keepScroll: true }); } catch (e) { toastErr(errMessage(e)); }
});

void findSegmentByText; void segmentIndexAt; void timecodeToSeconds;
