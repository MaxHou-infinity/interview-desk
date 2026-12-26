import { esc, get, post, icon, errMessage, toastErr, toastOk, state } from "../core.js";

import {rehearse} from "../rehearsal.js";
import {echoHref} from "./echo.js";

export const lens = {
  one:{
    label:"一轮多个问号", detail:"同一轮至少有两处问号", unit:"问号至少两处的轮数 / 有问号的轮数",
    metric:s=>[s.multiple,s.questions],
    title:"一次只问一件事", instruction:"挑最想弄清的一点。问完先停一下，等对方把例子讲完，再决定要不要问下一件。",
    example:"能带我回到最近一次，讲讲当时发生了什么吗？",
    reflect:"我给了对方讲完整个例子的机会吗？",
    empty:"本场我的发言没有问号。转写可能省略标点，可以从发言篇幅回看。"
  },
  space:{
    label:"发言篇幅", detail:"我的字数占比", unit:"我的非空白字数 / 全部非空白字数",
    metric:s=>[s.chars,s.total],
    title:"先听方案，再给建议", instruction:"回看讲得最长的一轮。试着把建议留到下一轮，先听对方怎么判断、有哪些选择。",
    example:"如果由你来定，会从哪一步开始？",
    reflect:"给出自己的建议前，我先听了对方的方案吗？"
  },
  follow:{
    label:"回应后再问", detail:"隔着一轮回应，我再次带问号发言", unit:"再次带问号 / 我提问后隔一轮再发言",
    metric:s=>[s.again,s.after],
    title:"顺着对方的例子问下去", instruction:"对照前后两次发言。我问的是对方刚才提到的细节，还是跳到了另一个话题？",
    example:"你刚提到的这件事，哪一步是你亲眼看到的？",
    reflect:"我有没有用对方刚才的话，核对自己的理解？",
    empty:"没有完整的「我问、对方说、我再说」三轮片段。多人轮流发言时不跨人拼接。"
  }
};
const results=[["tried","做过了"],["missed","没做到"],["unsure","还不确定"]];
const resultName = key => results.find(([id])=>key===id)?.[1];
const url = id => "#/coach/"+encodeURIComponent(id);
const sessionUrl = (id, index) => "#/sessions/"+encodeURIComponent(id)+"?tab=transcript"+(index==null?"":"&seg="+index);
const shortDate = d => d?.slice(5) || "未注明日期";
const rate = (count,total) => total ? Math.round(100*count/total) : null;
function number(k,s) {
  const [n,d]=lens[k].metric(s);
  if (!d) return "—";
  return k==="space" ? rate(n,d)+"%" : `${n}<small> / ${d} 轮</small>`;
}

function toolbar({sessions,current:c}) {
  if (!sessions.length) return "";
  return `<div class="coach-pick">
    <label>访谈<select class="input" data-coach-session>
      ${!c?'<option value="">选择场次</option>':""}
      ${sessions.map(s=>`<option value="${esc(s.id)}" ${s.id===c?.id?"selected":""}>${esc(s.date)}　${esc(s.title)}</option>`).join("")}
    </select></label>
    ${c ? `<label>我的标签<select class="input" data-coach-voice ${!c.choices.length?"disabled":""}>
      ${!c.speaker?'<option value="">选择本人</option>':""}
      ${c.choices.map(x=>`<option value="${esc(x.key)}" ${x.name===c.speaker?"selected":""}>${esc(x.name)}</option>`).join("")}
    </select></label>
    <a class="btn ghost" href="${sessionUrl(c.id)}">文字稿 ${icon("chevronRight",14)}</a>`:""}
  </div>`;
}

function welcome(d) {
  const c=d.current;
  let heading="从第一段对话开始", copy="导入带说话人标签的文字稿，即可回看提问、回应和发言篇幅。";
  if (!c && d.sessions.length) {
    heading="这个场次暂时不可用"; copy="请选择其他有文字稿的访谈。";
  } else if (c && c.choices.length<2) {
    heading="无法还原对话轮次"; copy="只识别到一个或没有说话人标签。需要至少两个标签才能回看互动，可先打开文字稿检查。";
  } else if (c) {
    heading="先选出自己的发言"; copy="暂时无法确认哪一位是你。在「我的标签」中选择自己，保存练习后仅为本场记住选择。";
  }
  return `<section class="coach-empty card"><h2>${heading}</h2><p>${copy}</p>
    ${!d.sessions.length?`<button class="btn primary" data-action="import:open">${icon("upload")} 导入文字稿</button>`:""}</section>`;
}

function tabs(c,k) {
  return `<div class="coach-lenses" role="group" aria-label="选择复盘角度">
    ${Object.entries(lens).map(([id,v])=>`<button type="button" data-coach-lens="${id}" aria-pressed="${k===id}" title="${v.unit}">
      <span>${v.label} <b>${number(id,c.stats)}</b></span><small>${v.detail}</small>
    </button>`).join("")}
  </div>`;
}

