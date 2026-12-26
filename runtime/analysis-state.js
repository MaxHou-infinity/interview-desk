import { openDb } from "./db.js";
import { similarity } from "./textsim.js";

export function getSessionCurrentAnalysis(sessionId) {
  const db = openDb();
  const s = db.prepare("SELECT current_analysis_id FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return null;
  if (s.current_analysis_id) {
    const a = db.prepare("SELECT * FROM analyses WHERE id = ? AND session_id = ?").get(s.current_analysis_id, sessionId);
    if (a) return a;
  }
  return db.prepare(
    "SELECT * FROM analyses WHERE session_id = ? AND status = 'committed' AND content_md IS NOT NULL ORDER BY version DESC LIMIT 1"
  ).get(sessionId) || null;
}

export function analysisHeadersFor(sessions) {
  const headers=new Map(sessions.map(s=>[s.id,[]]));
  if(!sessions.length)return headers;
  const query=openDb().prepare(`
    SELECT id,version,session_id,status,prompt_version,created_at,duration_ms,model_resolved,
           content_md IS NOT NULL AS has_content
    FROM analyses WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY version DESC
  `);
  for (const a of query.iterate(JSON.stringify([...headers.keys()]))) headers.get(a.session_id).push(a);
  for(const s of sessions) {
    const rows=headers.get(s.id);
    const current=rows.find(x=>s.current_analysis_id && x.id===s.current_analysis_id)
      || rows.find(x=>x.status==="committed" && x.has_content);
    const report=rows.find(x=>x.status!=="failed" && x.has_content && x.prompt_version!=="legacy-import-undecided");
    const candidate=Number(s.temporary_view)!==1 && report?.status==="draft" && report.version>(current?.version ?? 0) ? report : null;
    headers.set(s.id,{current,candidate,latest:current || rows.find(x=>x.has_content)});
  }
  return headers;
}

export function getSessionCandidate(sessionId, session, knownCurrent) {
  const db = openDb();
  const s = session || db.prepare("SELECT temporary_view, current_analysis_id FROM sessions WHERE id = ?").get(sessionId);
  if (!s || Number(s.temporary_view) === 1) return null;
  const current = knownCurrent===undefined ? getSessionCurrentAnalysis(sessionId) : knownCurrent;
  const curVersion = current ? Number(current.version) : 0;
  const report=db.prepare(`
    SELECT * FROM analyses
    WHERE session_id = ? AND status != 'failed' AND content_md IS NOT NULL
      AND COALESCE(prompt_version, '') != 'legacy-import-undecided'
      AND version > ?
    ORDER BY version DESC LIMIT 1
  `).get(sessionId, curVersion);
  return report?.status==="draft" ? report : null;
}

export function listCandidateSessions() {
  const db = openDb();
  const rows = db.prepare(`
    SELECT s.id, s.title, s.date, s.current_analysis_id
    FROM sessions s
    WHERE s.archived_at IS NULL AND s.temporary_view = 0 AND EXISTS (
      SELECT 1 FROM analyses a
      WHERE a.session_id = s.id AND a.status = 'draft' AND a.content_md IS NOT NULL
        AND COALESCE(a.prompt_version, '') != 'legacy-import-undecided'
        AND a.version > COALESCE((
          SELECT MAX(a2.version) FROM analyses a2 WHERE a2.session_id = s.id AND a2.status = 'committed'
        ), 0)
    )
    ORDER BY s.date DESC, s.created_at DESC
  `).all();
  const headers=analysisHeadersFor(rows);
  return rows.filter(r=>headers.get(r.id).candidate).map(r=>{
    const {candidate}=headers.get(r.id);
    return {...r,candidate:candidate ? candidateBrief(candidate) : null};
  });
}

function candidateBrief(a) {
  return a ? { id: a.id, version: a.version, created_at: a.created_at, duration_ms: a.duration_ms, model_resolved: a.model_resolved } : null;
}

function rowsFor(db, table, sessionId, analysisId) {
  const sql = `SELECT * FROM ${table} WHERE session_id = ? AND analysis_id = ? ORDER BY created_at, id`;
  return db.prepare(sql).all(sessionId, analysisId);
}

function diffRows(oldRows, newRows) {
  const used = new Set();
  const pairs = [];
  const added = [];
  for (const n of newRows) {
    let best = null, bestScore = 0;
    for (const o of oldRows) {
      if (used.has(o.id)) continue;
      const s = similarity(o.content, n.content);
      if (s > bestScore) { bestScore = s; best = o; }
    }
    if (best && bestScore >= 0.56) {
      used.add(best.id);
      pairs.push({ before: best, after: n, similarity: bestScore, changed: bestScore < 0.93 });
    } else {
      added.push(n);
    }
  }
  const removed = oldRows.filter((o) => !used.has(o.id));
  const changed = pairs.filter((p) => p.changed);
  const same = pairs.filter((p) => !p.changed);
  const brief = (x) => ({
    id: x.id, content: x.content, speaker: x.speaker || null, timepoint: x.timepoint || null,
    kind: x.kind || null, status: x.status || null,
  });
  return {
    counts: { added: added.length, changed: changed.length, removed: removed.length, same: same.length, before: oldRows.length, after: newRows.length },
    added: added.slice(0, 30).map(brief),
    changed: changed.slice(0, 30).map((p) => ({ before: brief(p.before), after: brief(p.after), similarity: p.similarity })),
    removed: removed.slice(0, 30).map(brief),
    same: same.slice(0, 10).map((p) => brief(p.after)),
  };
}

export function computeCandidateDiff(sessionId, candidateId = null) {
  const db = openDb();
  const candidate = candidateId
    ? db.prepare("SELECT * FROM analyses WHERE id = ? AND session_id = ?").get(candidateId, sessionId)
    : getSessionCandidate(sessionId);
  if (!candidate) return null;
  const base = getSessionCurrentAnalysis(sessionId);
  const hasBase = Boolean(base && base.id !== candidate.id);
  const out = {
    hasBase,
    candidate: candidateBrief(candidate),
    base: hasBase ? { id: base.id, version: base.version, created_at: base.created_at } : null,
    counts: { facts: null, judgments: null, actions: null },
    changes: { facts: null, judgments: null, actions: null },
    note: hasBase ? "" : "当前版本没有可对照的结构化条目（旧稿只有文本），无法逐条对账；下面是候选版的抽取条数。",
  };
  for (const [kind, table] of [["facts", "facts"], ["judgments", "judgments"], ["actions", "actions"]]) {
    const newRows = rowsFor(db, table, sessionId, candidate.id);
    if (!hasBase) {
      out.counts[kind] = { added: newRows.length, changed: 0, removed: 0, same: 0, before: 0, after: newRows.length };
      out.changes[kind] = diffRows([], newRows);
    } else {
      const oldRows = rowsFor(db, table, sessionId, base.id).filter(x => x.in_rollup || x.draft_state === "review");
      const d = diffRows(oldRows, newRows);
      out.counts[kind] = d.counts;
      out.changes[kind] = d;
    }
  }
  return out;
}

export function candidateSummaryLine(diff) {
  if (!diff) return "";
  const c = diff.counts;
  return `事实 +${c.facts.added} 改 ${c.facts.changed} 删 ${c.facts.removed} · 判断 +${c.judgments.added} 改 ${c.judgments.changed} 删 ${c.judgments.removed} · 行动 +${c.actions.added} 改 ${c.actions.changed} 删 ${c.actions.removed}`;
}
