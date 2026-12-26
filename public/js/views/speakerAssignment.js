import {state,post,esc,openModal,errMessage,busy,toastOk,toastErr} from "../core.js";

const titles={assign:"核对说话人归属",defer:"暂缓这条待办",dismiss:"忽略这条待办",
  same_person:"核对这组写法的原场标签",not_same:"排除这组同一人提示",merge:"检查空档案合并"};
const checks={links:"场次关联",aliases:"已有别名",references:"资料引用",pending:"待确认项",conflicts:"身份冲突"};
const hidden=()=>document.hidden||document.body.classList.contains("pc-covered");
const same=(a,b,keys)=>a&&b&&keys.every(k=>a[k]===b[k]);
const samePerson=(a,b)=>same(a,b,["id","name","employee_id","dept_l1","dept_l2"]);
const sameSource=(a,b)=>same(a,b,["id","label","date","title","analysisId","analysisVersion","rawLabel","segment","timecode","snippet","count","blocked","reason"]);
const sourceOK=s=>!!(s?.id&&!s.blocked&&s.analysisId&&s.analysisVersion&&s.rawLabel&&
  Number.isInteger(s.segment)&&s.segment>=0&&s.snippet?.trim());
const label=p=>[p.name,p.employee_id,p.dept_l1,p.dept_l2].filter(Boolean).join(" · ");
const when=s=>[s.date||"未记日期",s.analysisVersion?"分析稿第 "+s.analysisVersion+" 版":"没有当前分析稿"].join(" · ");
const message="原场、标签、名册或这项待办已变化。请关闭窗口，刷新后重新核对。";

function sourceCard(row,active,canPick){
  const current=row.id===active?.id&&row.label===active.label,valid=sourceOK(row),path="#/sessions/"+encodeURIComponent(row.id);
  return `<section class="as-source ${current?"chosen":""}">
    <div class="as-line"><strong>${esc([row.title||"未命名访谈",row.label].filter(Boolean).join(" · "))}</strong>
      ${canPick&&valid?`<button class="btn xs" data-as-session="${esc(row.id)}" data-as-label="${esc(row.label)}" aria-pressed="${current}">${row.label?(current?"已选标签":"选此标签"):(current?"已选本场":"选这一场")}</button>`:""}</div>
    <p class="help">${esc(when(row))}</p>
    ${!valid?`<p class="as-warn">${esc(row.reason||"无法核对当前分析版本和带标签的原话，暂不归人。")}</p>`:
      current?`<div class="as-excerpt">
        <div class="as-line"><b>${esc(row.rawLabel)}</b><span>${esc(row.timecode||"无时码")} · 第 ${row.segment+1} 段</span></div>
        <blockquote>${esc(row.snippet)}</blockquote>
        <small>本场同标签 ${Number(row.count)} 段 · 这里仅展示一段摘录</small>
      </div>
      <div class="as-line"><a href="${path}?tab=transcript&amp;seg=${row.segment}" target="_blank" rel="noopener noreferrer">回看原话 ↗</a>
        <a href="${path}?tab=doc&amp;ver=${Number(row.analysisVersion)}&amp;analysis=${encodeURIComponent(row.analysisId)}" target="_blank" rel="noopener noreferrer">查看本版分析 ↗</a></div>`:""}
  </section>`;
}
function mergeCard(source,counts){
  return `<section class="as-source">
    <strong>${esc(source.name)}</strong>
    <p class="help">只合并未被引用的空档案。不转移访谈或证据，不增加全局别名。</p>
    ${counts?`<div class="as-checks">${Object.entries(checks).map(([k,title])=>
        `<div>${title}<b>${esc(counts[k]??"待核")}</b></div>`).join("")}</div>`:""}
  </section>`;
}
function body(tag,assign,hint,merge){
  const head=merge?"待检查的档案":hint?"待查写法":"待核标签";
  const note=merge?"合并后只列出在册档案。":!assign?"只处理这条提醒，不改动人员和场次归属。":
    hint?"一次只确认一个标签，未选写法要另行核对。":"只处理选中的一场，不登记全局别名。";
  return `<div class="as-modal">
    <header><span>${head}</span><strong>${esc(tag)}</strong><small>${note}</small></header>
    <div data-as-alert class="banner warn" role="alert" tabindex="-1" hidden></div>
    <div class="as-body" data-as-body hidden>
      <div class="${assign?"as-grid":""}">
        <div><h4>${merge?"1　检查原档案":assign?"1　核对原场和说话人":"待办涉及的原场"}</h4><div data-as-sources></div></div>
        ${assign?`<div class="as-picker"><h4>2　从在册员工中选一人</h4>
          <label for="assignPick" class="help">同名请核对工号和部门。没有把握就先停下。</label>
          <input class="input" type="search" id="assignPick" autocomplete="off" maxlength="100" spellcheck="false"
            placeholder="输入姓名、工号或部门" disabled>
          <div data-as-results aria-live="polite"></div>
          <div data-as-pick hidden><p data-as-name></p><button class="btn xs" data-as-clear type="button">换人</button></div>
        </div>`:""}
      </div>
      ${assign?`<section data-as-confirm hidden>
        <b>3　${merge?"合并这份空档案":"确认这一次归属"}</b><p data-as-summary></p>
        <label class="check"><input type="checkbox" data-as-checked>${merge?"我已核对空档案与目标工号属于同一人，确认合并后只列出在册档案。":"我已核对原场所有同标签发言均为此人，并确认工号和部门。只确认身份，业务事实仍需单独核实。"}</label>
      </section>`:""}
    </div>
    <p role="status" class="help" data-as-status></p>
    <button class="btn sm" data-as-retry hidden>重新读取</button>
  </div>`;
}

