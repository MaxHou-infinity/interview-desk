import { deskPaths, mountPaths } from "../deskPaths.js";
import { studyToday } from "./studies.js";
import { todayPriorities } from "../interview.js";
import { get, esc, icon, fmtDateShort } from "../core.js";
import { emptyState, TAG_LABEL } from "../components.js";
import { insightCard } from "../insightUi.js";

const kinds = {
  followup: "clock", candidate: "split", pending: "users", clarification: "message",
  insight: "sparkles", failed: "alert", imported: "session", calendar: "calendar",
};

function taskRow(t) {
  return `<a class="today-task ${esc(t.tone)}" href="${esc(t.href)}">
    <span class="desk-icon">${icon(kinds[t.kind], 19)}</span>
    <span class="task-text"><strong>${esc(t.title)}</strong><small>${esc(t.hint)}</small></span>${icon("chevronRight", 17)}
  </a>`;
}

function priorities(d) {
  const more = d.moreTasks || [];
  return `<section class="card desk-block today-tasks">
    <header><h2>今日待办</h2><a class="desk-link week-entry" href="#/week">我的一周 ${icon("calendar",14)}</a>${d.totalTasks ? `<span class="desk-count">${d.totalTasks} 类</span>` : ""}
      ${more.length ? `<button class="desk-link" aria-expanded="false" aria-controls="extraTasks">展开全部 ${icon("chevronDown",14)}</button>` : ""}
    </header>
    ${d.tasks.map(taskRow).join("") || `<div class="desk-empty">${icon("check",18)} 暂无待办，可以准备下一场访谈。</div>`}
    ${more.length ? `<div id="extraTasks" hidden>${more.map(taskRow).join("")}</div>` : ""}
  </section>`;
}

function recentRow(s) {
  const [tone, label] = s.status === "analyzing" ? ["info", "分析中"] : s.status === "failed" ? ["danger", "分析失败"]
    : s.candidate_version ? ["warn", "待看差异"] : s.temporary_view ? ["ghost", "临时查看"]
    : s.in_rollup ? ["accent", "已累计"] : ["warn", ["draft","imported"].includes(s.status) ? "待分析" : "未累计"];
  const url = "#/sessions/" + encodeURIComponent(s.id);
  return `<div class="desk-recent-row">
    <a href="${url}" title="${esc(s.title)}">${icon("session",18)}<span class="truncate">${esc(s.title)}</span></a>
    <time>${esc(s.date || "未填日期")}</time>
    <span class="chip ${tone}">${label}</span>
    <a href="${url}?tab=transcript" aria-label="看原文 · ${esc(s.title)}">原文</a>
  </div>`;
}

function summary({ counts: c, week }) {
  const n = c.sessionsTotal;
  const stats = [
    ["rollup", "已累计", c.sessionsRollup, "var(--accent)"],
    ["pending", "未进累计", n - c.sessionsRollup - c.sessionsTemporary, "var(--ochre)"],
    ["temporary", "临时查看", c.sessionsTemporary, "var(--slate)"],
  ];
  let angle = 0;
  const arcs = stats.map(([, , count, color]) => {
    const start = angle;
    angle += n ? 360 * count / n : 0;
    return `${color} ${start}deg ${angle}deg`;
  });
  return `<section class="card desk-block today-week">
    <header><h2>访谈概览</h2><a class="desk-link" href="#/sessions">全部记录 ${icon("chevronRight",14)}</a></header>
    <div class="desk-summary">
      <a class="desk-ring" href="#/sessions" style="background:${n ? "conic-gradient(" + arcs.join(",") + ")" : "var(--surface-3)"}"><strong>${n}</strong>总场次</a>
      <div>${stats.map(([filter, label, count, color]) => `<a href="#/sessions?filter=${filter}"><i style="background:${color}"></i>${label}<b>${count}</b></a>`).join("")}</div>
    </div>
    <div class="desk-week" title="${esc(week.start)} 至 ${esc(week.end)}">
      <a href="#/sessions?sort=updated"><b>${week.newSessions}</b>本周新增</a>
      <a href="#/followups?bucket=closed"><b>${week.actionsDone}</b>完成跟进</a>
      <a href="#/insights/dept"><b>${week.confirmedInsights}</b>确认洞察</a>
    </div>
  </section>`;
}

