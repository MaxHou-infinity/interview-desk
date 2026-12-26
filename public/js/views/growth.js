import {api,get,esc,state} from "../core.js";
import {lens} from "./coach.js";
import {rehearse} from "../rehearsal.js";
import {mountCycle} from "../growthCycle.js";

const metrics={
  one:{title:"一轮多处问号",ratio:"多处问号的轮次 / 我的带问号轮次",empty:"没有带问号的发言",unit:"轮"},
  space:{title:"我的字数占比",ratio:"我的非空白字数 / 全部发言的非空白字数",empty:"没有可计的字",unit:"字"},
  follow:{title:"隔一轮又有问号",ratio:"我再次带问号的组数 / 我带问号、他人说、我再说的组数",empty:"没有符合条件的连续三轮",unit:"组"}
};
const feedback={tried:"做过了",missed:"没做到",unsure:"还不确定"};
const angle=v=>Object.hasOwn(metrics,v)?v:"one";
const url=({start,end})=>"/api/growth?"+new URLSearchParams(Object.entries({start,end}).filter(([,v])=>v));
const href=(k,start,end)=>"#/growth?"+new URLSearchParams({lens:k,start,end});
const coach=(row,k)=>"#/coach/"+encodeURIComponent(row.id)+"?lens="+k;
const day=86400000;
const rate=(n,d)=>!d?"—":!n?"0%":n===d?"100%":n*100<d?"<1%":n*100>99*d?">99%":Math.round(n*100/d)+"%";
const count=(r,k)=>lens[k].metric(r.stats);
const interval=(a,b)=>Date.parse(b)-Date.parse(a);
const daysAgo=(today,n)=>new Date(Date.parse(today)-(n-1)*day).toISOString().slice(0,10);

async function load(ctx){
  const range=get(url(ctx.query)).catch(error=>{
    if(error.status===400)return {invalid:true};
    throw error;
  });
  const [d,cycle]=await Promise.all([range,get("/api/growth-cycle")]);
  if(!d.invalid&&(!state.workspaceId||d.workspaceId!==state.workspaceId||cycle.workspaceId!==state.workspaceId))
    throw new Error("资料库已切换，请刷新页面后再查看练习。");
  return {...d,cycle};
}
function filters(d){
  return `<form class="gr-dates">
    <a href="#/coach">← 管理复盘</a>
    <div role="group" aria-label="截至今天" class="btn-group">${[30,90,180].map(n=>
      `<button type="button" class="btn sm" data-growth-days="${n}" aria-pressed="${daysAgo(d.today,n)===d.start&&d.end===d.today}">近 ${n} 天</button>`).join("")}</div>
    <label>起止日期 <input type="date" required name="start" class="input" aria-label="开始日期" value="${esc(d.start)}"></label>
    <span>至</span><input type="date" required name="end" class="input" aria-label="结束日期" value="${esc(d.end)}">
    <button class="btn sm" type="submit">查看</button>
  </form>`;
}
function scope(d){
  const {identity,duplicate,other,undated}=d.excluded;
  return `<details class="gr-scope">
    <summary><strong>范围内 ${d.total} 场，列出 ${d.rows.length} 场</strong>　本人不明 ${identity} · 重复稿 ${duplicate} · 其他 ${other}　<span>范围与算法</span></summary>
    <p>含首尾两天，最长 366 天。统计已导入或已纳入、有原稿的非临时访谈，归档除外。另有 ${undated} 场日期缺失或无效，未计入日期范围。</p>
    <p>仅对照能唯一识别本人标签的对话。编号只在当前范围内有效，同日并列。手选标签、身份冲突、无法还原多方对话的材料不作比较。同文改名或修改时间码不增加场次。说话人请对照原稿确认。</p>
    <p>同一标签连续发言合成一轮，未署名段落截断上下文。连续问号算一处，问号也可能来自转引。字数含标点，不能换算时长、打断或倾听质量。不同话题、参与人数、转写习惯都会影响比例。</p>
    <p>只在本机复盘自己的做法。自评由你记录，不进入员工资料、累计或模型。</p>
  </details>`;
}
function bar(row,i,d,k){
  const [n,base]=count(row,k);
  const same=d.rows[i-1]?.date===row.date||d.rows[i+1]?.date===row.date;
  const plan=row.held?"需核对":row.exercise===k?"已选此项":"";
  return `<button type="button" class="gr-bar" data-gr-row="${i}" tabindex="${i?-1:0}" aria-pressed="false" aria-controls="gr-reader">
    <span class="gr-label"><strong>${esc(row.title)}</strong>${plan?`<small>${plan}</small>`:""}
      <span>${esc(row.date)}${same?"　同日":""}</span></span>
    <span class="gr-track ${base?"":"gr-missing"}" aria-hidden="true">${base?`<i style="width:${100*n/base}%"></i>`:""}</span>
    <span class="gr-value"><b>${esc(rate(n,base))}</b><span>${base?`${n} / ${base} ${metrics[k].unit}`:"无样本"}</span></span>
  </button>`;
}
function timeline(d,k){
  const m=metrics[k],valid=d.rows.filter(r=>count(r,k)[1]).length;
  return `<header><h2>${m.title}</h2><b>${valid} / ${d.rows.length} 场有样本</b></header>
    <p>${m.ratio}</p>
    <div class="gr-scale"><span>日期从早到晚</span><span>0% <i>50%</i> 100%</span><span>比例与样本</span></div>
    <div class="gr-scroll" role="group" aria-label="按场次回看原话">
      ${d.rows.map((r,i)=>bar(r,i,d,k)).join("")}
    </div>
    <p>同日并列。虚线表示无样本，0% 表示有样本但计数为零。比例只用来选段，不表示好坏。</p>`;
}
function invitation(k){
  return `<div class="gr-invite"><span>从一句话开始</span>
    <h2>${lens[k].reflect}</h2><p>${lens[k].instruction}</p>
    <p>选左侧任一场，核对我和对方的原话，再试着重问一句。选中后会显示说话人和私人内容。</p></div>`;
}
function render(ctx,d){
  if(d.invalid)return '<div class="card pad">日期范围无效，请选择最多 366 天。<a href="#/growth">回到最近 90 天 →</a></div>';
  const k=angle(ctx.query.lens);
  return `<section class="growth">
    ${filters(d)}
    <div class="gr-lenses" role="group" aria-label="选一项练习">
      ${Object.entries(metrics).map(([id,m])=>`<button type="button" data-growth-lens="${id}" aria-pressed="${k===id}">
        ${lens[id].title}<small>${m.title}</small></button>`).join("")}
    </div>
    <div data-growth-cycle></div>
    <div data-gr-results>${scope(d)}
      ${d.rows.length?`<div class="gr-board">
        <section class="card gr-chart">${timeline(d,k)}</section>
        <section class="card" id="gr-reader" aria-label="原话和练习">${invitation(k)}</section>
      </div>`:`<section class="card pad"><h2>这段时间暂无可对照的访谈</h2>
        <p>调整日期，或去<a href="#/coach">管理复盘</a>核对场次和说话人。</p></section>`}
    </div>
  </section>`;
}

