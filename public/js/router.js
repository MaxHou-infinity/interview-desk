import { esc, errMessage, icon, discardEdits, hasEditingLayer, toast } from "./core.js";
import {verifyTarget,targetAvailable,targetFragment,focusTarget} from "./searchTarget.js";

const routes = [];
let mainEl = null;
let cleanupFns = [];
let renderToken = 0;
let onRoute = null, onAccept = null;
let lastRaw = null;
let viewGuard=null,lastState=null,asking=false;

async function allowNavigation(raw){
  const target=location.hash,state=history.state;
  const previous="#"+lastRaw;
  if(raw!==lastRaw)history.replaceState(lastState,"",previous);
  if(asking)return false;
  if(hasEditingLayer()){toast("请先保存或关闭正在编辑的窗口。");return false;}
  const guard=viewGuard;
  if(!guard)return false;
  if(guard.busy()){toast("正在处理，请稍后再离开。");return false;}
  const focused=document.activeElement;
  let ok=false;
  asking=true;
  mainEl.inert=true;
  try{ok=await discardEdits(guard.subject);}
  finally{mainEl.inert=false;asking=false;}
  if(!ok||guard!==viewGuard||guard.busy()||location.hash!==previous||
     document.querySelector("[data-guide-stage]")||hasEditingLayer()){
    if(focused?.isConnected)focused.focus({preventScroll:true});
    return false;
  }
  history.replaceState(state,"",target);
  return true;
}

function detailKey(d) {
  if (d.dataset.uiKey) return "k:" + d.dataset.uiKey;
  const summary = d.querySelector(":scope > summary");
  const h3 = summary && summary.querySelector("h3");
  const label = h3 ? h3.innerText : (summary ? summary.innerText : "");
  return "t:" + String(label).replace(/\s+/g, " ").trim().slice(0, 80);
}

function anchorKey(el) {
  if (el.dataset.uiAnchor) return "a:" + el.dataset.uiAnchor;
  if (el.tagName === "DETAILS") return "d:" + detailKey(el);
  if (el.matches(".item[data-id]")) return "i:" + (el.dataset.type || "") + ":" + el.dataset.id;
  if (el.matches(".fu-row[data-fu-id]")) return "f:" + el.dataset.fuId;
  if (el.matches(".insight-card[data-insight-id]")) return "in:" + el.dataset.insightId;
  if (el.matches(".related-pair[data-link-id]")) return "l:" + el.dataset.linkId;
  return null;
}

const ANCHOR_SELECTOR = "[data-ui-anchor], details, .item[data-id], .fu-row[data-fu-id], .insight-card[data-insight-id], .related-pair[data-link-id]";

function visibleAnchors() {
  if (!mainEl) return [];
  const out = [];
  for (const el of mainEl.querySelectorAll(ANCHOR_SELECTOR)) {
    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
    const key = anchorKey(el);
    if (key) out.push({ key, top: Math.round(r.top) });
  }
  out.sort((a, b) => a.top - b.top);
  return out.slice(0, 24);
}

function captureUiContext() {
  if (!mainEl) return null;
  const active = document.activeElement;
  let focusKey = null;
  if (active && mainEl.contains(active)) {
    focusKey = active.dataset.focusKey || (active.id ? "id:" + active.id : null);
  }
  const openDetails = [...mainEl.querySelectorAll("details")].filter((d) => d.open).map(detailKey);
  return { scrollY: window.scrollY, openDetails: [...new Set(openDetails)], anchors: visibleAnchors(), focusKey };
}

