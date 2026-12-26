import {backupStamp,managedBackup,checkBackup} from "./backup-check.js";
import { projectAction } from "./action-state.js";

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { openDb, nowIso, schemaVersion } from "./db.js";
import { getConfig, ensureDataDirs } from "./config.js";
import { recordVersion } from "./audit.js";
import { recomputeRollups,rollupWrite } from "./views.js";
import {rosterPlan} from "./identity.js";
import { pauseInvalidDeadlines, reviewedRows } from "./review.js";
import { materialSnapshot, materialStatus } from "./analysis-materials.js";
import { getAgyStatus } from "./agy.js";
import {
  FIXED_SCORE_DIMENSIONS,
  SUGGESTED_SCORE_WEIGHTS,
  suggestedWeightsMeta,
  setScoreWeights,
  validateWeights,
  rollupScoring,
} from "./scoring.js";
import { readXlsx } from "./xlsx.js";

const UI = "本机界面";

export function updateSession(id, { title, date, note } = {}, changedBy = UI) {
  const db = openDb();
  const publication=rollupWrite(db);
  db.exec("BEGIN IMMEDIATE");
  try {

    const before = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    if (!before) { db.exec("ROLLBACK"); return { ok: false, error: "not_found" }; }
    const nextTitle = title === undefined ? before.title : String(title).trim();
    if (!nextTitle) { db.exec("ROLLBACK"); return { ok: false, error: "title_required", message: "标题不能为空" }; }
    const nextDate = date === undefined ? before.date : (date || null);
    const nextNote = note === undefined ? before.note : (note || null);
    db.prepare("UPDATE sessions SET title = ?, date = ?, note = ?, updated_at = ? WHERE id = ?")
      .run(nextTitle, nextDate, nextNote, nowIso(), id);
    const { original_text, ...after } = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    const paused=after.date===before.date ? 0 : pauseInvalidDeadlines(db,id);
    const notice=paused ? `日期已变，${paused} 条期限或关联记录需重新核对。` : "";
    recordVersion({
      entityType: "session", entityId: id, sessionId: id,
      before: { title: before.title, date: before.date, note: before.note },
      after: { title: after.title, date: after.date, note: after.note },
      changedBy, reason: "修改场次信息"+(notice ? "。"+notice : ""),
    });

    const noteOnly=before.title===after.title&&before.date===after.date&&publication?.current(2);
    if(!noteOnly)recomputeRollups();
    db.exec("COMMIT");
    publication?.committed();
    return { ok: true, session: after, note: noteOnly?"已保存场次备注。":"已保存场次信息，累计视图已重算。"+notice };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function archiveSession(id, changedBy = UI) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!s) return { ok: false, error: "not_found" };
  if (s.archived_at) return { ok: false, error: "already_archived" };
  db.prepare("UPDATE sessions SET archived_at = ?, updated_at = ? WHERE id = ?").run(nowIso(), nowIso(), id);
  recordVersion({
    entityType: "session", entityId: id, sessionId: id,
    before: { archived_at: null }, after: { archived_at: true },
    changedBy, reason: "移入回收站（可在回收站恢复）",
  });
  recomputeRollups();
  return { ok: true, note: "已移入回收站：不再出现在场次列表和累计视图里，可随时恢复。" };
}

export function restoreSession(id, changedBy = UI) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!s) return { ok: false, error: "not_found" };
  if (!s.archived_at) return { ok: false, error: "not_archived" };
  db.prepare("UPDATE sessions SET archived_at = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
  recordVersion({
    entityType: "session", entityId: id, sessionId: id,
    before: { archived_at: true }, after: { archived_at: null },
    changedBy, reason: "从回收站恢复",
  });
  recomputeRollups();
  return { ok: true, note: "已恢复。" };
}

