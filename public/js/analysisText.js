const NUM_PREFIX = /^\s{0,}(?:[一二三四五六七八九十]+|\d+)\s{0,}[、.．)）:：]\s{0,}/;
const FENCE = /^\s{0,}(```|~~~)/;

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function headingOf(line) {
  const m = String(line).match(/^\s{0,3}(#{1,6})\s+(.+?)\s{0,}#*\s{0,}$/);
  if (!m) return null;
  const text = m[2].replace(/[*_`]/g, "").replace(NUM_PREFIX, "").trim();
  return { level: m[1].length, text };
}

export function extractSection(md, match) {
  const lines = String(md || "").split(/\r?\n/);
  let fence = false;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) { fence = !fence; continue; }
    if (fence) continue;
    const h = headingOf(lines[i]);
    if (h && match(h.text)) { start = i; level = h.level; break; }
  }
  if (start < 0) return { found: false, md: "", level: 0 };
  const buf = [lines[start]];
  fence = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (FENCE.test(lines[i])) { fence = !fence; buf.push(lines[i]); continue; }
    if (!fence) {
      const h = headingOf(lines[i]);
      if (h && h.level <= level) break;
    }
    buf.push(lines[i]);
  }
  return { found: true, md: buf.join("\n"), level };
}

const CONCLUSION = /^(?:结论|先说结论|核心结论|总体结论|总结)(?:$|[\s（(：:、])/;

export function conclusionSection(md) {
  return extractSection(md, (t) => CONCLUSION.test(t));
}

export function openingSection(md) {
  const out = [];
  let fence = false;
  for (const line of String(md || "").split(/\r?\n/)) {
    if (FENCE.test(line)) { fence = !fence; out.push(line); continue; }
    if (fence) { out.push(line); continue; }
    const h = headingOf(line);
    if (h && h.level >= 2) break;
    out.push(line);
  }
  const text = out.join("\n").trim();
  return { found: Boolean(text), md: text };
}

export function emptyReviewItem(text) {
  return /^(?:暂无|无|没有)(?:[（(][^）)]*[）)])*[。.]?$/.test(text.replace(/[*_`\s]/g, ""));
}

export const isPendingScope=text=>/^(?:待核(?!实问题)|业务(?:与组织)?事实\s*[·•：:]?\s*待核)/.test(text);
export function pendingItems(md) {
  const out = [];
  const sec = extractSection(md, isPendingScope);
  if (!sec.found) return out;
  let fence = false;
  for (const line of sec.md.split(/\r?\n/).slice(1)) {
    if (FENCE.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const m = line.match(/^\s{0,}(?:[-*+•]|\d+[.、)])\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim().slice(0, 2000);
    if (text && !emptyReviewItem(text)) out.push(text);
  }
  return out;
}

const STRUCTURAL_KEYS = /^(?:从)?(?:业务现状(?:与协作流程)?|协作流程|制度缺失|风险侧|组织问题|人员问题|业务问题|组织[/／、]人员[/／、]业务问题|(?:他|她|你|对方)(?:说发生了|的判断)|事实与经历|观点、归因|观点与主张)(?:[（(](?:事实与经历陈述|事实与经历|观点与主张|观点、归因|判断|感受)[）)])?[：:]?$/;

export function isStructuralLabel(text) {
  const t = String(text ?? "")
    .replace(/[*_`]/g, "")
    .replace(/^[\s(（]*(?:[a-dA-D][)）]|[a-dA-D][.、．])\s{0,}/, "")
    .trim();
  return STRUCTURAL_KEYS.test(t);
}
