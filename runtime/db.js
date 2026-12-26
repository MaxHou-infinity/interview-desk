import {SCHEMA_VERSION} from "../public/js/release.js";
import { bindAgreements, bindSources, basisResolver } from "./provenance.js";
import { upgradeRecordContract, upgradeSpeakerContract, upgradeEvidenceContract, rememberOrigin, migrateReviews, holdUnverified, retireDependentJudgments, suspendInsights } from "./review.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDataDirs, getConfig } from "./config.js";

import {installSourceRevisions} from "./source-revisions.js";
import {installHypotheses} from "./hypotheses.js";
import {recoverMarks} from "./mark-upgrade.js";
import {upgradeAssignments} from "./assignment-upgrade.js";
import {installAttribution} from "./attribution.js";
import {installBriefReminders} from "./brief-reminders.js";
import {installSamePerson} from "./same-person.js";
import {upgradeIdentities} from "./identity-upgrade.js";
import {suspendMisattributedInsights} from "./record-scope.js";
import {installSpeakerAssignments} from "./speaker-assignment.js";
import {installClarificationProofs} from "./clarification-proof.js";
import {installConflictProofs} from "./conflict-proof.js";
import {installHandoffs} from "./handoffs.js";
import {installRelisten} from "./relisten.js";
import {installEcho} from "./echo.js";
import {installModelUse} from "./model-use.js";
import {installSpeakerContract,holdOffLabelBindings} from "./speaker-match.js";
import {installIdentity} from "./identity.js";
import {installMaterialGuards} from "./analysis-materials.js";
import {installFeedback} from "./feedback-store.js";
import {installJourney} from "./journey.js";
import {installDiscussion} from "./discussion.js";
import {installRounds} from "./rounds.js";
import {installSampling} from "./sampling.js";
import {installMeasures} from "./measures.js";
import {installCoach} from "./coach.js";
import {installAgreements} from "./agreements.js";
import {installCycles} from "./growth-cycle.js";
import {installPractice} from "./practice.js";
import {installNotebooks} from "./notebooks.js";
let db;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  date TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'imported',
  source_filename TEXT,
  original_text TEXT,
  original_export_path TEXT,
  analysis_export_path TEXT,
  note TEXT,
  framework_tag TEXT DEFAULT 'new',
  history_import INTEGER NOT NULL DEFAULT 0,
  temporary_view INTEGER NOT NULL DEFAULT 0,
  in_rollup INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  employee_id TEXT,
  name TEXT NOT NULL,
  dept_l1 TEXT,
  dept_l2 TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS person_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id TEXT NOT NULL REFERENCES people(id),
  alias TEXT NOT NULL,
  UNIQUE(person_id, alias)
);

CREATE TABLE IF NOT EXISTS session_people (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  person_id TEXT NOT NULL REFERENCES people(id),
  role TEXT,
  PRIMARY KEY (session_id, person_id)
);

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  dept_l1 TEXT NOT NULL,
  dept_l2 TEXT,
  UNIQUE(dept_l1, dept_l2)
);

CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  content_md TEXT,
  content_json TEXT,
  prompt_version TEXT,
  prompt_path TEXT,
  model_requested TEXT,
  model_resolved TEXT,
  error_reason TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(session_id, version)
);

CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  content TEXT NOT NULL,
  speaker TEXT,
  kind TEXT,
  timepoint TEXT,
  source_ref TEXT,
  in_rollup INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS judgments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  content TEXT NOT NULL,
  speaker TEXT,
  based_on TEXT,
  source_ref TEXT,
  in_rollup INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scores (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  analysis_id TEXT REFERENCES analyses(id),
  dimension TEXT NOT NULL,
  score REAL NOT NULL,
  rationale TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_confirmations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  session_id TEXT,
  before_json TEXT NOT NULL,
  after_json TEXT,
  changed_by TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rollup_views (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  subject_label TEXT,
  content_json TEXT NOT NULL,
  session_ids_json TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  UNIQUE(kind, subject_key)
);

CREATE TABLE IF NOT EXISTS roster_imports (
  id TEXT PRIMARY KEY,
  filename TEXT,
  format_note TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  analysis_id TEXT,
  analysis_version INTEGER,
  kind TEXT NOT NULL DEFAULT 'other',
  content TEXT NOT NULL,
  owner TEXT,
  due TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  source_ref TEXT,
  origin TEXT NOT NULL DEFAULT 'analysis',
  in_rollup INTEGER NOT NULL DEFAULT 0,
  human_edited INTEGER NOT NULL DEFAULT 0,
  draft_state TEXT DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS insights (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  title TEXT NOT NULL,
  claim TEXT NOT NULL,
  implication TEXT,
  status TEXT NOT NULL DEFAULT 'candidate',
  origin TEXT NOT NULL DEFAULT 'ai',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT
);

CREATE TABLE IF NOT EXISTS insight_evidence (
  insight_id TEXT NOT NULL REFERENCES insights(id) ON DELETE CASCADE,
  evidence_type TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  stance TEXT NOT NULL DEFAULT 'support',
  PRIMARY KEY (insight_id, evidence_type, evidence_id)
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  session_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  stage TEXT,
  stage_label TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT,
  result_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
CREATE INDEX IF NOT EXISTS idx_facts_session ON facts(session_id);
CREATE INDEX IF NOT EXISTS idx_judgments_session ON judgments(session_id);
CREATE INDEX IF NOT EXISTS idx_scores_session ON scores(session_id);
CREATE INDEX IF NOT EXISTS idx_versions_entity ON versions(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_versions_session ON versions(session_id);
CREATE INDEX IF NOT EXISTS idx_versions_created ON versions(created_at);
CREATE TABLE IF NOT EXISTS clarifications (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  item_key TEXT NOT NULL,
  content TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'business',
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT,
  fact_id TEXT,
  canonical_name TEXT,
  person_id TEXT,
  variants_json TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(session_id, item_key)
);

CREATE TABLE IF NOT EXISTS fact_links (
  id TEXT PRIMARY KEY,
  a_type TEXT NOT NULL,
  a_id TEXT NOT NULL,
  b_type TEXT NOT NULL,
  b_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  similarity REAL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'candidate',
  note TEXT,
  clarification_fact_id TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  UNIQUE(a_type, a_id, b_type, b_id)
);

CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_confirmations(status);
CREATE INDEX IF NOT EXISTS idx_clarifications_session ON clarifications(session_id);
CREATE INDEX IF NOT EXISTS idx_fact_links_status ON fact_links(status);
CREATE INDEX IF NOT EXISTS idx_actions_session ON actions(session_id);
CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date);
CREATE INDEX IF NOT EXISTS idx_insights_scope ON insights(scope, subject_key);
CREATE INDEX IF NOT EXISTS idx_insights_status ON insights(status);
CREATE INDEX IF NOT EXISTS idx_insight_evidence_target ON insight_evidence(evidence_type, evidence_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_kind ON jobs(kind);
`;

function columnExists(database, table, column) {
  const cols = database.prepare(`PRAGMA table_info(${table})`).all();
  return cols.some((c) => c.name === column);
}

function migrate(database) {

  for (const col of ["canonical_name TEXT", "person_id TEXT", "variants_json TEXT"]) {
    const name = col.split(" ")[0];
    if (!columnExists(database, "clarifications", name)) database.exec("ALTER TABLE clarifications ADD COLUMN " + col);
  }

  if (!columnExists(database, "sessions", "original_text")) {
    database.exec("ALTER TABLE sessions ADD COLUMN original_text TEXT");
  }

  const rows = database.prepare(
    "SELECT id, original_export_path, original_text FROM sessions WHERE original_text IS NULL OR original_text = ''"
  ).all();
  for (const row of rows) {
    if (row.original_export_path && fs.existsSync(row.original_export_path)) {
      try {
        const text = fs.readFileSync(row.original_export_path, "utf8");
        database.prepare("UPDATE sessions SET original_text = ? WHERE id = ?").run(text, row.id);
      } catch {   }
    }
  }

  if (!columnExists(database, "judgments", "speaker")) {
    database.exec("ALTER TABLE judgments ADD COLUMN speaker TEXT");
  }

  for (const table of ["facts", "judgments"]) {
    const addAnalysisId=!columnExists(database,table,"analysis_id");
    if (addAnalysisId) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN analysis_id TEXT`);
    }
    if (!columnExists(database, table, "analysis_version")) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN analysis_version INTEGER`);
    }
    if (!columnExists(database, table, "human_edited")) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN human_edited INTEGER NOT NULL DEFAULT 0`);
    }
    if (!columnExists(database, table, "draft_state")) {

      database.exec(`ALTER TABLE ${table} ADD COLUMN draft_state TEXT DEFAULT 'active'`);
    }

    const et = table === "facts" ? "fact" : "judgment";
    database.prepare(`
      UPDATE ${table} SET human_edited = 1
      WHERE human_edited = 0 AND id IN (SELECT entity_id FROM versions WHERE entity_type = ?)
    `).run(et);

    if(!addAnalysisId)continue;

    const legacy = database.prepare(`
      SELECT id, session_id, created_at FROM ${table} WHERE analysis_id IS NULL
    `).all();
    for (const row of legacy) {
      const a = database.prepare(`
        SELECT id, version FROM analyses
        WHERE session_id = ? AND content_md IS NOT NULL AND created_at <= ?
        ORDER BY version DESC LIMIT 1
      `).get(row.session_id, row.created_at)
        || database.prepare(`
          SELECT id, version FROM analyses
          WHERE session_id = ? AND content_md IS NOT NULL
          ORDER BY version DESC LIMIT 1
        `).get(row.session_id);
      if (a) {
        database.prepare(`UPDATE ${table} SET analysis_id = ?, analysis_version = ? WHERE id = ?`)
          .run(a.id, a.version, row.id);
      }
    }
  }

  for (const table of ["facts", "judgments"]) {
    const rows = database.prepare(
      `SELECT id, speaker FROM ${table} WHERE speaker IS NOT NULL AND speaker != ''`
    ).all();
    for (const row of rows) {
      const orig = String(row.speaker);
      let fixed = orig.trim();
      fixed = fixed.replace(/^[（(]\s*(?:\d+|[一二三四五六七八九十]+)\s*[)）]\s*/, "");
      fixed = fixed.replace(/^(?:\d+|[一二三四五六七八九十]+)\s*[、.．:：)）]\s*/, "").trim();
      if (fixed === "你") fixed = "访谈人";
      if (fixed && fixed !== orig) {
        database.prepare(`UPDATE ${table} SET speaker = ? WHERE id = ?`).run(fixed, row.id);
      }
    }
  }

  for (const table of ["facts", "judgments"]) {
    if (!columnExists(database, table, "dept_tag")) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN dept_tag TEXT`);
    }
  }

  if (!columnExists(database, "people", "from_roster")) {
    database.exec("ALTER TABLE people ADD COLUMN from_roster INTEGER NOT NULL DEFAULT 0");

    database.exec(`UPDATE people SET from_roster = 1
      WHERE (employee_id IS NOT NULL AND employee_id != '')
         OR (dept_l1 IS NOT NULL AND dept_l1 != '')
         OR (dept_l2 IS NOT NULL AND dept_l2 != '')`);
  }

  if (!columnExists(database, "people", "roster_active")) {
    database.exec("ALTER TABLE people ADD COLUMN roster_active INTEGER NOT NULL DEFAULT 1");
    database.exec("UPDATE people SET roster_active = 1 WHERE from_roster = 1");
  }

  const addCol = (table, column, ddl) => {
    if (!columnExists(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  addCol("sessions", "archived_at", "archived_at TEXT");
  addCol("sessions", "content_hash", "content_hash TEXT");
  database.exec("CREATE INDEX IF NOT EXISTS idx_sessions_content_hash ON sessions(content_hash)");
  addCol("sessions", "promoted_at", "promoted_at TEXT");
  addCol("sessions", "catalog_key", "catalog_key TEXT");
  for (const table of ["facts", "judgments"]) {
    addCol(table, "title", "title TEXT");
    addCol(table, "origin", "origin TEXT NOT NULL DEFAULT 'analysis'");
  }
  addCol("judgments", "timepoint", "timepoint TEXT");
  addCol("analyses", "duration_ms", "duration_ms INTEGER");
  addCol("analyses", "log_path", "log_path TEXT");

  addCol("sessions", "current_analysis_id", "current_analysis_id TEXT");
  addCol("actions", "completed_at", "completed_at TEXT");
  addCol("actions", "outcome", "outcome TEXT");
  for (const row of database.prepare("SELECT id FROM sessions WHERE current_analysis_id IS NULL").all()) {
    const cur = database.prepare(
      "SELECT id FROM analyses WHERE session_id = ? AND status = 'committed' AND content_md IS NOT NULL ORDER BY version DESC LIMIT 1"
    ).get(row.id);
    if (cur) database.prepare("UPDATE sessions SET current_analysis_id = ? WHERE id = ?").run(cur.id, row.id);
  }
  database.exec("UPDATE actions SET completed_at = COALESCE(updated_at, created_at) WHERE status = 'done' AND completed_at IS NULL");

  for (const row of database.prepare("SELECT id, timepoint, source_ref FROM judgments").all()) {
    const tp = String(row.timepoint || "").trim();
    const sr = String(row.source_ref || "").trim();

    const hint = /[0-9０-９][:：][0-9０-９]/;
    const tpHasTime = hint.test(tp);
    const srHasTime = hint.test(sr);
    if (!tpHasTime && tp && srHasTime) {
      database.prepare("UPDATE judgments SET timepoint = ?, source_ref = ? WHERE id = ?").run(sr, tp, row.id);
    } else if (!tpHasTime && tp && !sr) {
      database.prepare("UPDATE judgments SET timepoint = NULL, source_ref = ? WHERE id = ?").run(tp, row.id);
    }
  }

  database.prepare(`
    UPDATE facts SET origin = 'legacy'
    WHERE origin = 'analysis' AND session_id IN (SELECT id FROM sessions WHERE history_import = 1)
      AND analysis_id IN (SELECT id FROM analyses WHERE prompt_version = 'legacy-import-undecided')
  `).run();
  database.prepare(`
    UPDATE judgments SET origin = 'legacy'
    WHERE origin = 'analysis' AND session_id IN (SELECT id FROM sessions WHERE history_import = 1)
      AND analysis_id IN (SELECT id FROM analyses WHERE prompt_version = 'legacy-import-undecided')
  `).run();

  const noHash = database.prepare("SELECT id, original_text FROM sessions WHERE content_hash IS NULL AND original_text IS NOT NULL").all();
  for (const row of noHash) {
    database.prepare("UPDATE sessions SET content_hash = ? WHERE id = ?").run(contentHash(row.original_text), row.id);
  }

  database.exec(`
    DELETE FROM departments WHERE rowid NOT IN (
      SELECT MIN(rowid) FROM departments GROUP BY dept_l1, COALESCE(dept_l2, '')
    )
  `);

  const ver = database.prepare("SELECT value FROM meta WHERE key = ?").get("schema_version");
  for (const table of ["facts","judgments","actions"]) addCol(table,"review_note","review_note TEXT");
  for (const table of ["facts","judgments","actions"]) {
    for (const column of ["based_on","source_times","source_segments","report_only","local_only","review_warning","source_key","revision","basis_stamp","agreement_ids","obsolete_dates","legacy_review_note"])
      addCol(table,column,column+" TEXT");
  }
  database.exec("CREATE TABLE IF NOT EXISTS evidence_origins(signature TEXT NOT NULL, root_id TEXT NOT NULL, PRIMARY KEY(signature,root_id))");
  for (const table of ["facts","judgments"]) {
    addCol(table,"event_record","event_record TEXT");
    addCol(table,"speech_note","speech_note TEXT");
    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_verification_version AFTER UPDATE ON "+table+
      " WHEN OLD.event_record IS NOT NEW.event_record OR OLD.speech_note IS NOT NEW.speech_note BEGIN UPDATE "+table+" SET revision=lower(hex(randomblob(16))) WHERE id=NEW.id; END");
    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_reset_proof AFTER UPDATE ON "+table+
      " WHEN OLD.content IS NOT NEW.content OR OLD.speaker IS NOT NEW.speaker OR OLD.timepoint IS NOT NEW.timepoint "+
      "BEGIN UPDATE "+table+" SET event_record=NULL,speech_note=NULL WHERE id=NEW.id; END");
    addCol(table,"text_edited","text_edited INTEGER NOT NULL DEFAULT 0");
    addCol(table,"reference_edited","reference_edited INTEGER NOT NULL DEFAULT 0");
    if(ver&&Number(ver.value)<32){

      database.prepare(`UPDATE ${table} SET reference_edited=1 WHERE id IN (
        SELECT entity_id FROM versions WHERE entity_type=? AND json_valid(before_json)
          AND json_valid(after_json) AND json_type(before_json)='object' AND json_type(after_json)='object'
          AND (json_extract(before_json,'$.speaker') IS NOT json_extract(after_json,'$.speaker')
            OR json_extract(before_json,'$.timepoint') IS NOT json_extract(after_json,'$.timepoint'))
      )`).run(table==="facts"?"fact":"judgment");
    }
    database.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_reference_changed AFTER UPDATE OF speaker,timepoint ON ${table}
      WHEN OLD.speaker IS NOT NEW.speaker OR OLD.timepoint IS NOT NEW.timepoint
      BEGIN UPDATE ${table} SET reference_edited=1 WHERE id=NEW.id; END;`);
    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_text_edited AFTER UPDATE OF content ON "+table+
      " WHEN OLD.content IS NOT NEW.content BEGIN UPDATE "+table+" SET text_edited=1 WHERE id=NEW.id; END");
  }
  addCol("insight_evidence","checked_version","checked_version TEXT");
  addCol("actions","original_kind","original_kind TEXT");
  addCol("actions","agreement_seal","agreement_seal TEXT");
  for (const table of ["facts","judgments","actions"]) {
    const fields = ["content","session_id","analysis_id","in_rollup","review_note","based_on","source_key","review_warning","draft_state","basis_stamp","local_only",
      ...(table==="actions" ? ["owner","due","kind"] : ["speaker","timepoint","dept_tag"])];
    const when = fields.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR ");
    const bump = "UPDATE "+table+" SET revision=lower(hex(randomblob(16))) WHERE id=NEW.id; END";

    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_session_version AFTER UPDATE OF archived_at,temporary_view,content_hash ON sessions " +
      "WHEN OLD.archived_at IS NOT NEW.archived_at OR OLD.temporary_view IS NOT NEW.temporary_view OR OLD.content_hash IS NOT NEW.content_hash " +
      "BEGIN UPDATE "+table+" SET revision=lower(hex(randomblob(16))) WHERE session_id=NEW.id; END");
    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_new_version AFTER INSERT ON "+table+" BEGIN "+bump);
    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_edit_version AFTER UPDATE ON "+table+" WHEN "+when+" BEGIN "+bump);
    database.exec("CREATE TRIGGER IF NOT EXISTS "+table+"_trace_version AFTER UPDATE ON "+table+
      " WHEN OLD.report_only IS NOT NEW.report_only OR OLD.obsolete_dates IS NOT NEW.obsolete_dates BEGIN "+bump);
  }
  if (Number(ver?.value || 0) < 12) {
    for (const table of ["facts","judgments","actions"]) {
      database.exec("UPDATE "+table+" SET revision=lower(hex(randomblob(16))) WHERE revision IS NULL");
      database.exec("UPDATE "+table+" SET legacy_review_note=review_note,review_note='' WHERE length(review_note)>0 AND origin!='clarification'");

      database.exec("UPDATE "+table+" SET in_rollup=0,draft_state='review',review_note='' WHERE in_rollup=1 AND origin!='clarification'");
    }
    database.exec("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE origin='clarification' AND source_key IS NULL");
    database.exec("UPDATE clarifications SET status='open' WHERE fact_id IN (SELECT id FROM facts WHERE origin='clarification' AND source_key IS NULL)");
    const resolve = basisResolver(database);
    for (const {id} of database.prepare("SELECT id FROM analyses").all())
      bindSources(database,id,{ historical:true, resolve });

    database.exec("UPDATE insights SET status='review' WHERE status='confirmed'");
  }
  if (Number(ver?.value || 0) < 14) {

    for (const table of ["facts","judgments"]) {
      const changed=database.prepare("UPDATE "+table+" SET text_edited=1 WHERE id=?");
      for (const v of database.prepare("SELECT entity_id,before_json,after_json FROM versions WHERE entity_type=?").all(table==="facts"?"fact":"judgment")) {
        const old=JSON.parse(v.before_json), next=JSON.parse(v.after_json || "null");
        if (old?.content && next?.content && old.content!==next.content) changed.run(v.entity_id);
        if (old?.review_note && old.in_rollup) rememberOrigin(database,old);
      }
      for (const r of database.prepare("SELECT * FROM "+table+" WHERE (length(review_note)>0 OR origin='clarification') AND in_rollup=0").all())
        rememberOrigin(database,r);
    }
    if (Number(ver?.value)>=12) {
      const resolve=basisResolver(database);
      for (const {id} of database.prepare("SELECT id FROM analyses").all()) bindSources(database,id,{resolve});
    }
    holdUnverified(database);
    if (Number(ver?.value)>=12) migrateReviews(database);
    retireDependentJudgments(database);
    suspendInsights(database);
    database.exec("DELETE FROM rollup_views");
  }
  if (Number(ver?.value || 0) < 15) {

    for (const table of ["facts","judgments"]) {
      database.exec("UPDATE "+table+" SET legacy_review_note=coalesce(nullif(legacy_review_note,''),review_note),review_note='',in_rollup=0,event_record=NULL,"+
        "draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END WHERE origin!='clarification' AND (in_rollup=1 OR length(review_note)>0)");
    }
    database.exec("UPDATE clarifications SET status='open' WHERE fact_id IS NOT NULL AND status='clarified'");
    database.exec("UPDATE facts SET in_rollup=0,draft_state='superseded',event_record=NULL WHERE origin='clarification'");
    database.exec("UPDATE insights SET status='review' WHERE status='confirmed'");
    for (const {id} of database.prepare("SELECT id FROM analyses").all()) bindAgreements(database,id);
    retireDependentJudgments(database);
    suspendInsights(database);
    database.exec("DELETE FROM rollup_views");
  }
  if (Number(ver?.value || 0) < 16) {

    for(const table of ["facts","judgments"]) {
      database.exec("UPDATE "+table+" SET legacy_review_note=coalesce(nullif(legacy_review_note,''),review_note),review_note='',in_rollup=0,draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END WHERE origin!='clarification' AND (in_rollup=1 OR length(review_note)>0)");
    }
    database.exec("UPDATE clarifications SET status='open' WHERE fact_id IS NOT NULL AND status='clarified'");
    database.exec("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE origin='clarification'");
    database.exec("UPDATE insights SET status='review' WHERE status='confirmed'");
    for (const {id} of database.prepare("SELECT id FROM analyses").all()) bindSources(database,id,{historical:true});
    retireDependentJudgments(database);
    suspendInsights(database);
    database.exec("DELETE FROM rollup_views");
  }
  database.exec("CREATE TABLE IF NOT EXISTS issues(id TEXT PRIMARY KEY,scope TEXT NOT NULL,subject_key TEXT NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)");
  database.exec("CREATE TABLE IF NOT EXISTS issue_events(id TEXT PRIMARY KEY,issue_id TEXT NOT NULL REFERENCES issues(id),kind TEXT NOT NULL,note TEXT NOT NULL,refs TEXT NOT NULL,action_id TEXT,created_at TEXT NOT NULL)");
  addCol("issue_events","action_snapshot","action_snapshot TEXT");

  addCol("issue_events","candidate_refs","candidate_refs TEXT");

  database.exec(`
    CREATE TRIGGER IF NOT EXISTS actions_result_version AFTER UPDATE OF status,outcome ON actions
    WHEN OLD.status IS NOT NEW.status OR OLD.outcome IS NOT NEW.outcome
    BEGIN UPDATE actions SET revision=lower(hex(randomblob(16))) WHERE id=NEW.id; END;
    CREATE TABLE IF NOT EXISTS analysis_materials (
      analysis_id TEXT PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE,
      source_stamp TEXT NOT NULL, prior_refs TEXT NOT NULL, correction_stamp TEXT,
      context_mode TEXT NOT NULL CHECK(context_mode IN ('solo','reviewed'))
    );
    CREATE TABLE IF NOT EXISTS coach_practice (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      speaker TEXT NOT NULL, exercise TEXT NOT NULL, source_hash TEXT NOT NULL,
      check_session TEXT REFERENCES sessions(id) ON DELETE SET NULL, check_hash TEXT,
      check_speaker TEXT, result TEXT, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studies (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, lens TEXT NOT NULL,
      state TEXT NOT NULL, due TEXT, revision INTEGER NOT NULL,
      notes TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS study_passages (
      study_id TEXT REFERENCES studies(id) ON DELETE CASCADE,
      session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      segment INTEGER NOT NULL, fingerprint TEXT NOT NULL, role TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY(study_id,session_id,segment)
    );
    CREATE TABLE IF NOT EXISTS study_reviews (
      id TEXT PRIMARY KEY, study_id TEXT NOT NULL REFERENCES studies(id) ON DELETE CASCADE,
      result TEXT NOT NULL, observation TEXT NOT NULL, next_step TEXT NOT NULL,
      experiment TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS study_reviews_by_study ON study_reviews(study_id,created_at);
  `);
  database.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES('private_draft_scope',?)").run(randomUUID());
  installSampling(database);
  installMeasures(database);
  installPractice(database);
  installCycles(database);
  installEcho(database);
  installHypotheses(database);
  installNotebooks(database);
  installFeedback(database);
  installIdentity(database);
  installSpeakerAssignments(database);
  installSpeakerContract(database);
  if ([16,17].includes(Number(ver?.value))) upgradeEvidenceContract(database);
  installCoach(database);
  installSourceRevisions(database);
  installRelisten(database);
  installModelUse(database);
  installRounds(database);
  installDiscussion(database);
  installAgreements(database);
  installHandoffs(database);
  database.exec(`CREATE INDEX IF NOT EXISTS idx_mark_facts ON facts(dept_tag,session_id) WHERE dept_tag IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_mark_judgments ON judgments(dept_tag,session_id) WHERE dept_tag IS NOT NULL;`);
  installJourney(database);
  database.exec("CREATE INDEX IF NOT EXISTS idx_analyses_search_time ON analyses(created_at DESC)");
  database.exec(`CREATE TABLE IF NOT EXISTS reference_holds(
    item_id TEXT NOT NULL,item_type TEXT NOT NULL,session_id TEXT NOT NULL,analysis_id TEXT,
    purpose TEXT NOT NULL CHECK(purpose IN ('speech','event','action')),
    reason TEXT NOT NULL,held_at TEXT NOT NULL,rechecked_at TEXT,
    PRIMARY KEY(item_type,item_id,purpose)
  ); CREATE INDEX IF NOT EXISTS reference_held_session ON reference_holds(session_id);`);

  for(const table of ["facts","judgments","actions"]){
    const speech=table!=="actions";
    database.exec(`CREATE TRIGGER IF NOT EXISTS rechecked_${table}
      AFTER UPDATE OF review_note${speech?",speech_note":""} ON ${table}
      WHEN (length(trim(NEW.review_note))>0 AND OLD.review_note IS NOT NEW.review_note)
        ${speech?"OR (NEW.speech_note IS NOT NULL AND OLD.speech_note IS NOT NEW.speech_note)":""}
      BEGIN UPDATE reference_holds SET rechecked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE item_type='${table}' AND item_id=NEW.id AND session_id=NEW.session_id
        AND analysis_id IS NEW.analysis_id AND rechecked_at IS NULL
        AND (length(trim(NEW.review_note))>0 OR purpose='speech'); END;`);
  }

  if(ver&&Number(ver.value)<32)upgradeSpeakerContract(database);
  if(ver&&Number(ver.value)<35)recoverMarks(database);
  installConflictProofs(database);
  installClarificationProofs(database);
  installSamePerson(database);
  upgradeAssignments(database);
  const scopeChanged=upgradeIdentities(database);
  if(scopeChanged)holdOffLabelBindings(database);
  installAttribution(database);
  installBriefReminders(database);
  if(ver&&Number(ver.value)<40){
    upgradeRecordContract(database);
    database.exec("INSERT INTO meta(key,value) VALUES('speaker_rollup_dirty','1') ON CONFLICT(key) DO UPDATE SET value='1'");
  }
  const onCommit=installMaterialGuards(database);
  if(ver&&scopeChanged)suspendMisattributedInsights(database);
  if (!ver) {
    database.prepare("INSERT INTO meta(key, value) VALUES(?, ?)").run("schema_version", SCHEMA_VERSION);
    database.prepare("INSERT INTO meta(key, value) VALUES(?, ?)").run("created_at", nowIso());
  } else if (Number(ver.value) < Number(SCHEMA_VERSION)) {
    database.prepare("UPDATE meta SET value = ? WHERE key = ?").run(SCHEMA_VERSION, "schema_version");
  }
  return onCommit;
}

