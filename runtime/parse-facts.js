import { FIXED_SCORE_DIMENSIONS } from "./dimensions.js";
import {scanTimeReferences} from "./time-reference.js";
import {parseTimepoints} from "../public/js/timecode.js";
import { actionDue, singleDeliverable, sameDeliverable, supportsPromise } from "./action-date.js";
import { isPendingScope, headingOf, isStructuralLabel, emptyReviewItem } from "../public/js/analysisText.js";

export function stripSpeakerNumbering(label) {
  let s = String(label || "").trim();
  s = s.replace(/^[（(]\s*(?:\d+|[一二三四五六七八九十]+)\s*[)）]\s*/, "");
  s = s.replace(/^(?:\d+|[一二三四五六七八九十]+)\s*[、.．:：)）]\s*/, "");
  return s.trim();
}

export function normalizeSpeakerLabel(text) {
  const t = String(text || "").replace(/[*_`]/g, "").trim();
  const m = t.match(/^(.+?)\s*说的\s*$/) || t.match(/^(.+?)\s*说了(?:\s|$|、|，|,)/);
  if (!m) return null;

  const raw = stripSpeakerNumbering(m[1].trim().replace(/\s+/g, " "));
  if (!raw) return null;
  if (raw === "你") return "访谈人";
  return raw;
}

export function parseFactsAndJudgments(contentMd) {
  const facts = [];
  const judgments = [];
  const questions = [];
  const lines = String(contentMd || "").split(/\r?\n/);

  const stripNum = (t) => t.replace(/^\s*(?:[一二三四五六七八九十]+|\d+)\s*[、.．:：)）]\s*/, "").trim();
  const headingRole = (text) => {
    const t = stripNum(text.replace(/[*_`]/g, ""));
    if (/^业务事实/.test(t)) return "facts";
    if (/^人性洞察/.test(t)) return "insight";
    if (/^(判断|对方的判断|业务判断)(?:\s|$|[：:])/.test(t)) return "judgments";
    return null;
  };

  const questionLabel = /^(?:可核实|待核实|需核实|建议核实|复访|待追问)(?:的)?问题\s*[一二三四五六七八九十0-9]*$/;
  const inlineKind = (text) => {
    const label = text.replace(/[*_`]/g, "").match(/^([^：:，。？！“”「」]{1,32})[：:]/)?.[1].trim();
    if (!label) return null;
    if (questionLabel.test(label)) return "question";
    if (/^(?:假设|推测|猜测|推断)/.test(label)) return "judgment";
    if (/^(?:事实|业务事实|陈述已发生的事|发生了什么)$/.test(label)) return "fact";
    if (/^(?:.{1,16}的|推测与|业务)?判断(?:[与和及、].+|[（(].+[）)])?$/.test(label)) return "judgment";
    return null;
  };
  const classifySub = (text, current) => {
    const t = text.replace(/[*_`]/g, "").trim();
    if (questionLabel.test(t.replace(/[：:]$/, ""))) return "question";
    if (/判断|假设|推测|猜测|推断/.test(t)) return "judgment";
    if (/发生|^事实/.test(t)) return "fact";
    if (/说的|说了/.test(t)) return "fact";
    return current === "question" ? "fact" : current;
  };

  let observation = null;
  let scope = null;
  let subKind = "fact";
  let subLabel = null;
  let currentSpeaker = null;
  let inFence = false, pendingDepth=0;

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;

    const header=headingOf(line);
    if(pendingDepth && (!header||header.level>pendingDepth))continue;
    pendingDepth=0;
    if(header&&isPendingScope(header.text)){
      pendingDepth=header.level;
      if(scope&&header.level<=scope.level)scope=null;
      observation=null;
      continue;
    }
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      observation = null;
      const level = h[1].length;
      const text = h[2];
      if (scope && level > scope.level) {
        const sp = normalizeSpeakerLabel(text);
        if (sp) currentSpeaker = sp;
        if (scope.role === "facts") {
          subKind = classifySub(text, subKind);
          subLabel = text.replace(/[*_`]/g, "").trim();
        } else if (scope.role === "judgments" || scope.role === "insight") {
          subLabel = text.replace(/[*_`]/g, "").trim();
        }
        continue;
      }
      scope = null;
      subKind = "fact";
      subLabel = null;
      currentSpeaker = null;
      const role = headingRole(text);
      if (role) scope = { role, level };
      continue;
    }

    const b = line.match(/^\s{0,3}(?:\*\*|__)([^*_].*?)(?:\*\*|__)\s*[：:]?\s*$/);
    if (b) {
      observation = null;
      if (scope) {
        const sp = normalizeSpeakerLabel(b[1]);
        if (sp) currentSpeaker = sp;
        if (scope.role === "facts") {
          subKind = classifySub(b[1], subKind);
          subLabel = b[1].trim();
        } else {
          subLabel = b[1].trim();
        }
      }
      continue;
    }

    if (!scope) continue;
    const m = line.match(/^\s*(?:[-*+•]|\d+[.、)])\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim().slice(0, 2000);
    if (!text) continue;
    const label = text.replace(/[*_`]/g, "").replace(/[：:]$/, "").trim();

    if (scope.role === "insight" && /^\s*\d+[.、)]/.test(line)
        && /^(?:\*\*|__)[^*_]+(?:\*\*|__)$/.test(text) && !extractTimepoints(text).length) {
      subLabel = label;
      observation = null;
      continue;
    }
    if (isStructuralLabel(text) || questionLabel.test(label)) {
      observation = null;
      subLabel = label;
      if (scope.role === "facts") subKind = classifySub(subLabel, subKind);
      continue;
    }
    const field = inlineKind(text);
    const kind = field || (questionLabel.test((subLabel || "").replace(/[：:]$/, "")) ? "question" : subKind);
    if (kind === "question") {
      const question = text.replace(/[*_`]/g, "");
      questions.push(field ? question.slice(question.search(/[：:]/) + 1).trim() : question);
    } else if (scope.role === "insight") {
      const hypothesis = /^(?:推测|假设|猜测|推断)/.test(label);
      const subsection = "人性洞察" + (subLabel ? " · " + subLabel : "");

      const context = hypothesis && observation ? " · 同组观察 " + observation : "";
      judgments.push({ content: text, subsection: subsection + context, origin: "insight", speaker: currentSpeaker });
      observation = /^观察/.test(label) ? extractTimepoints(text).join(" ") : null;
    } else if (scope.role === "judgments") {
      judgments.push({ content: text, subsection: subLabel, origin: "judgment_section", speaker: currentSpeaker });
    } else if (kind === "judgment") {
      judgments.push({ content: text, subsection: subLabel, origin: "facts_section", speaker: currentSpeaker });
    } else {
      facts.push({ content: text, subsection: subLabel, speaker: currentSpeaker });
    }
  }
  return { facts, judgments, questions };
}

