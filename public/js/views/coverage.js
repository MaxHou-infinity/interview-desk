import {get,post,esc,icon,busy,errMessage} from "../core.js";
import {mountTrial,trialView} from "../coverageTrial.js";
import {navigate} from "../router.js";

const titles={signed:"有本人署名",linked:"仅关联同场",identity:"归属待核",none:"未关联"};
const reason={number:"核对工号",owner:"核对姓名或逐场归属",source:"核对原文和时码",conflict:"同稿署名冲突"};
const hints={
  eligible:"试排范围含仅关联同场与未关联人员。约访前核实实际需要、意愿与是否已有安排。",
  signed:"原稿中有可定位的署名段，不能代表已说过某个观点。",
  linked:"同场名单里有这个人，原稿里还没找到能核对的本人署名。",
  identity:"同名、旧关联、标签或稿件有疑问，先回原场或待确认页核对。",
  none:"本期未关联正式访谈，也没有发现需核对的关联。"
};
const filters={all:"全部在册员工",eligible:"本组可访范围",...titles,gap:"本期未关联（含待核）",met:"已关联",again:"关联多场",repeat:"署名见于多份原稿"};
const endpoint=({days=90,group="team"}={})=>"/api/coverage?"+new URLSearchParams({days,group});
const fold=x=>String(x||"").normalize("NFKC").trim().toLowerCase();
function departments(groups) {
  return groups.map((g,i)=>`<button type="button" data-group="${i}" aria-pressed="false">
    <span>${esc(g.dept)}</span><b>${g.linked} / ${g.members.length} 人</b>
    <meter min="0" max="${g.members.length}" value="${g.linked}" aria-label="关联员工"></meter>
    <small>署名 ${g.voices.signed} 人　·　仅同场 ${g.voices.linked} 人　·　待核 ${g.voices.identity} 人</small>
  </button>`).join("");
}

function member(p,dept){
  const label=p.voice==="signed"?p.voiceCount+" 份署名原稿":titles[p.voice];
  const to=encodeURIComponent;
  const duplicate=p.voiceSessions-p.voiceCount;
  return `<div class="coverage-person" data-voice="${p.voice}">
    <div><strong>${esc(p.name)}</strong> <small>${esc(p.number||"工号未登记")}${p.shared?" · 同名":""}</small>
      <small class="cv-detail">${dept?esc(dept)+" · ":""}${p.last?`<a href="#/sessions/${to(p.last.id)}">关联 ${p.count} 场 · 最近 ${p.last.date}</a>`:"本期未关联"}</small>
    </div>
    <div><span class="cv-status">${label}</span>
      ${p.checks.length?`<small class="cv-detail">${esc(p.checks.map(k=>reason[k]).join(" · "))}</small>`:""}
      ${p.point?`<small class="cv-detail">最近 ${p.point.date}${duplicate?" · 合并 "+duplicate+" 份同稿":""}${p.pending?" · 另有待核":""}</small>`:""}
    </div>
    <div class="cv-actions">
      ${p.point?`<button type="button" class="btn xs" data-cv-point="${esc(p.id)}" aria-label="回看 ${esc(p.name)} 的最近署名段">看署名段</button>`:""}
      ${p.checks.includes("owner")?'<a href="#/pending">核对归属</a>':p.checks.includes("number")?'<a href="#/roster">查名册</a>':""}
      ${p.last?`<a href="#/brief/${to(p.id)}?person=1">复访简报 ${icon("chevronRight",13)}</a>`:
        `<a href="#/prepare">准备提纲 ${icon("chevronRight",13)}</a>`}
    </div>
  </div>`;
}

