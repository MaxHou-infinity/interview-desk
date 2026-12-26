import { esc, icon, pct, num, fmtDateTime, fmtDateShort, state } from "../core.js";
import { renderMarkdown } from "../markdown.js";
import { radarChart, barList } from "../charts.js";
import { rhythmPanel } from "./rhythm.js";
import { renderTranscript, speakerSummary } from "../transcript.js";
import { sourceNotesPanel, itemCard, emptyState, statusChips, scorePill, scoreDots, tagChip, TAG_LABEL, KIND_LABEL, TYPE_LABEL } from "../components.js";
import { headingOf, conclusionSection, openingSection, pendingItems } from "../analysisText.js";
import { isStructuralLabel } from "../analysisText.js";
import { clarificationItem } from "../clarify.js";
import { decisionDesk } from "../decisionDesk.js";

const TABS = [
  { id: "overview", label: "决策工作台" },
  { id: "after", label: "访后回看" },
  { id: "transcript", label: "原文" },
  { id: "doc", label: "分析稿" },
  { id: "items", label: "事实与判断" },
  { id: "scores", label: "评分" },
  { id: "actions", label: "行动与承诺" },
  { id: "versions", label: "版本与日志" },
];

export function renderHeader(ctx, d) {
  const s = d.detail.session;
  const temp = Number(s.temporary_view) === 1;
  const inRollup = Number(s.in_rollup) === 1;
  const promoted = Boolean(s.promoted_at);
  const people = (d.detail.people || []).map((p) => {
    const dept = [p.dept_l1, p.dept_l2].filter(Boolean).join("/") || "未关联部门";
    return `<a class="chip info" href="#/insights/person/${encodeURIComponent(p.id)}?person=1" title="${esc(dept)}">${esc(p.name)}</a>`;
  }).join("");
  const actions = [`<button type="button" class="btn sm" data-model-use>${icon("shield",15)} 模型用途</button>`];
  if (!temp) actions.push(`<button class="btn primary" data-action="sess:analyze">${icon("play", 14)} ${d.detail.analyses && d.detail.analyses.length ? "重新分析" : "分析"}</button>`);
  actions.push(`<a class="btn" href="/api/sessions/${encodeURIComponent(s.id)}/export" download>${icon("download", 14)} 导出</a>`);
  actions.push(`<button class="btn ghost" data-action="sess:edit">${icon("edit", 14)} 编辑</button>`);
  if (inRollup && !promoted) actions.push(`<button class="btn ghost" data-action="sess:uncommit">移出累计</button>`);
  actions.push(`<button class="btn ghost" data-action="sess:archive">${icon("archive", 14)} 归档</button>`);
  return `
    <div class="row between session-tools">
      <div class="row">
        <a href="#/sessions">返回访谈记录</a>
        ${statusChips(s)}
        ${!temp&&!s.archived_at ? `<a class="btn sm" href="#/coach/${encodeURIComponent(s.id)}">管理复盘</a>
          <a class="btn sm" href="#/compare?session=${encodeURIComponent(s.id)}">跨场对照</a>
          <a class="btn sm" href="#/feedback?new=1&amp;session=${encodeURIComponent(s.id)}">安排反馈</a>
          <button class="btn sm" data-action="study:start" data-session="${esc(s.id)}">跨场研究</button>`:""}
        ${people || '<span class="dim">未关联人员</span>'}
        ${inRollup && d.detail.people?.length === 1 ? `<a class="btn sm" href="#/brief/${encodeURIComponent(d.detail.people[0].id)}?person=1">${icon("book",14)} 准备复访</a>` : ""}
      </div>
      <div class="row">${actions.join("")}</div>
    </div>
    ${d.detail.currentMaterial?.status==="stale"?`<aside class="banner warn material-hold" role="status"><div><strong>已采用报告的依据发生变化</strong><br>${esc(d.detail.currentMaterial.message)} <a href="#/sessions/${encodeURIComponent(s.id)}?tab=items">核对条目</a></div></aside>`:""}
    ${d.detail.currentMaterial?.scoresStale && d.detail.currentMaterial.status!=="stale"?`<p class="banner warn score-hold">${esc(d.detail.currentMaterial.scoreMessage||"旧评分的依据已失效，明细仅供回看，不纳入统计。")}</p>`:""}
    <details class="session-meta">
      <summary>场次信息${s.note ? "与备注" : ""}</summary>
      <div>${esc(s.date || "未填日期")} · ${esc(s.source_filename || "无文件名")} · ${esc(s.id)}</div>
      ${noteBlock(s, d)}
    </details>`;
}

function noteBlock(s, d) {
  const note = String(s.note || "");
  if (!note) return "";
  const m = note.match(/^(.*?)\s{0,}\|\s{0,}diag=(.*?)\s{0,}\|\s{0,}talk=(.*)$/s);
  let text = (m ? m[1] : note).trim();
  const diag = m ? m[2].trim() : "";
  const talk = m ? m[3].trim() : "";
  const temp = Number(s.temporary_view) === 1;
  if (!temp && /^【待定处理下的临时查看/.test(text)) {
    const versions = (d.detail.analyses || []).filter((a) => a.content_len > 0);
    const latest = versions.length ? versions[versions.length - 1].version : 1;
    text = "【历史稿导入】历史诊断原样导入为第 1 版" + (latest > 1 ? "；已按新框架重新分析（第 " + latest + " 版）。" : "，尚未按新框架重新分析。");
  }
  const paths = [diag ? "诊断稿：" + diag : "", talk ? "文字稿：" + talk : ""].filter(Boolean);
  return `<div class="dim" style="font-size:12px;margin-top:6px;max-width:90ch;line-height:1.6">${esc(text)}${paths.length ? `<div class="mono" style="font-size:11px;opacity:.8;overflow-wrap:anywhere">${paths.map((x) => esc(x)).join("<br>")}</div>` : ""}</div>`;
}

