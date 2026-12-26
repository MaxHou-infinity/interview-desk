import { bindSources } from "./provenance.js";
import {speakerOwners} from "./identity.js";

import { holdUnverified, registerLegacyItems, retireLegacyItems } from "./review.js";
import { openDb, newId, nowIso, ensureAnalysisExport } from "./db.js";

import { parseLegacyDiagnosis } from "./legacy-parse.js";

let _recompute = null;
let _recordVersion = null;

export function registerLegacyHooks({ recompute, recordVersion }) {
  _recompute = recompute || null;
  _recordVersion = recordVersion || null;
}

export function listKnownHistoryCatalog(){ return []; }

const parseCache = new Map();

function latestLegacyAnalysis(db, sessionId) {
  return db.prepare(
    "SELECT * FROM analyses WHERE session_id = ? AND prompt_version='legacy-import-undecided' AND content_md IS NOT NULL ORDER BY version DESC LIMIT 1"
  ).get(sessionId);
}

function getParsed(analysis) {
  const cached = parseCache.get(analysis.id);
  if (cached && cached.md===analysis.content_md) return cached.parsed;
  const parsed = parseLegacyDiagnosis(analysis.content_md, { counterpartyNames: [] });
  parseCache.set(analysis.id, {md:analysis.content_md,parsed});
  return parsed;
}

export function clearLegacyParseCache() {
  parseCache.clear();
}

function rosterIndex(db) {
  const people = db.prepare("SELECT * FROM people").all();
  const byName = new Map();
  for (const p of people) {
    if (!byName.has(p.name)) byName.set(p.name, []);
    byName.get(p.name).push(p);
  }
  const byId=new Map(people.map(p=>[p.id,p])),owners=speakerOwners(db);
  return sessionId=>{
    const bindings=owners.get(sessionId);
    if(!bindings)return byName;
    return {get(name){
      if(!bindings.has(name))return byName.get(name);
      const owner=byId.get(bindings.get(name));
      return owner && byName.get(owner.name)?.length===1 && !(byName.get(name)?.length>1)?[owner]:[];
    }};
  };
}

export function captureLegacyOwners(db,resolve) {
  const save=db.prepare("INSERT OR IGNORE INTO speaker_owners(session_id,label,person_id) VALUES(?,?,?)");
  for(const s of db.prepare("SELECT id FROM sessions WHERE temporary_view=1").iterate()){
    const a=latestLegacyAnalysis(db,s.id);
    if(!a)continue;
    const parsed=getParsed(a);
    const labels=new Set([...(parsed.participantsGuess||[]).map(r=>r.name),...parsed.items.map(r=>r.speakerLabel)]);
    for(const label of labels){
      if(!label)continue;
      const hit=resolve(label);
      if(hit.via==="name" || hit.ambiguous)save.run(s.id,label,hit.person?.id || null);
    }
  }
}

function resolveParticipants(parsed, byName) {
  const participants = [];
  for (const g of parsed.participantsGuess || []) {
    const hits = byName.get(g.name) || [];
    if (hits.length === 1) participants.push({ person: hits[0], originalLabel:g.name, aliases: g.aliases || [], source: g.source });
  }
  return participants;
}

function makeSpeakerResolver(participants, byName, guessed = []) {
  const localAlias = new Map();
  for (const p of participants) for (const a of p.aliases) localAlias.set(String(a).toLowerCase(), p.originalLabel);

  const guessAlias = new Map();
  for (const g of guessed) for (const a of g.aliases || []) guessAlias.set(String(a).toLowerCase(), g.name);
  return (item) => {
    if (item.speakerRole === "max") return "访谈人";
    if (item.speakerLabel) {
      const hits = byName.get(item.speakerLabel) || [];
      if (hits.length === 1) return item.speakerLabel;
      const viaAlias = localAlias.get(String(item.speakerLabel).toLowerCase()) || guessAlias.get(String(item.speakerLabel).toLowerCase());
      if (viaAlias) return viaAlias;
      return item.speakerLabel;
    }

    return null;
  };
}

function withTitle(it) {
  return it.title ? it.title + "：" + it.content : it.content;
}

