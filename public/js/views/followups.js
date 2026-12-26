import { get, post, confirmDialog, patch, esc, icon, on, toastOk, toastErr, errMessage, openModal, busy, state } from "../core.js";
import { emptyState, KIND_LABEL, relatedAction } from "../components.js";
import { render } from "../router.js";

const BUCKET_LABEL = { overdue: "已逾期", today: "今天到期", week: "本周到期", later: "以后到期", nodue: "没有期限", closed: "已完成" };
const BUCKET_TONE = { overdue: "danger", today: "warn", week: "accent", later: "ghost", nodue: "ghost", closed: "ghost" };

function tabHref(bucket) { return "#/followups?bucket=" + encodeURIComponent(bucket); }

function typeName(t) { return t.type === "promise" ? "当场承诺" : "建议行动"; }

function dueText(a) {
  if (!a.due) return "没有期限";
  return a.due;
}

function ownerLabel(a){
  if(a.ownerAssigned&&a.owner)return a.ownerSelf?"我负责 · "+a.owner:"负责人　"+a.owner;
  if(a.ownerReason==="joint")return "联合事项 · 需核对分工";
  if(a.ownerReason==="not_promise")return "建议行动 · 分工待确认";
  return "负责人待核";
}

function rowMarkup(a) {
  const done = a.status !== "open";
  return `
    <div class="fu-row${a.bucket === "overdue" ? " overdue" : ""}${done ? " closed" : ""}" data-fu-id="${esc(a.id)}" data-revision="${esc(a.revision)}">
      <label class="fu-check" title="选择后可批量完成"><input type="checkbox" class="fu-sel" value="${esc(a.id)}" ${done ? "disabled" : ""} aria-label="选择这条跟进" /></label>
      <div class="fu-main">
        <div class="fu-line">
          <span class="chip ${a.type === "promise" ? "warn" : "ghost"}">${esc(typeName(a))}</span>
          ${a.kind && a.kind !== "other" ? `<span class="chip ghost">${esc(KIND_LABEL[a.kind] || a.kind)}</span>` : ""}
          <span class="chip ${BUCKET_TONE[a.bucket] || "ghost"}">${esc(done ? (a.status === "dropped" ? "已放下" : "已完成") : BUCKET_LABEL[a.bucket])}</span>
          <a class="btn xs ghost" href="#/feedback?new=1&amp;session=${encodeURIComponent(a.session_id)}&amp;action=${encodeURIComponent(a.id)}">安排反馈</a>
          <a class="fu-source" href="#/sessions/${encodeURIComponent(a.session_id)}">${esc(a.date || "")} · ${esc(a.session_title || "场次")}</a>
        </div>
        <div class="fu-content">${esc(a.content)}</div>
        ${relatedAction(a)}
        ${done && (a.outcome || a.completed_at) ? `<div class="fu-outcome">${icon("check", 13)} ${esc(a.outcome || "（没有写结果）")}${a.completed_at ? ` <span class="dim">· ${esc(String(a.completed_at).slice(0, 10))}</span>` : ""}</div>` : ""}
        ${!done ? `<div class="fu-controls">
          <span class="muted">${esc(ownerLabel(a))}</span>
          <span class="muted">期限　${esc(dueText(a))}</span>
          <button type="button" class="btn xs" data-action="item:edit" data-id="${esc(a.id)}" data-session="${esc(a.session_id)}"
            data-type="${a.type}" data-revision="${esc(a.revision)}">核对并调整</button>
          ${a.type==="promise"&&(a.ownerSelf||a.reminder)?`<button type="button" class="btn xs" data-action="followup:remind">${a.reminder==="held"?"提醒已暂停 · 核对":a.reminder?"查看会前提醒":"设会前提醒"}</button>`:""}
          <span class="spacer"></span>
          <button type="button" class="btn xs primary" data-action="followup:complete" data-id="${esc(a.id)}" data-content="${esc(String(a.content).slice(0, 80))}">${icon("check", 13)} 完成</button>
        </div>` : `<div class="fu-controls"><span class="spacer"></span><button type="button" class="btn xs ghost" data-action="followup:reopen" data-id="${esc(a.id)}">重新打开</button></div>`}
      </div>
    </div>`;
}

