import {sceneBoard,talkBoard,scoreReview,bindReview} from "./score-review.js";
import { get, esc, icon, state, num } from "../core.js";
import { sparkline, bindTips } from "../charts.js";
import { kpi, emptyState, sandboxRibbon, scorePill, relatedPair, KIND_LABEL } from "../components.js";
import { insightTabs } from "../insightUi.js";

const FOCUS_PRACTICE = {
  "信任与关系": "开场先问一句「最近哪件事最耗你」，再进入议程。",
  "倾听与好奇": "下一个「为什么」之前，先复述对方刚说的一句话，确认没听偏。",
  "让对方多说": "提完问题后数三秒再开口，让对方把一句话说完。",
  "当下觉察与跟随": "听到语气变化或短促回应时，先停一下，问一句「你刚说到这儿，是怎么想的？」",
  "分寸与自我管理": "给出判断前先问自己：这句话是我的判断，还是我听到的？",
  "推进行动与深化学习": "结束前留两分钟，让对方说出下一步和时间，而不是你替他定。",
  "风险敏感度": "听到数字、合规、人员异动信号，先追问一句「这会影响到哪些人、哪些环节？」",
};

function range(rows) {
  const points=rows.filter(x=>x.avg>=1 && x.avg<=5).map(x=>({...x,avg:Math.round(x.avg*100)/100}));
  const lo=Math.min(...points.map(x=>x.avg)),hi=Math.max(...points.map(x=>x.avg));
  const names=value=>points.filter(x=>x.avg===value).map(x=>x.dimension);
  return {n:points.length,all:lo===hi,lo,hi,lowest:names(lo),highest:names(hi)};
}

function scoreCards(stats) {
  if (!stats.n) return kpi({label:"维度均分",value:"—",delta:"缺少可对照的同场分数"});
  if (stats.all) return kpi({label:"维度均分",value:num(stats.lo),unit:"/ 5",
    delta:stats.n===1?"仅 1 维有分，无法比较":stats.n+" 维同分，不区分高低"});
  const card=(label,value,names)=>kpi({label,value:num(value),
    delta:names.length===1?esc(names[0]):names.length+" 维并列",hint:names.join("、")});
  return card("最高维度均分",stats.hi,stats.highest)+card("最低维度均分",stats.lo,stats.lowest);
}

function badge(stats,name) {
  if (stats.all) return "";
  for (const [names,caption,tone] of [[stats.lowest,"最低","warn"],[stats.highest,"最高","accent"]])
    if (names.includes(name)) return ` <span class="chip ${tone}">${names.length>1?"并列":"均分"}${caption}</span>`;
  return "";
}

function practiceCard(dims) {
  if (!dims.length) return "";
  const recent=dims.map(d=>{
    const points=(d.series || []).slice(-3).filter(p=>p.score>=1 && p.score<=5);
    return {dimension:d.dimension,count:points.length,
      sample:JSON.stringify(points.map(p=>p.session_id || p.date || null)),
      avg:points.reduce((sum,p)=>sum+Number(p.score),0)/points.length};
  });
  const stats=range(recent), n=recent[0].count;
  const comparable=stats.n>1 && stats.n===dims.length && recent.every(r=>r.sample===recent[0].sample);
  const uniform=comparable && stats.all;
  const single=comparable && stats.lowest.length===1;
  const title=!comparable?"先核对可比场次":uniform?stats.n+" 维同分":single?stats.lowest[0]:stats.lowest.length+" 维并列最低";
  return `<section class="focus-card">
    <div class="focus-left">
      <div class="eyebrow">本周练习 · 从原话中选一件事</div>
      <h2>${esc(title)}</h2>
      ${comparable ? `<p class="focus-num">最近 ${n} 场${n>1?"均分":"评分"} <b class="num">${num(stats.lo)}</b><span> / 5</span></p>` : ""}
      <p class="focus-practice">${!comparable?"维度不足或取样场次不同，暂不推荐单一练习。":
        single?esc(FOCUS_PRACTICE[title] || "挑一句提问，看看对方是怎么回答的。"):
        uniform?"这些分数没有区分出练习重点。可以先回看自己怎样提问和回应。":
        esc(stats.lowest.join("、"))+"。同分无法确定应先练哪一项。"}</p>
    </div>
    <div class="focus-right">
      <p>${comparable && n===1?"只有一场可参考，不能判断长期表现。":"不同场次的话题和参与者会影响评分。"}</p>
      <p>回看原话，选一个能在下次访谈检验的动作。</p>
      <div class="row"><a class="btn sm ghost" href="#/coach">回看提问，选择练习 →</a>
      <a class="btn sm" href="#/growth">从原话看自己的变化</a></div>
    </div>
  </section>`;
}