export function deleteArchivedSession(id, changedBy = UI) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!s) return { ok: false, error: "not_found" };
  if (!s.archived_at) return { ok: false, error: "not_archived", message: "只有回收站里的场次可以彻底删除" };
  const counts = {};
  db.exec("BEGIN");
  try {
    for (const table of ["facts", "judgments", "actions", "scores", "analyses", "session_people"]) {
      counts[table] = db.prepare("DELETE FROM " + table + " WHERE session_id = ?").run(id).changes;
    }

    counts.issue_events = db.prepare("DELETE FROM issue_events WHERE issue_id IN (SELECT id FROM issues WHERE scope='session' AND subject_key=?)").run(id).changes;
    counts.issues = db.prepare("DELETE FROM issues WHERE scope='session' AND subject_key=?").run(id).changes;
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  const cfg = ensureDataDirs();
  for (const sub of ["originals", "analyses", "prompts"]) {
    const dir = path.join(cfg.filesDir, sub);
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith(id + "-")) fs.unlinkSync(path.join(dir, f));
      }
    } catch {   }
  }
  recordVersion({
    entityType: "session", entityId: id, sessionId: id,
    before: { title: s.title, date: s.date, status: s.status, deleted: false },
    after: { deleted: true },
    changedBy, reason: "从回收站彻底删除（条目与导出文件一并删除，版本记录保留）",
  });
  recomputeRollups();
  return { ok: true, counts, note: "已彻底删除。" };
}

export function removeSessionFromRollup(id, changedBy = UI) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!s) return { ok: false, error: "not_found" };
  if (Number(s.in_rollup) !== 1) return { ok: false, error: "not_in_rollup", message: "该场不在累计里" };
  const t = nowIso();
  const counts = {};
  db.exec("BEGIN");
  try {
    for (const table of ["facts", "judgments", "actions"]) {
      counts[table] = db.prepare("UPDATE " + table + " SET in_rollup = 0, draft_state = 'active', updated_at = ? WHERE session_id = ? AND in_rollup = 1").run(t, id).changes;
    }
    db.prepare("UPDATE analyses SET status = 'draft' WHERE session_id = ? AND status = 'committed'").run(id);
    db.prepare("UPDATE sessions SET in_rollup = 0, status = 'draft', updated_at = ? WHERE id = ?").run(t, id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  recordVersion({
    entityType: "session", entityId: id, sessionId: id,
    before: { in_rollup: 1, status: s.status }, after: { in_rollup: 0, status: "draft" },
    changedBy, reason: "移出累计（条目退回草稿，分数不变；重新分析成功后可再次进入）",
  });
  recomputeRollups();
  return { ok: true, counts, note: "已移出累计：条目与分数都保留为草稿，三个视图已重算。" };
}

function latestAnalysis(db, sessionId) {
  return db.prepare("SELECT * FROM analyses WHERE session_id = ? AND content_md IS NOT NULL ORDER BY version DESC LIMIT 1").get(sessionId);
}

function sessionBundle(db, s) {
  const analysis = latestAnalysis(db, s.id);
  const facts = db.prepare("SELECT * FROM facts WHERE session_id = ? ORDER BY created_at").all(s.id);
  const judgments = db.prepare("SELECT * FROM judgments WHERE session_id = ? ORDER BY created_at").all(s.id);
  const actions = db.prepare("SELECT * FROM actions WHERE session_id = ? ORDER BY created_at").all(s.id).map(r=>projectAction(db,r));
  const scores = analysis
    ? db.prepare("SELECT dimension, score, rationale FROM scores WHERE session_id = ? AND (analysis_id = ? OR analysis_id IS NULL) ORDER BY created_at").all(s.id, analysis.id)
    : [];
  const people = db.prepare("SELECT p.name, p.employee_id, p.dept_l1, p.dept_l2, sp.role FROM session_people sp JOIN people p ON p.id = sp.person_id WHERE sp.session_id = ?").all(s.id);
  const versions = db.prepare("SELECT * FROM versions WHERE session_id = ? ORDER BY created_at DESC").all(s.id);
  const materials=materialSnapshot(db);
  const currentMaterial=s.current_analysis_id ? materialStatus(materials,s.current_analysis_id) : null;
  if(analysis){
    analysis.material=materialStatus(materials,analysis.id);
    analysis.isCurrent=!!s.in_rollup && !s.archived_at && !s.temporary_view && analysis.id===s.current_analysis_id;
  }
  for(const [table,rows] of Object.entries({facts,judgments,actions})) {
    const valid=new Set(reviewedRows(db,table,s.id).map(x=>x.id));
    for(const r of rows) {
      r.in_rollup=valid.has(r.id)?1:0;
      r.material_status=materialStatus(materials,r.analysis_id).status;
    }
  }
  for(const score of scores)score.in_rollup=analysis.isCurrent && !analysis.material.scoresStale ? 1:0;
  return { analysis, currentMaterial, facts, judgments, actions, scores, people, versions };
}

function safeFile(s) {
  return String(s || "session").replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]+/g, "_").slice(0, 80);
}

