import { parseFactsAndJudgments } from "./parse-facts.js";
import { parseScoreTable } from "./score-parse.js";
import {parseTimepoints} from "../public/js/timecode.js";

const SELF_NAMES = ["访谈者", "访谈人"];
const GENERIC = new Set(["对方", "他", "她", "他们", "她们", "未标注说话人"]);

function cleanInline(text) {
  return String(text || "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normHeading(text) {
  return cleanInline(text).replace(/^(?:[一二三四五六七八九十]+|\d+)\s*[、.．:：)）]\s*/, "").trim();
}

function stripTrailingPunct(t) {
  return String(t || "").replace(/[。.：:；;，,、\s]+$/, "").trim();
}

const TIME_RE = /(?<![\d:])\d{1,3}:\d{2}(?::\d{2})?(?:\s*[–—~-]\s*\d{1,3}:\d{2}(?::\d{2})?)?(?![\d:])/g;

export function extractTimepoints(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || "").matchAll(TIME_RE)) {
    const t = m[0].replace(/\s+/g, "");
    if(!parseTimepoints(t))continue;
    if (!seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

export function detectLegacyFormat(md) {
  const text = String(md || "");
  const heads = text.split(/\r?\n/).filter((l) => /^\s{0,3}#{1,6}\s+/.test(l)).map((l) => normHeading(l.replace(/^\s{0,3}#{1,6}\s+/, "")));
  const has = (re) => heads.some((h) => re.test(h));
  if (has(/^业务事实/) && has(/表现的评估/)) return "structured_review";
  if (has(/先说结论|短卡片|问题收成四类|可直接执行|可以直接执行|接下来可以怎么做/)) return "gen_b";
  if (has(/^结论/) && has(/做得好/) && has(/做得不好/)) return "gen_c";
  if (has(/这份材料怎么读|职责与覆盖|BP 覆盖范围|工作是否饱和|尺子|如何验证/)) return "gen_a";
  return "unknown";
}

function classifyHeading(raw) {
  const t = normHeading(raw);
  if (!t) return "meta";
  if (/^(?:结论|先说结论|取优|摘要|总结)/.test(t)) return "conclusion";
  if (/^业务事实/.test(t)) return "canonical";
  if (/^人性洞察/.test(t)) return "canonical";
  if (/^(?:判断|对方的判断|业务判断)(?:\s|$|[：:])/.test(t)) return "canonical";
  if (/组织问题|人员问题|业务问题/.test(t)) return "issues";
  if (/需要关注的/.test(t)) return "focus";
  if (/当场答应|当场表态|你答应的|答应过什么/.test(t)) return "promise";
  if (/^(?:Action|行动|建议(?:你)?进一步(?:问|穿透)|接下来可以怎么做|可以(?:直接)?执行|可直接执行|下一步)/i.test(t)) return "action";
  if (/^待核|先别急着下定论|还得再核对|还没收成待核|被带过/.test(t)) return "pending";
  if (/做得不好|做得不够好|待提升/.test(t)) return "improvement";
  if (/做得好/.test(t)) return "strength";
  if (/做得怎么样|表现的评估|这场表现的评估/.test(t)) return "maxperf";
  if (/职责与覆盖|BP 覆盖范围|覆盖范围/.test(t)) return "role";
  if (/相关人员与组织共性|相关人/.test(t)) return "insights";
  if (/工作是否饱和|是否饱和/.test(t)) return "judgments";
  if (/优势与问题|优势与缺口|优势与待观察/.test(t)) return "insights";
  if (/尺子|HRD/.test(t)) return "judgments";
  if (/其他判断|原文支撑的其他维度|和第一次比|判断怎么变/.test(t)) return "judgments";
  if (/如何验证|怎么验证/.test(t)) return "action";
  if (/短卡片/.test(t)) return "cards";
  if (/问题收成四类|收成四类/.test(t)) return "issues";
  if (/这场沟通本身|适不适合/.test(t)) return "judgments";
  if (/这份材料怎么读|怎么读|维度和分数|审核改了|是谁、角色|场景/.test(t)) return "meta";
  return null;
}

const INTRO_START = /^(?:按|根据|本节|下面|以下|这里|这一节|先|问题收成|下表|除|和|与她|和他|人名|称呼|称谓|全部|只)/;
const INTRO_MARK = /本节|下表|下面|如下|归成|分成|收成|不是已验证|未验证|未核实|不归并|不擅自|按原文|交叉验证|几条|几类|读评价|口径|依据的四件/;

function isIntroParagraph(t) {
  return t.length < 280 && INTRO_START.test(t) && INTRO_MARK.test(t);
}

function actionKind(label, heading) {
  const t = String(label || "") + " " + String(heading || "");
  if (/先核|核实|验证|核对/.test(t)) return "verify";
  if (/拍板|决策|要定/.test(t)) return "decide";
  if (/推进|执行/.test(t)) return "advance";
  if (/追问|进一步问|建议问|怎么问/.test(t)) return "ask";
  return "other";
}

function looksLikePersonName(s) {
  const t = String(s || "").trim();
  if (!/^[\u4e00-\u9fff·]{2,5}$/.test(t)) return false;
  if (/管理|会议|启动|评估|说明|记录|材料|说话人|原文|诊断|沟通|交接|述职|转正|年终|启动会/.test(t)) return false;
  return true;
}

function guessParticipants(title, preambleLines) {
  const out = [];
  const add = (name, aliases, source, line) => {
    if (!name || SELF_NAMES.includes(name)) return;
    if (out.some((p) => p.name === name)) {
      const p = out.find((x) => x.name === name);
      for (const a of aliases) if (!p.aliases.includes(a)) p.aliases.push(a);
      return;
    }
    out.push({ name, aliases: [...new Set(aliases)].filter((a) => a && a !== name && !SELF_NAMES.includes(a)), source, line });
  };

  const t = String(title || "");
  const LATIN = "[A-Za-zÀ-ÿ][A-Za-z0-9À-ÿ.'’\\-]*";
  const DELIM = "(?:^|[^\\u4e00-\\u9fff]|[和与及跟同对让把被给请找是的了在有])";
  const CN = "(?![和与及跟同对让把被给请找是的了在有])[\\u4e00-\\u9fff·]{2,4}";
  for (const m of t.matchAll(new RegExp("(" + LATIN + ")\\s*[（(]\\s*(" + CN + ")\\s*[）)]", "g"))) {
    add(m[2], [m[1]], "title", t);
  }
  for (const m of t.matchAll(new RegExp(DELIM + "(" + CN + ")\\s*[（(]\\s*(" + LATIN + ")", "g"))) {
    add(m[1], [m[2]], "title", t);
  }
  if (!out.length) {
    const head = t.replace(/[（(].*$/, "").replace(/(?:沟通诊断|诊断|沟通|转正述职|交接沟通|述职)\s*$/, "").trim();
    if (looksLikePersonName(head)) add(head, [], "title", t);
  }

  for (const line of preambleLines) {
    if (!/^(?:对话|谈话|沟通|会议|时间|场次)\s*[：:]/.test(line) && !/×/.test(line)) continue;
    for (const m of line.matchAll(new RegExp(DELIM + "(" + CN + ")\\s*[（(]\\s*(" + LATIN + ")", "g"))) {
      add(m[1], [m[2]], "preamble", line);
    }
  }
  return out;
}

export function parseLegacyDiagnosis(md, opts = {}) {
  const text = String(md || "");
  const lines = text.split(/\r?\n/);
  const counterpartyNames = (opts.counterpartyNames || []).filter(Boolean);
  const result = {
    format: detectLegacyFormat(text),
    title: "",
    preamble: [],
    participantsGuess: [],
    conclusion: "",
    sections: [],
    items: [],
    facts: [],
    judgments: [],
    insights: [],
    focus: [],
    promises: [],
    actions: [],
    pending: [],
    strengths: [],
    improvements: [],
    scores: [],
    warnings: [],
  };
  const buckets = {
    fact: result.facts, judgment: result.judgments, insight: result.insights, focus: result.focus,
    promise: result.promises, action: result.actions, pending: result.pending,
    strength: result.strengths, improvement: result.improvements,
  };
  const warnSet = new Set();
  const warn = (msg) => { if (!warnSet.has(msg)) { warnSet.add(msg); result.warnings.push(msg); } };

  let h1Idx = -1;
  for (let i = 0; i < Math.min(lines.length, 5); i++) {
    const m = lines[i].match(/^\s{0,3}#\s+(.+?)\s*$/);
    if (m) { result.title = cleanInline(m[1]); h1Idx = i; break; }
  }
  const preamble = [];
  for (let i = h1Idx + 1; i < lines.length && preamble.length < 10; i++) {
    const l = lines[i].trim();
    if (/^#{1,6}\s+/.test(l)) break;
    if (l) preamble.push(cleanInline(l.replace(/^[-*]\s+/, "")));
  }
  result.preamble = preamble;
  result.participantsGuess = guessParticipants(result.title, preamble);

  let section = null;
  let sub = null;
  let speakerRole = null;
  let speakerLabel = null;
  let pendingIssue = null;
  let cardCtx = null;
  let maxPerfMode = null;
  let conclusionBuf = [];
  let conclusionDone = false;
  let inFence = false;
  let hasCanonical = false;
  const contentfulSections = new Map();

  const headingPath = () => [section?.heading, sub].filter(Boolean).join(" > ");
  const perSectionCount = new Map();

  function emit(partial) {
    const bucket = partial.bucket;
    if (!buckets[bucket]) return null;
    const content = cleanInline(partial.content).slice(0, 2000);
    if (!content) { warn("丢弃了内容为空的条目（" + headingPath() + "）"); return null; }
    const key = headingPath();
    const n = (perSectionCount.get(key) || 0) + 1;
    perSectionCount.set(key, n);
    const role = partial.speakerRole !== undefined ? partial.speakerRole : speakerRole;
    const label = partial.speakerLabel !== undefined ? partial.speakerLabel : speakerLabel;
    let speaker = null;
    if (role === "counterparty" && counterpartyNames.length === 1) speaker = counterpartyNames[0];
    if (role === "max") speaker = "访谈人";
    const item = {
      bucket,
      sub: partial.sub !== undefined ? partial.sub : sub,
      title: partial.title ? stripTrailingPunct(cleanInline(partial.title)) : null,
      content,
      speakerRole: role || null,
      speakerLabel: label || null,
      speaker,
      kind: partial.kind || null,
      timepoints: extractTimepoints(partial.title ? partial.title + " " + content : content),
      source_ref: key + " #" + n,
      line: partial.line || 0,
      order: 0,
    };
    result.items.push(item);
    buckets[bucket].push(item);
    if (section) {
      contentfulSections.set(section.heading, true);
      section.emitted = (section.emitted || 0) + 1;
    }
    return item;
  }

  function splitTitle(textIn) {
    const t = String(textIn || "").trim();
    const m = t.match(/^(?:\*\*|__)([^*_]{1,90}?)(?:\*\*|__)\s*[。.：:]?\s*([\s\S]*)$/);
    if (!m) return { title: null, content: t };
    const lead = cleanInline(m[1]);
    const rest = m[2].trim();
    if (!rest) return { title: null, content: lead };
    return { title: lead, content: rest };
  }

  function roleFromLabel(t) {
    const m = String(t).match(/^(.+?)\s*说(?:的|了)/);
    if (!m) return null;
    const name = normHeading(m[1]);
    if (!name) return null;
    if (SELF_NAMES.includes(name) || name === "你" || /访谈人/i.test(name)) return { role: "max", label: "访谈人" };
    if (GENERIC.has(name)) return { role: "counterparty", label: null };
    return { role: "counterparty", label: name };
  }

  function handleSub(rawText, line) {
    const t = normHeading(rawText);
    if (!t || !section) return;
    const b = section.bucket;
    if (b === "canonical" || b === "meta" || b === "conclusion") { sub = t; return; }
    if (b === "role") {
      const sp = roleFromLabel(t);
      if (sp) { speakerRole = sp.role; speakerLabel = sp.label; }
      sub = t;
      return;
    }
    if (b === "maxperf") {
      if (/维度|分数|场景|评分标准|合计|档位/.test(t)) { section.skip = true; sub = t; return; }
      section.skip = false;
      if (/做得好/.test(t) && !/不好|不够/.test(t)) { section.itemBucket = "strength"; maxPerfMode = "strength"; }
      else if (/做得不好|做得不够好|不够好|待提升|问题/.test(t)) { section.itemBucket = "improvement"; maxPerfMode = "improvement"; }
      sub = t;
      return;
    }
    if (b === "focus") {
      section.itemBucket = /答应|表态|承诺/.test(t) ? "promise" : "focus";
      sub = t;
      return;
    }
    if (b === "promise") { section.itemBucket = "promise"; sub = t; return; }
    if (b === "issues") {
      const item = emit({ bucket: "judgment", sub: section.heading, title: t, content: t, line });
      pendingIssue = { item, filled: false, title: t };
      sub = null;
      return;
    }
    if (b === "cards") { cardCtx = null; sub = t; return; }
    sub = t;
  }

  function cardBucket(lead) {
    if (/是谁|角色|材料边界/.test(lead)) return "meta";
    if (/业务事实|能核对/.test(lead)) return "fact";
    if (/机制问题|看到的/.test(lead)) return "judgment";
    if (/个人状态|状态和诉求|诉求/.test(lead)) return "insight";
    if (/待核/.test(lead)) return "pending";
    return "judgment";
  }

  function emitItem(rawText, line, kindOfList) {
    if (!section) return;
    const b = section.bucket;
    if (b === "meta" || b === "canonical") return;
    if (b === "conclusion") {
      if (!conclusionDone) conclusionBuf.push(cleanInline(rawText));
      return;
    }
    const { title, content } = splitTitle(rawText);
    const full = cleanInline(rawText);

    if (b === "role") {
      emit({ bucket: "fact", title, content, speakerRole: "counterparty", line });
      return;
    }
    if (b === "judgments" || b === "insights") {
      if (kindOfList === "para" && !title && sub === null && !section.emitted && isIntroParagraph(full)) return;
      emit({ bucket: b === "judgments" ? "judgment" : "insight", title, content, line });
      return;
    }
    if (b === "focus") { emit({ bucket: section.itemBucket === "promise" ? "promise" : "focus", title, content, line }); return; }
    if (b === "promise") { emit({ bucket: "promise", title, content, line }); return; }
    if (b === "action") {
      emit({ bucket: "action", title, content, kind: actionKind(sub, section.heading), line });
      return;
    }
    if (b === "pending") { emit({ bucket: "pending", title, content, line }); return; }
    if (b === "strength") { emit({ bucket: "strength", title, content, line }); return; }
    if (b === "improvement") { emit({ bucket: "improvement", title, content, line }); return; }
    if (b === "maxperf") {
      if (section.skip) return;
      const ib = section.itemBucket;
      if (ib === "strength" || ib === "improvement") { emit({ bucket: ib, title, content, line }); return; }
      if (/^(?:做得好的地方|做得好|你做得好的)/.test(full)) { maxPerfMode = "strength"; emit({ bucket: "strength", title, content, line }); return; }
      if (/^(?:做得不够好的地方|做得不好的地方|做得不够好|做得不好|待提升)/.test(full)) { maxPerfMode = "improvement"; emit({ bucket: "improvement", title, content, line }); return; }
      if (/^判断[：:]/.test(full)) { emit({ bucket: "judgment", title, content, line }); return; }
      if (/^建议/.test(full)) { emit({ bucket: "action", title, content, kind: "other", line }); return; }
      if (maxPerfMode) { emit({ bucket: maxPerfMode, title, content, line }); return; }

      return;
    }
    if (b === "issues") {
      if (kindOfList === "para" && !title && sub === null && !section.emitted && isIntroParagraph(full)) return;
      const issueTitle = pendingIssue?.title || section.heading;
      if (/^例子[：:]/.test(content)) { emit({ bucket: "fact", sub: issueTitle, title, content: content.replace(/^例子[：:]\s*/, ""), speakerRole: "counterparty", line }); return; }
      if (/^含义[：:]/.test(content)) { emit({ bucket: "judgment", sub: issueTitle, title, content: content.replace(/^含义[：:]\s*/, ""), line }); return; }
      if (pendingIssue && !pendingIssue.filled && kindOfList === "para" && !title) {
        pendingIssue.item.content = cleanInline(pendingIssue.item.title + "。" + content).slice(0, 2000);
        pendingIssue.item.timepoints = extractTimepoints(pendingIssue.item.content);
        pendingIssue.filled = true;
        return;
      }
      emit({ bucket: "judgment", sub: issueTitle, title, content, line });
      return;
    }
    if (b === "cards") {
      if (kindOfList === "numbered") {
        const lead = title || full;
        const cb = cardBucket(lead);
        cardCtx = { title: lead, bucket: cb };
        if (!title) return;
        if (cb === "meta") return;
        emit({ bucket: cb, title, content, sub: null, speakerRole: cb === "fact" ? "counterparty" : null, line });
        if (cb === "pending") {
          for (const s of content.split(/[；;。]/)) {
            if (/答应|表态|承诺|当场说/.test(s)) emit({ bucket: "promise", sub: lead, content: s.trim(), line });
          }
        }
        return;
      }
      if (!cardCtx) { warn("短卡片下有未归类内容：" + full.slice(0, 24)); return; }
      if (cardCtx.bucket === "meta") return;
      emit({ bucket: cardCtx.bucket, sub: cardCtx.title, title, content, speakerRole: cardCtx.bucket === "fact" ? "counterparty" : null, line });
      if (cardCtx.bucket === "pending") {
        for (const s of content.split(/[；;。]/)) {
          if (/答应|表态|承诺|当场说/.test(s)) emit({ bucket: "promise", sub: cardCtx.title, content: s.trim(), line });
        }
      }
      return;
    }
    warn("未归类小节「" + section.heading + "」");
  }

  function emitTable(rows, startLine) {
    if (!section || ["meta", "canonical", "conclusion"].includes(section.bucket)) return;
    const cellsOf = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => cleanInline(c));
    const header = cellsOf(rows[0]);
    const idxPending = header.findIndex((h) => /尚未核实|待核|未核|需要核实|还没核/.test(h));
    const idxEvidence = header.findIndex((h) => /原文依据|依据|例子|事实/.test(h));
    for (let r = 1; r < rows.length; r++) {
      if (/^\s*\|?[\s:|-]+\|?\s*$/.test(rows[r])) continue;
      const cells = cellsOf(rows[r]);
      const first = cells[0] || "";
      if (!first) continue;
      const bucket = section.bucket === "role" ? "fact" : section.bucket === "insights" ? "insight" : "judgment";
      const rest = cells.slice(1).filter((c, i) => c && (i + 1) !== idxPending && (i + 1) !== idxEvidence);
      emit({
        bucket,
        sub: section.heading,
        title: first,
        content: rest.join("；") || first,
        speakerRole: bucket === "fact" ? "counterparty" : null,
        line: startLine + r,
      });
      if (idxEvidence > 0 && cells[idxEvidence]) {
        emit({ bucket: "fact", sub: first, content: cells[idxEvidence], speakerRole: "counterparty", line: startLine + r });
      }
      if (idxPending > 0 && cells[idxPending]) {
        emit({ bucket: "pending", sub: first, content: cells[idxPending], line: startLine + r });
      }
    }
  }

  function emitQuote(block, startLine) {
    if (!section || ["meta", "canonical", "conclusion"].includes(section.bucket)) return;
    const body = block.map((l) => cleanInline(l.replace(/^\s*>\s?/, ""))).join(" ").trim();
    if (!body) return;
    let role = null;
    let label = null;
    const attr = body.match(/——\s*([^\s，,。]{2,8})\s*$/);
    const lead = body.match(/^([^：:，。\s]{2,8})[：:]/);
    const who = attr ? attr[1] : lead ? lead[1] : null;
    if (who) {
      if (SELF_NAMES.includes(who) || /访谈人/i.test(who)) { role = "max"; label = "访谈人"; }
      else if (looksLikePersonName(who)) { role = "counterparty"; label = who; }
    }
    const content = body.replace(/——\s*[^\s，,。]{2,8}\s*$/, "").trim();
    const bucket = section.bucket === "role" ? "fact"
      : section.bucket === "insights" ? "insight"
      : section.bucket === "issues" || section.bucket === "judgments" ? "judgment"
      : section.bucket === "maxperf" ? "strength"
      : "fact";
    emit({ bucket, content, speakerRole: role || (bucket === "fact" ? "counterparty" : null), speakerLabel: label, line: startLine });
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, "");
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;

    const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const heading = normHeading(h[2]);
      if (level === 1) { section = null; sub = null; continue; }
      if (section && level > section.level) {
        result.sections.push({ heading, level, bucket: section.bucket, line: i + 1 });
        handleSub(h[2], i + 1);
        continue;
      }
      const bucket = classifyHeading(h[2]);
      if (bucket === "conclusion" && conclusionDone) {
        section = { bucket: "meta", heading, level, line: i + 1, itemBucket: null };
      } else {
        section = { bucket: bucket || "meta", heading, level, line: i + 1, itemBucket: null };
      }
      if (bucket === null) warn("未归类的小节标题：「" + heading + "」");
      if (bucket === "canonical") hasCanonical = true;
      if (bucket === "conclusion") { conclusionBuf = []; }
      result.sections.push({ heading, level, bucket: bucket || "unknown", line: i + 1 });
      sub = null;
      speakerRole = null;
      speakerLabel = null;
      pendingIssue = null;
      cardCtx = null;
      maxPerfMode = null;
      continue;
    }

    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) continue;
    if (!line.trim()) continue;

    if (/^\s*\|/.test(line)) {
      const rows = [];
      const start = i;
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      i--;
      emitTable(rows, start + 1);
      continue;
    }

    if (/^\s*>/.test(line)) {
      const block = [];
      const start = i;
      while (i < lines.length && /^\s*>/.test(lines[i])) { block.push(lines[i]); i++; }
      i--;
      emitQuote(block, start + 1);
      continue;
    }

    const b = line.match(/^\s{0,3}(?:\*\*|__)([^*_].*?)(?:\*\*|__)\s*[：:]?\s*$/);
    if (b) { handleSub(b[1], i + 1); continue; }

    const pl = line.match(/^\s*([^\s:：。；;，,]{1,14})[：:]\s*$/);
    if (pl) { handleSub(pl[1], i + 1); continue; }

    const li = line.match(/^\s{0,3}([-*+•]|\d+[.、)]|（\d+）)\s+(.+)$/);
    if (li) {
      const marker = li[1];
      const kindOfList = /^\d/.test(marker) || /^（\d+）$/.test(marker) ? "numbered" : "bullet";
      emitItem(li[2], i + 1, kindOfList);
      continue;
    }

    const buf = [];
    const start = i;
    while (i < lines.length) {
      const l = lines[i].replace(/\s+$/, "");
      if (!l.trim()) break;
      if (/^\s{0,3}#{1,6}\s+/.test(l) || /^\s*\|/.test(l) || /^\s*>/.test(l) || /^\s*(?:---|\*\*\*|___)\s*$/.test(l)) break;
      if (/^\s{0,3}(?:\*\*|__)([^*_].*?)(?:\*\*|__)\s*[：:]?\s*$/.test(l)) break;
      if (/^\s*([^\s:：。；;，,]{1,14})[：:]\s*$/.test(l)) break;
      if (/^\s{0,3}([-*+•]|\d+[.、)]|（\d+）)\s+/.test(l)) break;
      buf.push(l.trim());
      i++;
    }
    i--;
    if (buf.length) emitItem(buf.join(" "), start + 1, "para");
  }

  if (hasCanonical) {
    const canon = parseFactsAndJudgments(text);
    const canonSection = result.sections.find((s) => s.bucket === "canonical");
    const baseLine = canonSection ? canonSection.line : 0;
    for (const f of canon.facts) {
      const role = f.speaker === "访谈人" ? "max" : f.speaker ? "counterparty" : null;
      emit({ bucket: "fact", sub: f.subsection || null, content: f.content, speakerRole: role, speakerLabel: f.speaker || null, line: baseLine });
    }
    for (const j of canon.judgments) {
      const role = j.speaker === "访谈人" ? "max" : j.speaker ? "counterparty" : null;
      emit({ bucket: "judgment", sub: j.subsection || null, content: j.content, speakerRole: role, speakerLabel: j.speaker || null, line: baseLine });
    }
  }

  if (conclusionBuf.length) {
    result.conclusion = conclusionBuf.join(" ").slice(0, 1500);
    conclusionDone = true;
  }

  const scores = parseScoreTable(text);
  for (const sc of scores) {
    const re = new RegExp("\\*\\*" + sc.dimension.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&") + "\\s*[：:]\\s*" + String(sc.score).replace(".", "\\.") + "\\s*[。.]?\\s*\\*\\*\\s*([\\s\\S]{0,600}?)(?=\\n\\s*\\n|$)");
    const m = text.match(re);
    result.scores.push({ dimension: sc.dimension, score: sc.score, rationale: m ? cleanInline(m[1]).slice(0, 600) : sc.rationale || null });
  }

  result.items.sort((a, b) => a.line - b.line);
  result.items.forEach((it, idx) => { it.order = idx + 1; });
  for (const arr of Object.values(buckets)) arr.sort((a, b) => a.order - b.order);

  for (const s of result.sections) {
    if (s.bucket === "unknown" && contentfulSections.get(s.heading)) warn("有内容但未归类的小节：「" + s.heading + "」");
  }

  return result;
}