export function renderTabs(ctx, d) {
  const s = d.detail.session;
  const counts = {
    items: (d.detail.facts || []).length + (d.detail.judgments || []).length,
    actions: (d.detail.actions || []).length,
    versions: d.detail.historyCount??d.versions?.length,
    scores: (d.detail.scores || []).length,
  };
  const tabs=TABS.filter(t=>t.id!=="after"||(!s.temporary_view&&!s.archived_at));
  return `<div class="tabs session-tabs" role="tablist">${tabs.map((t) => `
    <button class="tab${d.tab === t.id ? " active" : ""}" role="tab" aria-selected="${d.tab === t.id}" data-action="sess:tab" data-tab="${t.id}">
      ${t.label}${counts[t.id] ? `<span class="count">${counts[t.id]}</span>` : ""}
  </button>`).join("")}</div>`;
}

function diffLine(kind, x) {
  if (kind === "changed") {
    return `<div class="cand-change"><div class="d-del">− ${esc(x.before.content)}</div><div class="d-add">＋ ${esc(x.after.content)}</div></div>`;
  }
  return `<div class="cand-${kind === "added" ? "add" : "del"}">${kind === "added" ? "＋" : "−"} ${esc(x.content)}</div>`;
}

export function candidateBanner(d) {
  const c = d.detail.candidate;
  if (!c) return "";
  const diff = c.diff || {};
  const counts = diff.counts || {};
  const labels = { facts: "事实", judgments: "判断", actions: "行动" };
  const summary = ["facts", "judgments", "actions"].map((k) => {
    const n = counts[k] || {};
    return `${labels[k]} +${n.added || 0} 改 ${n.changed || 0} 删 ${n.removed || 0}`;
  }).join(" · ");
  const blocks = ["facts", "judgments", "actions"].map((k) => {
    const ch = (diff.changes || {})[k] || {};
    const n = counts[k] || {};
    const rows = [
      ...(ch.changed || []).map((x) => diffLine("changed", x)),
      ...(ch.added || []).map((x) => diffLine("added", x)),
      ...(ch.removed || []).map((x) => diffLine("removed", x)),
    ].join("");
    return `<details class="cand-group"><summary>${labels[k]}：新增 ${n.added || 0} · 修改 ${n.changed || 0} · 删除 ${n.removed || 0} · 未变 ${n.same || 0}</summary>${rows || `<div class="dim">没有逐条差异。</div>`}</details>`;
  }).join("");
  return `
    <div class="banner info candidate-banner">
      ${icon("split", 16)}
      <div>
        <strong>有候选版（第 ${c.version} 版）未采用</strong>　${d.detail.currentAnalysisId?"仅沿用依据仍有效的评分。":"首次分析只存为候选，采用后场次才纳入累计。"}
        ${c.material?.scoresStale?`<p class="banner warn">${esc(c.material.scoreMessage || "沿用的评分依据已失效，本次不计分。")}</p>`:""}
        ${c.material?.status==="stale"?`<p class="banner warn">${esc(c.material.message)}</p>`:
          c.material?.status==="current"?`<p>本版使用本场原文${c.material.withCorrections?"和澄清":""}${c.material.records?"，另附 "+c.material.records+" 条已核前序记录":"，未引用其他场次记录"}。</p>`:
          '<p>此版本没有完整的输入记录，请人工核对原始材料。</p>'}
        <details class="candidate-diff"><summary>看差异（${esc(summary)}）</summary>
          ${diff.hasBase ? "" : `<p class="help">${esc(diff.note || "当前版本没有可对照的结构化条目。")}</p>`}
          <div class="cand-groups">${blocks}</div>
        </details>
      </div>
      <span class="spacer"></span>
      <div class="row" style="gap:6px">
        <a class="btn sm" href="#/sessions/${esc(d.detail.session.id)}?tab=doc&ver=${c.version}">看候选稿</a>
        <button class="btn sm primary" data-action="sess:adopt" data-ver="${c.version}" ${c.material?.status==="stale"?"disabled":""}>采用这一版</button>
      </div>
    </div>`;
}

function legacyBanner(d) {
  const s = d.detail.session;
  if (Number(s.temporary_view) !== 1) return "";
  return `
    <div class="banner warn">${icon("history", 16)}
      <div><strong>临时查看</strong>：这是历史诊断稿，不进入累计、不能直接分析。旧稿结构与新框架不同，三个视图里看不到它。
      <br>你可以：<strong>原样纳入累计</strong>（按旧稿解析写入，可一键撤回）、<strong>按新框架重新分析</strong>（调用 agy，旧稿保留为第 1 版），或在洞察页打开<strong>试算视图</strong>先看效果。</div>
      <span class="spacer"></span>
      <div class="row" style="gap:6px">
        <button class="btn sm" data-action="sess:promote">原样纳入累计</button>
        <button class="btn sm" data-action="sess:convert">按新框架重新分析</button>
      </div>
    </div>`;
}

function promotedBanner(d) {
  const s = d.detail.session;
  if (!s.promoted_at) return "";
  return `
    <div class="banner accent">${icon("check", 16)}
      <div><strong>已按旧稿原样纳入累计</strong>（${esc(fmtDateTime(s.promoted_at))}）。条目来源标为「历史稿」，旧维度分数原样保留、不折算。</div>
      <span class="spacer"></span><button class="btn sm" data-action="sess:demote">撤回纳入</button>
    </div>`;
}