export const followupsView = {
  title: "跟进",
  subtitle: "访谈里出来的行动与承诺：期限未知时保留空值；核实后才跟进",
  async load(ctx) {
    const d=await get("/api/followups?compact=1");
    return { d, bucket: ctx.query.bucket || "open", showAll: ctx.query.all === "1" };
  },
  skeleton() {
    return `<div class="stack"><div class="kpi-row">${Array.from({ length: 4 }, () => `<div class="skeleton" style="height:94px;border-radius:11px"></div>`).join("")}</div>${Array.from({ length: 5 }, () => `<div class="skeleton" style="height:110px;border-radius:12px"></div>`).join("")}</div>`;
  },
  render(ctx, { d, bucket, showAll }) {
    const c = d.counts;
    const validBucket = ["open", "overdue", "today", "week", "later", "nodue", "closed"].includes(bucket) ? bucket : "open";
    let rows;
    if (validBucket === "open") rows = [...d.groups.overdue, ...d.groups.today, ...d.groups.week, ...d.groups.later, ...d.groups.nodue];
    else rows = d.groups[validBucket] || [];
    if (validBucket === "open") rows.sort((a, b) => {
      const order = { overdue: 0, today: 1, week: 2, later: 3, nodue: 4 };
      return (order[a.bucket] ?? 9) - (order[b.bucket] ?? 9) || String(a.due || "").localeCompare(String(b.due || ""));
    });
    const focus=ctx.query.focus;
    const picked=focus&&rows.find(a=>a.id===focus&&!["done","dropped"].includes(a.status));
    if(picked)rows=[picked,...rows.filter(x=>x.id!==picked.id)];
    const rowTotal = rows.length;
    const truncated = !showAll && rowTotal > 12;
    if (truncated) rows = rows.slice(0, 12);
    const tabs = [
      ["open", "全部未完成", c.open],
      ["overdue", "已逾期", c.overdue],
      ["today", "今天", c.today],
      ["week", "本周", c.week],
      ["later", "以后", c.later],
      ["nodue", "没期限", c.nodue],
      ["closed", "已完成", c.done],
    ];
    return `
      <div class="stack followups-page">
        ${d.reviewSessions?.length ? `<details class="card pad"><summary>待核实的行动与承诺 · ${d.reviewSessions.length} 场，未计入跟进</summary>
          <div class="stack">${d.reviewSessions.map(x => `<a href="#/sessions/${encodeURIComponent(x.session_id)}?tab=actions">${esc(x.date)}　${esc(x.title)} · ${x.count} 项</a>`).join("")}</div></details>` : ""}
        <div class="kpi-row">
          <div class="fu-kpi warn"><b class="num">${c.overdue}</b><span>已逾期</span><small>过了期限还没关</small></div>
          <div class="fu-kpi"><b class="num">${c.today}</b><span>今天到期</span><small>今天要看的</small></div>
          <div class="fu-kpi"><b class="num">${c.week}</b><span>本周到期</span><small>本周内到期</small></div>
          <div class="fu-kpi"><b class="num">${c.nodue}</b><span>没有期限</span><small>${c.open} 条未完成 · ${c.promisesOpen} 条当场承诺</small></div>
        </div>
        <div class="row between">
          <div class="tabs fu-tabs" role="tablist">${tabs.map(([k, label, n]) => `<a class="tab${validBucket === k ? " active" : ""}" href="${tabHref(k)}">${label}<span class="count">${n}</span></a>`).join("")}</div>
          <div class="row">
            <a href="#/agreements" class="btn sm">业务约定 →</a>
            <button type="button" class="btn sm" data-action="followup:bulk-done">${icon("check", 14)} 批量标为完成</button>
          </div>
        </div>
        <p class="help">只有承诺原话和身份都能核对时才标注个人责任。调整内容、负责人或期限后需回原场重新核对。完成只记录进度，不能证明业务结果。</p>
        ${focus?`<div class="banner ${picked?"":"warn"}">${ctx.query.from==="brief"?'<a href="#/brief">回简报目录</a>':'<a href="#/week">返回我的一周</a>'} ${picked?"已将选中的安排置顶，请核对最新内容和日期。":"这项安排已有变化，请回到来源核对。"}</div>`:""}
        <div class="fu-list" data-fu-list data-ui-anchor="followups:list">
          ${rows.length ? rows.map(rowMarkup).join("") : emptyState({ iconName: "target", title: "这里没有跟进", desc: validBucket === "open" ? "所有行动都完成了。" : "没有这一类的条目。" })}
        </div>
        ${truncated ? `<div class="row" style="justify-content:center"><span class="dim">先显示前 12 条，共 ${rowTotal} 条</span><a class="btn sm" href="#/followups?bucket=${encodeURIComponent(validBucket)}&all=1">显示全部 ${rowTotal} 条</a></div>` : ""}

      </div>`;
  },
  mount(ctx, root) {
    if(ctx.query.focus){
      const first=root.querySelector("[data-fu-list] .fu-row");
      if(first?.dataset.fuId===ctx.query.focus)first.classList.add("week-source");
    }
    const check=()=>{const n=root.querySelectorAll(".fu-sel:checked").length;
      const button=root.querySelector('[data-action="followup:bulk-done"]');
      button.disabled=!n;
      button.textContent=n?"完成选中的 "+n+" 项":"批量标为完成";
    };
    root.querySelector("[data-fu-list]").addEventListener("change",check);
    check();
  },
};

