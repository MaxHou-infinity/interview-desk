import { esc } from "./core.js";

function niceTicks(min, max) {
  const out = [];
  for (let v = Math.ceil(min); v <= Math.floor(max); v++) out.push(v);
  return out;
}

export function lineChart({ points, yMin = 1, yMax = 5, height = 230, width = 760, ariaLabel = "趋势" }) {
  const pts = (points || []).filter((p) => Number.isFinite(Number(p.value)));
  if (!pts.length) return `<div class="empty"><div class="empty-desc">暂无可画的数据</div></div>`;
  const padL = 34;
  const padR = 16;
  const padT = 14;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const x = (i) => (pts.length === 1 ? padL + plotW / 2 : padL + (plotW * i) / (pts.length - 1));
  const y = (v) => padT + plotH - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * plotH;
  const ticks = niceTicks(yMin, yMax);
  const grid = ticks.map((t) => `
    <line class="grid-line" x1="${padL}" x2="${width - padR}" y1="${y(t)}" y2="${y(t)}" />
    <text class="axis-text" x="${padL - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join("");
  const coords = pts.map((p, i) => [x(i), y(Number(p.value))]);
  const lineD = coords.map((c, i) => (i ? "L" : "M") + c[0].toFixed(1) + " " + c[1].toFixed(1)).join(" ");
  const areaD = lineD + ` L${coords[coords.length - 1][0].toFixed(1)} ${(padT + plotH).toFixed(1)} L${coords[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
  const maxLabels = Math.max(2, Math.floor(plotW / 86));
  const step = Math.max(1, Math.ceil(pts.length / maxLabels));
  const xLabels = pts.map((p, i) => {
    if(i!==0 && i!==pts.length-1 && (i%step || x(pts.length-1)-x(i)<88 || x(i)-x(0)<88))return "";
    return `<text class="axis-text" x="${x(i)}" y="${height - 8}" text-anchor="${i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"}">${esc(p.label)}</text>`;
  }).join("");
  const dots = pts.map((p, i) => `
    <circle class="point${p.legacy ? " legacy" : ""}" cx="${coords[i][0].toFixed(1)}" cy="${coords[i][1].toFixed(1)}" r="4"
      data-tip="${esc(p.tip || "")}" ${p.href ? `data-href="${esc(p.href)}" data-action="chart:goto"` : ""} tabindex="0" ${Number.isInteger(p.select)?`data-score-index="${p.select}" role="button" aria-pressed="${!!p.selected}"`:'role="img"'} aria-label="${esc(p.tip || p.label)}" />`).join("");
  return `
    <div class="chart">
      <svg viewBox="0 0 ${width} ${height}" role="${pts.some(p=>Number.isInteger(p.select))?"group":"img"}" aria-label="${esc(ariaLabel)}">
        ${grid}
        ${pts.length > 1 ? `<path class="series-area" d="${areaD}" />` : ""}
        ${pts.length > 1 ? `<path class="series-line" d="${lineD}" />` : `<line class="grid-line" x1="${padL}" x2="${width - padR}" y1="${coords[0][1]}" y2="${coords[0][1]}" stroke-dasharray="3 4" />`}
        ${dots}
        ${xLabels}
      </svg>
      <div class="chart-tip"></div>
    </div>`;
}

export function radarChart({ dimensions, series, max = 5, size = 320, ariaLabel = "维度雷达" }) {
  const dims = dimensions || [];
  if (!dims.length) return "";
  const width = Math.round(size * 1.5);
  const cx = width / 2;
  const cy = size / 2;
  const r = size / 2 - 40;
  const angle = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / dims.length;
  const pt = (i, v) => {
    const rr = (Math.max(0, Math.min(max, v)) / max) * r;
    return [cx + Math.cos(angle(i)) * rr, cy + Math.sin(angle(i)) * rr];
  };
  const rings = [];
  for (let k = 1; k <= max; k++) {
    const d = dims.map((_, i) => { const p = pt(i, k); return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ") + " Z";
    rings.push(`<path class="radar-grid" d="${d}" />`);
  }
  const axes = dims.map((_, i) => {
    const p = pt(i, max);
    return `<line class="radar-axis" x1="${cx}" y1="${cy}" x2="${p[0].toFixed(1)}" y2="${p[1].toFixed(1)}" />`;
  }).join("");
  const labels = dims.map((d, i) => {
    const p = pt(i, max);
    const lx = cx + (p[0] - cx) * 1.16;
    const ly = cy + (p[1] - cy) * 1.16;
    const anchor = Math.abs(lx - cx) < 6 ? "middle" : lx > cx ? "start" : "end";
    const v = series && series[0] ? series[0].values[d] : null;
    return `<text class="radar-label" x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}">${esc(d)}${v != null ? " " + v : ""}</text>`;
  }).join("");
  const areas = (series || []).map((s) => {
    const d = dims.map((dim, i) => {
      const v = Number(s.values[dim]);
      const p = pt(i, Number.isFinite(v) ? v : 0);
      return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
    }).join(" ") + " Z";
    return `<path class="radar-area ${s.className || ""}" d="${d}" />`;
  }).join("");
  const ringLabels = [1, 3, 5].filter((k) => k <= max).map((k) => {
    const p = pt(0, k);
    return `<text class="axis-text" x="${(p[0] + 4).toFixed(1)}" y="${(p[1] + 4).toFixed(1)}">${k}</text>`;
  }).join("");
  return `
    <div class="chart">
      <svg viewBox="0 0 ${width} ${size}" role="img" aria-label="${esc(ariaLabel)}">
        ${rings.join("")}
        ${axes}
        ${areas}
        ${ringLabels}
        ${labels}
      </svg>
    </div>`;
}

export function sparkline(values, { width = 96, height = 24, yMin = 1, yMax = 5 } = {}) {
  const vals = (values || []).map(Number).filter(Number.isFinite);
  if (!vals.length) return "";
  const x = (i) => (vals.length === 1 ? width / 2 : 3 + ((width - 6) * i) / (vals.length - 1));
  const y = (v) => height - 3 - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin || 1)) * (height - 6);
  const d = vals.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
  const last = vals[vals.length - 1];
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="${x(vals.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="2.4" fill="var(--accent)" />
  </svg>`;
}

export function barList(rows) {
  return (rows || []).map((r) => {
    const max = r.max || 5;
    const pct = Math.max(0, Math.min(100, (Number(r.value) / max) * 100));
    return `<div class="stat-line">
      <span class="sl-label" style="width:${r.labelWidth || 96}px" title="${esc(r.label)}">${esc(r.label)}</span>
      <span class="meter ${r.tone || ""}"><i style="width:${pct.toFixed(1)}%"></i></span>
      <span class="sl-val">${esc(r.text ?? r.value)}</span>
    </div>`;
  }).join("");
}

export function bindTips(root) {
  if (!root || root.dataset.tipsBound === "1") return;
  root.dataset.tipsBound = "1";
  const show = (el) => {
    const chart = el.closest(".chart");
    if (!chart) return;
    let tip = chart.querySelector(".chart-tip");
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "chart-tip";
      chart.appendChild(tip);
    }
    tip.textContent = el.dataset.tip || "";
    const cr = chart.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    tip.style.left = er.left - cr.left + er.width / 2 + "px";
    tip.style.top = er.top - cr.top + "px";
    tip.classList.add("show");
  };
  const hide = (el) => {
    const chart = el.closest(".chart");
    const tip = chart && chart.querySelector(".chart-tip");
    if (tip) tip.classList.remove("show");
  };
  root.addEventListener("mouseover", (e) => {
    const el = e.target.closest("[data-tip]");
    if (el) show(el);
  });
  root.addEventListener("mouseout", (e) => {
    const el = e.target.closest("[data-tip]");
    if (el) hide(el);
  });
  root.addEventListener("focusin", (e) => {
    const el = e.target.closest("[data-tip]");
    if (el) show(el);
  });
  root.addEventListener("focusout", (e) => {
    const el = e.target.closest("[data-tip]");
    if (el) hide(el);
  });
}