export function exportSession(sessionId, format = "md") {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return null;
  const b = sessionBundle(db, s);
  const base = safeFile((s.date || "") + "-" + s.title);
  if (format === "json") {
    return {
      filename: base + ".json",
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ exportedAt: nowIso(), session: s, ...b }, null, 2),
    };
  }
  const lines = [];
  lines.push("# " + s.title);
  lines.push("");
  lines.push("- 日期：" + (s.date || "未填"));
  lines.push("- 状态：" + s.status + (Number(s.temporary_view) === 1 ? "（临时查看，不进累计）" : Number(s.in_rollup) === 1 ? "（已进累计）" : "（未进累计）"));
  if (b.people.length) lines.push("- 关联人员：" + b.people.map((p) => p.name + "（" + ([p.dept_l1, p.dept_l2].filter(Boolean).join("/") || "未关联部门") + "）").join("、"));
  lines.push("- 场次 ID：" + s.id);
  if(b.currentMaterial?.status==="stale")lines.push("","> 当前累计版材料已过期。"+b.currentMaterial.message);
  if(b.currentMaterial?.scoresStale)lines.push("","> "+b.currentMaterial.scoreMessage);
  lines.push("");
  lines.push("## 原文");
  lines.push("");
  lines.push(s.original_text || "（无原文）");
  lines.push("");
  const status=b.analysis?.material.status==="stale"?"已过期，仅供回看":
    b.analysis?.isCurrent?"当前采用版":"未采用的历史稿或候选稿";
  lines.push("## 分析稿" + (b.analysis ? "（第 " + b.analysis.version + " 版，"+status+"）" : ""));
  if(b.analysis?.material.message)lines.push("","> "+b.analysis.material.message);
  lines.push("","> 以下是原始分析内容。核实与累计状态以文末各条标注为准。");
  lines.push("");
  lines.push(b.analysis ? b.analysis.content_md : "（尚未分析）");
  lines.push("");
  const section = (title, rows, fmt) => {
    lines.push("## " + title + "（" + rows.length + "）");
    lines.push("");
    if (!rows.length) lines.push("（无）");
    for (const r of rows) {
      const state=r.in_rollup ? "已核实" : r.material_status==="stale" ? "依据已变，未进累计" : "未进累计";
      lines.push(fmt(r)+" 〔"+state+"〕");
    }
    lines.push("");
  };
  section("事实", b.facts, (f) => "- " + (f.speaker ? "[" + f.speaker + "] " : "") + (f.title ? "**" + f.title + "**：" : "") + f.content + (f.timepoint ? "（" + f.timepoint + "）" : ""));
  section("判断", b.judgments, (j) => "- " + (j.speaker ? "[" + j.speaker + "] " : "") + (j.title ? "**" + j.title + "**：" : "") + j.content);
  section("行动与承诺", b.actions, (a) => "- [" + a.kind + "/" + a.status + "] " + a.content);
  const historical=b.scores.some(r=>!r.in_rollup);
  lines.push(historical?"## 评分（仅供回看，不参与统计）":"## 评分（只读）");
  if(b.analysis?.material.scoresStale)lines.push("","> "+b.analysis.material.scoreMessage);
  lines.push("");
  if (b.scores.length) {
    lines.push("| 维度 | 分数 | 依据 |");
    lines.push("| --- | --- | --- |");
    for (const sc of b.scores) lines.push("| " + sc.dimension + " | " + sc.score + " | " + String(sc.rationale || "").replace(/\|/g, "/") + " |");
  } else {
    lines.push("（无分数）");
  }
  lines.push("");
  return { filename: base + ".md", contentType: "text/markdown; charset=utf-8", body: lines.join("\n") };
}

