import {recordScope} from "./record-scope.js";
import {attributionStatus,bindAttribution} from "./attribution.js";
import {hasOpenConflict} from "./conflict-proof.js";
import {atomicEdit,changeItem} from "./item-changes.js";
import {editReferenceIssue} from "./edit-policy.js";
import {previewEvidenceImpact} from "./impact.js";
import {bindJourneySource} from "./journey.js";
import {modelUse,captureModelSources,restrictedModelInput} from "./model-use.js";
import {delivery} from "./insight-consent.js";
import {captureOwners,finishRoster,rosterPlan,safeForModel,authorizeRoster,recordRosterDecisions} from "./identity.js";
import {buildLabelResolver} from "./rollups.js";
import {carryScoreSource,materialHash,transcriptStamp,materialSnapshot,materialIssue,materialStatus} from "./analysis-materials.js";
import { isStrictReport, projectAction, projectActions } from "./action-state.js";
import { isNonObligationKind } from "./parse-facts.js";
import { checkRecord, sealRecord, eventIssue } from "./event-record.js";
import {bindSpeaker,speakerMatcher} from "./speaker-match.js";
import { utteranceAttribution, utteranceClassification } from "./utterance.js";
import { evidenceGraph } from "./lineage.js";
import { uncertainty, directSupportIssue, sourceKey } from "./source-policy.js";
import { sourceTrace, bindAgreements, obsoleteDate, bindSources, basisResolver, localOnlyReason, pauseRelated, stashReviewNote } from "./provenance.js";
import { syncReportSpeakers, suspendInsights, matchingOriginal, retiredOriginal, rememberOrigin, recheckLegacyOrigin, recheckAnalysisOrigin, availableEvidence, holdUnverified, reviewedRows, retireStaleClarifications, legacyDeadlineMismatch } from "./review.js";
import fs from "node:fs";
import path from "node:path";
import { openDb, newId, nowIso, getStats, ensureOriginalExport, ensureAnalysisExport, contentHash } from "./db.js";
import { rollupWrite, updateRollupAction, recomputeRollups, getRollup, getComputedViews, getTalkRatioForSession, getParsedTranscript, parsedTranscriptOf } from "./views.js";
import { APP_VERSION, getConfig, ensureDataDirs } from "./config.js";
import { createHash, randomUUID } from "node:crypto";
import { getAgyStatus, renderClarifications, buildAnalysisPrompt } from "./agy.js";
import { runModelTask } from "./model-task.js";
import { startJob, updateJob, finishJob, getActiveJob } from "./jobs.js";
import { analysisHeadersFor, getSessionCurrentAnalysis, getSessionCandidate, computeCandidateDiff, candidateSummaryLine } from "./analysis-state.js";
import { validationFor, parseBasedOn, timepointIndex } from "./evidence.js";
import {resolveReferences,reviewReferenceIssue,storedTimepoint} from "./time-reference.js";
import { parseFactsAndJudgments, normalizeSpeakerLabel, parseStrengthsAndImprovements, parsePendingReviewItems, parseFollowupPlan, transcriptWordingIssue, promiseScopeIssue, promiseSourceConditional } from "./parse-facts.js";
import { parseScoreTable, parseScoreList, splitMdRow, isSeparatorRow, scoreNumber, withScoreReasons, parseV12Scores } from "./score-parse.js";
import { sourceNotes, unsupportedPhrase } from "./source-notes.js";
import { actionDue, scopedActionDue, sourceDateDisagrees } from "./action-date.js";
import { parseRosterText } from "./admin.js";
import { linkAiReportedConflicts, registerLinksHooks, clarificationInput, applyNameClarifications } from "./links.js";
import {
  syncAdoptedSpeakers,
  afterAnalysisPeoplePipeline,
  registerRollupRecompute,
  resolveSpeakerKey,
  relinkSessionsToRoster,
  linkSessionForEditedSpeaker,
  isSelfLabel,
} from "./people.js";

registerRollupRecompute(recomputeRollups);

function writeOriginalExport(sessionId, filename, content) {
  const cfg = ensureDataDirs();
  const safe = (filename || "transcript.txt").replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]+/g, "_");
  const out = path.join(cfg.filesDir, "originals", `${sessionId}-${safe}`);
  fs.writeFileSync(out, content, "utf8");
  return out;
}

