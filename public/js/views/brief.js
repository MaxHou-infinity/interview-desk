import { briefQuestions } from "../interview.js";
import { get, esc, icon, on, confirmDialog } from "../core.js";
import { questionEditor, mountEditor, printEditor } from "./prepare.js";
import { emptyState, sourceNotesPanel } from "../components.js";
import { briefList, mountBriefList } from "./brief-list.js";

function reflection(focus,last) {
  if (!focus || !last || focus.session_id!==last.id) return '<p class="dim">暂无可回看的评分。</p>';
  const base="#/sessions/"+encodeURIComponent(last.id);

  const dims=Array.isArray(focus.dimensions)?focus.dimensions:[];
  const complete=focus.scored===7 && dims.length>0;
  const same=complete && dims.length===focus.scored;
  const title=!complete?"暂无完整七维分数":same?"七维同分":dims.length>1?dims.length+" 维并列最低":dims[0];
  const note=!complete?"请回原场核对各维评分。":same?"分数无法区分练习重点。可从自己想改进的一次提问开始。":
    dims.length>1 ? dims.join("、")+"。同分无法确定先练哪一项。":"这是本场分数较低的一维。先看原场的提问和回应，再决定是否练习。";
  const refs=complete && !same ? (focus.references || []).filter(r=>dims.includes(r.dimension) && Number.isInteger(r.segment) && r.segment>=0) : [];
  return `<p class="brief-focus"><b>${esc(title)}</b> ${complete?`<span class="num">${esc(focus.score)} / 5</span>`:""}</p>
    <p class="dim">${esc(note)}</p>
    <div class="row no-print">
      <a class="brief-src" href="${base}?tab=scores">回原场看评分依据 ↗</a>
      ${refs.map(r=>`<a class="brief-src" href="${base}?tab=transcript&seg=${r.segment}">核对${dims.length>1?"「"+esc(r.dimension)+"」":""}对话 · ${esc(r.timecode)} ↗</a>`).join("")}
    </div>`;
}

function briefSource({generated_at,...source}) { return JSON.stringify(source); }