function reviewList(title, hint, rows) {
  if (!rows?.length) return "";
  return `<details class="card collapse-card review-list">
    <summary class="card-head"><h3>${esc(title)}</h3><span class="sub">${rows.length} 条</span></summary>
    <div class="card-body"><div class="help">${esc(hint)}</div>
    <ol>${rows.map(text => `<li>${esc(text)}</li>`).join("")}</ol></div>
  </details>`;
}

function officiallyIncluded(row){
  return row.inOfficialRollup===true;
}
function clarificationPanel(d,cl,pending){
  const ready=d.analysis?.status==="committed"&&d.detail.session.in_rollup&&!d.detail.session.archived_at;
  const current=cl?.items.filter(i=>!i.historical)||[];
  const history=cl?.items.filter(i=>i.historical)||[];
  const count=current.filter(i=>i.status==="open").length;
  const confirmed=cl?.confirmed?.length||0;
  const version=d.analysis?`第 ${d.analysis.version} 版`:"";
  const renderItems=list=>`<div class="items-group">${list.map(clarificationItem).join("")}</div>`;
  const summary=cl?`${version} · 待处理 ${count} · 已处理 ${current.length-count}${history.length?" · 历史 "+history.length:""}`:
    ready?"需重新读取":version;
  return `<details class="card collapse-card" data-review data-ui-key="session:review">
    <summary class="card-head"><h3>待核</h3><span class="sub">${esc(summary)}</span></summary>
    <div class="card-body stack tight">
      ${!cl&&ready?'<div class="banner warn">未能核对待核问题与当前稿件，暂时只读。<button type="button" class="btn xs" data-action="route:reload">重试</button></div>':""}
      ${ready&&confirmed?`<div class="row"><button type="button" class="btn xs primary" data-action="sess:reanalyze">${icon("sparkles",13)} 按澄清重新分析</button>
        <span class="help">可用 ${confirmed} 条 · 先预览实际输入，新稿先作候选。</span></div>`:""}
      ${current.length?`<p class="help">业务备注不关闭待核，不作为事实。转写说明只留在本场。可用于再分析的内容另有标识。</p>${renderItems(current)}`:
        !cl&&pending.length?`<p class="help">以下是稿件中的问题，仅供回看。</p><ul>${pending.map(p=>`<li>${esc(p)}</li>`).join("")}</ul>`:
        '<span class="dim">当前稿件没有待核问题。</span>'}
      ${history.length?`<details class="cl-history"><summary>历史问题与处理记录 · ${history.length} 条</summary>
        <p class="help">逐条标注原稿版本。更换稿件后，即使问题相同，也请单独核对。</p>${renderItems(history)}</details>`:""}
    </div>
  </details>`;
}

