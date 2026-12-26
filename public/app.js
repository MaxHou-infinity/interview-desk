import {RELEASE} from "./js/release.js";

import { $, get, esc, icon, state, on, listen, emit, applyTheme, setSandbox, toast, toastOk, openModal, runAction } from "./js/core.js";
import { defineRoute, startRouter, navigate, render, currentPath } from "./js/router.js";
import "./js/printPrivacy.js";
import {installPrivacyCover} from "./js/privacyCover.js";
import { openPalette, isPaletteOpen, closePalette } from "./js/palette.js";
import "./js/importer.js";
import "./js/itemActions.js";
import "./js/insightUi.js";
import { resumeInsightGeneration } from "./js/insightUi.js";
import { registerSessionListActions } from "./js/views/sessions.js";
import { prepareView } from "./js/views/prepare.js";
import {weekView} from "./js/views/week.js";
import { todayView, clarificationsView } from "./js/views/today.js";
import { sessionsView } from "./js/views/sessions.js";
import { sessionView } from "./js/views/session.js";
import { itemsView } from "./js/views/items.js";
import { deptView, personView } from "./js/views/insights.js";
import { maxView } from "./js/views/maxview.js";
import { followupsView } from "./js/views/followups.js";
import { dataView } from "./js/views/data.js";
import {journeyView} from "./js/views/journey.js";
import { briefView } from "./js/views/brief.js";
import { pendingView } from "./js/views/pending.js";
import { rosterView } from "./js/views/roster.js";
import { historyView } from "./js/views/history.js";
import { versionsView } from "./js/views/versions.js";
import { settingsView } from "./js/views/settings.js";

import { agreementView } from "./js/views/agreement.js";
import { agreementsView } from "./js/views/agreements.js";
import { growthView } from "./js/views/growth.js";
import { mixView } from "./js/views/mix.js";
import { capacityView } from "./js/views/capacity.js";
import { labView } from "./js/views/lab.js";
import { startView } from "./js/views/start.js";
import { coachView } from "./js/views/coach.js";
import {resumeAnalyses} from "./js/analysisActivity.js";
import {coverageView} from "./js/views/coverage.js";
import { studiesView } from "./js/views/studies.js";
import {notebooksView} from "./js/views/notebooks.js";
import {compareView} from "./js/views/compare.js";
import {roundsView} from "./js/views/rounds.js";
import {samplingView} from "./js/views/sampling.js";
import {hypothesesView} from "./js/views/hypotheses.js";
import {conflictsView} from "./js/views/conflicts.js";
import {handoffsView} from "./js/views/handoffs.js";
import {relistenView} from "./js/views/relisten.js";
import {echoView} from "./js/views/echo.js";
import {practiceView} from "./js/views/practice.js";
import {measuresView} from "./js/views/measures.js";
import {feedbackView} from "./js/views/feedback.js";
const NAV = [
  { id: "today", label: "今日工作台", href: "/today", icon: "overview", match: ["/today", "/overview", "/clarifications", "/conflicts", "/week", "/start"] },
  { group:"准备与访谈", id:"prepare", label:"访谈提纲", href:"/prepare", icon:"book" },
  { id:"brief", label:"员工简报", href:"/brief", icon:"users", match:["/brief","/journey"] },
  { id: "sessions", label: "访谈记录", href: "/sessions", icon: "message", count: () => state.status && state.status.stats.sessions, title: "全部场次" },
  { id: "notebooks", label: "面谈手记", href: "/notebooks", icon: "edit" },
  { group:"研究与诊断", id: "compare", label: "跨场对照", href: "/compare", icon: "scale" },
  { id: "studies", label: "跨场研究", href: "/studies", icon: "split", match:["/studies","/coverage","/measures","/capacity","/mix","/sampling","/hypotheses","/rounds","/handoffs"] },
  { id: "insights", label: "诊断洞察", href: "/insights/dept", icon: "sparkles", match: ["/insights"],
    count: () => state.status && state.status.stats.insights, title: "非忽略的洞察" },
  { group:"行动与成长", id: "followups", label: "跟进事项", href: "/followups", match:["/followups","/agreements"], icon: "target" },
  { id:"feedback", label:"反馈记录", href:"/feedback", icon:"message" },
  { id: "coach", label: "管理复盘", href: "/coach", match:["/coach","/practice","/echo","/growth","/relisten","/lab"], icon: "max" },
  { id: "data", label: "资料库", href: "/data", icon: "database", match: ["/data", "/items", "/pending", "/roster", "/history", "/versions", "/settings"],
    count: () => state.pendingCount || 0, alert: true, title: "待确认" },
];