export const maxView = {
  title: "访谈人 本人视角",
  subtitle: "从评分变化回到原话，选一个下次可以练习的动作",
  async load() {
    const sb = state.sandbox ? "1" : "0";
    const page=await get("/api/views/max?desk=2&sandbox="+sb);
    if(!page.workspaceId||page.workspaceId!==state.workspaceId)throw new Error("当前资料库已变化，请刷新后再查看。");
    return page;
  },
  skeleton() {
    return `<div class="stack"><div class="kpi-row">${Array.from({ length: 5 }, () => `<div class="skeleton" style="height:86px;border-radius:11px"></div>`).join("")}</div><div class="skeleton" style="height:300px;border-radius:15px"></div></div>`;
  },
  render(ctx, { c, meta }) {
    const model=scoreReview(c);
    const trend = model?.trend || [];
    const dims = c.dimensionStats || [];
    const avg = trend.length ? Math.round((trend.reduce((a, b) => a + Number(b.score), 0) / trend.length) * 100) / 100 : null;
    const latest = trend.length ? trend[trend.length - 1] : null;
    const first = trend.length ? trend[0] : null;
    const reference=dims[0]?.series||[];
    const aligned=dims.every(d=>d.series?.length===reference.length&&d.series.every((v,i)=>v.session_id&&v.session_id===reference[i].session_id));
    const stats=aligned?range(dims):{n:0,all:true};
    const promises = (c.promises || []).filter((p) => p.status !== "done");

    const kpis = [
      kpi({ label: "累计场次", value: c.sessionCount || 0, delta: c.legacySessionCount ? `含历史稿 ${c.legacySessionCount} 场` : "正式累计" }),
      kpi({ label: "有总分的场次", value: trend.length, delta: trend.length ? "凑齐固定 7 维才出分" : "还没有场次凑齐 7 维" }),
      kpi({ label: "平均总分", value: avg == null ? "—" : num(avg), unit: avg == null ? "" : "/ 5", delta: latest && first && latest !== first ? `首场 ${num(first.score)} → 最新 ${num(latest.score)}` : "" }),
      scoreCards(stats),
      kpi({ label: "我未完成的承诺", value: promises.length, delta: "本人的原话可核对", tone: promises.length ? "warn" : "" }),
    ].join("");

    const dimRows = dims.map((d) => `
      <tr>
        <td class="title">${esc(d.dimension)}${badge(stats,d.dimension)}</td>
        <td class="num">${d.count}</td>
        <td class="num">${num(d.avg)}</td>
        <td class="num">${num(d.latest)}</td>
        <td class="num">${d.delta == null ? '<span class="dim">—</span>' : `<span class="${d.delta > 0 ? "kpi-delta up" : d.delta < 0 ? "kpi-delta down" : "dim"}">${d.delta > 0 ? "+" : ""}${num(d.delta)}</span>`}</td>
        <td class="num">${num(d.min)}–${num(d.max)}</td>
        <td>${sparkline((d.series || []).map((s) => s.score))}</td>
      </tr>`).join("");

    const legacyDims = (c.legacyDimensions || []);
    const notes = [c.suggestedWeights?.confirmed?"总分按已确认的占比计算。":"总分采用建议占比，尚未确认。","各维统计保留单项评分，样本可能不同。评价自己的变化时请核对原话，并参考当事人的反馈。"].map(n=>`<li>${esc(n)}</li>`).join("");

    return `
      <div class="stack loose">
        ${sandboxRibbon(meta, (meta && meta.temporarySessionCount) || 0)}
        ${insightTabs("max")}
        ${practiceCard(dims)}
        <div class="kpi-row">${kpis}</div>
        ${sceneBoard(model)}
        <div class="grid grid-sidebar">
          <div class="card flush">
            <div class="card-head"><h3>维度走势</h3><span class="sub">单项可能来自不同场次 · 每场 1–5 分</span></div>
            ${dimRows ? `<div class="table-wrap"><table class="table"><thead><tr><th>维度</th><th class="num">场数</th><th class="num">平均</th><th class="num">最新</th><th class="num">变化</th><th class="num">区间</th><th>走势</th></tr></thead><tbody>${dimRows}</tbody></table></div>`
              : `<div class="card-body">${emptyState({ iconName: "list", title: "还没有维度分数", desc: "固定 7 维：信任与关系、倾听与好奇、让对方多说、当下觉察与跟随、分寸与自我管理、推进行动与深化学习、风险敏感度。" })}</div>`}
            ${legacyDims.length ? `<div class="card-foot"><strong>旧稿维度</strong>（${esc(legacyDims.map((d) => d.dimension + " ×" + d.count).join("、"))}）：${esc(c.legacyDimensionsNote || "")}</div>` : ""}
          </div>
          <div class="card">
            <div class="card-head"><h3>发言占比</h3><span class="sub">访谈人 字数 / 整场字数</span></div>
            <div class="card-body">${talkBoard(c)}</div>
          </div>
        </div>
        <p class="help">做得好的点与待提升的点请回到<a href="#/sessions">各场复盘</a>核对原话。模型评语只保留在单场。</p>
        <details class="card max-collapse" data-ui-key="max:promises">
          <summary class="card-head"><h3>我承诺的事</h3><span class="sub">未完成 ${promises.length} 条 · 点击展开</span></summary>
          <div class="card-body"><div class="items-group">${activity(promises,"promise")}</div></div>
        </details>
        <div class="row"><span class="help">这里只列能从原话核对的本人承诺。其他行动可在跟进看板查阅。</span>
          <a class="btn sm" href="#/followups">查看全部跟进 →</a></div>
        ${notes ? `<div class="card pad"><div class="eyebrow">口径说明</div><ul class="stack tight" style="padding-left:1.1em;margin-top:8px;font-size:12.5px;color:var(--text-2)">${notes}</ul></div>` : ""}
      </div>`;
  },
  mount(ctx, root, {c}) {
    for(const section of root.querySelectorAll(".max-collapse")){
      const type="promise";
      const list=(c.promises||[]).filter(p=>p.status!=="done");
      section.addEventListener("click",e=>{
        const btn=e.target.closest("[data-score-more]");
        if(!btn)return;
        const start=Number(btn.dataset.scoreMore),before=btn.previousElementSibling;
        btn.insertAdjacentHTML("afterend",activity(list,type,start));
        btn.remove();
        before.nextElementSibling?.querySelector("a")?.focus({preventScroll:true});
      });
    }
    bindReview(root,c);
    bindTips(root);
  },
};

