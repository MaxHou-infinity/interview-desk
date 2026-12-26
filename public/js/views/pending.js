import { get, post, esc, icon, state, toastOk, toastErr, errMessage, busy, emit, fmtDateTime } from "../core.js";
import { render } from "../router.js";
import {focusTarget} from "../searchTarget.js";
import { emptyState } from "../components.js";

import { openSpeakerAssignment } from "./speakerAssignment.js";

const speakerDecision={assign:"已确认归属",dismiss:"已忽略",defer:"已暂缓",same_person:"曾确认同一人 · 历史记录",label_confirmed:"已处理一处标签 · 仅当次",not_same:"已排除这组提示"};
function assignmentRows(pending,unmatched){

  const used=new Set();
  const byPending=new Map(unmatched.filter(u=>u.pendingId).map(u=>[u.pendingId,u]));
  function renderRow(p,u){
    const payload=p?.payload||{},label=payload.label||u?.label||"";
    const scenes=u?.sessions||[],session=scenes.length===1?scenes[0]:null;
    const title=payload.title||session?.title,date=payload.date||session?.date;
    const version=payload.analysisVersion;
    const sid=payload.sessionIds?.length===1?payload.sessionIds[0]:session?.id;
    const attrs=`data-label="${esc(label)}" data-pending="${esc(p?.id||"")}" data-session="${esc(p?"":sid||"")}"`;
    const status=!p&&speakerDecision[u?.lastDecision];
    return `<article class="as-row" ${p?`data-pending-id="${esc(p.id)}" id="pending-row-${esc(p.id)}" data-ui-anchor="pending:${esc(p.id)}"`:""}>
      <div><strong>${esc(label||"缺少标签")}</strong>
        <small>${p?"待确认":status||"尚未匹配"}${p?" · "+esc(fmtDateTime(p.created_at)):""}</small></div>
      <div><b>${esc(title||(!p&&scenes.length>1?scenes.length+" 场记录":"需核对原场"))}</b>
        <small>${esc([date,version?"分析稿第 "+version+" 版":null,u?.legacyCount?"含历史记录":null].filter(Boolean).join(" · ")||
          "仅凭旧标签无法确定归属")}</small></div>
      <div class="as-buttons">
        <button class="btn sm" type="button" data-action="speaker:assign-label" ${attrs} ${label?"":"disabled"}>${status?"重新核对":"核对原场"}</button>
        ${p?`<button class="btn sm ghost" type="button" data-action="speaker:resolve" data-decision="defer" ${attrs}>暂缓</button>
          <button class="btn sm ghost" type="button" data-action="speaker:resolve" data-decision="dismiss" ${attrs}>忽略</button>`:""}
      </div>
    </article>`;
  }
  const tasks=pending.map(p=>{
    const u=byPending.get(p.id);
    const matched=u&&u.label===p.payload?.label&&(!p.payload?.sessionIds?.length||
      p.payload.sessionIds.length===1&&u.sessions?.length===1&&u.sessions[0].id===p.payload.sessionIds[0]);
    if(matched)used.add(u);
    return renderRow(p,matched?u:null);
  });
  const other=unmatched.filter(u=>!used.has(u)).map(u=>renderRow(null,u));
  return tasks.join("")+other.join("");
}

const manualNames=input=>[...new Set(input.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean))];

function bindManual(root,unmatched){
  const input=root.querySelector("#manualNames"),picker=root.querySelector("#manualSource"),info=root.querySelector("#manualHint");

  function options(){
    const names=new Set(manualNames(input)),sessions=new Map();
    if(names.size>=2)for(const row of unmatched){
      if(row.legacyCount||!names.has(row.label)||row.sessions?.length!==1)continue;
      const s=row.sessions[0];
      if(!s.id)continue;
      if(!sessions.has(s.id))sessions.set(s.id,{...s,labels:[]});
      sessions.get(s.id).labels.push(row.label);
    }
    picker.options.length=1;picker.value="";
    for(const s of sessions.values())picker.add(new Option([s.date,s.title||"未命名访谈",s.labels.join(" / ")].filter(Boolean).join(" · "),s.id));
    picker.disabled=!sessions.size;
    info.textContent=sessions.size?"有 "+sessions.size+" 场的未匹配标签与写法一致。选择原场后仍须对照原话和工号。":
      "用逗号分隔写法。未关联原场的提醒只能排除或暂缓。";
  }
  input.oninput=options;options();
}

