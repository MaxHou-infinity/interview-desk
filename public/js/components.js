import { esc, icon, highlight, fmtDate, initials, pct, num, state } from "./core.js";
import { inlineMd } from "./markdown.js";
import { timepointLabels } from "./timecode.js";
import { REL_LABEL, STATUS_LABEL as LINK_STATUS_LABEL, STATUS_TONE as LINK_STATUS_TONE } from "./clarify.js";

export const TYPE_LABEL = { fact: "事实", judgment: "判断", action: "行动", promise: "承诺" };
export const KIND_LABEL = { verify: "先核", decide: "要拍板", advance: "可以推进", ask: "建议追问", promise: "当场答应（待核）", conditional: "条件提议（非承诺）", rejected:"明确拒绝（非承诺）", unresolved:"未达成约定（非承诺）", other: "行动" };
export const TAG_LABEL = { possible_conflict: "可能冲突", needs_clarification: "需要进一步澄清" };
export const STATUS_LABEL = { imported: "已导入", analyzing: "分析中", draft: "草稿", committed: "已分析", failed: "分析失败" };

export function emptyState({ iconName = "inbox", title, desc = "", action = "" }) {
  return `
    <div class="empty">
      <div class="empty-icon">${icon(iconName, 22)}</div>
      <div class="empty-title">${esc(title)}</div>
      ${desc ? `<div class="empty-desc">${esc(desc)}</div>` : ""}
      ${action}
    </div>`;
}

export function skeleton(rows = 4) {
  return `<div class="stack tight">${Array.from({ length: rows }, (_, i) => `<div class="skeleton" style="height:${i === 0 ? 34 : 56}px"></div>`).join("")}</div>`;
}

export function kpi({ label, value, unit = "", delta = "", tone = "", hint = "" }) {
  return `
    <div class="kpi${tone ? " " + tone : ""}" ${hint ? `title="${esc(hint)}"` : ""}>
      <div class="kpi-label">${esc(label)}</div>
      <div class="kpi-value num">${esc(value)}${unit ? `<small>${esc(unit)}</small>` : ""}</div>
      <div class="kpi-delta">${delta}</div>
    </div>`;
}

export function sectionTitle(title, hint = "", right = "") {
  return `<div class="section-title"><h2>${esc(title)}</h2>${hint ? `<span class="hint">${esc(hint)}</span>` : ""}<span class="spacer" style="flex:1"></span>${right}</div>`;
}

export function statusChips(s) {
  const out = [];
  if (Number(s.temporary_view) === 1) out.push(`<span class="chip warn" title="临时查看：不进入累计">临时查看</span>`);
  else if (Number(s.in_rollup) === 1) out.push(`<span class="chip accent" title="场次已纳入，具体陈述和承诺仍需逐条核实">场次已纳入</span>`);
  else out.push(`<span class="chip ghost">未进累计</span>`);
  if (Number(s.candidate_version) > 0) out.push(`<span class="chip warn" title="有候选版等你看差异">候选 v${s.candidate_version}</span>`);
  if (s.status === "failed") out.push(`<span class="chip danger">分析失败</span>`);
  else if (s.status === "analyzing") out.push(`<span class="chip info">分析中</span>`);
  if (Number(s.history_import) === 1) out.push(`<span class="chip ghost">历史稿</span>`);
  if (s.archived_at) out.push(`<span class="chip danger">回收站</span>`);
  return out.join("");
}

export function originChip(item) {
  if (item.legacy || item.origin === "legacy") return `<span class="chip ghost" title="来自历史诊断稿（旧稿解析）">历史稿</span>`;
  const v = item.analysis_version;
  const parts = [];
  if (v != null) parts.push(`第 ${v} 版分析`);
  if (item.human_edited) parts.push("人工改过");
  if (!parts.length) return "";
  return `<span class="chip ghost">${esc(parts.join(" · "))}</span>`;
}