export function parseStrengthsAndImprovements(contentMd) {
  const lines = String(contentMd || "").split(/\r?\n/);
  const strengths = [];
  const improvements = [];
  let mode = null;

  function stripMd(text) {
    return String(text || "").replace(/[*_`]/g, "").trim().replace(/[：:]+$/, "");
  }
  function isStrengthHeader(text) {
    const t = stripMd(text);
    return /做得好/.test(t) && !/做得不好/.test(t);
  }
  function isImproveHeader(text) {
    const t = stripMd(text);
    return /做得不好/.test(t) || /待提升/.test(t);
  }
  function isSectionBreak(line) {
    if (/^#{1,6}\s+/.test(line)) return true;
    const b = line.match(/^\s{0,3}(?:\*\*|__)([^*_].+?)(?:\*\*|__)\s*[：:]?\s*$/);
    if (!b) return false;
    const t = b[1].trim();
    if (isStrengthHeader(t) || isImproveHeader(t)) return false;
    if (/^(结论|业务事实|人性洞察|Action|待核|总分|总体判断|对 访谈人)/.test(t)) return true;
    if (/^\d+[.、]/.test(t) && !isStrengthHeader(t) && !isImproveHeader(t)) return true;
    return false;
  }

  for (const line of lines) {
    const hm = line.match(/^#{1,6}\s+(.*)$/);
    if (hm) {
      const text = hm[1].trim();
      if (isStrengthHeader(text)) { mode = "strength"; continue; }
      if (isImproveHeader(text)) { mode = "improve"; continue; }
      if (/做得好/.test(text) && /做得不好/.test(text)) { mode = null; continue; }
      mode = null;
      continue;
    }
    const bm = line.match(/^\s{0,3}(?:\*\*|__)([^*_].+?)(?:\*\*|__)\s*[：:]?\s*$/);
    if (bm) {
      const text = bm[1].trim();
      if (isStrengthHeader(text)) { mode = "strength"; continue; }
      if (isImproveHeader(text)) { mode = "improve"; continue; }
      if (mode && isSectionBreak(line)) { mode = null; continue; }
    } else if (mode && isSectionBreak(line)) {
      mode = null;
      continue;
    }

    if (!mode) continue;
    const m = line.match(/^\s*(?:[-*+•]|\d+[.、)])\s+(.+)$/);
    if (!m) continue;
    let text = m[1].trim();
    text = text.replace(/^\*\*([^*]+)\*\*[：:]?\s*/, "$1：").slice(0, 2000);
    if (!text) continue;
    if (mode === "strength") strengths.push(text);
    else improvements.push(text);
  }
  return { strengths, improvements };
}

export function classifyPendingLabel(text) {
  const t = String(text || "").replace(/[*_`]/g, "");
  if (/同一人|同一系统|不同写法|不同拼写|人名|身份|角色|称谓|名字/.test(t)) return "identity";
  if (/转写|专词|词句|口误|听不清|回听|音频|录音|措辞/.test(t)) return "transcript";
  return "business";
}

export function parsePendingReviewItemsDetailed(contentMd) {
  const lines = String(contentMd || "").split(/\r?\n/);
  const out = [];
  let inPending = false;
  let pendingLevel = 99;
  let category = "business";
  let fence = false;
  for (const line of lines) {
    if (/^\s{0,}(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const hm=headingOf(line);
    if(hm){
      const {level,text}=hm;
      if(isPendingScope(text)&&(!inPending||level<=pendingLevel)){
        inPending=true;pendingLevel=level;category=classifyPendingLabel(text);continue;
      }
      if (inPending && level <= pendingLevel) inPending = false;
      else if (inPending) category = classifyPendingLabel(text);
      continue;
    }
    if (!inPending) continue;
    const m = line.match(/^\s{0,}(?:[-*+•]|\d+[.、)])\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim();
    if (emptyReviewItem(text)) continue;
    const labelOnly = text.match(/^(?:\*\*|__)(.+?)(?:\*\*|__)\s{0,}[：:]\s{0,}$/);
    if (labelOnly) { category = classifyPendingLabel(labelOnly[1]); continue; }
    if (text.length <= 40 && /[：:]\s{0,}$/.test(text)) { category = classifyPendingLabel(text); continue; }
    out.push({ content: text.slice(0, 2000), category });
  }
  return out;
}

export function parsePendingReviewItems(contentMd) {
  return parsePendingReviewItemsDetailed(contentMd).filter((x) => x.category === "business").map((x) => x.content);
}

export function startSeconds(timepoint) {
  return parseTimepoints(timepoint)?.[0]??NaN;
}

export function extractTimepoints(text, starts = null) {
  return scanTimeReferences(text,starts).refs;
}

function actionKindFromLabel(label) {
  const t = String(label || "");
  if (/先核|核实|验证|核对/.test(t)) return "verify";
  if (/拍板|决策|要定|定下来/.test(t)) return "decide";
  if (/推进|执行|可以推进|可直接执行/.test(t)) return "advance";
  if (/追问|进一步问|建议问|怎么问/.test(t)) return "ask";
  return "other";
}

function notAgreed(text) {
  const lead = text.replace(/^期限\s*\d{4}-\d\d-\d\d\s*[：:]?\s*/, "").trim();
  if (/^(?:尚未|未|没有)约定(?:日期|时间|期限)/.test(lead)) return false;
  return /^(?:无|暂无|没有|无明确承诺)[。！.]?$/.test(lead)
    || /^(?:无明确日期的)?(?:口头)?(?:打算|意向|设想|愿望|仅为建议|计划但未约定)/.test(lead)
    || /^(?:[\p{L}]{1,8}\s*)?(?:明确(?:表示)?|尚|暂|并|本次|本场|当场|会中)?(?:未曾?|没有|不曾|并非|无|不|不能|无法)(?:明确)?(?:作出|做出|作|做)?(?:承诺|约定|答应|保证|达成一致)/u.test(lead);
}

function sameAgreement(promise, recap) {
  const body = row => row.content.replace(/^期限\s*\d{4}-\d\d-\d\d\s*[：:]\s*/, "").replace(/\s/g, "");
  const a = body(promise), b = body(recap);
  if (a === b) return true;
  const actor = a.match(/^(.{1,16}?)(?:答应|承诺|约定)/)?.[1];
  if (!actor) return false;
  if (a.replace(/答应|承诺|约定/, "") === b) return true;
  const clock = /(?:上午|下午|晚上|早上|凌晨)[一二三四五六七八九十点半分\d:]+|中午/;
  const time = a.match(clock)?.[0];
  if (!time || b.match(clock)?.[0] !== time) return false;
  const recipient = a.match(/发给([\p{L}]+)/u)?.[1];
  const handoff = recipient && b.startsWith(recipient) && b.includes("接收" + actor);
  if (!b.startsWith(actor) && !handoff) return false;

  const parts = text => text.replaceAll(actor, " ").replaceAll(time, " ").split(/[^\p{L}]+/u);
  const size = handoff ? 4 : 6;
  const target = parts(b).join(" ");
  return parts(a).some(part => {
    for (let i = 0; i <= part.length - size; i++) {
      if (target.includes(part.slice(i, i + size))) return true;
    }
    return false;
  });
}

function linkRecaps(rows, sessionDate, starts) {
  if (!sessionDate || !starts?.size) return rows;
  const groups = new Map();
  for (const row of rows) {
    if (isNonObligationKind(row.kind) || row.kind !== "promise" && !/已(?:经)?(?:约定|承诺|答应)/.test(row.sub || "")) continue;
    const due = actionDue(row.content, sessionDate);
    const source=scanTimeReferences(row.content,new Set());
    const refs=parseTimepoints(source.labels.join(" "));
    if (!due || !refs?.length || refs.some(sec=>!starts.has(sec))) continue;
    refs.sort((a,b)=>a-b);
    const key = [due, ...refs].join("|");
    if (!groups.has(key)) groups.set(key, { promises: [], recaps: [] });
    const group = groups.get(key);
    (row.kind === "promise" ? group.promises : group.recaps).push(row);
  }
  const linked = new Set();
  for (const { promises, recaps } of groups.values()) {
    if (promises.length !== 1 || recaps.length !== 1) continue;
    const [promise] = promises, [recap] = recaps;
    if (!sameAgreement(promise, recap)) continue;
    promise.relatedAction = recap.content;
    linked.add(recap);
  }
  return rows.filter(row => !linked.has(row));
}

export function promiseHeading(text) {
  return /^(?:当场答应(?:过什么|的事(?:项)?)?|当场表态|你答应的|答应过什么|(?:当场|明确|已|双方|我的|本次)?承诺(?:事项|清单)?)(?:[（(][^）)]*[）)])?[：:]?$/.test(text);
}

export function parseFollowupPlan(contentMd, sessionDate, starts, {strict=false}={}) {
  const rows = [], excluded = [], headings = [];
  const clean = t => t.replace(/[*_`]/g, "").trim();
  function section(text, parent) {
    if (strict && /^(?:拒绝|明确拒绝|已否决|撤回)(?:事项|提议|方案)?/.test(text)) return {role:"rejected",sub:text};
    if (strict && /^(?:未承诺事项|未约定事项|待定事项|未达成(?:一致|约定)|尚未(?:决定|约定))/.test(text)) return {role:"unresolved",sub:text};
    if (strict && /^(?:条件性(?:方案|提议|行动)|有条件的提议|拟议事项)/.test(text)) return {role:"conditional",sub:text};
    if (notAgreed(text)) return { role: "excluded", sub: text };
    if (/^(?:Action|行动|建议(?:你)?进一步(?:问|穿透)|接下来可以怎么做|可以(?:直接)?执行|下一步)/i.test(text))
      return { role: "action", sub: null };
    if (promiseHeading(text))
      return { role: "promise", sub: text };
    return parent && { role: parent.role, sub: text };
  }

  const field = /^(?:触发依据|启动前提|拟改变的动作|可比较的指标|停止与回退条件|具体动作)(?:[（(][^）)]{0,100}[）)])?\s*[：:]/;
  let current = null, inFence = false, proposal = null,pendingDepth=0;
  for (const line of String(contentMd || "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { proposal = null; inFence = !inFence; continue; }
    if (inFence) continue;
    const h = headingOf(line);
    if(pendingDepth && (!h||h.level>pendingDepth))continue;
    pendingDepth=0;
    if(h&&isPendingScope(h.text)){
      pendingDepth=h.level;
      current=null;
      proposal=null;
      continue;
    }
    if (h) {
      proposal = null;
      while (headings.length && headings.at(-1).level >= h.level) headings.pop();
      current = section(h.text, headings.at(-1)?.value);
      headings.push({ level: h.level, value: current });
      continue;
    }
    const bold = line.match(/^\s{0,3}(?:\*\*|__)([^*_].*?)(?:\*\*|__)\s*[：:]?\s*$/);
    if (bold) {
      proposal = null;
      current = section(stripSpeakerNumbering(clean(bold[1])), headings.at(-1)?.value);
      continue;
    }
    const m = line.match(/^(\s*)([-*+•]|\d+[.、)])\s+(.+)$/);
    if (!current || !m) {
      if (line.trim()) proposal = null;
      continue;
    }
    const indent = m[1].replace(/\t/g,"    ").length;
    const content = clean(m[3]).slice(0, 2000);
    if (proposal && indent > proposal.indent && !/^\d/.test(m[2]) && field.test(content)) {
      proposal.row.content += "\n" + content;
      continue;
    }
    proposal = null;
    if (!content || /^(?:无|暂无|没有)[。！.]?$/.test(content)) continue;
    if (/^[^：:]{1,40}[：:]$/.test(content)) continue;
    const { role, sub } = current;
    if (role === "excluded" || (!strict && notAgreed(content)) || /^(?:观察|假设|推测|推断|猜测|(?:可核实|复访|待核实)问题)\s*[：:]/.test(content)) {
      excluded.push(content);
      continue;
    }
    const conditional = /(?:如果|假如|倘若|若(?:有|能|获|需|想|要|未|是|可以)|视情况|待.{1,16}(?:确认|批准|核实)后|等.{1,16}(?:确认|批准|核实)后|条件性(?:提议|方案))/.test(content);
    const suggestion = /^(?:期限\s*\d{4}-\d{2}-\d{2}[：:]?\s*)?(?:.{1,12}?)?(?:建议|可以考虑|拟议|打算|提议|计划但|希望|有意向|考虑)(?:.{1,})/.test(content);
    const refusal = /(?:明确(?:表示)?|当场|直接|当即)?(?:拒绝|否决|谢绝|不接受|不同意|驳回|收回|撤回|取消)(?:了|该|这个|此项|上述|这项|的)?(?:提议|方案|建议|请求|安排|说法|约定|承诺|权限|任务|要求|[“「])|(?:被|予以)(?:拒绝|否决)|(?:明确|当场)(?:表示)?(?:拒绝|否决|不接受|不同意)|(?:未接受|没有接受)并明确拒绝/.test(content)
      && !/是否拒绝|如果.{0,20}拒绝|担心.{0,15}拒绝|没有拒绝|未拒绝|并未拒绝/.test(content);
    const unresolved = notAgreed(content) || (!/(?:答应|承诺|共同约定)(?:[^。；]{0,8})(?:询问|问|核实|确认|核对)/.test(content) && /(?:尚未|仍未|暂未|还未|并未|未曾|没有|未明确|未)(?:答应|承诺|约定(?!时间|日期|期限)|确定|决定|同意|接受|达成一致)|(?:尚待|有待|待进一步)(?:确认|讨论|决定|同意)|未决|未定|尚无结论|目前无结论|暂无结论|没有结论|尚不明确|尚无明确(?:答复|决定)|只(?:是|做了?)提问|仅(?:为|是)提问|提出问题|(?:仅|只)(?:是|作)?询问|是否.{0,30}[？?]/.test(content));

    const kind = strict ? (refusal || role==="rejected" ? "rejected" : conditional || role==="conditional" ? "conditional" : unresolved || role==="unresolved" ? "unresolved" :
      role==="promise" && suggestion ? "other" : role==="promise" ? "promise" : actionKindFromLabel(sub))
      : role === "promise" ? "promise" : actionKindFromLabel(sub);
    const row = {kind, sub, content};
    rows.push(row);
    if (strict && role === "action" && kind === "other" && /建议|小试验/.test(content)) {
      row.proposal = true;
      if (/^\d/.test(m[2])) proposal = {row, indent};
    }
  }
  return { items: linkRecaps(rows, sessionDate, starts), excluded };
}

export function isNonObligationKind(kind) {
  return ["conditional","rejected","unresolved"].includes(kind);
}
export function effectiveActionKind(row, contentMd, parsedItems) {
  if (row?.kind!=="conditional" || row.human_edited || row.in_rollup || row.review_note ||
      row.origin!=="analysis" || !contentMd || !row.source_ref || !row.content) return row?.kind;
  const items=parsedItems || parseFollowupPlan(contentMd,undefined,undefined,{strict:true}).items;
  const matches=items.filter(a=>
    a.content===row.content && a.sub===row.source_ref);
  return matches.length===1 && ["rejected","unresolved"].includes(matches[0].kind) ? matches[0].kind : row.kind;
}

export function parseActionsAndPromises(contentMd, sessionDate, starts) {
  return parseFollowupPlan(contentMd, sessionDate, starts).items;
}

export function parseStrengthsAndImprovementsDetailed(contentMd) {
  const strengths = [];
  const improvements = [];
  let mode = null;
  let dimension = null;
  let inFence = false;
  const clean = (t) => String(t || "").replace(/[*_`]/g, "").trim();
  const stripNum = (t) => t.replace(/^\s*(?:[一二三四五六七八九十]+|\d+)\s*[、.．:：)）]\s{0,}/, "").trim();
  function setDimension(text) {
    const name = stripNum(clean(text)).replace(/[：:]$/, "").trim();
    if (!FIXED_SCORE_DIMENSIONS.includes(name)) return false;
    dimension = name;
    mode = null;
    return true;
  }
  const push = (bucket, content) => {
    const text = clean(content).slice(0, 2000);
    if (text) (bucket === "strength" ? strengths : improvements).push({ content: text, dimension });
  };
  for (const raw of String(contentMd || "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;

    const h = raw.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);

    const numbered = !h ? raw.match(/^\s*(?:\d+|[一二三四五六七八九十]+)\s*[、.．:：)）]\s*(.+?)\s*$/) : null;
    if (h || numbered) {
      const text = stripNum(clean(h ? h[2] : numbered[1]));
      if (setDimension(text)) continue;
      const dim = text.match(/^(.+?)\s*[—–-]\s*(\d(?:\.\d+)?)\s*(?:\/\s*5\s*)?分?$/)
        || text.match(/^(.+?)\s*[（(]\s*(\d(?:\.\d+)?)\s*(?:\/\s*5\s*)?分?\s*[）)]$/)
        || text.match(/^(.+?)\s*[：:]\s*(\d(?:\.\d+)?)\s*分$/);
      if (dim && !/总分|合计|平均|评分标准|档位/.test(dim[1])) { dimension = dim[1].trim(); mode = null; continue; }
      if (/做得好/.test(text) && !/做得不好/.test(text)) { mode = "strength"; continue; }
      if (/做得不好|待提升/.test(text)) { mode = "improve"; continue; }
      dimension = null;
      mode = null;
      continue;
    }

    const b = raw.match(/^\s{0,3}(?:\*\*|__)([^*_].*?)(?:\*\*|__)\s*[：:]?\s*$/);
    if (b) {
      const t = clean(b[1]);
      if (setDimension(t)) continue;
      if (/做得好/.test(t) && !/做得不好/.test(t)) { mode = "strength"; continue; }
      if (/做得不好|待提升/.test(t)) { mode = "improve"; continue; }
      mode = null;
      dimension = null;
      continue;
    }

    const m = raw.match(/^\s*(?:[-*+•]|\d+[.、)])\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim();
    if (setDimension(text)) continue;
    const lead = text.match(/^(?:\*\*|__)([^*_]{1,24}?)(?:(?:\*\*|__)\s*[：:]|[：:]\s*(?:\*\*|__))\s*([\s\S]+)$/);
    if (lead) {
      const label = clean(lead[1]);
      if (/做得好/.test(label) && !/做得不好/.test(label)) { push("strength", lead[2]); continue; }
      if (/做得不好|待提升/.test(label)) { push("improve", lead[2]); continue; }
    }
    if (!mode) continue;
    push(mode, text.replace(/^(?:\*\*|__)([^*_]+)(?:\*\*|__)\s*[：:]?\s{0,}/, "$1："));
  }
  return { strengths, improvements };
}

