import { openDb, nowIso, newId } from "./db.js";

export function startJob(kind, { sessionId = null, stage = "queued", stageLabel = "排队中" } = {}) {
  const db = openDb();
  const id = newId("job");
  const t = nowIso();
  db.prepare(`
    INSERT INTO jobs(id, kind, session_id, status, stage, stage_label, started_at, updated_at)
    VALUES(?, ?, ?, 'running', ?, ?, ?, ?)
  `).run(id, kind, sessionId, stage, stageLabel, t, t);
  return getJob(id);
}

export function updateJob(id, stage, stageLabel = null) {
  if (!id) return null;
  const db = openDb();
  db.prepare("UPDATE jobs SET stage = ?, stage_label = ?, updated_at = ? WHERE id = ?")
    .run(stage, stageLabel || stage, nowIso(), id);
  return getJob(id);
}

export function finishJob(id, { ok = true, error = null, result = null } = {}) {
  if (!id) return null;
  const db = openDb();
  const t = nowIso();
  db.prepare(
    "UPDATE jobs SET status = ?, error = ?, result_json = ?, stage = ?, stage_label = ?, updated_at = ?, finished_at = ? WHERE id = ?"
  ).run(
    ok ? "done" : "failed",
    error,
    result ? JSON.stringify(result) : null,
    ok ? "done" : "failed",
    ok ? "完成" : "失败",
    t, t, id
  );
  return getJob(id);
}

export function getJob(id) {
  const row = openDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) return null;
  let result = null;
  try { result = row.result_json ? JSON.parse(row.result_json) : null; } catch {}
  const { result_json, ...rest } = row;
  return { ...rest, result };
}

export function getActiveJob({ kind = null, sessionId = null } = {}) {
  const db = openDb();
  const where = ["status = 'running'"];
  const params = [];
  if (kind) { where.push("kind = ?"); params.push(kind); }
  if (sessionId) { where.push("session_id = ?"); params.push(sessionId); }
  const row = db.prepare("SELECT id FROM jobs WHERE " + where.join(" AND ") + " ORDER BY started_at DESC LIMIT 1").get(...params);
  return row ? getJob(row.id) : null;
}

export function listRunningJobs() {
  return openDb().prepare("SELECT id FROM jobs WHERE status = 'running' ORDER BY started_at DESC").all().map((r) => getJob(r.id));
}

export function listRecentJobs({ kind = null, limit = 20 } = {}) {
  const db = openDb();
  const rows = kind
    ? db.prepare("SELECT id FROM jobs WHERE kind = ? ORDER BY started_at DESC LIMIT ?").all(kind, limit)
    : db.prepare("SELECT id FROM jobs ORDER BY started_at DESC LIMIT ?").all(limit);
  return rows.map((r) => getJob(r.id));
}

export function recoverInterruptedJobs() {
  const db = openDb();
  const rows = db.prepare("SELECT * FROM jobs WHERE status = 'running'").all();
  for (const row of rows) {
    finishJob(row.id, { ok: false, error: "服务重启，任务中断，请重试" });
    if (row.session_id) {
      const s = db.prepare("SELECT id, in_rollup, current_analysis_id, status FROM sessions WHERE id = ?").get(row.session_id);
      if (s && s.status === "analyzing") {
        const nextStatus = Number(s.in_rollup) === 1 ? "committed" : "failed";
        db.prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?").run(nextStatus, nowIso(), s.id);
      }
    }
  }
  return rows.length;
}