export function tagChip(tag) {
  if (!tag) return "";
  const label = TAG_LABEL[tag] || tag;
  const cls = tag === "possible_conflict" ? "danger" : "warn";
  return `<span class="chip ${cls}"><span class="dot"></span>${esc(label)}</span>`;
}

export function scorePill(score, { max = 5 } = {}) {
  if (score == null || !Number.isFinite(Number(score))) return `<span class="dim">—</span>`;
  return `<span class="score-pill num">${num(score)}<small>/ ${max}</small></span>`;
}

export function scoreDots(score, max = 5) {
  const n = Math.round(Number(score) || 0);
  let out = "";
  for (let i = 1; i <= max; i++) out += `<i class="${i <= n ? "on" : ""}"></i>`;
  return `<span class="score-dots" title="${n} / ${max}">${out}</span>`;
}

export function ratioBar(selfShare, { selfLabel = "访谈人", otherLabel = "对方", selfDetected = true } = {}) {
  if (!selfDetected) {
    return `<div class="dim" style="font-size:12px">文字稿未标出 访谈人（说话人匿名），不计算占比</div>`;
  }
  const s = Math.max(0, Math.min(1, Number(selfShare) || 0));
  return `
    <div class="ratio-bar" title="${esc(selfLabel)} ${pct(s)} / ${esc(otherLabel)} ${pct(1 - s)}"><i style="width:${(s * 100).toFixed(1)}%"></i><i style="width:${((1 - s) * 100).toFixed(1)}%"></i></div>
    <div class="row" style="justify-content:space-between;font-size:11.5px;color:var(--text-3);margin-top:3px">
      <span>${esc(selfLabel)} <b class="num">${pct(s)}</b></span><span>${esc(otherLabel)} <b class="num">${pct(1 - s)}</b></span>
    </div>`;
}

export function sandboxRibbon(meta, tempCount = 0) {
  if (meta && meta.sandbox) {
    return `
      <div class="sandbox-ribbon">
        ${icon("eye", 16)}
        <span><strong>试算视图</strong>：已并入 ${meta.legacySessionCount} 场历史临时查看场次（按旧稿解析）。只影响呈现，不写入累计、不改变任何数据。</span>
        <span class="spacer"></span>
        <button class="btn xs" data-action="sandbox:toggle">切回正式累计</button>
      </div>`;
  }
  if (!tempCount) return "";
  return `
    <div class="row end">
      <button class="btn sm ghost" data-action="sandbox:toggle">${icon("eye", 14)} 开启试算视图（含 ${tempCount} 场历史临时查看场次，不写库）</button>
    </div>`;
}

export function sourceNotesPanel(notes, sessionId) {
  if (!notes?.length) return "";
  return `<aside class="source-notes"><strong>对照原文</strong>${notes.map(n => `<div>${esc(n.message)}
    ${Number.isInteger(n.segment) ? `<a class="brief-src" href="#/sessions/${encodeURIComponent(sessionId)}?tab=transcript&seg=${n.segment}">查看原话 ${esc(n.timecode || "")} ↗</a>` : ""}</div>`).join("")}</aside>`;
}

export function timecodeChips(timepoint, sessionId) {
  const labels = timepointLabels(timepoint);
  const session = sessionId ? ` data-session="${esc(sessionId)}"` : "";
  if (!labels) return `<button type="button" class="tc" data-action="item:evidence"${session} data-tc="${esc(timepoint)}" title="时间码格式有误，请回看原文">核对时间码</button>`;

  const group = labels.length > 1 ? ` data-times="${esc(timepoint)}"` : "";
  const times = [...new Set(labels)];
  const more = times.length > 4 ? `<button type="button" class="tc" data-action="item:evidence"${session}${group} title="查看全部 ${times.length} 处时间">+${times.length-4}</button>` : "";
  return times.slice(0,4).map(tc =>
    `<button type="button" class="tc" data-action="item:evidence"${session}${group} data-tc="${esc(tc)}" title="在原文中查看 ${esc(tc)}">${esc(tc)}</button>`).join("") + more;
}

