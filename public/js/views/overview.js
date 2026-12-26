import { get, esc, icon, state, pct, num, fmtDateShort } from "../core.js";
import { lineChart, radarChart, sparkline, barList, bindTips } from "../charts.js";
import { kpi, emptyState, sandboxRibbon, statusChips, scorePill, sectionTitle } from "../components.js";

export const overviewView = {
  title: "总览",
  subtitle: "本机数据 · 给人看的诊断视图",
  async load() {
    const [ov, st] = await Promise.all([get("/api/overview?sandbox=" + (state.sandbox ? "1" : "0")), get("/api/status")]);
    return { ov, st };
  },
  skeleton() {
    return `<div class="stack"><div class="kpi-row">${Array.from({ length: 6 }, () => `<div class="skeleton" style="height:86px;border-radius:11px"></div>`).join("")}</div><div class="skeleton" style="height:280px;border-radius:15px"></div></div>`;
  },
  render(ctx, { ov, st }) {
    const c = ov.counts;
    const max = ov.max;
    const legacyNote = ov.sandbox ? `含历史稿试算 ${c.legacyFacts} 条` : "";
    const kpis = [
      kpi({ label: "场次", value: c.sessionsTotal, delta: `已累计 ${c.sessionsRollup} · 临时查看 ${c.sessionsTemporary} · 未分析 ${c.sessionsImported}`, hint: "回收站里另有 " + c.sessionsArchived + " 场" }),
      kpi({ label: "事实", value: c.viewFacts, delta: legacyNote || `正式累计 ${c.facts}` }),
      kpi({ label: "判断", value: c.viewJudgments, delta: legacyNote ? `含历史稿试算 ${c.legacyJudgments} 条` : `正式累计 ${c.judgments}` }),
      kpi({ label: "待确认", value: c.pending, delta: c.pending ? "疑似同一人 / 未匹配说话人" : "没有待确认项", tone: c.pending ? "warn" : "" }),
      kpi({ label: "需要进一步澄清", value: c.needsClarification, delta: `可能冲突 ${c.possibleConflicts} · 机器候选 ${c.conflictCandidates}` }),
      kpi({ label: "未完成的当场承诺", value: c.openPromises, delta: `未完成行动 ${c.openActions}`, tone: c.openPromises ? "warn" : "" }),
    ].join("");

    const agyBanner = st.agy.configured ? "" : `
      <div class="banner warn">${icon("alert", 16)}<div><strong>尚未配置本地 agy</strong>：${esc(st.agy.message)}<br>导入和查看不受影响；点「分析」前需要先在设置里确认 agy 路径。</div></div>`;

    const trendPoints = (max.trend || []).map((t) => ({
      label: fmtDateShort(t.date),
      value: t.score,
      legacy: t.legacy,
      tip: `${t.date || ""} ${t.title}：${t.score}`,
      href: "#/sessions/" + t.session_id,
    }));
    const trendCard = `
      <div class="card">
        <div class="card-head"><h3>加权总分趋势</h3><span class="sub">每场 1–5 分 · ${esc(max.weights && max.weights.confirmed ? "已确认占比" : "建议占比，尚未最终确认")}</span><span class="spacer"></span>
          <a class="btn xs ghost" href="#/insights/max">看 访谈人 本人视角</a></div>
        <div class="card-body">
          ${trendPoints.length ? lineChart({ points: trendPoints, height: 300, ariaLabel: "各场加权总分趋势" }) + `<div class="chart-legend"><span><i style="background:var(--accent)"></i>正式累计</span><span><i style="background:var(--gold)"></i>历史稿（旧维度，不计入总分）</span></div>`
            : emptyState({ iconName: "max", title: "还没有可算总分的场次", desc: "加权总分需要一场分析凑齐固定 7 维。新分析会按固定 7 维打分；历史旧稿的维度名对不上，原样保留、不折算。" })}
        </div>
      </div>`;

    const radar = max.radar;
    const hasRadar = radar && Object.keys(radar.latest || {}).length > 0;
    const radarCard = `
      <div class="card">
        <div class="card-head"><h3>七维画像</h3><span class="sub">最新一场 vs 各场平均</span></div>
        <div class="card-body">
          ${hasRadar ? radarChart({
            dimensions: radar.dimensions,
            series: [
              { name: "最新", values: radar.latest, className: "" },
              { name: "平均", values: radar.average, className: "alt" },
            ],
          }) + `<div class="chart-legend"><span><i style="background:var(--accent)"></i>最新</span><span><i style="background:var(--gold)"></i>平均</span></div>`
            : emptyState({ iconName: "target", title: "暂无七维分数", desc: "固定 7 维：信任与关系、倾听与好奇、让对方多说、当下觉察与跟随、分寸与自我管理、推进行动与深化学习、风险敏感度。" })}
        </div>
      </div>`;

    const dimRows = (max.dimensionStats || []).map((d) => `
      <tr>
        <td>${esc(d.dimension)}</td>
        <td class="num">${num(d.avg)}</td>
        <td class="num">${num(d.latest)}</td>
        <td class="num">${d.delta == null ? '<span class="dim">—</span>' : `<span class="${d.delta > 0 ? "kpi-delta up" : d.delta < 0 ? "kpi-delta down" : "dim"}">${d.delta > 0 ? "+" : ""}${num(d.delta)}</span>`}</td>
        <td class="num">${d.count}</td>
        <td>${sparkline(d.series.map((s) => s.score))}</td>
      </tr>`).join("");
    const dimCard = `
      <div class="card flush">
        <div class="card-head"><h3>维度明细</h3><span class="sub">${(max.dimensionStats || []).length} 个维度有分数</span></div>
        ${dimRows ? `<div class="table-wrap"><table class="table"><thead><tr><th>维度</th><th class="num">平均</th><th class="num">最新</th><th class="num">变化</th><th class="num">场数</th><th>走势</th></tr></thead><tbody>${dimRows}</tbody></table></div>`
          : `<div class="card-body">${emptyState({ iconName: "list", title: "还没有维度分数" })}</div>`}
        ${(max.legacyDimensions || []).length ? `<div class="card-foot">旧稿维度（${esc(max.legacyDimensions.map((d) => d.dimension + " ×" + d.count).join("、"))}）原样保留，不折算成新 7 维，也不参与加权总分。</div>` : ""}
      </div>`;

    const talkRows = (max.talkRatio || []).filter((t) => t.selfDetected).slice().reverse().slice(0, 10).map((t) => ({
      label: `${fmtDateShort(t.date)} ${t.title}`,
      value: t.selfShare * 5,
      max: 5,
      text: pct(t.selfShare),
      labelWidth: 170,
      tone: t.selfShare > 0.6 ? "warn" : "",
    }));
    const talkCard = `
      <div class="card">
        <div class="card-head"><h3>发言占比</h3><span class="sub">访谈人 说话字数 / 整场字数</span></div>
        <div class="card-body">
          ${talkRows.length ? barList(talkRows) + `<p class="help" style="margin-top:10px">客观指标，按文字稿字数统计，不参与评分。超过 60% 标黄：摸底阶段通常是对方讲得更多。</p>`
            : emptyState({ iconName: "mic", title: "暂无发言占比", desc: "文字稿里没有识别出 访谈人（说话人匿名）时不计算。" })}
        </div>
      </div>`;

    const recent = (ov.recentSessions || []).map((s) => `
      <div class="tl-item${s.history_import ? " legacy" : ""}">
        <div class="tl-date">${esc(s.date || "未填日期")}</div>
        <div class="tl-title"><a href="#/sessions/${esc(s.id)}">${esc(s.title)}</a> ${statusChips(s)}</div>
      </div>`).join("");
    const recentCard = `
      <div class="card">
        <div class="card-head"><h3>最近场次</h3><span class="spacer"></span><a class="btn xs ghost" href="#/sessions">全部场次</a></div>
        <div class="card-body">${recent ? `<div class="timeline">${recent}</div>` : emptyState({ title: "还没有场次", desc: "点右上角「导入文字稿」开始。", action: `<button class="btn primary" data-action="import:open">导入文字稿</button>` })}</div>
      </div>`;

    const todoRows = [];
    for (const p of ov.todos.pendingItems || []) {
      todoRows.push(`<div class="list-item" data-action="nav:go" data-href="/pending"><span class="dim">${icon("pending", 15)}</span><div class="li-main"><div class="li-title">${esc(p.label || (p.names || []).join(" / ") || p.type)}</div><div class="li-sub">${p.type === "speaker_assign" ? "未匹配说话人" : "疑似同一人"} · 待你确认</div></div></div>`);
    }
    for (const f of ov.todos.failedAnalyses || []) {
      todoRows.push(`<a class="list-item" href="#/sessions/${esc(f.session_id)}?tab=doc"><span class="dim">${icon("alert", 15)}</span><div class="li-main"><div class="li-title">${esc(f.title)} · 第 ${f.version} 版分析失败</div><div class="li-sub">${esc(String(f.error_reason || "").slice(0, 80))}</div></div></a>`);
    }
    if (c.conflictCandidates) todoRows.push(`<a class="list-item" href="#/insights/dept"><span class="dim">${icon("scale", 15)}</span><div class="li-main"><div class="li-title">${c.conflictCandidates} 组说法对不上的候选</div><div class="li-sub">机器比对，需你确认，不等于结论</div></div></a>`);
    if (c.unassignedFacts) todoRows.push(`<a class="list-item" href="#/insights/dept?key=_unassigned"><span class="dim">${icon("dept", 15)}</span><div class="li-main"><div class="li-title">${c.unassignedFacts} 条尚未关联部门</div><div class="li-sub">参与人没挂上花名册，或花名册没有部门</div></div></a>`);
    if (c.needsClarification || c.possibleConflicts) todoRows.push(`<a class="list-item" href="#/clarifications"><span class="dim">${icon("help", 15)}</span><div class="li-main"><div class="li-title">${c.needsClarification + c.possibleConflicts} 条人工标记待回看</div><div class="li-sub">回到原场核对待澄清和可能冲突的记录</div></div></a>`);
    const todoCard = `
      <div class="card flush">
        <div class="card-head"><h3>待办</h3><span class="sub">${todoRows.length} 项</span></div>
        ${todoRows.length ? `<div class="list">${todoRows.join("")}</div>` : `<div class="card-body">${emptyState({ iconName: "check", title: "没有待办", desc: "待确认、失败分析、冲突候选都清空了。" })}</div>`}
      </div>`;

    const promises = (max.promises || []).length
      ? max.promises.map((p) => `
        <div class="item promise" data-id="${esc(p.id)}">
          <div class="item-meta"><span class="chip warn">未完成</span><a class="chip ghost" href="#/sessions/${esc(p.session_id)}">${esc(p.date || "")} · ${esc(p.session || "")}</a>${p.legacy ? '<span class="chip ghost">历史稿</span>' : ""}</div>
          <div class="item-body">${esc(p.content)}</div>
          <div class="item-actions"><span class="spacer"></span>${p.legacy ? "" : `<button type="button" class="btn xs ghost" data-action="action:toggle" data-revision="${esc(p.revision)}" data-id="${esc(p.id)}" data-status="done">${icon("check", 13)} 标为已完成</button>`}</div>
        </div>`).join("")
      : emptyState({ iconName: "check", title: "没有未完成的承诺", desc: "分析稿「你当场答应的」会汇总到这里。" });

    const topics = (ov.topics || []).length
      ? `<div class="pill-row">${ov.topics.map((t) => `<a class="topic" href="#/items?q=${encodeURIComponent(t.phrase)}">${esc(t.phrase)}<b>${t.count}</b></a>`).join("")}</div>`
      : `<span class="dim">条目还太少，提不出主题词。</span>`;

    const deptRows = (ov.depts || []).map((d) => `
      <tr class="clickable" data-action="nav:go" data-href="/insights/dept?key=${encodeURIComponent(d.key)}">
        <td class="title">${esc(d.label)}</td>
        <td class="num">${d.counts.facts || 0}</td>
        <td class="num">${d.counts.judgments || 0}</td>
        <td class="num">${d.counts.needsClarification || 0}</td>
        <td class="num">${d.conflictCandidates || 0}</td>
        <td>${(d.topics || []).map((t) => `<span class="chip ghost">${esc(t.phrase)}</span>`).join(" ")}</td>
      </tr>`).join("");

    return `
      <div class="stack loose">
        ${sandboxRibbon(ov.meta, c.sessionsTemporary)}
        ${agyBanner}
        <div class="kpi-row">${kpis}</div>
        <div class="grid grid-sidebar">${trendCard}${radarCard}</div>
        <div class="grid grid-2">${dimCard}${talkCard}</div>
        <div class="grid grid-sidebar">${recentCard}${todoCard}</div>
        <div>\n          <div class="card"><div class="card-head"><h3>当场承诺</h3></div><div class="card-body"><div class="items-group">${promises}</div></div></div>
        </div>
        <div class="card">
          <div class="card-head"><h3>主题词</h3><span class="sub">跨全部条目的高频词（启发式，点进去看相关条目）</span></div>
          <div class="card-body">${topics}</div>
        </div>
        <div class="card flush">
          <div class="card-head"><h3>部门速览</h3><span class="sub">点一行进部门视角</span></div>
          <div class="table-wrap"><table class="table"><thead><tr><th>部门</th><th class="num">事实</th><th class="num">判断</th><th class="num">待澄清</th><th class="num">冲突候选</th><th>主题词</th></tr></thead><tbody>${deptRows}</tbody></table></div>
        </div>
      </div>`;
  },
  mount(ctx, root) {
    bindTips(root);
  },
};
void scorePill; void sectionTitle;
