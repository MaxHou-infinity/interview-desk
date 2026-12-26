import {agreementReminders} from "./agreements.js";
import { todayPriorities } from "../public/js/interview.js";
import { openDb } from "./db.js";
import { effectiveInsightStatus,staleInsightJson } from "./review.js";
import { todayOverviewCounts } from "./analytics.js";
import { insightCounts, listAllInsights, pickHeroInsight } from "./insights.js";
import { listRunningJobs } from "./jobs.js";
import { listCandidateSessions } from "./analysis-state.js";
import { listFollowups, followupWeek, localDateStr, weekWindow } from "./followups.js";
import { recentSessionRows } from "./services.js";
import {panelReader} from "./panel.js";

function recentSessionBrief(s) {
  return {
    id: s.id, title: s.title, date: s.date, status: s.status,
    temporary_view: Number(s.temporary_view) === 1,
    in_rollup: Number(s.in_rollup) === 1,
    candidate_version: s.candidate_version || null,
    weighted: s.weighted || null,
  };
}

const panel=panelReader(localDateStr,()=>({ok:false,status:409,message:"工作台材料已变化，请重新打开。"}));
export function getTodayData(){return panel(openDb(),readToday);}
function readToday() {
  const today = localDateStr();
  const overview = todayOverviewCounts();
  const agreements=agreementReminders(openDb());
  const practiceDue=!!openDb().prepare("SELECT 1 FROM growth_cycles WHERE closed IS NULL AND due<=?").get(today);
  const follow = listFollowups({ today, activeOnly:true });
  const ic = insightCounts();
  const week = weekWindow(today);
  const db = openDb();
  const fm = followupWeek(today, follow);
  const recent = recentSessionRows().map(recentSessionBrief);
  const { sessionsTotal, sessionsRollup, sessionsTemporary, sessionsImported, sessionsFailed } = overview;

  const newSessions = db.prepare(
    "SELECT COUNT(*) c FROM sessions WHERE archived_at IS NULL AND julianday(created_at) BETWEEN julianday(?,'-2 days') AND julianday(?,'+2 days') "+
    "AND date(created_at, 'localtime') BETWEEN ? AND ?"
  ).get(week.start,week.end,week.start,week.end).c;
  const confirmedThisWeek = db.prepare(
    "SELECT COUNT(*) c FROM insights i WHERE "+effectiveInsightStatus+" = 'confirmed' AND decided_at IS NOT NULL AND julianday(decided_at) BETWEEN julianday(?,'-2 days') AND julianday(?,'+2 days') "+
    "AND date(decided_at, 'localtime') BETWEEN ? AND ?"
  ).get(staleInsightJson(db),week.start,week.end,week.start,week.end).c;
  const candidates = listCandidateSessions();
  const candidateInsights = listAllInsights({ status: "candidate", limit: 1 });
  const hero = pickHeroInsight();

  const activeJobs = listRunningJobs().map((j) => ({
    id: j.id, kind: j.kind, session_id: j.session_id, stage: j.stage, stage_label: j.stage_label, started_at: j.started_at,
  })).slice(0, 4);

  const counts = {
    sessionsTotal, sessionsRollup, sessionsTemporary, sessionsFailed, sessionsImported,
    reviewedRecords: overview.viewFacts + overview.viewJudgments,
    pending: overview.pending,
    clarifications: overview.needsClarification + overview.possibleConflicts,
    candidateSessions: candidates.length,
    candidateInsights: ic.candidate,
    confirmedInsights: ic.confirmed,
    openPromises: follow.counts.promisesOpen,
    openActions: follow.counts.actionsOpen,
    overdueFollowups: follow.counts.overdue,
    todayFollowups: follow.counts.today,
    weekFollowups: follow.counts.week,
    laterFollowups: follow.counts.later,
    nodueFollowups: follow.counts.nodue,
    newSessionsThisWeek: newSessions,
    confirmedInsightsThisWeek: confirmedThisWeek,
    actionsDoneThisWeek: fm.doneThisWeek,
    practiceDue,
    agreementsDue:agreements.filter(a=>!a.paused&&a.due<=today).length,
    agreementsHeld:agreements.filter(a=>a.paused).length,
  };
  return {
    today,
    weekStart: week.start,
    weekEnd: week.end,
    counts,
    week: { start: week.start, end: week.end, newSessions, confirmedInsights: confirmedThisWeek, actionsDone: fm.doneThisWeek },
    ...todayPriorities(counts, candidates, candidateInsights[0]),
    heroInsight: hero,
    recentSession: recent[0] || null,
    recentSessions: recent,
    candidateSessions: candidates.slice(0, 3),
    activeJobs,
  };
}