export function cleanupGenericLabelArtifacts() {
  const db = openDb();
  const generic = ["未标注说话人", "对方", "他", "她", "他们", "她们"];
  const ph = generic.map(() => "?").join(",");
  const t = nowIso();
  let removed = 0;
  let closed = 0;
  db.exec("BEGIN");
  try {
    removed = db.prepare("DELETE FROM person_aliases WHERE alias IN (" + ph + ")").run(...generic).changes;
    const rows = db.prepare("SELECT id, payload_json FROM pending_confirmations WHERE type = 'speaker_assign' AND status != 'dismiss'").all();
    for (const row of rows) {
      let label = "";
      try { label = JSON.parse(row.payload_json).label || ""; } catch { label = ""; }
      if (!generic.includes(label)) continue;
      closed += db.prepare("UPDATE pending_confirmations SET status = 'dismiss', decision_note = ?, resolved_at = ? WHERE id = ?")
        .run("通用标签不是人名，不能归到个人（系统自动关闭）", t, row.id).changes;
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { removed, closed };
}

function sessionScore(rows,scoring) {
  if (!rows.length) return null;
  const total = scoring.computeWeightedTotal(rows);
  return { status: total.status, score: total.score, message: total.message, missing: total.missing || [], unmatched: total.unmatched || [] };
}

function pendingCounts(db){
  const counts=new Map();
  for(const row of db.prepare("SELECT payload_json FROM pending_confirmations WHERE status='pending'").iterate()){
    let x;
    try{x=JSON.parse(row.payload_json);}catch{continue;}
    const ids=new Set(Array.isArray(x?.sessionIds)?x.sessionIds:[]);
    ids.add(x?.sessionId);
    for(const id of ids)if(typeof id==="string"&&id)counts.set(id,(counts.get(id)||0)+1);
  }
  return counts;
}

const sessionOrder=sort=>(sort === "date_asc" ? "s.date ASC, s.created_at ASC"
    : sort === "updated" ? "s.updated_at DESC"
    : sort === "title" ? "s.title ASC"
    : "s.date DESC, s.created_at DESC")+", s.rowid";
const queryLike=q=>"%"+q.replace(/[\\%_]/g,c=>"\\"+c)+"%";
const searchClause="(s.title LIKE ? ESCAPE '\\' OR s.note LIKE ? ESCAPE '\\' OR s.source_filename LIKE ? ESCAPE '\\')";
export function listSessions(params={}){
  return sessionRows(params);
}
function sessionRows({ includeTemporary = true, q = "", status = "", rollup = "", archived = false, from = "", to = "", sort = "date_desc" } = {},selection=null,headers=null) {
  const db = openDb();
  const where = [];
  const params = [];
  if(selection){
    if(!selection.length)return [];
    where.push("s.id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(selection));
  }
  if (!includeTemporary) where.push("s.temporary_view = 0");
  if (!archived) where.push("s.archived_at IS NULL");
  if (q) {
    const like = queryLike(q);
    where.push(searchClause);
    params.push(like, like, like);
  }
  if (status) { where.push("s.status = ?"); params.push(status); }
  if (rollup === "1") where.push("s.in_rollup = 1");
  if (rollup === "0") where.push("s.in_rollup = 0");
  if (from) { where.push("s.date >= ?"); params.push(from); }
  if (to) { where.push("s.date <= ?"); params.push(to); }
  const order=sessionOrder(sort);
  const rows = db.prepare(
    "SELECT s.id, s.date, s.title, s.status, s.source_filename, s.framework_tag,"
    + " s.history_import, s.temporary_view, s.in_rollup, s.created_at, s.updated_at, s.note,"
    + " s.archived_at, s.catalog_key, s.promoted_at, s.current_analysis_id,"
    + " (SELECT COUNT(*) FROM facts f WHERE f.session_id = s.id AND f.in_rollup = 1 AND NOT EXISTS(SELECT 1 FROM attribution_bindings b WHERE b.item_id=f.id AND b.held=1)) AS fact_count,"
    + " (SELECT COUNT(*) FROM judgments j WHERE j.session_id = s.id AND j.in_rollup = 1 AND NOT EXISTS(SELECT 1 FROM attribution_bindings b WHERE b.item_id=j.id AND b.held=1)) AS judgment_count,"
    + " (SELECT COUNT(*) FROM actions a WHERE a.session_id = s.id AND a.in_rollup = 1) AS action_count,"
    + " (SELECT COUNT(*) FROM analyses a WHERE a.session_id = s.id) AS analysis_count,"
    + " (SELECT MAX(a.version) FROM analyses a WHERE a.session_id = s.id AND a.content_md IS NOT NULL) AS latest_version,"
    + " (SELECT COUNT(*) FROM session_people sp WHERE sp.session_id = s.id) AS people_count"
    + (selection?"":", (SELECT length(s.original_text)) AS original_length")
    + " FROM sessions s"
    + (where.length ? " WHERE " + where.join(" AND ") : "")
    + " ORDER BY " + order
  ).all(...params);

  const versions=headers||analysisHeadersFor(rows);
  const scores=new Map();
  if (rows.length) {
    const all=db.prepare("SELECT session_id,analysis_id,dimension,score FROM scores WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY rowid");
    for(const score of all.iterate(JSON.stringify(rows.map(r=>r.id)))) {
      const latest=versions.get(score.session_id)?.latest;
      if(!latest || (score.analysis_id!=null && score.analysis_id!==latest.id))continue;
      if(!scores.has(score.session_id))scores.set(score.session_id,[]);
      scores.get(score.session_id).push(score);
    }
  }
  const materials=materialSnapshot(db);
  const pending=rows.length?pendingCounts(db):null;
  const scoring=scores.size?rollupScoring():null;
  for (const r of rows) {
    r.pending_count=pending.get(r.id)||0;
    const versionsForRow=versions.get(r.id);
    r.weighted=materialStatus(materials,versionsForRow.latest?.id).scoresStale?null:sessionScore(scores.get(r.id)||[],scoring);
    r.current_version=versionsForRow.current?.version ?? null;
    r.candidate_version=versionsForRow.candidate?.version ?? null;
  }
  return rows;
}

export function recentSessionRows(){
  const ids=openDb().prepare("SELECT id FROM sessions s WHERE s.archived_at IS NULL ORDER BY "+sessionOrder("")+" LIMIT 4").all();
  return sessionRows({},ids.map(x=>x.id));
}
const pageSize=30;
export function listSessionPage(input={}){
  const {q="",sort="date_desc",filter="all",page=1}=input||{};
  const counts={all:0,rollup:0,candidate:0,pending:0,imported:0,temporary:0,failed:0,archived:0};
  if(!input || typeof input!=="object" || Array.isArray(input) ||
    !Number.isSafeInteger(page) || page<1 || !["date_asc","date_desc","updated","title"].includes(sort) ||
    typeof filter!=="string" || !Object.hasOwn(counts,filter) ||
    typeof q!=="string" || q.includes("\0") || q.length>240)
    return {ok:false,status:400,message:"请检查访谈筛选条件、检索词和页码。"};
  const db=openDb(),like=queryLike(q);
  const version=db.prepare("PRAGMA data_version"),start=version.get().data_version;
  const rows=db.prepare("SELECT id,status,temporary_view,in_rollup,archived_at,current_analysis_id FROM sessions s "+
    (q?"WHERE "+searchClause:"")+" ORDER BY "+sessionOrder(sort)).all(...(q?[like,like,like]:[]));
  const headers=analysisHeadersFor(rows);
  const ids=[];
  for(const row of rows){
    const temp=!!row.temporary_view,roll=!!row.in_rollup;
    const groups=row.archived_at!==null ? ["archived"]:["all"];
    if(row.archived_at===null){
      if(temp)groups.push("temporary");
      if(roll)groups.push("rollup");
      if(!temp&&!roll){
        groups.push("pending");
        if(["draft","imported"].includes(row.status))groups.push("imported");
      }
      if(headers.get(row.id)?.candidate)groups.push("candidate");
      if(row.status==="failed")groups.push("failed");
    }
    for(const key of groups)counts[key]++;
    if(groups.includes(filter))ids.push(row.id);
  }
  const total=ids.length,pages=Math.max(1,Math.ceil(total/pageSize)),current=Math.min(pages,page);
  const slice=ids.slice((current-1)*pageSize,current*pageSize);
  const sessions=sessionRows({archived:filter==="archived",sort},slice,headers).map(r=>({
    id:r.id,date:r.date,title:r.title,status:r.status,temporary_view:r.temporary_view,
    history_import:r.history_import,in_rollup:r.in_rollup,note:r.note,updated_at:r.updated_at,
    archived_at:r.archived_at,people_count:r.people_count,pending_count:r.pending_count,
    fact_count:r.fact_count,judgment_count:r.judgment_count,analysis_count:r.analysis_count,
    candidate_version:r.candidate_version,weighted:r.weighted
  }));
  if(version.get().data_version!==start)return {ok:false,status:409,message:"访谈资料有更新，请重试。"};
  return {ok:true,sessions,total,counts,page:current,pages,pageSize};
}

export function getSession(id, {historyMaterials=false}={}) {
  const db = openDb();
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return null;

  const { original_text, ...sessionPublic } = session;
  const analyses = db.prepare(
    "SELECT id, session_id, version, status, prompt_version, model_requested, model_resolved, error_reason, created_at, length(content_md) AS content_len FROM analyses WHERE session_id = ? ORDER BY version"
  ).all(id);
  const currentAnalysis = getSessionCurrentAnalysis(id);
  const candidateRow = getSessionCandidate(id,session,currentAnalysis);
  const candidateDiff = candidateRow ? computeCandidateDiff(id, candidateRow.id) : null;

  const parsed=parsedTranscriptOf(session);
  const index=timepointIndex(parsed);
  const materials=materialSnapshot(db);
  const match=speakerMatcher(db,id,parsed?.segments||[]);
  const priorSpeech=new Map(db.prepare("SELECT item_id,reason,held_at FROM speech_review_holds WHERE session_id=? ORDER BY id")
    .all(id).map(h=>[h.item_id,{reason:h.reason,heldAt:h.held_at}]));
  const reviewContext={parsed,index,materials,match,versions:new Map(analyses.map(a=>[a.id,a.prompt_version]))};
  const facts = db.prepare("SELECT * FROM facts WHERE session_id = ? AND (draft_state IS NULL OR draft_state != 'superseded') ORDER BY created_at").all(id)
    .map((r) => ({ ...r, evidence_validity: validationFor(id, r, index) }));
  const judgments = db.prepare("SELECT * FROM judgments WHERE session_id = ? AND (draft_state IS NULL OR draft_state != 'superseded') ORDER BY created_at").all(id)
    .map((r) => ({ ...r, evidence_validity: validationFor(id, r, index) }));
  const actions = projectActions(db,db.prepare("SELECT * FROM actions WHERE session_id = ? AND (draft_state IS NULL OR draft_state != 'superseded') ORDER BY created_at").all(id));
  const segments = parsed?.segments || [];
  const starts = new Set(segments.map(s => s.seconds).filter(Number.isFinite));
  const graph=evidenceGraph(db);
  const available = availableEvidence(db,graph);
  const basisIds=[...new Set([...facts,...judgments,...actions].flatMap(x=>parseBasedOn(x.based_on)))];
  const sources=new Map();
  if(basisIds.length) {
    const q=db.prepare("WITH ids AS (SELECT value FROM json_each(?)) "+
      "SELECT id,session_id,content,timepoint FROM facts WHERE id IN ids UNION ALL "+
      "SELECT id,session_id,content,timepoint FROM judgments WHERE id IN ids");
    for (const r of q.iterate(JSON.stringify(basisIds))) if(!sources.has(r.id))sources.set(r.id,r);
  }
  for(const [table,rows] of Object.entries({facts,judgments,actions})) for (const row of rows) {
    if(materials.blocked.has(row.id)) {
      row.in_rollup=0;
      row.draft_state="review";
      row.review_note="";
      row.review_warning=materialIssue(materials,table,row) || row.review_warning;
    }
    row.basisStamp=graph.basisStamp(row);
    row.canReview = Boolean(!isNonObligationKind(row.kind) && !isNonObligationKind(row.original_kind) && session.in_rollup && !session.archived_at && row.origin !== "clarification" &&
      currentAnalysis && row.analysis_id === currentAnalysis.id && (row.in_rollup || row.draft_state === "review"));
    row.local_only = localOnlyReason(table,row);
    const related = row.source_ref?.split(" · 同组观察 ")[1];
    const reference=resolveReferences(table,row,segments,{starts});
    row.indirectSource = Boolean(row.local_only || (!reference.explicit && related));
    row.reviewIssue = reviewIssue(db,table,row,session,reviewContext,reference);
    if(reference.issue && table!=="actions")
      row.evidence_validity={ok:false,reason:"bad_timepoint",message:reference.issue,hasTimepoint:reference.explicit};
    if (table!=="actions") {
      row.inOfficialRollup=available.has(row.id);
      row.eventIssue=eventIssue(row);
      row.speechCheck=row.speech_note ? JSON.parse(row.speech_note) : null;
      if(!row.speechCheck&&priorSpeech.has(row.id))row.speechHold=priorSpeech.get(row.id);
      const binding=attributionStatus(db,table,row,session);
      if(binding) row.attribution=binding;
      if (row.event_record && (row.inOfficialRollup||binding)) {
        const {issuer,source,kind,subject,independence}=JSON.parse(row.event_record);
        row.checkedRecord={issuer,source,kind,subject,independence};
      }
    }
    if(table!=="actions") delete row.event_record;
    const shown=!reference.explicit&&related
      ? resolveReferences(table,{content:related},segments,{starts}).matched : reference.matched;
    const cited = new Set(shown.map(s=>s.index));
    const project = ({speaker,timecode,text,index,speakerRaw,aliases}) => ({speaker,timecode,text,index,speakerRaw,aliases});
    row.excerpts = shown.map(project);
    row.context = segments.filter((_,i)=>!cited.has(i) && (cited.has(i-1)||cited.has(i+1))).map(project);
    if(table!=="actions")row.speechOptions=reference.matched.flatMap((s,i)=>utteranceAttribution(row,s,match)?[i]:[]);
    Object.assign(row,utteranceClassification(table,row,reference.matched,available.has(row.id),match));
    row.basis = parseBasedOn(row.based_on).map(id => {
      const source = sources.get(id);
      return {id, ...source, unavailable:!available.has(id),content:source?.content || "未能匹配依据 " + id};
    });
  }

  const scores = currentAnalysis
    ? db.prepare("SELECT * FROM scores WHERE session_id = ? AND (analysis_id = ? OR analysis_id IS NULL) ORDER BY created_at").all(id, currentAnalysis.id)
    : db.prepare("SELECT * FROM scores WHERE session_id = ? ORDER BY created_at").all(id);
  const people = db.prepare(`
    SELECT p.* FROM people p
    JOIN session_people sp ON sp.person_id = p.id
    WHERE sp.session_id = ?
  `).all(id);
  const talk = getTalkRatioForSession(id);

  const materialContext={materials};
  const currentMaterial=currentAnalysis ? materialStatus(materials,currentAnalysis.id) : null;
  if(candidateRow)materialContext.latestDraftId=candidateRow.id;
  if(historyMaterials){
    for(const a of analyses)if(a.content_len)a.material=materialState(session,a,materialContext);
  }
  return {
    session: { ...sessionPublic, has_original: Boolean(original_text && original_text.length) },
    analyses,
    facts,
    judgments,
    scores: withScoreReasons(scores, currentAnalysis?.content_md),
    weightedTotal: currentMaterial?.scoresStale
      ? {status:"stale",score:null,message:currentMaterial.scoreMessage}
      : computeWeightedTotal(scores),
    actions,
    people,
    talkRatio: talk,
    versionCount: analyses.length,
    historyCount:db.prepare("SELECT COUNT(*) n FROM versions WHERE session_id=?").get(id).n,
    currentAnalysisId: currentAnalysis ? currentAnalysis.id : null,
    currentMaterial,
    candidate: candidateRow ? {
      id: candidateRow.id,
      version: candidateRow.version,
      created_at: candidateRow.created_at,
      material:materialState(session,candidateRow,materialContext),
      summary: candidateSummaryLine(candidateDiff),
      diff: candidateDiff,
    } : null,
    activeJob: getActiveJob({ sessionId: id }) || null,
    pendingCount: pendingCounts(db).get(id)||0,
    legacy: Number(session.temporary_view) === 1 ? getLegacySessionDetail(id) : null,
  };
}

export function getOriginalText(sessionId) {
  const db = openDb();
  const s = db.prepare("SELECT original_text FROM sessions WHERE id = ?").get(sessionId);
  if (!s) return null;
  if (s.original_text == null) return null;
  ensureOriginalExport(sessionId);
  return s.original_text;
}

export function getAnalysisContent(sessionId, version = null, {readOnly=false}={}) {
  const db = openDb();
  let row;
  if (version != null) {
    row = db.prepare("SELECT * FROM analyses WHERE session_id = ? AND version = ?").get(sessionId, version);
  } else {
    row = db.prepare("SELECT * FROM analyses WHERE session_id = ? ORDER BY version DESC LIMIT 1").get(sessionId);
  }
  if (row?.content_md) {
    row.material=materialState(db.prepare("SELECT * FROM sessions WHERE id=?").get(sessionId),row);
    if(!readOnly)ensureAnalysisExport(sessionId,row.id);
    else if(row.status==="committed"&&row.material?.status!=="stale")
      ensureAnalysisExport(sessionId,row.id,{repairCurrent:true});
    row.reviewQuestions = parseFactsAndJudgments(row.content_md).questions;
    row.excludedFollowups = parseFollowupPlan(row.content_md).excluded;
    const parsed=getParsedTranscript(sessionId);
    row.sourceNotes = sourceNotes(row.content_md, parsed?.segments);
    if(sourceDateDisagrees(parsed?.header?.dateLine,db.prepare("SELECT date FROM sessions WHERE id=?").get(sessionId)?.date))
      row.sourceNotes.push({message:"来源文字稿标题日期与所选场次日期不同。相对期限不得换算，请核对日期；涉及冲突的相对期限暂不排期。"});
  }
  return row || null;
}

export function findDuplicateSession(content, excludeId = null) {
  const hash = contentHash(content);
  const row = openDb().prepare(
    "SELECT id, date, title, status, temporary_view, in_rollup FROM sessions WHERE content_hash = ? AND original_text = ? AND archived_at IS NULL AND id != ? ORDER BY created_at DESC LIMIT 1"
  ).get(hash, content, excludeId || "");
  return row || null;
}

export function importTranscript({ title, date, filename, content, note = "",requireUnique=false }) {
  const db=openDb(),id=newId("ses"),t=nowIso(),text=content??"";

  const nested=db.isTransaction;
  db.exec(nested?"SAVEPOINT transcript_import":"BEGIN IMMEDIATE");
  const finish=()=>db.exec(nested?"RELEASE transcript_import":"COMMIT");
  try{
    if(requireUnique){
      const existing=findDuplicateSession(text);
      if(existing){
        finish();
        return {ok:false,error:"duplicate_import",duplicate:existing,message:"这份文字稿刚刚已存档。若确实是另一场，请勾选另存。"};
      }
    }
    const originalPath=writeOriginalExport(id,filename,text);
    db.prepare(`
      INSERT INTO sessions(id,date,title,status,source_filename,original_text,original_export_path,note,
        framework_tag,history_import,temporary_view,in_rollup,created_at,updated_at,content_hash)
      VALUES(?,?,?,'imported',?,?,?,?,'new',0,0,0,?,?,?)
    `).run(id,date||t.slice(0,10),title||filename||"未命名场次",filename||null,text,originalPath,note,t,t,contentHash(text));
    bindJourneySource(db,id,text);
    finish();
  }catch(e){
    db.exec(nested?"ROLLBACK TO transcript_import; RELEASE transcript_import":"ROLLBACK");
    throw e;
  }
  return {...getSession(id),duplicateOf:requireUnique?null:findDuplicateSession(text,id)};
}

import {
  listKnownHistoryCatalog,

  getLegacySessionDetail,
  loadLegacySandboxData,
  promoteLegacySession,
  demoteLegacySession,
  convertLegacyToNormal,

  registerLegacyHooks,
  clearLegacyParseCache,
  captureLegacyOwners,
} from "./legacy.js";
export {
  listKnownHistoryCatalog,

  getLegacySessionDetail,
  loadLegacySandboxData,
  promoteLegacySession,
  demoteLegacySession,
  convertLegacyToNormal,

  clearLegacyParseCache,
} from "./legacy.js";
registerLegacyHooks({ recompute: recomputeRollups, recordVersion });
registerLinksHooks({ recompute: recomputeRollups });

import { FIXED_SCORE_DIMENSIONS, SUGGESTED_SCORE_WEIGHTS, suggestedWeightsMeta, computeWeightedTotal, weightedTotalStatus, getScoreWeights, setScoreWeights, validateWeights, resetScoreWeightsCache, rollupScoring } from "./scoring.js";
export { FIXED_SCORE_DIMENSIONS, SUGGESTED_SCORE_WEIGHTS, suggestedWeightsMeta, computeWeightedTotal, weightedTotalStatus, getScoreWeights, setScoreWeights, validateWeights, resetScoreWeightsCache } from "./scoring.js";

export function priorRollupSummary(options={}) {
  const db=openDb(),versions=[],included=[];
  const summary=readModelInput(db,policy=>filteredPrior(db,policy,{...options,versions,included}));
  if(typeof summary!=="string")return "（前序材料有变化，本轮未附带）";
  for(const version of versions)options.versions?.push(version);
  for(const ref of included)options.included?.push(ref);
  return summary;
}
function filteredPrior(db,policy,{excludeSessionId=null,versions=[],included=[]}={}) {
  const rows = db.prepare(`SELECT id,date,current_analysis_id FROM sessions
    WHERE in_rollup=1 AND archived_at IS NULL AND temporary_view=0 ORDER BY date,created_at`)
    .all().filter(r => r.id !== excludeSessionId && policy.allowsSession(r.id));
  if (!rows.length) return "（暂无已进入累计的前序分析）";

  const graph=evidenceGraph(db);
  const selected={},safe=safeForModel(db),resolve=recordScope(db);
  for (const table of ["facts","judgments"]) {

    selected[table]=reviewedRows(db,table).filter(x=>{
      const {person,self}=resolve(x);

      return (x.origin==="clarification"||person||self) && safe(x) && policy.allows(x) &&
        (!excludeSessionId || !graph.dependsOnSession(x.id,excludeSessionId));
    });
  }
  const representatives=graph.representatives([...selected.facts,...selected.judgments]);
  const blocks = ["以下为人工对照原件的前序记录，不能当成本场原文。判断仍是观点，不得据此推定人物特征。"];
  for (const [i, r] of rows.entries()) {
    const parts = [`### 前序 ${i + 1}. [${r.date || "?"}] (${r.id})`];
    for (const [table, label, prefix] of [["facts", "事实", "f"], ["judgments", "判断", "j"]]) {
      const lines = [];
      for (const item of selected[table]) {
        if (item.session_id!==r.id) continue;
        versions.push(graph.version(item.id));
        const text = item.content.replace(/\s+/g, " ").trim();
        if (!text || !representatives.has(item.id)) continue;
        included.push([item.id,graph.version(item.id),r.date]);
        const ref = item.id.split("_").pop().slice(0, 8);
        lines.push(`- [${prefix}:${ref}] [${item.origin==="clarification"?"已核业务原件 · 未归属个人":item.speaker || "未标注"}${item.attributedPersonId?" · 业务原件归属，非发言核实":""}] ${text} ${graph.description(item.id)}`);
      }
      if (lines.length) parts.push("#### 已核实" + label, ...lines);
    }
    if (parts.length > 1) blocks.push(parts.join("\n"));
  }
  return blocks.join("\n\n");
}

export { parseFactsAndJudgments, normalizeSpeakerLabel } from "./parse-facts.js";

export { parseScoreTable, parseScoreList, splitMdRow, isSeparatorRow, scoreNumber } from "./score-parse.js";

function humanEditedFlag(db, table, row) {
  if (Number(row.human_edited) === 1) return true;
  const et = table === "facts" ? "fact" : "judgment";
  const v = db.prepare("SELECT 1 AS x FROM versions WHERE entity_type = ? AND entity_id = ? LIMIT 1").get(et, row.id);
  return Boolean(v);
}

export function extractFactsAndJudgments(sessionId, contentMd, analysis = {}) {

  const keepScores = Boolean(analysis.keepScores || analysis.replace);
  const db = openDb();
  const t = nowIso();
  const analysisId = analysis.analysisId ?? null;
  const analysisVersion = analysis.version ?? null;
  const parsed = parseFactsAndJudgments(contentMd);
  const transcript = getParsedTranscript(sessionId);
  const segments = transcript?.segments || [];
  const starts = new Set(segments.map(s => s.seconds).filter(Number.isFinite));
  const strict = isStrictReport(db.prepare("SELECT prompt_version FROM analyses WHERE id=?").get(analysisId)?.prompt_version);
  const sessionDate = db.prepare("SELECT date FROM sessions WHERE id = ?").get(sessionId)?.date;
  const summary = { factCount: 0, judgmentCount: 0, replaced: 0, keptEdited: 0, rollupKept: 0, scoresCarried: false };

  db.exec("BEGIN");
  try {
    for (const table of ["facts", "judgments", "actions"]) {
      const et = table === "facts" ? "fact" : table === "judgments" ? "judgment" : "action";
      const prev = db.prepare("SELECT * FROM " + table + " WHERE session_id = ?").all(sessionId);
      for (const row of prev) {
        if (row.draft_state === "superseded") continue;
        if (Number(row.in_rollup) === 1 || row.draft_state === "review") { summary.rollupKept += 1; continue; }
        if (humanEditedFlag(db, table, row)) {
          if (row.draft_state !== "kept_previous") {
            db.prepare("UPDATE " + table + " SET draft_state = 'kept_previous', human_edited = 1 WHERE id = ?").run(row.id);
          }
          summary.keptEdited += 1;
          continue;
        }
        recordVersion({
          entityType: et,
          entityId: row.id,
          sessionId,
          before: row,
          after: null,
          changedBy: "系统（再分析）",
          reason: "再分析生成第 " + (analysisVersion ?? "?") + " 版：替换未被人工修改、未进累计的上一版草稿抽取（已归档）",
        });
        db.prepare("DELETE FROM " + table + " WHERE id = ?").run(row.id);
        summary.replaced += 1;
      }
    }

    const { items: parsedActions, excluded } = parseFollowupPlan(contentMd, sessionDate, starts, {strict});
    summary.questionCount = parsed.questions.length;
    summary.excludedFollowupCount = excluded.length;
    summary.linkedActionCount = parsedActions.filter(a => a.relatedAction).length;
    summary.actionCount = 0;
    const insFact = db.prepare(
      "INSERT INTO facts(id, session_id, content, speaker, kind, timepoint, source_ref, in_rollup," +
      " analysis_id, analysis_version, human_edited, draft_state, created_at, updated_at)" +
      " VALUES(?, ?, ?, ?, 'other', ?, ?, 0, ?, ?, 0, 'active', ?, ?)"
    );
    for (const f of parsed.facts) {
      insFact.run(newId("fact"), sessionId, f.content, f.speaker || null, storedTimepoint(f.content,starts), f.subsection || null, analysisId, analysisVersion, t, t);
      summary.factCount += 1;
    }
    const insJdg = db.prepare(
      "INSERT INTO judgments(id, session_id, content, speaker, based_on, timepoint, source_ref, in_rollup," +
      " analysis_id, analysis_version, human_edited, draft_state, created_at, updated_at)" +
      " VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, 'active', ?, ?)"
    );
    for (const j of parsed.judgments) {
      insJdg.run(newId("jdg"), sessionId, j.content, j.speaker || null,
        null,
        storedTimepoint(j.content,starts), j.subsection || null,
        analysisId, analysisVersion, t, t);
      summary.judgmentCount += 1;
    }

    const insAct = db.prepare(
      "INSERT INTO actions(id, session_id, analysis_id, analysis_version, kind, content, source_ref, due, origin, in_rollup, human_edited, draft_state, created_at, updated_at, local_only)"
      + " VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'analysis', 0, 0, 'active', ?, ?, ?)"
    );
    for (const a of parsedActions) {
      const source = a.relatedAction ? a.sub + "\n对应行动：" + a.relatedAction : a.sub;
      const {matched}=resolveReferences("actions",a,segments,{starts});
      const mismatch=sourceDateDisagrees(transcript?.header?.dateLine,sessionDate);
      const kind = strict&&a.kind==="promise"&&promiseSourceConditional(a.content,matched) ? "conditional" : a.kind;
      const due = strict ? (isNonObligationKind(kind)||a.proposal||mismatch ? null : scopedActionDue(a.content, sessionDate, matched, segments)) : actionDue(a.content, sessionDate);
      insAct.run(newId("act"), sessionId, analysisId, analysisVersion, kind, a.content, source || null, due, t, t,
        a.proposal ? "这是分析建议，仅供本场参考。请在达成明确约定后另行记录。" : null);
      summary.actionCount += 1;
    }

    bindSources(db, analysisId);
    if(strict) for(const table of ["facts","judgments","actions"]) {
      for(const row of db.prepare("SELECT * FROM "+table+" WHERE analysis_id=?").all(analysisId)) {
        const {matched,issue}=resolveReferences(table,row,segments,{starts});
        const wording=transcriptWordingIssue(row.content,matched);
        const dueWarning=table==="actions" && actionDue(row.content,sessionDate) && !row.due
          ? "期限未明确对应每项交付，或来源日期不一致。请逐项核对，当前不排期。" : null;
        const promiseWarning=table==="actions" ? promiseScopeIssue(row,matched,segments,sessionDate) : null;
        if(issue||wording||dueWarning||promiseWarning) db.prepare("UPDATE "+table+" SET review_warning=? WHERE id=?").run([row.review_warning,issue,wording,dueWarning,promiseWarning].filter(Boolean).join(" "),row.id);
      }
    }

    const prevScored = keepScores ? getSessionCurrentAnalysis(sessionId) : null;
    if (prevScored && !materialStatus(materialSnapshot(db),prevScored.id).scoresStale) {
      for (const sc of db.prepare("SELECT * FROM scores WHERE session_id = ? AND analysis_id = ?").all(sessionId, prevScored.id)) {
        db.prepare("INSERT INTO scores(id, session_id, analysis_id, dimension, score, rationale, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)")
          .run(newId("sc"), sessionId, analysisId, sc.dimension, sc.score, sc.rationale, t);
      }
      if(analysisId && analysisId!==prevScored.id)carryScoreSource(db,analysisId,prevScored.id);
      summary.scoresCarried = true;
    } else {
      for (const row of (strict ? parseV12Scores(contentMd,segments) : parseScoreTable(contentMd))) {
        db.prepare(
          "INSERT INTO scores(id, session_id, analysis_id, dimension, score, rationale, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)"
        ).run(newId("sc"), sessionId, analysisId, row.dimension, row.score, row.rationale, t);
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return summary;
}

const replacedDraft="此候选已被更新的分析取代，原有抽取条目可能已变化。请刷新后查看最新版本。";
function materialState(session,analysis,context={}){
  if(analysis.status==="draft"){

    if(!Object.hasOwn(context,"latestDraftId"))context.latestDraftId=getSessionCandidate(session.id,session,null)?.id;
    if(context.latestDraftId!==analysis.id)return {status:"stale",message:replacedDraft};
  }
  if(session.archived_at||session.temporary_view)
    return {status:"stale",message:"归档和临时查看中的分析不能采用。"};
  return materialStatus(context.materials || materialSnapshot(openDb()),analysis.id);
}
function recheckMaterials(session,analysis){
  const r=materialState(session,analysis);
  return r.status==="stale"?{ok:false,error:"stale_analysis_input",message:r.message}:null;
}

function readModelInput(db,fn){
  if(db.isTransaction)return fn(modelUse(db));
  const read=db.prepare("PRAGMA data_version"),before=read.get().data_version;
  db.exec("BEGIN");
  let input;
  try{input=fn(modelUse(db));}
  finally{db.exec("ROLLBACK");}
  return before===read.get().data_version?input:
    {ok:false,status:409,error:"stale_input",message:"核对时资料已变化，请重新预览。"};
}
function analysisInput(sessionId,replace,mode){
  const db=openDb();
  return readModelInput(db,policy=>buildModelInput(db,policy,sessionId,replace,mode));
}
function buildModelInput(db,policy,sessionId,replace,mode){
  if(!policy.allowsSession(sessionId))return restrictedModelInput();
  const s=db.prepare(`SELECT id,date,title,original_text,archived_at,temporary_view,in_rollup,current_analysis_id,
    (SELECT transcript FROM source_revisions WHERE session_id=s.id) AS sourceRevision FROM sessions s WHERE id=?`).get(sessionId);
  if(!s || s.archived_at || s.temporary_view || !s.original_text?.trim())return null;
  const versions=[],included=[];
  const summary=mode==="reviewed"?filteredPrior(db,policy,{excludeSessionId:sessionId,versions,included}):"（本轮仅分析本场，不附其他场次记录）";
  const corrections=replace?clarificationInput(sessionId):[];
  if(corrections.length&&!policy.allowsCorrections(sessionId))
    return {ok:false,error:"model_corrections_restricted",status:409,message:"澄清可能引用受限材料，未发送。可改为仅分析本场原文。"};
  const version=db.prepare("SELECT COALESCE(MAX(version),0)+1 AS n FROM analyses WHERE session_id=?").get(sessionId).n;
  const target=delivery(getConfig());
  const rubric=buildAnalysisPrompt({transcriptPath:"input.txt",outputPath:"output.md",priorSummary:summary,clarifications:corrections});
  const roster=replace||mode==="reviewed"?db.prepare("SELECT revision FROM roster_revision WHERE id=1").get().revision:null;
  const signature=createHash("sha256").update(JSON.stringify([s,target,version,mode,replace,rubric,versions,corrections,policy.revision,roster])).digest("hex");
  return {s,summary,corrections,version,model:target.model,configured:target.configured,signature,included,rubric,blockedSessions:policy.blockedSessions};
}

const analysisPreviews=new WeakMap();
const validPreview=(ticket,now=Date.now())=>ticket&&ticket.at<=now&&ticket.until>now&&ticket.deadline>performance.now();
function issuePreview(db,signature){
  const at=Date.now();
  const pending=analysisPreviews.get(db)||new Map();
  for(const [k,v] of pending)if(!validPreview(v,at))pending.delete(k);
  if(pending.size>=64)pending.delete(pending.keys().next().value);
  const inputRevision=randomUUID(),until=at+600000;
  pending.set(inputRevision,{signature,at,until,deadline:performance.now()+600000});
  analysisPreviews.set(db,pending);
  return {inputRevision,expiresAt:new Date(until).toISOString()};
}

export function previewAnalysis(sessionId,{mode="solo",replace=false}={}){
  if(!["solo","reviewed"].includes(mode))return {ok:false,message:"请选择分析范围。"};
  const input=analysisInput(sessionId,replace,mode);
  if(!input)return {ok:false,message:"本场缺少可用原文，或为归档、临时记录。"};
  if(input.ok===false)return input;
  const {s,summary,corrections,version,model,signature}=input;
  return {ok:true,mode,replace,version,model,title:s.title,transcript:s.original_text,
    configured:input.configured,inRollup:!!s.in_rollup,prompt:input.rubric,
    prior:mode==="reviewed"?summary:"",clarifications:corrections.length?renderClarifications(corrections):"",
    ...issuePreview(openDb(),signature),blockedSessions:input.blockedSessions};
}

export async function analyzeSession(sessionId, { replace = false, candidateOnly = false, mode, inputRevision, authorized } = {}) {
  const cfg = ensureDataDirs();
  const db = openDb();
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!session) return { ok: false, error: "not_found" };
  if (session.temporary_view) {
    return { ok: false, error: "temporary_view", message: "临时查看场次不跑新分析累计流程" };
  }

  if(getActiveJob({sessionId}))return {ok:false,error:"already_running",message:"这一场正在分析，已拦截重复提交。"};

  if(!["solo","reviewed"].includes(mode)||authorized!==true)
    return {ok:false,status:409,error:"preview_required",message:"请先预览本次材料并确认授权。"};
  const input=analysisInput(sessionId,replace,mode);
  if(input?.ok===false)return input;
  const pending=analysisPreviews.get(db),ticket=pending?.get(inputRevision);
  if(ticket&&!validPreview(ticket))pending.delete(inputRevision);
  if(!input||(!validPreview(ticket)||ticket.signature!==input.signature))
    return {ok:false,status:409,error:"stale_input",message:"本场材料或用途已变，或本次预览已使用、超过十分钟。请重新预览。"};
  const matchesInput=()=>input.signature===analysisInput(sessionId,replace,mode)?.signature;
  const agyStatus = getAgyStatus(cfg);
  if (!agyStatus.configured) {
    return {
      ok: false,
      error: "agy_not_configured",
      message: agyStatus.message,
      agyStatus,
    };
  }

  const wasInRollup = Number(input.s.in_rollup) === 1;

  const clarifications = input.corrections;
  if (replace && !wasInRollup) return { ok: false, error: "not_in_rollup", message: "这一场还没进累计，没有可替换的旧版" };
  if (replace && !clarifications.some((c) => c.status === "clarified")) return { ok: false, error: "no_clarifications", message: "还没有已确认的澄清；先在待核里澄清，再重新分析" };
  const version=input.version;
  const archives={
    promptPath:path.join(cfg.filesDir,"prompts",`${sessionId}-v${version}.md`),
    logFile:path.join(cfg.logsDir,`${sessionId}-v${version}.log`),
    outputPath:path.join(cfg.filesDir,"analyses",`${sessionId}-v${version}-raw.md`),
  };

  const t = nowIso();
  pending.delete(inputRevision);
  const job = startJob(replace ? "reanalyze" : "analyze", {
    sessionId, stage: "preparing", stageLabel: "准备文字稿与前序摘要",
  });
  db.prepare("UPDATE sessions SET status = 'analyzing', updated_at = ? WHERE id = ?").run(t, sessionId);

  updateJob(job.id, "thinking", "本地 agy 正在分析（通常几分钟）");
  const startedAt = Date.now();
  let result;
  try {
    result = await runModelTask({
      kind:"analysis",sourceText:input.s.original_text,archives,beforeDispatch:()=>validPreview(ticket)&&matchesInput(),
      renderPrompt:({inputPath,outputPath})=>{
        if(inputPath!=="input.txt"||outputPath!=="output.md")throw new Error("任务材料位置已变化");
        return input.rubric;
      },
    });
  } catch {
    result = { ok: false, error: "agy_launch_error", message:"未能完成本地模型任务，请检查程序配置和目录权限。" };
  }
  const {promptPath=null,logFile=null}=result;
  const durationMs = Date.now() - startedAt;

  if(result.ok){

    try {
      db.exec("BEGIN IMMEDIATE");
      if(!matchesInput()){
        db.exec("ROLLBACK");
        result={ok:false,error:"stale_evidence",message:"分析期间核实依据或用途限制已变化，结果未采用。请重新分析。"};
      }
    }catch{
      if(db.isTransaction)db.exec("ROLLBACK");
      result={ok:false,error:"stale_evidence",message:"未能核对来源及用途限制，结果未采用。"};
    }
  }

  const applied = result.ok && replace ? applyNameClarifications(result.output, clarifications) : null;
  const outputMd = applied ? applied.md : result.output;
  const aid = newId("an");
  if (!result.ok) {
    db.prepare(`
      INSERT INTO analyses(id, session_id, version, status, content_md, prompt_version, prompt_path,
        model_requested, model_resolved, error_reason, duration_ms, log_path, created_at)
      VALUES(?, ?, ?, 'failed', NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      aid, sessionId, version, "prompt-v13", promptPath,
      cfg.agyModel,
      result.resolved?.label || result.resolved?.model || null,
      `${result.error}: ${result.message}`,
      durationMs,
      logFile,
      nowIso()
    );

    if (wasInRollup) {
      db.prepare("UPDATE sessions SET status = 'committed', updated_at = ? WHERE id = ?").run(nowIso(), sessionId);
    } else {
      db.prepare("UPDATE sessions SET status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), sessionId);
    }
    finishJob(job.id, { ok: false, error: `${result.error}: ${result.message || ""}` });
    return {ok:false,error:result.error,message:result.message,code:result.code,analysisId:aid,version,jobId:job.id,
      agyStatus:{configured:agyStatus.configured,model:agyStatus.model,reason:agyStatus.reason}};
  }

  try {

  db.prepare(`
    INSERT INTO analyses(id, session_id, version, status, content_md, prompt_version, prompt_path,
      model_requested, model_resolved, error_reason, duration_ms, log_path, created_at)
    VALUES(?, ?, ?, 'draft', ?, ?, ?, ?, ?, NULL, ?, ?, ?)
  `).run(
    aid, sessionId, version, outputMd, "prompt-v13", promptPath,
    cfg.agyModel,
    result.resolved?.label || result.resolved?.model || cfg.agyModel,
    durationMs,
    logFile,
    nowIso()
  );
  db.prepare("INSERT INTO analysis_materials(analysis_id,source_stamp,prior_refs,correction_stamp,context_mode) VALUES(?,?,?,?,?)")
    .run(aid,transcriptStamp(input.s),JSON.stringify(input.included),replace?materialHash(input.corrections):null,mode);
  if(replace)db.prepare("INSERT INTO clarification_inputs(analysis_id,revisions) VALUES(?,?)")
    .run(aid,JSON.stringify(input.corrections.map(c=>c.revision)));
  captureModelSources(db,aid,input,replace);
  db.exec("COMMIT");
  }catch(e){
    db.exec("ROLLBACK");
    db.prepare("UPDATE sessions SET status=? WHERE id=?").run(session.status,sessionId);
    finishJob(job.id,{ok:false,error:"分析结果与来源未能一起保存"});
    throw e;
  }
  updateJob(job.id, "extracting", "抽取事实、判断与行动");
  const extraction = extractFactsAndJudgments(sessionId, outputMd, {
    analysisId: aid, version, keepScores: wasInRollup, replace,
  });
  const peoplePipeline = afterAnalysisPeoplePipeline(sessionId, outputMd);
  ensureAnalysisExport(sessionId, aid);

  db.prepare(`
    UPDATE sessions SET analysis_export_path = ?, updated_at = ? WHERE id = ?
  `).run(
    path.join(cfg.filesDir, "analyses", `${sessionId}-v${version}.md`),
    nowIso(),
    sessionId
  );

  updateJob(job.id, "settling", "落库并重算视图");

  const asCandidate = wasInRollup || candidateOnly;
  const commit = asCandidate
    ? null
    : commitSessionToRollup(sessionId, { changedBy: "系统（分析成功后自动进入累计）", analysisId: aid });
  if (asCandidate) {
    db.prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?")
      .run(wasInRollup ? "committed" : "draft", nowIso(), sessionId);
    recomputeRollups();
  }
  const candidateDiff = asCandidate ? computeCandidateDiff(sessionId, aid) : null;
  finishJob(job.id, {
    ok: true,
    result: {
      analysisId: aid, version, candidate: asCandidate,
      candidateDiff: candidateDiff ? candidateSummaryLine(candidateDiff) : null,
      commit: commit ? { ok: commit.ok, analysisVersion: commit.analysisVersion } : null,
    },
  });

  return {
    ok: true,
    sessionId,
    analysisId: aid,
    version,
    status: asCandidate ? (wasInRollup ? "committed" : "draft") : (commit?.ok ? "committed" : "draft"),
    candidate: asCandidate,
    extraction,
    peoplePipeline,
    commit,
    appliedClarifications: applied,
    in_rollup: asCandidate ? (wasInRollup ? 1 : 0) : (commit && commit.ok ? 1 : 0),
    jobId: job.id,
    candidateDiff,
    note: asCandidate
      ? (wasInRollup
        ? "候选版（第 " + version + " 版）已生成，尚未替换累计。请看差异后决定是否采用这一版。"+(extraction.scoresCarried?"评分沿用当前版本。":"本次未沿用旧评分。")
        : "候选版（第 " + version + " 版）已生成（尚未纳入累计）。请看差异后决定是否采用这一版。")
      : "分析已完成。判断留在单场，核实后才纳入累计。",
    argv: result.argv,
  };
}

function withAnalysisLock(db, write) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=write();
    db.exec(result.ok ? "COMMIT" : "ROLLBACK");
    return result;
  } catch(e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

function commitDraftRows(db, sessionId, replace, analysisId) {
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!session) return { ok: false, error: "not_found" };
  if (session.temporary_view) {
    return { ok: false, error: "temporary_view", message: "临时查看不进入累计" };
  }
  const analysis = analysisId
    ? db.prepare("SELECT * FROM analyses WHERE id = ? AND session_id = ?").get(analysisId, sessionId)
    : db.prepare(
      "SELECT * FROM analyses WHERE session_id = ? AND status = 'draft' ORDER BY version DESC LIMIT 1"
    ).get(sessionId);
  if (!analysis) return { ok: false, error: "no_draft", message: "没有可保存的草稿分析" };
  if (!analysis.content_md) return { ok: false, error: "no_content", message: "这一版分析没有正文，不能采用" };
  if (analysis.status === "failed") return { ok: false, error: "failed", message: "失败的分析不能采用" };

  const t = nowIso();
  const conflict=recheckMaterials(session,analysis);
  if(conflict)return conflict;
  if(analysis.status!=="draft")return {ok:false,error:"not_draft",message:"只能保存最新候选，恢复旧版请使用版本记录。"};
  const rollup = { facts: 0, judgments: 0, actions: 0, skippedKeptPrevious: 0, skippedOtherDraft: 0 };

  const alreadyRolled = db.prepare(
    "SELECT (SELECT COUNT(*) FROM facts WHERE session_id = ? AND in_rollup = 1) + (SELECT COUNT(*) FROM judgments WHERE session_id = ? AND in_rollup = 1) AS c"
  ).get(sessionId, sessionId).c;
  const sessionAlreadyInRollup = Number(session.in_rollup) === 1 || alreadyRolled > 0;

  function applyReviewGate() {
    const held = holdUnverified(db, sessionId);
    rollup.heldForReview = held.facts + held.judgments + held.actions;
    rollup.actions -= held.actions;
    rollup.facts -= held.facts;
    rollup.judgments -= held.judgments;
  }
  if (sessionAlreadyInRollup && !replace)
    return { ok:false, error:"already_in_rollup", message:"这场已在累计。请对照差异后采用候选版。" };
  let replacedFrom = null;
  if (replace && sessionAlreadyInRollup) {

    const prev = db.prepare("SELECT id, version FROM analyses WHERE session_id = ? AND status = 'committed' ORDER BY version DESC LIMIT 1").get(sessionId);
    replacedFrom = prev ? prev.version : null;
    if (prev) db.prepare("UPDATE analyses SET status = 'superseded' WHERE id = ?").run(prev.id);
    db.prepare("UPDATE analyses SET status = 'committed' WHERE id = ?").run(analysis.id);
    for (const table of ["facts", "judgments", "actions"]) {
      db.prepare("UPDATE " + table + " SET in_rollup = 0, draft_state = 'superseded' WHERE session_id = ? AND (in_rollup = 1 OR draft_state='review') AND analysis_id IS NOT NULL AND analysis_id != ?").run(sessionId, analysis.id);
      const r = db.prepare("UPDATE " + table + " SET in_rollup = 1, draft_state = NULL WHERE session_id = ? AND analysis_id = ?").run(sessionId, analysis.id);
      rollup[table] += r.changes;
    }
    applyReviewGate();
    db.prepare("UPDATE sessions SET status = 'committed', in_rollup = 1, current_analysis_id = ?, updated_at = ? WHERE id = ?").run(analysis.id, t, sessionId);
    syncReportSpeakers(db,sessionId,syncAdoptedSpeakers);

    const newFacts = db.prepare("SELECT content FROM facts WHERE session_id = ? AND analysis_id = ? AND in_rollup=1").all(sessionId, analysis.id);
    const clarFacts = db.prepare("SELECT id, content FROM facts WHERE session_id = ? AND origin = 'clarification' AND in_rollup = 1").all(sessionId);
    const grams = (s) => { const out = new Set(); const x = String(s).replace(/[\s，。、；：,.;:!?！？「」『』（）()]/g, ""); for (let i = 0; i + 2 <= x.length; i++) out.add(x.slice(i, i + 2)); return out; };
    const dice = (a, b) => { let inter = 0; for (const g of a) if (b.has(g)) inter++; return (2 * inter) / ((a.size + b.size) || 1); };
    const newGrams = newFacts.map((f) => grams(f.content));
    let deduped = 0;
    for (const cf of clarFacts) {
      const g = grams(cf.content);
      if (newGrams.some((ng) => dice(g, ng) >= 0.8)) { db.prepare("UPDATE facts SET in_rollup = 0, draft_state = 'superseded' WHERE id = ?").run(cf.id); deduped++; }
    }
    rollup.dedupedClarificationFacts = deduped;
  } else {
    db.prepare("UPDATE analyses SET status = 'committed' WHERE id = ?").run(analysis.id);
    for (const table of ["facts", "judgments", "actions"]) {
      const rows = db.prepare("SELECT * FROM " + table + " WHERE session_id = ? AND in_rollup = 0").all(sessionId);
      for (const row of rows) {
        const kept = row.draft_state === "kept_previous";
        const sameVersion = row.analysis_id ? row.analysis_id === analysis.id
          : (row.analysis_version == null || Number(row.analysis_version) === Number(analysis.version));
        if (!kept && sameVersion) {
          db.prepare("UPDATE " + table + " SET in_rollup = 1, draft_state = NULL WHERE id = ?").run(row.id);
          rollup[table] += 1;
        } else if (kept) {
          rollup.skippedKeptPrevious += 1;
        } else {
          rollup.skippedOtherDraft += 1;
        }
      }
    }
    applyReviewGate();
    db.prepare("UPDATE sessions SET status = 'committed', in_rollup = 1, current_analysis_id = ?, updated_at = ? WHERE id = ?").run(analysis.id, t, sessionId);
    syncAdoptedSpeakers(sessionId);
  }
  return {ok:true,session,analysis,rollup,replacedFrom};
}

export function commitSessionToRollup(sessionId, { changedBy = "ui", replace = false, analysisId = null } = {}) {
  const db = openDb();
  const result=withAnalysisLock(db,()=>commitDraftRows(db,sessionId,replace,analysisId));
  if(!result.ok)return result;
  const {session,analysis,rollup,replacedFrom}=result;
  const conflictCandidates = linkAiReportedConflicts(sessionId, analysis.content_md || "").created;
  recomputeRollups();
  recordVersion({
    entityType: "session",
    entityId: sessionId,
    sessionId,
    before: { in_rollup: Number(session.in_rollup) || 0, status: session.status },
    after: { in_rollup: 1, status: "committed" },
    changedBy,
    reason: changedBy && String(changedBy).includes("自动") ? "分析成功后自动进入累计" : "显式保存进入累计",
  });
  return {
    ok: true,
    sessionId,
    analysisVersion: analysis.version,
    rollup,
    conflictCandidates,
    replacedFrom,
    note: replacedFrom != null
      ? "已按澄清重新分析：第 " + analysis.version + " 版替换了第 " + replacedFrom + " 版；旧版保留在版本记录里，可撤回。"
      : "已纳入第 " + analysis.version + " 版，另有 " + rollup.heldForReview + " 条待核实，仅保留在本场。",
  };
}

import { recordVersion } from "./audit.js";
export { recordVersion };

function reviewIssue(db, table, row, session, context, reference, skipEdit=false) {
  const stale=materialIssue(context?.materials || materialSnapshot(db),table,row,{allowNewProof:true});
  if(stale)return stale;
  const {original_text,date} = session || db.prepare("SELECT original_text,date FROM sessions WHERE id=?").get(row.session_id);
  const warning = (!row.report_only && uncertainty(row.content)) || unsupportedPhrase(row.content,original_text || "");
  if (warning) return warning + " 请先修订正文。";

  const parsed=context ? context.parsed : getParsedTranscript(row.session_id);
  const segments=parsed?.segments || [];
  const index=context?.index || timepointIndex(parsed);
  const resolved=reference||resolveReferences(table,row,segments,{starts:index.starts});
  const match=context?.match||speakerMatcher(db,row.session_id,segments);
  const locatorIssue=reviewReferenceIssue(table,row,resolved,match);
  if(locatorIssue)return locatorIssue;
  const editIssue=!skipEdit&&editReferenceIssue(table,row,resolved,match);
  if(editIssue)return editIssue;
  if(table==="actions"&&row.original_kind==="promise"&&row.kind!=="promise")
    return "承诺类别偏离原约定，请回到原始承诺核对。";
  const {matched}=resolved;
  if (table==="actions" && row.kind==="promise" && (row.original_kind!=="promise" || !matched.length))
    return "缺少原始承诺及对应发言，不能将建议作为承诺。";
  const originalAgreement=table==="actions" && row.agreement_seal ? JSON.parse(row.agreement_seal) : null;
  if(table==="actions" && row.kind==="promise" && row.human_edited &&
      (!originalAgreement || originalAgreement[0]!==row.content || originalAgreement[1]!==row.owner ||
      (row.due!==null && originalAgreement[2]!==row.due) || originalAgreement[3]!==row.kind))
    return "承诺内容、责任人或期限已偏离原始约定；请保留为待核并登记新一场明确约定，不可沿用旧时间码放行。";
  const promptVersion=context?.versions.has(row.analysis_id)
    ? context.versions.get(row.analysis_id)
    : db.prepare("SELECT prompt_version FROM analyses WHERE id=?").get(row.analysis_id)?.prompt_version;
  const strict=isStrictReport(promptVersion);
  if(strict) {
    const wording=transcriptWordingIssue(row.content,matched);
    if(wording) return wording;
    const scopeIssue=table==="actions" && promiseScopeIssue(row,matched,segments,date);
    if(scopeIssue)return scopeIssue;
    if(table==="actions" && isNonObligationKind(row.kind))return "该项不是已约定的履约任务；请在新场次另行记录明确约定。";
    if(table==="actions" && row.due && (sourceDateDisagrees(parsed?.header?.dateLine,date)||scopedActionDue(row.content,date,matched,segments)!==row.due))
      return "期限未与具体交付及原始发言明确对应，请保留无期限待核。";
  }
  const issue=directSupportIssue(table,row,matched,match);
  if (issue) return issue;
  if (table==="actions" && legacyDeadlineMismatch(row,date)) return "正文期限与访谈日期或当前期限不一致，请先修正。";
  return null;
}

export function confirmAttribution(body) {
  const {type,id,revision,workspaceId,personId,checked,decision}=body||{};
  const table=type==="fact"?"facts":type==="judgment"?"judgments":null;
  if(!table||typeof id!=="string"||checked!==true||!["hold","confirm"].includes(decision))
    return {ok:false,status:400,error:"invalid",message:"请明确核对本条原件和人员归属。"};
  const stale=()=>({ok:false,status:409,error:"stale",message:"人员、原件或本场资料已变化，请刷新后重新核对。"});
  return atomicEdit(db=>{
    const row=db.prepare("SELECT * FROM "+table+" WHERE id=?").get(id);
    if(!row||materialSnapshot(db).blocked.has(id))return stale();
    const session=db.prepare("SELECT * FROM sessions WHERE id=?").get(row.session_id);
    const before=attributionStatus(db,table,row,session);
    const hold=decision==="hold";
    if(!before||before.revision!==revision||workspaceId!==before.workspaceId||
       !before.person||personId!==before.person.id||
       (hold?before.state!=="bound":!before.canConfirm))return stale();
    if(!hold)suspendInsights(db);
    db.prepare("UPDATE attribution_bindings SET held=?,person_id=?,explicit=1 WHERE item_id=?").run(hold?1:0,personId,id);
    if(!hold&&!availableEvidence(db).has(id))return stale();
    const note=hold?"已暂停人员归属，业务原件留在本场。":"本条业务原件已核对人员归属，未改变发言核实。";
    recordVersion({entityType:"attribution",entityId:id,sessionId:row.session_id,
      before:{personId:before.state==="bound"?personId:null,label:before.label,state:before.state},
      after:{personId:hold?null:personId,label:before.label,state:hold?"held":"bound"},
      changedBy:"本机界面",reason:note});
    recomputeRollups();
    return {ok:true,note};
  });
}

export function reviewItem(type,id,input,changedBy) {
  const db=openDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    if(input?.decision==="withdraw" && input.impactStamp!==undefined){
      const live=previewEvidenceImpact({type,id,revision:input.revision});
      if(!live.ok||live.stamp!==input.impactStamp)
        return {ok:false,error:"impact_changed",status:409,message:"撤回影响已变化，尚未写入。请重新核对影响范围。"};
    }
    const result=applyReview(type,id,input||{},changedBy);
    if(!result.ok)return result;
    if(input.decision==="confirm"||input.decision==="withdraw")recomputeRollups();
    db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");}
}

function applyReview(type, id, { decision, note, content, speaker, due, owner, kind, updated_at, revision, basisStamp, source, checkedWarning, eventRecord, utterance }, changedBy = "本机界面") {
  const table = type === "fact" ? "facts" : type === "judgment" ? "judgments" : type === "action" ? "actions" : null;
  const reason = typeof note === "string" ? note.trim() : "";
  if (!table || !["confirm","withdraw","speech","clearSpeech"].includes(decision) || (["confirm","speech"].includes(decision) && (!reason || reason.length > 500)))
    return { ok: false, error: "invalid_review", message: "请填写核实依据（1 到 500 字）。" };
  const db = openDb();
  const before = db.prepare(`SELECT t.* FROM ${table} t JOIN sessions s ON s.id=t.session_id
    WHERE t.id=? AND t.origin!='clarification' AND s.archived_at IS NULL AND s.in_rollup=1
      AND t.analysis_id=s.current_analysis_id AND (t.in_rollup=1 OR t.draft_state='review')`).get(id);
  if (decision==="confirm" && before && table==="actions" && (isNonObligationKind(projectAction(db,before).kind)||isNonObligationKind(before.original_kind))) return {ok:false,error:"non_obligation",message:"非承诺事项只留本场，不能转为跟进。"};
  if (!before || revision!==before.revision || before.content !== content || (updated_at && before.updated_at !== updated_at) ||
      (table === "actions" ? before.kind !== kind || before.owner !== owner || before.due !== due : before.speaker !== speaker) ||
      ((decision==="confirm" || decision==="withdraw") && Boolean(before.review_note) !== (decision === "withdraw")))
    return { ok: false, error: "stale", message: "条目或核实状态已变化，请刷新后再核对。" };

  if (decision==="speech" || decision==="clearSpeech") {
    const clear=decision==="clearSpeech";
    if (table==="actions" || before.in_rollup || Boolean(before.speech_note)!==clear)
      return {ok:false,error:"stale",message:"请刷新后核对当前发言。"};
    const segments=clear?[]:getParsedTranscript(before.session_id)?.segments||[];
    const options=clear?[]:resolveReferences(table,before,segments).matched.filter(s=>
      s.speaker===utterance?.speaker && s.timecode===utterance?.timecode && s.text===utterance?.text &&
      (utterance?.index===undefined || s.index===utterance.index));
    const match=options.length===1?options[0]:null;
    if (!clear && (!match || !match.speaker)) return {ok:false,error:"source_mismatch",message:"请选择本条直接引用且标注了发言人的完整发言。"};

    const canAttribute=!clear&&speakerMatcher(db,before.session_id,segments);
    if (!clear && !utteranceAttribution(before,match,canAttribute)) return {ok:false,error:"source_mismatch",message:"原始发言人和条目归属不一致，请先核对归属。"};
    const mark=clear ? null : JSON.stringify({speaker:match.speaker,speakerRaw:match.speakerRaw,timecode:match.timecode,segmentIndex:match.index,text:match.text,note:reason});
    db.prepare("UPDATE "+table+" SET speech_note=?,updated_at=? WHERE id=?").run(mark,nowIso(),id);
    if(!clear)bindSpeaker(db,table,before,"speech",[match],canAttribute);
    recordVersion({entityType:type,entityId:id,sessionId:before.session_id,before,
      after:db.prepare("SELECT * FROM "+table+" WHERE id=?").get(id),changedBy,reason:clear?"撤回发言核对":"仅核对原始发言"});
    return {ok:true,note:clear?"已撤回发言核对":"已核对发言，仅留本场。事件仍待查证。"};
  }
  const confirm = decision === "confirm";
  const blocked = localOnlyReason(table,before);
  if (confirm && blocked) return {ok:false,error:"local_only",message:blocked};
  if (confirm) {
    if (uncertainty(reason) || (source && (!sourceKey(source) || source.trim()===before.content)))
      return {ok:false,error:"source_required",message:"请核对依据，来源须包含名称及至少两位连续数字，不能用确认词或推测代替。"};
    const issue = reviewIssue(db,table,before,null,null,null,true);
    if (issue) return {ok:false,error:"source_mismatch",message:issue};
  }
  if (confirm && before.review_warning && checkedWarning !== before.review_warning)
    return {ok:false,error:"recheck_required",message:before.review_warning};
  if (confirm && obsoleteDate(before))
    return {ok:false,error:"source_mismatch",message:"正文仍包含已更改的约定日期，修正后再核实。"};
  let stamp=evidenceGraph(db).basisStamp(before);
  if (confirm && before.based_on) {
    const ids = availableEvidence(db);
    if (parseBasedOn(before.based_on).some(ref => !ids.has(ref) || ref === id))
      return {ok:false,error:"invalid_basis",message:"上游依据已失效，请先核实依据或修订判断。"};
    if (!stamp || stamp!==basisStamp)
      return {ok:false,error:"stale",message:"上游依据版本已改变，请重新打开并核对。"};
  }
  if (confirm && table!=="actions" && !before.timepoint && !stamp && !sourceKey(source))
    return {ok:false,error:"source_required",message:"没有发言定位或有效上游，请补充可追溯的原始来源编号。"};
  if (confirm && table!=="actions" && before.text_edited && !before.timepoint && !stamp && !before.report_only)
    return {ok:false,error:"source_mismatch",message:"修改后的陈述需要重新定位原话，单独的来源名称不能代替原文。"};
  if(confirm&&table!=="actions"&&(before.reference_edited||before.text_edited)){
    const segments=getParsedTranscript(before.session_id)?.segments||[];
    const issue=editReferenceIssue(table,before,resolveReferences(table,before,segments),speakerMatcher(db,before.session_id,segments));
    if(issue)return {ok:false,error:"source_mismatch",message:issue};
  }
  if (confirm && before.dept_tag) return { ok:false, error:"unresolved", message:"请先处理冲突或待澄清标记。" };
  const rootCandidate=confirm && !before.report_only && table!=="actions";
  if (rootCandidate) {
    const error=checkRecord(before,source,eventRecord);
    if (error) return error;
  }
  const proposed={...before,source_key:sourceKey(source),event_record:rootCandidate ? sealRecord(before,source,eventRecord) : before.event_record};
  if(rootCandidate){
    const issue=materialIssue(materialSnapshot(db),table,proposed);
    if(issue)return {ok:false,error:"stale_analysis_input",message:issue};
  }
  const original=rootCandidate && matchingOriginal(db,proposed);
  if (original?.conflict)
    return {ok:false,error:"invalid_basis",message:"编号和原始来源指向不同记录或已退出累计的版本。请先核对原件与引用关系。"};
  if (rootCandidate) {
    if (!original && retiredOriginal(db,proposed) && !recheckLegacyOrigin(db,table,proposed) &&
        !recheckAnalysisOrigin(db,table,proposed)) {
      return {ok:false,error:"invalid_basis",message:"找到已退出累计的同源记录。请先重新核对原件，不可改用副本。"};
    }
    if (original && !parseBasedOn(before.based_on).includes(original.id)) {

      db.prepare("UPDATE "+table+" SET based_on=? WHERE id=?").run(JSON.stringify([...parseBasedOn(before.based_on),original.id]),id);
      stamp=evidenceGraph(db).basisStamp({id});
    }
  }
  db.prepare(`UPDATE ${table} SET basis_stamp=?,source_key=?,review_note=?, in_rollup=?, draft_state=?, review_warning=NULL, updated_at=? WHERE id=?`)
    .run(confirm ? stamp : null,confirm ? sourceKey(source) : null,confirm ? reason : "", confirm && !before.report_only ? 1 : 0, confirm && !before.report_only ? null : "review", nowIso(), id);
  if (table!=="actions") db.prepare("UPDATE "+table+" SET event_record=? WHERE id=?")
    .run(rootCandidate ? sealRecord(before,source,eventRecord) : null,id);
  let attributionHeld=false;
  if(confirm&&table!=="actions"){
    const segments=getParsedTranscript(before.session_id)?.segments||[];
    const {matched}=resolveReferences(table,before,segments);
    if(before.speaker)bindSpeaker(db,table,before,"event",matched,speakerMatcher(db,before.session_id,segments));
    if(rootCandidate)attributionHeld=bindAttribution(db,table,before,matched.length>0,segments);
  }
  if (!confirm) pauseRelated(db,table,before);
  const after = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  if (rootCandidate) rememberOrigin(db,after,table);
  recordVersion({ entityType:type, entityId:id, sessionId:before.session_id, before, after, changedBy,
    reason:confirm ? before.report_only ? "仅核对转述，保留在本场" : attributionHeld ? "仅核对业务原件，人员归属待核" : "人工核实并纳入累计" : "撤回核实，退出累计" });
  if (confirm && !before.report_only && table !== "actions") {

    const analysis = getSessionCurrentAnalysis(before.session_id);
    if (analysis?.content_md) linkAiReportedConflicts(before.session_id, analysis.content_md);
  }
  if (attributionHeld) return {ok:true,note:"已核对业务原件。人员归属待核，暂留在本场。"};
  if (confirm && before.report_only) return {ok:true,note:"已核对转述，仅留本场，不参与累计"};
  if (table === "actions") return {ok:true,note:confirm ? "已核实并纳入跟进" : "已撤回，移出跟进"};
  return { ok:true, note:confirm ? "已核实，允许后续分析引用" : "已撤回核实，关联洞察暂停推荐" };
}

function keepSources(db, table, before, content, extra, timepoint) {
  if (table!=="actions" && content !== undefined && content!==before.content && timepoint===undefined) {
    const starts = new Set(getParsedTranscript(before.session_id)?.segments.map(s=>s.seconds).filter(Number.isFinite));
    db.prepare("UPDATE "+table+" SET timepoint=? WHERE id=?").run(storedTimepoint(content,starts),before.id);
  }
  const refs = new Set([...parseBasedOn(before.based_on),...parseBasedOn(extra),...basisResolver(db)(content ?? before.content)]);
  const reason = localOnlyReason(table,before) || localOnlyReason(table,{...before,content:content ?? before.content});
  const after=db.prepare("SELECT * FROM "+table+" WHERE id=?").get(before.id);
  const trace=sourceTrace(after,getParsedTranscript(before.session_id)?.segments || []);
  db.prepare("UPDATE "+table+" SET based_on=?,local_only=?,source_times=?,source_segments=?,report_only=? WHERE id=?")
    .run(refs.size ? JSON.stringify([...refs]) : null,reason,...trace,before.id);
  if (before.analysis_id) bindAgreements(db,before.analysis_id);
  return pauseRelated(db,table,before);
}

export function updateFact(factId, input={}, changedBy = "cli:local") {
  return changeItem("fact",factId,input,(db,before,{content, speaker, kind, timepoint, source_ref})=>{
    const t = nowIso();
    db.prepare(`
      UPDATE facts SET ${stashReviewNote}, content = ?, speaker = ?, kind = ?, timepoint = ?, source_ref = ?, human_edited = 1,
        draft_state = CASE WHEN review_note IS NOT NULL AND in_rollup=1 THEN 'review' ELSE draft_state END,
        in_rollup = CASE WHEN review_note IS NOT NULL THEN 0 ELSE in_rollup END, review_note=CASE WHEN review_note IS NULL THEN NULL ELSE '' END, updated_at = ?
      WHERE id = ?
    `).run(
      content ?? before.content,
      speaker !== undefined ? speaker : before.speaker,
      kind ?? before.kind,
      timepoint ?? before.timepoint,
      source_ref ?? before.source_ref,
      t,
      factId
    );
    keepSources(db,"facts",before,content,undefined,input.timepoint);
    holdUnverified(db, before.session_id);
    const after = db.prepare("SELECT * FROM facts WHERE id = ?").get(factId);
    recordVersion({
      entityType: "fact",
      entityId: factId,
      sessionId: before.session_id,
      before,
      after,
      changedBy,
      reason: "调整事实",
    });

    let speakerLink = null;
    if (speaker !== undefined && speaker !== before.speaker) {
      speakerLink = linkSessionForEditedSpeaker(before.session_id, after.speaker);
    }
    recomputeRollups();
    return { ok: true, fact: after, speakerLink, note: "已保存事实，需重新核对。本次未重算分数。" };
  });
}

export function updateJudgment(judgmentId, input={}, changedBy = "cli:local") {
  return changeItem("judgment",judgmentId,input,(db,before,{content, speaker, timepoint, based_on, source_ref})=>{
    const t = nowIso();
    db.prepare(`
      UPDATE judgments SET ${stashReviewNote}, timepoint=?, content = ?, speaker = ?, based_on = ?, source_ref = ?, human_edited = 1,
        review_note = NULL, draft_state = CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END, in_rollup=0, updated_at = ? WHERE id = ?
    `).run(
      timepoint ?? before.timepoint,
      content ?? before.content,
      speaker !== undefined ? speaker : before.speaker,
      based_on ?? before.based_on,
      source_ref ?? before.source_ref,
      t,
      judgmentId
    );
    keepSources(db,"judgments",before,content,based_on,input.timepoint);
    const after = db.prepare("SELECT * FROM judgments WHERE id = ?").get(judgmentId);
    recordVersion({
      entityType: "judgment",
      entityId: judgmentId,
      sessionId: before.session_id,
      before,
      after,
      changedBy,
      reason: "调整判断",
    });
    let speakerLink = null;
    if (speaker !== undefined && speaker !== before.speaker) {
      speakerLink = linkSessionForEditedSpeaker(before.session_id, after.speaker);
    }
    recomputeRollups();
    return { ok: true, judgment: after, speakerLink, note: "已保存判断，需重新核对。" };
  });
}

export function setDeptTag(entityType, entityId, tag, changedBy="本机界面", revision) {
  return atomicEdit(()=>applyDeptTag(entityType,entityId,tag,changedBy,revision));
}
function applyDeptTag(entityType, entityId, tag, changedBy,revision){
  const allowed = new Set([null, "", "possible_conflict", "needs_clarification"]);
  const normalized = tag == null || tag === "" || tag === "none" || tag === "clear" ? null : tag;
  if (!allowed.has(normalized) && !allowed.has(tag)) {
    return { ok: false, error: "invalid_tag", message: "标记只能是 possible_conflict / needs_clarification / 取消" };
  }
  const table = entityType === "fact" ? "facts" : entityType === "judgment" ? "judgments" : null;
  if (!table) return { ok: false, error: "bad_entity" };
  const db = openDb();
  const before = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(entityId);
  if (!before) return { ok: false, error: "not_found" };
  if(revision!==undefined&&(!revision||revision!==before.revision||
    !db.prepare("SELECT 1 FROM sessions WHERE id=? AND archived_at IS NULL AND temporary_view=0").get(before.session_id)))
    return {ok:false,error:"stale",status:409,message:"条目或标记已变化，请刷新重试。"};
  if (Number(before.in_rollup) !== 1 && (normalized || !before.dept_tag)) {
    return { ok: false, error: "not_in_rollup", message: "仅已进入累计的事实/判断可标记到部门视角" };
  }
  const t = nowIso();
  if(before.dept_tag===normalized)return {ok:true,item:before,unchanged:true,note:"标记没有变化。"};
  if(before.dept_tag && hasOpenConflict(db,entityType,entityId))
    return {ok:false,error:"open_conflict",status:409,message:"仍有未处理的冲突，请先到冲突核对处理每一组。"};
  if(normalized){
    db.prepare(`UPDATE ${table} SET dept_tag=?,human_edited=1,updated_at=? WHERE id=?`).run(normalized,t,entityId);
  }else{

    const clarification=before.origin==="clarification";
    if(clarification)db.prepare("UPDATE clarifications SET status='open',decided_at=NULL WHERE fact_id=? AND status='clarified'").run(entityId);
    db.prepare(`UPDATE ${table} SET ${stashReviewNote},review_note='',basis_stamp=NULL,
        event_record=CASE WHEN origin='clarification' THEN event_record ELSE NULL END,
        in_rollup=0,draft_state=CASE WHEN ?=1 OR draft_state='superseded' THEN 'superseded' ELSE 'review' END,
        dept_tag=NULL,human_edited=1,updated_at=? WHERE id=?`).run(+clarification,t,entityId);
  }
  if (normalized) pauseRelated(db,table,before);
  const after = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(entityId);
  recordVersion({
    entityType,
    entityId,
    sessionId: before.session_id,
    before,
    after,
    changedBy,
    reason: normalized ? `部门视角标记：${normalized}` : "取消部门视角标记",
  });
  recomputeRollups();
  return {ok:true,item:after,note:normalized?"已标记，暂停累计。":
    before.origin==="clarification"?"原澄清已暂停，请回到原问题重新核对。":"已取消标记，重新核实前不进入累计。"};
}

export { recomputeRollups, getRollup, getComputedViews, getTalkRatioForSession, getParsedTranscript };

export function listVersions({ sessionId, entityType, date, createdAfter, createdBefore } = {}) {
  const db = openDb();
  let sql = "SELECT * FROM versions WHERE 1=1";
  const params = [];
  if (sessionId) {
    sql += " AND session_id = ?";
    params.push(sessionId);
  }
  if (entityType) {
    sql += " AND entity_type = ?";
    params.push(entityType);
  }
  if (date) {
    sql += " AND substr(created_at, 1, 10) = ?";
    params.push(date);
  }
  if (createdAfter) {
    sql += " AND created_at >= ?";
    params.push(createdAfter);
  }
  if (createdBefore) {
    sql += " AND created_at <= ?";
    params.push(createdBefore);
  }
  sql += " ORDER BY created_at DESC LIMIT 500";
  return db.prepare(sql).all(...params);
}

export {
  listPending,
  createPendingSamePerson,
  resolvePending,
  linkSessionPerson,
  associateExactRosterPeople,
  detectSamePersonGroups,
  detectTranscriptionVariantGroups,
  detectHabitualWritings,
  habitualSuggestionsForGroup,
  listRosterPeople,
  afterAnalysisPeoplePipeline,
  relinkSessionsToRoster,
  linkSessionForEditedSpeaker,
  resolvePersonForLabel,
  resolveSpeakerKey,
  findExactUniquePerson,
} from "./people.js";

export function importRosterText(text, filename = "roster.csv",options={}) {
  const db = openDb();

  const parsed = typeof text === "string" ? parseRosterText(text) : text;
  if (!parsed || !parsed.ok) return { ok: false, error: (parsed && parsed.error) || "empty" };
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=applyRoster(db,parsed,filename,options);
    if(result.ok)db.exec("COMMIT");
    return result;
  } finally { if(db.isTransaction)db.exec("ROLLBACK"); }
}

function applyRoster(db,{parsedRows,skipped},filename,options) {
  let updated = 0;
  let inserted = 0;
  const seenPeople = new Set();
  const t = nowIso();
  if (!parsedRows.length) {
    return {
      ok: false,
      error: "no_valid_roster_rows",
      message: "花名册刷新已拒绝：没有读到任何有效的「工号+姓名」行"
        + (skipped ? "（跳过 " + skipped + " 行，缺工号或姓名）" : "（只有表头或没有数据行）")
        + "。现有花名册未改动，没有人被标为已不在当前花名册。",
      rowCount: 0,
      updated: 0,
      inserted: 0,
      deactivated: 0,
      skipped,
    };
  }
  const plan=rosterPlan(db,parsedRows,{...options,skipped});
  const rejected=authorizeRoster(plan,options);
  if(rejected)return rejected;
  const aliases=db.prepare("SELECT person_id,alias FROM person_aliases").all();
  const {resolve}=buildLabelResolver(plan.previous,aliases);

  captureOwners(db,label=>{
    const hit=resolve(label);
    return hit.via==="name"||hit.ambiguous?hit:{person:null,ambiguous:false};
  });
  captureLegacyOwners(db,resolve);
  for (const [employee_id, name, dept_l1, dept_l2] of parsedRows) {
    const existing=plan.matches.get(employee_id);
    const personId=existing?.id || newId("p");
    seenPeople.add(personId);
    if (existing) {
      db.prepare(
        "UPDATE people SET name = ?, dept_l1 = ?, dept_l2 = ?, from_roster = 1, roster_active = 1 WHERE id = ?"
      ).run(name, dept_l1 || null, dept_l2 || null, existing.id);
      updated += 1;
    } else {
      db.prepare(
        "INSERT INTO people(id, employee_id, name, dept_l1, dept_l2, from_roster, roster_active, created_at) VALUES(?, ?, ?, ?, ?, 1, 1, ?)"
      ).run(personId, employee_id, name, dept_l1 || null, dept_l2 || null, t);
      inserted += 1;
    }
    if (dept_l1) {

      const exists = db.prepare("SELECT 1 FROM departments WHERE dept_l1 = ? AND (dept_l2 IS NULL AND ? IS NULL OR dept_l2 = ?)").get(dept_l1, dept_l2 || null, dept_l2 || null);
      if (!exists) {
        db.prepare("INSERT INTO departments(id, dept_l1, dept_l2) VALUES(?, ?, ?)")
          .run(newId("d"), dept_l1, dept_l2 || null);
      }
    }
  }

  let deactivated = 0;
  const current = db.prepare(
    "SELECT id, employee_id FROM people WHERE from_roster = 1 AND employee_id IS NOT NULL AND employee_id != '' AND roster_active = 1"
  ).all();
  for (const row of current) {
    if (!seenPeople.has(row.id)) {
      db.prepare("UPDATE people SET roster_active = 0 WHERE id = ?").run(row.id);
      deactivated += 1;
    }
  }

  const rid = newId("roster");
  const rowCount = updated + inserted;
  db.prepare(`
    INSERT INTO roster_imports(id, filename, format_note, row_count, imported_at)
    VALUES(?, ?, ?, ?, ?)
  `).run(
    rid,
    filename,
    plan.approved.length ? "已人工核对 "+plan.approved.length+" 个工号，保留归属选择与变更记录。" :
      "按工号更新花名册。未列出的人员保留原档案。",
    rowCount,
    t
  );
  finishRoster(db,plan.previous,rid);
  recordRosterDecisions(db,plan,rid);
  const relink = relinkSessionsToRoster();
  recomputeRollups();
  return {
    ok: true,
    reused:plan.reused,
    rowCount,
    updated,
    inserted,
    deactivated,
    skipped,
    formatNote: "花名册格式已定：工号,姓名,一级部门,二级部门。按工号更新姓名与部门并新增；新名单没有的原花名册人员标为已不在当前花名册，历史场次与已确认关联保留。",
    id: rid,
    relink,
    relinkNote: "已按姓名完全一致且无歧义、或已确认别名，回补已有场次的人员挂接并按刷新后的部门重算视图；对不上的保持未关联，不猜部门",
  };
}

export function listPeople() {
  return openDb().prepare("SELECT * FROM people ORDER BY name, employee_id").all();
}

export function listDepartments() {
  return openDb().prepare("SELECT * FROM departments ORDER BY dept_l1, dept_l2").all();
}

export function dashboardStatus() {
  const cfg = getConfig();
  const weightsMeta = suggestedWeightsMeta();
  const pendingDecisions = weightsMeta.confirmed ? [] : ["可在设置中确认评分占比"];
  return {
    appVersion: APP_VERSION,
    agy: getAgyStatus(cfg),
    stats: getStats(),
    config: {
      host: cfg.host,
      port: cfg.port,
      dataDir: cfg.dataDir,
      deploymentLocation: cfg.deploymentLocation || "",
      deploymentLocationSet: Boolean(cfg.deploymentLocation),
      agyPathSet: Boolean(cfg.agyPath),
      agyConfigured: cfg.agyConfigured,
    },
    pendingDecisions,
    settledDecisions: [
      "分析结果先作为候选稿，采用后逐条核实。",
      "花名册按工号更新。",
    ],
  };
}

export function updateAction(actionId, input={}, changedBy = "cli:local") {
  const publication=rollupWrite(openDb());
  const result=changeAction(actionId,input,changedBy,false,publication);
  if(result.ok&&!result.unchanged)publication?.committed();
  return result;
}
function changeAction(actionId,input,changedBy,deferRecompute,publication=null){
  return changeItem("action",actionId,input,(db,before,{content, status, owner, due, kind, outcome})=>{
    const allowedStatus = new Set(["open", "done", "dropped"]);
    if (status !== undefined && !allowedStatus.has(status)) {
      return { ok: false, error: "bad_status", message: "状态只能是 open / done / dropped" };
    }
    const t = nowIso();
    const changed = Object.entries({content,kind,owner,due}).some(([k,v])=> v !== undefined && v !== before[k]);
    const nextStatus = status ?? before.status;
    const local=!changed&&publication?.current(0)&&nextStatus!=="dropped"&&before.status!=="dropped";
    const linked=local&&db.prepare("SELECT count(*) n FROM feedback_threads WHERE action_id=? AND held=0");
    const holds=linked&&linked.get(actionId).n;
    const completedAt = nextStatus === "done" ? (before.status === "done" ? (before.completed_at || t) : t) : null;
    db.prepare(
      "UPDATE actions SET content = ?, status = ?, owner = ?, due = ?, kind = ?, outcome = ?, completed_at = ?, human_edited = 1, updated_at = ? WHERE id = ?"
    ).run(
      content ?? before.content,
      nextStatus,
      owner !== undefined ? owner : before.owner,
      due !== undefined ? due : before.due,
      kind ?? before.kind,
      nextStatus==="open" && before.status!=="open" ? null : outcome !== undefined ? (outcome || null) : (before.outcome || null),
      completedAt,
      t,
      actionId
    );
    const paused = changed ? keepSources(db,"actions",before,content)
      : nextStatus==="dropped" && before.status!=="dropped" ? pauseRelated(db,"actions",before) : 0;
    if (changed && before.review_note) {
      db.prepare("UPDATE actions SET "+stashReviewNote+", review_note='', draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END, in_rollup=0 WHERE id=?").run(actionId);
    }
    const after = db.prepare("SELECT * FROM actions WHERE id = ?").get(actionId);
    recordVersion({
      entityType: "action", entityId: actionId, sessionId: before.session_id,
      before, after, changedBy, reason: "调整行动/承诺",
    });

    const projected=local&&publication.current(3+holds)&&linked.get(actionId).n===0&&updateRollupAction(db,before,after);
    if(!deferRecompute&&!projected)recomputeRollups();
    return { ok: true, action: after, note: paused ? "安排已变，另有 " + paused + " 条同源记录需复核。" : changed && before.review_note ? "行动内容或安排有变，请在原场重新核实。" : "已更新行动和累计视图，评分未改变。" };
  });
}

export function completeActions(items,changedBy="本机界面"){
  if(!Array.isArray(items)||!items.length||items.length>500||items.some(x=>!x||!x.id||typeof x.id!=="string"||!x.revision||typeof x.revision!=="string")||
     new Set(items.map(x=>x.id)).size!==items.length)
    return {ok:false,status:400,error:"invalid_batch",message:"请选择 1 至 500 项不同的待办。"};
  return atomicEdit(db=>{
    const open=new Map(reviewedRows(db,"actions").filter(x=>x.status==="open").map(x=>[x.id,x.revision]));
    for(const {id,revision} of items)if(open.get(id)!==revision)
      return {ok:false,status:409,error:"stale",message:"其中有跟进已变化。本次没有完成任何一项，请刷新后重新选择。"};
    for(const {id,revision} of items){
      const result=changeAction(id,{revision,status:"done"},changedBy,true);
      if(!result.ok)return result;
    }
    recomputeRollups();
    return {ok:true,count:items.length};
  });
}
const ITEM_TABLES = { fact: "facts", judgment: "judgments", action: "actions" };

export function deleteItem(entityType, id, changedBy = "本机界面") {
  const table = ITEM_TABLES[entityType];
  if (!table) return { ok: false, error: "bad_entity" };
  const db = openDb();
  const before = db.prepare("SELECT * FROM " + table + " WHERE id = ?").get(id);
  if (!before) return { ok: false, error: "not_found" };
  pauseRelated(db,table,before);
  db.prepare("DELETE FROM " + table + " WHERE id = ?").run(id);
  recordVersion({
    entityType, entityId: id, sessionId: before.session_id,
    before, after: null, changedBy, reason: "删除条目（可在版本记录里恢复）",
  });
  recomputeRollups();
  return { ok: true, note: "已删除；累计视图已重算。可在「版本」里恢复这一条。" };
}

export function restoreVersion(versionId, changedBy = "本机界面") {
  return atomicEdit(()=>restoreItem(versionId,changedBy));
}
function restoreItem(versionId,changedBy){
  const db = openDb();
  const v = db.prepare("SELECT * FROM versions WHERE id = ?").get(versionId);
  if (!v) return { ok: false, error: "not_found" };
  const table = ITEM_TABLES[v.entity_type];
  if (!table) return { ok: false, error: "not_restorable", message: "该类型不支持恢复" };
  let before;
  try { before = JSON.parse(v.before_json); } catch { return { ok: false, error: "bad_version" }; }
  const current = db.prepare("SELECT * FROM " + table + " WHERE id = ?").get(v.entity_id);
  if(current?.origin==="clarification"||before?.origin==="clarification")
    return {ok:false,error:"not_restorable",message:"请到原场待核或冲突核对重新处理澄清，不能单独恢复结论。"};

  if (!current && before?.origin==="legacy" && db.prepare(`SELECT 1 FROM versions
    WHERE session_id=? AND entity_type='session' AND rowid>(SELECT rowid FROM versions WHERE id=?)
      AND json_valid(after_json) AND json_extract(after_json,'$.temporary_view')=1`).get(v.session_id,v.id))
    return {ok:false,error:"not_restorable",message:"这批旧稿条目已经撤回。请从原始旧稿重新纳入并逐条核实。"};
  try {
    if (current) {
      const editable = table === "actions"
        ? ["content", "kind", "status", "owner", "due"]
        : ["content", "speaker", "title", "timepoint", "source_ref"];
      const cols = editable.filter((k) => k in before);
      if (!cols.length) return { ok: false, error: "nothing_to_restore" };
      db.prepare("UPDATE " + table + " SET " + cols.map((k) => k + " = ?").join(", ") + ", human_edited = 1, updated_at = ? WHERE id = ?")
        .run(...cols.map((k) => before[k]), nowIso(), v.entity_id);
    } else {

      if(table!=="actions"){
        before.speech_note=null;
        before.event_record=null;

        if(before.human_edited && before.reference_edited==null)before.reference_edited=1;
      }
      const keys = Object.keys(before);
      db.prepare("INSERT INTO " + table + "(" + keys.join(",") + ") VALUES(" + keys.map(() => "?").join(",") + ")")
        .run(...keys.map((k) => before[k]));
    }
  } catch (e) {
    return { ok: false, error: "restore_failed", message: "恢复失败：" + String(e.message || e) };
  }
  {
    db.prepare(`UPDATE ${table} SET review_note='',
      draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,in_rollup=0 WHERE id=? AND origin!='clarification'`).run(v.entity_id);
  }
  keepSources(db,table,current || before,before.content,before.based_on,before.timepoint);
  if (table === "facts") retireStaleClarifications(db, v.session_id);
  const after = db.prepare("SELECT * FROM " + table + " WHERE id = ?").get(v.entity_id);
  recordVersion({
    entityType: v.entity_type, entityId: v.entity_id, sessionId: v.session_id,
    before: current || null, after, changedBy, reason: "从版本记录恢复（" + versionId + "）",
  });
  recomputeRollups();
  return { ok: true, item: after, note: "已恢复到该版本记录的内容；累计视图已重算。" };
}

export function getAnalysisLog(analysisId, maxBytes = 20000) {
  const db = openDb();
  const a = db.prepare("SELECT id, session_id, version, log_path, prompt_path, status, error_reason, model_resolved, duration_ms FROM analyses WHERE id = ?").get(analysisId);
  if (!a) return null;
  let log = "";
  if (a.log_path && fs.existsSync(a.log_path)) {
    try {
      const text = fs.readFileSync(a.log_path, "utf8");
      log = text.length > maxBytes ? text.slice(-maxBytes) : text;
    } catch { log = ""; }
  }
  return { analysis: a, log, truncated: log.length >= maxBytes };
}

export { createPendingSpeakerAssign, resolveSpeakerAssign, assignLabelToRosterPerson, attributeUnlabeledToPerson, mergePeople, looksLikeSpeakerName, isSelfLabel } from "./people.js";

export function closeSelfLabelPendings() {
  const db = openDb();
  const rows = db.prepare("SELECT id, payload_json FROM pending_confirmations WHERE type = 'speaker_assign' AND status = 'pending'").all();
  let closed = 0;
  for (const row of rows) {
    let label = "";
    try { label = JSON.parse(row.payload_json).label || ""; } catch { label = ""; }
    if (!isSelfLabel(label)) continue;
    db.prepare("UPDATE pending_confirmations SET status = 'dismiss', decision_note = ?, resolved_at = ? WHERE id = ?")
      .run("访谈人 本人标签，不是人名待确认（系统自动关闭）", nowIso(), row.id);
    closed++;
  }
  return closed;
}

function restoreAnalysisRows(db, sessionId, version, adopting) {
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!session) return { ok: false, error: "not_found" };
  const target = db.prepare("SELECT * FROM analyses WHERE session_id = ? AND version = ?").get(sessionId, Number(version));
  if (!target || !target.content_md || target.status === "failed") return { ok: false, error: "version_not_found", message: "找不到这一版分析稿" };
  const current = db.prepare("SELECT * FROM analyses WHERE session_id = ? AND status = 'committed' ORDER BY version DESC LIMIT 1").get(sessionId);
  const conflict=recheckMaterials(session,target);
  if(conflict)return conflict;
  if (current && current.id === target.id) return { ok: false, error: "already_current", message: "这一版已经是累计版本" };
  if(adopting && target.status!=="draft")return {ok:false,error:"stale_analysis_input",message:replacedDraft};
  const t = nowIso();
  if (current) db.prepare("UPDATE analyses SET status = 'superseded' WHERE id = ?").run(current.id);
  db.prepare("UPDATE analyses SET status = 'committed' WHERE id = ?").run(target.id);
  for (const table of ["facts", "judgments", "actions"]) {
    db.prepare("UPDATE " + table + " SET in_rollup = 0, draft_state = 'superseded' WHERE session_id = ? AND (in_rollup = 1 OR draft_state='review') AND analysis_id IS NOT NULL AND analysis_id != ?").run(sessionId, target.id);
    db.prepare("UPDATE " + table + " SET in_rollup = 1, draft_state = NULL WHERE session_id = ? AND analysis_id = ?").run(sessionId, target.id);
    db.prepare("UPDATE " + table + " SET in_rollup = 1, draft_state = NULL WHERE session_id = ? AND origin = 'clarification'").run(sessionId);
  }
  holdUnverified(db, sessionId);
  db.prepare("UPDATE sessions SET status = 'committed', in_rollup = 1, current_analysis_id = ?, updated_at = ? WHERE id = ?").run(target.id, t, sessionId);
  syncReportSpeakers(db,sessionId,syncAdoptedSpeakers);
  return {ok:true,current,target};
}

export function restoreAnalysisVersion(sessionId, version, changedBy = "本机界面", {adopting=false}={}) {
  const db = openDb();
  const result=withAnalysisLock(db,()=>restoreAnalysisRows(db,sessionId,version,adopting));
  if(!result.ok)return result;
  const {current,target}=result;
  recomputeRollups();
  recordVersion({
    entityType: "session",
    entityId: sessionId,
    sessionId,
    before: { version: current ? current.version : null },
    after: { version: target.version },
    changedBy,
    reason: "撤回为第 " + target.version + " 版",
  });
  return { ok: true, version: target.version, note: "已撤回为第 " + target.version + " 版：三个视图已重算；第 " + (current ? current.version : "?") + " 版保留在版本记录里。" };
}

export function adoptCandidate(sessionId, version = null, changedBy = "本机界面") {
  const db = openDb();
  const versionToUse = version != null
    ? Number(version)
    : (getSessionCandidate(sessionId)?.version ?? null);
  if (versionToUse == null) return { ok: false, error: "no_candidate", message: "这一场没有待采用的候选版" };
  const cand = db.prepare("SELECT * FROM analyses WHERE session_id = ? AND version = ?").get(sessionId, versionToUse);
  if (!cand || cand.status === "failed" || !cand.content_md) return { ok: false, error: "version_not_found", message: "找不到这一版候选" };
  const res = restoreAnalysisVersion(sessionId, versionToUse, changedBy, {adopting:true});
  if (!res.ok) return res;
  return { ...res, adopted: true, note: "已采用第 " + versionToUse + " 版候选：累计已按这一版重算；旧版保留，可随时撤回。" };
}
