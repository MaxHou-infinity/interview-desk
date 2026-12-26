import {RELEASE,SCHEMA_VERSION} from "./release.js";

const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {   } },
};

export const state = {
  status: null,
  workspaceId: null,
  sandbox: store.get("cdd.sandbox") === "1",
  theme: store.get("cdd.theme") || (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  pendingCount: 0,
};

const listeners = new Map();
export function emit(name, detail) {
  for (const fn of listeners.get(name) || []) fn(detail);
}
export function listen(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name).delete(fn);
}

export class ApiError extends Error {
  constructor(message, data, status) {
    super(message);
    this.name = "ApiError";
    this.data = data;
    this.status = status;
  }
}

function changedWorkspace(){
  return new ApiError("资料库已切换，请保留当前输入，刷新页面核对资料库后再继续。",{},409);
}
export async function api(path, opts = {}) {

  if(opts.method && !["GET","HEAD"].includes(opts.method.toUpperCase())) {
    let backend;
    try {const health=await fetch("/api/health?view=version",{cache:"no-store"});if(health.ok)backend=await health.json();}catch{}
    if(backend?.appVersion!==RELEASE || String(backend?.schemaVersion)!==SCHEMA_VERSION)
      throw new ApiError("服务尚未升级到 v"+RELEASE+" / schema "+SCHEMA_VERSION+"，当前为只读预览。请备份后由用户决定是否重启。",{},409);
    if (!state.workspaceId && backend.workspaceId)state.workspaceId=backend.workspaceId;
    if(!state.workspaceId || backend.workspaceId!==state.workspaceId)throw changedWorkspace();
  }
  const res = await fetch(path, {
    ...opts,
    headers: {
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.headers || {}),
      ...(state.workspaceId?{"X-CDD-Workspace":state.workspaceId}:{}),
    },
  });
  const scope=res.headers.get("X-CDD-Workspace");
  if(scope && !state.workspaceId)state.workspaceId=scope;
  if(state.workspaceId && scope!==state.workspaceId)throw changedWorkspace();
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const data = await res.json();
    if (!res.ok) throw new ApiError(data.message || data.error || res.statusText, data, res.status);
    return data;
  }
  const text = await res.text();
  if (!res.ok) throw new ApiError(text || res.statusText, null, res.status);
  return text;
}
export const get = (p) => api(p);
export const post = (p, body = {}) => api(p, { method: "POST", body: JSON.stringify(body) });
export const patch = (p, body = {}) => api(p, { method: "PATCH", body: JSON.stringify(body) });
export const del = (p) => api(p, { method: "DELETE" });