function line(c,idx,label) {
  const t=c.turns[idx];
  if (!t?.speaker) return "";
  const own=t.speaker===c.speaker;
  return `<div class="coach-turn${own?" own":""}">
    <div><strong>${label}</strong> <span>${esc(t.speaker)}</span>
    <a href="${sessionUrl(c.id,t.index)}" title="跳到文字稿的第 ${t.index+1} 段">${esc(t.timecode || "第 "+(t.index+1)+" 段")} ${icon("chevronRight",12)}</a></div>
    <p>${esc(t.text)}</p>
  </div>`;
}

function tape(c,k,pos) {
  const ids=c.targets[k];
  if (!ids.length) return `<div class="coach-absent">${lens[k].empty}</div>`;
  const focus=ids[pos];
  const start=Math.max(0,Math.min(focus-20,c.turns.length-41));
  const slice=c.turns.slice(start,start+41);
  const max=Math.max(...slice.map(t=>t.chars));
  const map=new Map(ids.map((id,index)=>[id,index]));
  const bars=slice.map((t,n)=>{
    const id=start+n;
    const attrs=`class="${t.speaker===c.speaker?"mine":""}" title="${esc(t.speaker)} · ${esc(t.timecode || "第 "+(id+1)+" 轮")} · ${t.chars} 字"`;
    const bar=`<i style="height:${Math.max(4,Math.round(40*t.chars/max))}px"></i>`;
    return map.has(id) ? `<button ${attrs} data-coach-go="${map.get(id)}" aria-pressed="${id===focus}" aria-label="查看第 ${id+1} 轮">${bar}</button>` : `<span ${attrs}>${bar}</span>`;
  }).join("");
  const title=k==="space"?"按篇幅从长到短":k==="one"&&!c.stats.multiple?"每轮至多一处问号":"按发言先后";
  return `<div class="coach-stepper">
    <div><h2>对话回看</h2><button type="button" class="btn sm" data-rehearse="${focus}">重练这一句</button></div>
    <div><button class="btn sm" data-coach-go="${pos-1}" ${pos===0?"disabled":""}>上一段</button>
      <b>${pos+1} / ${ids.length}</b><button class="btn sm" data-coach-go="${pos+1}" ${pos+1===ids.length?"disabled":""}>下一段</button></div>
  </div>
  <div class="coach-tape" aria-label="相邻轮次的发言字数">${bars}</div>
  <div class="coach-legend"><span>${title} · 第 ${focus+1} / ${c.turns.length} 轮 · ${c.turns[focus].chars} 字</span>
    <span><i></i>我的发言 <i></i>其他发言 <i></i>正在回看</span></div>
  <div class="coach-lines" aria-live="polite">
    ${k==="follow"?"":line(c,focus-1,"前一轮")}
    ${line(c,focus,"我")}
    ${line(c,focus+1,"后一轮") || '<p class="coach-end">后面没有相邻的署名发言。</p>'}
    ${k==="follow"?line(c,focus+2,"我接着说"):""}
  </div>
  ${c.practiceVersion && c.turns[focus+1]?.speaker && c.turns[focus+1].speaker!==c.speaker?
    `<div class="ec-try-link"><a class="btn sm" data-echo-turn href="${esc(echoHref(c.id,c.turns[focus].index,c.practiceVersion))}">核对我听到的这段话 →</a></div>`:""}`;
}

function plan(c,k) {
  const v=lens[k];
  const active=c.plan;
  const same=active?.exercise===k && active.speaker===c.speaker;
  const check=active?.check;
  let save="";
  if (c.identityBlocked) save="<p>本人标签归属需核对，仅可回看。</p>";
  else if (c.lockedTo) save=`<a href="${url(c.id)}">回到「${esc(c.lockedTo)}」的练习 ${icon("chevronRight",13)}</a>`;
  else if (!c.retained || !c.dated) save="<p>仅回看。保存练习需要有效日期，且场次处于已导入或已纳入状态。</p>";
  else if (check) save=`<p>已练习「${lens[active.exercise].title}」</p>
    <a href="${url(check.id)}">${esc(check.date)} 自评 · ${resultName(check.result)} ${icon("chevronRight",13)}</a>`;
  else if (same) save=`<strong>${icon("check")} 已记下这项练习</strong><p>${c.crossIdentity?"打开随后日期的访谈，对照原文给自己反馈。":"仅保存本场。手选标签不参与跨场自评。"}</p>`;
  else save=`${active?`<p>会替换本场的「${lens[active.exercise].title}」练习。</p>`:""}
    <button class="btn primary" data-coach-save="plan">${icon("save")} ${active?"改练这一项":c.crossIdentity?"下一场练这一项":"记为本场练习"}</button>`;
  return `<aside class="coach-practice">
    <h2>${v.title}</h2><p>${v.instruction}</p>
    <div class="coach-try"><b>换一种问法</b><p>${v.example}</p></div>
    <p><b>下次自查</b>　${v.reflect}</p>
    <div class="coach-save">${save}</div>
  </aside>`;
}

