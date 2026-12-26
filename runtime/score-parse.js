import { FIXED_SCORE_DIMENSIONS } from "./dimensions.js";
import { parseStrengthsAndImprovementsDetailed } from "./parse-facts.js";
import {resolveReferences} from "./time-reference.js";

export function splitMdRow(line) {
  const t = line.trim();
  if (!t.startsWith("|")) return null;
  const inner = t.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((c) => c.trim().replace(/^\*\*|\*\*$/g, ""));
}

export function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.replace(/\s/g, "")));
}

export function scoreNumber(cell) {
  const m = String(cell || "").trim().match(/^([1-5](?:\.\d+)?)$/);
  return m ? Number(m[1]) : null;
}

export function parseScoreList(contentMd) {
  const out = [];
  const seen = new Set();
  let inFence = false;
  for (const raw of String(contentMd || "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = raw.match(/^\s*(?:[-*+•]|\d+[.、)])\s+(.+?)\s*$/);
    if (!m) continue;
    let body = m[1].trim();
    const bold = body.match(/^(?:\*\*|__)(.+?)(?:\*\*|__)\s*$/);
    if (bold) body = bold[1].trim();
    const sm = body.match(/^(?:\*\*|__)?\s*(.+?)\s*[：:]\s*(?:\*\*|__)?\s*([1-5](?:\.\d+)?)\s*(?:\*\*|__)?\s*分\s*(?:\*\*|__)?\s*[。.]?\s*$/);
    if (!sm) continue;
    let dimension = sm[1].replace(/\*\*|__/g, "").trim();
    dimension = dimension.replace(/^(?:\d+|[一二三四五六七八九十]+)\s*[、.．)）]\s*/, "").trim();
    if (!dimension) continue;
    if (/总分|合计|平均|评分标准/.test(dimension)) continue;

    if (/^\d/.test(dimension)) continue;
    const key = dimension.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dimension, score: Number(sm[2]), rationale: null });
  }
  return out;
}

export function withScoreReasons(rows, md) {
  if (!md || rows.every(r => r.rationale)) return rows;
  const { strengths, improvements } = parseStrengthsAndImprovementsDetailed(md);
  return rows.map(row => {
    if (row.rationale) return row;
    const lines = [];
    for (const [label, items] of [["做得好", strengths], ["待改进", improvements]]) {
      const contents = items.filter(it => it.dimension === row.dimension).map(it => it.content);
      if (contents.length) lines.push(label + " · " + contents.join(" "));
    }
    return lines.length ? { ...row, rationale: lines.join("\n") } : row;
  });
}

export function parseScoreHeadings(contentMd) {
  const out = [];
  const seen = new Set();
  let inFence = false;
  for (const raw of String(contentMd || "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = raw.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (!h) continue;
    let text = h[1].replace(/[*_`]/g, "").trim();
    text = text.replace(/^(?:\d+|[一二三四五六七八九十]+)\s*[、.．)）]\s{0,}/, "").trim();
    const m = text.match(/^(.+?)\s*(?:[—–-]|[（(：:])\s*(\d(?:\.\d+)?)\s*(?:\/\s*5\s*)?分?\s*[）)]?\s*$/)
      || text.match(/^(.+?)\s*[（(]\s*(\d(?:\.\d+)?)\s*(?:\/\s*5\s*)?分?\s*[）)]\s*$/);
    if (!m) continue;
    const dimension = m[1].replace(/[*_`]/g, "").trim();
    const score = Number(m[2]);
    if (!dimension || !Number.isFinite(score) || score < 1 || score > 5) continue;
    if (/总分|合计|平均|评分标准|档位/.test(dimension)) continue;
    if (/^\d/.test(dimension)) continue;
    const key = dimension.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dimension, score, rationale: null });
  }
  return out;
}

export function parseScoreTable(contentMd) {
  const lines = String(contentMd || "").split(/\n/);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const header = splitMdRow(lines[i]);
    if (!header || header.length < 2) continue;
    const next = splitMdRow(lines[i + 1] || "");
    if (!next || !isSeparatorRow(next)) continue;
    const dimIdx = header.findIndex((h) => h === "维度" || h === "维度名");
    const scoreIdx = header.findIndex((h) => h === "分数" || h === "分");
    if (dimIdx < 0 || scoreIdx < 0 || dimIdx === scoreIdx) continue;
    const lookIdx = header.findIndex((h) => h === "看什么" || h === "依据");
    for (let j = i + 2; j < lines.length; j++) {
      const cells = splitMdRow(lines[j]);
      if (!cells) break;
      if (isSeparatorRow(cells)) continue;
      const dimension = (cells[dimIdx] || "").trim();
      const score = scoreNumber(cells[scoreIdx]);
      if (!dimension || score == null) continue;
      if (dimension === "维度" || dimension === "分数") continue;
      const key = dimension.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const rationale = lookIdx >= 0 ? (cells[lookIdx] || null) : null;
      out.push({ dimension, score, rationale });
    }
  }

  if (!out.length) out.push(...parseScoreList(contentMd));
  if (!out.length) out.push(...parseScoreHeadings(contentMd));
  return withScoreReasons(out, contentMd);
}

export function parseV12Scores(md, segments=[]) {
  const lines=String(md||"").split(/\r?\n/);
  const start=lines.findIndex(line=>/^#{1,6}\s+(?:[一二三四五六七八九十\d]+[、.．]\s*)?对 访谈人 这场表现的评估\s*$/.test(line));
  if(start<0) return [];
  const level=lines[start].match(/^#+/)[0].length;
  const end=lines.findIndex((l,i)=>i>start&&new RegExp(`^#{1,${level}}\\s+`).test(l));
  const section=lines.slice(start,end<0?undefined:end).join("\n");
  const validStarts=new Set(segments.map(s=>s.seconds).filter(Number.isFinite));
  const selfStarts=new Set(segments.filter(s=>/^(?:访谈人|你|访谈者)(?:$|[（(])|[（(](?:访谈人|访谈者)[）)]$/i.test(String(s.speaker||""))).map(s=>s.seconds));
  return parseScoreTable(section).filter(r=>{
    if(!FIXED_SCORE_DIMENSIONS.includes(r.dimension)||!Number.isInteger(r.score)||r.score<1||r.score>5||!r.rationale||/证据不足|不可评估|无法评估|无法判断|未观察到|无法观察/.test(r.rationale))return false;
    const refs=resolveReferences("scores",{content:r.rationale},segments,{starts:validStarts});
    return !refs.invalid&&[...refs.seconds].some(t=>selfStarts.has(t));
  }).map(r=>({...r,rationale:r.rationale+"\n本场教练自查；录音定位不等于业务事实核实。"}));
}