export function exportAll() {
  const db = openDb();
  const dump = {};
  for (const t of ["meta", "settings", "sessions", "people", "person_aliases", "session_people", "departments", "analyses", "facts", "judgments", "actions", "scores", "pending_confirmations", "versions", "rollup_views", "roster_imports"]) {
    dump[t] = db.prepare("SELECT * FROM " + t).all();
  }
  return {
    filename: "communication-dashboard-export-" + nowIso().slice(0, 10) + ".json",
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify({ exportedAt: nowIso(), schemaVersion: schemaVersion(), tables: dump }, null, 1),
  };
}

function backupsDir(cfg = ensureDataDirs()) {
  const dir = path.join(cfg.dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function inspectBackup(request){
  return checkBackup(path.join(getConfig().dataDir,"backups"),request);
}

export function listBackups() {
  const dir = backupsDir();
  if(!fs.lstatSync(dir).isDirectory())return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && managedBackup.test(f.name))
    .map(({name}) => {
      const st = fs.lstatSync(path.join(dir, name));
      return { name, stamp:backupStamp(name,st),bytes: st.size, createdAt: st.mtime.toISOString(), mtime: st.mtimeMs };
    })
    .sort((a,b) => b.mtime-a.mtime || b.name.localeCompare(a.name))
    .map(({mtime,...entry}) => entry);
}

function backupManifest(database) {
  const schema = database.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value;
  const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all();
  const counts = tables.map(({name}) => {
    const quoted = '"' + name.replaceAll('"', '""') + '"';
    return [name, database.prepare("SELECT count(*) AS n FROM " + quoted).get().n];
  });
  return JSON.stringify([schema,counts]);
}

function verifySnapshot(db, file) {
  const version = () => db.prepare("PRAGMA main.data_version").get().data_version;
  const before = version();
  const expected = backupManifest(db);
  db.prepare("VACUUM INTO ?").run(file);
  const snapshot = new DatabaseSync(file, {readOnly:true});
  try {
    if (snapshot.prepare("PRAGMA integrity_check(1)").get().integrity_check !== "ok" ||
        snapshot.prepare("PRAGMA foreign_key_check").get()) throw new Error("数据库完整性或关联检查未通过。");
    if (version() !== before) throw new Error("备份期间其他程序更新了数据，请稍后重试。");
    if (backupManifest(snapshot) !== expected) throw new Error("备份的数据库版本或表记录数不一致。");
  } finally {
    snapshot.close();
  }
}

export function createBackup() {
  const db = openDb();
  const dir = backupsDir();
  const stamp = nowIso().replace(/[:+]/g, "-");
  const name = "dashboard-" + stamp + "-" + randomBytes(8).toString("hex") + ".sqlite";
  const out = path.join(dir, name);
  const pending = path.join(dir, "." + name + ".pending");
  let st, owned = false, warning = "";
  try {
    const fd = fs.openSync(pending, "wx", 0o600);
    owned = true;
    try {
      verifySnapshot(db, pending);
      fs.fsyncSync(fd);
      st = fs.fstatSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    fs.linkSync(pending, out);
  } catch (e) {
    throw new Error("备份未完成，已有备份已保留。" + e.message);
  } finally {
    if (owned) {
      try { fs.unlinkSync(pending); }
      catch { warning = "备份目录中有未清理的临时文件。"; }
    }
  }

  try {
    for (const old of listBackups().filter(b => b.name !== name).slice(9)) {
      fs.unlinkSync(path.join(dir, old.name));
    }
  } catch {
    warning += "旧备份未全部清理，请检查备份目录。";
  }
  return { ok: true, name, bytes: st.size, createdAt: st.mtime.toISOString(), warning,
    note: "数据库已备份，完整性和记录数检查通过。" + warning };
}

export function getSettings() {
  const cfg = getConfig();
  const db = openDb();
  return {
    weights: suggestedWeightsMeta(),
    suggestedWeights: { ...SUGGESTED_SCORE_WEIGHTS },
    fixedDimensions: FIXED_SCORE_DIMENSIONS,
    scoringNote: "分数永远只读；这里只能改「加权占比」。占比默认是建议值，访谈人 确认后才变成「已确认」。",
    agy: getAgyStatus(cfg),
    config: {
      host: cfg.host, port: cfg.port, dataDir: cfg.dataDir,
      deploymentLocation: cfg.deploymentLocation || "",
      agyPath: cfg.agyPath || "", agyModel: cfg.agyModel,
    },
    rosterImports: db.prepare("SELECT * FROM roster_imports ORDER BY imported_at DESC LIMIT 10").all(),
  };
}

export function saveScoreWeights({ weights, confirmed, note } = {}) {
  const result = setScoreWeights({ weights, confirmed, note });
  if (!result.ok) return result;
  recomputeRollups();
  return { ok: true, weights: result.meta, note: confirmed === false ? "已恢复为建议占比，累计视图已重算。" : "已保存占比并重算累计视图；分数本身未改动。" };
}

export function previewScoreWeights({ weights } = {}) {
  const v = validateWeights(weights);
  if (!v.ok) return { ok: false, error: "invalid_weights", message: v.message };
  const db = openDb();
  const materials=materialSnapshot(db);
  const {computeWeightedTotal}=rollupScoring();
  const sessions = db.prepare(`SELECT id,date,title,COALESCE(current_analysis_id,
    (SELECT id FROM analyses WHERE session_id=s.id AND status='committed' ORDER BY version DESC LIMIT 1)) AS aid
    FROM sessions s WHERE in_rollup=1 AND archived_at IS NULL AND temporary_view=0 ORDER BY date,created_at`).all();
  const rows = sessions.map((s) => {
    if(materialStatus(materials,s.aid).scoresStale)
      return {session_id:s.id,date:s.date,title:s.title,before:null,after:null,status:"stale"};
    const scores = db.prepare(`
      SELECT sc.dimension, sc.score FROM scores sc
      LEFT JOIN analyses a ON a.id = sc.analysis_id
      WHERE sc.session_id = ?
        AND (sc.analysis_id IS NULL OR (a.status = 'committed' AND a.version = (
          SELECT MAX(a2.version) FROM analyses a2 WHERE a2.session_id = ? AND a2.status = 'committed')))
    `).all(s.id, s.id);
    const before = computeWeightedTotal(scores);
    const after = computeWeightedTotal(scores, v.weights);
    return {
      session_id: s.id, date: s.date, title: s.title,
      before: before.status === "ok" ? before.score : null,
      after: after.status === "ok" ? after.score : null,
      status: after.status,
    };
  });
  const valid = rows.filter((r) => r.before != null && r.after != null);
  const avg = (arr) => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : null;
  return {
    ok: true,
    weights: v.weights,
    sessions: rows,
    summary: { count: valid.length, avgBefore: avg(valid.map((r) => r.before)), avgAfter: avg(valid.map((r) => r.after)) },
    note: "试算结果，不会保存。保存后各场分数不变，只是加权总分会按新占比重算。",
  };
}

function rowsToRoster(rows) {
  if (!rows.length) return { ok: false, error: "empty" };
  const header = rows[0].map((c) => String(c ?? "").trim());
  const looksHeader = header.some((h) => /工号|姓名|部门|name|id/i.test(h));
  const start = looksHeader ? 1 : 0;
  const parsedRows = [];
  let skipped = 0;
  for (let i = start; i < rows.length; i++) {
    const cols = rows[i].map((c) => String(c ?? "").trim().replace(/^\|/, "").replace(/\|$/, "").trim());
    if (cols.length < 2) { skipped += 1; continue; }
    const [employee_id, name, dept_l1, dept_l2] = cols;
    if (!employee_id || !name) { skipped += 1; continue; }
    parsedRows.push([employee_id, name, dept_l1, dept_l2]);
  }
  return { ok: true, parsedRows, skipped, looksHeader };
}

export function parseRosterText(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { ok: false, error: "empty" };
  const sep = lines[0].includes("\t") ? "\t" : ",";
  return rowsToRoster(lines.map((l) => l.split(sep)));
}

export function parseRosterFile({ content, contentBase64, filename } = {}) {
  if (contentBase64) {
    const buf = Buffer.from(contentBase64, "base64");
    if (/\.xlsx$/i.test(filename || "")) return rowsToRoster(readXlsx(buf));
    return parseRosterText(buf.toString("utf8"));
  }
  return parseRosterText(content || "");
}

export function previewRosterImport({ content,contentBase64,filename,decisions,basis } = {}) {
  const parsed = parseRosterFile({ content, contentBase64, filename });
  if (!parsed.ok) return { ok: false, error: parsed.error, message: "没有读到任何花名册内容" };
  if (!parsed.parsedRows.length) return {
    ok:false,error:"no_valid_roster_rows",rowCount:0,skipped:parsed.skipped,
    message:"没有读到同时包含工号和姓名的人员记录。请检查表头和内容，现有花名册未改动。"
  };
  const db = openDb();
  const nested=db.isTransaction;
  if(!nested)db.exec("BEGIN");
  try { return readRosterDiff(db,parsed,decisions,basis); }
  finally { if(!nested)db.exec("ROLLBACK"); }
}

function readRosterDiff(db,parsed,decisions,basis) {
  const updated = [];
  const inserted = [];
  const unchanged = [];
  const plan=rosterPlan(db,parsed.parsedRows,{decisions,basis,skipped:parsed.skipped});
  if(!plan.ok)return plan;
  for (const [employee_id, name, dept_l1, dept_l2] of parsed.parsedRows) {
    if(plan.pending.has(employee_id))continue;
    const existing=plan.matches.get(employee_id);
    const newDept = [dept_l1 || null, dept_l2 || null];
    if (!existing) {
      inserted.push({ employee_id, name, dept_l1: newDept[0], dept_l2: newDept[1] });
      continue;
    }
    const oldDept = [existing.dept_l1 || null, existing.dept_l2 || null];
    const changed = [];
    if (existing.name !== name) changed.push("name");
    if (oldDept[0] !== newDept[0] || oldDept[1] !== newDept[1]) changed.push("dept");
    const wasInactive = Number(existing.roster_active) === 0;
    const row = {
      employee_id, name,
      oldName: existing.name, newName: name,
      oldDept: oldDept.filter(Boolean).join("/"), newDept: newDept.filter(Boolean).join("/"),
      changed, reactivated: wasInactive,
    };
    if (changed.length || wasInactive) updated.push(row);
    else unchanged.push({ employee_id, name });
  }
  const deactivated=plan.previous.filter(p=>p.from_roster && p.roster_active===1 && p.employee_id &&
    !plan.pending.has(p.employee_id) && plan.matches.get(p.employee_id)?.id!==p.id).map(({employee_id,name,dept_l1,dept_l2})=>({employee_id,name,dept_l1,dept_l2}));
  return {
    ok: true,
    rowCount: parsed.parsedRows.length,
    skipped: parsed.skipped,
    updated, inserted, unchanged, deactivated, reused:plan.reused,
    choices:plan.choices,pending:plan.pending.size,decisions:plan.approved,basis:plan.basis,stamp:plan.stamp,
    counts: { updated: updated.length, inserted: inserted.length, unchanged: unchanged.length, deactivated: deactivated.length, skipped: parsed.skipped },
    note: plan.pending.size ? "以上数量还不包含待选择的工号。选完后将更新差异，确认前不会写入。" :
      "未列入新名单的人员将标为不在册，保留原来的访谈和关联。",
  };
}