const workspaces=new WeakMap();
export function workspaceId(database=openDb()) {
  if(!workspaces.has(database)){
    const {value}=database.prepare("SELECT value FROM meta WHERE key='private_draft_scope'").get();
    const file=database.prepare("PRAGMA database_list").get().file;
    const identity=[value,file&&fs.realpathSync(file),process.env.CDD_DEMO==="1"];
    workspaces.set(database,createHash("sha256").update(JSON.stringify(identity)).digest("hex"));
  }
  return workspaces.get(database);
}

export function openDb() {
  if (db) return db;
  const cfg = ensureDataDirs();
  db = new DatabaseSync(cfg.dbPath);
  try {

    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").get()){
      const version=db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value;
      if(version!=null && (!/^\d+$/.test(version)||Number(version)>Number(SCHEMA_VERSION)))
        throw new Error("资料库版本不匹配。请使用配套版本，当前程序未升级或降级此库。");
    }
    db.exec(SCHEMA);
    db.exec("BEGIN IMMEDIATE");
    const onCommit=migrate(db);
    db.exec("COMMIT");
    onCommit?.();
  } catch (error) {
    if(db.isTransaction)db.exec("ROLLBACK");
    closeDbForTests();
    throw error;
  }
  return db;
}

export function closeDbForTests() {
  if (db) {
    try { db.close(); } catch {}
    db = undefined;
  }
}

