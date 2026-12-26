import { esc } from "./core.js";

export function personPicker(id, roster, { placeholder = "搜姓名 / 工号 / 部门…" } = {}) {
  return `
    <div class="combo" data-combo>
      <input class="input" id="${esc(id)}" placeholder="${esc(placeholder)}" autocomplete="off" />
      <input type="hidden" id="${esc(id)}Value" />
      <div class="combo-list hidden" role="listbox"></div>
    </div>`;
}

export function comboValue(root, id) {
  const el = root.querySelector("#" + id + "Value");
  return el ? el.value : "";
}

export function bindCombos(root, roster) {
  root.querySelectorAll("[data-combo]").forEach((box) => {
    if (box.dataset.bound === "1") return;
    box.dataset.bound = "1";
    const input = box.querySelector("input.input");
    const hidden = box.querySelector("input[type=hidden]");
    const list = box.querySelector(".combo-list");
    const render = (q) => {
      const needle = String(q || "").trim().toLowerCase();
      const hits = roster.filter((p) => !needle
        || String(p.name).toLowerCase().includes(needle)
        || String(p.employee_id || "").toLowerCase().includes(needle)
        || String(p.dept_l1 || "").toLowerCase().includes(needle)
        || String(p.dept_l2 || "").toLowerCase().includes(needle)).slice(0, 40);
      list.innerHTML = hits.length
        ? hits.map((p) => `<div class="combo-option" data-id="${esc(p.id)}" data-label="${esc(p.name + "（" + ([p.dept_l1, p.dept_l2].filter(Boolean).join("/") || "无部门") + (p.employee_id ? " · " + p.employee_id : "") + "）")}">${esc(p.name)}<span class="co-sub">${esc([p.dept_l1, p.dept_l2].filter(Boolean).join("/") || "无部门")}${p.employee_id ? " · " + esc(p.employee_id) : ""}</span></div>`).join("")
        : `<div class="combo-empty">没有匹配的花名册人员</div>`;
    };
    const open = () => { render(input.value === hidden.dataset.label ? "" : input.value); list.classList.remove("hidden"); };
    const close = () => list.classList.add("hidden");
    input.addEventListener("focus", open);
    input.addEventListener("input", () => { hidden.value = ""; open(); });
    input.addEventListener("blur", () => setTimeout(close, 160));
    list.addEventListener("mousedown", (e) => {
      const opt = e.target.closest(".combo-option");
      if (!opt) return;
      e.preventDefault();
      hidden.value = opt.dataset.id;
      hidden.dataset.label = opt.dataset.label;
      input.value = opt.dataset.label;
      close();
    });
  });
}