const TYPE_LABEL = { same_person: "疑似同一人", speaker_assign: "未匹配说话人" };

export const pendingView = {
  title: "待确认",
  subtitle: "确认前不自动合并人名、不自动挂部门",
  async load() {
    const [pending, unmatched] = await Promise.all([
      get("/api/pending"),
      get("/api/pending/unmatched-speakers?sandbox=" + (state.sandbox ? "1" : "0")).catch(() => null),
    ]);
    return { items: pending.items || [], unmatched: unmatched?.items||[], unmatchedError: !unmatched?.ok||!Array.isArray(unmatched.items) };
  },
  skeleton() {
    return `<div class="stack"><div class="skeleton" style="height:160px;border-radius:15px"></div><div class="skeleton" style="height:260px;border-radius:15px"></div></div>`;
  },
  render(ctx, { items, unmatched, unmatchedError }) {
    const open = items.filter((x) => x.status === "pending");
    const resolved = items.filter((x) => x.status !== "pending");
    const same = open.filter((x) => x.type === "same_person");
    const assign = open.filter((x) => x.type === "speaker_assign");

    const bySession=new Map(unmatched.flatMap(u=>u.sessions||[]).map(s=>[s.id,s]));
    const sameCards = same.map(item=>{
      const p=item.payload||{},names=Array.isArray(p.names)?p.names.filter(n=>typeof n==="string"):[];
      const origin=p.sessionIds?.length===1&&bySession.get(p.sessionIds[0]);
      const summary=origin?[origin.date,origin.title,p.analysisVersion?"第 "+p.analysisVersion+" 版":""].filter(Boolean).join(" · "):
        p.sessionIds?.length?"请重新核对原场":"未登记原场，不能直接确认身份";
      const attrs=`data-action="pending:resolve" data-pending="${esc(item.id)}" data-names="${esc(JSON.stringify(names))}"`;
      return `<article class="card as-hint" id="pending-row-${esc(item.id)}" data-pending-id="${esc(item.id)}">
        <div><div class="row">${names.map(n=>`<span class="chip lg">${esc(n)}</span>`).join("")||"缺少候选写法"}</div>
          <small>${esc(fmtDateTime(item.created_at))} · ${esc(summary)}</small></div>
        <div class="as-buttons">
          <button class="btn sm" ${attrs} data-decision="same_person">核对原场标签</button>
          <button class="btn sm ghost" ${attrs} data-decision="not_same">排除这组</button>
          <button class="btn sm ghost" ${attrs} data-decision="defer">暂缓</button>
        </div>
      </article>`;
    }).join("");

    const unmatchedRows=assignmentRows(assign,unmatched);
    const resolvedRows = resolved.filter((item,i)=>i<30||item.id===ctx.query.focus).map((item) => {
      const p = item.payload || {};
      const record=item.type==="speaker_assign"?[p.date,p.title,p.analysisVersion?"分析稿第 "+p.analysisVersion+" 版":"",
        p.confirmedEmployeeId?"当时工号 "+p.confirmedEmployeeId:item.status==="assign"?"旧处理记录 · 请回原场核对":""].filter(Boolean).join(" · "):
        item.status==="label_confirmed" ? [p.confirmedLabel,p.confirmedEmployeeId?"当时工号 "+p.confirmedEmployeeId:"","其他写法仍须分开核对"].filter(Boolean).join(" · ") : "";
      return `<div class="list-item" data-pending-id="${esc(item.id)}" style="cursor:default"><span class="dim">${icon("check", 14)}</span>
        <div class="li-main"><div class="li-title">${esc(TYPE_LABEL[item.type] || item.type)}：${esc((Array.isArray(p.names) ? p.names : [p.label]).filter(Boolean).join(" / "))}</div>
        <div class="li-sub">${esc(speakerDecision[item.status]||item.status)}${record?" · "+esc(record):""} · ${esc(fmtDateTime(item.resolved_at))}${item.decision_note ? " · " + esc(item.decision_note) : ""}</div></div></div>`;
    }).join("");

    return `
      <div class="stack loose">
        <div class="banner">${icon("shield", 16)}<div><strong>先回原场核对身份。</strong>原场缺失或已过期时，请从当前未匹配的说话人重新开始。旧处理记录不能作为新场次的身份证明。</div></div>

        <div class="stack">
          <div class="section-title"><h2>疑似同一人</h2><span class="hint">${same.length} 条待确认</span></div>
          <p class="help">候选写法只是核对线索。一次只确认一个原场的一个标签，不批量认定同一人，不增加全局别名。排除或暂缓只处理这条提醒。</p>
          ${sameCards || `<div class="card pad">${emptyState({ iconName: "check", title: "没有待确认的疑似同一人", desc: "分析稿里出现「A / B 是同一个人」「转写里的 A/B/C」这类写法时会自动进这里。" })}</div>`}
          <div class="card pad">
            <div class="row">
              <input class="input" id="manualNames" placeholder="手动登记待查写法，逗号分隔" aria-label="登记待查写法" autocomplete="off" maxlength="400" style="max-width:420px" />
              <select class="select" id="manualSource" aria-label="关联原场" style="max-width:340px" disabled>
                <option value="">只登记提醒，不关联原场</option>
              </select>
              <button class="btn" data-action="pending:create">登记疑似</button>
            </div>
            <p class="help" id="manualHint" role="status"></p>
          </div>
        </div>

        <div class="stack as-list">
          <div class="section-title"><h2>未匹配说话人</h2><span class="hint">${assign.length} 条待确认</span></div>
          <p class="help">先核对当前原场中的标签和原话，再选在册员工。一次只确认一场，其他场次的相同写法要分开核对。${state.sandbox?"试算中的历史条目仅供参考。":""}</p>
          ${unmatchedError?`<div class="banner warn" role="alert">未匹配列表读取失败，现有待办仍可逐条核对。
            <button class="btn xs" data-action="route:reload">重试</button></div>`:""}
          ${unmatchedRows?`<div class="card as-rows">${unmatchedRows}</div>`:unmatchedError?"":
            '<div class="card pad">当前没有需要核对的说话人标签。</div>'}
        </div>

        ${resolved.length ? `<details class="card" style="padding:0"><summary class="card-head" style="cursor:pointer;list-style:none"><h3>已处理</h3><span class="sub">${resolved.length} 条</span></summary><div class="list">${resolvedRows}</div></details>` : ""}
      </div>`;
  },
  mount(ctx, root,d) {
    bindManual(root,d.unmatched);
    const focus = ctx.query.focus;
    if (focus&&!ctx.query.found) {
      const el = root.querySelector('[data-pending-id="' + CSS.escape(focus) + '"]');
      const details=el?.closest("details");
      if(details)details.open=true;
      focusTarget(ctx,el);
    }
  },
};