function status(row,d){
  if(row.held)return "旧练习或自评已暂停，需回原场核对。";
  if(!row.exercise)return "";
  const c=row.check;
  const result=c?`${esc(c.date)}${c.date>d.end||c.date<d.start?"（区间外）":""} 自评 · ${feedback[c.result]}`:"待自评";
  return `这场练习「${lens[row.exercise].title}」 · ${result}`;
}
function candidates(c,k){
  const all=[],hits=[];
  c.turns.forEach((t,i)=>{
    if(t.speaker!==c.speaker)return;
    all.push(i);
    if(k==="space"||t.marks&&(k==="one"||c.turns[i+1]?.speaker&&c.turns[i+2]?.speaker===c.speaker))hits.push(i);
  });
  return hits.length?hits:all;
}
function turn(c,i,label){
  const t=c.turns[i];
  if(!t?.speaker)return "";
  const position=t.timecode||"第 "+(t.index+1)+" 段";
  return `<div class="gr-turn ${t.speaker===c.speaker?"own":""}">
    <p><b>${label}</b> ${esc(t.speaker)}
      <a href="#/sessions/${encodeURIComponent(c.id)}?tab=transcript&amp;seg=${t.index}">${esc(position)} · 原稿 ↗</a></p>
    <blockquote>${esc(t.text)}</blockquote>
  </div>`;
}
function inspect(d,row,c,k,picks,pos){
  const index=picks[pos],after=c.turns[index+1],before=c.turns[index-1];
  const paired=after?.speaker&&after.speaker!==c.speaker;
  const later=paired&&c.turns[index+2]?.speaker===c.speaker;
  const note=status(row,d);
  const [n,base]=count(row,k);
  const caption=base?`${metrics[k].title} · ${n} / ${base} ${metrics[k].unit}`:
    `${metrics[k].empty}。下方仅回看我的发言。`;
  return `<div class="gr-read">
    <header><h2>${esc(row.title)}</h2><span>${esc(row.date)}</span><button class="btn sm" type="button" data-gr-close>收起原话</button></header>
    <p>${caption}</p>
    <div class="gr-step">
      <button type="button" class="btn sm" data-gr-step="-1" ${pos===0?"disabled":""}>上段</button>
      <select class="input" data-gr-turn aria-label="选择我的发言">
        ${picks.map((id,j)=>{
          const t=c.turns[id],value=k==="space"?t.chars+" 字":k==="one"?t.marks+" 处问号":c.turns[id+2]?.marks?"再有问号":"";
          return `<option value="${j}" ${j===pos?"selected":""}>${j+1} / ${picks.length}　${esc(t.timecode || "第 "+(id+1)+" 轮")}　${base?value:""}</option>`;
        }).join("")}
      </select>
      <button type="button" class="btn sm" data-gr-step="1" ${pos===picks.length-1?"disabled":""}>下段</button>
    </div>
    <div class="gr-context" tabindex="0" role="region" aria-label="相邻原话">
      ${before?.speaker?turn(c,index-1,"前一轮"):""}
      ${turn(c,index,"我")}
      ${paired?turn(c,index+1,"紧接着"):"<p>没有紧接着的署名发言。</p>"}
      ${later?turn(c,index+2,"我接着说"):""}
    </div>
    <p>仅按相邻轮次排列，长段节选前 420 字。相邻不一定是在回答同一个问题。</p>
    <div class="gr-try">
      <strong>${lens[k].reflect}</strong>
      <div><button class="btn sm primary" type="button" data-gr-try>重练这一句</button>
        <a href="${coach(row,k)}">到单场复盘 →</a>
        ${paired?`<a href="#/practice?${esc(new URLSearchParams({session:row.id,turn:c.turns[index].index,version:row.practiceVersion,space:d.workspaceId}))}">用这段做复测 →</a>`:""}
      </div>
      ${note?`<p>${note}</p>`:""}
    </div>
  </div>`;
}

