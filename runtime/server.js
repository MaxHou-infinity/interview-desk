#!/usr/bin/env node
import {previewBriefReminder,changeBriefReminder} from "./brief-reminders.js";
import {attributionStatus} from "./attribution.js";
import {previewSpeakerAssignment,previewSamePerson,previewPeopleMerge} from "./people.js";
import {clarificationPeople} from "./clarification-people.js";

import { reviewDesk } from "./views.js";
import {itemPage} from "./item-page.js";
import {readDataPage} from "./data-page.js";
import {readViewPage,readReviewGroup} from "./view-page.js";
import http from "node:http";
import {bootAssets} from "./boot-assets.js";
import { APP_VERSION, getConfig, ensureDataDirs } from "./config.js";
import { openDb, schemaVersion, workspaceId } from "./db.js";
import { applySecurityHeaders, rejectIfBadHost, guardWrite, guardOriginalRead } from "./security.js";
import * as svc from "./services.js";
import * as an from "./analytics.js";
import * as adm from "./admin.js";
import * as links from "./links.js";
import * as ins from "./insights.js";
import * as ev from "./evidence.js";
import * as jb from "./jobs.js";
import {getJourney,changeJourney} from "./journey.js";
import {briefPeople} from "./brief-index.js";
import {getDiscussion,changeDiscussion} from "./discussion.js";
import {getRounds,changeRounds} from "./rounds.js";
import {getHypotheses,changeHypotheses} from "./hypotheses.js";
import {getAfterSession} from "./after-session.js";
import {conflictOptions,conflictPage} from "./conflict-page.js";
import {markPage} from "./marks.js";
import {getHandoffs,changeHandoff} from "./handoffs.js";
import {getRelisten,changeRelisten} from "./relisten.js";
import {getEcho,changeEcho} from "./echo.js";
import {getModelUse,setModelUse,modelUse} from "./model-use.js";
import {weekAgenda} from "./week.js";
import {getSampling,changeSampling,sampleAgenda} from "./sampling.js";
import {getPractice,changePractice} from "./practice.js";
import {listMeasures,getMeasure,changeMeasure} from "./measures.js";
import {previewEvidenceImpact} from "./impact.js";
import {listFeedback,getFeedback,changeFeedback,feedbackContext} from "./feedback.js";
import {listNotebooks, getNotebook, changeNotebook} from "./notebooks.js";
import {compareInterviews} from "./compare.js";
import { rosterCoverage,coverageSource } from "./coverage.js";
import {getAgreements,changeAgreement} from "./agreements.js";
import {getCycles, changeCycle} from "./growth-cycle.js";
import {getGrowth} from "./growth.js";
import {getCoach,saveCoach} from "./coach.js";
import {studyMap,listStudies,studyChoices,changeStudy,getStudy,searchPassages} from "./studies.js";
import * as td from "./today.js";
import * as fu from "./followups.js";
import { listIssues,createIssue,addIssueEvent,issueActions,issueEvidenceOptions,decisionDeskWithIssues,noteDecisionGroup } from "./issues.js";
import { buildInterviewBrief } from "./brief.js";
import { adoptCandidate, analyzeSession } from "./services.js";

const cfg = ensureDataDirs(getConfig());
const staticAsset=bootAssets(cfg.publicDir,{live:process.env.CDD_LIVE_ASSETS==="1"});
openDb();

if (svc.closeSelfLabelPendings()) svc.recomputeRollups();

svc.cleanupGenericLabelArtifacts();

jb.recoverInterruptedJobs();

svc.recomputeRollups();

function sendJson(res, status, body) {
  applySecurityHeaders(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8", extraHeaders = {}) {
  applySecurityHeaders(res);
  res.writeHead(status, { "Content-Type": contentType, ...extraHeaders });
  res.end(text);
}

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function parseJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString("utf8"));
}

function serveStatic(req, res, urlPath) {
  if(req.method!=="GET"&&req.method!=="HEAD")return sendJson(res,405,{ok:false,error:"method_not_allowed"});
  let asset;
  try{asset=staticAsset(urlPath,req.headers["accept-encoding"]);}
  catch{return sendJson(res,503,{ok:false,error:"assets_unavailable",message:"桌面资源正在更新，请稍后刷新。"});}
  if(!asset)return sendJson(res,404,{ok:false,error:"not_found"});
  applySecurityHeaders(res);
  res.writeHead(200,asset.headers);
  res.end(req.method==="HEAD"?undefined:asset.body);
}

const routes = [];
function route(method, pattern, handler, guard = null) {
  const names = [];
  const regex = new RegExp("^" + pattern.replace(/:([a-zA-Z]+)/g, (_, name) => {
    names.push(name);
    return "([^/]+)";
  }) + "$");
  routes.push({ method, regex, names, handler, guard });
}

const bool = (v) => v === "1" || v === "true";
const UI = "本机界面";

route("GET", "/api/status", (req, res) => sendJson(res, 200, { ok: true, ...svc.dashboardStatus(), workspaceId:workspaceId(),demo:process.env.CDD_DEMO==="1",
  activeAnalyses:jb.listRunningJobs().filter(j=>j.session_id).map(({id,kind,session_id,started_at})=>({id,kind,session_id,started_at})) }));
route("GET","/api/evidence/:type/:id/proof",(req,res,ctx)=>{
  const table=({__proto__:null,fact:"facts",judgment:"judgments"})[ctx.params.type];
  if(!table)return sendJson(res,404,{ok:false,error:"not_found"});
  const db=openDb();
  const record=db.prepare("SELECT * FROM "+table+" WHERE id=?").get(ctx.params.id);
  if(!record?.event_record)return sendJson(res,404,{ok:false,error:"not_found"});
  const session=db.prepare("SELECT in_rollup,archived_at,temporary_view,current_analysis_id FROM sessions WHERE id=?").get(record.session_id);
  const binding=attributionStatus(db,table,record,session);
  try{const p=JSON.parse(record.event_record);sendJson(res,200,{ok:true,itemRevision:record.revision,sessionId:record.session_id,attribution:binding,attributionRevision:binding?.revision||null,proof:{version:p.version||1,issuer:p.issuer,source:p.source,subject:p.subject,originId:p.originId,assertionKind:p.assertionKind,independence:p.independence,independenceNote:p.independenceNote,excerpt:p.excerpt,context:p.context}});}
  catch{sendJson(res,409,{ok:false,error:"invalid_record"});}
},"original");