export function relatedAction(item) {
  const detail = item.source_ref?.split("\n对应行动：")[1];
  return detail ? `<details class="basis-box related-action"><summary>查看同一约定的行动说明</summary><div class="basis-row">${esc(detail)}</div></details>` : "";
}

export function itemCard(item, opts = {}) {
  const { showSession = false, query = "", compact = false } = opts;
  const editable = opts.editable !== undefined ? opts.editable : item.editable !== false && !item.legacy;
  const type = item.type || (item.kind === "promise" ? "promise" : "fact");
  const cls = type === "fact" ? "fact" : type === "judgment" ? "judgment" : type === "promise" ? "promise" : "action";
  const extra = item.dept_tag === "possible_conflict" ? " conflict" : item.dept_tag === "needs_clarification" ? " clarify" : "";
  const chips = [];

  const eventType = type === "fact" || type === "judgment";
  const binding = eventType && typeof item.attribution === "object" && item.attribution;
  const held = eventType && (item.attributionHeld || binding && binding.state !== "bound");
  const noSpeech = held || binding || eventType && item.speaker && !item.timepoint && !item.speechCheck;
  const assertionLabels = {utterance:"原文发言候选",event:"业务事件记录",hypothesis:"AI 假设",action:"行动候选"};
  chips.push(`<span class="chip">${esc(binding || held ? assertionLabels.event : assertionLabels[item.assertionKind] || TYPE_LABEL[type] || type)}</span>`);
  const utteranceLabels={anchored:"已定位原文 · 未核事件",reviewed:"已核发言 · 非事件证明",unlocated:"未定位发言",mismatch:"归属或内容待核"};
  if(!binding && !held && item.utteranceState && item.assertionKind === "utterance") chips.push(`<span class="chip ghost">${esc(utteranceLabels[item.utteranceState] || "仅本场发言")}</span>`);
  if (type === "action") chips.push(`<span class="chip ghost">${esc(KIND_LABEL[item.kind] || "行动")}</span>`);
  const nonObligation=["conditional","rejected","unresolved"].includes(item.kind) || (type === "action" && !!item.local_only);

  const tracking = item.in_rollup == null ? !item.draft_state : !!item.in_rollup;
  if ((type === "action" || type === "promise") && !nonObligation && tracking) {
    const st = item.status || "open";
    chips.push(`<span class="chip ${st === "done" ? "accent" : st === "dropped" ? "ghost" : "warn"}">${st === "done" ? "已完成" : st === "dropped" ? "已放下" : "未完成"}</span>`);
  }
  if (item.speaker) chips.push(noSpeech
    ? `<span class="chip ghost" title="仅是条目中的标注，没有核实对应发言">标注 · ${esc(item.speaker)}</span>`
    : `<span class="chip info" title="说话人">${esc(item.speaker)}</span>`);
  if (showSession) chips.push(`<a class="chip ghost" href="#/sessions/${esc(item.session_id)}" title="${esc(item.session_title || "")}">${esc(item.date || "")} · ${esc(item.session_title || "场次")}</a>`);
  if (item.attribution === "session") chips.push(`<span class="chip ghost" title="旧稿按场次汇总。无法据此判断是谁发言">历史场次 · 归属未核</span>`);
  const oc = originChip(item);
  if (oc) chips.push(oc);
  if (item.dept_tag) chips.push('<span class="chip warn">暂停累计</span>');
  else if (item.local_only) chips.push('<span class="chip ghost">仅限本场</span>');
  else if (held) chips.push('<span class="chip warn">仅核业务原件 · 人员归属待核</span><span class="chip ghost">未进累计</span>');
  else if (binding) {
    chips.push('<span class="chip accent">人员归属已核 · 不证明原话</span>');
    if (item.inOfficialRollup === false) chips.push('<span class="chip ghost">未进累计</span>');
  }
  else if (noSpeech && item.review_note && item.in_rollup) chips.push('<span class="chip ghost">仅核业务记录 · 不证明原话</span>');
  else if (item.review_note && item.in_rollup) chips.push('<span class="chip accent">已核实</span>');
  else if (item.speechCheck || item.review_note) chips.push('<span class="chip ghost">仅核对发言 · 未核事件</span>');
  else if (item.draft_state === "review") chips.push('<span class="chip warn">待核实 · 仅本场</span>');
  else if (item.canReview) chips.push('<span class="chip ghost">访谈陈述 · 未核实</span>');
  else if (item.in_rollup === false) chips.push(`<span class="chip ghost">未进累计</span>`);
  const tg = tagChip(item.dept_tag);
  if (tg) chips.push(tg);
  if (item.evidence_validity && item.evidence_validity.ok === false) {
    chips.push(`<span class="chip warn" title="${esc(item.evidence_validity.message || "未定位原文")}">未定位原文</span>`);
  }

  const actions = [];
  if (!compact) {
    actions.push(`<button type="button" class="btn xs ghost" data-action="item:evidence" data-id="${esc(item.id)}" data-session="${esc(item.session_id)}" data-tc="${esc(item.timepoint || "")}" data-text="${esc(String(item.content || "").slice(0, 80))}">${icon("quote", 13)} ${noSpeech?"查文字稿":"出处"}</button>`);
    if (editable && !nonObligation) {
      actions.push(`<button type="button" class="btn xs ghost" data-action="item:edit" data-revision="${esc(item.revision)}" data-session="${esc(item.session_id)}" data-id="${esc(item.id)}" data-type="${esc(type)}">${icon("edit", 13)} 编辑</button>`);
      if (binding && binding.revision && item.revision && !item.dept_tag) {
        if (held && !binding.person) {
          actions.push('<a class="btn xs" href="#/pending" data-attribution-missing>核对本场人员 ↗</a>');
        } else {
          actions.push(`<button type="button" class="btn xs ${held ? "" : "ghost"}" data-action="item:attribution"
            data-id="${esc(item.id)}" data-type="${type}" data-session="${esc(item.session_id)}"
            data-revision="${esc(item.revision)}" data-stamp="${esc(binding.revision)}"
            data-decision="${held?"confirm":"hold"}">${held?"核对人员归属":"暂停人员归属"}</button>`);
        }
      } else if (showSession && item.session_id && (held || noSpeech && item.review_note && item.in_rollup)) {
        actions.push(`<a class="btn xs" data-attribution-source href="#/sessions/${encodeURIComponent(item.session_id)}?tab=items&amp;focus=${encodeURIComponent(item.id)}">回本场核对归属</a>`);
      }
      if (item.canReview) actions.push(`<button type="button" class="btn xs ${item.review_note ? "ghost" : ""}" data-action="item:review" data-revision="${esc(item.revision)}" data-session="${esc(item.session_id)}" data-id="${esc(item.id)}" data-type="${type}">${item.review_note ? (binding || held ? "撤回原件核实" : "撤回核实") : item.local_only ? "查看依据" : "核实依据"}</button>`);
      if (type === "fact" || type === "judgment") {
        if (item.in_rollup || item.dept_tag) {
          if(item.in_rollup)for(const nextTag of ["needs_clarification","possible_conflict"]){
            if(nextTag===item.dept_tag)continue;
            actions.push(`<button type="button" class="btn xs ghost" data-action="item:tag" data-revision="${esc(item.revision)}" data-id="${esc(item.id)}" data-type="${esc(type)}" data-tag="${nextTag}">${icon("tag", 13)} ${item.dept_tag ? "改标为" + TAG_LABEL[nextTag] : "标为" + TAG_LABEL[nextTag]}</button>`);
          }
          if (item.dept_tag==="possible_conflict" && item.in_rollup) actions.push(`<button class="btn xs" type="button" data-action="item:pair" data-id="${esc(item.id)}" data-type="${esc(type)}" data-revision="${esc(item.revision)}" data-session="${esc(item.session_id)}">再关联一条</button>`);
          if (item.dept_tag) actions.push(`<a class="btn xs" href="#/conflicts?type=${esc(type)}&amp;id=${encodeURIComponent(item.id)}">查看冲突</a>`);
          if (item.dept_tag) actions.push(`<button type="button" class="btn xs ghost" data-action="item:tag" data-revision="${esc(item.revision)}" data-id="${esc(item.id)}" data-type="${esc(type)}" data-tag="">取消标记</button>`);
        }
      }
      if ((type === "action" || type === "promise") && tracking) {
        const next = (item.status || "open") === "open" ? "done" : "open";
        actions.push(`<button type="button" class="btn xs ghost" data-action="action:toggle" data-revision="${esc(item.revision)}" data-id="${esc(item.id)}" data-status="${next}">${icon("check", 13)} ${next === "done" ? "标为已完成" : "重新打开"}</button>`);
      }
    }
    if (editable) {
      actions.push(`<button type="button" class="btn xs ghost" data-action="item:delete" data-id="${esc(item.id)}" data-type="${esc(type)}">${icon("trash", 13)}</button>`);
    }
  }

  const body = query ? highlight(item.content, query) : inlineMd(item.content);
  const linkRows = (item.links || []).map((l) => {
    const isClarifies = l.relation === "clarifies";
    const isClarifier = isClarifies && l.clarification_fact_id === item.id;
    const label = isClarifies ? (isClarifier ? "澄清了" : "由 访谈人 澄清") : "与这条冲突";
    const open = l.status === "candidate" || l.status === "confirmed";
    return `<div class="item-link" data-link-id="${esc(l.id)}">
      <span class="chip ${LINK_STATUS_TONE[l.status] || "ghost"}">${esc(LINK_STATUS_LABEL[l.status] || l.status)}</span>
      <span class="dim">${esc(label)}${isClarifies ? "" : "（" + esc(REL_LABEL[l.relation] || l.relation) + "）"}</span>
      <a href="#/sessions/${esc(l.other.session_id)}?tab=items&focus=${esc(l.other.id)}" class="truncate" style="max-width:46ch" title="${esc(l.other.snippet)}">${esc(l.other.date || "")} · ${esc(l.other.session_title || "场次")}：「${esc(l.other.snippet)}」</a>
      <span class="spacer" style="flex:1"></span>
      ${isClarifies ? "" : `<button type="button" class="btn xs ghost" data-action="link:decide" data-id="${esc(l.id)}">${open ? "处理" : "查看"}</button>`}
    </div>`;
  }).join("");
  return `
    <div class="item ${cls}${extra}${item.legacy ? " legacy" : ""}" data-id="${esc(item.id)}" data-type="${esc(type)}">
      <div class="item-meta">${chips.join("")}${timecodeChips(item.timepoint, item.session_id)}</div>
      ${item.title ? `<div class="item-title">${query ? highlight(item.title, query) : esc(item.title)}</div>` : ""}
      <div class="item-body">${type === "action" ? body.replaceAll("\n", "<br>") : body}</div>
      ${item.source_ref && !noSpeech ? `<div class="dim" style="font-size:11.5px">出处：${esc(item.source_ref.split("\n对应行动：")[0])}</div>` : ""}
      ${item.excerpts?.length ? `<details class="basis-box item-context" ${type === "fact" && item.draft_state === "review" ? "open" : ""}>
        <summary>${item.indirectSource ? "同组观察 · 不能证明假设" : "查看完整发言"} · ${item.excerpts.length} 段</summary>
        ${item.excerpts.map(x => `<div class="basis-row"><b>${esc(x.speakerRaw || x.speaker)}${x.speakerRaw && x.speakerRaw!==x.speaker ? "（归属：" + esc(x.speaker) + "）" : ""} · ${esc(x.timecode)}${Number.isInteger(x.index) ? " · 段 " + (x.index+1) : ""}</b>　<span style="white-space:pre-wrap">${esc(x.text)}</span></div>`).join("")}
      </details>` : ""}
      ${binding || held ? `<div class="help" data-attribution-state="${held ? "held" : "bound"}">${esc(binding?.reason || "没有对应的发言定位，需单独核对本场人员。")}</div>` : ""}
      ${item.review_warning ? `<p class="help">${esc(item.review_warning)}</p>` : ""}
      ${relatedAction(item)}
      ${(item.basis || []).length ? `<details class="basis-box"><summary>依据 ${item.basis.length} 条记录</summary>${item.basis.map((b) => `<div class="basis-row">· ${b.unavailable ? "（失效或待核）" : ""}${esc(b.content)} ${b.session_id ? `<a href="#/sessions/${esc(b.session_id)}">${esc(b.date || "")} ${esc(b.session_title || "")}</a>` : ""}</div>`).join("")}</details>` : ""}
      ${linkRows}
      ${actions.length ? `<div class="item-actions"><span class="spacer"></span>${actions.join("")}</div>` : ""}
    </div>`;
}