export function renderOverview(ctx, d) {
  const det = d.detail;
  const s = det.session;
  const temp = Number(s.temporary_view) === 1;
  if (temp && det.legacy) return rhythmPanel(d) + renderLegacyOverview(ctx, d);
  const md = d.analysis ? d.analysis.content_md : "";
  const hasAnalysis = Boolean(md);
  const held=det.currentMaterial?.status==="stale" || d.analysis?.material?.status==="stale";
  const concl = conclusionSection(md);
  const opening = hasAnalysis && !concl.found ? openingSection(md) : null;
  const heading = headingOf(concl.md.split("\n")[0]);
  const summary = /^(结论|先说结论|总体结论|核心结论|总结)$/.test(heading?.text) ? concl.md.split("\n").slice(1).join("\n") : concl.md;
  const conclusion = !hasAnalysis ? "" : concl.found ? renderMarkdown(summary).html : opening && opening.found ? renderMarkdown(opening.md).html : "";
  const pending = pendingItems(md);
  const cl = d.clarifications || null;
  const analyses = d.detail.analyses || [];
  const latest = analyses.length ? analyses[analyses.length - 1] : null;
  const latestFailed = !hasAnalysis && Boolean(latest && latest.status === "failed");
  const wt = det.weightedTotal || {};

  const inRollupFacts = (det.facts || []).filter((f) => officiallyIncluded(f) && !isStructuralLabel(f.content));
  const facts = inRollupFacts.slice(0, 8);
  const promises = (det.actions || []).filter((a) => a.kind === "promise" && a.status === "open");
  const actions = (det.actions || []).filter((a) => !["promise","conditional","rejected","unresolved"].includes(a.kind) && a.status === "open");

  const left = `
    <div class="stack sticky-col">
      <details class="card collapse-card" ${held || d.desk?.total ? "" : "open"}>
        <summary class="card-head"><h3>${held?"AI 复盘 · 仅供历史回看":"AI 复盘 · 待核对"}</h3><span class="spacer"></span>${d.analysis ? `<span class="chip ghost">第 ${d.analysis.version} 版</span>` : ""}</summary>
        <div class="card-body">
          ${d.analysis?.material?.status==="stale"?`<p class="banner warn">${esc(d.analysis.material.message)}</p>`:""}
          ${sourceNotesPanel(d.analysis?.sourceNotes, s.id)}
          ${conclusion
            ? `${!concl.found ? `<div class="banner" style="margin-bottom:10px">${icon("info", 15)}<div>这一版分析稿没有单独的「结论」小节，下面是开头部分。<button type="button" class="btn xs ghost" data-action="sess:tab" data-tab="doc">看完整分析稿</button></div></div>` : ""}<div class="doc">${conclusion}</div>`
            : latestFailed
              ? emptyState({ iconName: "alert", title: "分析失败", desc: "上一次分析失败，没有结论。" + (latest.error_reason ? "原因：" + String(latest.error_reason).slice(0, 160) : "") + "。失败的分析不进入累计。", action: `<button type="button" class="btn" data-action="sess:tab" data-tab="doc">看失败原因和日志</button>` })
              : hasAnalysis
                ? emptyState({ iconName: "book", title: "没有找到「结论」小节", desc: "这一版分析稿里既没有「结论」小节，也没有可显示的开头。", action: `<button type="button" class="btn" data-action="sess:tab" data-tab="doc">打开分析稿</button>` })
                : emptyState({ iconName: "sparkles", title: "尚未分析", desc: "无需启动模型即可查看发言节奏和原文。分析前请核对 访谈人 的身份和可用材料。默认先看候选版，核对后再决定是否纳入场次。事实、判断、行动与承诺均需逐条核实后才纳入。", action: `<button type="button" class="btn primary" data-action="sess:analyze">${icon("play", 14)} ${analyses.length ? "重新分析" : "开始分析"}</button>` })}
        </div>
      </details>
      ${reviewList("复访待问", "分析稿建议下次核实的问题，回答前请勿作为判断依据。", d.analysis?.reviewQuestions)}
      <div class="card">
        <div class="card-head"><h3>访谈者评分</h3><span class="sub">访谈人 · 只读</span><span class="spacer"></span><button class="btn xs ghost" data-action="sess:tab" data-tab="scores">详情</button></div>
        <div class="card-body">
          <div class="row between" style="align-items:flex-end">
            <div>${wt.status === "ok" ? scorePill(wt.score) : `<span class="dim">${esc(wt.message || "暂无总分")}</span>`}</div>
            <div class="dim" style="font-size:12px">${esc(wt.confirmed ? "已确认占比" : "建议占比，尚未最终确认")}</div>
          </div>
          ${wt.status === "ok" ? barList(wt.breakdown.map((b) => ({ label: b.dimension, value: b.score, max: 5, text: num(b.score), labelWidth: 132 }))) : ""}
          ${wt.status === "incomplete" ? `<div class="help" style="margin-top:8px">缺维：${esc((wt.missing || []).join("、"))}（不按其余维度凑总分）</div>` : ""}
          ${wt.status === "dimension_mismatch" ? `<div class="help" style="margin-top:8px">维度名对不上固定 7 维：${esc((wt.unmatched || []).join("、"))}。旧分数原样保留，不折算。</div>` : ""}
        </div>
      </div>
    </div>`;

  const right = `
    <div class="stack">
      ${rhythmPanel(d)}
      <details class="card collapse-card">
        <summary class="card-head"><h3>已累计的核实记录</h3><span class="sub">${inRollupFacts.length} 条${inRollupFacts.length > 8 ? " · 预览前 8 条" : ""}</span></summary>
        <div class="card-body">${facts.length ? `<div class="items-group">${facts.map((f) => itemCard({ ...f, type: "fact", editable: true }, { compact: true })).join("")}</div>` : emptyState({ title: "还没有已核实事件", desc: "候选陈述不等于业务事件。" })}</div>
      </details>
      ${clarificationPanel(d,cl,pending)}
      <details class="card collapse-card">
        <summary class="card-head"><h3>承诺候选及跟进</h3><span class="sub">待核 ${promises.filter(a => !a.in_rollup).length} 条 · 跟进中 ${promises.filter(a => a.in_rollup).length} 条</span></summary>
        <div class="card-body">${promises.length ? `<div class="items-group">${promises.map((a) => itemCard({ ...a, type: "promise", editable: true }, { compact: true })).join("")}</div>` : `<span class="dim">没有未完成的承诺。</span>`}</div>
      </details>
      <details class="card collapse-card">
        <summary class="card-head"><h3>建议行动</h3><span class="sub">共 ${actions.length} 条${actions.length > 6 ? " · 预览前 6 条" : ""}</span></summary>
        <div class="card-body">${actions.length ? `<div class="items-group">${actions.slice(0,6).map((a) => itemCard({ ...a, type: "action", editable: true }, { compact: true })).join("")}</div>` : `<span class="dim">暂无建议行动。</span>`}</div>
      </details>
    </div>`;
  const dateWarning=(d.analysis?.sourceNotes||[]).find(n=>String(n.message).includes("标题日期与所选场次日期不同"));
  return `${legacyBanner(d)}${promotedBanner(d)}${dateWarning?`<div class="banner warn">${esc(dateWarning.message)}</div>`:""}${held?`<div class="card pad"><h3>旧议题已暂停</h3><p class="help">本页暂不展示依赖旧报告的决策建议。可回看原文、历史版本和已单独核实的记录。</p></div>`:decisionDesk(d)}<div class="grid grid-sidebar session-overview">${left}${right}</div>`;
}

function legacyBucketTitle(b) {
  return { fact: "业务事实", judgment: "判断", insight: "人性洞察", focus: "访谈人 需要关注的", promise: "当场答应", action: "建议行动", pending: "待核", strength: "做得好的", improvement: "待提升" }[b] || b;
}

function legacyItemCard(it) {
  const type = it.bucket === "fact" ? "fact" : it.bucket === "judgment" || it.bucket === "insight" ? "judgment" : it.bucket === "promise" ? "promise" : it.bucket === "action" ? "action" : it.bucket;
  const item = {
    id: "lg:" + it.order,
    type,
    session_id: "",
    content: it.content,
    title: it.title,
    speaker: it.speaker,
    timepoint: (it.timepoints || []).join(" "),
    source_ref: it.source_ref,
    origin: "legacy",
    legacy: true,
    editable: false,
    kind: it.kind,
    status: "open",
  };
  return itemCard(item, {});
}