export const todayView = {
  title: "今日",
  subtitle: (ctx, d) => {
    const date = new Date(d.today + "T12:00:00");
    return fmtDateShort(d.today) + " 星期" + "日一二三四五六"[date.getDay()];
  },
  async load() {
    const [d,studies,feedback]=await Promise.all([get("/api/today"),get("/api/studies").catch(()=>null),get("/api/feedback/today").catch(()=>null)]);
    d.feedback=feedback;
    d.studies=studies?.rows;
    const due=d.studies?.filter(row=>row.state!=="closed"&&!row.paused&&row.due&&row.due<=d.today);
    if(d.recentSessions&&due?.length){
      const tasks=[...d.tasks,...(d.moreTasks||[])];
      const firstNonUrgent=tasks.findIndex(t=>t.tone!=="danger"&&t.tone!=="warn");
      tasks.splice(firstNonUrgent<0?tasks.length:firstNonUrgent,0,{
        kind:"calendar",tone:"warn",title:due.length+" 个研究专题到期回看",
        hint:"对照计划和实际变化，记录下一步。",href:due.length===1?"#/studies/"+encodeURIComponent(due[0].id):"#/studies"
      });
      d.tasks=tasks.slice(0,3);d.moreTasks=tasks.slice(3);d.totalTasks=tasks.length;
    }
    if (d.recentSessions) return d;

    const [overview, insights] = await Promise.all([
      get("/api/overview"), d.counts.candidateInsights ? get("/api/insights?status=candidate") : null,
    ]);
    const counts = { ...overview.counts, ...d.counts };
    const recentSessions = overview.recentSessions.slice(0, 4).map(s => {
      const candidate = d.candidateSessions.find(c => c.id === s.id);
      return { ...s, candidate_version: candidate?.candidate.version };
    });
    return { ...d, counts, recentSessions, ...todayPriorities(counts, d.candidateSessions, insights?.items[0]) };
  },
  skeleton: () => '<div class="skeleton" style="height:200px"></div>',
  render(ctx, d) {
    const c = d.counts;
    const recent = d.recentSessions;
    const jobs = d.activeJobs || [];
    const sampling=d.feedback?.sampling;
    return `<div class="today stack">
      ${deskPaths()}
      ${!d.studies||!d.feedback?`<aside class="banner warn" role="status" data-today-error>
        ${!d.studies?'<a href="#/studies">专题回看</a>':""} ${!d.feedback?'<a href="#/feedback">反馈</a>、<a href="#/sampling">访谈取样</a>':""}
        暂未读到，这部分提醒可能缺失。<button class="btn sm" data-action="route:reload">重新检查</button></aside>`:""}
      ${jobs.length ? `<div class="banner info today-job">${icon("sparkles")} 正在处理 · ${jobs.map(j => esc(j.stage_label || j.stage || j.kind)).join("、")}</div>` : ""}
      <div class="desk-columns">
        <div class="stack">
          ${priorities(d)}
          ${d.feedback?.due||d.feedback?.paused?`<section class="card desk-block fb-today"><header><h2>向当事人反馈</h2><a class="desk-link" href="#/feedback">查看记录 ${icon("chevronRight",14)}</a></header>
            <div class="row">${d.feedback.due?`<a href="#/feedback?scope=due">${d.feedback.due} 项到期回访</a>`:""}
            ${d.feedback.paused?`<a href="#/feedback?scope=paused">${d.feedback.paused} 项先核对来源</a>`:""}</div></section>`:""}
          ${d.studies?studyToday(d.studies):""}
          <section class="card desk-block">
            <header><h2>最近访谈</h2><a class="desk-link" href="#/sessions">查看全部 ${icon("chevronRight",14)}</a></header>
            ${recent.map(recentRow).join("") || `<div class="first-import"><h3>导入第一份访谈文字稿</h3><p>支持粘贴文本或导入 TXT、Markdown 文件。导入后即可查看发言节奏。</p><button class="btn" data-action="import:open">${icon("upload")} 导入文字稿</button></div>`}
          </section>
          ${c.candidateSessions ? `<section class="card desk-block">
            <header><h2>待比较的版本</h2><a class="desk-link" href="#/sessions?filter=candidate">全部 ${c.candidateSessions} 场</a></header>
            ${d.candidateSessions.map(s => `<a class="desk-version" href="#/sessions/${encodeURIComponent(s.id)}"><span class="truncate">${esc(s.title)}</span><span>候选 v${s.candidate.version}</span></a>`).join("")}
          </section>` : ""}
        </div>
        <div class="stack">
          ${summary(d)}
          ${sampling?.due||sampling?.paused?`<section class="card desk-block">
            <header><h2>访谈取样</h2><a class="desk-link" href="#/sampling${sampling.study?"?study="+encodeURIComponent(sampling.study):""}">查看安排 ${icon("chevronRight",14)}</a></header>
            <span>${[sampling.due?sampling.due+" 项到期回看":"",sampling.paused?sampling.paused+" 项需核对":""].filter(Boolean).join(" · ")}</span></section>`:""}
          <section class="card desk-block desk-follow">
            <header><h2>跟进事项</h2><a href="#/followups" class="desk-link">跟进看板 ${icon("chevronRight",14)}</a></header>
            <a href="#/followups?bucket=overdue">${icon("clock")} 已逾期<b class="${c.overdueFollowups ? "late" : ""}">${c.overdueFollowups}</b></a>
            <a href="#/followups?bucket=today">${icon("calendar")} 今天到期<b>${c.todayFollowups}</b></a>
            <a href="#/followups">${icon("target")} 全部未完成<small>含 ${c.openPromises} 条承诺</small><b>${c.openActions+c.openPromises}</b></a>
          </section>
        </div>
      </div>
      ${d.heroInsight ? `<section class="today-insight">${insightCard(d.heroInsight,{hero:true})}</section>` :
        c.sessionsRollup && !c.reviewedRecords ? `<section class="card desk-block desk-generate"><div><h2>访谈洞察</h2><p>已有 ${c.sessionsRollup} 场访谈。核实事实或判断后即可生成洞察候选。</p></div><a class="btn" href="#/insights/dept">查看记录并核实</a></section>` :
        c.sessionsRollup ? `<section class="card desk-block desk-generate"><div><h2>访谈洞察</h2><p>先选择部门或员工，再逐条核对材料。授权前不会调用模型。</p></div><button class="btn" data-action="insight:generate">${icon("sparkles")} 核对材料并生成候选</button></section>` : ""}
    </div>`;
  },
  mount(ctx, root, d) {
    mountPaths(root);
    const expand = root.querySelector('[aria-controls="extraTasks"]');
    if (expand) expand.onclick = () => {
      const list = root.querySelector("#extraTasks");
      list.hidden = !list.hidden;
      expand.setAttribute("aria-expanded", String(!list.hidden));
      expand.innerHTML = list.hidden ? "展开全部 " + icon("chevronDown",14) : "收起 " + icon("arrowUp",14);
    };
    if (d.activeJobs?.length) {
      const timer = setTimeout(() => ctx.reload(), 5000);
      ctx.onCleanup(() => clearTimeout(timer));
    }
  },
};

