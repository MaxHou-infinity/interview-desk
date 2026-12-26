import {esc, icon, on, get, post, openModal, busy, toastOk, toastErr, errMessage} from "./core.js";
import {render} from "./router.js";
import {itemCard} from "./components.js";
import {clarificationItem} from "./clarify.js";
import {issueSection} from "./issueUi.js";

const TYPE_NAMES={fact:"陈述/事件候选",judgment:"AI 假设",action:"行动/承诺候选",question:"待澄清"};
const typeCounts={fact:"陈述",judgment:"假设",action:"行动",question:"待澄清"};
function rowCard(r,d){
  if(r.type==="question"){
    const q=d.clarifications?.items?.find(x=>x.key===r.id&&x.revision&&x.revision===r.clarificationRevision&&
      x.session_id===d.desk.sessionId&&x.analysisId===d.desk.analysisId&&x.content===r.content&&
      x.category===r.kind&&x.status==="open"&&!x.historical);

    if(q)return clarificationItem({...q,privateNote:null});
    return '<p class="help">待核问题或版本已变化，请刷新后到本场待核区核对。</p>';
  }
  const table={fact:"facts",judgment:"judgments",action:"actions"}[r.type];
  const record=table&&d.detail[table]?.find(x=>x.id===r.id);
  if(record){
    const type=r.type==="action" && r.kind==="promise"?"promise":r.type;
    return itemCard({...record,type,editable:true},{compact:false});
  }
  return `<div class="item"><span class="chip ghost">${esc(TYPE_NAMES[r.type]||r.type)}</span><p>${esc(r.content)}</p></div>`;
}
function counts(g){
  return Object.entries(typeCounts).filter(([k])=>g.counts?.[k]).map(([k,v])=>`<span class="chip ghost">${esc(v)} ${Number(g.counts[k])}</span>`).join("");
}
function anchoredQuote(a,d) {
  const matches=(d.transcript?.segments||[]).filter(s=>s.speaker===a.speaker && s.seconds===a.seconds && s.text===a.quote);
  const tag=`${esc(a.speaker)} · ${Math.floor(a.seconds/60)}:${String(a.seconds%60).padStart(2,"0")}`;
  const index=matches.length===1 ? d.transcript.segments.indexOf(matches[0]) : -1;
  const marker=index<0 ? `<span class="chip ghost">${tag}</span>` :
    `<a class="chip info" title="回看这句话前后的对话" href="#/sessions/${encodeURIComponent(d.id)}?tab=transcript&seg=${index}">${tag} ↗</a>`;
  return `<p>${marker} ${esc(a.quote)}</p>`;
}

