import {backupList,mountDrills} from "../backupReview.js";

import { get, post, esc, icon, state, toastOk, toastErr, errMessage, busy, emit, bytes, fmtDateTime, confirmDialog, num } from "../core.js";
import { render } from "../router.js";
import { emptyState } from "../components.js";

export const settingsView = {
  title: "设置",
  subtitle: "加权占比、agy、存储与备份",
  async load() {
    const [settings, health, backups] = await Promise.all([get("/api/settings"), get("/api/health").catch(() => null), get("/api/backups").catch(() => ({ backups: [] }))]);
    return { settings, health, backups: backups.backups || [] };
  },
  skeleton() {
    return `<div class="stack"><div class="skeleton" style="height:260px;border-radius:15px"></div><div class="skeleton" style="height:260px;border-radius:15px"></div></div>`;
  },
  render(ctx, { settings, health, backups }) {
    const w = settings.weights;
    const dims = settings.fixedDimensions || [];
    const weights = { ...w.weights };
    const rows = dims.map((d) => `
      <div class="stat-line" style="margin-bottom:10px">
        <span class="sl-label" style="width:150px">${esc(d)}</span>
        <input type="range" min="0" max="50" step="1" value="${Math.round(weights[d] * 100)}" data-dim="${esc(d)}" class="wSlider" style="flex:1;accent-color:var(--accent)" />
        <span class="sl-val" data-wval="${esc(d)}">${Math.round(weights[d] * 100)}%</span>
      </div>`).join("");
    const h = health || {};
    const st = h.storage || {};
    const agy = settings.agy || {};
    return `
      <div class="stack loose">
        <div class="card">
          <div class="card-head"><h3>加权总分占比</h3>
            <span class="chip ${w.confirmed ? "accent" : "warn"}">${w.confirmed ? "访谈人 已确认" : "建议占比，尚未最终确认"}</span>
            <span class="spacer"></span>
            ${w.confirmed ? `<button class="btn sm ghost" data-action="weights:reset">恢复为建议占比</button>` : ""}
          </div>
          <div class="card-body stack">
            <p class="help">${esc(settings.scoringNote || "")} 维度固定为 7 个，每维 1–5 分；总分 = Σ(维分 × 占比)，结果仍在 1–5。拖动滑块后先「试算」看各场总分怎么变，确认无误再保存。</p>
            <div id="weightRows">${rows}</div>
            <div class="row">
              <span class="muted">合计：<b class="num" id="wSum">100%</b></span>
              <span class="spacer" style="flex:1"></span>
              <button class="btn" data-action="weights:preview">${icon("eye", 14)} 试算</button>
              <button class="btn primary" data-action="weights:save">保存为已确认占比</button>
            </div>
            <div id="weightPreview"></div>
            ${w.confirmedAt ? `<p class="help">确认于 ${esc(fmtDateTime(w.confirmedAt))}：${esc(w.note || "")}</p>` : `<p class="help">当前是建议占比（信任 15% · 倾听 20% · 多说 10% · 觉察 15% · 分寸 10% · 推进 20% · 风险 10%），可在设置中调整。</p>`}
          </div>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <div class="card-head"><h3>本机 agy</h3><span class="chip ${agy.configured ? "accent" : "warn"}">${agy.configured ? "已配置" : "尚未配置"}</span></div>
            <div class="card-body">
              <dl class="kv">
                <dt>路径</dt><dd class="mono">${esc(agy.path || "（未填）")}</dd>
                <dt>模型</dt><dd class="mono">${esc(agy.model || "")}</dd>
                <dt>状态</dt><dd>${esc(agy.message || "")}</dd>
                <dt>部署位置</dt><dd>${esc(settings.config.deploymentLocation || "（未指定）")}</dd>
                <dt>服务</dt><dd class="mono">http://${esc(settings.config.host)}:${esc(settings.config.port)}（只监听本机）</dd>
              </dl>
              ${h.lastAnalysis ? `<p class="help" style="margin-top:10px">最近一次分析：${esc(h.lastAnalysis.title)} 第 ${h.lastAnalysis.version} 版 · ${esc(h.lastAnalysis.status)} · ${esc(fmtDateTime(h.lastAnalysis.created_at))}${h.lastAnalysis.error_reason ? " · " + esc(h.lastAnalysis.error_reason) : ""}</p>` : `<p class="help" style="margin-top:10px">还没有跑过真实分析。</p>`}
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h3>存储与备份</h3><span class="spacer"></span>
              <button class="btn sm" data-action="backup:create">${icon("save", 13)} 立即备份</button>
              <a class="btn sm ghost" href="/api/export/all" download>${icon("download", 13)} 基础数据 JSON</a>
            </div>
            <div class="card-body">
              <dl class="kv">
                <dt>数据目录</dt><dd class="mono">${esc(st.dataDir || "")}</dd>
                <dt>数据库</dt><dd class="num">${bytes(st.dbBytes)}（WAL ${bytes(st.walBytes)}）· schema v${esc(h.schemaVersion || "")}</dd>
                <dt>文件</dt><dd class="num">原文 ${st.originals || 0} · 分析稿 ${st.analyses || 0} · 提示词 ${st.prompts || 0} · 日志 ${st.logs || 0}</dd>
                <dt>计数</dt><dd class="num">${Object.entries(h.counts || {}).map(([k, v]) => k + " " + v).join(" · ")}</dd>
                <dt>运行环境</dt><dd class="mono">Node ${esc(h.node || "")} · 已运行 ${Math.round((h.uptimeSeconds || 0) / 60)} 分钟</dd>
              </dl>
              <p class="help" style="margin-top:12px"><strong>立即备份</strong> 会保存本机数据库，包含私人专题、手记、反馈、取样计划、业务观察、摘录关联和管理练习。备份不含浏览器草稿、外部文件或日志。</p>
              <p class="help"><strong>基础数据 JSON</strong> 仅导出访谈原文、分析、花名册、条目和版本记录等 16 张基础表，不含专题、业务观察、取样计划、手记、反馈、管理练习、洞察或澄清表，无法完整恢复数据库。</p>
              <p class="help">两种文件都含未脱敏的访谈内容，请妥善保管。</p>
              <div style="margin-top:12px">
                <div class="eyebrow">数据库备份 · 数据目录下的 backups/ · 保留最近 10 份</div>
                ${backupList(backups)}
              </div>
            </div>
          </div>
        </div>

        <div class="card pad">
          <div class="eyebrow">这个看板不做的事</div>
          <ul class="stack tight" style="padding-left:1.1em;margin-top:8px;font-size:13px;color:var(--text-2);line-height:1.7">
            <li>不做录音转文字：输入是已经转好的文字稿。</li>
            <li>看板只监听本机。使用真实 AI 分析时，访谈内容会交给已配置的模型处理。</li>
            <li>不自动联系员工，不替你做录用、淘汰、调岗、薪酬等决定。</li>
            <li>分数永远只读；疑似同一人确认前不合并。</li>
          </ul>
        </div>
      </div>`;
  },
  mount(ctx, root, d) {
    const sliders = [...root.querySelectorAll(".wSlider")];
    const readWeights = () => {
      const w = {};
      for (const s of sliders) w[s.dataset.dim] = Number(s.value) / 100;
      return w;
    };
    const refresh = () => {
      let sum = 0;
      for (const s of sliders) {
        const v = Number(s.value);
        sum += v;
        const out = root.querySelector('[data-wval="' + CSS.escape(s.dataset.dim) + '"]');
        if (out) out.textContent = v + "%";
      }
      const sumEl = root.querySelector("#wSum");
      if (sumEl) {
        sumEl.textContent = sum + "%";
        sumEl.style.color = sum === 100 ? "" : "var(--danger)";
      }
    };
    sliders.forEach((s) => s.addEventListener("input", refresh));
    refresh();
    const preview = root.querySelector("[data-action='weights:preview']");
    if (preview) {
      preview.addEventListener("click", async () => {
        const restore = busy(preview, "试算中…");
        try {
          const r = await post("/api/settings/weights/preview", { weights: readWeights() });
          restore();
          const box = root.querySelector("#weightPreview");
          const rows = (r.sessions || []).filter((x) => x.before != null || x.after != null);
          box.innerHTML = `
            <div class="card pad" style="background:var(--surface-2)">
              <div class="row between"><strong>试算结果（不保存）</strong><span class="muted num">${r.summary.count} 场可算总分 · 平均 ${num(r.summary.avgBefore)} → ${num(r.summary.avgAfter)}</span></div>
              ${rows.length ? `<div class="table-wrap" style="margin-top:8px"><table class="table"><thead><tr><th>场次</th><th class="num">现总分</th><th class="num">新总分</th><th class="num">差</th></tr></thead><tbody>
                ${rows.map((x) => `<tr><td>${esc(x.date || "")} ${esc(x.title)}</td><td class="num">${x.before == null ? "—" : num(x.before)}</td><td class="num">${x.after == null ? "—" : num(x.after)}</td><td class="num">${x.before != null && x.after != null ? (x.after - x.before > 0 ? "+" : "") + num(x.after - x.before) : "—"}</td></tr>`).join("")}
              </tbody></table></div>` : `<p class="help" style="margin-top:8px">没有可算总分的场次（需要凑齐固定 7 维）。</p>`}
              <p class="help" style="margin-top:8px">${esc(r.note || "")}</p>
            </div>`;
        } catch (e) { restore(); toastErr(errMessage(e)); }
      });
    }
    const save = root.querySelector("[data-action='weights:save']");
    if (save) {
      save.addEventListener("click", async () => {
        const weights = readWeights();
        const sum = Object.values(weights).reduce((a, b) => a + b, 0);
        if (Math.abs(sum - 1) > 0.001) return toastErr("七维占比之和必须是 100%，现在是 " + Math.round(sum * 100) + "%");
        const ok = await confirmDialog({
          title: "保存为已确认占比",
          message: "保存后，三个视图里的加权总分按这组占比计算；各维分数本身不变。",
          note: "保存表示你已确认；随时可以恢复为建议占比。",
          confirmText: "确认保存",
        });
        if (!ok) return;
        const restore = busy(save, "保存中…");
        try {
          const r = await post("/api/settings/weights", { weights, confirmed: true, note: "访谈人 在设置页确认" });
          restore();
          toastOk(r.note || "已保存");
          emit("status:refresh");
          render({ keepScroll: true });
        } catch (e) { restore(); toastErr(errMessage(e)); }
      });
    }
    const reset = root.querySelector("[data-action='weights:reset']");
    if (reset) {
      reset.addEventListener("click", async () => {
        const ok = await confirmDialog({ title: "恢复为建议占比", message: "加权总分回到建议占比（信任 15% · 倾听 20% · 多说 10% · 觉察 15% · 分寸 10% · 推进 20% · 风险 10%）。", confirmText: "恢复" });
        if (!ok) return;
        try { const r = await post("/api/settings/weights", { confirmed: false }); toastOk(r.note || "已恢复"); render({ keepScroll: true }); } catch (e) { toastErr(errMessage(e)); }
      });
    }
    mountDrills(root,d.backups);
    const backup = root.querySelector("[data-action='backup:create']");
    if (backup) {
      backup.addEventListener("click", async () => {
        const restore = busy(backup, "备份中…");
        try { const r = await post("/api/backup"); restore(); toastOk(r.note || "已备份"); render({ keepScroll: true }); } catch (e) { restore(); toastErr(errMessage(e)); }
      });
    }
    void d; void state; void emptyState;
  },
};
