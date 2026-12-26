const STOP_CHARS = new Set(
  ("的了是在我你他她它这那就都和与及或也有没不无要会能可对把被给让从到上下里中说得时候什么怎因为所但如果还已经以个些们自己现以后之前呢吗吧啊呀嘛很太更最"
    + "一二三四五六七八九十百千万亿年月日天次件条项种样外左右再又才只却并且而者于是因此虽然往很更最还又也都很更就都也还再才只却"
    + "他她它我你这那哪谁什怎几多少每各另某该此其之乎者也矣焉哉吧嘛呢啊呀哦噢哈嘿喂嗯呃").split("")
);

const NEG_MARKERS = [
  "没有", "没做", "没定", "没写", "没给", "没被", "没成", "没有做", "未", "尚未", "不是", "不用", "不需要", "没人", "无法",
  "缺", "缺失", "缺少", "停", "停止", "取消", "失败", "否认", "不存在", "没", "不", "无",
];
const POS_MARKERS = [
  "已经", "已", "有", "做了", "定了", "完成", "开始", "上线", "达成", "通过", "确认", "同意", "拍了", "拍板", "存在", "能",
];

const TIMECODE_RE = /\d{1,2}:\d{2}(?::\d{2})?/g;

export function normalizeText(s) {
  return String(s ?? "")
    .replace(TIMECODE_RE, " ")
    .toLowerCase()
    .replace(/[*_`~>#\[\]()（）「」『』“”"'《》【】]/g, " ")
    .replace(/[^\u4e00-\u9fff\u3040-\u30ffa-z0-9]+/g, "")
    .trim();
}

export function charBigrams(s) {
  const t = normalizeText(s);
  const out = [];
  for (let i = 0; i + 1 < t.length; i++) out.push(t.slice(i, i + 2));
  return out;
}

function bigramBag(s) {
  const m = new Map();
  for (const g of charBigrams(s)) m.set(g, (m.get(g) || 0) + 1);
  return m;
}

export function similarity(a, b) {
  const ta = normalizeText(a);
  const tb = normalizeText(b);
  if (!ta || !tb) return 0;
  if (ta === tb) return 1;
  const A = bigramBag(ta);
  const B = bigramBag(tb);
  let inter = 0;
  let sizeA = 0;
  let sizeB = 0;
  for (const [g, c] of A) {
    sizeA += c;
    if (B.has(g)) inter += Math.min(c, B.get(g));
  }
  for (const c of B.values()) sizeB += c;
  let dice = sizeA + sizeB ? (2 * inter) / (sizeA + sizeB) : 0;
  if (ta.includes(tb) || tb.includes(ta)) dice = Math.max(dice, 0.8);
  if (ta.length < 6 && tb.length < 6) dice *= 0.6;
  return Math.round(dice * 10000) / 10000;
}

const NUM_RE = /(\d+(?:\.\d+)?)\s*(%|％|亿|万|千|百|元|块|块钱|人|个|位|条|项|件|次|家|款|场|天|小时|分钟|秒|月|日|号|周|季度|年)/g;
const SCALE = { 亿: 1e8, 万: 1e4, 千: 1e3, 百: 1e2 };

export function extractNumbers(s) {
  const text = String(s ?? "").replace(TIMECODE_RE, " ");
  const out = [];
  for (const m of text.matchAll(NUM_RE)) {
    const rawNum = Number(m[1]);
    const u = m[2];
    let kind = "other";
    let unit = u;
    let value = rawNum;
    if (u === "%" || u === "％") { kind = "percent"; unit = "%"; }
    else if (SCALE[u]) { kind = "money"; unit = u; value = rawNum * SCALE[u]; }
    else if (u === "元" || u === "块" || u === "块钱") { kind = "money"; unit = u === "块钱" ? "块" : u; }
    else if (["月", "日", "号", "周", "季度", "年", "天", "小时", "分钟", "秒"].includes(u)) { kind = "time"; unit = u === "号" ? "日" : u; }
    else { kind = "count"; }
    out.push({ raw: m[0].replace(/\s+/g, ""), value, unit, kind });
  }
  return out;
}

function stripMarkers(text, markers) {
  let n = 0;
  let rest = text;
  for (const mk of markers.slice().sort((a, b) => b.length - a.length)) {
    const parts = rest.split(mk);
    if (parts.length > 1) { n += parts.length - 1; rest = parts.join(" "); }
  }
  return { n, rest };
}

export function polarity(s) {
  const text = String(s ?? "");
  const neg = stripMarkers(text, NEG_MARKERS);
  const pos = stripMarkers(neg.rest, POS_MARKERS);
  return { neg: neg.n, pos: pos.n, score: pos.n - neg.n };
}

function splitBlocks(text) {
  const out = [];
  let cur = "";
  for (const ch of text) {
    if (STOP_CHARS.has(ch)) {
      if (cur.length >= 2) out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.length >= 2) out.push(cur);
  return out;
}

export function keyphrases(texts, opts = {}) {
  const top = opts.top ?? 12;
  const minLen = opts.minLen ?? 2;
  const maxLen = opts.maxLen ?? 4;
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => normalizeText(t)).filter(Boolean);
  if (!list.length) return [];
  const stop = new Set((opts.stop || []).map((s) => normalizeText(s)).filter(Boolean));
  const df = new Map();
  for (const t of list) {
    const seen = new Set();

    for (const m of t.matchAll(/[a-z0-9]+|[\u4e00-\u9fff\u3040-\u30ff]+/g)) {
      const run = m[0];
      if (/^[a-z0-9]/.test(run)) {
        if (run.length >= 3 && run.length <= 16 && !/^\d+$/.test(run)) seen.add(run);
        continue;
      }
      for (const block of splitBlocks(run)) {
        for (let len = minLen; len <= Math.min(maxLen, block.length); len++) {
          for (let i = 0; i + len <= block.length; i++) {
            const sub = block.slice(i, i + len);
            if (/^\d+$/.test(sub)) continue;
            seen.add(sub);
          }
        }
      }
    }
    for (const sub of seen) df.set(sub, (df.get(sub) || 0) + 1);
  }
  const minCount = list.length === 1 ? 1 : 2;
  let cands = [...df.entries()]
    .filter(([phrase, c]) => c >= minCount && !stop.has(phrase) && ![...stop].some((s) => s.includes(phrase) && phrase.length < s.length))
    .map(([phrase, count]) => ({ phrase, count, score: Math.round(count * (1 + 0.3 * (phrase.length - 2)) * 100) / 100 }))
    .sort((a, b) => b.score - a.score || b.phrase.length - a.phrase.length || a.phrase.localeCompare(b.phrase));

  const picked = [];
  for (const c of cands) {
    if (picked.length >= top) break;
    const redundant = picked.some((p) =>
      (p.phrase.includes(c.phrase) && c.count <= p.count) || (c.phrase.includes(p.phrase) && c.count <= p.count));
    if (redundant) continue;
    picked.push(c);
  }
  return picked;
}

function unigramDice(a, b) {
  const ta = normalizeText(a);
  const tb = normalizeText(b);
  if (!ta || !tb) return 0;
  const A = new Set(ta);
  const B = new Set(tb);
  let inter = 0;
  for (const c of A) if (B.has(c)) inter++;
  return (2 * inter) / (A.size + B.size);
}

function sharedKeyphrases(a, b) {
  const ka = keyphrases([a], { top: 8 }).map((k) => k.phrase);
  const kb = new Set(keyphrases([b], { top: 8 }).map((k) => k.phrase));
  return ka.filter((k) => kb.has(k) && k.length >= 2);
}

import { isStructuralLabel } from "../public/js/analysisText.js";
export { isStructuralLabel };

export function compareItems(a, b, opts = {}) {
  const minConflictSimilarity = opts.minConflictSimilarity ?? 0.55;
  const ca = a?.content ?? "";
  const cb = b?.content ?? "";
  const sim = similarity(ca, cb);
  if (sim >= 0.9) return { similarity: sim, relation: "same", reason: "几乎是同一句" };
  const uni = unigramDice(ca, cb);
  const near = sim >= minConflictSimilarity || uni >= 0.5;

  if (near) {
    const na = extractNumbers(ca);
    const nb = extractNumbers(cb);
    for (const x of na) {
      for (const y of nb) {
        if (x.kind !== y.kind || x.unit !== y.unit) continue;
        if (Math.abs(x.value - y.value) > 1e-9) {
          return { similarity: sim, relation: "conflict_number", reason: x.raw + " ↔ " + y.raw };
        }
      }
    }
    const pa = polarity(ca);
    const pb = polarity(cb);
    const opposite = (pa.neg > 0 && pa.pos === 0 && pb.neg === 0 && pb.pos > 0)
      || (pb.neg > 0 && pb.pos === 0 && pa.neg === 0 && pa.pos > 0);
    if (opposite) {
      const shared = sharedKeyphrases(ca, cb);
      if (shared.length) {
        return { similarity: sim, relation: "conflict_polarity", reason: "一方否定、一方肯定（共享词：" + shared.slice(0, 3).join("、") + "）" };
      }
    }
  }

  if (sim < 0.3 && uni < 0.5) return { similarity: sim, relation: "unrelated", reason: "相似度低" };
  if (sim >= 0.7) return { similarity: sim, relation: "corroborated", reason: "措辞相近，需核对原始来源" };
  return { similarity: sim, relation: "related", reason: "话题相关" };
}

export function findRelatedPairs(items, opts = {}) {
  const threshold = opts.threshold ?? 0.5;
  const maxPairs = opts.maxPairs ?? 200;
  const sameSpeakerOnly = Boolean(opts.sameSpeakerOnly);
  const n = items.length;
  if (n < 2) return [];

  const meta = items.map((it) => {
    const norm = (isStructuralLabel(it.content) || isHeadingOnly(it.content) || isBoilerplateItem(it.content)) ? "" : normalizeText(it.content);
    return { norm, grams: [...new Set(charBigrams(it.content))], speaker: it.speaker || "", session: it.session_id || "" };
  });
  const df = new Map();
  for (const m of meta) for (const g of m.grams) df.set(g, (df.get(g) || 0) + 1);
  const maxDf = Math.max(20, Math.floor(n * 0.6));
  const index = new Map();
  meta.forEach((m, i) => {
    for (const g of m.grams) {
      if ((df.get(g) || 0) > maxDf) continue;
      if (!index.has(g)) index.set(g, []);
      index.get(g).push(i);
    }
  });

  const pairs = [];
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    const mi = meta[i];
    if (!mi.norm || mi.norm.length < 4) continue;
    const shared = new Map();
    for (const g of mi.grams) {
      const posting = index.get(g);
      if (!posting) continue;
      for (const j of posting) {
        if (j <= i) continue;
        shared.set(j, (shared.get(j) || 0) + 1);
      }
    }
    for (const [j, cnt] of shared) {
      const mj = meta[j];
      if (!mj.norm || mj.norm.length < 4) continue;
      if (mi.session && mj.session && mi.session === mj.session) continue;
      if (sameSpeakerOnly && (!mi.speaker || mi.speaker !== mj.speaker)) continue;
      const key = i * n + j;
      if (seen.has(key)) continue;

      const lower = (2 * cnt) / (mi.grams.length + mj.grams.length);
      if (lower < threshold * 0.25) continue;
      seen.add(key);
      const cmp = compareItems(items[i], items[j], opts);
      if (cmp.relation === "unrelated") continue;
      const isConflict = String(cmp.relation).startsWith("conflict");
      if (cmp.similarity < threshold && !isConflict) continue;
      pairs.push({ a: i, b: j, similarity: cmp.similarity, relation: cmp.relation, reason: cmp.reason });
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity || x.a - x.a || x.b - y.b);
  return pairs.slice(0, maxPairs);
}

export function isHeadingOnly(text) {
  const withoutTimes = String(text ?? "")
    .replace(/[*_`]/g, "")
    .replace(/[（(][^（）()]{0,160}[）)]/g, "")
    .trim();
  if (!withoutTimes || withoutTimes.length > 40) return false;
  if (/[。！？!?；;]/.test(withoutTimes)) return false;
  return /[:：]\s*$/.test(withoutTimes);
}