const markHref=(kind,page=1)=>"#/clarifications?"+new URLSearchParams({kind,page});
export const clarificationsView = {
  title:"待澄清与冲突标记",
  subtitle:"按条目列出人工标记。未解决的内容仍在累计之外。",
  async load({query}){
    const kind=query.kind||"all",page=query.page||"1";
    return get("/api/recheck-marks?"+new URLSearchParams({kind,page}));
  },
  render(ctx,d){
    const {counts:c,page,pages,kind}=d;
    const tab=(key,label,count)=>`<a class="btn sm ${kind===key?"primary":""}" ${kind===key?'aria-current="page"':""}
      href="${esc(markHref(key))}">${label} ${count}</a>`;
    return `<div class="stack">
      <div class="row"><a href="#/today">返回今日</a><a class="btn sm" href="#/conflicts">核对成组冲突</a><span class="spacer"></span>
        ${tab("all","全部",c.total)} ${tab("needs_clarification","待澄清",c.needsClarification)} ${tab("possible_conflict","可能冲突",c.possibleConflicts)}
      </div>
      <section class="card pad">
        <p class="help">回原场查看标记的位置和上下文。每条只计一次，按最近修改排序。分析稿里的待核问题在各场「概览」中单独处理。</p>
        ${d.items.map(r=>{
          if(r.formerLink)return `<div class="list-item" data-previous-conclusion>
            <span class="chip warn">已暂停的澄清</span>
            <div class="li-main"><div class="li-title">${esc(r.title||"未命名访谈")}</div>
              <p class="help">原结论已退出累计。取消标记不会让它恢复，仍需重新核对双方与原件。</p></div>
            <a class="btn sm" href="#/conflicts?link=${encodeURIComponent(r.formerLink)}">核对原冲突</a>
            <button class="btn sm" data-action="item:tag" data-type="fact" data-revision="${esc(r.revision)}" data-id="${esc(r.id)}" data-tag="">取消标记</button></div>`;
          const q=new URLSearchParams({tab:"items",focus:r.id,mark:r.revision,type:r.type,structural:"1"});
          return `<a class="list-item" data-manual-mark href="#/sessions/${encodeURIComponent(r.session_id)}?${esc(q)}">
            <span class="chip warn">${esc(TAG_LABEL[r.tag])}</span>
            <div class="li-main"><div class="li-title">${esc(r.title||"未命名访谈")}</div>
              <div class="li-sub">${esc(r.date||"日期未知")} · ${r.type==="fact"?"事实栏":"判断栏"} · ${r.restored?"旧版取消标记后未见复核，升级时已暂停":"仅供回看"}</div></div>
            回原场 ${icon("chevronRight",14)}</a>`;
        }).join("")||emptyState({title:"此范围没有人工标记",iconName:"check"})}
        ${pages>1?`<footer class="row">
          ${page>1?`<a href="${esc(markHref(kind,page-1))}">上一页</a>`:""}
          <p>第 ${page} / ${pages} 页</p>
          ${page<pages?`<a href="${esc(markHref(kind,page+1))}">下一页</a>`:""}
        </footer>`:""}
      </section></div>`;
  }
};
