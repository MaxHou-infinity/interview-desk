import {esc,icon} from "../core.js";
import {labScenes} from "./lab-scenes.js";
import {workPaths,firstLooks,voices,periods,comparePeriods,moves} from "./start-paths.js";

const tools={
  prepare:"访谈提纲",notebooks:"面谈手记",sessions:"访谈记录",feedback:"反馈记录",studies:"跨场研究",
  handoffs:"一单一交接",hypotheses:"两种解释",measures:"业务观察",brief:"员工简报",echo:"复述与纠偏",
  sampling:"访谈取样",rounds:"同题走访",compare:"跨场对照",conflicts:"冲突核对",agreements:"业务约定",
  week:"我的一周",coach:"管理复盘",lab:"难谈的那句话",growth:"看自己的变化",practice:"练习复测"
};
const mapLink=path=>"#/start?path="+path;
const caseLink="#/start?case=handover";
const arrow=icon("chevronRight",16);
const inCase=ctx=>ctx.query.case==="handover";
function map(path){
  const current=workPaths.find(p=>p.id===path)||workPaths[0];
  const play=labScenes.find(s=>s.id===current.lab);
  const caseButton=`<a class="ws-hint" href="${caseLink}">退单翻倍，该培训吗？ ${arrow}</a>`;
  return `<div class="ws-map">
    <nav aria-label="选择要做的事"><div><h3>现在想解决什么？</h3>
      ${workPaths.map(p=>`<a href="${mapLink(p.id)}" ${p===current?'aria-current="page"':""}>${icon(p.icon,17)} ${esc(p.name)}</a>`).join("")}</div>
      <div><h3>用虚构情境练习</h3>
        <a href="${caseLink}">${icon("scale",17)} 业务案例推演</a>
        <a href="#/capacity">${icon("overview",17)} 算一笔业务账</a>
        <a href="#/lab">${icon("message",17)} 难谈的那句话</a>
      </div>
    </nav>
    <article><header class="ws-lead"><h2>${esc(current.title)}</h2>
      <small>可以这样开口</small><blockquote>${esc(current.lead)}</blockquote>
    </header>
    <div class="card ws-way">
      ${current.steps.map(([to,label,tip],i)=>`<a href="#/${to}">
        <span>${i+1}</span><span><strong>${esc(label)}</strong><small>${esc(tip)}</small></span>
        <b>${esc(tools[to])} ${arrow}</b></a>`).join("")}
    </div>
    <footer><p>${esc(current.avoid)}</p>${play?`<a class="ws-hint" href="#/lab?scene=${play.id}">练一句 · ${esc(play.title)} ${arrow}</a>`:caseButton}</footer></article>
  </div>`;
}

export const startView={
  title:ctx=>inCase(ctx)?"业务案例推演":"工作地图",
  subtitle:ctx=>inCase(ctx)?"虚构案例 · 选择只在当前页面有效":"选一条路线，可从任一步开始",
  render:ctx=>inCase(ctx)?'<div class="ws-case"></div>':map(ctx.query.path),
  mount(ctx,root){if(inCase(ctx))mountCase(root.querySelector(".ws-case"));}
};