function isBoilerplateItem(text) {
  const t = String(text ?? "").replace(/[*_`\s]/g, "");
  return /^(?:无|没有|暂无)新增/.test(t) && t.length <= 60;
}

export function findTopicPairs(items, opts = {}) {
  const threshold = opts.threshold ?? 0.12;
  const maxPairs = opts.maxPairs ?? 16;
  const n = items.length;
  if (n < 2) return [];
  const prepared = items.map((it) => {
    const raw = it?.content ?? "";
    if (isStructuralLabel(raw) || isHeadingOnly(raw) || isBoilerplateItem(raw)) return null;
    if (normalizeText(raw).length < 8) return null;
    return { session: it.session_id || "", grams: [...new Set(charBigrams(raw))] };
  });
  let active = 0;
  const df = new Map();
  for (const m of prepared) {
    if (!m) continue;
    active++;
    for (const g of m.grams) df.set(g, (df.get(g) || 0) + 1);
  }
  if (active < 2) return [];
  const vecs = prepared.map((m) => {
    if (!m) return null;
    const arr = [];
    let norm = 0;
    for (const g of m.grams) {
      const d = df.get(g) || 0;
      if (d === active) continue;
      const w = Math.log((active + 1) / (d + 1)) + 1;
      arr.push([g, w]);
      norm += w * w;
    }
    return { session: m.session, arr, norm: Math.sqrt(norm) || 1 };
  });
  const postings = new Map();
  vecs.forEach((v, i) => { if (v) for (const [g] of v.arr) { if (!postings.has(g)) postings.set(g, []); postings.get(g).push(i); } });
  const out = [];
  for (let i = 0; i < n; i++) {
    const vi = vecs[i];
    if (!vi) continue;
    const acc = new Map();
    for (const [g, w] of vi.arr) {
      const ps = postings.get(g) || [];
      for (const j of ps) {
        if (j <= i) continue;
        const vj = vecs[j];
        if (!vj || (vi.session && vi.session === vj.session)) continue;
        acc.set(j, (acc.get(j) || 0) + w * w);
      }
    }
    for (const [j, dot] of acc) {
      const score = dot / (vi.norm * vecs[j].norm);
      if (score >= threshold) out.push({ a: i, b: j, similarity: Math.round(score * 10000) / 10000, relation: "related", reason: "话题相近（字组词频比对，未判方向）", topic: true });
    }
  }
  out.sort((x, y) => y.similarity - x.similarity || x.a - y.a || x.b - y.b);
  return out.slice(0, maxPairs);
}