export function getLegacySessionDetail(sessionId) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return null;
  const analysis = latestLegacyAnalysis(db, sessionId);
  if (!analysis) return null;
  const parsed = getParsed(analysis);
  const byName=rosterIndex(db)(sessionId);
  const participants = resolveParticipants(parsed, byName);
  const resolveSpeaker = makeSpeakerResolver(participants, byName, parsed.participantsGuess || []);
  return {
    sessionId,
    analysisId: analysis.id,
    analysisVersion: analysis.version,
    format: parsed.format,
    title: parsed.title,
    conclusion: parsed.conclusion,
    sections: parsed.sections,
    participants: participants.map((p) => ({
      id: p.person.id, name: p.person.name, dept_l1: p.person.dept_l1 || null, dept_l2: p.person.dept_l2 || null, source: p.source, aliases: p.aliases,
    })),
    participantsGuess: parsed.participantsGuess,
    items: parsed.items.map((it) => ({ ...it, speaker: resolveSpeaker(it) })),
    scores: parsed.scores,
    warnings: parsed.warnings,
  };
}

export function loadLegacySandboxData(db, { talkRatioFor = null } = {}) {
  const sessions = db.prepare(
    "SELECT * FROM sessions WHERE temporary_view = 1 AND archived_at IS NULL ORDER BY date, created_at"
  ).all();
  const out = {
    sessions: [], facts: [], judgments: [], actions: [], scores: [],
    strengths: [], improvements: [], pendingItems: [], links: [], talkRatios: {}, legacySessionIds: [],
  };
  if (!sessions.length) return null;
  const namesFor=rosterIndex(db);

  for (const s of sessions) {
    const byName=namesFor(s.id);
    const analysis = latestLegacyAnalysis(db, s.id);
    if (!analysis) continue;
    const parsed = getParsed(analysis);
    const participants = resolveParticipants(parsed, byName);
    const resolveSpeaker = makeSpeakerResolver(participants, byName, parsed.participantsGuess || []);

    for (const it of parsed.items) {
      const base = {
        id: "lg:" + s.id + ":" + it.order,
        session_id: s.id,
        content: it.content,
        title: it.title || null,
        speaker: resolveSpeaker(it),
        timepoint: it.timepoints.join(" ") || null,
        source_ref: (it.bucket === "insight" ? "人性洞察 · " : "") + it.source_ref,
        dept_tag: null,
        origin: "legacy",
        human_edited: 0,
        in_rollup: 1,
      };
      if (it.bucket === "fact") out.facts.push({ ...base, kind: "other" });
      else if (it.bucket === "judgment" || it.bucket === "insight") out.judgments.push(base);
      else if (it.bucket === "action" || it.bucket === "promise") {
        out.actions.push({
          id: base.id, session_id: s.id, kind: it.bucket === "promise" ? "promise" : (it.kind || "other"),
          content: it.content, status: "open", origin: "legacy", source_ref: it.source_ref,
        });
      } else if (it.bucket === "pending") out.pendingItems.push({ session_id: s.id, date: s.date, session: s.title, content: withTitle(it) });
      else if (it.bucket === "strength") out.strengths.push({ session_id: s.id, date: s.date, session: s.title, content: withTitle(it) });
      else if (it.bucket === "improvement") out.improvements.push({ session_id: s.id, date: s.date, session: s.title, content: withTitle(it) });

    }
    for (const sc of parsed.scores) {
      out.scores.push({ session_id: s.id, dimension: sc.dimension, score: sc.score, rationale: sc.rationale });
    }
    for (const p of participants) out.links.push({ session_id: s.id, person_id: p.person.id, role: "legacy_title_exact" });
    out.sessions.push({ id: s.id, date: s.date, title: s.title, framework_tag: s.framework_tag, history_import: 1, temporary_view: 1 });
    out.legacySessionIds.push(s.id);
    const tr = talkRatioFor ? talkRatioFor(s.id) : null;
    if (tr) out.talkRatios[s.id] = tr;
  }
  if (!out.sessions.length) return null;
  return out;
}

