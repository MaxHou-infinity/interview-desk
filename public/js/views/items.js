import { post, esc, icon, state, openModal } from "../core.js";
import { navigate } from "../router.js";
import { itemCard, emptyState, sandboxRibbon, TAG_LABEL, TYPE_LABEL } from "../components.js";

const PAGE = 12;
const itemPage = (input) => post("/api/items/page", input);
const sessionOption = ({id, date, title}) => ({value: id, label: ((date || "") + " " + title).trim()});

function selector(id, label, options, current = "", count = options.length) {
  const selected = options.find(o => o.value === current);
  const fallback = id === "itSession" ? "已选场次（已不可用）" : current;
  const hint = current ? selected?.label || fallback : label;
  if (count > 40) return `
    <button type="button" class="btn" id="${id}" value="${esc(current)}" data-it-pick="${label}"
      aria-haspopup="dialog" title="${esc(label + " · " + hint)}" style="min-width:130px;max-width:260px;justify-content:space-between">
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(hint)}</span>${icon("search", 14)}
    </button>`;
  return `
    <select class="select" id="${id}" aria-label="${label}" style="width:auto;min-width:130px;max-width:260px">
      <option value="">${label}</option>
      ${current && !selected ? `<option selected value="${esc(current)}">${esc(fallback)}</option>` : ""}
      ${options.map(o => `<option value="${esc(o.value)}" ${o.value === current ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
    </select>`;
}

function choose(button, values, apply) {
  const isSession = button.id === "itSession";
  const label = button.dataset.itPick;
  let request = 0, timer;
  return openModal({
    title: "选择" + label,
    body: `<div class="stack tight">
      <input class="input" data-it-search autocomplete="off" aria-label="筛选${label}" placeholder="${isSession ? "按日期或场次标题搜索" : "输入" + label}" />
      <div class="row">
        <button class="btn sm ghost" data-it-all>全部${label}</button>
        <span class="spacer" style="flex:1"></span>
        <span class="muted num" aria-live="polite" data-it-count></span>
        <button class="btn sm" data-it-prev>上一页</button>
        <button class="btn sm" data-it-next>下一页</button>
      </div>
      <div class="stack tight" data-it-options></div>
    </div>`,
    onClose() { ++request; clearTimeout(timer); if (button.isConnected) button.focus(); },
    onMount(layer, handle) {
      const get = key => layer.querySelector("[data-it-" + key + "]");
      const search = get("search"), list = get("options"), count = get("count");
      const prev = get("prev"), next = get("next");
      let page = 1;
      function select(value) {
        handle.close();
        if (button.isConnected) apply(value);
      }
      function update(target = 1, delay = 0) {
        const version = ++request;
        const q = search.value.trim();
        clearTimeout(timer);
        list.replaceChildren();
        count.textContent = "查找中…";
        prev.disabled = next.disabled = true;
        timer = setTimeout(async () => {
          let options, total;
          if (isSession) {
            try {
              const result = await itemPage({picker: "session", q, page: target});
              if (version !== request || !layer.isConnected) return;
              options = result.sessions.map(sessionOption);
              total = result.count;
              page = result.page;
            } catch {
              if (version === request && layer.isConnected) count.textContent = "暂时无法加载，请重新搜索。";
              return;
            }
          } else {
            const matches = values.filter(v => v.toLowerCase().includes(q.toLowerCase()));
            total = matches.length;
            page = target;
            options = matches.slice(10 * (page - 1), 10 * page).map(v => ({value:v, label:v}));
          }
          count.textContent = total ? `${total} 个 · ${page} / ${Math.ceil(total/10)} 页` : "没有匹配项";
          prev.disabled = page <= 1;
          next.disabled = page * 10 >= total;
          list.innerHTML = options.map(o => `
            <button class="btn ghost" data-it-option value="${esc(o.value)}" aria-pressed="${o.value === button.value}"
              style="width:100%;justify-content:flex-start;height:auto;white-space:normal;text-align:left;overflow-wrap:anywhere">
              ${o.value === button.value ? icon("check",14) : ""}${esc(o.label)}
            </button>`).join("");
          for (const el of list.children) el.onclick = () => select(el.value);
        }, delay);
      }
      get("all").onclick = () => select("");
      prev.onclick = () => { search.focus(); update(page - 1); };
      next.onclick = () => { search.focus(); update(page + 1); };
      search.oninput = e => { if (!e.isComposing) update(1, isSession ? 120 : 0); };
      layer.addEventListener("keydown", e => {
        if (e.isComposing || e.target !== search && !list.contains(e.target)) return;
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target === search ? list.firstElementChild : e.target)?.click();
        } else if (e.key === "PageDown" || e.key === "PageUp") {
          e.preventDefault();
          (e.key === "PageDown" ? next : prev).click();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const down = e.key === "ArrowDown";
          const dest = e.target === search ? (down ? list.firstElementChild : list.lastElementChild)
            : (down ? e.target.nextElementSibling : e.target.previousElementSibling);
          (dest || search).focus();
        }
      });
      update();
    },
  });
}

export const itemsView = {
  title: "事实库",
  subtitle: "跨场次检索事实、判断、行动与承诺",
  async load(ctx) {
    const q = ctx.query;
    const page = Number(q.page);
    const input = { sandbox: !!state.sandbox, page: Number.isSafeInteger(page) && page>0 && page<=10000000 ? page : 1 };
    for (const k of ["q", "type", "speaker", "session_id", "dept", "tag", "origin", "rollup", "from", "to"]) if (q[k]) input[k] = q[k];
    return { ...await itemPage(input), q };
  },
  skeleton() {
    return `<div class="stack"><div class="skeleton" style="height:74px;border-radius:12px"></div><div class="skeleton" style="height:420px;border-radius:15px"></div></div>`;
  },
  render(ctx, { data, sessions, sessionCount, meta, q, page }) {
    const f = data.facets;
    const sel = selector;
    const sessionOptions = sessions.map(sessionOption);
    const pages = Math.max(1, Math.ceil(data.total / PAGE));
    return `
      <div class="stack">
        ${sandboxRibbon(meta, meta.temporarySessionCount)}
        <div class="card pad">
          <div class="stack tight">
            <div class="row">
              <div class="search-input">${icon("search", 15)}<input class="input" id="itQ" value="${esc(q.q || "")}" placeholder="搜事实、判断、说话人、出处…" autocomplete="off" /></div>
              <div class="seg">${["", "fact", "judgment", "action", "promise"].map((t) => `<button data-action="items:type" data-type="${t}" class="${(q.type || "") === t ? "active" : ""}">${t ? TYPE_LABEL[t] : "全部"}</button>`).join("")}</div>
              <span class="spacer" style="flex:1"></span>
              <span class="muted num">${data.total} 条</span>
            </div>
            <div class="row">
              ${sel("itSpeaker", "说话人", (f.speakers || []).map((s) => ({ value: s, label: s })), q.speaker)}
              ${sel("itDept", "部门", (f.depts || []).map((s) => ({ value: s, label: s })), q.dept)}
              ${sel("itSession", "场次", sessionOptions, q.session_id, sessionCount)}
              ${sel("itTag", "标记", Object.entries(TAG_LABEL).map(([k, v]) => ({ value: k, label: v })), q.tag)}
              ${sel("itOrigin", "来源", [{ value: "analysis", label: "分析抽取" }, { value: "legacy", label: "历史稿" }], q.origin)}
              ${sel("itRollup", "累计", [{ value: "1", label: "已进累计" }, { value: "0", label: "未进累计" }], q.rollup)}
              <input class="input" type="date" id="itFrom" value="${esc(q.from || "")}" style="width:140px" title="起始日期" />
              <input class="input" type="date" id="itTo" value="${esc(q.to || "")}" style="width:140px" title="结束日期" />
              <button class="btn sm ghost" data-action="items:clear">清空筛选</button>
            </div>
          </div>
        </div>
        ${data.hiddenStructural ? `<p class="help">已隐藏 ${data.hiddenStructural} 条结构性小标题（如「(a) 业务现状与协作流程」），它们不是谁的说法。</p>` : ""}
        ${data.items.length ? `<div class="items-group">${data.items.map((it) => itemCard(it, { showSession: true, query: q.q || "" })).join("")}</div>`
          : `<div class="card pad">${emptyState({ iconName: "items", title: "没有匹配的条目", desc: q.q ? "换个关键词，或清空筛选条件。" : "还没有条目。分析一场文字稿后会自动抽取；历史稿可以开试算视图查看。" })}</div>`}
        ${pages > 1 ? `
          <div class="row end">
            <button class="btn sm" data-action="items:page" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>上一页</button>
            <span class="muted num">第 ${page} / ${pages} 页</span>
            <button class="btn sm" data-action="items:page" data-page="${page + 1}" ${page >= pages ? "disabled" : ""}>下一页</button>
          </div>` : ""}
      </div>`;
  },
  mount(ctx, root, { data }) {
    let timer, picker;
    ctx.onCleanup(() => {
      clearTimeout(timer);
      if (picker?.el.isConnected) picker.close();
    });
    const q = root.querySelector("#itQ");
    const push = (extra = {}) => {
      clearTimeout(timer);
      if (!q.isConnected || document.querySelector("[data-guide-stage]")) return;
      const u = new URLSearchParams();
      const get = (id) => { const el = root.querySelector(id); return el ? el.value : ""; };
      const vals = {
        q: get("#itQ").trim(), type: ctx.query.type || "", speaker: get("#itSpeaker"), dept: get("#itDept"),
        session_id: get("#itSession"), tag: get("#itTag"), origin: get("#itOrigin"), rollup: get("#itRollup"),
        from: get("#itFrom"), to: get("#itTo"), ...extra,
      };
      for (const [k, v] of Object.entries(vals)) if (v) u.set(k, v);
      navigate("/items" + (u.toString() ? "?" + u.toString() : ""), { replace: true });
    };
    q.addEventListener("input", e => {
      clearTimeout(timer);
      if (!e.isComposing) timer = setTimeout(() => push({page:1}), 320);
    });
    q.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.isComposing) push({page:1});
    });
    root.querySelectorAll("[data-it-pick]").forEach(button => button.addEventListener("click", () => {
      clearTimeout(timer);
      const values = button.id === "itSpeaker" ? data.facets.speakers : data.facets.depts;
      picker = choose(button, values, value => {
        button.value = value;
        push({page:1});
      });
    }));
    ["#itSpeaker", "#itDept", "#itSession", "#itTag", "#itOrigin", "#itRollup", "#itFrom", "#itTo"].forEach((id) => {
      const el = root.querySelector(id);
      if (el) el.addEventListener("change", () => push({ page: 1 }));
    });
    root.querySelectorAll("[data-action='items:type']").forEach((b) => b.addEventListener("click", () => push({ type: b.dataset.type, page: 1 })));
    const clear = root.querySelector("[data-action='items:clear']");
    if (clear) clear.addEventListener("click", () => { clearTimeout(timer); navigate("/items"); });
    root.querySelectorAll("[data-action='items:page']").forEach((b) => b.addEventListener("click", () => push({ page: b.dataset.page })));
  },
};