function mount(ctx,main,d){
  if(d.invalid)return;
  const root=main.querySelector(".growth");
  const q=sel=>root.querySelector(sel);
  const form=q(".gr-dates"),reader=q("#gr-reader"),chart=q(".gr-chart"),results=q("[data-gr-results]");
  let k=angle(ctx.query.lens),i=-1,current,picks,pos,seq=0,request,dialog,stopped=false,waiting=false;
  const focused=()=>q("[data-gr-row='"+i+"']");
  function select(){
    chart?.querySelector("[data-gr-row][aria-pressed=true]")?.setAttribute("aria-pressed","false");
    focused()?.setAttribute("aria-pressed","true");
    if(focused())tabStop(focused());
  }
  function tabStop(el){
    chart.querySelector('[data-gr-row][tabindex="0"]')?.setAttribute("tabindex","-1");
    el.tabIndex=0;
  }
  const alive=()=>!stopped&&root.isConnected;
  const usable=()=>alive()&&!document.hidden&&!document.querySelector("[data-guide-stage]");
  function abort(){++seq;request?.abort();}
  function clear(){
    abort();
    const opener=focused();
    i=-1;current=null;select();
    if(reader)reader.innerHTML=invitation(k);
    opener?.focus({preventScroll:true});
  }
  function stop(){
    stopped=true;abort();
    if(dialog?.el.isConnected)dialog.close();
    results.innerHTML=`<div class="card pad" role="status">
      无法核对当前场次和资料版本，已暂停图表与原话。请先保留未保存的内容，再
      <button type="button" class="btn sm" data-action="route:reload">刷新核对</button>
    </div>`;
  }
  function redraw(){
    if(!current)return;
    reader.innerHTML=inspect(d,d.rows[i],current,k,picks,pos);
  }
  async function read(row,signal){
    const data=await api("/api/coach?"+new URLSearchParams({sessionId:row.id}),{signal});
    const c=data.current;
    if(!c?.ready || !c.practiceVersion || c.practiceVersion!==row.practiceVersion || c.id!==row.id ||
       !c.crossIdentity || c.preview || c.date!==row.date || state.workspaceId!==d.workspaceId)return null;
    if(row.exercise!==(c.plan?.exercise||null) ||
       ["id","date","result"].some(key=>row.check?.[key]!==c.plan?.check?.[key]))return null;
    return data;
  }
  async function choose(next){
    if(!usable()||!d.rows[next])return;
    abort();i=next;select();
    current=null;
    reader.innerHTML='<p class="pad" role="status">正在核对原稿…</p>';
    const id=seq;
    request=new AbortController();
    try{
      const data=await read(d.rows[i],request.signal);
      if(!alive()||id!==seq)return;
      if(!data)return stop();
      current=data.current;
      picks=candidates(current,k);pos=0;
      redraw();
    }catch{if(alive()&&id===seq)stop();}
  }
  function step(n,selector){
    if(!current||!Number.isInteger(n)||n<0||n>=picks.length)return;
    pos=n;redraw();
    const el=q(selector);
    (el?.disabled?q("[data-gr-turn]"):el)?.focus({preventScroll:true});
  }
  function switchLens(b){
    const next=b.dataset.growthLens;
    if(k===next||!Object.hasOwn(metrics,next))return;
    k=next;
    root.querySelectorAll("[data-growth-lens]").forEach(el=>el.setAttribute("aria-pressed",String(el===b)));
    if(!chart||stopped)return;
    chart.innerHTML=timeline(d,k);
    select();
    focused()?.scrollIntoView({block:"nearest"});
    if(current)choose(i);
    else if(i<0)reader.innerHTML=invitation(k);
  }
  form.onsubmit=e=>{
    e.preventDefault();
    const {start,end}=form.elements;
    const length=interval(start.value,end.value);
    if(!Number.isFinite(length)||length<0||length>=366*day){
      end.setCustomValidity("请选择先后有效、含首尾不超过 366 天的日期。");
      end.reportValidity();
      return;
    }
    ctx.navigate(href(k,start.value,end.value));
  };
  form.oninput=()=>form.elements.end.setCustomValidity("");
  root.addEventListener("click",async e=>{
    const b=e.target.closest("button");
    if(!b||b.disabled||!usable())return;
    const t=b.dataset;
    if(t.growthDays)ctx.navigate(href(k,daysAgo(d.today,+t.growthDays),d.today));
    else if(t.growthLens)switchLens(b);
    else if(t.grRow!=null)choose(+t.grRow);
    else if(t.grClose!=null)clear();
    else if(t.grStep)step(pos+(+t.grStep),"[data-gr-step='"+t.grStep+"']");
    else if(t.grTry!=null&&current){
      const row=d.rows[i];
      const id=seq;
      b.disabled=true;
      try{
        const data=await read(row);
        if(!usable()||id!==seq||!b.isConnected)return;
        if(!data)return stop();
        dialog=rehearse(data.current,picks[pos],async()=>{
          const updated=await read(row);
          if(!updated&&alive())stop();
          return updated;
        },b);
      }catch{if(alive()&&id===seq)stop();}
      finally{b.disabled=false;}
    }
  });
  reader?.addEventListener("change",e=>{
    if(e.target.hasAttribute("data-gr-turn"))step(Number(e.target.value),"[data-gr-turn]");
  });
  chart?.addEventListener("keydown",e=>{
    if(e.altKey||e.metaKey||e.ctrlKey||e.target.dataset.grRow==null)return;
    const index=Number(e.target.dataset.grRow);
    const next={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:d.rows.length-1}[e.key];
    if(!Number.isInteger(next))return;
    e.preventDefault();
    const row=q("[data-gr-row='"+next+"']");
    if(row){tabStop(row);row.focus();}
  });
  async function check(){
    if(!usable()||waiting)return;
    const id=seq;
    waiting=true;
    try{
      const snapshot=await get(url(d));
      if(!alive())return;
      if(snapshot.workspaceId!==d.workspaceId||snapshot.total!==d.total||
         JSON.stringify(snapshot.rows)!==JSON.stringify(d.rows)||
         JSON.stringify(snapshot.excluded)!==JSON.stringify(d.excluded))return stop();
    }catch{
      if(alive()&&id===seq)stop();
    }finally{waiting=false;}
  }
  window.addEventListener("focus",check);
  document.addEventListener("visibilitychange",check);
  ctx.onCleanup(()=>{
    stopped=true;abort();
    window.removeEventListener("focus",check);
    document.removeEventListener("visibilitychange",check);
    if(dialog?.el.isConnected)dialog.close();
  });
  mountCycle(ctx,root,d);
}
export const growthView={
  title:"看自己的变化",subtitle:"选一件想练的事，回到当时的原话",
  load,render,mount,skeleton:()=>'<div class="skeleton" style="height:280px"></div>'
};
