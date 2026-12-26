import { availableEvidence, parseBasedOn, effectiveInsightStatus, staleInsightJson } from "./review.js";
export { parseBasedOn };

import { openDb } from "./db.js";
import { getParsedTranscript, parsedTranscriptOf } from "./views.js";

import {parseTimepoints} from "../public/js/timecode.js";

export function transcriptSeconds(sessionId) {
  return duration(getParsedTranscript(sessionId)?.segments || []);
}

function duration(segs) {
  if (!segs.length) return null;
  let max = -1;
  for (const s of segs) if (Number.isFinite(s.seconds)) max = Math.max(max, s.seconds);
  if (max < 0) return null;
  const lastIndex = segs.findIndex((s) => s.seconds === max);
  const tail = segs.slice(Math.max(0, lastIndex)).reduce((n, s) => n + String(s.text || "").length, 0);
  return Math.max(max + 15, max + Math.ceil(tail / 4) + 10);
}

export function timepointIndex(parsed) {
  const segments=parsed?.segments || [];
  return {maxSeconds:duration(segments),starts:new Set(segments.map(s=>s.seconds).filter(Number.isFinite))};
}

export function batchValidation(rows) {
  const ids=new Set(rows.map(r=>r.session_id));
  const indexes=new Map();
  if(ids.size) {
    const q=openDb().prepare("SELECT id,original_text FROM sessions WHERE id IN (SELECT value FROM json_each(?))");
    for(const row of q.iterate(JSON.stringify([...ids]))) {
      indexes.set(row.id,timepointIndex(parsedTranscriptOf(row)));
    }
  }
  const absent=timepointIndex(null);
  return row=>validationFor(row.session_id,row,indexes.get(row.session_id) || absent);
}

export function validateTimepoint(sessionId, timepoint, index) {
  const seconds=parseTimepoints(timepoint);
  const {maxSeconds,starts}=index || timepointIndex(getParsedTranscript(sessionId));
  if (!seconds) return { ok: false, reason: "bad_timepoint", message: "时间码格式不正确，请核对每个位置", maxSeconds };
  if (!seconds.length) return { ok: false, reason: "no_timepoint", message: "没有时间点", maxSeconds };
  if (maxSeconds == null) return { ok: null, reason: "no_transcript_timecode", message: "文字稿没有可校验的时间点", maxSeconds: null };
  if (seconds.some((s) => !starts.has(s))) {
    return { ok: false, reason: "timepoint_out_of_range", message: "有时间码未命中发言起点，相邻原文只供查找", maxSeconds };
  }
  return { ok: true, reason: "ok", message: "时间码命中发言起点，仍需核对说话人和原意", maxSeconds };
}

export function validationFor(sessionId, item, index) {
  const v = validateTimepoint(sessionId, item?.timepoint, index);
  return {
    ok: v.ok,
    reason: v.reason,
    message: v.message,
    hasTimepoint: Boolean(String(item?.timepoint || "").trim()),
  };
}

export function qualityForSession(sessionId) {
  const db = openDb();
  const {facts,judgments}=qualityRows(db,sessionId).get(sessionId) || {facts:[],judgments:[]};
  return qualityStats(sessionId, facts, judgments, getParsedTranscript(sessionId));
}

function qualityRows(db,sessionId=null) {
  const rows=new Map();
  for(const table of ["facts","judgments"]) {
    const sql="SELECT t.session_id,t.timepoint"+(table==="judgments"?",t.based_on":"")+
      " FROM "+table+" t JOIN sessions s ON s.id=t.session_id "+
      "WHERE (t.in_rollup=1 OR t.draft_state='review') AND (t.draft_state IS NULL OR t.draft_state!='superseded') "+
      (sessionId===null?"AND s.archived_at IS NULL AND s.in_rollup=1":"AND s.id=?");
    for(const r of db.prepare(sql).iterate(...(sessionId===null?[]:[sessionId]))) {
      if(!rows.has(r.session_id))rows.set(r.session_id,{facts:[],judgments:[]});
      rows.get(r.session_id)[table].push(r);
    }
  }
  return rows;
}