export function nowIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}+08:00`;
}

export function newId(prefix = "") {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function contentHash(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex").slice(0, 16);
}

export function getSetting(key, fallback = null) {
  const row = openDb().prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
}

export function setSetting(key, value) {
  openDb().prepare(`
    INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), nowIso());
  return value;
}

export function schemaVersion() {
  const row = openDb().prepare("SELECT value FROM meta WHERE key = ?").get("schema_version");
  return row ? row.value : null;
}

export function ensureOriginalExport(sessionId) {
  const cfg = getConfig();
  const database = openDb();
  const session = database.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!session) return null;
  const canonical = session.original_text ?? "";
  let out = session.original_export_path;
  if (!out) {
    const safe = (session.source_filename || "transcript.txt").replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]+/g, "_");
    out = path.join(cfg.filesDir, "originals", `${sessionId}-${safe}`);
  }
  let needWrite = true;
  if (fs.existsSync(out)) {
    try {
      const disk = fs.readFileSync(out, "utf8");
      needWrite = disk !== canonical;
    } catch {
      needWrite = true;
    }
  }
  if (needWrite) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, canonical, "utf8");
  }
  if (session.original_export_path !== out) {
    database.prepare("UPDATE sessions SET original_export_path = ?, updated_at = ? WHERE id = ?")
      .run(out, nowIso(), sessionId);
  }
  return out;
}