export function openSpeakerAssignment(trigger,reload){
  const {action,pending:pendingId,session:scope,id:sourceId,name}=trigger.dataset;
  const hint=action==="pending:resolve",merge=action==="person:merge";
  const decision=merge?"merge":trigger.dataset.decision||"assign";
  const workspaceId=state.workspaceId,assign=["same_person","merge","assign"].includes(decision);
  const names=hint?JSON.parse(trigger.dataset.names):[];
  const tag=merge?name:hint?(names.join(" / ")||"缺少候选写法"):trigger.dataset.label;
  if(!workspaceId||!tag||merge&&!sourceId||!Object.hasOwn(titles,decision)||(hint||!assign)&&!pendingId)
    return toastErr("缺少待核标签或来源，请刷新后重试。");
  if(hidden())return;
  const base=merge?{workspaceId,sourceId}:hint?{workspaceId,pendingId}:{workspaceId,label:tag,...(pendingId?{pendingId}:{})};
  const localPreview=merge?"/api/people/merge-preview":hint?"/api/pending/same-preview":"/api/pending/speaker-preview";
  const path=merge?"/api/people/merge":pendingId?"/api/pending/"+encodeURIComponent(pendingId)+(hint?"/resolve":"/resolve-speaker"):"/api/pending/assign-label";
  const confirmText=merge?"合并空档案":hint&&assign?"只确认此标签":assign?"仅确认本场":titles[decision];
  const listeners=new AbortController();
  let timer,observer;
  openModal({title:titles[decision],size:assign?"lg":"",protectEdits:merge?"合并确认":"说话人确认",
    body:body(tag,assign,hint,merge),
    footer:`<button class="btn" data-cancel>关闭</button><span class="spacer"></span>
      <button class="btn primary" data-as-save data-ok disabled>${confirmText}</button>`,
    onClose(){clearTimeout(timer);listeners.abort();observer?.disconnect();},
    onMount(root,handle){
      const q=sel=>root.querySelector(sel),panel=q("[data-as-body]"),sources=q("[data-as-sources]"),input=q("#assignPick");
      const results=q("[data-as-results]"),tick=q("[data-as-checked]"),save=q("[data-as-save]");
      const alert=q("[data-as-alert]"),retry=q("[data-as-retry]"),status=q("[data-as-status]");
      const picked=q("[data-as-pick]"),consent=q("[data-as-confirm]");
      let rows=[],source=merge?{id:sourceId,name}:null,person=null,verified=null,reading=false,saving=false,stopped=false,away=false;
      let counts=null,reason="";
      let seq=0,searchSeq=0;
      const live=()=>root.isConnected&&!away&&!hidden()&&!stopped;
      const ready=()=>live()&&!saving&&!reading;
      function error(msg){
        alert.textContent=msg;alert.hidden=!msg;
        if(msg){alert.focus({preventScroll:true});alert.scrollIntoView({block:"nearest"});}
      }
      function sync(){
        save.disabled=!ready()||!verified||assign&&(!source||!person||!tick.checked);
        if(!assign)return;
        tick.disabled=!verified||!ready();
        input.disabled=!source||!!person||!ready();
        q("[data-as-clear]").disabled=!ready();
        for(const b of sources.querySelectorAll("button"))b.disabled=!ready();
      }
      function clearSearch(){
        clearTimeout(timer);searchSeq++;
        if(input){input.value="";results.replaceChildren();}
      }
      function resetConsent(){
        verified=null;
        if(tick){tick.checked=false;consent.hidden=true;q("[data-as-summary]").textContent="";}
        sync();
      }
      function stop(reason=message){
        seq++;stopped=true;reading=false;clearSearch();resetConsent();
        sources.replaceChildren();panel.hidden=true;status.textContent="";retry.hidden=true;
        error(reason);
      }
      function display(){
        panel.hidden=false;
        sources.innerHTML=merge?mergeCard(source,counts):
          rows.map(x=>sourceCard(x,source,assign&&rows.length>1)).join("")||
          `<p class="as-warn">${esc(reason||"没有能对应到这条待办的当前原场。旧标签不能用于确认身份。")}</p>`;
        if(!assign){status.textContent="处理后可在已处理区查看记录。";sync();return;}
        picked.hidden=!person;
        q("[data-as-name]").textContent=person?label(person):"";
        const authorized=verified&&source&&person;
        consent.hidden=!authorized;
        if(authorized){
          const from=merge?source.name:[source.date,source.title,"第 "+source.analysisVersion+" 版",source.rawLabel].filter(Boolean).join(" · ");
          q("[data-as-summary]").textContent=from+" → "+label(person);
        }
        if(merge)status.textContent=authorized?"合并后原档案从列表收起，原始记录保留。":"选择工号后检查原档案的关联资料。";
        else if(authorized)status.textContent=hint?"处理后这条提示将移入已处理。未选写法仍由各自原场单独核对，不登记全局别名。":"只确认当前原场。标签或人员有变化时需重新核对。";
        else if(source)status.textContent="选人后会再次核对场次、原稿及员工资料。";
        else if(rows.some(sourceOK))status.textContent=hint?"请先明确选择一个标签。":"请先明确选择一场。";
        else status.textContent=hint?"请关闭窗口排除或暂缓提示，其他原场请分别核对。":
          pendingId?"可关闭窗口暂缓或忽略此待办。如有新的未匹配原场，请从当前记录重新核对。":"没有当前可确认的原场。";
        sync();
      }
      function reviewMerge(d){
        if(!same(source,d.source,["id","name"])||!samePerson(person,d.target)||!d.target.employee_id||
          !Object.keys(checks).every(k=>Number.isInteger(d.counts?.[k])&&d.counts[k]>=0))return stop();
        counts=d.counts;
        if(d.blocked!==false||Object.values(counts).some(n=>n!==0)){
          display();status.textContent="保留原档案，不改变任何人员和场次。";
          error(d.reason||"已有资料或关联，不能合并。");return;
        }
        verified=d;
        display();
      }
      function reviewSource(d){
        if(!Array.isArray(d.sessions)||(pendingId||null)!==(d.pendingId||null))return stop();
        if(hint){
          if(JSON.stringify(names)!==JSON.stringify(d.names)||d.sessions.some(s=>!names.includes(s.label)))return stop();
        }else if(d.label!==tag)return stop();
        const matches=r=>r.id===source.id&&r.label===source.label;
        reason=d.reason;
        if(person){
          const result=d.sessions.find(matches);
          if(result?.blocked){
            if(!sameSource(source,{...result,blocked:source.blocked,reason:source.reason})||!samePerson(person,d.person))return stop(result.reason||message);
            display();status.textContent="这次匹配不可用。请核对姓名、工号和原始标签后再作选择。";
            error(result.reason||message);return;
          }
          if(d.sessions.length!==1||!hint&&d.sessionId!==source.id||!sameSource(source,result)||!sourceOK(result)||
            !samePerson(person,d.person)||!d.person.employee_id)return stop();
          verified=d;
        }else{
          const options=scope?d.sessions.filter(r=>r.id===scope):d.sessions;
          if(source&&!sameSource(source,options.find(matches)))return stop();
          rows=options;
          if(!source&&rows.length===1&&sourceOK(rows[0]))source=rows[0];
          if(!assign)verified=d;
        }
        display();
      }
      function selection(){
        if(merge)return {targetId:person.id};
        if(!person)return scope?{sessionId:scope}:{};
        return {sessionId:source.id,personId:person.id,...(hint?{label:source.label}:{})};
      }
      async function preview(){
        const token=++seq;
        const current=()=>live()&&token===seq;
        const old=verified;
        reading=true;resetConsent();error("");clearSearch();retry.hidden=true;
        if(merge&&!person){reading=false;counts=null;display();return;}
        status.textContent=merge?"正在核对原档案及关联资料…":person?"正在核对场次版本、身份和工号…":"正在读取当前原场…";
        try{
          const d=await post(localPreview,{...base,...selection()});
          if(!current())return;
          if(!d.ok||d.workspaceId!==workspaceId||!d.stamp||old&&old.stamp!==d.stamp)return stop();
          reading=false;
          if(merge)reviewMerge(d);
          else reviewSource(d);
        }catch(e){
          if(!current())return;
          if([404,409,412].includes(e.status))return stop(errMessage(e)+" 请刷新后重新核对。");
          reading=false;
          error(errMessage(e));status.textContent="尚未核对完成，未提交处理。";retry.hidden=false;sync();
        }
      }
      async function search(word,offset=0){
        const token=++searchSeq;
        const current=()=>token===searchSeq&&ready()&&!person&&input.value.trim()===word;
        if(!current()||!word)return;
        results.textContent="正在检索在册员工…";
        try{
          const d=await post("/api/clarifications/people",{q:word,offset,limit:8});
          if(!current())return;
          if(!d.rows?.length){results.textContent="没有匹配的在册员工。请核对姓名或工号。";return;}
          results.innerHTML=`<div class="as-hits">${d.rows.map(p=>`<button type="button" data-as-person="${esc(p.id)}">
            <strong>${esc(p.name)} · ${esc(p.employee_id)}</strong>
            <span>${esc([p.dept_l1,p.dept_l2].filter(Boolean).join(" / ")||"未记部门")}</span></button>`).join("")}</div>
            <div class="as-line"><small>${offset+1}–${offset+d.rows.length} / ${d.total}</small>
              ${offset?'<button class="btn xs" data-as-prev>上一页</button>':""}
              ${offset+d.rows.length<d.total?'<button class="btn xs" data-as-next>下一页</button>':""}</div>`;
          if(q("[data-as-prev]"))q("[data-as-prev]").onclick=()=>search(word,Math.max(0,offset-8));
          if(q("[data-as-next]"))q("[data-as-next]").onclick=()=>search(word,offset+d.rows.length);
          results.querySelectorAll("[data-as-person]").forEach((btn,i)=>{
            btn.onclick=()=>{
              if(!current()||!source)return;
              person=d.rows[i];clearSearch();display();preview();
            };
          });
        }catch(e){
          if(!current())return;
          if([409,412].includes(e.status))return stop();
          results.textContent=errMessage(e)+" 请重新检索。";
        }
      }
      if(assign){
        sources.onclick=e=>{
          const option=e.target.closest("[data-as-session]");
          if(!ready()||!option||option.disabled)return;
          const next=rows.find(r=>r.id===option.dataset.asSession&&(r.label||"")===option.dataset.asLabel);
          if(!sourceOK(next)||next===source)return;
          source=next;person=null;clearSearch();resetConsent();error("");retry.hidden=true;
          display();input.focus();
        };
        input.oninput=e=>{
          const word=input.value.trim();
          clearTimeout(timer);searchSeq++;results.replaceChildren();
          if(word&&!e.isComposing)timer=setTimeout(()=>search(word),190);
        };
        input.oncompositionend=()=>input.oninput({});
        q("[data-as-clear]").onclick=()=>{
          if(!ready())return;
          person=null;counts=null;clearSearch();resetConsent();error("");retry.hidden=true;display();input.focus();
        };
        tick.onchange=sync;
      }
      retry.onclick=()=>{if(ready())preview();};
      q("[data-cancel]").onclick=()=>handle.dismiss();
      let complete;
      save.onclick=async()=>{
        sync();
        if(!ready()||save.disabled)return;
        const d=verified;
        const payload={...base,...(merge?{}:{decision}),stamp:d.stamp,...(assign?{...selection(),checked:true}:{})};
        const restore=busy(save,"处理中…");
        saving=true;sync();error("");clearSearch();
        try{
          const r=await post(path,payload);
          if(!root.isConnected)return;
          if(!r.ok||merge&&r.target?.id!==person.id)throw Error("处理结果不明确，请刷新核对。");
          complete=()=>{
            handle.close();
            toastOk(r.linkResult?.note||r.note||(assign?"已确认本场归属。":"已处理这条待办。"));
            if(location.hash===hash)reload(r);
          };
          if(!hidden())complete();
        }catch(e){
          if(!root.isConnected)return;
          saving=false;restore();resetConsent();
          if([404,409,412].includes(e.status))return stop(errMessage(e)+" 请刷新后重新核对。");
          error(errMessage(e));status.textContent="请先重新读取，确认最新状态后再处理。";retry.hidden=false;
        }
      };
      function visibility(){
        if(away===hidden())return;
        away=hidden();
        if(!away&&complete)return complete();
        if(stopped||saving)return;
        if(away){
          seq++;clearSearch();panel.hidden=true;reading=true;
          if(tick)tick.checked=false;
          sync();
        }else preview();
      }
      observer=new MutationObserver(visibility);
      observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
      document.addEventListener("visibilitychange",visibility,{signal:listeners.signal});
      const hash=location.hash;
      window.addEventListener("hashchange",()=>{
        if(!hidden()&&location.hash!==hash&&!handle.pending())handle.close();
      },{signal:listeners.signal});
      preview();
    }
  });
}