export const coverageView={
  title:"访谈覆盖",subtitle:"先分清谁在场、谁在原稿中有署名，再决定找谁补访",
  load:({query:q})=>get(endpoint(q)),
  render(ctx,d){
    if(!d.total)return `<section class="card pad"><h2>还没有可用的当前名册</h2><p>导入名册后，可按部门查看哪些员工在本期关联过正式访谈。</p><a class="btn" href="#/roster">查看花名册</a> <a class="btn" href="#/studies">回到专题</a></section>`;
    if(!d.voices)return '<section class="card pad">请重启本机服务后再核对原稿署名。</section>';
    return `<section class="coverage stack">
      <div class="row between"><a href="#/studies">← 跨场研究</a><div class="row"><button type="button" class="btn sm primary" data-plan-open aria-expanded="false" aria-controls="cv-plan">试排下一轮</button><a class="btn sm" href="#/sampling">按研究问题安排访谈</a></div></div>
      <header class="study-intro"><div><h2>还有哪些视角没听到？</h2>
        <p>${d.start} 至 ${d.end}，${d.sessions} 场访谈关联到当前名册中的 <strong>${d.linked} / ${d.total} 人</strong>。</p></div>
        <div class="study-flex"><select class="input" name="group" aria-label="统计层级"><option value="team">按团队</option><option value="department" ${d.group==="department"?"selected":""}>按一级部门</option></select>
        <select class="input" name="days" aria-label="统计时间">${[30,90,180,365].map(n=>`<option value="${n}" ${d.days===n?"selected":""}>最近 ${n} 天</option>`).join("")}</select></div></header>
      ${trialView()}
      <div class="card cv-summary">
        <div class="cv-filters">${Object.entries(titles).map(([key,text])=>`<button type="button" data-cv-filter="${key}" aria-pressed="false">
          <strong>${d.voices[key]}</strong><span>${text} ${icon("chevronRight",13)}</span>
        </button>`).join("")}</div>
        <p>在册人员每人只列一组。署名表示原稿有对应文字，不说明回应了什么、本人意见是否有代表性。</p>
      </div>
      <div class="card coverage-body">
        <div class="coverage-depts"><h3>关联人数 / 在册人数</h3><div data-departments></div></div>
        <section class="coverage-detail">
          <h3 data-dept></h3>
          <div class="study-flex"><select class="input" name="scope" aria-label="筛选关联情况">
            ${Object.entries(filters).map(([value,label])=>`<option value="${value}">${label}</option>`).join("")}
          </select><input class="input" type="search" placeholder="找姓名或工号" aria-label="找姓名或工号"><small data-total aria-live="polite"></small></div>
          <p class="cv-hint" data-cv-hint></p>
          <div class="banner warn" hidden data-cv-stale><span role="alert"></span><button type="button" class="btn sm" data-action="route:reload">刷新</button></div>
          <div data-members></div>
        </section>
      </div>
      <details class="card pad"><summary>哪些记录计入了覆盖？</summary>
        <p>关联按当前名册中的人员编号去重，排除访谈者本人。只计期间内未归档、已纳入的正式场次。多部门访谈在全局只计一场。按当前部门回看，无法还原此前的人员变动。</p>
        <p>署名还需本场关联、唯一有效工号和带文字的可定位段落。仅有同场名单、弃用旧别名、无署名或只见标点均不算。姓名不唯一时须凭本场手工认领。即使已有可回看的署名，也可能另有待核部分。</p>
        <p>同一员工在正文相同的多份原稿中只计一份，忽略标签、时码、空白和稿头。核对时也查看期间外的正式同稿；同一处署名冲突的段落不计。不同原稿仍可能来自同一件事。</p>
        <p>本期有 ${d.unlinked} 场未匹配到在册员工，${d.ambiguous} 条同名关联未计入。另有 ${d.undated} 场正式记录缺少有效日期。<a href="#/pending">核对人员</a> · <a href="#/roster">检查名册</a></p>
      </details>
    </section>`;
  },
  mount(ctx,root,d){
    if(!d.total||!d.voices)return;
    const q=selector=>root.querySelector(selector);
    const scope=q("[name=scope]"),search=q("input[type=search]"),members=q("[data-members]");
    const change=()=>navigate("/coverage?"+new URLSearchParams({days:q("[name=days]").value,group:q("[name=group]").value,...(q("[data-plan]").hidden?{}:{plan:"1"})}));
    q("[name=days]").onchange=q("[name=group]").onchange=change;
    const people=new Map(),dept=new Map();
    for(const g of d.groups)for(const p of g.members){people.set(p.id,p);dept.set(p.id,g.dept);}
    const groups=[{dept:"全部部门",members:[...people.values()],linked:d.linked,voices:d.voices},...d.groups];
    q("[data-departments]").innerHTML=departments(groups);
    const buttons=[...root.querySelectorAll("[data-group]")],quick=[...root.querySelectorAll("[data-cv-filter]")];
    let selected=0,limit=40,serial=0;
    function render(){
      serial++;
      const g=groups[selected],word=fold(search.value),filter=scope.value;
      const rows=g.members.filter(p=>(!word||fold(p.name+" "+(p.number||"")).includes(word))&&
        (p.voice===filter||({all:true,eligible:p.voice==="linked"||p.voice==="none",gap:p.count===0,met:p.count>0,again:p.count>1,repeat:p.voiceCount>1})[filter]));
      for(const btn of quick)btn.setAttribute("aria-pressed",String(!selected&&filter===btn.dataset.cvFilter));
      buttons.forEach((btn,i)=>btn.setAttribute("aria-pressed",String(i===selected)));
      q("[data-dept]").textContent=g.dept;
      q("[data-total]").textContent=rows.length+" 人";
      q("[data-cv-hint]").textContent=hints[filter]||"准备补访时，先看「仅关联同场」。没有找到署名不代表没有沟通过。";
      members.innerHTML=rows.slice(0,limit).map(p=>member(p,selected?null:dept.get(p.id))).join("")||"<p>没有符合条件的员工。可以切到全部在册员工，或换一段时间。</p>";
      if(rows.length>limit){
        const b=document.createElement("button");b.className="btn sm";b.textContent="再看 40 人";
        b.onclick=()=>{limit+=40;render();};members.append(b);
      }
    }
    const refresh=()=>{limit=40;render();};
    search.oninput=scope.onchange=refresh;
    for(const b of buttons)b.onclick=()=>{selected=Number(b.dataset.group);search.value="";refresh();};
    for(const b of quick)b.onclick=()=>{
      selected=0;scope.value=b.dataset.cvFilter===scope.value&&b.getAttribute("aria-pressed")==="true"?"all":b.dataset.cvFilter;
      search.value="";refresh();
    };
    members.onclick=async e=>{
      const button=e.target.closest("[data-cv-point]");
      if(!button||button.disabled)return;
      const p=people.get(button.dataset.cvPoint);
      if(!p?.point)return;
      const token=++serial,restore=busy(button,"核对中…");
      try{
        const {href}=await post("/api/coverage/source",{days:d.days,group:d.group,workspaceId:d.workspaceId,personId:p.id,stamp:p.point.stamp});
        if(token===serial&&button.isConnected&&href)navigate(href);
      }catch(err){
        if(token!==serial||!button.isConnected)return;
        const panel=q("[data-cv-stale]");
        panel.hidden=false;panel.querySelector("span").textContent=errMessage(err);
      }finally{restore();}
    };
    const start=ctx.query.plan==="1";
    const hide=flag=>{q(".cv-summary").hidden=flag;q(".coverage-body").hidden=flag;};
    mountTrial(root,d.groups,{
      start,
      open(){serial++;search.value="";members.replaceChildren();hide(true);},
      close(){hide(false);refresh();},
      pick(i){
        selected=i+1;scope.value="eligible";refresh();
        search.focus({preventScroll:true});
        q(".coverage-body").scrollIntoView({block:"nearest"});
      }
    });
    if(!start)render();
  }
};