export function ensureAnalysisExport(sessionId, analysisId = null, {repairCurrent=false}={}) {
  const cfg = getConfig();
  const database = openDb();
  let analysis;
  if(repairCurrent){

    analysis=database.prepare(`SELECT a.* FROM analyses a JOIN sessions s ON s.id=a.session_id
      WHERE a.id=? AND s.id=? AND s.in_rollup=1 AND s.archived_at IS NULL AND s.temporary_view=0
        AND a.status='committed' AND a.id=coalesce(nullif(s.current_analysis_id,''),
          (SELECT id FROM analyses WHERE session_id=s.id AND status='committed' AND content_md IS NOT NULL
            ORDER BY version DESC LIMIT 1))`).get(analysisId,sessionId);
  }else if (analysisId) {
    analysis = database.prepare("SELECT * FROM analyses WHERE id = ?").get(analysisId);
  } else {
    analysis = database.prepare(
      "SELECT * FROM analyses WHERE session_id = ? AND content_md IS NOT NULL AND content_md != '' ORDER BY version DESC LIMIT 1"
    ).get(sessionId);
  }
  if (!analysis?.content_md) return null;
  const out = path.join(cfg.filesDir, "analyses", `${sessionId}-v${analysis.version}.md`);
  let needWrite = true;
  if (fs.existsSync(out)) {
    try {
      needWrite = fs.readFileSync(out, "utf8") !== analysis.content_md;
    } catch {
      needWrite = true;
    }
  }
  if (needWrite) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, analysis.content_md, "utf8");
  }
  if(!repairCurrent)database.prepare("UPDATE sessions SET analysis_export_path = ?, updated_at = ? WHERE id = ?")
    .run(out, nowIso(), sessionId);
  return out;
}