export function promoteLegacySession(sessionId, { changedBy = "本机界面" } = {}) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return { ok: false, error: "not_found" };
  if (!s.temporary_view) return { ok: false, error: "not_temporary", message: "该场不是临时查看场次，无需纳入" };
  if (Number(s.in_rollup) === 1) return { ok: false, error: "already_in_rollup", message: "该场已在累计" };
  const analysis = latestLegacyAnalysis(db, sessionId);
  if (!analysis) return { ok: false, error: "no_analysis", message: "该场没有可用的诊断稿" };
  const parsed = getParsed(analysis);
  const byName=rosterIndex(db)(sessionId);
  const participants = resolveParticipants(parsed, byName);
  const resolveSpeaker = makeSpeakerResolver(participants, byName, parsed.participantsGuess || []);
  const t = nowIso();
  const counts = { facts: 0, judgments: 0, actions: 0, scores: 0, links: 0 };

  db.exec("BEGIN");
  try {
    const insFact = db.prepare(
      "INSERT INTO facts(id, session_id, content, title, speaker, kind, timepoint, source_ref, in_rollup,"
      + " analysis_id, analysis_version, human_edited, draft_state, origin, created_at, updated_at)"
      + " VALUES(?, ?, ?, ?, ?, 'other', ?, ?, 1, ?, ?, 0, NULL, 'legacy', ?, ?)"
    );
    const insJdg = db.prepare(
      "INSERT INTO judgments(id, session_id, content, title, speaker, based_on, timepoint, source_ref, in_rollup,"
      + " analysis_id, analysis_version, human_edited, draft_state, origin, created_at, updated_at)"
      + " VALUES(?, ?, ?, ?, ?, NULL, ?, ?, 1, ?, ?, 0, NULL, 'legacy', ?, ?)"
    );
    const insAct = db.prepare(
      "INSERT INTO actions(id, session_id, analysis_id, analysis_version, kind, content, source_ref, origin, in_rollup, human_edited, draft_state, created_at, updated_at)"
      + " VALUES(?, ?, ?, ?, ?, ?, ?, 'legacy', 1, 0, NULL, ?, ?)"
    );
    for (const it of parsed.items) {
      const speaker = resolveSpeaker(it);
      const tp = it.timepoints.join(" ") || null;
      if (it.bucket === "fact") {
        insFact.run(newId("fact"), sessionId, it.content, it.title || null, speaker, tp, it.source_ref, analysis.id, analysis.version, t, t);
        counts.facts++;
      } else if (it.bucket === "judgment" || it.bucket === "insight") {
        insJdg.run(newId("jdg"), sessionId, it.content, it.title || null, speaker, tp, (it.bucket === "insight" ? "人性洞察 · " : "") + it.source_ref, analysis.id, analysis.version, t, t);
        counts.judgments++;
      } else if (it.bucket === "action" || it.bucket === "promise") {
        insAct.run(newId("act"), sessionId, analysis.id, analysis.version, it.bucket === "promise" ? "promise" : (it.kind || "other"), it.content, it.source_ref, t, t);
        counts.actions++;
      }
    }
    for (const sc of parsed.scores) {
      db.prepare("INSERT INTO scores(id, session_id, analysis_id, dimension, score, rationale, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)")
        .run(newId("sc"), sessionId, analysis.id, sc.dimension, sc.score, sc.rationale, t);
      counts.scores++;
    }
    for (const p of participants) {
      const exists = db.prepare("SELECT 1 FROM session_people WHERE session_id = ? AND person_id = ?").get(sessionId, p.person.id);
      if (!exists) {
        db.prepare("INSERT INTO session_people(session_id, person_id, role) VALUES(?, ?, 'legacy_title_exact')").run(sessionId, p.person.id);
        counts.links++;
      }
    }
    db.prepare("UPDATE analyses SET status = 'committed' WHERE id = ?").run(analysis.id);
    db.prepare(
      "UPDATE sessions SET temporary_view = 0, in_rollup = 1, status = 'committed', framework_tag = 'legacy', current_analysis_id = ?,"
      + " promoted_at = ?, updated_at = ? WHERE id = ?"
    ).run(analysis.id, t, t, sessionId);
    bindSources(db, analysis.id);
    holdUnverified(db, sessionId);
    registerLegacyItems(db,sessionId);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }

  if (_recordVersion) {
    _recordVersion({
      entityType: "session",
      entityId: sessionId,
      sessionId,
      before: { temporary_view: 1, in_rollup: 0, status: s.status },
      after: { temporary_view: 0, in_rollup: 1, status: "committed", origin: "legacy" },
      changedBy,
      reason: "历史诊断稿原样纳入累计（旧稿解析，不重新分析；可撤回）",
    });
  }
  if (_recompute) _recompute();
  return {
    ok: true,
    sessionId,
    counts,
    participants: participants.map((p) => ({ id: p.person.id, name: p.person.name, dept_l1: p.person.dept_l1 || null, source: p.source })),
    note: "已纳入历史场次并保留原分数。陈述、判断、行动和承诺均待核实，可在单场页查看。",
  };
}