function reflect(p,k) {
  if (!p) return "";
  const v=lens[p.exercise];
  return `<div class="coach-check">
    <div><b>${p.result?"本场自评":"上次练习"}</b> <a href="${url(p.id)}" title="${esc(p.title)}">${esc(p.date)} · ${v.title}</a>
      ${p.exercise!==k?`<button class="btn sm ghost" data-coach-lens="${p.exercise}">回看相关片段</button>`:""}</div>
    <p>${v.reflect}</p>
    <div class="coach-choice" role="group" aria-label="本场自评">${results.map(([id,text])=>
      `<button class="btn sm" aria-pressed="${p.result===id}" data-coach-save="${id}">${text}</button>`).join("")}
    </div>
  </div>`;
}

function trends(d,k) {
  const c=d.current, v=lens[k];
  const rows=[...d.history].reverse().concat(c);
  const note=!c.crossIdentity || c.preview?"仅对照本场原话。手选或有歧义的标签不凭同名合并。":
    !c.retained || !c.dated?"本场只回看原话，不参与跨场对照。":
    `向前查看 ${d.examined} 场，找到 ${d.history.length} 场可对照。跳过同日、转写重复、本人标签不明或不足两位说话人的记录。`;
  return `<section class="coach-history card">
    <h2>${v.label}的变化<span>${v.unit}</span></h2>
    ${rows.length>=2?`<div class="coach-bars">${rows.map(s=>{
      const [n,total]=v.metric(s.stats);
      const pc=rate(n,total);
      const hint=`${esc(s.date)}　${esc(s.title)} · ${esc(s.speaker)} · ${n} / ${total}`;
      return `<a href="${url(s.id)}?lens=${k}" title="${hint}" aria-label="${hint}" ${s.id===c.id?'aria-current="true"':""}>
        <b>${pc==null?"—":pc+"%"}</b><span><i style="width:${pc || 0}%"></i></span><small>${esc(shortDate(s.date))}　${n}/${total}</small>
      </a>`;
    }).join("")}</div>`:""}
    <p>${note}</p>
    ${d.recentPractices.length?`<details class="coach-journal" data-ui-key="coach-journal">
      <summary>此前的练习与自评（最近 ${d.recentPractices.length} 项）</summary>
      ${d.recentPractices.map(({id,date,title,exercise,check})=>
        `<div><a href="${url(id)}?lens=${exercise}">${esc(date)}　${lens[exercise].title}</a>
        <span class="truncate">${esc(title)}</span>
        ${check?`<a href="${url(check.id)}?lens=${exercise}">${esc(check.date)} · ${resultName(check.result)}</a>`:"<span>待自评</span>"}</div>`).join("")}
    </details>`:""}
    <details><summary>查看计算方式和样本边界</summary>
      <p>仅用本机文字稿，按发言先后合并同一标签的连续段落。非空白字数含标点，无法推算时长或打断。连续的问号只算一处。转写可能漏掉问题或包含转引。</p>
      <p>「回应后再问」只统计我带问号、另一人发言、再轮到我的连续三轮，不判断有没有听懂或问得好。样本为零时显示横线。不同主题和访谈时长会影响比例。</p>
      <p>跨场只看日期更早的最近八场常规访谈，含已导入或已纳入场次。只对照文字稿中唯一的本人标签（访谈人 或访谈者），无法核实说话人的真实身份。练习和自评只留在本机，不计入员工记录、评分或 AI 分析。</p>
    </details>
  </section>`;
}

function panel(d,k,pos) {
  const c=d.current;
  return `${reflect(d.practiceToCheck,k)}<div class="coach-board card">
    ${tabs(c,k)}
    <div class="coach-duo"><section data-coach-tape>${tape(c,k,pos)}</section>${plan(c,k)}</div>
  </div>${trends(d,k)}`;
}

function initial(d,ctx) {
  const c=d.current;
  return Object.hasOwn(lens,ctx.query.lens)?ctx.query.lens:
    d.practiceToCheck?.exercise || c.plan?.exercise || (c.stats.multiple?"one":c.stats.after?"follow":"space");
}