function reload() {
  emit("status:refresh");
  render({ keepScroll: true });
}

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action='pending:resolve'],[data-action='pending:create'],[data-action='speaker:assign-label'],[data-action='speaker:resolve']");
  if (!el) return;
  try {
    if (el.dataset.action === "pending:create") {
      const input = document.getElementById("manualNames");
      const picker=document.getElementById("manualSource"),names=manualNames(input);
      const sessionId=picker.value,workspaceId=state.workspaceId;
      if(!workspaceId)return toastErr("资料库尚未确认，请刷新后重试。");
      if(names.length<2)return toastErr("请至少填两个不同的候选写法。");
      if(names.length>24||names.some(n=>n.length>80))return toastErr("一次最多 24 种写法，每种最多 80 字。");
      const restore=busy(el),wasDisabled=picker.disabled;
      input.disabled=picker.disabled=true;
      let r;
      try{
        r=await post("/api/pending",{workspaceId,names,...(sessionId?{sessionId}:{})});
        if(!r.ok||!r.item?.id)return toastErr("未生成提醒。请核对写法或原场后再试。");
      }
      finally{input.disabled=false;picker.disabled=wasDisabled;restore();}
      if(!el.isConnected)return;
      input.value="";
      toastOk(r.item.duplicate?"本场已有相同提示，未新增提醒。":"已登记待查提醒，未改动任何人员归属。");
      reload();
    } else {
      openSpeakerAssignment(el,reload);
    }
  } catch (err) {
    toastErr(errMessage(err));
  }
});