export const briefView = {
  title: (ctx, d) => d.key ? "访谈前简报 · " + d.brief.name : "员工简报",
  subtitle: ctx => ctx.params.key ? "准备追问，核对上次访谈记录" : "选择一位员工，准备下一次访谈",
  async load(ctx) {
    const key = ctx.params.key;
    if (!key) return get("/api/brief/people");
    const exact=ctx.query?.person==="1";
    const brief = await get("/api/people/" + encodeURIComponent(key) + "/brief"+(exact?"?person=1":""));
    if (exact&&brief.person?.id!==key)throw new Error("员工身份已变化，请返回简报目录重新选择。");
    if (!brief.questionVersion) {

      if (brief.lastSession) {
        const { sessions } = await get("/api/sessions?rollup=1");
        if (!sessions.some(s => s.id === brief.lastSession.id)) return { key, brief: { name: brief.name } };
      }
    }
    if (brief.actionScopeVersion!==1) {

      brief.outstanding=[];
      brief.outstandingCount=0;
      brief.myReminders=[];
      brief.notes = ["当前服务尚未区分承诺人。请更新本机服务后再看承诺。"];
      brief.questions = briefQuestions(key, [], brief.confirmedInsights||[]);
    }
    return { key, brief };
  },
  skeleton() {
    return `<div class="skeleton" style="height:760px;max-width:840px;border-radius:12px"></div>`;
  },
  render(ctx, { key, brief: b }) {
    if (!key) return briefList();
    const who = b.name || key;
    if (b.ambiguousIdentity && !b.person) return `<section class="brief-wrap card pad">
      <h2>有多位员工叫「${esc(who)}」</h2>
      <p class="help">请核对工号和部门后选择。按姓名汇总的资料和旧草稿已隐藏。</p>
      ${b.identityOptions.map(p=>`<a class="brief-person" href="#/brief/${encodeURIComponent(p.id)}">
        <span class="avatar">${esc(who.slice(0,1))}</span><div><strong>${esc(who)} · ${esc(p.employee_id || "未登记工号")}</strong>
        <small>${esc([p.dept_l1,p.dept_l2].filter(Boolean).join(" / ") || "未关联部门")}</small></div>${icon("chevronRight",16)}</a>`).join("")}
      <p><a class="btn" href="#/prepare">暂不选择，用通用提纲</a></p></section>`;
    if (!b.lastSession && b.ambiguousIdentity) return `<section class="brief-wrap card pad">
      <h2>还没有单独挂接的访谈</h2>
      <p>${esc(who)} · ${esc(b.person.employee_id || "未登记工号")} 还没有单独挂接且已纳入的访谈。同名记录已隐藏。</p>
      <a class="btn" href="#/prepare">使用通用提纲</a>
      <a class="btn ghost" href="#/brief/${encodeURIComponent(who)}">重新选择员工</a></section>`;
    if (!b.lastSession && !(b.outstanding || []).length) {
      return `<div class="stack"><div class="brief-toolbar no-print"><a class="btn sm ghost" href="#/insights/person/${encodeURIComponent(key)}">← 回员工页</a></div>
        <div class="card pad">${emptyState({ iconName: "book", title: "还没有可用的访谈记录", desc: "先从场景提纲开始。访谈纳入累计后，这里将展示复访问题。", action: "<a class='btn' href='#/prepare'>选择访谈提纲</a>" })}</div></div>`;
    }
    const last = b.lastSession;
    return `
      <div class="brief-wrap">
        <div class="brief-toolbar no-print">
          <a class="btn sm ghost" href="#/insights/person/${encodeURIComponent(key)}">← 回员工页</a>
          <div class="row">${b.person?.id?`<a class="btn sm" data-person-journey href="#/journey?person=${encodeURIComponent(b.person.id)}">对照本人经历</a>`:""}${last?`<a class="btn sm ghost" href="#/coach/${encodeURIComponent(last.id)}">回看我的提问</a>`:""}
            <a class="btn sm" href="${b.ambiguousIdentity?'#/brief/'+encodeURIComponent(who):'#/brief'}">切换员工</a></div>
        </div>
        <article class="brief-page" aria-label="访谈前简报">
          <header class="brief-head">
            <div>
              <div class="eyebrow">访谈前简报 · 只在本机</div>
              <h1>下一次见 ${esc(who)} 之前</h1>
              ${b.ambiguousIdentity?`<p class="help">工号 ${esc(b.person.employee_id || "未登记")} · 仅显示此员工单独挂接的场次，已隐藏同名汇总资料。</p>`:""}
              <p class="brief-meta">${b.person ? `${esc(b.person.dept_l1 || "无部门")}${b.person.dept_l2 ? " / " + esc(b.person.dept_l2) : ""} · ` : ""}${last ? `上次 ${esc(last.date || "未填日期")} · ${esc(last.title || "")}` : "尚无上次访谈"}</p>
            </div>
          </header>

          <section class="brief-section">
            <h2>这次想问的问题</h2>
            ${questionEditor()}
          </section>
          ${b.myReminders?.length?`<section class="brief-section no-print" data-my-reminders>
            <h2>我答应的事 · 会前提醒${b.myReminderCount>b.myReminders.length?" · 最近到期 "+b.myReminders.length+" / "+b.myReminderCount+" 项":""}</h2>
            <p class="help">在跟进中手动设置，打印时隐藏，不计入员工承诺或追问。</p>
            <ol class="brief-list">${b.myReminders.map(r=>`<li><strong>${esc(r.due||"期限未定")}</strong>　${esc(r.due&&r.content.startsWith("期限 "+r.due)?r.content.slice(3+r.due.length).replace(/^：/,""):r.content)}
              <a class="brief-src" href="#/followups?focus=${encodeURIComponent(r.actionId)}&amp;from=brief">看跟进 ↗</a></li>`).join("")}</ol>
          </section>`:""}
          ${b.ambiguousIdentity?"":`<section class="brief-section">
            <h2>${b.directQuote ? "上次访谈 · 原话" : "上次访谈 · 已核实陈述"}</h2>
            ${sourceNotesPanel(b.sourceNotes, last?.id)}
            ${b.conclusion ? `<p class="brief-conclusion">${esc(b.conclusion)}</p>` : `<p class="dim">暂无可引用的已核实陈述。${last ? `<a href="#/sessions/${esc(last.id)}">看原文</a>` : ""}</p>`}
            ${last && b.conclusion ? `<a class="brief-src" href="#/sessions/${esc(last.id)}">回场次：${esc(last.title || "")} ↗</a>` : ""}
          </section>

          <section class="brief-section no-print">
            <h2>复访前核查</h2>
            <p class="help">最多列出最近三场。只统计当前采用稿的待核题，问题和备注留在原场次。</p>
            ${(b.revisit||[]).map(x=>`<p><a href="#/sessions/${encodeURIComponent(x.session_id)}?tab=overview&review=1">${esc(x.date||"未填日期")} · ${esc(x.title)} · ${x.missing?"当前采用稿缺失，请回原场核对":esc(x.pending)+" 项待澄清"+(x.paused?"，其中 "+esc(x.paused)+" 项需先复核":"")} ↗</a></p>`).join("")||'<p class="dim">没有待澄清入口。</p>'}
          </section>
          <section class="brief-section">
            <h2>访谈者复盘 · 上次提问</h2>
            ${reflection(b.focus,last)}
          </section>`}

          <section class="brief-section">
            <h2>员工本人的未完成承诺${b.outstandingCount > b.outstanding.length ? ` · 显示 ${b.outstanding.length} / ${b.outstandingCount} 项` : ""}</h2>
            ${(b.outstanding || []).length ? `<ol class="brief-list">${b.outstanding.map((x) => `<li><span class="chip ghost">${esc(x.type)}</span> <strong>负责人 ${esc(x.owner || "待核")} · 期限 ${esc(x.due || "未定")}</strong>  ${esc(x.due && x.text.startsWith("期限 "+x.due) ? x.text.slice(3+x.due.length).replace(/^：/,"") : x.text)} ${x.session_id ? `<a class="brief-src" href="#/sessions/${esc(x.session_id)}${x.type === "承诺" ? "?tab=actions" : "?tab=overview&review=1"}">${esc(x.date || "")} ↗</a>` : ""}</li>`).join("")}</ol>` : `<p class="dim">暂无已核实的未完成承诺。</p>`}
          </section>

          ${b.ambiguousIdentity?"":`<section class="brief-section${b.confirmedInsights?.length ? "" : " no-print"}">
            <h2>已确认洞察</h2>
            ${(b.confirmedInsights || []).length ? `<div class="brief-insights">${b.confirmedInsights.map((x) => `<div class="brief-insight"><div class="row"><span class="chip ghost">${esc(x.scopeLabel || "已确认")}</span><span class="dim">${esc(x.source_sessions || 0)} 场 · ${esc(x.evidence_count || 0)} 条记录 · ${esc(x.independent_sources || 0)} 个经人工登记的独立来源</span></div><strong>${esc(x.title)}</strong><p>${esc(x.claim)}</p></div>`).join("")}</div>` : `<p class="dim">暂无已确认洞察。</p>`}
          </section>`}

          <footer class="brief-foot">
            ${(b.notes || []).map((n) => `<p>${esc(n)}</p>`).join("")}

          </footer>
        </article>
      </div>`;
  },
  mount(ctx, root, { key, brief, people }) {
    if (!key) return mountBriefList(root,people);
    if (root.querySelector(".guide")) return mountEditor(root,
      brief.person?.id ? "person-id:"+brief.person.id : "person:"+key,brief.questions,
      briefSource(brief),{ctx,origin:"brief",title:"复访",validate:async()=>{
        const current=await briefView.load(ctx);
        return current.key===key && briefSource(brief)===briefSource(current.brief);
      }});
  },
};

on("brief:print", async button => {
  if (button.disabled) return;
  const yes=await confirmDialog({
    title:"完整打印仅供内部使用",
    message:"将带上本页笔记和参考资料，员工简报还可能包含姓名、访谈原话与内部判断。需要给对方看时，请选择「只打印问题」。",
    confirmText:"继续完整打印"
  });
  if (yes) await printEditor(button);
});