export const coachView={
  title:"管理复盘",
  subtitle:"对照原话，选一件下次要练的事",
  load(ctx){
    const q=new URLSearchParams();
    if (ctx.params.sessionId) q.set("sessionId",ctx.params.sessionId);
    if (ctx.query.speaker) q.set("speaker",ctx.query.speaker);
    return get("/api/coach?"+q);
  },
  skeleton:()=>'<div class="skeleton" style="height:260px"></div>',
  render(ctx,d){
    const c=d.current;
    return `<div class="coach">
      ${toolbar(d)}
      <div class="practice-launch"><span>怎样给对方更多纠正我、表达选择的空间？</span>
        <div class="row"><a class="btn sm" href="#/lab" data-lab-launch>难谈的那句话 · 离线练习</a>
        <a class="btn sm" href="#/practice${c?.ready && c.crossIdentity && c.retained && c.dated && !c.preview?"?session="+encodeURIComponent(c.id):""}">跨场练习复测 →</a>
        ${c?.ready&&!c.preview?`<a class="btn sm" href="#/relisten?session=${encodeURIComponent(c.id)}&amp;space=${encodeURIComponent(state.workspaceId)}">先猜，再听</a>`:""}
        <a class="btn sm" href="#/echo">复述与纠偏</a>
        <a class="btn sm" href="#/growth">看自己的变化</a></div></div>
      ${c?.warnings?.length?`<p class="coach-note">${esc(c.warnings.join("。"))}</p>`:""}
      ${c?.stalePlan || (c?.plan?.checkedBefore && !c.plan.check)?'<p class="coach-note">原文、身份或关联场次已变化，旧练习或自评暂停显示。</p>':""}
      ${c?.lockedTo?`<p class="coach-note">本场练习或自评属于「${esc(c.lockedTo)}」。切换标签仅可回看发言，已隐藏原练习和自评。</p>`:c?.preview && c.speaker?`<p class="coach-note">请确认「${esc(c.speaker)}」是你的发言。仅在保存练习时记住本场标签。</p>`:""}
      ${c?.ready?`<div data-coach-panel>${panel(d,initial(d,ctx),0)}</div>`:welcome(d)}
      ${d.pastReflections?.length?`<details class="card pad" data-old-reflections>
        <summary>此前保留的个人自评（${d.pastReflections.length} 条）</summary>
        <p>以下仅记录当时的自评。旧关联已停用，不计入本次练习。</p>
        <ul>${d.pastReflections.map(p=>`<li>${esc(lens[p.exercise]?.title)} · ${esc(resultName(p.result))} ·
          ${esc(new Date(p.savedAt).toLocaleString("zh-CN"))} 保存</li>`).join("")}</ul>
      </details>`:""}
    </div>`;
  },
  mount(ctx,main,d){
    const c=d.current, root=main.querySelector(".coach");
    let k=c?.ready?initial(d,ctx):"", busy=false;
    const sessions=root.querySelector("[data-coach-session]");
    if (sessions) sessions.onchange=()=>ctx.navigate(url(sessions.value));
    if (!c) return;
    root.querySelector("[data-coach-voice]").onchange=e=>ctx.navigate(url(c.id)+"?speaker="+encodeURIComponent(e.target.value));
    if (!c.ready) return;
    const content=root.querySelector("[data-coach-panel]");
    let rehearsal;
    ctx.onCleanup(()=>{ if(rehearsal?.el.isConnected)rehearsal.close(); });
    content.onclick=async e=>{
      const b=e.target.closest("button");
      if (!b || busy) return;
      if (b.hasAttribute("data-rehearse")) {
        rehearsal=rehearse(c,Number(b.dataset.rehearse),()=>coachView.load(ctx),b);
      } else if (b.dataset.coachLens) {
        k=b.dataset.coachLens;
        content.innerHTML=panel(d,k,0);
        content.querySelector(".coach-lenses [aria-pressed=true]").focus({preventScroll:true});
      } else if (b.dataset.coachGo!=null) {
        const pos=Number(b.dataset.coachGo);
        const stage=content.querySelector("[data-coach-tape]");
        stage.innerHTML=tape(c,k,pos);
        stage.querySelector("[aria-pressed=true]")?.focus({preventScroll:true});
      } else if (b.dataset.coachSave) {
        const choose=b.dataset.coachSave==="plan";
        const row=choose?c:d.practiceToCheck;
        const payload={sessionId:row.id,speaker:row.speaker,sourceHash:row.sourceHash,revision:row.revision,
          exercise:choose?k:row.exercise,mode:choose?"plan":"reflect"};
        if (!choose) Object.assign(payload,{targetId:c.id,targetHash:c.sourceHash,targetSpeaker:c.speaker,result:b.dataset.coachSave});
        busy=true;
        b.disabled=true;
        try {
          await post("/api/coach",payload);
          if (!root.isConnected) return;
          toastOk(choose?"练习已记下":"自评已保存在本机");
          ctx.navigate(url(c.id)+"?lens="+k,{replace:true});
        } catch(error) { toastErr(errMessage(error)); }
        finally { busy=false; b.disabled=false; }
      }
    };
  }
};