let displayedPath=currentPath();
function renderNav() {
  const nav = $("#nav");
  if (!nav) return;
  const path = displayedPath;
  nav.innerHTML = `<div class="nav-group nav-main">
    ${NAV.map((it) => {
      const active = (it.match || [it.href]).some((p) => path === p || path.startsWith(p + "/"));
      const n = it.count ? it.count() : null;
      return `
        ${it.group ? `<div class="nav-label">${it.group}</div>` : ""}
        <button type="button" class="nav-item${active ? " active" : ""}" data-action="nav:go" data-href="${it.href}" ${active ? 'aria-current="page"' : ""} ${it.title ? `title="${esc(it.title)}"` : ""}>
          ${icon(it.icon, 18)}<span>${esc(it.label)}</span>
          ${n ? `<span class="count${it.alert ? " alert" : ""}">${n}</span>` : ""}
        </button>`;
    }).join("")}
  </div>
  <div class="nav-footnote">${icon("shield",15)} 数据存储在本机</div>`;
}

async function refreshStatus() {
  const pill = $("#agyPill");
  const text = $("#agyPillText");
  try {
    const st = await get("/api/status");
    state.status = st;
    resumeAnalyses(st.activeAnalyses);
    if(st.demo && !$("#demo-label")){
      document.body.classList.add("demo-workspace");
      const tag=document.createElement("div");
      tag.id="demo-label"; tag.textContent="体验库 · 仅用虚构资料";
      $("#sidebar .brand").after(tag);
    }
    const version = $("#appVersion");
    if (version) version.textContent = st.appVersion ? "v" + st.appVersion : "旧服务待重启";
    const compatibility=document.getElementById("backendCompatibility");
    if(st.appVersion!==RELEASE){
      const banner=compatibility || document.createElement("p"); banner.id="backendCompatibility";banner.className="help";banner.setAttribute("role","status");
      banner.textContent="当前运行旧版服务，v"+RELEASE+" 页面仅供只读预览；确认、编辑及新议题均未启用。未自动重启。";
      if(!compatibility) version?.parentElement?.parentElement?.append(banner);
    }else compatibility?.remove();
    state.pendingCount = st.stats.pending || 0;
    if (pill) pill.className = "agy-pill " + (st.agy.configured ? "ok" : "warn");
    if (text) text.textContent = st.agy.configured ? "agy 已配置 · " + st.agy.model : "尚未配置本地 agy";
  } catch (e) {
    if (text) text.textContent = "无法连接本机服务";
    if (pill) pill.className = "agy-pill warn";
  }
  renderNav();
}

function openShortcuts() {
  openModal({
    title: "键盘快捷键",
    size: "sm",
    body: `
      <div class="shortcut-grid">
        <kbd>⌘K</kbd><span>全局搜索 / 命令面板（Ctrl+K 亦可）</span>
        <kbd>⌘ / Ctrl + Shift + .</kbd><span>临时遮挡画面（英文句号键）</span>
        <kbd>/</kbd><span>聚焦当前页面的搜索框</span>
        <kbd>?</kbd><span>打开这个说明</span>
        <kbd>Esc</kbd><span>关闭弹窗、抽屉、命令面板</span>
        <kbd>↑ ↓ ↵</kbd><span>命令面板里选择与打开</span>
      </div>
      <p class="help" style="margin-top:14px">页面里的蓝色时间码（如 00:04）点一下会在原文里定位到那一段。</p>`,
    footer: `<button type="button" class="btn primary" data-ok>知道了</button>`,
    onMount(root, handle) { root.querySelector("[data-ok]").addEventListener("click", () => handle.close()); },
  });
}

