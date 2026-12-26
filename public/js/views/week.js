import {esc,post,icon,errMessage} from "../core.js";
import {sheetHref} from "../sheet.js";
import {perspectives} from "../perspectives.js";

const roles=new Map(perspectives.map(([id,title])=>[id,title]));
const names={agreement:"业务约定",growth:"练习回看",sample:"补访",study:"专题回看",measure:"业务观察",feedback:"反馈",promise:"当场承诺",action:"行动"};
const actionLabels={agreement:"打开约定",growth:"回看变化",sample:"查看取样",study:"回看专题",measure:"打开观察卡",feedback:"处理反馈",promise:"跟进",action:"跟进"};
const groups=[["all","全部"],["contact","沟通"],["work","落实"],["learn","回看"]];
const groupOf={agreement:"work",growth:"learn",sample:"contact",feedback:"contact",action:"work",promise:"work",study:"learn",measure:"learn"};
const add=(ymd,i)=>{
  const d=new Date(ymd+"T12:00:00Z");
  d.setUTCDate(d.getUTCDate()+i);
  return d.toISOString().slice(0,10);
};
const short=day=>day?.slice(5).replace("-","/")||"未定";
const kindName=x=>names[x.kind];
function hint(x){
  if(x.paused)return "安排已暂停，先核对关联来源";
  if(x.kind==="agreement")return x.waiting?"核对再议条件":"回看进度和交付";
  if(x.kind==="growth")return "回看自己选定的管理动作";
  if(x.kind==="feedback")return x.ask?"先约定沟通范围":x.stage==="waiting"?"已反馈，等对方回应":"向对方说明进展";
  if(x.kind==="sample")return roles.get(x.role)+(x.assigned?"":" · 待选人");
  if(x.kind==="measure")return x.recorded?"核对读数与代价":"观察期结束，核对台账";
  if(x.kind==="study")return "对照试行计划和实际结果";
  if(x.responsibility==="self")return "我负责 · 核对履行结果";
  if(x.responsibility==="assigned")return "已有负责人 · 核对进展";
  return "先核对负责人和下一步";
}
function destination(x){
  const id=encodeURIComponent(x.id);
  if(x.kind==="agreement")return "#/agreements/"+id;
  if(x.kind==="growth")return "#/growth";
  if(x.kind==="feedback")return "#/feedback/"+id;
  if(x.kind==="study")return "#/studies/"+id;
  if(x.kind==="sample")return "#/sampling?study="+encodeURIComponent(x.studyId);
  if(x.kind==="measure")return "#/measures?study="+encodeURIComponent(x.studyId)+"&card="+id;
  return "#/followups?focus="+id;
}
export const weekView={
  title:"我的一周",subtitle:"核对到期安排，选出今天先做的事",
  load:()=>post("/api/week"),
  skeleton:()=>'<div class="skeleton" style="height:240px"></div>',
  render:()=>'<div class="week-plan"></div>',
  mount(ctx,root,data){mount(ctx,root.querySelector(".week-plan"),data);}
};