export function errMessage(e) {
  if (!e) return "未知错误";
  if (e instanceof ApiError) return e.data?.message || e.message;
  return e.message || String(e);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function h(html) {
  const t = document.createElement("template");
  t.innerHTML = String(html).trim();
  return t.content.firstElementChild;
}

export function debounce(fn, ms = 260) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function highlight(text, q) {
  const s = String(text ?? "");
  if (!q) return esc(s);
  const needle = String(q).trim();
  if (!needle) return esc(s);
  const lower = s.toLowerCase();
  const nl = needle.toLowerCase();
  let out = "";
  let i = 0;
  while (i < s.length) {
    const j = lower.indexOf(nl, i);
    if (j < 0) { out += esc(s.slice(i)); break; }
    out += esc(s.slice(i, j)) + "<mark>" + esc(s.slice(j, j + needle.length)) + "</mark>";
    i = j + needle.length;
  }
  return out;
}

export function fmtDate(d) {
  if (!d) return "—";
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : String(d);
}
export function fmtDateShort(d) {
  const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[2])}月${Number(m[3])}日` : (d || "—");
}
export function fmtDateTime(iso) {
  if (!iso) return "—";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : String(iso);
}
export function relTime(iso) {
  if (!iso) return "";
  const t = Date.parse(String(iso).replace(" ", "T"));
  if (Number.isNaN(t)) return "";
  const diff = Math.round((Date.now() - t) / 1000);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return Math.floor(diff / 60) + " 分钟前";
  if (diff < 86400) return Math.floor(diff / 3600) + " 小时前";
  if (diff < 86400 * 30) return Math.floor(diff / 86400) + " 天前";
  return fmtDate(String(iso).slice(0, 10));
}
export function pct(x, digits = 0) {
  const v = Number(x);
  if (!Number.isFinite(v)) return "—";
  return (v * 100).toFixed(digits) + "%";
}
export function num(x, digits = 2) {
  const v = Number(x);
  if (!Number.isFinite(v)) return "—";
  return Number(v.toFixed(digits)).toString();
}
export function initials(name) {
  const s = String(name || "").trim();
  if (!s) return "?";
  if (/^[\u4e00-\u9fff]/.test(s)) return s.slice(-2);
  return s.slice(0, 2).toUpperCase();
}
export function bytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + " B";
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + " MB";
  return (v / 1024 / 1024 / 1024).toFixed(2) + " GB";
}
export function secToTime(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}
export { timecodeSeconds as timecodeToSeconds } from "./timecode.js";

const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  sessions: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  session: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  items: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5M3 16l9 5 9-5"/>',
  dept: '<path d="M4 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16"/><path d="M15 9h3a2 2 0 0 1 2 2v10M2 21h20M8 7h3M8 11h3M8 15h3"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  max: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  pending: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17h.01"/>',
  roster: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1.2-3.3 3.6-5 6.5-5s5.3 1.7 6.5 5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 15.2c1.7.7 2.9 2.3 3.5 4.8"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  versions: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3.5-6 7.5"/>',
  settings: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V4m0 0l-4 4m4-4l4 4M4 20h16"/>',
  download: '<path d="M12 4v12m0 0l-4-4m4 4l4-4M4 20h16"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  alert: '<path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  play: '<path d="M7 5l12 7-12 7V5z"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/>',
  archive: '<path d="M3 7h18v3H3zM5 10v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9M10 14h4"/>',
  filter: '<path d="M4 5h16l-6 7v6l-4 2v-8L4 5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  message: '<path d="M4 5h16v11H9l-5 4V5z"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z"/><path d="M4 21V5"/>',
  inbox: '<path d="M3 13l3-8h12l3 8v6H3v-6z"/><path d="M3 13h5l1 3h6l1-3h5"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/>',
  sparkles: '<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/>',
  arrowUp: '<path d="M12 19V5m0 0l-6 6m6-6l6 6"/>',
  arrowDown: '<path d="M12 5v14m0 0l-6-6m6 6l6-6"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx=SCHEMA_VERSION cy="12" r="1.4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  quote: '<path d="M7 7h4v4H8v3H5v-3a2 2 0 0 1 2-2zM15 7h4v4h-3v3h-3v-3a2 2 0 0 1 2-2z"/>',
  scale: '<path d="M12 3v18M6 7h12M6 7l-3 7h6l-3-7zM18 7l-3 7h6l-3-7zM8 21h8"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3z"/>',
  hash: '<path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  grid: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>',
  split: '<path d="M12 3v18M3 7h6v10H3zM15 7h6v10h-6z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1.2-3.3 3.6-5 6.5-5s5.3 1.7 6.5 5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/>',
  zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
  save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
};

export function icon(name, size = 16, extraClass = "") {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="ico ${extraClass}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function toast(message, opts = {}) {
  const { type = "info", title = "", action = null, timeout = 4600 } = opts;
  const root = document.getElementById("toastRoot");
  if (!root) return;
  const el = document.createElement("div");

  if(type==="success"&&!action&&!title&&timeout&&String(message).length<=20){
    for(const old of root.querySelectorAll("[data-receipt]"))old.remove();
    el.dataset.receipt="";
  }
  el.className = "toast " + type;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  el.innerHTML = `
    <div class="t-body">
      ${title ? `<div class="t-title">${esc(title)}</div>` : ""}
      <div class="t-desc">${esc(message)}</div>
      ${action ? `<button type="button" class="t-action">${esc(action.label)}</button>` : ""}
    </div>
    <button type="button" class="t-close" aria-label="关闭">×</button>`;
  const remove = () => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 200);
  };
  el.querySelector(".t-close").addEventListener("click", remove);
  if (action) el.querySelector(".t-action").addEventListener("click", () => { action.onClick(); remove(); });
  root.appendChild(el);
  if (timeout) setTimeout(remove, timeout);
  return { el, remove };
}

export const toastOk = (m, o = {}) => toast(m, { type: "success", ...o });
export const toastErr = (m, o = {}) => toast(m, { type: "error", title: o.title || "操作失败", timeout: 7000, ...o });

const layerStack = [];

document.addEventListener("keydown", (e) => {
  if (!e.isComposing && e.keyCode!==229 && e.key === "Escape" && layerStack.length) {
    const top = layerStack[layerStack.length - 1];
    if (top.closable) {
      e.preventDefault();
      top.dismiss();
    }
  }
});

export async function discardEdits(subject){
  return confirmDialog({title:"放弃未保存的"+subject+"？",
    message:"继续编辑可以保留当前输入。放弃后，已保存的记录仍会保留。",confirmText:"放弃修改",cancelText:"继续编辑",danger:true});
}

export function hasEditingLayer(){
  return layerStack.some(h=>h.pending?.());
}

function mountLayer({ root, className, title, body, footer, onMount, onClose, protectEdits="", closable = true, role = "dialog" }) {
  const backdrop = document.createElement("div");
  backdrop.className = "backdrop" + (className.includes("drawer") ? " drawer-backdrop" : "");
  backdrop.innerHTML = `
    <div class="${className}" role="${role}" aria-modal="true">
      <div class="${className.includes("drawer") ? "drawer-head" : "modal-head"}">
        <h3>${esc(title || "")}</h3>
        <span class="spacer"></span>
        ${closable ? '<button type="button" class="icon-btn" data-close aria-label="关闭">' + icon("x", 18) + "</button>" : ""}
      </div>
      <div class="${className.includes("drawer") ? "drawer-body" : "modal-body"}"></div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ""}
    </div>`;
  const bodyEl = backdrop.querySelector(".modal-body, .drawer-body");
  if (body instanceof Node) bodyEl.appendChild(body);
  else bodyEl.innerHTML = body || "";
  const opener=document.activeElement;
  let disposed=false,asking=false;
  const controller=new AbortController();
  const handle = {
    el: backdrop,
    body: bodyEl,
    closable,

    close(result) {
      if(disposed)return;
      disposed=true;
      controller.abort();
      const i = layerStack.indexOf(handle);
      if (i >= 0) layerStack.splice(i, 1);
      backdrop.remove();
      if (onClose) onClose(result);
      if(protectEdits&&opener?.isConnected)opener.focus({preventScroll:true});
    },
    async dismiss(){
      if(asking||disposed)return;
      if(!handle.pending?.()){handle.close();return;}
      if(handle.saving())return toast("正在保存，请稍候。");
      const focus=document.activeElement;
      asking=true;
      backdrop.inert=true;
      let ok=false;
      try{ok=await discardEdits(protectEdits);}
      finally{backdrop.inert=false;asking=false;}
      if(disposed)return;
      if(ok&&!handle.saving())handle.close();
      else if(focus?.isConnected)focus.focus({preventScroll:true});
    },
  };
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop && closable) handle.dismiss();
  });
  const closeBtn = backdrop.querySelector("[data-close]");
  if (closeBtn) closeBtn.addEventListener("click", () => handle.dismiss());
  root.appendChild(backdrop);
  layerStack.push(handle);
  if (onMount) onMount(backdrop, handle);
  if(protectEdits){
    const snapshot=()=>JSON.stringify([...backdrop.querySelectorAll("input:not([type=search]),select,textarea")].map(e=>
      e.type==="checkbox"||e.type==="radio"?e.checked:e.value));
    const initial=snapshot();
    handle.saving=()=>!backdrop.dataset.preflight&&!!(backdrop.dataset.proofSaving||backdrop.querySelector("button.loading"));
    handle.pending=()=>!disposed&&(handle.saving()||asking||snapshot()!==initial);
    window.addEventListener("beforeunload",e=>{
      if(handle.pending()){e.preventDefault();e.returnValue="";}
    },{signal:controller.signal});
  }
  const focusable = backdrop.querySelector("[data-autofocus]")||backdrop.querySelector("input,select,textarea,button.primary");
  if(focusable)setTimeout(()=>{if(layerStack.at(-1)===handle&&!disposed)focusable.focus();},30);
  return handle;
}

export function openModal(opts) {
  const root = document.getElementById("modalRoot");
  const size = opts.size ? " " + opts.size : "";
  return mountLayer({ root, className: "modal" + size, ...opts });
}

export function openDrawer(opts) {
  const root = document.getElementById("drawerRoot");
  return mountLayer({ root, className: "drawer" + (opts.wide ? " wide" : ""), ...opts });
}

export function closeAllLayers() {
  while (layerStack.length) layerStack[layerStack.length - 1].close();
}

export function confirmDialog({ title, message, html = "", confirmText = "确认", cancelText = "取消", danger = false, requireText = null, note = "" }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    openModal({
      title,
      size: "sm",
      body: `
        <div class="stack">
          ${message ? `<p style="line-height:1.7">${esc(message)}</p>` : ""}
          ${html}
          ${note ? `<div class="banner warn">${icon("alert", 16)}<div>${esc(note)}</div></div>` : ""}
          ${requireText ? `<label class="field"><span class="field-label">请输入「${esc(requireText)}」以确认</span>
            <input class="input" data-require autocomplete="off" /></label>` : ""}
        </div>`,
      footer: `
        <button type="button" class="btn" data-cancel ${danger?"data-autofocus":""}>${esc(cancelText)}</button>
        <button type="button" class="btn ${danger ? "danger" : "primary"}" data-confirm ${requireText ? "disabled" : ""}>${esc(confirmText)}</button>`,
      onMount(root, handle) {
        const confirmBtn = root.querySelector("[data-confirm]");
        const req = root.querySelector("[data-require]");
        if (req) {
          req.addEventListener("input", () => { confirmBtn.disabled = req.value.trim() !== requireText; });
          req.addEventListener("keydown", (e) => { if (e.key === "Enter" && !confirmBtn.disabled) confirmBtn.click(); });
        }
        root.querySelector("[data-cancel]").addEventListener("click", () => handle.close(false));
        confirmBtn.addEventListener("click", () => handle.close(true));
      },
      onClose: (v) => finish(v === true),
    });
  });
}

export function alertDialog({ title, html, buttonText = "知道了" }) {
  return new Promise((resolve) => {
    openModal({
      title,
      size: "sm",
      body: html,
      footer: `<button type="button" class="btn primary" data-ok>${esc(buttonText)}</button>`,
      onMount(root, handle) { root.querySelector("[data-ok]").addEventListener("click", () => handle.close()); },
      onClose: () => resolve(),
    });
  });
}

const actions = new Map();
export function on(name, fn) { actions.set(name, fn); }
export function hasAction(name) { return actions.has(name); }
export function runAction(name, el = document.body) {
  const fn = actions.get(name);
  if (fn) fn(el, new Event("click"));
}

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return;
  const fn = actions.get(el.dataset.action);
  if (!fn) return;
  if (el.tagName !== "A" && el.tagName !== "BUTTON") e.preventDefault();
  fn(el, e);
});

document.addEventListener("change", (e) => {
  const el = e.target.closest("[data-change]");
  if (!el) return;
  const fn = actions.get(el.dataset.change);
  if (fn) fn(el, e);
});

document.addEventListener("input", (e) => {
  const el = e.target.closest("[data-input]");
  if (!el) return;
  const fn = actions.get(el.dataset.input);
  if (fn) fn(el, e);
});

document.addEventListener("keydown", (e) => {
  const el = e.target.closest("[data-keydown]");
  if (!el) return;
  const fn = actions.get(el.dataset.keydown);
  if (fn) fn(el, e);
});

export function busy(el, text = null) {
  if (!el) return () => {};
  const prev = el.innerHTML;
  el.classList.add("loading");
  el.disabled = true;
  if (text) el.textContent = text;
  return () => {
    el.classList.remove("loading");
    el.disabled = false;
    el.innerHTML = prev;
  };
}

export function applyTheme(theme = state.theme) {
  state.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  store.set("cdd.theme", theme);
  const btn = document.getElementById("themeBtn");
  if (btn) {
    btn.innerHTML = icon(theme === "dark" ? "sun" : "moon", 17);
    btn.title = theme === "dark" ? "切换到浅色" : "切换到深色";
  }
  emit("theme", theme);
}

export function setSandbox(v) {
  state.sandbox = Boolean(v);
  store.set("cdd.sandbox", state.sandbox ? "1" : "0");
  emit("sandbox", state.sandbox);
}

export const qs = (params) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "" || v === false) continue;
    u.set(k, String(v));
  }
  const s = u.toString();
  return s ? "?" + s : "";
};

export const href = (path) => "#" + path;