void scorePill; void relatedPair;

function activity(list,type,start=0){
  if(!list.length)return emptyState({iconName:"check",title:type==="promise"?"没有未完成的承诺":"没有未完成的行动"});
  const size=12;
  return list.slice(start,start+size).map(a=>`
    <div class="item ${type}">
      <div class="item-meta">
        <span class="chip ${type==="promise"?"warn":"ghost"}">${esc(KIND_LABEL[a.kind]||a.kind||"行动")}</span>
        <a class="chip ghost" href="#/sessions/${encodeURIComponent(a.session_id)}?tab=actions&amp;focus=${encodeURIComponent(a.id)}">${esc(a.date||"")} · ${esc(a.session||"")}</a>
        ${a.legacy?'<span class="chip ghost">历史稿</span>':""}
      </div>
      <div class="item-body">${esc(a.content)}</div>
      ${a.legacy?"":`<div class="item-actions"><span class="spacer"></span><button type="button" class="btn xs ghost" data-action="action:toggle" data-revision="${esc(a.revision)}" data-id="${esc(a.id)}" data-status="done">${icon("check",13)} 标为已完成</button></div>`}
    </div>`).join("")+(start+size<list.length?`<button type="button" class="btn sm" data-score-more="${start+size}">再看 ${Math.min(list.length-start-size,size)} 条 · 余 ${list.length-start-size}</button>`:"");
}
