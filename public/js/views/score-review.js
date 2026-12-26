import {esc,fmtDateShort,num,pct} from "../core.js";
import {lineChart,radarChart,barList} from "../charts.js";

const WINDOW=20,PER=10;
const sessionHref=s=>"#/sessions/"+encodeURIComponent(s.session_id)+"?tab=transcript";
const order=(a,b)=>String(a.date||"").localeCompare(String(b.date||""));

export function scoreReview(c){
  const trend=[...(c.trend||[])].sort(order);
  if(!trend.length)return null;
  const scores=new Map(trend.map(t=>[t.session_id,{}]));
  for(const d of c.dimensionStats||[])for(const s of d.series||[]){
    const row=scores.get(s.session_id);
    if(row)row[d.dimension]=Number(s.score);
  }
  const dimensions=c.radar?.dimensions||[];
  const complete=t=>dimensions.length===7&&dimensions.every(d=>{
    const v=scores.get(t.session_id)?.[d];
    return v>=1&&v<=5;
  });
  function compare(i){
    const scene=trend[i];
    if(!scene||!complete(scene))return null;
    const prior=[];

    for(let j=i-1;j>=0&&prior.length<5;j--){
      const t=trend[j];
      if(!t.date||!scene.date||t.date>=scene.date||!!t.legacy!==!!scene.legacy||!complete(t))continue;
      prior.push(t);
    }
    const average=prior.length<2?null:Object.fromEntries(dimensions.map(d=>[d,
      Math.round(prior.reduce((sum,t)=>sum+scores.get(t.session_id)[d],0)*100/prior.length)/100]));
    return {dimensions,values:scores.get(scene.session_id),scene,prior,average};
  }
  return {trend,compare};
}

function controls(attr,i,count){
  return `<div class="row score-steps"><button type="button" class="btn xs" data-${attr}="-1" ${!i?"disabled":""}>上一${attr==="turn"?"场":"页"}</button>
    <span class="num" aria-live="polite">${i+1} / ${count}</span>
    <button type="button" class="btn xs" data-${attr}="1" ${i===count-1?"disabled":""}>下一${attr==="turn"?"场":"页"}</button></div>`;
}

export function sceneBoard(model,index=model?.trend.length-1){
  if(!model)return `<section class="card pad"><h3>暂无完整七维分数</h3><p class="help">完整场次才能计算总分和比较七维。缺项可以在下方各维记录中单独查看。</p></section>`;
  const {trend}=model;
  const page=Math.floor((trend.length-index-1)/WINDOW);
  const last=trend.length-page*WINDOW, first=Math.max(0,last-WINDOW);
  const group=trend.slice(first,last);
  const scene=trend[index];
  const comparison=model.compare(index);
  const series=comparison?[{name:"本场",values:comparison.values}]:[];
  if(comparison?.average)series.push({name:"前期均值",values:comparison.average,className:"alt"});
  const range=Array.from({length:Math.ceil(trend.length/WINDOW)},(_,p)=>{
    const end=trend.length-p*WINDOW,start=Math.max(0,end-WINDOW);
    return `<option value="${end-1}" ${page===p?"selected":""}>第 ${start+1}–${end} 场 · ${esc(trend[start].date||"未注明")} 至 ${esc(trend[end-1].date||"未注明")}</option>`;
  });
  const points=group.map((t,j)=>({label:fmtDateShort(t.date),value:t.score,legacy:t.legacy,selected:first+j===index,
    tip:`${t.date||""} ${t.title} · ${t.score} 分`,select:first+j}));
  const list=group.map((t,j)=>`<option value="${first+j}" ${first+j===index?"selected":""}>${esc(t.date)} · ${esc(t.title)}${t.legacy?"（试算）":""}</option>`);
  return `<section data-scene-board class="grid grid-sidebar" aria-label="逐场核对评分">
    <div class="card"><div class="card-head"><h3>加权总分走势</h3>${range.length>1?`<select class="input" data-season aria-label="选择一段访谈">${range.join("")}</select>`:""}</div>
      <div class="card-body stack tight">
        ${lineChart({points,ariaLabel:"完整七维场次，选择圆点核对该场"})}
        <div class="score-review-choice"><select class="input" aria-label="选择复盘场次" data-review-turn>${list.join("")}</select>${controls("turn",index,trend.length)}</div>
        <div class="row between"><a class="link" data-selected-session href="${sessionHref(scene)}">查看对应原话 · ${esc(scene.title)}</a><b class="num">${num(scene.score)} / 5</b></div>
        <p class="help">只看完整评分。先回看当时的问题和回答，看看话题、在场人或时间压力有什么不同。</p>
        ${scene.legacy?"":`<div class="score-practice">
          <strong>带一个问题回到这场访谈</strong>
          <div class="row"><a class="btn sm" href="#/coach/${encodeURIComponent(scene.session_id)}?lens=one">我一次问了几件事？</a>
          <a class="btn sm" href="#/coach/${encodeURIComponent(scene.session_id)}?lens=space">我留够了表达空间吗？</a>
          <a class="btn sm" data-try-follow href="#/coach/${encodeURIComponent(scene.session_id)}?lens=follow">我接住了哪句话？</a></div>
        </div>`}
      </div>
    </div>
    <div class="card"><div class="card-head"><h3>本场七维对照</h3><span class="sub">${esc(scene.date||"日期未注明")}</span></div>
      <div class="card-body">
        ${comparison?radarChart({dimensions:comparison.dimensions,series,ariaLabel:"所选访谈七维评分"}):'<p>分项不全，请回到原记录核对。</p>'}
        ${comparison?.average?`<details class="score-history"><summary><span>本场</span> 与 <span>此前 ${comparison.prior.length} 场均值</span> · 查看样本</summary>
          ${comparison.prior.map(t=>`<a href="${sessionHref(t)}">${esc(t.date)} · ${esc(t.title)}</a>`).join("")}</details>`:
          '<p class="help">同类完整记录少于两场可供对照，暂不画均线。</p>'}
        <p class="help">最多对照此前 5 场，排除同日、缺失日期及正式与试算混用。评分差异不能证明管理风格已改变。</p>
      </div>
    </div>
  </section>`;
}

