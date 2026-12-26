import { get, esc, icon, fmtDateTime, debounce } from "../core.js";
import { navigate } from "../router.js";
import { emptyState } from "../components.js";
import { diffFields } from "./sessionParts.js";

const ENTITY_LABEL = { fact: "事实", judgment: "判断", action: "行动/承诺", session: "场次" };

export const versionsView = {
  title: "版本记录",
  subtitle: "每次修改都有归档：改前、改后、时间、来源",
  async load(ctx) {
    const q = ctx.query;
    const params = new URLSearchParams();
    for (const k of ["session_id", "entity_type", "date", "created_after", "created_before"]) if (q[k]) params.set(k, q[k]);
    const [data, sessions] = await Promise.all([get("/api/versions" + (params.toString() ? "?" + params.toString() : "")), get("/api/sessions").catch(() => ({ sessions: [] }))]);
    return { versions: data.versions || [], sessions: sessions.sessions || [], q };
  },
  skeleton() {
    return `<div class="stack"><div class="skeleton" style="height:70px;border-radius:12px"></div><div class="skeleton" style="height:420px;border-radius:15px"></div></div>`;
  },
  render(ctx, { versions, sessions, q }) {
    const showAll = q.all === "1";
    const shown = showAll ? versions : versions.slice(0, 12);
    const rows = shown.map((v) => {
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
            <div class="li-title">${esc(v.reason || ENTITY_LABEL[v.entity_type] || v.entity_type)} <span class="chip ghost">${esc(ENTITY_LABEL[v.entity_type] || v.entity_type)}</span></div>
            <div class="li-sub">${esc(fmtDateTime(v.created_at))} · ${esc(v.changed_by || "")} · <span class="mono">${esc(v.entity_id)}</span>${v.session_id ? ` · <a href="#/sessions/${esc(v.session_id)}">场次</a>` : ""}</div>
            ${diff.length ? `<div class="diff" style="margin-top:6px">${diff.map((x) => `<div class="d-del">- ${esc(x.field)}：${esc(x.before)}</div><div class="d-add">+ ${esc(x.field)}：${esc(x.after)}</div>`).join("")}</div>`
              : after === null ? `<div class="dim" style="font-size:12px;margin-top:4px">删除了条目：${esc(String((before && before.content) || "").slice(0, 160))}</div>`
              : `<div class="dim" style="font-size:12px;margin-top:4px">${esc(JSON.stringify(after).slice(0, 200))}</div>`}
          </div>
          <div class="li-side">${restorable ? `<button class="btn xs" data-action="version:restore" data-id="${esc(v.id)}">恢复到此版</button>` : ""}</div>
        </div>`;
    }).join("");
    return `
      <div class="stack">
        <div class="card pad">
          <div class="row">
            <select class="select" id="verSession" style="width:260px"><option value="">全部场次</option>${sessions.map((s) => `<option value="${esc(s.id)}" ${s.id === q.session_id ? "selected" : ""}>${esc(s.date || "")} ${esc(s.title)}</option>`).join("")}</select>
            <select class="select" id="verType" style="width:150px"><option value="">全部类型</option>${Object.entries(ENTITY_LABEL).map(([k, v]) => `<option value="${k}" ${k === q.entity_type ? "selected" : ""}>${v}</option>`).join("")}</select>
            <input class="input" type="date" id="verDate" value="${esc(q.date || "")}" style="width:150px" title="按修改日期" />
            <input class="input" id="verAfter" value="${esc(q.created_after || "")}" placeholder="起 2025-01-01T00:00:00" style="width:200px" />
            <input class="input" id="verBefore" value="${esc(q.created_before || "")}" placeholder="止 2025-01-01T23:59:59" style="width:200px" />
            <button class="btn sm ghost" data-action="versions:clear">清空</button>
            <span class="spacer" style="flex:1"></span>
            <span class="muted num">${versions.length} 条</span>
          </div>
        </div>
        <div class="card flush">
          ${rows ? `<div class="list">${rows}</div>` : `<div class="card-body">${emptyState({ iconName: "versions", title: "没有符合条件的版本记录", desc: "改事实、判断、行动或场次信息后会在这里留档。" })}</div>`}
        </div>
        ${versions.length > 12 ? `<div class="row" style="justify-content:center">${showAll ? `<a class="btn sm" href="#/versions?${esc(new URLSearchParams(Object.entries(q).filter(([k,v]) => k !== "all" && v)).toString())}">收起，只看前 12 条</a>` : `<span class="dim">显示前 12 条，共 ${versions.length} 条</span><a class="btn sm" href="#/versions?${esc(new URLSearchParams({ ...Object.fromEntries(Object.entries(q).filter(([k,v]) => k !== "all" && v)), all: "1" }).toString())}">显示全部 ${versions.length} 条</a>`}</div>` : ""}
      </div>`;
  },
  mount(ctx, root) {
    const push = () => {
      const u = new URLSearchParams();
      const val = (id) => { const el = root.querySelector(id); return el ? el.value.trim() : ""; };
      const vals = { session_id: val("#verSession"), entity_type: val("#verType"), date: val("#verDate"), created_after: val("#verAfter"), created_before: val("#verBefore") };
      for (const [k, v] of Object.entries(vals)) if (v) u.set(k, v);
      navigate("/versions" + (u.toString() ? "?" + u.toString() : ""), { replace: true });
    };
    ["#verSession", "#verType", "#verDate"].forEach((id) => { const el = root.querySelector(id); if (el) el.addEventListener("change", push); });
    ["#verAfter", "#verBefore"].forEach((id) => { const el = root.querySelector(id); if (el) el.addEventListener("input", debounce(push, 400)); });
    const clear = root.querySelector("[data-action='versions:clear']");
    if (clear) clear.addEventListener("click", () => navigate("/versions"));
  },
};