export function renderLegacyOverview(ctx, d) {
  const lg = d.detail.legacy;
  const byBucket = {};
  for (const it of lg.items || []) (byBucket[it.bucket] ||= []).push(it);
  const order = ["fact", "judgment", "insight", "focus", "promise", "action", "pending", "strength", "improvement"];
  const participants = (lg.participants || []).map((p) => `<a class="chip info" href="#/insights/person/${encodeURIComponent(p.id)}?person=1">${esc(p.name)}${p.dept_l1 ? " · " + esc(p.dept_l1) : ""}</a>`).join("");
  const guessed = (lg.participantsGuess || []).filter((g) => !(lg.participants || []).some((p) => p.name === g.name));
  const sections = order.filter((b) => (byBucket[b] || []).length).map((b) => `
    <div class="card">
      <div class="card-head"><h3>${legacyBucketTitle(b)}</h3><span class="sub">${byBucket[b].length} 条</span></div>
      <div class="card-body"><div class="items-group">${byBucket[b].map(legacyItemCard).join("")}</div></div>
    </div>`).join("");
  return `
    ${legacyBanner(d)}
    <div class="stack" style="margin-top:14px">
      <div class="card">
        <div class="card-head"><h3>旧稿结论</h3><span class="chip ghost">格式：${esc(lg.format)}</span></div>
        <div class="card-body">
          ${lg.conclusion ? `<div class="doc">${renderMarkdown(lg.conclusion).html}</div>` : `<span class="dim">旧稿里没有单独的结论节。</span>`}
          <div class="row" style="margin-top:12px">
            <span class="muted">参与人（按稿子标题与花名册姓名完全一致匹配）：</span>
            ${participants || `<span class="dim">没有匹配到花名册人员</span>`}
            ${guessed.map((g) => `<span class="chip warn" title="稿子里出现但花名册里没有同名人员，不自动挂接">${esc(g.name)}（花名册无）</span>`).join("")}
          </div>
          ${lg.warnings && lg.warnings.length ? `<div class="banner warn" style="margin-top:10px">${icon("alert", 15)}<div>解析提示：${esc(lg.warnings.join("；"))}</div></div>` : ""}
        </div>
      </div>
      <div class="grid grid-2">${sections}</div>
    </div>`;
}

export function renderTranscriptTab(ctx, d) {
  if (!d.transcript) return `<div class="card pad">${emptyState({ iconName: "mic", title: "没有原文", desc: "这场没有存档文字稿。" })}</div>`;
  const t = d.transcript;
  return `
    <div class="card">
      <div class="card-head transcript-find">
        <h3>原文</h3>
        <select id="trWho" class="input" aria-label="在指定说话人的发言中查找">
          <option value="">全部说话人（${t.speakers.length}）</option>
          ${[...new Set(t.segments.map(s=>s.speaker))].map((name,i)=>`<option value="${i}">${esc(name||"未标注")}</option>`).join("")}
        </select>
        <div class="search-input">${icon("search", 14)}<input id="trSearch" class="input" type="search" aria-label="在本场原文里查找" placeholder="搜原话，回车找下一段" maxlength="180" autocomplete="off"></div>
        <span data-tr-count aria-live="polite">${t.segments.length} 段</span>
        <button type="button" class="btn sm" data-tr-go="-1" title="Shift + 回车" disabled>上一段</button>
        <button type="button" class="btn sm" data-tr-go="1" title="回车" disabled>下一段</button>
      </div>
      <div class="card-body">
        ${(t.warnings||[]).map(w=>`<p class="banner warn">${esc(w)}。请对照原文件核对发言归属。</p>`).join("")}
        <div id="trSummary" style="margin-bottom:10px">${speakerSummary(t)}</div>
        <div id="trBody">${renderTranscript(t, {allowClips:!d.detail.session.temporary_view && !d.detail.session.archived_at})}</div>
      </div>
    </div>`;
}

function adopted(detail,a) {
  const s=detail.session;
  return a&&a.id===detail.currentAnalysisId&&a.status==="committed"&&s.in_rollup===1&&
    !s.archived_at&&!s.temporary_view&&a.material?.status!=="stale";
}
function reportLabel(detail,a){
  if(a.status==="failed")return "失败";
  if(detail.session.archived_at)return "已归档";
  if(detail.session.temporary_view)return "临时查看";
  if(a.material?.status==="stale")return "已过期";
  if(adopted(detail,a))return "当前版本";
  if(a.id===detail.currentAnalysisId&&!detail.session.in_rollup)return "已退出累计";
  if(a.prompt_version==="legacy-import-undecided")return "旧稿";
  if(a.id===detail.candidate?.id&&a.status==="draft")return "候选版";
  return a.status==="draft"?"过往草稿":"旧版";
}