export function exportSessionFiles(sessionId) {
  ensureOriginalExport(sessionId);
  ensureAnalysisExport(sessionId);
  return openDb().prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
}

export function getStats() {
  const database = openDb();
  const sessions = database.prepare("SELECT COUNT(*) AS c FROM sessions WHERE archived_at IS NULL").get().c;
  const committed = database.prepare("SELECT COUNT(*) AS c FROM sessions WHERE in_rollup = 1").get().c;
  const drafts = database.prepare("SELECT COUNT(*) AS c FROM sessions WHERE status = 'draft'").get().c;
  const temporary = database.prepare("SELECT COUNT(*) AS c FROM sessions WHERE temporary_view = 1 AND archived_at IS NULL").get().c;
  const people = database.prepare("SELECT COUNT(*) AS c FROM people").get().c;
  const depts = database.prepare("SELECT COUNT(*) AS c FROM departments").get().c;
  const pending = database.prepare("SELECT COUNT(*) AS c FROM pending_confirmations WHERE status = 'pending'").get().c;
  const facts = database.prepare("SELECT COUNT(*) AS c FROM facts WHERE in_rollup = 1 AND dept_tag IS NULL AND NOT EXISTS(SELECT 1 FROM attribution_bindings a WHERE a.item_id=facts.id AND a.held=1)").get().c;
  const insights = database.prepare("SELECT COUNT(*) AS c FROM insights WHERE status != 'ignored'").get().c;
  return { sessions, committed, drafts, temporary, people, depts, pending, facts, insights };
}