export function parsePriorConflicts(contentMd) {
  const lines = String(contentMd || "").split(/\r?\n/);
  const out = [];
  let inSection = false;
  let level = 99;
  let fence = false;
  for (const line of lines) {
    if (/^\s{0,}(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const hm = line.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      const text = hm[2].replace(/[*_`]/g, "").replace(/^(?:[一二三四五六七八九十]+|\d+)\s{0,}[、.．)）:：]\s{0,}/, "").trim();
      if (/^与前序累计的冲突/.test(text)) { inSection = true; level = hm[1].length; continue; }
      if (inSection && hm[1].length <= level) inSection = false;
      continue;
    }
    if (!inSection) continue;
    const m = line.match(/^\s{0,}(?:[-*+•]|\d+[.、)])\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim();
    const ref = text.match(/\[([fj]):([0-9a-f]{6,})\s*\]/i);
    if (!ref) continue;
    const head = text.slice(0, 60);
    const kind = /相反|矛盾|否定/.test(head) && !/数字对不上/.test(head) ? "polarity" : "number";
    const parts = text.split(/[｜|]/).map((s) => s.trim()).filter(Boolean);
    const strip = (s) => String(s || "").replace(/^\s{0,}\[[^\]]*\]\s{0,}/, "").replace(/^\s{0,}\[[^\]]*\]\s{0,}/, "").replace(/[*_`]/g, "").trim();
    const mine = strip(parts[0]);
    const prior = parts.length >= 3 ? strip(parts[1]) : "";
    const note = parts.length >= 3 ? strip(parts.slice(2).join("｜")) : strip(parts[parts.length - 1]);
    if (!mine) continue;
    out.push({ refType: ref[1].toLowerCase() === "j" ? "judgment" : "fact", ref: ref[2].toLowerCase(), kind, mine, prior, note });
  }
  return out;
}

export function transcriptWordingIssue(content, matched) {
  const text=String(content||"");
  const original=matched.map(s=>s.text).join("\n");
  if (!original) return null;
  const uncertain=/转写不清|听不清|疑似转写|原词待核|原文用词待核|可能是.{0,8}(?:词|写法)/;
  if (uncertain.test(text)) return "转写词句待回听；仅保留原词和来源，不作核实事件。";
  for (const m of text.matchAll(/[「“『`]([^」”』`\n]{2,80})[」”』`]/g)) {
    if (!original.includes(m[1])) return "引号内用词与所定位原文不一致；请逐字核对，不得静默规范化。";
  }

  const pairs=[["替票","贴票"]];
  for(const [a,b] of pairs) if ((original.includes(a)&&!original.includes(b)&&text.includes(b))||(original.includes(b)&&!original.includes(a)&&text.includes(a)))
    return "原文词与分析用词不同，可能涉及转写歧义；请保留原词并回听。";
  return null;
}

export function promiseScopeIssue(row,matched,segments=matched,sessionDate=null) {
  if(row.kind!=="promise") return null;
  if(!supportsPromise(row,matched,segments,sessionDate))
    return "承诺需定位当事人明确接受同一交付的原话；条件性提议或单方面建议不能作为已确认承诺。";
  return null;
}

export function promiseSourceConditional(content,matched) {
  const deliverable=singleDeliverable(content);
  if(!deliverable)return false;
  const sentences=matched.flatMap(s=>String(s.text).split(/[。！？!?；;]/)).filter(c=>sameDeliverable(deliverable,c));
  return sentences.length>0&&sentences.every(c=>/(?:如果|假如|倘若|若(?:有|能|获|需|想|要|未|是|可以)|视情况|待.{0,16}(?:确认|批准|核实)后|等.{0,16}(?:确认|批准|核实)后|考虑|试试看|不一定|没答应|未答应|不承诺|没有承诺)/.test(c));
}