export function renderDocTab(ctx, d) {
  if(d.missingVersion)return `<div class="card pad" data-version-unavailable>
    <p class="banner warn" role="status">指定的分析版本已不可用。请在版本记录中重新核对。</p>
    <a class="btn" href="#/sessions/${encodeURIComponent(d.id)}?tab=versions">查看版本记录</a></div>`;
  const analyses = d.detail.analyses || [];
  const withContent = analyses.filter((a) => a.content_len > 0);
  if (!analyses.length) {
    return `<div class="card pad">${emptyState({ iconName: "book", title: "还没有分析稿", desc: "点右上角「分析」预览材料，确认后才会调用模型。", action: `<button class="btn primary" data-action="sess:analyze">${icon("play", 14)} 开始分析</button>` })}</div>`;
  }
  const cur = d.analysis;
  const a = cur || analyses[analyses.length - 1];
  const failed = a.status === "failed" || !a.content_md;
  const md = cur ? cur.content_md : "";
  const rendered = md ? renderMarkdown(md) : { html: "", toc: [] };
  const raw = ctx.query.raw === "1";
  const aLabel=x=>reportLabel(d.detail,x);
  const adoptedVersion=analyses.find(x=>adopted(d.detail,x));
  const isCandidate = a.status==="draft"&&a.id===d.detail.candidate?.id&&!d.detail.session.archived_at&&!!a.content_md;
  return `
    <div class="stack">
      <div class="row">
        <label class="field inline" style="flex-direction:row;align-items:center;gap:8px"><span class="muted">版本</span>
          <select class="select" id="docVersion" style="width:220px">
            ${analyses.map((x) => `<option value="${x.version}" ${x.version === a.version ? "selected" : ""}>第 ${x.version} 版 · ${esc(aLabel(x))}${x.content_len ? "" : "（失败）"} · ${esc(fmtDateTime(x.created_at))}</option>`).join("")}
          </select></label>
        ${isCandidate ? `<button class="btn sm primary" data-action="sess:adopt" data-ver="${a.version}" ${a.material?.status==="stale"?"disabled":""}>采用这一版</button>` : ""}
        ${a.model_resolved ? `<span class="chip ghost">${esc(a.model_resolved)}</span>` : ""}
        ${a.duration_ms ? `<span class="chip ghost">耗时 ${Math.round(a.duration_ms / 1000)} 秒</span>` : ""}
        <span class="spacer" style="flex:1"></span>
        <button class="btn sm ghost" data-action="sess:raw">${raw ? "渲染视图" : "看原始 Markdown"}</button>
        <button class="btn sm ghost" data-action="sess:log" data-analysis="${esc(a.id)}">${icon("list", 13)} agy 日志</button>
      </div>
      ${md&&!adopted(d.detail,a)?`<aside class="banner warn" role="status" data-historical-analysis>第 ${a.version} 版 · ${esc(aLabel(a))}。仅供对照，当前采用情况请查看版本记录。</aside>`:""}
      ${failed ? `<div class="banner danger">${icon("alert", 16)}<div><strong>第 ${a.version} 版分析失败</strong>：${esc(a.error_reason || "未知原因")}<br>失败的分析不存成结论、不进入累计。可以重试。</div></div>` : ""}
      ${a.material?.status==="stale"?`<p class="banner warn">${esc(a.material.message)}</p>`:""}
      ${sourceNotesPanel(cur?.sourceNotes, d.detail.session.id)}
      ${md ? (raw ? `<pre class="doc" style="white-space:pre-wrap;background:var(--surface-2);padding:16px;border-radius:12px">${esc(md)}</pre>`
        : `<div class="doc-layout">
            <div class="card pad"><div class="doc" id="docBody">${rendered.html}</div></div>
            <nav class="doc-toc" aria-label="目录">${rendered.toc.filter((t) => t.level <= 3).map((t) => `<button type="button" class="toc-link lvl${t.level}" data-action="doc:anchor" data-id="${esc(t.id)}">${esc(t.text)}</button>`).join("")}</nav>
          </div>`) : ""}
      ${withContent.length > 1 ? `<p class="help">这一场有 ${withContent.length} 版带正文的分析。${adoptedVersion?`当前采用第 ${adoptedVersion.version} 版。`:"请在版本记录中核对各稿件和依据状态。"}切换查看不会替换已保存的版本。</p>` : ""}
    </div>`;
}

