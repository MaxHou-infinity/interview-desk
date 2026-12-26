import { loadUnifiedItems } from "./analytics.js";
import { openDb } from "./db.js";
import { reminderStates } from "./brief-reminders.js";
import { isNonObligationKind } from "./parse-facts.js";
import { readWithMaterials } from "./analysis-materials.js";

export const FOLLOWUP_BUCKETS = ["overdue", "today", "week", "later", "nodue"];
export const FOLLOWUP_BUCKET_LABEL = {
  overdue: "已逾期", today: "今天到期", week: "本周到期", later: "以后到期", nodue: "没有期限",
};

export function localDateStr(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  return localDateStr(dt);
}

export function weekWindow(today = localDateStr()) {
  const [y, m, d] = today.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const dow = (date.getDay() + 6) % 7;
  const start = addDays(today, -dow);
  const end = addDays(start, 6);
  return { start, end };
}

export function validDue(due) {
  const m = String(due || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (dt.getFullYear() !== Number(m[1]) || dt.getMonth() !== Number(m[2]) - 1 || dt.getDate() !== Number(m[3])) return null;
  return m[0];
}

export function bucketOf(due, today = localDateStr()) {
  const d = validDue(due);
  if (!d) return "nodue";
  if (d < today) return "overdue";
  if (d === today) return "today";
  const { end } = weekWindow(today);
  if (d <= end) return "week";
  return "later";
}

function decorate(it, today) {
  return {
    ...it,
    bucket: it.status === "done" || it.status === "dropped" ? "closed" : bucketOf(it.due, today),
    dueValid: Boolean(validDue(it.due)),
  };
}

export function listFollowups({ today = localDateStr(),activeOnly=false,compact=false } = {}) {

  if(activeOnly)return loadFollowups(today,activeOnly,compact);
  return readWithMaterials(openDb(),()=>loadFollowups(today,activeOnly,compact),()=>{
    throw Object.assign(new Error("跟进资料正在变化，请刷新后重试。"),{code:"views_changed",statusCode:409});
  });
}

function loadFollowups(today,activeOnly,compact){
  const { items, sessions } = loadUnifiedItems({ sandbox:false, actionsOnly:true, activeOnly:activeOnly||compact });

  const queue = new Map();

  const pending=compact&&!activeOnly?openDb().prepare(`SELECT session_id,kind,original_kind
    FROM actions WHERE draft_state='review' AND coalesce(nullif(status,''),'open')='open'
      AND NOT length(coalesce(local_only,'')) ORDER BY created_at,rowid`).iterate():items;
  for (const x of pending) {
    if(compact&&!activeOnly){
      if(isNonObligationKind(x.kind)||isNonObligationKind(x.original_kind))continue;
    }else if (x.local_only || x.draft_state !== "review" || !["promise","action"].includes(x.type) || x.status !== "open") continue;
    const session=sessions.get(x.session_id);
    if(!session)continue;
    const row = queue.get(x.session_id) || {session_id:x.session_id,title:session.title,date:session.date||null,count:0};
    row.count++;
    queue.set(x.session_id,row);
  }
  const reviewSessions = [...queue.values()].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const actions = items
    .filter((it) => (it.type === "action" || it.type === "promise") && it.in_rollup)
    .map((it) => decorate(it, today));
  const open = actions.filter((a) => a.status === "open");
  const counts = { total: actions.length, open: open.length, done: actions.filter((a) => a.status === "done").length, dropped: actions.filter((a) => a.status === "dropped").length };
  for (const b of FOLLOWUP_BUCKETS) counts[b] = open.filter((a) => a.bucket === b).length;
  counts.promisesOpen = open.filter((a) => a.type === "promise").length;
  counts.actionsOpen = open.filter((a) => a.type !== "promise").length;
  const groups = {};
  for (const b of [...FOLLOWUP_BUCKETS, "closed"]) groups[b] = [];
  for (const a of actions) groups[a.bucket]?.push(a);
  for (const k of Object.keys(groups)) {
    groups[k].sort((a, b) => {
      const da = validDue(a.due) || "9999-99-99", db = validDue(b.due) || "9999-99-99";
      return da.localeCompare(db)
        || (a.type === "promise" ? 0 : 1) - (b.type === "promise" ? 0 : 1)
        || String(b.date || "").localeCompare(String(a.date || ""));
    });
  }
  if(compact){

    const reminders=reminderStates(openDb());
    for(const [bucket,rows] of Object.entries(groups)){
      groups[bucket]=rows.map(({id,type,kind,session_id,session_title,date,status,revision,owner,ownerAssigned,ownerSelf,
          ownerReason,due,content,outcome,completed_at})=>
        ({id,type,kind,bucket,session_id,session_title,date,status,revision,owner,ownerAssigned,ownerSelf,
          ownerReason,due,content,outcome,completed_at,reminder:reminders.get(id)||null}));
    }
    return {today,week:weekWindow(today),counts,groups,reviewSessions};
  }
  return { today, week: weekWindow(today), counts, groups, items: actions, reviewSessions };
}

export function followupSummary(opts = {}) {
  const { counts } = listFollowups(opts);
  return counts;
}

export function followupWeek(today = localDateStr(), { items } = listFollowups({ today })) {
  const { start, end } = weekWindow(today);
  const doneThisWeek = items.filter((a) => {
    if (a.status !== "done" || !a.completed_at) return false;
    const day = localDateStr(new Date(a.completed_at));
    return day >= start && day <= end;
  }).length;
  return { doneThisWeek, weekStart: start, weekEnd: end };
}