const stages=["听清需求","换个位置","核对口径","带回决定"];
const choice=(list,current)=>`<div class="ws-options">${list.map(p=>`<button type="button" data-choice="${p.id}" aria-pressed="${current===p}">${esc(p.title)}</button>`).join("")}</div>`;
const prompt=(caption,body)=>`<div class="ws-prompt"><small>${caption}</small><blockquote>${esc(body)}</blockquote></div>`;
function opening(look){
  return `<h2>退单翻倍，该培训吗？</h2>
    ${prompt("周一早会 · 交付负责人","夜班上个月退单翻倍了。周五安排一次培训吧，别再让白班帮他们收拾。")}
    <p>离下一场会还有十分钟。你想先做什么？</p>
    ${choice(firstLooks,look)}
    <div aria-live="polite">${look?`<div class="ws-reading"><h3>这一步能看到什么</h3><p>${esc(look.text)}</p>
      <p>下一问　<strong>${esc(look.try)}</strong></p></div>`:""}</div>`;
}
function interview(heard){
  return `<h2>把同一笔订单的两端接起来</h2>
    <p>先选你想听的人。两端都听过后，再看另一笔走得通的订单。这里的口述只说明各自怎么讲。</p>
    <div class="ws-voices">${voices.map(({id,who,at,line,check},index)=>{
      const done=heard.includes(id);
      const locked=index===2&&heard.length<2;
      return `<div class="ws-voice${done?" read":""}">
        <button data-voice="${id}" type="button" ${locked?"disabled":""} aria-expanded="${done}" aria-controls="voice-${id}">
          <small>${esc(at)} · ${done?"第 "+(heard.indexOf(id)+1)+" 位":locked?"先看 27 号单":"打开口述"}</small>
          <b>${esc(who)} ${done?icon("check"):arrow}</b></button>
        <div id="voice-${id}" ${done?"":"hidden"}>${done?`<blockquote>“${esc(line)}”</blockquote><p>${esc(check)}</p>`:""}</div></div>`;
    }).join("")}</div>
    <p role="status">${heard.length<3?"已听 "+heard.length+" / 3 位。":"接下来还要查记录。转述时，去掉能让人猜出当事人的订单细节和私下顾虑。"}</p>`;
}
const comparisons=[
  {id:"count",title:"先看退单负担",read:"团队确实要多处理退单。再问问本期处理了多少单，才能判断每单被退回的可能性怎么变。"},
  {id:"rate",title:"先看退单率",read:"看比例能发现业务量的变化。再问问多花了多少工时，才能理解负责人为什么着急。"},
  {id:"mix",title:"先看订单难度",read:"两期临时变更的占比还没拿到。即使知道总体比例，也不能说同一类订单处理得更好或更差。"}
];
function records(frame){
  const numbers=comparePeriods(periods);
  return `<h2>“翻倍”指的是哪一个数？</h2>
    <p>模拟台账只含这条线路的夜班。两期各四周，每笔订单只计一次退回。你准备先向负责人解释什么？</p>
    <div class="ws-ledger"><table><thead><tr><th>观察期</th><th>退回订单</th><th>处理总量</th><th>返工工时</th><th>退单率</th></tr></thead>
      <tbody>${periods.map((r,i)=>`<tr><th>${r.label}</th><td>${r.returned} 单</td><td>${r.total} 单</td><td>${r.hours} 小时</td><td>${frame?[numbers.before,numbers.after][i]+"%":"待比较"}</td></tr>`).join("")}</tbody>
    </table></div>
    ${choice(comparisons,frame)}
    <div aria-live="polite">${frame?`<div class="ws-reading"><h3>多了 ${numbers.more} 笔退单和 ${numbers.hours} 个返工工时，退单率下降 ${Math.abs(numbers.delta)} 个百分点</h3>
      <p>${esc(frame.read)}</p>
      <p>没有白班对照，也没有分原因统计。不能据此判断夜班能力或把八笔退单都归到地址变更。</p></div>`:""}</div>`;
}
function recommendation(move,asked){
  const stats=comparePeriods(periods);
  return `<h2>周五前，你希望负责人先同意哪件事？</h2>
    <p>先选一个做得到的小动作。切换选项，对照会多知道什么，会承担什么代价。</p>
    ${choice(moves,move)}
    <div aria-live="polite">${move?`<div class="ws-reading ws-return">
      <h3>向负责人说 · 30 秒练习</h3>
      <p>这条线路四周退单从 ${periods[0].returned} 笔增到 ${periods[1].returned} 笔，多花了 ${stats.hours} 个返工工时。同期处理量增加，退单率从 ${stats.before}% 降到 ${stats.after}%。</p>
      <p>交接时怎么传递临时变更，值得查一查。目前还不能说是培训不到位。我建议${esc(move.proposal)}</p>
      <p><strong>要留意</strong>　${esc(move.risk)}</p>
    </div><div class="ws-return-ask"><h3>回到当事人身边</h3><p>先前你想问“${esc(asked.try)}”</p><p>再追问一句“${esc(move.ask)}”</p></div>`:""}</div>`;
}

function mountCase(host){
  let step=0,look,frame,move;
  const heard=[];
  function paint(focus){
    const ready=[!!look,heard.length===voices.length,!!frame,!!move][step];
    const last=step===stages.length-1;
    const body=[()=>opening(look),()=>interview(heard),()=>records(frame),()=>recommendation(move,look)][step]();
    host.innerHTML=`<header><a href="${mapLink("business")}">← 工作地图</a>
      <ol aria-label="推演进度">${stages.map((name,i)=>`<li ${i===step?'aria-current="step"':""}>${i+1}　${name}</li>`).join("")}</ol>
      <button type="button" class="btn sm ghost" data-reset>从头来过</button></header>
      <article class="card">${body}
      <footer><span class="help">虚构示范 · 不读取访谈，不保存选择</span>
        <div class="row">${last&&move?'<a class="btn" href="#/capacity?case=handover" data-go-case>算这笔返工账</a>':""}${step?'<button class="btn" data-prev>上一步</button>':""}
        ${last?(move?`<a class="btn primary" data-go-tool href="#/${move.href}">去工作台 · ${esc(move.tool)} ${arrow}</a>`:""):
          `<button class="btn primary" data-next ${ready?"":"disabled"}>${stages[step+1]} ${arrow}</button>`}</div>
      </footer></article>`;
    const heading=host.querySelector("h2");
    heading.tabIndex=-1;
    if(focus==="step"){
      heading.focus({preventScroll:true});
      host.scrollIntoView({block:"nearest"});
    }else if(focus)host.querySelector(focus)?.focus({preventScroll:true});
  }
  host.addEventListener("click",event=>{
    const el=event.target.closest("button");
    if(!el||!host.contains(el)||el.disabled)return;
    const {choice:id,voice}=el.dataset;
    if(id){
      if(step===0)look=firstLooks.find(x=>x.id===id);
      if(step===2)frame=comparisons.find(x=>x.id===id);
      if(step===3)move=moves.find(x=>x.id===id);
      paint('[data-choice="'+id+'"]');
    }else if(voice&&step===1&&!heard.includes(voice)){
      heard.push(voice);
      paint('[data-voice="'+voice+'"]');
    }else if(el.hasAttribute("data-prev")&&step){step--;paint("step");}
    else if(el.hasAttribute("data-next")&&step<3){step++;paint("step");}
    else if(el.hasAttribute("data-reset")){
      heard.length=0;look=frame=move=null;step=0;paint("step");
    }
  });
  paint();
}