on("nav:go", (el) => {
  navigate(el.dataset.href);
  const sb = $("#sidebar");
  if (sb) sb.classList.remove("open");
});
on("nav:settings", () => navigate("/settings"));
on("nav:toggle", () => $("#sidebar").classList.toggle("open"));
document.addEventListener("keydown", e => { if (e.key === "Escape") $("#sidebar").classList.remove("open"); });
window.addEventListener("hashchange", () => $("#sidebar").classList.remove("open"));
on("theme:toggle", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
on("palette:open", () => openPalette());
on("shortcuts:open", () => openShortcuts());
on("route:reload", () => render({ keepScroll: true }));
on("sandbox:toggle", () => {
  setSandbox(!state.sandbox);
  toast(state.sandbox ? "已开启试算视图：历史临时查看场次临时并入计算，不写库。" : "已切回正式累计。", { type: state.sandbox ? "warn" : "success" });
  render({ keepScroll: true });
});
on("chart:goto", (el) => { if (el.dataset.href) navigate(el.dataset.href.replace(/^#/, "")); });
on("doc:anchor", (el) => {
  const target = document.getElementById(el.dataset.id);
  if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
});
on("transcript:seek", (el) => {
  const tc = el.textContent.trim();
  if (navigator.clipboard && tc) navigator.clipboard.writeText(tc).then(() => toastOk("已复制时间码 " + tc)).catch(() => {});
});

document.addEventListener("keydown", (e) => {
  const ae = document.activeElement;
  const typing = ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.isContentEditable);
  if (e.isComposing || e.keyCode===229 || document.querySelector("[data-guide-stage]")) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (isPaletteOpen()) closePalette(); else openPalette();
    return;
  }
  if (typing) return;
  if (e.key === "/") {
    const s = document.querySelector("#main .search-input input");
    if (s) { e.preventDefault(); s.focus(); }
  } else if (e.key === "?") {
    e.preventDefault();
    runAction("shortcuts:open");
  }
});

defineRoute("/notebooks",notebooksView);
defineRoute("/notebooks/:id",notebooksView);
defineRoute("/measures", measuresView);
defineRoute("/sampling", samplingView);
defineRoute("/rounds",roundsView);
defineRoute("/practice", practiceView);
defineRoute("/echo", echoView);
defineRoute("/relisten",relistenView);
defineRoute("/handoffs",handoffsView);
defineRoute("/conflicts",conflictsView);
defineRoute("/hypotheses", hypothesesView);
defineRoute("/feedback", feedbackView);
defineRoute("/feedback/:id", feedbackView);
defineRoute("/compare",compareView);
defineRoute("/coverage",coverageView);
defineRoute("/studies", studiesView);
defineRoute("/studies/:id", studiesView);
defineRoute("/agreements", agreementsView);
defineRoute("/agreements/new", agreementView);
defineRoute("/agreements/:id", agreementView);
defineRoute("/growth", growthView);
defineRoute("/coach", coachView);
defineRoute("/coach/:sessionId", coachView);
defineRoute("/start", startView);
defineRoute("/lab", labView);
defineRoute("/capacity", capacityView);
defineRoute("/mix", mixView);
defineRoute("/today", todayView);
defineRoute("/week", weekView);
defineRoute("/overview", todayView);
defineRoute("/sessions", sessionsView);
defineRoute("/sessions/:id", sessionView);
defineRoute("/items", itemsView);
defineRoute("/insights/dept", deptView);
defineRoute("/insights/person", personView);
defineRoute("/insights/person/:key", personView);
defineRoute("/insights/max", maxView);
defineRoute("/followups", followupsView);
defineRoute("/data", dataView);
defineRoute("/clarifications", clarificationsView);
defineRoute("/prepare", prepareView);
defineRoute("/journey",journeyView);
defineRoute("/brief", briefView);
defineRoute("/brief/:key", briefView);
defineRoute("/pending", pendingView);
defineRoute("/roster", rosterView);
defineRoute("/history", historyView);
defineRoute("/versions", versionsView);
defineRoute("/settings", settingsView);

registerSessionListActions();
listen("status:refresh", refreshStatus);
listen("sandbox", () => renderNav());

applyTheme(state.theme);
refreshStatus();
resumeInsightGeneration();
installPrivacyCover();
startRouter($("#main"), {
  onRouteAccepted(path) {
    if (path!==displayedPath || !$("#nav .nav-item")) {displayedPath=path;renderNav();}
  },
  onRouteChange({ title, sub, path }) {
    document.body.classList.toggle("home", path === "/today" || path === "/overview");
    const t = $("#pageTitle");
    const s = $("#pageSubtitle");
    if (t) t.textContent = title || "";
    if (s) s.textContent = sub || "";
    document.title = (title ? title + " · " : "") + "沟通录音诊断看板";
  },
});
void emit;