on("followup:complete", (el) => {
  const id = el.dataset.id;
  const content = el.dataset.content || "";
  const revision=el.closest("[data-fu-id]").dataset.revision;
  openModal({
    title: "完成这条跟进", size: "sm", protectEdits:"跟进结果",
    body: `<div class="stack">
      <p class="muted">${esc(content)}</p>
      <label class="field"><span class="field-label">结果一句话（可空）</span><textarea class="textarea" id="fuOutcome" rows="3" placeholder="例如已发出试行版，周三向接手人确认能否使用" data-autofocus></textarea></label>
      <div class="banner">${icon("info", 15)}<div>会记下完成时间，相关议题与反馈如有提示需要重新检查。</div></div>
    </div>`,
    footer: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-ok>标为完成</button>`,
    onMount(root, handle) {
      root.querySelector("[data-cancel]").addEventListener("click", () => handle.dismiss());
      root.querySelector("[data-ok]").addEventListener("click", async () => {
        const restore = busy(root.querySelector("[data-ok]"), "保存中…");
        const result=root.querySelector("#fuOutcome");
        result.readOnly=true;
        try {
          await patch("/api/actions/" + encodeURIComponent(id), { revision, status:"done", outcome:result.value.trim()||null });
          handle.close(); toastOk("已完成");
          render({ keepScroll: true });
        } catch (e) { result.readOnly=false;restore(); toastErr(errMessage(e)); }
      });
    },
  });
});

on("followup:reopen", async (el) => {
  try {
    const revision=el.closest("[data-fu-id]").dataset.revision;
    if(!await confirmDialog({title:"重新打开跟进？",message:"当前完成时间和结果会从跟进卡移除，历史版本仍保留。相关反馈与议题可能需要复查。",confirmText:"重新打开"}))return;
    await patch("/api/actions/" + encodeURIComponent(el.dataset.id), { revision,status: "open", outcome: null });
    toastOk("已重新打开");
    render({ keepScroll: true });
  } catch (e) { toastErr(errMessage(e)); }
});

on("followup:bulk-done", async el=>{
  const rows=[...document.querySelectorAll(".fu-sel:checked")].map(x=>x.closest("[data-fu-id]"));
  if(!rows.length)return toastErr("先选择待完成的跟进。");
  const items=rows.map(({dataset:r})=>({id:r.fuId,revision:r.revision}));
  if(!await confirmDialog({title:"批量完成 "+items.length+" 项跟进？",
    message:"只更新进度，不代填结果。关联议题与反馈可能需要复查。有任意一项已变化，本次都不会写入。",
    html:'<ol>'+rows.map(r=>'<li>'+esc(r.querySelector(".fu-content").textContent)+'</li>').join("")+"</ol>",
    confirmText:"完成这 "+items.length+" 项"}))return;
  if(!el.isConnected)return;
  const restore=busy(el,"保存中…");
  try{
    const result=await post("/api/followups/complete",{items});
    toastOk("已完成 "+result.count+" 项");
    render({keepScroll:true});
  }catch(e){restore();toastErr(errMessage(e));}
});

const personLabel=p=>[p.name,p.employee_id,p.dept_l1,p.dept_l2].filter(Boolean).join(" · ");
function original(page,quote){
  if(!quote)return "";
  const target="#/sessions/"+encodeURIComponent(page.sessionId)+"?tab=transcript&seg="+quote.segment;
  return `<div><a class="link" href="${target}">${esc(quote.label)} · ${esc(quote.timecode||"原文")} ↗</a>
    <p style="overflow-wrap:anywhere">${esc(quote.text)}${quote.shortened?"…（仅显示开头，请回原场核对）":""}</p></div>`;
}

on("followup:remind",async button=>{
  const {fuId:actionId,revision}=button.closest("[data-fu-id]").dataset;
  const base={workspaceId:state.workspaceId,actionId,revision};
  const restore=busy(button,"核对中…");
  try{
    const page=await post("/api/brief/reminder-preview",base);
    if(!button.isConnected||base.workspaceId!==state.workspaceId)return;
    const active=page.people.find(p=>p.id===page.pinnedId);
    const canChoose=page.state!=="active"&&!page.reason;
    openModal({
      title:"我答应的事 · 会前提醒",
      body:`<div class="stack">
        <p class="help">只在选定员工的会前简报提醒我。不会通知对方，也不计入对方的承诺。完成、修改或撤回原承诺后停止提醒。</p>
        ${original(page,page.quote)}
        ${active?`<div class="banner"><div>已为 <strong>${esc(personLabel(active))}</strong> 设置
          <a href="#/brief/${encodeURIComponent(active.id)}?person=1">看简报 ↗</a><br>更换对象前请先取消。</div></div>`:""}
        ${page.state==="held"?'<div class="banner warn">旧提醒已暂停。可以取消，或核对后重新设置。</div>':""}
        ${page.reason?`<p class="muted">${esc(page.reason)}</p>`:""}
        ${canChoose?`<label class="field"><span class="field-label">下次见谁时提醒我？</span>
          <select class="select" data-brief-contact data-autofocus>
            <option value="">选择本场有原始发言的在册员工</option>
            ${page.people.map(p=>`<option value="${esc(p.id)}">${esc(personLabel(p))}</option>`).join("")}
          </select></label>
          <div data-brief-quote aria-live="polite"></div>
          <label class="row"><input type="checkbox" data-brief-checked disabled>我核过承诺原话和对方工号，确认下次见此人时需要反馈。</label>`:""}
      </div>`,
      footer:`<button class="btn" data-close>关闭</button>
        ${page.state!=="none"?'<button class="btn" data-remove-reminder>取消提醒</button>':""}
        ${canChoose?'<button class="btn primary" disabled data-set-reminder>设置提醒</button>':""}`,
      onMount(root,handle){
        const get=q=>root.querySelector(q);
        const select=get("[data-brief-contact]"),quote=get("[data-brief-quote]"),checked=get("[data-brief-checked]");
        const save=get("[data-set-reminder]"),remove=get("[data-remove-reminder]");
        let picked,serial=0,sending=false;
        get("[data-close]").onclick=()=>handle.dismiss();
        if(select){
          select.onchange=async()=>{
            const n=++serial,personId=select.value;
            checked.checked=false;
            checked.disabled=save.disabled=true;
            picked=null;
            quote.textContent=personId?"正在核对原场和员工资料…":"";
            if(!personId)return;
            try{
              const p=await post("/api/brief/reminder-preview",{...base,personId});
              if(n!==serial||!root.isConnected||personId!==select.value)return;
              if(p.state!==page.state||!p.contact||!p.quote||p.sessionId!==page.sessionId||
                 JSON.stringify([p.people,p.quote])!==JSON.stringify([page.people,page.quote])){
                quote.textContent="原话、提醒或员工资料已变化，请重新打开。";
                return;
              }
              quote.innerHTML='<small class="dim">对方在本场的一段发言，仅供核对身份</small>'+original(p,p.contact);
              picked={personId,stamp:p.stamp};
              checked.disabled=false;
            }catch(e){if(n===serial)quote.textContent=errMessage(e);}
          };
          checked.onchange=()=>{save.disabled=!picked||!checked.checked;};
          save.onclick=()=>{if(picked&&checked.checked&&picked.personId===select.value)submit({...picked,op:"pin",checked:true});};
        }
        if(remove)remove.onclick=()=>submit({op:"cancel",stamp:page.stamp});
        async function submit(fields){
          if(sending)return;
          sending=true;
          if(save)save.disabled=checked.disabled=select.disabled=true;
          if(remove)remove.disabled=true;
          try{
            await post("/api/brief/reminder",{...base,...fields});
            if(!root.isConnected)return;
            handle.close();
            toastOk(fields.op==="pin"?"已设置会前提醒":"已取消会前提醒");
            render({keepScroll:true});
          }catch(e){
            toastErr(errMessage(e)+" 请重新打开核对。");
          }
        }
      }
    });
  }catch(e){toastErr(errMessage(e));}
  finally{restore();}
});