export function talkBoard(c,page=0){
  const list=(c.talkRatio||[]).filter(t=>t.selfDetected).sort(order).reverse();
  if(!list.length)return '<p class="help">没有识别出本人的发言。未识别的场次不会算成零。</p>';
  const rows=list.slice(page*PER,(page+1)*PER).map(t=>({
    label:`${fmtDateShort(t.date)} ${t.title}`,value:t.selfShare*5,max:5,text:pct(t.selfShare),labelWidth:160
  }));
  return `<div data-talk-board>${barList(rows)}
    ${list.length>PER?controls("talkstep",page,Math.ceil(list.length/PER)):""}
    <p class="help">已识别 ${list.length} 场。${esc(c.talkRatioNote||"")}不同话题需要的表达量不同。</p></div>`;
}

export function bindReview(root,c){
  const model=scoreReview(c);
  let index=(model?.trend.length||0)-1,page=0;
  function change(i,focus){
    if(!Number.isInteger(i)||!model?.trend[i])return;
    index=i;
    const previous=root.querySelector("[data-scene-board]");
    const box=previous.parentElement;
    previous.outerHTML=sceneBoard(model,index);
    bindScene();
    const target=box.querySelector(focus);
    (target&&!target.disabled?target:box.querySelector("[data-review-turn]"))?.focus({preventScroll:true});
  }
  function bindScene(){
    const board=root.querySelector("[data-scene-board]");
    if(!board)return;
    board.onchange=e=>{
      if(e.target.matches("[data-season],[data-review-turn]"))change(Number(e.target.value),e.target.matches("[data-season]")?"[data-season]":"[data-review-turn]");
    };
    board.onclick=e=>{
      const step=e.target.closest("[data-turn]"),point=e.target.closest("[data-score-index]");
      if(step)change(index+Number(step.dataset.turn),'[data-turn="'+step.dataset.turn+'"]');
      if(point)change(Number(point.dataset.scoreIndex),'[data-score-index="'+point.dataset.scoreIndex+'"]');
    };
    board.onkeydown=e=>{
      if(e.target.matches("[data-score-index]")&&["Enter"," "].includes(e.key)){
        e.preventDefault();change(Number(e.target.dataset.scoreIndex),'[data-score-index="'+e.target.dataset.scoreIndex+'"]');
      }
    };
  }
  bindScene();
  const talk=root.querySelector("[data-talk-board]")?.parentElement;
  if(talk)talk.onclick=e=>{
    const step=e.target.closest("[data-talkstep]");
    if(!step)return;
    page+=Number(step.dataset.talkstep);
    talk.innerHTML=talkBoard(c,page);
    (talk.querySelector('[data-talkstep="'+step.dataset.talkstep+'"]:not(:disabled)')||talk.querySelector('[data-talkstep]:not(:disabled)'))?.focus({preventScroll:true});
  };
}