export function itemList(items, opts = {}) {
  if (!items || !items.length) return emptyState({ title: opts.emptyTitle || "没有条目", desc: opts.emptyDesc || "" });
  return `<div class="items-group">${items.map((it) => itemCard(it, opts)).join("")}</div>`;
}

function _pairBrief(s, n = 34) {
  const t = String(s || "").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

export function relatedPair(pair) {
  const rel = String(pair.relation || "");
  const isConflict = rel.startsWith("conflict");
  const label = rel === "same" ? "几乎同一句" : rel === "corroborated" ? "措辞相近" : isConflict ? "说法对不上（候选）" : "话题相关";
  const tone = isConflict ? "danger" : "ghost";
  const simLabel = pair.topic ? "话题相关度 " + pct(pair.similarity) : "字面相似 " + pct(pair.similarity);
  const a = pair.a || {}, b = pair.b || {};
  const anchor = "related:" + (a.id || a.index || "a") + ":" + (b.id || b.index || "b");
  const topic = _pairBrief(a.content, 34) + "  ↔  " + _pairBrief(b.content, 34);
  const side = (x) => `
    <div class="rp-side">
      <div class="dim" style="font-size:11.5px;margin-bottom:4px">${esc(x.date || "")} · <a href="#/sessions/${esc(x.session_id || "")}?tab=items&focus=${esc(x.id || "")}">${esc(x.session || x.title || "场次")}</a>${x.speaker ? " · " + esc(x.speaker) : ""}</div>
      ${esc(String(x.content || ""))}
    </div>`;
  return `
    <details class="related-pair rp-fold${isConflict ? " conflict" : ""}" data-ui-key="${esc(anchor)}" data-ui-anchor="${esc(anchor)}">
      <summary class="rp-summary">
        <span class="chip ${tone}">${esc(label)}</span>
        <span class="rp-topic" title="${esc(topic)}">${esc(topic)}</span>
        <span class="spacer"></span>
        <span class="rp-dates">${esc(a.date || "")} ↔ ${esc(b.date || "")}</span>
        <span class="rp-sim">${esc(simLabel)}</span>
        <span class="rp-chev">展开</span>
      </summary>
      <div class="rp-body">
        <div class="rp-columns">
          ${side(a)}
          <div class="rp-mid">
            <span class="chip ${tone}">${esc(label)}</span>
            <span class="num">${esc(simLabel)}</span>
          </div>
          ${side(b)}
        </div>
        <div class="rp-reason"><b>为什么是候选</b><span>${esc(pair.reason || "机器比对")}</span></div>
        <p class="help" style="margin-top:6px">只是候选，不等于结论。点日期可回到原场次的那一条。</p>
      </div>
    </details>`;
}

export function avatar(name, cls = "") {
  return `<span class="avatar ${cls}">${esc(initials(name))}</span>`;
}