function qualityStats(sessionId,facts,judgments,parsed) {
  const index=timepointIndex(parsed);
  let tpOk = 0, tpMissing = 0, tpOut = 0, tpUnknown = 0;
  for (const row of [...facts, ...judgments]) {
    const v = validateTimepoint(sessionId, row.timepoint, index);
    if (v.ok === true) tpOk++;
    else if (v.ok === false && (v.reason === "no_timepoint" || v.reason === "bad_timepoint")) tpMissing++;
    else if (v.ok === false) tpOut++;
    else tpUnknown++;
  }
  const linked = judgments.filter((j) => parseBasedOn(j.based_on).length > 0).length;
  const total = facts.length + judgments.length;
  return {
    session_id: sessionId,
    facts: facts.length,
    judgments: judgments.length,
    total,
    timepointOk: tpOk,
    timepointMissing: tpMissing,
    timepointOutOfRange: tpOut,
    timepointUnknown: tpUnknown,
    judgmentsWithBasis: linked,
    judgmentsTotal: judgments.length,
    judgmentsWithoutBasis: judgments.length - linked,
    coverage: total ? Math.round((tpOk / total) * 100) : 0,
  };
}

export function qualityGlobal() {
  const db = openDb();
  const bySession=qualityRows(db);
  const sessions=[];
  const rows=db.prepare(
    "SELECT id,title,date,original_text FROM sessions WHERE archived_at IS NULL AND in_rollup=1 ORDER BY date DESC,created_at DESC"
  );
  for(const r of rows.iterate()) {
    const {facts,judgments}=bySession.get(r.id) || {facts:[],judgments:[]};
    sessions.push({id:r.id,title:r.title,date:r.date,...qualityStats(r.id,facts,judgments,parsedTranscriptOf(r))});
  }
  const sum = (k) => sessions.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  return {
    scopeNote:"未归档并已纳入场次中的累计标记或待核条目，排除已被取代的条目。未限定当前稿，也未检查是否仍可累计。",
    metricsNote:"timepointOk 仅表示时间码命中发言起点。judgmentsWithBasis 只统计有引用标记的判断，含无效编号。可定位发言不等于核实事件，统计数量不能衡量结论的可信度。",
    sessions,
    totals: {
      total: sum("total"), timepointOk: sum("timepointOk"), timepointMissing: sum("timepointMissing"),
      timepointOutOfRange: sum("timepointOutOfRange"), timepointUnknown: sum("timepointUnknown"),
      judgmentsWithBasis: sum("judgmentsWithBasis"), judgmentsTotal: sum("judgmentsTotal"),
      coverage: sum("total") ? Math.round((sum("timepointOk") / sum("total")) * 100) : 0,
    },
  };
}

export function insightsReferencing(type, id) {
  const db = openDb();
  return db.prepare(`
    SELECT i.id, i.scope, i.subject_key, i.title, i.claim, ${effectiveInsightStatus} AS status
    FROM insight_evidence e JOIN insights i ON i.id = e.insight_id
    WHERE e.evidence_type = ? AND e.evidence_id = ?
    ORDER BY status = 'confirmed' DESC, i.updated_at DESC
  `).all(staleInsightJson(db),type,id);
}

const recordFields=`x.id,x.session_id,x.content,x.speaker,x.timepoint,x.source_ref,x.title,
  x.analysis_version,x.origin,x.in_rollup,x.updated_at,x.event_record,
  s.title AS session_title,s.date AS session_date`;

function projectRecord(type,row,valid,validate) {
  const {event_record,...safe}=row;
  let proofSubject=null;
  try { proofSubject=JSON.parse(event_record)?.subject || null; } catch {   }
  return {...safe,proofSubject,type,available:valid.has(row.id),validity:validate(row)};
}

export function getEvidenceRecord(type,id,valid=availableEvidence(openDb())) {
  const table=type==="fact"?"facts":type==="judgment"?"judgments":null;
  if(!table)return null;
  const row=openDb().prepare(`SELECT ${recordFields} FROM ${table} x LEFT JOIN sessions s ON s.id=x.session_id WHERE x.id=?`).get(id);
  return row ? projectRecord(type,row,valid,r=>validationFor(r.session_id,r)) : null;
}

export function evidenceLookup(refs,valid) {
  const db=openDb(),rows=[];
  for (const [type,table] of [["fact","facts"],["judgment","judgments"]]) {
    const ids=new Set(refs.filter(r=>r.evidence_type===type).map(r=>r.evidence_id));
    if(!ids.size)continue;
    const q=db.prepare(`SELECT ${recordFields} FROM ${table} x LEFT JOIN sessions s ON s.id=x.session_id
      WHERE x.id IN (SELECT value FROM json_each(?))`);
    for(const r of q.iterate(JSON.stringify([...ids]))) rows.push({...r,type});
  }
  const validate=batchValidation(rows);
  const records=new Map(rows.map(r=>[r.type+":"+r.id,projectRecord(r.type,r,valid,validate)]));
  return (type,id)=>records.get(type+":"+id);
}