export function demoteLegacySession(sessionId, { changedBy = "本机界面" } = {}) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return { ok: false, error: "not_found" };
  if (Number(s.in_rollup) !== 1 || !s.promoted_at) {
    return { ok: false, error: "not_promoted", message: "该场不是通过「原样纳入累计」进来的，不能用撤回" };
  }
  const analysis = latestLegacyAnalysis(db, sessionId);
  if (!analysis || analysis.id!==s.current_analysis_id || analysis.status!=="committed")
    return {ok:false,error:"not_promoted",message:"当前累计版本并非原始旧稿，请在版本记录中核对。"};
  const t = nowIso();
  const counts = { facts: 0, judgments: 0, actions: 0, scores: 0, links: 0 };
  db.exec("BEGIN");
  try {
    retireLegacyItems(db,sessionId);
    counts.facts = db.prepare("DELETE FROM facts WHERE session_id = ? AND origin = 'legacy'").run(sessionId).changes;
    counts.judgments = db.prepare("DELETE FROM judgments WHERE session_id = ? AND origin = 'legacy'").run(sessionId).changes;
    counts.actions = db.prepare("DELETE FROM actions WHERE session_id = ? AND origin = 'legacy'").run(sessionId).changes;
    if (analysis) {
      counts.scores = db.prepare("DELETE FROM scores WHERE session_id = ? AND analysis_id = ?").run(sessionId, analysis.id).changes;
      db.prepare("UPDATE analyses SET status = 'draft' WHERE id = ?").run(analysis.id);
    }
    counts.links = db.prepare("DELETE FROM session_people WHERE session_id = ? AND role = 'legacy_title_exact'").run(sessionId).changes;
    db.prepare(
      "UPDATE sessions SET temporary_view = 1, in_rollup = 0, status = 'draft', framework_tag = 'legacy_temporary', current_analysis_id = NULL,"
      + " promoted_at = NULL, updated_at = ? WHERE id = ?"
    ).run(t, sessionId);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  if (_recordVersion) {
    _recordVersion({
      entityType: "session",
      entityId: sessionId,
      sessionId,
      before: { temporary_view: 0, in_rollup: 1, status: "committed" },
      after: { temporary_view: 1, in_rollup: 0, status: "draft" },
      changedBy,
      reason: "撤回历史稿原样纳入累计",
    });
  }
  if (_recompute) _recompute();
  return { ok: true, sessionId, counts, note: "已撤回：回到临时查看，累计视图已重算。" };
}

export function convertLegacyToNormal(sessionId, { changedBy = "本机界面" } = {}) {
  const db = openDb();
  const s = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return { ok: false, error: "not_found" };
  if (!s.temporary_view) return { ok: false, error: "not_temporary", message: "该场已是普通场次" };
  const t = nowIso();
  const note = String(s.note || "").replace(/^【待定处理下的临时查看[^】]*】/, "【历史稿导入】").replace(/，未重新分析。?/, "，旧稿保留为第 1 版。");
  db.prepare("UPDATE sessions SET temporary_view = 0, status = 'imported', framework_tag = 'legacy', note = ?, updated_at = ? WHERE id = ?").run(note, t, sessionId);
  if (_recordVersion) {
    _recordVersion({
      entityType: "session",
      entityId: sessionId,
      sessionId,
      before: { temporary_view: 1, status: s.status },
      after: { temporary_view: 0, status: "imported" },
      changedBy,
      reason: "临时查看转为普通场次，准备按新框架重新分析",
    });
  }
  return { ok: true, sessionId, note: "已转为普通场次。点「分析」将调用本机 agy 按新框架出第 2 版；旧稿保留为第 1 版。" };
}