function groupCard(g,d,priority){
  const desk=d.desk, noteCount=g.rows.filter(r=>r.noted).length;
  return `<article class="decision-card" data-group-id="${esc(g.id)}" data-priority="${priority?"primary":"overflow"}">
    <div class="decision-card-head"><div><span class="chip ${priority?"warn":"ghost"}">${g.ai?"AI 待决策 · 非结论":priority?"优先判断":"继续复核"}</span><h4>${esc(g.title)}</h4></div><span class="decision-total">${g.rows.length} 条</span></div>
    <p class="decision-question">${esc(g.question)}</p>
    <div class="row decision-chips">${counts(g)}<span class="chip ${g.counts?.confirmation?"warn":"ghost"}">待核候选 ${Number(g.counts?.confirmation||0)}</span>${noteCount?`<span class="chip info">已记议题备注 ${noteCount} · 非核实</span>`:""}</div>
    ${g.ai?"":`<p class="help">${esc(g.why)}</p>`}
    ${g.ai&&g.anchors?.length?`<details class="decision-source" data-ui-key="decision-anchor:${esc(g.id)}"><summary>原话定位 · ${g.anchors.length} 段</summary>${g.anchors.map(a=>anchoredQuote(a,d)).join("")}</details>`:""}
    ${!g.rows.length?`<p class="dim">尚未可靠关联到候选条目；原话仍可展开，未归入的候选保留在其他议题和核实入口。</p>`:""}
    <div class="row"><button type="button" class="btn sm primary" data-action="decision:note" data-session="${esc(desk.sessionId)}" data-group="${esc(g.id)}" ${desk.readOnly||!g.rows.length?"disabled":""}>记议题备注</button>
      ${desk.readOnly?"":`<button type="button" class="btn sm" data-action="study:start" data-session="${esc(desk.sessionId)}" data-title="${esc(g.title)}">带去跨场研究</button>`}</div>
    <details class="decision-source" data-ui-key="decision:${esc(g.id)}"><summary>展开全部 ${g.rows.length} 条来源</summary><div class="items-group">${g.rows.map(r=>`<div class="decision-source-row"><div class="row"><span class="chip ghost">${esc(r.state||TYPE_NAMES[r.type])}</span>${r.needsConfirmation?`<span class="chip warn">按需核实</span>`:""}${r.noted?`<span class="chip info">已附议题备注</span>`:""}</div>${r.reason?`<p class="help">${esc(r.reason)}</p>`:""}${rowCard(r,d)}</div>`).join("")}</div></details>
  </article>`;
}
export function decisionDesk(d){
  const desk=d.desk;
  if(!desk?.ok)return "";
  const groups=desk.groups||[], business=groups.filter(g=>!g.queue), main=business.slice(0,desk.priorityCount), overflow=business.slice(desk.priorityCount), confirmationGroups=groups.filter(g=>g.queue);
  const queue=groups.flatMap(g=>g.rows.filter(r=>r.needsConfirmation).map(r=>({g,r})));
  const clarificationQueue=queue.filter(({r})=>r.type==="question"&&r.kind==="business");
  const identityCount=queue.filter(({r})=>r.type==="question"&&r.kind==="identity").length;
  const rows=groups.flatMap(g=>g.rows);
  const checked=rows.filter(r=>r.verified && ["fact","judgment"].includes(r.type)).length;
  const promises=rows.filter(r=>r.kind==="promise" && r.type==="action" && !r.verified);
  const active=rows.filter(r=>r.type==="action" && r.verified).length;
  const path="#/sessions/"+encodeURIComponent(d.id);
  return `<section class="card decision-desk pad" data-review data-ui-key="decision-desk">
    <div class="row between">
      <h3>议题决策工作台</h3>
      <span class="dim">${groups.length} 组 · ${desk.total} 条候选 · ${(desk.issues||[]).length} 个人工议题</span>
    </div>
    <nav class="decision-metrics" aria-label="本场核实进度">
      <button type="button" data-action="decision:priorities" ${main.length?"":"disabled"}><b>${main.length}</b><span>优先议题</span></button>
      <a href="${path}?tab=actions${promises.length?"&focus="+encodeURIComponent(promises[0].id):""}"><b>${promises.length}</b><span>待核承诺</span></a>
      <a href="${path}?tab=items"><b>${checked}</b><span>已核事实与判断</span></a>
      <a href="${path}?tab=actions"><b>${active}</b><span>已核行动与承诺</span></a>
    </nav>
    <p class="help">先选要解决的问题。定位到原话只说明有人这样说过。业务事件要查原件，议题备注只留在本机。</p>
    ${desk.readOnly?`<p class="banner warn">本场仅供查看，不能写入议题备注。</p>`:""}
    ${main.length?`<div class="decision-grid decision-priorities">${main.map(g=>groupCard(g,d,true)).join("")}</div>`:`<p class="dim">目前没有优先议题。所有候选仍可在原文和条目页查看。</p>`}
    ${overflow.length?`<details class="decision-overflow" data-ui-key="decision-overflow"><summary>更多议题 / 未分类 · ${overflow.length} 组（${overflow.reduce((a,g)=>a+g.rows.length,0)} 条）</summary><div class="decision-grid">${overflow.map(g=>groupCard(g,d,false)).join("")}</div></details>`:""}
    ${clarificationQueue.length?`<div class="decision-overflow"><h4>优先业务待核问题 · ${clarificationQueue.length} 条</h4><p class="help">业务待核不会因未归类而隐藏。点击进入原有单条核实流程，或只记共同备注。</p><div class="list">${clarificationQueue.map(({g,r})=>`<div class="list-item decision-queue-row"><div class="li-main"><strong>${esc(r.content)}</strong><p class="help">${esc(g.title)} · ${esc(r.state||TYPE_NAMES[r.type])}</p></div><button class="btn xs" data-action="decision:expand" data-group="${esc(g.id)}">处理来源</button></div>`).join("")}</div></div>`:""}
    ${confirmationGroups.length?`<details class="decision-overflow" data-ui-key="decision-identity-transcript"><summary>名称核对 ${identityCount} 条 / 转写线索（仅参考 · 不归入业务议题）</summary><div class="decision-grid">${confirmationGroups.map(g=>groupCard(g,d,false)).join("")}</div></details>`:""}
    ${queue.length?`<details class="decision-overflow" data-ui-key="decision-queue"><summary>可选单条核实入口 · ${queue.length} 条候选（仅在需要用作证据或推进时核实）</summary><div class="list">${queue.map(({g,r})=>`<div class="list-item decision-queue-row"><div class="li-main"><strong>${esc(r.content)}</strong><p class="help">${esc(g.title)} · ${esc(r.state||TYPE_NAMES[r.type])}</p></div><button class="btn xs" data-action="decision:expand" data-group="${esc(g.id)}">看同组及核实入口</button></div>`).join("")}</div></details>`:""}
    ${issueSection(desk.issues||[],"session",desk.sessionId,desk.readOnly)}
  </section>`;
}
on("decision:priorities",el=>{
  el.closest(".decision-desk").querySelector(".decision-priorities")?.scrollIntoView({block:"start"});
});
on("decision:expand",el=>{
  const card=document.querySelector(`[data-group-id="${CSS.escape(el.dataset.group)}"]`);
  if(!card)return;
  if(card.closest(".decision-overflow"))card.closest(".decision-overflow").open=true;
  card.querySelector(".decision-source[data-ui-key^=\"decision:\"]").open=true;
  card.scrollIntoView({block:"start",behavior:"smooth"});
});
on("decision:note",async el=>{
  try {
    const sessionId=el.dataset.session, path="/api/sessions/"+encodeURIComponent(sessionId)+"/decision-desk";
    const desk=await get(path), g=desk.groups?.find(x=>x.id===el.dataset.group);
    if(!g||desk.readOnly){toastErr("议题已变化或本场只读，请刷新。");return;}
    const issues=desk.issues||[];
    openModal({title:"记录人工议题与共同备注",body:`<div class="stack">
      <p class="banner">以下关联仅为待核来源指针。保存后不会修改候选项、完成核实或写入累计。业务事件须另行提供原件证据。</p>
      <label class="field"><span class="field-label">议题</span><select class="select" id="deskIssue"><option value="">新建人工议题</option>${issues.map(i=>`<option value="${esc(i.id)}">${esc(i.title)}</option>`).join("")}</select></label>
      <label class="field" id="deskTitleLabel"><span class="field-label">议题标题（可修改分类草案）</span><input class="input" id="deskTitle" value="${esc(g.title)}" maxlength="100"></label>
      <label class="field"><span class="field-label">共同备注 / 待验证结论 / 下一步查证</span><textarea class="textarea" id="deskNote" maxlength="500" rows="4" data-autofocus></textarea></label>
      <div class="stack"><b>选择与本备注有关的来源（可取消任何条目）</b>${g.rows.map(r=>`<label class="decision-choice"><input type="checkbox" checked data-row-id="${esc(r.id)}"><span>${esc(TYPE_NAMES[r.type]||r.type)} · ${esc(r.content)}</span></label>`).join("")}</div></div>`,
      footer:'<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-save>保存议题备注（不核实）</button>',
      onMount(root,handle){
        const select=root.querySelector("#deskIssue"),title=root.querySelector("#deskTitle"),btn=root.querySelector("[data-save]");
        select.addEventListener("change",()=>{root.querySelector("#deskTitleLabel").hidden=Boolean(select.value);});
        root.querySelector("[data-cancel]").onclick=()=>handle.close();
        btn.onclick=async()=>{
          const note=root.querySelector("#deskNote").value.trim(),rowIds=[...root.querySelectorAll("[data-row-id]:checked")].map(e=>e.dataset.rowId);
          const issue=issues.find(i=>i.id===select.value);
          if(!rowIds.length||!note||(!issue&&!title.value.trim())){toastErr("填写备注、议题标题（如新建）并选择至少一条来源。");return;}
          const restore=busy(btn);
          try{
            const result=await post(path+"/note",{groupId:g.id,groupRevision:g.revision,rowIds,note,...(issue?{issueId:issue.id,expectedUpdatedAt:issue.updated_at}:{title:title.value.trim()})});
            if(result.ok!==true)throw Error(result.message||"未保存");
            handle.close();toastOk("共同备注已登记；候选核实状态未改变");render({keepScroll:true});
          }catch(e){restore();toastErr(errMessage(e));}
        };
      }
    });
  }catch(e){toastErr(errMessage(e));}
});