export function renderItemsTab(ctx, d) {
  const det = d.detail;
  const temp = Number(det.session.temporary_view) === 1;
  const q = ctx.query.iq || "";
  const speaker = ctx.query.speaker || "";
  const tag = ctx.query.tag || "";
  const onlyRollup = ctx.query.rollup === "1";
  const onlyReview = ctx.query.reviewOnly === "1";
  if (temp && det.legacy) {
    return `<div class="card pad">${emptyState({ iconName: "history", title: "旧稿条目在「概览」里", desc: "临时查看场次按旧稿分桶展示；原样纳入累计后才会进入正式的事实/判断列表。" })}</div>`;
  }
  const all = [
    ...(det.facts || []).map((f) => ({ ...f, type: "fact", editable: true })),
    ...(det.judgments || []).map((j) => ({ ...j, type: "judgment", editable: true })),
  ];
  const structuralCount = all.filter((x) => isStructuralLabel(x.content)).length;
  const showStructural = ctx.query.structural === "1";
  const visible = showStructural ? all : all.filter((x) => !isStructuralLabel(x.content));
  const speakers = [...new Set(visible.map((x) => x.speaker).filter(Boolean))];
  const needsCheck=x=>x.draft_state==="review"||["held","unassigned"].includes(x.attribution?.state);
  const filtered = visible.filter((x) => {
    if (q && !String(x.content).toLowerCase().includes(q.toLowerCase())) return false;
    if (speaker && (x.speaker || "") !== speaker) return false;
    if (tag && (x.dept_tag || "") !== tag) return false;
    if (onlyReview && !needsCheck(x)) return false;
    if (onlyRollup && !officiallyIncluded(x)) return false;
    return true;
  });
  const facts = filtered.filter((x) => x.type === "fact");
  const judgments = filtered.filter((x) => x.type === "judgment");
  const group = (rows, title) => `
    <div class="card">
      <div class="card-head"><h3>${title}</h3><span class="sub">${rows.length} 条</span></div>
      <div class="card-body">${rows.length ? `<div class="items-group">${rows.map((x) => itemCard(x, { query: q })).join("")}</div>` : emptyState({ title: "没有条目", desc: "抽不出来时保持空，不编造。" })}</div>
    </div>`;
  return `
    <div class="stack">
      <div class="row">
        <div class="search-input">${icon("search", 15)}<input class="input" id="itemQ" value="${esc(q)}" placeholder="在这场的条目里搜…" autocomplete="off" /></div>
        <select class="select" id="itemSpeaker" style="width:160px"><option value="">全部说话人</option>${speakers.map((s) => `<option value="${esc(s)}" ${s === speaker ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        <select class="select" id="itemTag" style="width:170px"><option value="">全部标记</option>${Object.entries(TAG_LABEL).map(([k, v]) => `<option value="${k}" ${k === tag ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>
        <label class="check"><input type="checkbox" id="itemStructural" ${showStructural ? "checked" : ""} /> 显示结构性小标题${structuralCount ? `（${structuralCount}）` : ""}</label>
        <label class="check"><input type="checkbox" id="itemRollup" ${onlyRollup ? "checked" : ""} /> 只看已进累计</label>
        <span class="spacer" style="flex:1"></span>
        <span class="muted num">${filtered.length} / ${all.length}${!showStructural && structuralCount ? `（已隐藏 ${structuralCount} 条结构性小标题）` : ""}</span>
      </div>
      <div class="banner">
        ${icon("info", 15)}<div>核对发言只保留在本场。核实事件请查验原件、出具方和完整摘录。人员归属待核时，记录暂不进入累计。</div>
        <a class="btn xs" href="#/sessions/${encodeURIComponent(det.session.id)}?tab=items${onlyReview ? "" : "&reviewOnly=1"}">${onlyReview ? "查看全部" : "仅看待核实 · " + visible.filter(needsCheck).length}</a>
      </div>
      <div class="grid grid-2">${group(facts, "陈述与事件记录")}${group(judgments, "AI 判断与假设")}</div>
    </div>`;
}

export function renderScoresTab(ctx, d) {
  const det = d.detail;
  const scores = det.scores || [];
  const wt = det.weightedTotal || {};
  if (!scores.length) {
    return `<div class="card pad">${emptyState({ iconName: "target", title: "暂无分数", desc: "新分析固定 7 维、每维 1–5 分；加权总分按占比计算。历史旧稿多数没有按这 7 维打分。" })}</div>`;
  }
  const rows = scores.map((s) => `
    <tr>
      <td class="title">${esc(s.dimension)}</td>
      <td class="num nowrap">${scoreDots(s.score)} <b class="num" style="margin-left:6px">${num(s.score)}</b></td>
      <td class="score-reason">${s.rationale ? esc(s.rationale) : '<span class="dim">未提取到对应依据</span>'}</td>
    </tr>`).join("");
  const stale=wt.status==="stale" || det.currentMaterial?.scoresStale;
  const tied = !stale && scores.length > 1 && scores.every(s => s.score != null && s.score === scores[0].score);
  const breakdown = wt.status === "ok" ? wt.breakdown : [];
  return `
    <div class="stack">
      <div class="banner">${icon("shield", 16)}<div><strong>${stale?"评分已暂停，仅供回看":tied ? "本场各项同分" : "分数只读"}</strong>
        ${tied ? ' 不能据此排出强弱。选一轮问答，看看自己的问法给对方留下了多少表达空间。' : " 仅供访谈者自我复盘。"}
        ${esc(wt.confirmed ? "按你已确认的占比计算。" : "占比采用建议值，可在设置里调整。")}
        ${tied && !det.session?.archived_at && d.id ? '<a class="btn xs" href="#/coach/' + encodeURIComponent(d.id) + '">回看问答</a>' : ""}</div></div>
      <div class="grid grid-sidebar">
        <div class="card flush">
          <div class="card-head"><h3>${stale?"历史维度分数":"分维度分数"}</h3><span class="sub">${scores.length} 个维度</span></div>
          <div class="table-wrap"><table class="table score-table"><thead><tr><th>维度</th><th class="num">分数</th><th>依据</th></tr></thead><tbody>${rows}</tbody></table></div>
          ${wt.status === "incomplete" ? `<div class="card-foot">缺维：${esc((wt.missing || []).join("、"))}。缺任一维不算总分，不拿其余维度凑。</div>` : ""}
          ${wt.status === "dimension_mismatch" ? `<div class="card-foot">维度名对不上固定 7 维（${esc((wt.unmatched || []).join("、"))}）：旧分数原样保留，不改写成新维度名，也不算加权总分。</div>` : ""}
        </div>
        <div class="card">
          <div class="card-head"><h3>加权总分</h3></div>
          <div class="card-body">
            <div style="margin-bottom:10px">${wt.status === "ok" ? scorePill(wt.score) : `<span class="dim">${esc(wt.message || "无法计算")}</span>`}</div>
            ${breakdown.length ? barList(breakdown.map((b) => ({ label: b.dimension, value: b.contribution, max: 1, text: num(b.contribution) + "（" + b.score + "×" + Math.round(b.weight * 100) + "%）", labelWidth: 132 }))) : ""}
            <p class="help" style="margin-top:10px">加权总分 = Σ(维分 × 占比)，结果仍在 1–5。${esc(wt.confirmed ? "" : "建议占比：信任 15% · 倾听 20% · 多说 10% · 觉察 15% · 分寸 10% · 推进 20% · 风险 10%。")}</p>
          </div>
        </div>
      </div>
    </div>`;
}

export function renderActionsTab(ctx, d) {
  const actions = (d.detail.actions || []).map((a) => ({ ...a, type: a.kind === "promise" ? "promise" : "action", editable: true }));
  const promises = actions.filter((a) => a.type === "promise");
  const nonObligations = actions.filter(a=>["conditional","rejected","unresolved"].includes(a.kind));
  const todos = actions.filter((a) => a.type === "action"&&!nonObligations.includes(a));
  const group = (rows, title, sub) => `
    <div class="card">
      <div class="card-head"><h3>${title}</h3><span class="sub">${sub}</span></div>
      <div class="card-body">${rows.length ? `<div class="items-group">${rows.map((x) => itemCard(x, {})).join("")}</div>` : emptyState({ title: "没有条目", desc: "分析稿「Action / 建议你进一步问的 / 你当场答应的」下的条目会出现在这里。" })}</div>
    </div>`;
  return `
    <div class="stack">
      ${reviewList("意向与未约定事项", "以下内容取自分析稿，不应视作已承诺。历史清单请对照原文复核。", d.analysis?.excludedFollowups)}
      <p class="help">标有「仅限本场」的建议只供参考。其余行动与承诺核实后才进入跟进。修改内容、类别、负责人或期限后须重新核实。${esc(KIND_LABEL.verify)} / ${esc(KIND_LABEL.decide)} / ${esc(KIND_LABEL.advance)} 对应累计视图建议里的「先核 / 要拍板 / 可以推进」。</p>
      <div class="grid grid-2 agreement-grid">
        ${group(todos, "建议行动", `共 ${todos.length} 项 · ${todos.filter(x => x.in_rollup && x.status === "open").length} 项跟进中`)}
        ${group(promises, "承诺候选（核实后才成立）", `${promises.filter((x) => x.status === "open").length} 项待核或跟进`)}
        ${group(nonObligations,"非承诺事项（仅本场）",`${nonObligations.length} 条，非履约任务`)}
      </div>
    </div>`;
}

const EDITABLE_FIELDS = ["content", "speaker", "title", "timepoint", "source_ref", "dept_tag", "status", "kind", "owner", "due"];

export function diffFields(before, after) {
  const b = before || {};
  const a = after || {};
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => EDITABLE_FIELDS.includes(k));
  const rows = [];
  for (const k of keys) {
    const bv = b[k] == null ? "" : String(b[k]);
    const av = a[k] == null ? "" : String(a[k]);
    if (bv !== av) rows.push({ field: k, before: bv, after: av });
  }
  return rows;
}

export function renderVersionsTab(ctx, d) {
  const versions = d.versions || [];
  const analyses = d.detail.analyses || [];
  return `
    <div class="stack">
      <div class="card flush">
        <div class="card-head"><h3>分析记录</h3><span class="sub">${analyses.length} 次</span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>版本</th><th>状态</th><th>模型</th><th class="num">耗时</th><th>时间</th><th>说明</th><th></th></tr></thead><tbody>
          ${analyses.map((a) => {
            const isCandidate = a.status==="draft"&&a.id===d.detail.candidate?.id&&a.content_len>0;
            const stLabel = reportLabel(d.detail,a);
            return `<tr>
            <td class="num">v${a.version}</td>
            <td><span class="chip ${a.status === "failed" ? "danger" : adopted(d.detail,a) ? "accent" : isCandidate ? "warn" : "ghost"}">${esc(stLabel)}</span></td>
            <td>${esc(a.model_resolved || "—")}</td>
            <td class="num">${a.duration_ms ? Math.round(a.duration_ms / 1000) + " 秒" : "—"}</td>
            <td class="num nowrap">${esc(fmtDateTime(a.created_at))}</td>
            <td class="dim">${esc(a.error_reason || a.material?.message || "")}</td>
            <td class="shrink">${a.status !== "failed" && a.status !== "committed" && a.content_len ? `<button class="btn xs ${isCandidate ? "primary" : "ghost"}" data-action="${isCandidate ? "sess:adopt" : "sess:restore"}" data-ver="${a.version}" ${a.material?.status==="stale"?"disabled":""}>${isCandidate ? "采用这一版" : "撤回为这一版"}</button>` : ""}<button class="btn xs ghost" data-action="sess:log" data-analysis="${esc(a.id)}">日志</button></td>
          </tr>`;
          }).join("") || `<tr><td colspan="7" class="dim">还没有分析记录。</td></tr>`}
        </tbody></table></div>
      </div>
      <div class="card flush">
        <div class="card-head"><h3>修改版本</h3><span class="sub">${versions.length} 条</span><span class="spacer"></span><a class="btn xs ghost" href="#/versions?session_id=${encodeURIComponent(d.id)}">在版本页查看全部</a></div>
        ${versions.length ? `<div class="list">${versions.map((v) => {
          let before = null;
          let after = null;
          try { before = JSON.parse(v.before_json); } catch (e) { before = null; }
          try { after = v.after_json ? JSON.parse(v.after_json) : null; } catch (e) { after = null; }
          const diff = diffFields(before, after);
          const restorable = ["fact", "judgment", "action"].includes(v.entity_type);
          return `
            <div class="list-item" style="cursor:default;align-items:flex-start">
              <span class="dim" style="padding-top:2px">${icon(v.entity_type === "session" ? "session" : v.entity_type === "action" ? "target" : "items", 15)}</span>
              <div class="li-main">
                <div class="li-title">${esc(v.reason || v.entity_type)} <span class="chip ghost">${esc(v.entity_type)}</span></div>
                <div class="li-sub">${esc(fmtDateTime(v.created_at))} · ${esc(v.changed_by || "")} · <span class="mono">${esc(v.entity_id)}</span></div>
                ${diff.length ? `<div class="diff" style="margin-top:6px">${diff.map((x) => `<div class="d-del">- ${esc(x.field)}：${esc(x.before)}</div><div class="d-add">+ ${esc(x.field)}：${esc(x.after)}</div>`).join("")}</div>`
                  : after === null ? `<div class="dim" style="font-size:12px;margin-top:4px">删除了条目：${esc(String(before && before.content || "").slice(0, 120))}</div>` : ""}
              </div>
              <div class="li-side">${restorable ? `<button class="btn xs" data-action="version:restore" data-id="${esc(v.id)}">恢复到此版</button>` : ""}</div>
            </div>`;
        }).join("")}</div>` : `<div class="card-body">${emptyState({ iconName: "versions", title: "还没有修改记录", desc: "改事实、判断、行动或场次信息后会在这里留档。" })}</div>`}
      </div>
    </div>`;
}

export { TABS, TYPE_LABEL, pct, fmtDateShort, state };
