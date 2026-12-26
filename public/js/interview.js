export function todayPriorities(counts, candidates, first) {
  const { sessionsFailed, sessionsImported } = counts;
  const tasks = [];
  if (counts.overdueFollowups) {
    tasks.push({
      id: "followup-overdue", kind: "followup", tone: "danger",
      title: counts.overdueFollowups + " 条跟进已逾期",
      hint: "核对负责人，记录进展或调整期限。",
      href: "#/followups?bucket=overdue",
    });
  }
  if (counts.todayFollowups) {
    tasks.push({
      id: "followup-today", kind: "followup", tone: "warn",
      title: counts.todayFollowups + " 条跟进今天到期",
      hint: "确认今天的进展，完成后记下结果。",
      href: "#/followups?bucket=today",
    });
  }
  if (sessionsFailed) {
    tasks.push({ id: "failed", kind: "failed", tone: "danger", title: sessionsFailed + " 场访谈分析失败",
      hint: "查看失败原因，原始文字稿仍可复盘。", href: "#/sessions?filter=failed" });
  }
  if (counts.candidateSessions) {
    const c = candidates[0];
    tasks.push({
      id: "candidate-analysis", kind: "candidate", tone: "info",
      title: counts.candidateSessions === 1 ? "「" + c.title + "」有候选版等你看差异" : counts.candidateSessions + " 场有候选版等你看差异",
      hint: "对比新旧分析稿，决定是否采用候选版。",
      href: "#/sessions/" + encodeURIComponent(c.id),
    });
  }
  if(counts.agreementsDue||counts.agreementsHeld){
    const phrases=[counts.agreementsDue&&counts.agreementsDue+" 项到期",counts.agreementsHeld&&counts.agreementsHeld+" 项待核对来源"];
    tasks.push({id:"agreements",kind:"calendar",tone:"warn",title:"业务约定 · "+phrases.filter(Boolean).join("，"),
      hint:"核对会上决定的进度和再议条件。",href:"#/agreements?scope=review"});
  }
  if (counts.practiceDue) {
    tasks.push({id:"growth",kind:"calendar",tone:"info",title:"这次管理练习到了回看的日子",
      hint:"回看当时怎么问，挑一个和预期不同的例子。",href:"#/growth"});
  }
  if (counts.pending) {
    tasks.push({
      id: "pending", kind: "pending", tone: "warn",
      title: counts.pending + " 条人员信息待确认",
      hint: "核对姓名写法和未匹配的说话人。",
      href: "#/pending",
    });
  }
  if (counts.clarifications) {
    tasks.push({
      id: "clarification", kind: "clarification", tone: "warn",
      title: counts.clarifications + " 条人工标记待回看",
      hint: "回到原场核对待澄清或可能冲突的条目。",
      href: "#/clarifications",
    });
  }
  if (first) {
    tasks.push({
      id: "candidate-insights", kind: "insight", tone: "info",
      title: counts.candidateInsights + " 条洞察候选等你确认",
      hint: "先核对证据，再决定是否确认。",
      href: first.scope === "dept"
        ? "#/insights/dept?key=" + encodeURIComponent(first.subject_key)
        : "#/insights/person/" + encodeURIComponent(first.subject_key),
    });
  }
  if (sessionsImported) {
    tasks.push({ id: "imported", kind: "imported", tone: "info", title: sessionsImported + " 场新访谈待分析",
      hint: "先核对文字稿，再决定是否启动分析。", href: "#/sessions?filter=imported" });
  }
  if (counts.weekFollowups) {
    tasks.push({ id: "week", kind: "followup", title: counts.weekFollowups + " 条跟进将在本周到期",
      hint: "检查负责人和计划完成日期。", href: "#/followups?bucket=week" });
  }
  if (counts.nodueFollowups) {
    tasks.push({ id: "nodue", kind: "calendar", title: counts.nodueFollowups + " 条跟进未设期限",
      hint: "和负责人约定下次确认时间。", href: "#/followups?bucket=nodue" });
  }
  return { tasks: tasks.slice(0, 3), moreTasks: tasks.slice(3), totalTasks: tasks.length };
}

export function briefQuestions(key, outstanding, confirmed) {
  const prompts = {
    "承诺": [
      "上次聊到的这件事，现在进展如何？能举个最近的例子吗？",
      "这件事在推进时，哪一步最需要协调？",
      "接下来需要谁提供什么支持？什么时候一起看结果？",
    ],
    "待澄清": [
      "关于这件事，你亲历的部分是什么？能按时间顺序讲讲吗？",
      "哪些细节已经有记录可以核对，哪些还需要再确认？",
      "还有谁能补充不同的视角？我们可以怎么核实？",
    ],
  };
  const questions = outstanding.slice(0, 3).map((o,i) => ({
    text: prompts[o.type][i],
    source: {
      label: [o.date, "场次" + o.type].filter(Boolean).join(" · "), context: o.text,
      href: "#/sessions/" + encodeURIComponent(o.session_id) + (o.type === "承诺" ? "?tab=actions" : "?tab=overview&review=1"),
    },
  }));
  for (const [i, insight] of confirmed.entries()) {
    if (questions.length >= 3) break;
    questions.push({
      text: i ? "有没有一次情况和以往不同？当时是什么让结果发生了变化？" : "说到这个话题，最近你观察到什么变化？能举个例子吗？",
      source: { label: insight.scopeLabel + "洞察", context: insight.title,
        href: insight.scopeLabel === "部门" ? "#/insights/dept?key=" + encodeURIComponent(insight.subject_key) : "#/insights/person/" + encodeURIComponent(key) },
    });
  }
  const open = ["最近哪件事你最想聊？", "能带我回到当时，讲讲具体发生了什么吗？", "接下来你希望我提供什么支持？我们什么时候再碰一下？"];
  while (questions.length < 3) questions.push({ text: open[questions.length], source: null });
  return questions;
}
