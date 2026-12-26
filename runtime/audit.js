import { openDb, newId, nowIso } from "./db.js";

export function recordVersion({ entityType, entityId, sessionId, before, after, changedBy, reason }) {
  const db = openDb();
  db.prepare(`
    INSERT INTO versions(id, entity_type, entity_id, session_id, before_json, after_json, changed_by, reason, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newId("ver"),
    entityType,
    entityId,
    sessionId || null,
    JSON.stringify(before),
    after == null ? null : JSON.stringify(after),
    changedBy,
    reason || null,
    nowIso()
  );
}