function restoreUiContext(ctx) {
  if (!mainEl || !ctx) return false;
  const open = new Set(ctx.openDetails || []);
  for (const d of mainEl.querySelectorAll("details")) {
    if (open.has(detailKey(d))) d.open = true;
  }
  let restored = false;

  for (const a of ctx.anchors || []) {
    const hit = [...mainEl.querySelectorAll(ANCHOR_SELECTOR)].find((el) => anchorKey(el) === a.key && el.getClientRects().length > 0);
    if (!hit) continue;
    window.scrollBy(0, hit.getBoundingClientRect().top - a.top);
    restored = true;
    break;
  }
  if (!restored) window.scrollTo(0, ctx.scrollY);
  if (ctx.focusKey) {
    const f = ctx.focusKey.startsWith("id:")
      ? mainEl.querySelector("#" + CSS.escape(ctx.focusKey.slice(3)))
      : mainEl.querySelector(`[data-focus-key="${CSS.escape(ctx.focusKey)}"]`);
    if (f) f.focus({ preventScroll: true });
  }
  return true;
}

export function defineRoute(pattern, view) {
  const keys = [];
  const regex = new RegExp("^" + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return "([^/?]+)"; }) + "$");
  routes.push({ pattern, regex, keys, view });
}

export function parsePath(hash) {
  const raw = String(hash || "").replace(/^#/, "") || "/today";
  const idx = raw.indexOf("?");
  const path = (idx >= 0 ? raw.slice(0, idx) : raw).replace(/\/+$/, "") || "/today";
  const query = Object.fromEntries(new URLSearchParams(idx >= 0 ? raw.slice(idx + 1) : ""));
  return { path, query, raw };
}

export function navigate(to, { replace = false } = {}) {
  const target = to.startsWith("#") ? to : "#" + to;
  if (replace) {
    history.replaceState(null, "", target);
    render({ keepScroll: true });
  } else if (location.hash === target) {
    render({ keepScroll: true });
  } else {
    location.hash = target;
  }
}

export function currentPath() {
  return parsePath(location.hash).path;
}

function notFound(path) {
  return `
    <div class="empty">
      <div class="empty-icon">${icon("search", 22)}</div>
      <div class="empty-title">没有这个页面</div>
      <div class="empty-desc">路径 <span class="mono">${esc(path)}</span> 不存在。</div>
      <a class="btn" href="#/today">回到今日</a>
    </div>`;
}

function errorView(e) {
  return `
    <div class="card pad">
      <div class="banner danger">${icon("alert", 18)}<div><strong>页面加载失败</strong><br>${esc(errMessage(e))}</div></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" data-action="route:reload">${icon("refresh", 14)} 重试</button>
        <a class="btn ghost" href="#/today">回到今日</a>
      </div>
    </div>`;
}

export async function render({ keepScroll = false } = {}) {

  if (!mainEl || document.querySelector("[data-guide-stage]")) return;
  const { path, query, raw } = parsePath(location.hash);
  if(lastRaw!==null&&(asking||hasEditingLayer()||viewGuard?.busy()||viewGuard?.dirty())){
    if(!await allowNavigation(raw))return;
  }
  viewGuard=null;
  const uiCtx = keepScroll ? captureUiContext() : null;
  const hit = routes.map((r) => ({ r, m: path.match(r.regex) })).find((x) => x.m);
  for (const fn of cleanupFns) {
    try { fn(); } catch (e) { console.warn("cleanup failed", e); }
  }
  cleanupFns = [];
  const token = ++renderToken;
  const routeChanged = raw !== lastRaw;
  lastRaw = raw;
  if (onAccept) onAccept(path);

  if (!hit) {
    mainEl.innerHTML = notFound(path);
    if (onRoute) onRoute({ title: "未找到", sub: path, path });
    return;
  }

  const params = {};
  hit.r.keys.forEach((k, i) => { params[k] = decodeURIComponent(hit.m[i + 1]); });
  const ctx = {
    path, params, query, raw,
    navigate,
    reload: (opts = {}) => render({ keepScroll: true, ...opts }),
    setTitle(title, sub = "") { if (onRoute) onRoute({ title, sub, path }); },
    onCleanup(fn) { if(token===renderToken)cleanupFns.push(fn);else fn(); },
    protectEdits(subject,dirty,busy=()=>false) {
      if(token!==renderToken)return;
      viewGuard={subject,dirty,busy};
      const warn=e=>{if(dirty()||busy()){e.preventDefault();e.returnValue="";}};
      window.addEventListener("beforeunload",warn);
      ctx.onCleanup(()=>window.removeEventListener("beforeunload",warn));
    },
  };
  const view = hit.r.view;
  const linked=Object.hasOwn(query,"found")||Object.hasOwn(query,"proof");
  const href=location.hash;
  let deferred=false;
  const live=()=>{
    if(token!==renderToken)return false;
    if(!linked)return true;
    const stage=document.querySelector("[data-guide-stage]");
    if(stage?.hasAttribute("data-privacy-cover")&&!deferred){

      deferred=true;
      const observer=new MutationObserver(()=>{
        if(stage.isConnected)return;
        observer.disconnect();
        const frame=requestAnimationFrame(()=>{
          if(token===renderToken&&location.hash===href&&!document.querySelector("[data-guide-stage]"))
            render({keepScroll});
        });
        ctx.onCleanup(()=>cancelAnimationFrame(frame));
      });
      observer.observe(stage.parentElement,{childList:true});
      ctx.onCleanup(()=>observer.disconnect());
    }
    return !stage&&location.hash===href;
  };
  function stopped(unavailable=false){
    if(!live())return;
    const title=unavailable?"暂时无法核对搜索结果":"搜索结果已变化";
    mainEl.innerHTML=`<section class="card pad stack" role="status" data-search-stopped><h2>${title}</h2>
      <p>未打开其他资料。请重新搜索并核对要查看的版本。</p>
      <div class="row"><button type="button" class="btn" data-action="route:reload">重新核对</button>
      <a class="btn ghost" href="#/today">回到今日</a></div></section>`;
    ctx.setTitle(title);
    mainEl.focus({preventScroll:true});
  }
  try {
    mainEl.innerHTML = view.skeleton ? view.skeleton(ctx) : "";
    if(linked){
      ctx.setTitle("核对搜索结果");
      if(!await verifyTarget(href,query))return stopped();
      if(!live())return;
    }
    const data = view.load ? await view.load(ctx) : null;
    if (!live()) return;
    if(linked){
      if(!targetAvailable(ctx,data)||!await verifyTarget(href,query))return stopped();
      if(!live())return;
      const fragment=targetFragment(view.render(ctx,data),query);
      if(!fragment)return stopped();
      mainEl.replaceChildren(fragment);
    }else mainEl.innerHTML = view.render(ctx, data);
    mainEl.classList.remove("page-fade");
    void mainEl.offsetWidth;
    mainEl.classList.add("page-fade");
    if (view.mount) await view.mount(ctx, mainEl, data);
    if (!live()) return;
    lastState=history.state;
    if(linked)focusTarget(ctx,mainEl.querySelector("[data-search-target]"));

    if (uiCtx) restoreUiContext(uiCtx);
    const title = typeof view.title === "function" ? view.title(ctx, data) : view.title || "";
    const sub = typeof view.subtitle === "function" ? view.subtitle(ctx, data) : view.subtitle || "";
    ctx.setTitle(title, sub);
  } catch (e) {
    if (token !== renderToken) return;
    if(linked)return stopped(true);
    console.error(e);
    mainEl.innerHTML = errorView(e);
    if (onRoute) onRoute({ title: "出错了", sub: errMessage(e), path });
  }
  if (!keepScroll && routeChanged) window.scrollTo({ top: 0, behavior: "instant" });
  if (routeChanged && !keepScroll) mainEl.focus({ preventScroll: true });
}

export function startRouter(main, { onRouteChange, onRouteAccepted } = {}) {
  mainEl = main;
  onRoute = onRouteChange || null;
  onAccept = onRouteAccepted || null;
  window.addEventListener("hashchange", () => render());
  if (!location.hash) history.replaceState(null, "", "#/today");
  return render();
}