route("GET", "/api/health", (req,res,ctx)=>sendJson(res,200,ctx.query.get("view")==="version"
  ? {ok:true,appVersion:APP_VERSION,schemaVersion:schemaVersion(),workspaceId:workspaceId()} : {ok:true,...an.getHealth()}));
route("GET","/api/data-page",(req,res,ctx)=>{
  const raw=ctx.query.get("page")??"1";
  if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(Number(raw)))return sendJson(res,400,{ok:false,message:"请核对页码。"});
  return privateResult(res,readDataPage({filter:ctx.query.get("filter")??"all",page:Number(raw)}));
},"original");
route("GET", "/api/overview", (req, res, ctx) => sendJson(res, 200, { ok: true, ...an.getOverview({ sandbox: bool(ctx.query.get("sandbox")) }) }));
route("POST","/api/search",async(req,res)=>privateResult(res,an.searchRequest(await parseJson(req))),"original");
route("POST","/api/search-target",async(req,res)=>privateResult(res,an.verifySearchTarget(await parseJson(req))),"original");
route("GET", "/api/search", (req, res, ctx) => sendJson(res, 200, {
  ok: true,
  ...an.searchAll(ctx.query.get("q") || "", { limit: Number(ctx.query.get("limit")) || 8, sandbox: ctx.query.get("sandbox") !== "0" }),
}));

function privateResult(res,r) {
  return sendJson(res, r.ok ? 200 : (Number.isInteger(r.status) ? r.status : 400), r);
}
function reminderRoute(run){
  return async (req,res)=>{
    const body=await parseJson(req);
    if(!body||body.workspaceId!==workspaceId())return privateResult(res,{ok:false,status:409,error:"stale_workspace",message:"资料库已变更，请重新核对承诺。"});
    const {workspaceId:space,actionId,revision,op,personId,checked,stamp}=body;
    return privateResult(res,run({workspaceId:space,actionId,revision,op,personId,checked,stamp}));
  };
}
route("POST","/api/brief/reminder-preview",reminderRoute(previewBriefReminder),"original");
route("POST","/api/brief/reminder",reminderRoute(changeBriefReminder),"write");
route("GET","/api/brief/people",(req,res)=>privateResult(res,briefPeople()),"original");
route("GET","/api/journey",(req,res,ctx)=>privateResult(res,getJourney(ctx.query.get("person"))),"original");
route("POST","/api/journey",async(req,res)=>privateResult(res,changeJourney(await parseJson(req))),"write");
route("GET","/api/discussion",(req,res,ctx)=>privateResult(res,getDiscussion(ctx.query.get("study"))),"original");
route("POST","/api/discussion",async(req,res)=>privateResult(res,changeDiscussion(await parseJson(req))),"write");
route("GET","/api/rounds",(req,res,ctx)=>privateResult(res,getRounds(ctx.query.get("study"))),"original");
route("POST","/api/rounds",async(req,res)=>privateResult(res,changeRounds(await parseJson(req))),"write");
route("GET","/api/hypotheses",(req,res,ctx)=>privateResult(res,getHypotheses(ctx.query.get("study"),ctx.query.get("revision"))),"original");
route("POST","/api/hypotheses",async(req,res)=>privateResult(res,changeHypotheses(await parseJson(req))),"write");
route("GET","/api/agreements",(req,res,ctx)=>privateResult(res,getAgreements(Object.fromEntries(ctx.query))),"original");
route("POST","/api/agreements",async(req,res)=>privateResult(res,changeAgreement(await parseJson(req))),"write");
route("GET","/api/growth",(req,res,ctx)=>privateResult(res,getGrowth(Object.fromEntries(ctx.query))),"original");
route("GET","/api/growth-cycle",(req,res,ctx)=>privateResult(res,getCycles(Object.fromEntries(ctx.query))),"original");
route("POST","/api/growth-cycle",async(req,res)=>privateResult(res,changeCycle(await parseJson(req))),"write");
route("GET","/api/sessions/:id/after",(req,res,ctx)=>privateResult(res,getAfterSession(ctx.params.id)),"original");
route("GET","/api/recheck-marks",(req,res,ctx)=>privateResult(res,markPage(Object.fromEntries(ctx.query))),"original");
route("GET","/api/handoffs",(req,res,ctx)=>privateResult(res,getHandoffs(Object.fromEntries(ctx.query))),"original");
route("POST","/api/handoffs",async(req,res)=>privateResult(res,changeHandoff(await parseJson(req))),"write");
route("GET","/api/relisten",(req,res,ctx)=>privateResult(res,getRelisten(Object.fromEntries(ctx.query))),"original");
route("POST","/api/relisten",async(req,res)=>privateResult(res,changeRelisten(await parseJson(req))),"write");
route("GET","/api/echo",(req,res,ctx)=>privateResult(res,getEcho(Object.fromEntries(ctx.query))),"original");
route("POST","/api/echo",async(req,res)=>privateResult(res,changeEcho(await parseJson(req),{requireWorkspace:true})),"write");
route("POST","/api/week",async(req,res)=>privateResult(res,weekAgenda(await parseJson(req))),"original");
route("POST","/api/sessions/page",async(req,res)=>privateResult(res,svc.listSessionPage(await parseJson(req))),"original");
route("GET","/api/sampling",(req,res,ctx)=>privateResult(res,getSampling(ctx.query.get("study"))),"original");
route("POST","/api/sampling",async(req,res)=>privateResult(res,changeSampling(await parseJson(req))),"write");
route("GET","/api/measures",(req,res,ctx)=>privateResult(res,listMeasures(ctx.query.get("study"))),"original");
route("GET","/api/measures/:id",(req,res,ctx)=>privateResult(res,getMeasure(ctx.params.id,ctx.query.get("revision"))),"original");
route("POST","/api/measures",async(req,res)=>privateResult(res,changeMeasure(await parseJson(req))),"write");
route("GET","/api/practice",(req,res,ctx)=>privateResult(res,getPractice({
  sessionId:ctx.query.get("session"),after:ctx.query.get("after"),id:ctx.query.get("id")
})),"original");
route("POST","/api/practice",async(req,res)=>privateResult(res,changePractice(await parseJson(req),{requireWorkspace:true})),"write");
route("GET","/api/impact/:type/:id",(req,res,ctx)=>privateResult(res,previewEvidenceImpact({...ctx.params,revision:ctx.query.get("revision")})),"original");
route("GET","/api/feedback",(req,res)=>privateResult(res,listFeedback()),"original");
route("GET","/api/feedback/today",(req,res)=>{
  const {rows}=listFeedback();
  const agenda=sampleAgenda().filter(t=>t.state!=="closed"&&(t.due||t.checkCount));
  const sampling=agenda.reduce((a,t)=>({due:a.due+t.due,paused:a.paused+t.checkCount}),{due:0,paused:0});
  if(agenda.length===1)sampling.study=agenda[0].id;
  privateResult(res,{ok:true,sampling,due:rows.filter(r=>r.due).length,paused:rows.filter(r=>r.paused&&["planned","waiting"].includes(r.stage)).length});
},"original");
route("GET","/api/feedback/context",(req,res,ctx)=>privateResult(res,feedbackContext({sessionId:ctx.query.get("session"),actionId:ctx.query.get("action")})),"original");
route("GET","/api/feedback/:id",(req,res,ctx)=>privateResult(res,getFeedback(ctx.params.id)),"original");
route("POST","/api/feedback",async(req,res)=>privateResult(res,changeFeedback(await parseJson(req))),"write");
route("GET","/api/notebooks",(req,res)=>privateResult(res,listNotebooks()),"original");
route("GET","/api/notebooks/:id",(req,res,ctx)=>privateResult(res,getNotebook(ctx.params.id)),"original");
route("POST","/api/notebooks",async(req,res)=>privateResult(res,changeNotebook(await parseJson(req),{requireWorkspace:true})),"write");
route("POST","/api/compare",async(req,res)=>privateResult(res,compareInterviews(await parseJson(req))),"original");
route("GET", "/api/coach", (req,res,ctx) => privateResult(res,getCoach({
  sessionId:ctx.query.get("sessionId"),speaker:ctx.query.get("speaker")
})), "original");
route("POST", "/api/coach", async (req,res) => privateResult(res,saveCoach(await parseJson(req))), "write");
route("POST","/api/coverage/source",async(req,res)=>privateResult(res,coverageSource(await parseJson(req))),"original");
route("GET","/api/coverage",(req,res,ctx)=>privateResult(res,rosterCoverage(Number(ctx.query.get("days")||90),ctx.query.get("group")||"team")),"original");
route("GET", "/api/studies", (req,res) => privateResult(res,listStudies()), "original");
route("GET", "/api/studies/map", (req,res,ctx) => privateResult(res,studyMap(Number(ctx.query.get("offset")))), "original");
route("GET", "/api/studies/choices", (req,res) => privateResult(res,studyChoices()), "original");
route("GET", "/api/studies/:id", (req,res,ctx) => privateResult(res,getStudy(ctx.params.id)), "original");
route("POST", "/api/studies", async (req,res) => privateResult(res,changeStudy(await parseJson(req))), "write");