function mount(ctx,root,data){
  const {today,week,workspaceId}=data;
  const storage="week.focus."+workspaceId;
  const viewKey="week.view."+workspaceId;
  const byKey=new Map(data.rows.map(r=>[r.key,r]));
  let pins=[],offset=0,filter="all",tab="week",limit=25,banner="",serial=0,cleanup=false,hidden=false;
  try{
    const state=JSON.parse(sessionStorage.getItem(storage));
    if(state?.day===today&&Array.isArray(state.pins)){
      pins=[...new Set(state.pins)].filter(k=>byKey.has(k)&&!byKey.get(k).paused).slice(0,3);
      if(state.pins.length>pins.length)banner="安排有变化，已移出不再匹配的优先项。请核对最新记录。";
    }
  }catch{}
  try{
    const prior=JSON.parse(sessionStorage.getItem(viewKey));
    if(prior?.day===today&&Number.isInteger(prior.offset)&&Math.abs(prior.offset)<=520){
      offset=prior.offset;
      if(["week","late","next","blank","paused",...(pins.length?["picks"]:[])].includes(prior.tab)||
        Array.from({length:7},(_,i)=>add(week.start,offset*7+i)).includes(prior.tab))tab=prior.tab;
      if(groups.some(([k])=>k===prior.group))filter=prior.group;
    }
  }catch{}
  function save(){
    try{sessionStorage.setItem(storage,JSON.stringify({day:today,pins}));}
    catch{banner="当前窗口无法暂存选择，离开后需要重选。";}
  }
  function pin(x,compact){
    if(x.paused)return "";
    const active=pins.includes(x.key);
    return `<button type="button" class="wk-pick" aria-pressed="${active}" data-pick="${x.key}"
      aria-label="${active?"移出":"加入"}今日优先 · ${kindName(x)} · ${short(x.due)}" ${!active&&pins.length>=3?"disabled":""}>
      ${compact?"移出":active?"已选 "+(pins.indexOf(x.key)+1):"优先"}</button>`;
  }
  function item(x){
    const past=x.due&&x.due<today&&!x.paused;
    const when=x.paused?"待核":x.due===today?"今天":x.due&&x.due.slice(0,4)!==today.slice(0,4)?x.due:short(x.due);
    return `<article class="wk-item" data-kind="${x.kind}" data-key="${x.key}" data-ui-anchor="${x.key}">
      <div class="wk-row">
        <time title="${esc(x.due||"未定")} " class="${past?"past":x.due===today?"now":""}">${when}</time>
        <div class="wk-text"><strong>${kindName(x)}</strong><span>${esc(hint(x))}</span></div>
        <div class="wk-actions">
          ${pin(x,false)}
          ${!x.paused?`<button type="button" class="btn xs ghost" data-peek="${x.key}" aria-expanded="false">看摘要</button>`:""}
          ${!x.paused&&x.kind==="sample"?`<a class="btn xs" data-prepare href="${esc(sheetHref({...x,workspaceId}))}">准备面谈</a>`:""}
          <a class="btn xs ghost" href="${esc(destination(x))}">${x.paused?"核对来源":actionLabels[x.kind]} ${icon("chevronRight",13)}</a>
        </div>
      </div>
      <div class="wk-detail" aria-live="polite" hidden></div>
    </article>`;
  }
  function selection(){
    return `<aside class="card wk-focus"><div class="row between"><h2>今天先做</h2><b>${pins.length} / 3</b></div>
      <p>选择接下来要办的三件事。原期限不变。</p>
      ${pins.map((key,i)=>{
        const r=byKey.get(key);
        return `<div class="wk-mini"><span>${i+1}</span><a href="${esc(destination(r))}">${kindName(r)} · ${short(r.due)}
          <small>${esc(hint(r))}</small></a>${pin(r,true)}</div>`;
      }).join("")}
      ${pins.length?'<button class="btn sm" data-list="picks">集中查看优先项</button>':'<div class="wk-place">点击事项旁的「优先」</div>'}
      <small>只在当前标签页暂存选择，当天有效。完成、暂停或发生变更的事项会在刷新后移出。</small>
    </aside>`;
  }
  function paint(focus){
    serial++;
    try{sessionStorage.setItem(viewKey,JSON.stringify({day:today,offset,tab,group:filter}));}catch{}
    const start=add(week.start,offset*7),end=add(start,6);
    const active=data.rows.filter(r=>!r.paused);
    const sets={
      week:active.filter(r=>r.due>=start&&r.due<=end),
      late:active.filter(r=>r.due&&r.due<today),
      next:active.filter(r=>r.due>today),
      blank:active.filter(r=>!r.due),
      paused:data.rows.filter(r=>r.paused),
      picks:pins.map(k=>byKey.get(k))
    };
    const days=Array.from({length:7},(_,i)=>add(start,i));
    const dayRows=days.map(d=>sets.week.filter(r=>r.due===d));
    const max=Math.max(1,...dayRows.map(items=>items.length));
    const tabs={week:"整周",late:"已过日期",next:"以后",blank:"日期未定",paused:"待核来源",picks:"今天先做"};
    const pool=sets[tab]||sets.week.filter(r=>r.due===tab);
    const shown=pool.filter(r=>filter==="all"||groupOf[r.kind]===filter);
    const title=tabs[tab]||short(tab)+" 周"+"一二三四五六日"[days.indexOf(tab)];
    root.innerHTML=`<div class="wk-controls">
        <div class="row"><a class="desk-link" href="#/today">返回今日</a><span>·</span><b>${start.replaceAll("-","/")} — ${end.replaceAll("-","/")}</b></div>
        <div class="row"><button class="btn sm" data-shift="-1" ${offset<=-520?"disabled":""}>上一周</button><button class="btn sm" data-shift="0">本周</button><button class="btn sm" data-shift="1" ${offset>=520?"disabled":""}>下一周</button>
        <button class="btn sm" data-update>刷新</button></div></div>
      <div class="wk-days">${days.map((day,i)=>`<button type="button" data-list="${day}" class="${day===today?"current":""}" aria-pressed="${tab===day}">
        <span>周${"一二三四五六日"[i]} <time>${day===today?"今天":short(day)}</time></span>
        <b>${dayRows[i].length}<small> 项</small></b>
        <span class="wk-bar">${groups.slice(1).map(([k])=>{
          const n=dayRows[i].filter(r=>groupOf[r.kind]===k).length;
          return `<i class="${k}" style="width:${n*100/max}%"></i>`;
        }).join("")}</span></button>`).join("")}</div>
      <div class="wk-body"><section class="card wk-work">
        <div class="wk-nav">${Object.entries(tabs).filter(([k])=>k!=="picks"||pins.length).map(([k,t])=>`<button type="button" data-list="${k}" aria-pressed="${tab===k}">${t} <span>${sets[k].length}</span></button>`).join("")}</div>
        <div class="wk-filter"><h2>${title} <span>${shown.length} 项</span></h2>
          <div>${groups.map(([k,t])=>`<button type="button" data-group="${k}" aria-pressed="${filter===k}"><i class="${k}"></i>${t}</button>`).join("")}</div>
        </div>
        <div class="wk-alert" role="status" ${banner?"":"hidden"}>${esc(banner)}</div>
        ${shown.slice(0,limit).map(item).join("")||`<div class="wk-empty">${pool.length?"这一组没有安排，试试「全部」。":tab==="paused"?"暂无需要重新核对来源的安排。":"这里没有未完成的安排。"}</div>`}
        ${shown.length>limit?`<button class="btn sm" data-more>再看 ${Math.min(25,shown.length-limit)} 项</button>`:""}
      </section>
      <div class="wk-side">${selection()}
        <div class="card wk-notes"><h3>日期怎么看</h3>
          <p>周历只看所选周的未完成安排。其他分组跨周显示，会与周历重叠。业务观察按观察期末日提示。</p>
          <p>反馈和行动分别记录。仅已核实并纳入的行动或承诺进入这里。默认隐藏摘要，打开原记录会显示详细资料。</p>
        </div>
      </div></div>`;
    if(focus)root.querySelector(focus)?.focus({preventScroll:true});
  }
  function conceal(){
    serial++;
    for(const e of root.querySelectorAll(".wk-detail:not([hidden])")){e.hidden=true;e.textContent="";}
    for(const b of root.querySelectorAll("[data-peek][aria-expanded=true]")){
      b.setAttribute("aria-expanded","false");b.textContent="看摘要";
    }
  }
  async function reveal(b){
    const expanded=b.getAttribute("aria-expanded")==="true";
    conceal();
    if(expanded)return;
    const receipt=serial,key=b.dataset.peek,panel=b.closest(".wk-item").querySelector(".wk-detail");
    panel.hidden=false;panel.textContent="正在核对…";
    b.setAttribute("aria-expanded","true");b.textContent="收起";
    const active=()=>!cleanup&&receipt===serial&&root.isConnected&&b.isConnected&&!document.hidden;
    try{
      const {detail}=await post("/api/week",{workspaceId,peek:key});
      if(!active())return;
      panel.textContent=detail?.key===key?"私人摘要 · "+detail.text:"安排已变化，请刷新。";
    }catch(err){if(active())panel.textContent=errMessage(err);}
  }
  root.addEventListener("click",e=>{
    const b=e.target.closest("button");
    if(!b||b.disabled)return;
    const {list,shift,group,pick,peek}=b.dataset;
    if(peek)return reveal(b);
    if(b.hasAttribute("data-update"))return ctx.reload();
    if(pick){
      if(pins.includes(pick))pins=pins.filter(k=>k!==pick);
      else if(pins.length<3&&byKey.get(pick)&&!byKey.get(pick).paused)pins.push(pick);
      if(!pins.length&&tab==="picks")tab="week";
      banner="";save();paint(`.wk-item [data-pick="${pick}"]`);return;
    }
    if(b.hasAttribute("data-more")){
      limit+=25;paint("[data-more]");return;
    }
    limit=25;
    if(shift!==undefined){offset=shift==="0"?0:offset+Number(shift);tab="week";filter="all";paint(`[data-shift="${shift}"]`);}
    if(list){tab=list===tab&&!["week","late","next","blank","paused","picks"].includes(list)?"week":list;filter="all";paint(`[data-list="${list}"]`);}
    if(group){filter=group;paint(`[data-group="${group}"]`);}
  });
  const key=e=>{if(e.key==="Escape")conceal();};
  const changed=()=>{
    conceal();
    if(document.hidden)hidden=true;
    else if(hidden&&!cleanup){hidden=false;ctx.reload();}
  };
  document.addEventListener("visibilitychange",changed);
  window.addEventListener("blur",conceal);
  window.addEventListener("keydown",key);
  ctx.onCleanup(()=>{
    cleanup=true;conceal();
    document.removeEventListener("visibilitychange",changed);
    window.removeEventListener("blur",conceal);
    window.removeEventListener("keydown",key);
  });

  const rollover=window.setInterval(()=>{
    const now=new Date(),pad=n=>String(n).padStart(2,"0");
    if(today!==[now.getFullYear(),pad(now.getMonth()+1),pad(now.getDate())].join("-")){
      conceal();ctx.reload();
    }
  },60000);
  ctx.onCleanup(()=>clearInterval(rollover));
  save();paint();
}
