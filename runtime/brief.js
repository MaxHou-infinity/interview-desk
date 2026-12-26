import { getParsedTranscript } from "./views.js";
import {findTimecodes,timecodeSeconds} from "../public/js/timecode.js";
import { isSelfLabel } from "./people.js";
import { FIXED_SCORE_DIMENSIONS } from "./dimensions.js";
import { conclusionSection } from "../public/js/analysisText.js";
import { briefQuestions } from "../public/js/interview.js";
import { openDb, nowIso } from "./db.js";
import { getPersonDetail } from "./analytics.js";

import { materialSnapshot, materialStatus } from "./analysis-materials.js";
import { getSessionCurrentAnalysis } from "./analysis-state.js";
import { parseStrengthsAndImprovementsDetailed,parsePendingReviewItemsDetailed } from "./parse-facts.js";
import { listInsightsFor } from "./insights.js";
import { questionScope } from "./clarification-proof.js";
import { availableEvidence } from "./review.js";
import { remindersFor } from "./brief-reminders.js";

function stripMd(s) {
  return String(s || "")
    .replace(/^[\s>*#\-]+/gm, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function excerpt(text, limit, firstOnly = false) {
  const pairs = { "“":"”", "「":"」", "（":"）", "(":")", "《":"》", "【":"】", "‘":"’" };
  const stack = [];
  let sentence = 0, clause = 0, comma = 0;
  for (let i = 0; i < text.length && i < limit; i++) {
    const c = text[i];
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack.at(-1)) stack.pop();
    if (stack.length) continue;
    if (/[。！？!?]/.test(c)) {
      sentence = i + 1;
      if (firstOnly && sentence >= 18) return text.slice(0, sentence);
    }
    if (/[；;]/.test(c)) clause = i;
    if (/[，,]/.test(c)) comma = i;
  }
  if (text.length <= limit) return text;
  if (sentence) return text.slice(0, sentence);
  const end = clause || comma;
  return end ? text.slice(0, end).trimEnd() + "…" : "";
}

export function conclusionSnippet(md, notes = []) {
  const section = conclusionSection(md);
  const body = section.found ? section.md.split("\n").slice(1).join("\n") : md.split(/\n#{1,6}\s/)[0];
  const text = body.split(/\r?\n/).map(stripMd).filter(Boolean).join(" ");

  const stop = notes.reduce((end, n) => {
    const i = n.phrase ? text.indexOf(n.phrase) : -1;
    return i < 0 ? end : Math.min(end, i);
  }, 240);

  const caution = notes.find(n => n.excerpt && n.phrase && text.indexOf(n.phrase) === stop && stop < 240);
  if (caution && !/[。？！]/.test(text.slice(0, stop))) return caution.excerpt.length <= 240 ? caution.excerpt : "";
  return excerpt(text, stop, true);
}

function scoreFocus(db,sessionId,current) {
  const rows=db.prepare("SELECT dimension,score,rationale,analysis_id FROM scores WHERE session_id=? AND (analysis_id=? OR analysis_id IS NULL)")
    .all(sessionId,current.id);

  const version=rows.some(r=>r.analysis_id===current.id) ? current.id : null;
  const scores=FIXED_SCORE_DIMENSIONS.flatMap(d=>{
    const matches=rows.filter(r=>r.analysis_id===version && r.dimension===d);
    return matches.length===1 && matches[0].score>=1 && matches[0].score<=5 ? matches : [];
  });
  if (!scores.length) return null;
  const focus={session_id:sessionId,scored:scores.length,score:null,dimensions:[],dimension:null,references:[],quote:""};
  if (scores.length!==FIXED_SCORE_DIMENSIONS.length) return focus;
  focus.score=Math.min(...scores.map(r=>r.score));
  const low=scores.filter(r=>r.score===focus.score);
  focus.dimensions=low.map(r=>r.dimension);
  if (low.length===scores.length) return focus;
  if (low.length===1) focus.dimension=low[0].dimension;

  const improvements=parseStrengthsAndImprovementsDetailed(current.content_md || "").improvements || [];
  const segments=getParsedTranscript(sessionId)?.segments || [];
  for (const row of low) {
    const hit=improvements.find(r=>r.dimension===row.dimension);
    const times=findTimecodes(hit?.content || row.rationale);
    for (const timecode of times) {
      const seconds=timecodeSeconds(timecode);
      const matches=segments.filter(s=>s.seconds===seconds && isSelfLabel(s.speaker));
      if (matches.length!==1) continue;
      const source=matches[0],reply=segments[segments.indexOf(source)+1];
      if (!reply?.speaker || isSelfLabel(reply.speaker)) continue;
      focus.references.push({dimension:row.dimension,segment:source.index,timecode:source.timecode,replySegment:reply.index});
      break;
    }
  }
  return focus;
}

function revisitPointers(db,sessions) {
  const material=materialSnapshot(db),seen=new Set(),rows=[];
  let valid=material.valid;

  const current=db.prepare(`SELECT a.id,a.content_md,
    EXISTS(SELECT 1 FROM clarifications c WHERE c.session_id=s.id) AS handled
    FROM sessions s LEFT JOIN analyses a ON a.id=s.current_analysis_id AND a.session_id=s.id
      AND a.status='committed' AND a.content_md IS NOT NULL
    WHERE s.id=? AND s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0`);
  for(let i=sessions.length-1;i>=0 && rows.length<3;i--){
    const {id:session_id,date,title}=sessions[i];
    if(seen.has(session_id))continue;
    seen.add(session_id);
    const report=current.get(session_id);
    if(!report)continue;
    const entry={session_id,date:date||null,title:title||"",pending:0,paused:0,missing:!report.id};
    if(entry.missing){
      if(report.handled)rows.push(entry);
      continue;
    }
    const stale=materialStatus(material,report.id).status==="stale";
    if(!report.handled){
      const qs=parsePendingReviewItemsDetailed(report.content_md);
      entry.pending=new Set(qs.map(q=>q.category+":"+q.content)).size;
      if(stale)entry.paused=entry.pending;
    }else{
      const {analysis,records,active}=questionScope(db,session_id,{currentOnly:true});
      if(!active||analysis?.id!==report.id)continue;
      for(const q of analysis.questions.values()){
        const r=records.get(q.key);
        if(r?.valid&&r.status==="dismissed")continue;
        if(r?.valid&&r.status==="clarified"&&(q.category!=="business"||
           (valid??=availableEvidence(db)).has(r.fact_id)))continue;
        entry.pending++;
        if(stale||r?.tagged||r?.held||r&&(r.status!=="open"||!r.sourced))entry.paused++;
      }
    }
    if(entry.pending)rows.push(entry);
  }
  return rows;
}

export function buildInterviewBrief(rawKey) {
  const db=openDb();
  if(db.isTransaction)return readBrief(rawKey);

  const stamp=db.prepare("PRAGMA data_version");
  for(let i=0;i<2;i++){
    const before=stamp.get().data_version;
    const result=readBrief(rawKey);
    if(before===stamp.get().data_version)return result;
  }
  throw Object.assign(new Error("访谈资料正在变化，请刷新简报。"),{code:"views_changed",statusCode:409});
}

function readBrief(rawKey) {
  const key = String(rawKey || "");
  const detail = getPersonDetail(key, { sandbox: false,briefOnly:true });
  const db = openDb();
  const group = detail.group || null;
  const person = detail.person || null;
  const ambiguous = detail.ambiguousIdentity;

  const sessions = [...(group?.sessions ?? detail.sessions.filter(s => Number(s.in_rollup) === 1 && !s.temporary_view))].sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  const last = sessions.length ? sessions[sessions.length - 1] : null;
  const report = last ? getSessionCurrentAnalysis(last.id) : null;
  const current = report && !materialStatus(materialSnapshot(db),report.id).scoresStale ? report : null;

  const notes = [];
  const verified = !ambiguous && last && group?.facts?.find(x=>x.session_id===last.id && x.attribution==="speaker" && x.speaker);
  const conclusion = verified ? stripMd(verified.content) : "";
  const directQuote = false;
  const focus=!ambiguous && last && current ? scoreFocus(db,last.id,current) : null;

  const outstanding = [];
  const myReminders=person&&sessions.length?remindersFor(db,person.id):[];
  for (const p of group?.promises || []) {
    if (!person || !p.ownerAssigned || p.ownerSelf || p.ownerId!==person.id || p.status!=="open") continue;
    outstanding.push({ type: "承诺", owner:p.owner || null, due:p.due || null, text: stripMd(p.content || ""), session_id: p.session_id || last?.id || null, date: p.date || null });
  }
  const outstandingTop = outstanding.sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") || String(b.date || "").localeCompare(String(a.date || ""))).slice(0, 3);

  const confirmed = [];
  const seenIds = new Set();
  for (const i of (detail.insights || []).filter((x) => x.status === "confirmed" && !x.unavailable_count && x.evidence_count>0)) {
    if (!seenIds.has(i.id)) { seenIds.add(i.id); confirmed.push({ ...i, scopeLabel: "员工" }); }
  }
  if (!ambiguous && person?.dept_l1) {
    const deptKey = person.dept_l1 + "/" + (person.dept_l2 || "-");
    for (const i of listInsightsFor("dept", deptKey).filter((x) => x.status === "confirmed" && !x.unavailable_count && x.evidence_count>0)) {
      if (!seenIds.has(i.id)) { seenIds.add(i.id); confirmed.push({ ...i, scopeLabel: "部门" }); }
    }
  }
  const confirmedTop = confirmed.slice(0, 2).map((x) => ({
    id: x.id, title: x.title, claim: x.claim, identified_sources:x.identified_sources, independent_sources:x.independent_sources, source_sessions: x.source_sessions,
    evidence_count: x.evidence_count, scopeLabel: x.scopeLabel, subject_key: x.subject_key,
  }));

  const revisit=ambiguous?[]:revisitPointers(db,sessions);
  return {
    ok: true,
    key,
    name: detail.person?.name || key,
    ambiguousIdentity:ambiguous, identityOptions:detail.identityOptions,
    person: person ? {
      id: person.id, name: person.name, employee_id: person.employee_id || null, dept_l1: person.dept_l1 || null, dept_l2: person.dept_l2 || null,
      roster_active: Number(person.roster_active) !== 0,
    } : null,
    generated_at: nowIso(),
    lastSession: last ? { id: last.id, date: last.date || null, title: last.title || null, score_version: current?.version || null } : null,
    conclusion,
    directQuote,
    sourceNotes: notes,
    focus,
    outstanding: outstandingTop,
    outstandingCount: outstanding.length,
    actionScopeVersion: 1,
    myReminders: myReminders.slice(0,3),
    myReminderCount: myReminders.length,
    confirmedInsights: confirmedTop,
    questions: ambiguous && !person ? [] : briefQuestions(key, outstandingTop, confirmedTop),
    questionVersion: 3,
    revisit,
    notes: ambiguous ? ["同名员工只显示按人员编号单独挂接的访谈。按姓名汇总的内容已隐藏。"] : [
      "员工承诺只列本人明确表达且已核实的事项。访谈者分数仅供自我复盘。",
      "已核实陈述仍需区分说话人的观点与客观事件。访谈者的问答仅在原场次回看。",
    ],
  };
}