route("POST", "/api/studies/search", async (req,res) => privateResult(res,searchPassages(await parseJson(req))), "original");
route("GET", "/api/today", (req, res) => privateResult(res,{ok:true,...td.getTodayData()}));
route("GET", "/api/followups", (req,res,ctx) => sendJson(res,200,{ok:true,...fu.listFollowups({compact:ctx.query.get("compact")==="1"})}));
route("GET", "/api/evidence/quality", (req, res) => sendJson(res, 200, { ok: true, ...ev.qualityGlobal() }));
route("GET", "/api/evidence/backlinks", (req, res, ctx) => sendJson(res, 200, {
  ok: true, items: ev.insightsReferencing(ctx.query.get("type") || "", ctx.query.get("id") || ""),
}));
route("GET", "/api/jobs/:id", (req, res, ctx) => {
  const job = jb.getJob(ctx.params.id);
  if (!job) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendJson(res, 200, { ok: true, job });
});
route("GET", "/api/jobs", (req, res, ctx) => sendJson(res, 200, {
  ok: true, jobs: jb.listRecentJobs({ kind: ctx.query.get("kind") || null, limit: Number(ctx.query.get("limit")) || 20 }),
}));
route("GET", "/api/insights", (req, res, ctx) => {
  const scope = ctx.query.get("scope") || "";
  const key = ctx.query.get("key") || "";
  if (scope && key) {
    const includeIgnored = bool(ctx.query.get("all"));
    return sendJson(res, 200, {
      ok: true, scope, subject_key: key,
      items: ins.listInsightsFor(scope, key, { includeIgnored }),
      counts: ins.insightCountsFor(scope, key),
    });
  }
  const status = ctx.query.get("status") || "";
  return sendJson(res, 200, { ok: true, items: ins.listAllInsights({ status: status || undefined }), counts: ins.insightCounts() });
});
route("GET", "/api/insights/options", (req, res, ctx) => sendJson(res, 200, {
  ok: true, items: ins.evidenceOptions(ctx.query.get("scope") || "", ctx.query.get("key") || ""),
}));
route("GET", "/api/insights/:id", (req, res, ctx) => {
  const insight = ins.getInsight(ctx.params.id,{verify:bool(ctx.query.get("verify"))});
  if (!insight) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendJson(res, 200, { ok: true, insight });
});
route("POST","/api/insights/options",async(req,res)=>privateResult(res,ins.insightOptions(await parseJson(req))),"write");
route("POST","/api/insights/materials",async(req,res)=>privateResult(res,ins.insightMaterials(await parseJson(req))),"write");
route("POST","/api/insights/preview",async(req,res)=>privateResult(res,ins.previewInsights(await parseJson(req))),"write");
route("POST", "/api/insights/generate", async (req, res) => {
  const body = await parseJson(req).catch(() => null);
  if(!body || typeof body!=="object" || Array.isArray(body))return sendJson(res,400,{ok:false,error:"invalid_body",message:"未读取到有效请求，未启动分析。"});
  const result = ins.startInsightGeneration(body);
  return privateResult(res,result);
}, "write");
route("POST", "/api/insights", async (req, res) => {
  const body = await parseJson(req);
  const result = ins.createInsight({
    scope: body.scope, key: body.key, title: body.title, claim: body.claim,
    implication: body.implication || "", evidence: body.evidence || [],
    origin: "human", status: "candidate", changedBy: UI,
  });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("PATCH", "/api/insights/:id", async (req, res, ctx) => {
  const body = await parseJson(req);
  const result = ins.updateInsight(ctx.params.id, body, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/insights/:id/status", async (req, res, ctx) => {
  const body = await parseJson(req);
  const result = ins.setInsightStatus(ctx.params.id, body.status, { support:body.support, changedBy: UI, note: body.note || "" });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/insights/:id/merge", async (req, res, ctx) => {
  const body = await parseJson(req);
  const result = ins.mergeInsights(ctx.params.id, body.targetId, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");

route("GET", "/api/sessions", (req, res, ctx) => sendJson(res, 200, {
  ok: true,
  sessions: svc.listSessions({
    includeTemporary: ctx.query.get("temporary") !== "0",
    q: ctx.query.get("q") || "",
    status: ctx.query.get("status") || "",
    rollup: ctx.query.get("rollup") || "",
    archived: bool(ctx.query.get("archived")),
    from: ctx.query.get("from") || "",
    to: ctx.query.get("to") || "",
    sort: ctx.query.get("sort") || "date_desc",
  }),
}));
route("POST", "/api/sessions/import", async (req, res) => {
  const body = await parseJson(req);
  if (!body.content) return sendJson(res, 400, { ok: false, error: "content_required" });
  const row = svc.importTranscript({
    title: body.title,
    date: body.date,
    filename: body.filename,
    content: body.content,
    note: body.note || "",requireUnique:body.requireUnique===true,
  });
  if(row.error==="duplicate_import")return sendJson(res,409,row);
  return sendJson(res, 200, { ok: true, ...row });
}, "write");
route("POST", "/api/sessions/check-duplicate", async (req, res) => {
  const body = await parseJson(req);
  if (!body.content) return sendJson(res, 400, { ok: false, error: "content_required" });
  return sendJson(res, 200, { ok: true, duplicate: svc.findDuplicateSession(body.content) });
}, "write");
route("GET", "/api/sessions/:id", (req, res, ctx) => {
  const detail = svc.getSession(ctx.params.id,{historyMaterials:ctx.query.get("historyMaterials")==="1"});
  if (!detail) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendJson(res, 200, {ok:true,...detail,modelRestricted:!modelUse(openDb()).allowsSession(ctx.params.id)});
});
route("PATCH", "/api/sessions/:id", async (req, res, ctx) => {
  const body = await parseJson(req);
  const result = svc.updateSessionMeta
    ? svc.updateSessionMeta(ctx.params.id, body, UI)
    : adm.updateSession(ctx.params.id, body, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/sessions/:id/archive", (req, res, ctx) => {
  const result = adm.archiveSession(ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/sessions/:id/restore", (req, res, ctx) => {
  const result = adm.restoreSession(ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("DELETE", "/api/sessions/:id", (req, res, ctx) => {
  const result = adm.deleteArchivedSession(ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("GET", "/api/sessions/:id/original", (req, res, ctx) => {
  const text = svc.getOriginalText(ctx.params.id);
  if (text == null) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendText(res, 200, text);
}, "original");
route("GET", "/api/sessions/:id/transcript", (req, res, ctx) => {
  const parsed = svc.getParsedTranscript(ctx.params.id);
  if (!parsed) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendJson(res, 200, { ok: true, transcript: parsed });
}, "original");
route("GET", "/api/sessions/:id/analysis", (req, res, ctx) => {
  const ver = ctx.query.get("version");
  const row = svc.getAnalysisContent(ctx.params.id, ver ? Number(ver) : null, {readOnly:true});
  if (!row) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendJson(res, 200, {
    ok: true,
    analysis: {
      id: row.id,
      session_id: row.session_id,
      version: row.version,
      status: row.status,
      content_md: row.content_md,
      prompt_version: row.prompt_version,
      material: row.material,
      sourceNotes: row.sourceNotes,
      reviewQuestions: row.reviewQuestions,
      excludedFollowups: row.excludedFollowups,
      model_resolved: row.model_resolved,
      error_reason: row.error_reason,
      duration_ms: row.duration_ms,
      created_at: row.created_at,
    },
  });
});
route("GET", "/api/sessions/:id/export", (req, res, ctx) => {
  const out = adm.exportSession(ctx.params.id, ctx.query.get("format") === "json" ? "json" : "md");
  if (!out) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendText(res, 200, out.body, out.contentType, {
    "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(out.filename),
  });
}, "original");
route("GET","/api/sessions/:id/model-use",(req,res,ctx)=>privateResult(res,getModelUse(ctx.params.id)),"original");
route("POST","/api/sessions/:id/model-use",async(req,res,ctx)=>{
  const input=await parseJson(req);
  if(input?.checked!==true||input.workspaceId!==workspaceId())return privateResult(res,{ok:false,status:409,message:"请重新核对这条访谈和资料库。"});
  privateResult(res,setModelUse({sessionId:ctx.params.id,localOnly:input.localOnly,version:input.version}));
},"write");
route("GET", "/api/sessions/:id/analysis-preview", (req,res,ctx)=>privateResult(res,svc.previewAnalysis(ctx.params.id,{
  mode:ctx.query.get("mode")||"solo", replace:ctx.query.get("replace")==="1"
})), "original");
route("POST", "/api/sessions/:id/analyze", async (req, res, ctx) => {
  const body = await parseJson(req).catch(() => null);
  if(!body || typeof body!=="object" || Array.isArray(body))return sendJson(res,400,{ok:false,error:"invalid_body",message:"未读取到有效请求，未启动分析。"});
  const result = await analyzeSession(ctx.params.id, { candidateOnly: body.candidateOnly !== false, mode:body.mode,authorized:body.authorized===true,inputRevision:body.inputRevision });
  return privateResult(res,result);
}, "write");
route("POST", "/api/sessions/:id/adopt", async (req, res, ctx) => {
  const body = await parseJson(req).catch(() => null);
  const version = body?.version;
  if (!Number.isSafeInteger(version) || version < 1)
    return sendJson(res,400,{ok:false,error:"invalid_version",message:"请先选择要采用的分析版本。"});
  const result = adoptCandidate(ctx.params.id, version, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("GET", "/api/sessions/:id/candidate-diff", (req, res, ctx) => {
  const diff = svc.getSession(ctx.params.id)?.candidate?.diff || null;
  if (!diff) return sendJson(res, 404, { ok: false, error: "no_candidate" });
  return sendJson(res, 200, { ok: true, diff });
});
route("POST", "/api/sessions/:id/commit", (req, res, ctx) => {
  const result = svc.commitSessionToRollup(ctx.params.id, { changedBy: "ui" });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/sessions/:id/remove-from-rollup", (req, res, ctx) => {
  const result = adm.removeSessionFromRollup(ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("GET", "/api/analyses/:id/log", (req, res, ctx) => {
  const out = svc.getAnalysisLog(ctx.params.id);
  if (!out) return sendJson(res, 404, { ok: false, error: "not_found" });
  return sendJson(res, 200, { ok: true, ...out });
}, "original");

route("POST","/api/items/page",async(req,res)=>privateResult(res,itemPage(await parseJson(req))),"original");
route("GET", "/api/items", (req, res, ctx) => sendJson(res, 200, {
  ok: true,
  ...an.listItems({
    query: ctx.query.get("q") || "",
    type: ctx.query.get("type") || "",
    speaker: ctx.query.get("speaker") || "",
    sessionId: ctx.query.get("session_id") || "",
    dept: ctx.query.get("dept") || "",
    tag: ctx.query.get("tag") || "",
    origin: ctx.query.get("origin") || "",
    rollup: ctx.query.get("rollup") || "",
    from: ctx.query.get("from") || "",
    to: ctx.query.get("to") || "",
    sandbox: bool(ctx.query.get("sandbox")),
    limit: Number(ctx.query.get("limit")) || 50,
    offset: Number(ctx.query.get("offset")) || 0,
    sort: ctx.query.get("sort") || "date_desc",
  }),
}));
route("GET", "/api/actions", (req, res, ctx) => sendJson(res, 200, {
  ok: true,
  ...an.listActions({ status: ctx.query.get("status") || "", kind: ctx.query.get("kind") || "", sandbox: bool(ctx.query.get("sandbox")) }),
}));

route("POST", "/api/review/:type/:id", async (req, res, ctx) => {
  const body=await parseJson(req);
  if(req.headers["x-cdd-workspace"] && body?.decision==="withdraw" && !body.impactStamp)
    return sendJson(res,409,{ok:false,error:"impact_changed",message:"请先核对撤回影响。"});
  const result = svc.reviewItem(ctx.params.type,ctx.params.id,body,UI);
  return sendJson(res, result.ok?200:result.status===409?409:400, result);
}, "write");

function itemPatch(table) {
  const update={facts:svc.updateFact,judgments:svc.updateJudgment,actions:svc.updateAction}[table];
  return async (req, res, ctx) => {
    const body=await parseJson(req);
    if (body?.score!=null||body?.scores!=null)
      return sendJson(res,405,{ok:false,error:"scores_readonly",message:"分数不可通过接口修改"});
    if(typeof body?.revision!=="string"||!body.revision)
      return sendJson(res,409,{ok:false,error:"stale",message:"缺少打开时的版本，请刷新后核对。"});
    const result=update(ctx.params.id,body,UI);
    const key=table.slice(0,-1);
    if(result.ok && result[key]){
      const {event_record,speech_note,legacy_review_note,review_note,...row}=result[key];
      result[key]={...row,review_note:Boolean(review_note)};
    }
    return privateResult(res,result);
  };
}
route("PATCH", "/api/facts/:id", itemPatch("facts"), "write");
route("PATCH", "/api/judgments/:id", itemPatch("judgments"), "write");
route("DELETE", "/api/facts/:id", (req, res, ctx) => {
  const result = svc.deleteItem("fact", ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 404, result);
}, "write");
route("DELETE", "/api/judgments/:id", (req, res, ctx) => {
  const result = svc.deleteItem("judgment", ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 404, result);
}, "write");
route("PATCH", "/api/actions/:id", itemPatch("actions"), "write");
route("POST","/api/followups/complete",async(req,res)=>{
  const input=await parseJson(req);
  return privateResult(res,svc.completeActions(input?.items,UI));
},"write");
route("DELETE", "/api/actions/:id", (req, res, ctx) => {
  const result = svc.deleteItem("action", ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 404, result);
}, "write");
for(const type of ["fact","judgment"])route("POST","/api/"+type+"s/:id/dept-tag",async(req,res,ctx)=>{
  const body=await parseJson(req).catch(()=>null);
  if(!body||!Object.hasOwn(body,"tag"))
    return sendJson(res,400,{ok:false,error:"invalid_tag",message:"未收到有效的标记操作，原标记已保留。"});
  const result=svc.setDeptTag(type,ctx.params.id,body.tag??null,UI,body.revision??"");
  if(result.item)result.item={id:result.item.id,session_id:result.item.session_id,dept_tag:result.item.dept_tag,revision:result.item.revision};
  return privateResult(res,result);
},"write");

route("GET","/api/sessions/:id/decision-desk",(req,res,ctx)=>{const desk=decisionDeskWithIssues(ctx.params.id);sendJson(res,desk?200:404,desk?{ok:true,...desk}:{ok:false,error:"not_found"});},"original");
route("POST","/api/sessions/:id/decision-desk/note",async(req,res,ctx)=>{const result=noteDecisionGroup(ctx.params.id,await parseJson(req));sendJson(res,result.ok?200:400,result);},"write");
route("GET","/api/issues/:scope/:key",(req,res,ctx)=>sendJson(res,200,{ok:true,issues:listIssues(ctx.params.scope,ctx.params.key),actions:issueActions(ctx.params.scope,ctx.params.key),evidenceOptions:issueEvidenceOptions(ctx.params.scope,ctx.params.key)}),"original");
route("POST","/api/issues",async(req,res)=>{const result=createIssue(await parseJson(req));sendJson(res,result.ok?200:400,result);},"write");
route("POST","/api/issues/:id/events",async(req,res,ctx)=>{const result=addIssueEvent(ctx.params.id,await parseJson(req));sendJson(res,result.ok?200:400,result);},"write");

route("POST","/api/views/review-group",async(req,res)=>privateResult(res,readReviewGroup(await parseJson(req))),"original");
route("GET", "/api/views/:kind", (req, res, ctx) => {
  const kind = ctx.params.kind;
  if (!["dept", "person", "max"].includes(kind)) return sendJson(res, 404, { ok: false, error: "not_found" });
  if(ctx.query.get("desk")==="2")return privateResult(res,readViewPage(kind,{
    grouped:ctx.query.get("grouped")==="1",
    key:ctx.query.get("key")||"",person:ctx.query.get("person")==="1",sandbox:bool(ctx.query.get("sandbox"))
  }));
  if (kind!=="max" && bool(ctx.query.get("desk"))) {
    const data=svc.getComputedViews({scope:kind,sandbox:bool(ctx.query.get("sandbox"))});
    return sendJson(res,200,{ok:true,meta:data.meta,...reviewDesk(kind,ctx.query.get("key"),data[kind])});
  }
  if (bool(ctx.query.get("computed")) || bool(ctx.query.get("sandbox"))) {
    const computed = svc.getComputedViews({ scope:kind,sandbox: bool(ctx.query.get("sandbox")) });
    return sendJson(res, 200, { ok: true, views: computed[kind], meta: computed.meta });
  }
  return sendJson(res, 200, { ok: true, views: svc.getRollup(kind) });
});
route("GET", "/api/people/:key", (req, res, ctx) => sendJson(res, 200, {
  ok: true, ...an.getPersonDetail(ctx.params.key, { sandbox: bool(ctx.query.get("sandbox")) }),
}));
route("GET", "/api/people/:key/brief", (req, res, ctx) => {
  const id=ctx.params.key,exact=ctx.query.get("person")==="1";
  const changed=()=>sendJson(res,409,{ok:false,error:"stale_person",message:"员工身份已变化，请返回简报目录重新选择。"});

  if(exact&&!openDb().prepare("SELECT 1 FROM people WHERE id=?").get(id))return changed();
  const brief=buildInterviewBrief(id);
  if(exact&&brief.person?.id!==id)return changed();
  return sendJson(res,200,brief);
});
route("GET", "/api/departments", (req, res, ctx) => sendJson(res, 200, {
  ok: true, departments: an.listDepartments({ sandbox: bool(ctx.query.get("sandbox")) }),
}));
route("GET", "/api/departments/:key", (req, res, ctx) => sendJson(res, 200, {
  ok: true, ...an.getDeptDetail(ctx.params.key, { sandbox: bool(ctx.query.get("sandbox")) }),
}));

route("GET", "/api/pending", (req, res) => sendJson(res, 200, { ok: true, items: svc.listPending(), rosterPeople: svc.listRosterPeople() }));
route("GET", "/api/pending/unmatched-speakers", (req, res, ctx) => sendJson(res, 200, {
  ok: true, items: an.listUnmatchedSpeakers({ sandbox: bool(ctx.query.get("sandbox")) }),
}));
route("POST", "/api/pending", async (req, res) => {
  const body = await parseJson(req);
  if(!body||body.workspaceId!==workspaceId())return privateResult(res,{ok:false,status:409,error:"stale_workspace",message:"请刷新后在当前资料库登记。"});
  const {names,sessionId}=body;
  if(!Array.isArray(names)||names.length<2||names.length>24||
     names.some(n=>typeof n!=="string"||!n.trim()||n.trim().length>80)||
     new Set(names.map(n=>n.trim())).size!==names.length||Object.hasOwn(body,"sessionIds")||
     (sessionId!=null&&(typeof sessionId!=="string"||!sessionId.trim())))
    return privateResult(res,{ok:false,error:"invalid_names",message:"请提供 2 至 24 个不同写法，每个不超过 80 字，一次只能关联一场。"});
  const item=svc.createPendingSamePerson({names,sessionIds:sessionId?[sessionId]:[]});
  if(!item)return privateResult(res,{ok:false,error:"invalid_scope",message:"未找到匹配的当前发言。请核对原场或仅保存提醒。"});
  return sendJson(res, 200, { ok: true, item });
}, "write");
route("POST","/api/pending/speaker-preview",async(req,res)=>{
  const b=await parseJson(req);
  if(!b||b.workspaceId!==workspaceId())return privateResult(res,{ok:false,status:409,message:"资料库已变更，请刷新后重试。"});
  const {workspaceId:space,label,pendingId,sessionId,personId}=b;
  return privateResult(res,previewSpeakerAssignment({workspaceId:space,label,pendingId,sessionId,personId}));
},"original");
function speakerChoice(body={}){
  const {workspaceId,stamp,sessionId,label,pendingId,personId,checked,note}=body||{};
  return {workspaceId,stamp,sessionId,label,pendingId,personId,checked,note};
}
route("POST","/api/evidence/attribution",async(req,res)=>{
  const {type,id,workspaceId,revision,personId,decision,checked}=await parseJson(req)||{};
  return privateResult(res,svc.confirmAttribution({type,id,workspaceId,revision,personId,decision,checked}));
},"write");
route("POST", "/api/pending/speaker-assign", async (req, res) => {
  const body = await parseJson(req);
  const item = svc.createPendingSpeakerAssign({ label: body.label, sessionIds: body.sessionIds || [], evidence: body.evidence || [] });
  if (!item) return sendJson(res, 400, { ok: false, error: "label_required", message: "需要说话人标签" });
  return sendJson(res, 200, { ok: true, item });
}, "write");
route("POST", "/api/pending/assign-label", async (req, res) => {
  const body = await parseJson(req);
  return privateResult(res,svc.assignLabelToRosterPerson(speakerChoice(body)));
}, "write");
route("POST","/api/pending/same-preview",async(req,res)=>{
  const b=await parseJson(req);
  if(!b||b.workspaceId!==workspaceId())return privateResult(res,{ok:false,status:409,message:"资料库已变更，请刷新后重试。"});
  return privateResult(res,previewSamePerson(speakerChoice(b)));
},"original");
route("POST","/api/people/merge-preview",async(req,res)=>{
  const b=await parseJson(req);
  if(!b||b.workspaceId!==workspaceId())return privateResult(res,{ok:false,status:409,message:"资料库已变更，请刷新后重试。"});
  const {workspaceId:space,sourceId,targetId}=b;
  return privateResult(res,previewPeopleMerge({workspaceId:space,sourceId,targetId}));
},"original");
route("POST", "/api/people/merge", async (req, res) => {
  const body = await parseJson(req);
  const {sourceId,targetId,workspaceId:space,stamp,checked}=body||{};
  return privateResult(res,svc.mergePeople({sourceId,targetId,workspaceId:space,stamp,checked}));
}, "write");
route("POST", "/api/people/attribute-unlabeled", async (req, res) => {
  const body = await parseJson(req);
  return privateResult(res,svc.attributeUnlabeledToPerson(body));
}, "write");
route("POST", "/api/pending/:id/resolve", async (req, res, ctx) => {
  const body = await parseJson(req);
  return privateResult(res,svc.resolvePending(ctx.params.id, body?.decision, body?.note || "", speakerChoice(body)));
}, "write");
route("POST", "/api/pending/:id/resolve-speaker", async (req, res, ctx) => {
  const body = await parseJson(req);
  return privateResult(res,svc.resolveSpeakerAssign(ctx.params.id, body?.decision, speakerChoice(body)));
}, "write");

route("GET", "/api/versions", (req, res, ctx) => sendJson(res, 200, {
  ok: true,
  versions: svc.listVersions({
    sessionId: ctx.query.get("session_id") || undefined,
    entityType: ctx.query.get("entity_type") || undefined,
    date: ctx.query.get("date") || undefined,
    createdAfter: ctx.query.get("created_after") || undefined,
    createdBefore: ctx.query.get("created_before") || undefined,
  }),
}));
route("POST", "/api/versions/:id/restore", (req, res, ctx) => {
  const result = svc.restoreVersion(ctx.params.id, UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");

route("GET", "/api/roster", (req, res) => sendJson(res, 200, {
  ok: true,
  people: svc.listPeople(),
  departments: svc.listDepartments(),
  formatNote: "已定格式：工号,姓名,一级部门,二级部门。",
}));
route("POST", "/api/roster/import", async (req, res) => {
  const body = await parseJson(req);
  const payload = body.contentBase64
    ? adm.parseRosterFile({ contentBase64: body.contentBase64, filename: body.filename })
    : (body.content || "");
  const result = svc.importRosterText(payload,body.filename||"roster.csv",{
    decisions:body.decisions,basis:body.basis,stamp:body.stamp,requirePreview:!!req.headers["x-cdd-workspace"]
  });
  return sendJson(res,result.ok?200:result.status===409?409:400,result);
}, "write");
route("POST", "/api/roster/preview", async (req, res) => {
  const body = await parseJson(req);
  const result = adm.previewRosterImport({content:body.content,contentBase64:body.contentBase64,filename:body.filename,
    decisions:body.decisions,basis:body.basis});
  return sendJson(res,result.ok?200:result.status===409?409:400,result);
}, "write");

route("GET", "/api/history/catalog", (req, res) => sendJson(res, 200, {
  ok: true,
  catalog: svc.listKnownHistoryCatalog(),
  note: "请通过导入文字稿添加访谈。",
}));
route("POST", "/api/history/:id/promote", (req, res, ctx) => {
  const result = svc.promoteLegacySession(ctx.params.id, { changedBy: UI });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/history/:id/demote", (req, res, ctx) => {
  const result = svc.demoteLegacySession(ctx.params.id, { changedBy: UI });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/history/:id/convert", (req, res, ctx) => {
  const result = svc.convertLegacyToNormal(ctx.params.id, { changedBy: UI });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");

route("GET", "/api/sessions/:id/clarifications", (req, res, ctx) => privateResult(res,links.listSessionClarifications(ctx.params.id)), "original");
route("POST", "/api/sessions/:id/reanalyze", async (req, res, ctx) => {
  const body = await parseJson(req).catch(() => null);
  if(!body || typeof body!=="object" || Array.isArray(body))return sendJson(res,400,{ok:false,error:"invalid_body",message:"未读取到有效请求，未启动分析。"});
  const result = await svc.analyzeSession(ctx.params.id, { replace: true, mode:body.mode,authorized:body.authorized===true,inputRevision:body.inputRevision });
  return privateResult(res,result);
}, "write");
route("POST", "/api/sessions/:id/analysis/:version/restore", (req, res, ctx) => {
  const result = svc.restoreAnalysisVersion(ctx.params.id, Number(ctx.params.version), UI);
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST","/api/clarifications/people",async(req,res)=>privateResult(res,clarificationPeople(await parseJson(req))),"original");
route("POST", "/api/clarifications/resolve", async (req, res) => {
  const body = await parseJson(req);
  if (!body || typeof body!=="object" || Array.isArray(body))
    return privateResult(res,{ok:false,status:400,message:"请重新打开需要核对的问题。"});
  const {workspaceId,sessionId,key,revision,analysisId,analysisVersion,category,content,
    decision,createFact,canonicalName,personId,addAliases,note,source,eventRecord}=body;
  return privateResult(res,links.resolveClarification({
    workspaceId,sessionId,key,revision,analysisId,analysisVersion,category,content,
    decision,createFact,canonicalName,personId,addAliases,note,source,eventRecord
  }, UI));
}, "write");
route("POST","/api/links/page",async(req,res)=>privateResult(res,conflictPage(await parseJson(req))),"original");
route("POST","/api/links/options",async(req,res)=>privateResult(res,conflictOptions(await parseJson(req))),"original");
route("GET", "/api/links", (req, res, ctx) => sendJson(res, 200, {
  ok: true,
  links: links.listLinks({ status: ctx.query.get("status") || "", sessionId: ctx.query.get("session_id") || "" }),
}));
route("GET", "/api/links/:id", (req, res, ctx) => {
  const link = links.getLink(ctx.params.id);
  if (!link) return sendJson(res, 404, { ok: false, error: "not_found" });
  return privateResult(res,{ok:true,link});
}, "original");
route("POST", "/api/links/:id/decide", async (req, res, ctx) => {
  const body = await parseJson(req);
  const result = links.decideLink(ctx.params.id, { revision:body.revision,decision: body.decision, versions:body.versions, note: body.note || "", source:body.source, eventRecord:body.eventRecord, createFact: body.createFact !== false }, UI);
  return privateResult(res,result);
}, "write");
route("POST", "/api/links/manual", async (req, res) => {
  const body = await parseJson(req);
  const result = links.createManualLink({ versions:body.versions,aType: body.aType, aId: body.aId, bType: body.bType, bId: body.bId, reason: body.reason || "" }, UI);
  return privateResult(res,result);
}, "write");

route("GET", "/api/settings", (req, res) => sendJson(res, 200, { ok: true, ...adm.getSettings() }));
const saveWeights = async (req, res) => {
  const body = await parseJson(req);
  const result = adm.saveScoreWeights({ weights: body.weights, confirmed: body.confirmed, note: body.note });
  return sendJson(res, result.ok ? 200 : 400, result);
};
route("PUT", "/api/settings/weights", saveWeights, "write");
route("POST", "/api/settings/weights", saveWeights, "write");
route("POST", "/api/settings/weights/preview", async (req, res) => {
  const body = await parseJson(req);
  const result = adm.previewScoreWeights({ weights: body.weights });
  return sendJson(res, result.ok ? 200 : 400, result);
}, "write");
route("POST", "/api/backup", (req, res) => sendJson(res, 200, adm.createBackup()), "write");
route("POST","/api/backups/rehearse",async(req,res)=>privateResult(res,await adm.inspectBackup(await parseJson(req))),"write");
route("GET", "/api/backups", (req, res) => sendJson(res, 200, { ok: true, backups: adm.listBackups() }));
route("GET", "/api/export/all", (req, res) => {
  const out = adm.exportAll();
  return sendText(res, 200, out.body, out.contentType, {
    "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(out.filename),
  });
}, "original");

async function handleApi(req, res, url) {
  const method = req.method || "GET";
  const current=workspaceId();
  res.setHeader("X-CDD-Workspace",current);
  res.setHeader("Cache-Control","no-store");
  if(req.headers["x-cdd-workspace"]!==undefined && req.headers["x-cdd-workspace"]!==current)
    return sendJson(res,409,{ok:false,message:"当前资料库已切换，请保留草稿，刷新后核对工作区。"});
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = url.pathname.match(r.regex);
    if (!m) continue;
    if (r.guard === "write" && !guardWrite(req, res, cfg.port)) return;
    if (r.guard === "original" && !guardOriginalRead(req, res, cfg.port)) return;
    const params = {};
    r.names.forEach((name, i) => { params[name] = decodeURIComponent(m[i + 1]); });
    await r.handler(req, res, { params, query: url.searchParams, url });
    return;
  }
  if (url.pathname.startsWith("/api/scores") && method !== "GET") {
    return sendJson(res, 405, { ok: false, error: "scores_readonly", message: "分数不可通过接口修改" });
  }
  return sendJson(res, 404, { ok: false, error: "not_found" });
}

const server = http.createServer(async (req, res) => {
  try {
    if (rejectIfBadHost(req, res)) return;
    if (req.method === "OPTIONS") {
      applySecurityHeaders(res);
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "cors_preflight_denied" }));
      return;
    }
    const url = new URL(req.url || "/", "http://" + cfg.host + ":" + cfg.port);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (err) {
    if(err?.code==="views_changed"&&err.statusCode===409)
      return sendJson(res,409,{ok:false,error:"views_changed",message:"正在更新访谈资料，请稍后重试。"});
    sendJson(res, 500, { ok: false, error: "server_error", message: String(err.message || err) });
  }
});

if (cfg.host !== "127.0.0.1") {
  console.error("拒绝启动：host 必须是 127.0.0.1，当前为", cfg.host);
  process.exit(1);
}

server.listen(cfg.port, "127.0.0.1", () => {
  const status = svc.dashboardStatus();
  console.log("沟通诊断看板已启动 http://127.0.0.1:" + cfg.port);
  console.log("数据目录: " + cfg.dataDir);
  console.log("部署位置: " + (cfg.deploymentLocation || "（未指定）"));
  console.log("agy: " + (status.agy.configured ? "已配置路径" : "尚未配置 — " + status.agy.message));
});
