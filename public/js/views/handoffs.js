import {api,esc,fmtDateTime,state,discardEdits,errMessage,toastOk} from "../core.js";

const endpoint="/api/handoffs";
const link=(study,params={})=>"#/handoffs?"+new URLSearchParams({study,...params});
const home=id=>"#/studies/"+encodeURIComponent(id);
const route=(d,id,params={})=>esc(link(d.study.id,{...(id?{id}:{}),...params}));
const ask=(url,body)=>api(url,{cache:"no-store",signal:AbortSignal.timeout(15000),
  ...(body?{method:"POST",body:JSON.stringify(body)}:{})});
const sides=["rule","sent","received"];
const extras=["impact","inference","counter"];
const keys=["code","step","day",...sides,...extras,"next"];
const labels={
  code:"脱敏代号",step:"交接环节",day:"交接日",rule:"原来怎么约定",sent:"上游交出什么",received:"下游接到什么",
  impact:"具体代价",inference:"我的解释 · 未核",counter:"不同的情况",next:"下一步怎么核对"
};
const examples={
  code:"例　松针 07",step:"例　开单 → 排产",rule:"谁应在什么时候交什么？接收条件是什么？",
  sent:"交出了哪个版本？通过什么方式、什么时候交出？",received:"实际拿到的是什么？还缺什么才能往下做？",
  impact:"哪一步多等、重做或多花了什么？写清范围。",inference:"约定没讲明白，还是执行条件不同？还有哪些可能？",
  counter:"有没有一次同样交接，却顺利走完？条件有什么不同？",next:"例如，找双方对照当天下午的交付版与签收版，先看版本号。"
};
const modeNames={unknown:"亲历与否不明",direct:"自述亲历",relay:"转述"};
const reasons={missing:"原文变化或不可用",self:"本人的话",unresolved:"发言身份未确认",uncommitted:"场次未纳入",conflict:"同稿归属冲突"};
const versionLabel=h=>esc(fmtDateTime(h.edited).slice(5));
const tag=p=>esc([p.date,p.speaker,p.timecode].filter(Boolean).join(" · "));
const isFact=side=>side==="fact";
const text=(body,k)=>(body?.[k]||"").trim();
const toDate=()=>{
  const now=new Date();
  return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
};
function endpointFor({study,id,revision,from}){
  const query=new URLSearchParams();
  if(study)query.set("study",study);
  if(id||from)query.set("id",id||from);
  if(revision)query.set("revision",revision);
  return endpoint+(query.size?"?"+query:"");
}
async function load(ctx){
  try{
    const p=ctx.query;
    if((p.from&&(p.id||!p.study))||(p.revision&&!p.id))throw new Error("请从专题打开一张交接卡。");
    const d=await ask(endpointFor(p));
    if(!d.ok||!d.workspaceId||state.workspaceId!==d.workspaceId||
       (p.study&&p.study!==d.study?.id)||(p.id||p.from||"")!==(d.record?.id||""))
      throw new Error("资料库、专题或交接卡已变化，请重新打开。");
    return d;
  }catch(e){return {ok:false,message:errMessage(e)};}
}
function render(ctx,d){
  if(!d.ok)return `<div class="card pad"><p>${esc(d.message)}</p><a href="#/studies">回到跨场研究</a></div>`;
  if(!d.study)return `<section class="ho ho-index card pad"><h2>从哪个专题核对交接？</h2>
    <p>一次先挑一单、一个环节。把原约定和两端实际经历放在一起看。</p>
    ${d.studies.map(s=>`<a href="${esc(link(s.id))}">${esc(s.title)} · ${s.count} 张${s.closed?" · 已收起":""}</a>`).join("")}
    <a href="#/studies">回到跨场研究</a></section>`;
  return `<div class="ho"><section class="card pad" data-ho-pause hidden></section>
    <div data-ho-live></div></div>`;
}
function catalogue(d,id){

  const groups=new Map();
  d.rows.forEach(row=>{
    const code=originKey(row.code)||Symbol();
    if(!groups.has(code))groups.set(code,[]);
    groups.get(code).push(row);
  });
  return `<aside class="ho-rail card">
    <div class="ho-row"><h3>本专题 · ${d.rows.length} 张</h3>
    ${d.study.closed?"":`<a class="btn sm" href="${route(d)}">记另一单</a>`}</div>
    ${d.rows.length?`${d.rows.length>5?'<input class="input" data-ho-search type="search" placeholder="查代号或环节" aria-label="筛选交接卡" autocomplete="off">':""}
    <div class="ho-groups">${[...groups.values()].map(rows=>`<section data-ho-group><h4>${esc(rows[0].code||"未写代号 · "+rows[0].id.slice(0,6))}</h4>
      ${rows.map(r=>`<a href="${route(d,r.id)}" data-ho-record="${esc(r.id)}" ${id===r.id?'aria-current="page"':""}>
        <b>${esc(r.step||"未写环节")}</b><small>${esc(r.day||"日期待补")}　· 第 ${r.revision} 版${r.paused?" <em>暂停</em>":""}</small>
      </a>`).join("")}</section>`).join("")}</div>
      <p data-ho-no-results hidden>未找到这张卡。</p>
      <small>按代号分组，忽略空格、大小写和全半角。日期不明排在最后，同日不代表先后。</small>`:
      `<div class="ho-example"><small>虚构示例</small><h3>松针 07 · 开单到排产</h3>
        <p>约好两点前交终稿。上游说两点已发出，下游说只看到草图。</p>
        <p>先核对双方手里的版本号。两句话可能同时成立。</p>
      </div>`}
  </aside>`;
}
function writeField(body,k,edit){
  const meta=["code","step","day"].includes(k);
  const value=esc(text(body,k));
  if(!edit)return `<div class="ho-entry"><b>${labels[k]}</b><p>${value||'<span>尚未记录</span>'}</p></div>`;
  const attr=`name="${k}" spellcheck="false" autocomplete="off" placeholder="${esc(examples[k])}"`;
  return `<label class="ho-entry"><b>${labels[k]}</b>
    ${meta?`<input class="input" ${attr} value="${value}" ${k==="day"?`type="date" max="${toDate()}"`:'maxlength="80"'}>`:
      `<textarea class="textarea" ${attr} maxlength="600" rows="${sides.includes(k)?4:k==="next"?2:3}">${value}</textarea>`}
  </label>`;
}
function slots(body,fields,edit){
  return `<div class="ho-grid">${fields.map((k,i)=>`<section class="ho-slot">
    ${sides.includes(k)?`<small>0${i+1}　${["约定","交出","接到"][i]}</small>`:""}
    ${writeField(body,k,edit)}
    ${k==="inference"?"":`<div data-ho-refs="${k}"></div>
      ${edit?`<button class="btn sm ghost" type="button" data-ho-add="${k}">＋ 关联口述</button>`:""}`}
  </section>`).join("")}</div>`;
}
function sheet(d,r,body,edit,from){
  const canEdit=!r?.historical&&!d.study.closed,canAdd=canEdit&&r&&!r.paused&&r.body.code;
  const extrasOpen=extras.some(k=>text(body,k)||body.refs?.some(x=>x.side===k));
  return `<header class="ho-head">
    <a href="${home(d.study.id)}">← 返回专题</a><strong>${esc(d.study.title)}</strong>
    <span>私人复盘 · 不计入员工档案、累计或模型</span>
  </header>
  <div class="ho-layout">${catalogue(d,r?.id)}
  <form class="ho-main" autocomplete="off" novalidate>
    <header class="ho-row ho-toolbar">
      <h2>${r?(edit?"修订交接":esc(body.code||"未写代号")):from?"这单再记一步":"先记下这一单"}</h2>
      ${r?`<select class="input" aria-label="交接卡版本" data-ho-version>
        ${d.history.map(h=>`<option title="${esc(fmtDateTime(h.edited))}" value="${h.revision}" ${h.revision===r.revision?"selected":""}>第 ${h.revision} 版 · ${versionLabel(h)}</option>`).join("")}</select>`:""}
      ${canAdd&&!edit?`<a class="btn" data-ho-next href="${route(d,null,{from:r.id})}">这单再记一步</a>`:""}
      ${canEdit&&r&&!edit?`<a class="btn primary" data-ho-edit href="${route(d,r.id,{edit:"1"})}">${r.paused?"核对后修订":"补充或修订"}</a>`:""}
      ${r?.historical?`<a class="btn" href="${route(d,r.id)}">回到当前版</a>`:""}
    </header>
    ${d.study.closed?'<div class="banner warn">专题已收起，只能回看。</div>':""}
    ${r?.historical?'<div class="banner warn">历史版本只供回看。引用均按当前可用性检查。</div>':""}
    ${r?.paused?`<div class="banner warn" data-ho-held><div><b>材料已暂停</b>　${esc(r.reason)}
       ${r.missing?`　已隐藏 ${r.missing} 条不可用口述。`:""}${r.missingFact?"　已隐藏失效的业务事实。":""}
       <p>以下手写说明仅供回看。${edit?"只保留仍可用的引用，缺失的材料请重新选择。":""}</p></div></div>`:""}
    ${!r&&d.study.closed?"<p>请从左侧选择一张旧卡。</p>":`
    <section class="card ho-card">
      ${edit?`<div class="ho-meta">${keys.slice(0,3).map(k=>writeField(body,k,true)).join("")}</div>
        <p class="ho-tip">${from?"只带入代号。":""}同一单请用相同代号，空代号不合并。先写一栏即可保存，避免输入真实单号或姓名。</p>`:
        `<div class="ho-meta-read"><h3>${esc(body.step||"未写交接环节")}</h3><span>${esc(body.day||"交接日期待补")}</span></div>`}
      ${slots(body,sides,edit)}
      <div class="ho-source" data-ho-summary></div>
    </section>
    <details class="card ho-extra" ${extrasOpen?"open":""}><summary>具体代价、我的解释与反例</summary>
      ${slots(body,extras,edit)}</details>
    <section class="card ho-check">
      <div>${writeField(body,"next",edit)}
        ${edit?'<details class="ho-suggest"><summary>还可以怎样问？</summary><p data-ho-ask></p></details>':""}
      </div>
      <div class="ho-proof"><div class="ho-row"><b>业务原件能支持哪一条？</b>
        ${edit?'<button type="button" class="btn sm" data-ho-add="fact">选择已核事实</button>':""}</div>
        <div data-ho-refs="fact"></div><small>仅支持所选事实原文，不能证明整单经过、原因或责任。</small></div>
    </section>
    <section class="card ho-picker" data-ho-picker hidden></section>
    ${edit?`<div class="ho-save card">
      <label data-ho-ack hidden><input type="checkbox" name="ack"> 已逐条核对引用与本单、本环节的关系。口述只说明说过，转述可能同源。</label>
      ${r?.paused?'<label><input type="checkbox" name="rechecked"> 已重新核对当前材料和手写内容，接受本版不再关联已失效的材料。</label>':""}
      <div class="ho-row"><small role="status" data-ho-state></small>
        <button class="btn" type="button" data-ho-reset>${r?"取消修订":"清空草稿"}</button>
        <button class="btn primary" type="submit" data-ho-save>${r?"保存新版本":"保存交接卡"}</button></div>
      <p data-ho-error role="alert" hidden></p>
    </div>`:""}
    `}
  </form></div>`;
}

const context=(p,label)=>p?`<p class="ho-context"><small>${label}　${tag(p)}</small>${esc(p.text)}</p>`:"";
function quoteBlock(p){
  return `<div class="ho-quote">${context(p.before,"上一段")}<blockquote><small>${tag(p)}</small>${esc(p.text)}</blockquote>
    ${context(p.after,"下一段")}</div>`;
}
const factBlock=f=>`<blockquote class="ho-fact"><small>原件已核 · 仅本条　${tag(f)}</small>${esc(f.content)}</blockquote>`;
const originKey=s=>(s||"").normalize("NFKC").replace(/[\s\p{Cf}]/gu,"").toLowerCase();
function showRefs(q,d,body,edit){
  const quoteMap=new Map(d.choices.map(t=>[t.version,t]));
  const refs=body.refs.map((r,i)=>({...r,i,t:quoteMap.get(r.clip)})).filter(r=>r.t);
  const common=(r,key)=>key(r)&&refs.some(x=>r!==x&&key(x)===key(r));
  const origin=r=>originKey(r.origin);
  const person=r=>r.t.personId;
  const unknown=refs.some(r=>r.mode==="unknown"||(r.mode==="relay"&&!origin(r)));
  const remove=i=>edit?`<button type="button" class="btn sm ghost" data-ho-remove="${i}">解除关联</button>`:"";
  for(const side of [...sides,"impact","counter"]){
    const root=q(`[data-ho-refs="${side}"]`);
    if(!root)continue;
    root.innerHTML=refs.filter(r=>r.side===side).map(r=>`<details class="ho-bound">
      <summary><small>口述 · ${modeNames[r.mode]}${common(r,origin)?" · 同一出处":""}</small>
        <span>${esc(r.t.text)}</span><small>${tag(r.t)}</small></summary>
      <p>${origin(r)?"出处代号　"+esc(r.origin):"未标出处"}${common(r,person)?" · 同一人另有口述":""}</p>
      ${quoteBlock(r.t)}${remove(r.i)}</details>`).join("");
  }
  const fact=body.fact&&d.facts.find(f=>f.id===body.fact.id&&f.version===body.fact.version);
  const holder=q('[data-ho-refs="fact"]');
  if(!holder)return;
  holder.innerHTML=fact?factBlock(fact)+remove("fact"):"";
  const add=q('[data-ho-add="fact"]');
  if(add)add.hidden=!!fact;
  q("[data-ho-summary]").innerHTML=`<span>手写说明待核。口述只说明说过，空白处还没记录。</span>
    ${refs.some(r=>common(r,origin))?"<b>有人引用了同一出处，不能当作多份独立佐证。</b>":""}
    ${refs.some(r=>common(r,person))?"<b>同一人讲了多段，不能据此增加独立来源。</b>":""}
    ${unknown?"<b>有口述未确认亲历或转述的出处。</b>":""}
    ${refs.length>1?"<span>不同人也可能转述同一件事，不能按人数推断可信度。</span>":""}`;
}
function pickerOptions(d,body,side){
  const proof=isFact(side);
  const linked=new Set(d.choices.filter(c=>body.refs.some(r=>r.clip===c.version)).map(c=>c.quoteKey));
  const options=proof?d.facts:d.choices;
  const skipped=Object.entries(d.exclusions||{}).filter(([k,n])=>reasons[k]&&n).map(([k,n])=>reasons[k]+" "+n).join(" · ");
  return `<div class="ho-row"><h3>${proof?"核对业务事实":"关联口述 · "+labels[side]}</h3>
    <button type="button" class="btn sm" data-ho-close>收起选择</button></div>
    <p class="ho-tip">${proof?"只列出能定位到本专题有效摘录、并有独立业务原件的已核事实。":
      "仅列出本专题身份明确、已纳入的有效摘录。同一原话只用一次。"+(skipped?"未展示　"+skipped:"")}</p>
    ${options.length?`<div class="ho-pick-layout"><div>
      <input class="input" type="search" aria-label="筛选材料" placeholder="输入人名、日期或原句" data-ho-find autocomplete="off">
      <div class="ho-options">${options.map((p,i)=>`<button type="button" data-ho-pick="${i}" aria-pressed="false" ${!proof&&linked.has(p.quoteKey)?"disabled":""}>
        <small>${tag(p)}${!proof&&linked.has(p.quoteKey)?" · 已关联":""}</small><span>${esc(p.content||p.text)}</span></button>`).join("")}</div>
      <small data-ho-miss hidden>未找到匹配材料。</small></div>
      <div class="ho-preview" data-ho-preview><p>选一条，核对${proof?"原件能证明的内容":"上下文与转述关系"}。</p></div></div>`:
      `<p>还没有可选材料。可以只记下想法，之后再补。<a href="${home(d.study.id)}" target="_blank" rel="noopener noreferrer">另开专题核对 ↗</a></p>`}`;
}
function preview(p,side){
  return `${isFact(side)?factBlock(p):`${quoteBlock(p)}
    <div class="ho-classify">
      <label>这段口述属于<select class="input" name="mode">${Object.entries(modeNames).map(([key,val])=>`<option value="${key}">${val}</option>`).join("")}</select></label>
      <label>出处代号 · 可空<input class="input" autocomplete="off" maxlength="80" name="origin" placeholder="例　群截图甲"></label>
    </div>
    <small>两人转述同一条消息时，用相同代号。拿不准就留空，不按独立来源计算。</small>`}
    <div class="ho-row"><button type="button" class="btn" data-ho-attach>${isFact(side)?"仅关联这条事实":"关联到「"+labels[side]+"」"}</button></div>`;
}

function suggest(body){
  const missing=sides.find(k=>!text(body,k)&&!body.refs.some(r=>r.side===k));
  const prompts={
    rule:"你们当时怎么判断这一步交齐了？可以回看哪份约定？",
    sent:"能带我看一下交出去的那个版本吗？当时用什么方式交的？",
    received:"你最先拿到的是什么？接下来可以做什么，还有什么要等？"
  };
  return missing?prompts[missing]:"如果各自拿出当时那一版，会看到哪些相同和不同？";
}
function mount(ctx,main,d){
  if(!d.study)return;
  const root=main.querySelector(".ho"),q=s=>root.querySelector(s);
  const live=q("[data-ho-live]"),status=q("[data-ho-pause]");
  const from=!!ctx.query.from,r=from?null:d.record;
  if(from&&(!d.record||!d.record.body.code||d.record.paused||d.study.closed)){
    live.innerHTML=`<div class="card pad">这张卡暂不能沿用代号。<a href="${route(d)}">返回本专题交接</a></div>`;
    return;
  }
  const edit=!d.study.closed&&!r?.historical&&(!r||ctx.query.edit==="1");
  const start=r?.body||(from?{code:d.record.body.code}:{});
  const body={...Object.fromEntries(keys.map(k=>[k,text(start,k)])),refs:[...(start.refs||[])],fact:start.fact||null};
  const base=JSON.stringify(body);
  live.innerHTML=sheet(d,r,body,edit,from);
  const form=q(".ho-main"),field=k=>form.elements.namedItem(k);
  const picker=q("[data-ho-picker]"),save=q("[data-ho-save]");
  const signal=new AbortController();
  const current=()=>root.isConnected&&!signal.signal.aborted;
  let busy=false,dirty=false,side="",candidate=null,seq=0,held=false,waiting=false,redirect="";
  let pending=null,returnButton=null,verifyLater=false;
  let away=document.hidden||document.body.classList.contains("pc-covered");
  const needsChoice=()=>!!candidate&&!isFact(side)&&(field("mode").value!=="unknown"||!!field("origin").value);
  const edited=()=>JSON.stringify(body)!==base;
  const changed=()=>JSON.stringify({...body,...Object.fromEntries(keys.map(k=>[k,text(body,k)]))})!==base;
  const ack=()=>!!body.refs.length||!!body.fact;
  const fix=()=>!!field("rechecked")?.checked;
  const notice=message=>{const el=q("[data-ho-error]");el.hidden=!message;el.textContent=message;};
  function refresh(reset=true){
    if(!edit)return;
    if(reset){
      if(field("ack"))field("ack").checked=false;
      if(field("rechecked"))field("rechecked").checked=false;
      notice("");
    }
    dirty=!redirect&&(edited()||needsChoice()||fix()||!!pending);
    q("[data-ho-ack]").hidden=!ack();
    q("[data-ho-ask]").textContent=suggest(body);
    const reason=busy?"正在保存…":side?"关联或收起选材后再保存。":
      field("day").validity.badInput||body.day>toDate()?"请核对交接日，不能晚于今天。":
      !ack()&&!keys.some(k=>originKey(body[k]))?"可先写一句，或关联一条口述。":
      !changed()&&!r?.paused?(r?"尚未修改":"再补一条新内容。"):
      ack()&&!field("ack").checked?"请核对引用。":r?.paused&&!fix()?"请重新核对这次复盘。":"";
    q("[data-ho-state]").textContent=reason||"未保存 · 输入只在本页暂留";
    save.disabled=!!reason||held||!!redirect;
    q("[data-ho-reset]").disabled=busy||(!dirty&&!r&&!side);
  }
  const refreshSources=()=>showRefs(q,d,body,edit);
  refreshSources();
  refresh();
  function closePicker(){
    picker.hidden=true;
    picker.replaceChildren();
    side="";candidate=null;
    refresh(false);
    returnButton?.focus({preventScroll:true});
    returnButton?.closest('.ho-slot,.ho-proof')?.scrollIntoView({block:"nearest"});
  }
  async function switchSource(next,c){
    if(c&&c===candidate)return;
    if(needsChoice()&&!await discardEdits("出处标记"))return;
    if(!current()||busy||away||held||waiting)return;
    if(!next)return closePicker();
    if(c){
      candidate=c;
      q("[data-ho-preview]").innerHTML=preview(c,side);
      const opts=isFact(side)?d.facts:d.choices;
      picker.querySelectorAll("[data-ho-pick]").forEach(el=>el.setAttribute("aria-pressed",String(c===opts[el.dataset.hoPick])));
    }else{
      side=next.dataset.hoAdd;
      candidate=null;
      returnButton=next;
      const where=next.closest(".ho-card,.ho-extra,.ho-check");
      where.after(picker);
      picker.hidden=false;
      picker.innerHTML=pickerOptions(d,body,side);
      if(body.refs.length>=24&&!isFact(side)){
        picker.innerHTML='<p>一张卡最多关联 24 段口述。</p><button type="button" class="btn" data-ho-close>收起选择</button>';
      }
      picker.scrollIntoView({block:"nearest"});
      (q("[data-ho-find]")||q("[data-ho-close]")).focus({preventScroll:true});
    }
    refresh(false);
  }
  function attach(){
    if(!candidate)return;
    if(isFact(side))body.fact={id:candidate.id,version:candidate.version};
    else body.refs.push({clip:candidate.version,side,mode:field("mode").value,origin:field("origin").value.trim()});
    refreshSources();refresh();closePicker();
  }
  const filter=(el,items,miss)=>{
    const term=originKey(el.value);
    let matches=0;
    for(const option of root.querySelectorAll(items)){
      option.hidden=!originKey(option.textContent).includes(term);
      if(!option.hidden)matches++;
    }
    q(miss).hidden=!!matches;
  };
  form.onkeydown=e=>{
    if(e.key==="Enter"&&!e.isComposing&&e.target.matches('input:not([type="checkbox"])'))e.preventDefault();
  };
  root.oninput=e=>{
    const el=e.target;
    if(el.matches("[data-ho-search]"))return filter(el,"[data-ho-group]","[data-ho-no-results]");
    if(!edit||held||busy)return;
    if(el.matches("[data-ho-find]"))return filter(el,"[data-ho-pick]","[data-ho-miss]");
    if(keys.includes(el.name))body[el.name]=el.value;
    refresh(keys.includes(el.name));
  };
  root.onchange=e=>{
    if(!e.target.matches("[data-ho-version]"))return;
    const revision=Number(e.target.value);
    e.target.value=r.revision;
    if(revision!==r.revision)ctx.navigate(link(d.study.id,{id:r.id,...(revision===r.latest?{}:{revision})}));
  };
  root.onclick=async e=>{
    const b=e.target.closest("button");
    if(!b||b.disabled||busy||away||waiting)return;
    const x=b.dataset;
    if("hoRetry" in x)return check();
    if("hoResend" in x&&pending)return commit();
    if("hoAbandon" in x){
      if(!dirty||await discardEdits("交接复盘")){
        if(!current()||busy||away)return;
        dirty=false;pending=null;ctx.reload();
      }
      return;
    }
    if(!edit||held)return;
    if("hoReset" in x)return r?ctx.navigate(link(d.study.id,{id:r.id})):ctx.reload();
    if("hoClose" in x)return switchSource(null);
    if("hoAdd" in x)return switchSource(b);
    if("hoPick" in x)return switchSource(b,(isFact(side)?d.facts:d.choices)[x.hoPick]);
    if("hoAttach" in x)return attach();
    if("hoRemove" in x){
      if(x.hoRemove==="fact")body.fact=null;
      else body.refs.splice(Number(x.hoRemove),1);
      if(side&&!candidate)picker.innerHTML=pickerOptions(d,body,side);
      refreshSources();refresh();
    }
  };

  const hidden=()=>document.hidden||document.body.classList.contains("pc-covered");
  let focusTarget;
  root.addEventListener("focusin",e=>{focusTarget=e.target.matches("textarea,input")?e.target:null;});
  function mask(){
    live.hidden=true;status.hidden=false;
    status.innerHTML='<p role="status">暂时隐藏，正在核对本次交接与引用…</p>';
  }
  function freeze(message,temporary=false){
    held=true;waiting=false;
    live.hidden=true;status.hidden=false;
    if(away)return mask();
    const changes=keys.filter(k=>edit&&body[k]!==text(start,k)&&text(body,k));
    const origin=edit&&field("origin")?.value;
    status.innerHTML=`<h2>暂停查看交接</h2><p>${esc(message)}</p>
      ${dirty?`<p>原有输入仍在本页。请先保留需要的文字，旧版不会自动覆盖当前资料。</p>
      ${changes.length||origin?`<details><summary>查看未保存的文字</summary>${changes.map(k=>writeField(body,k,false)).join("")}
        ${origin?`<p>待选的出处代号　${esc(origin)}</p>`:""}</details>`:""}`:""}
      <div class="ho-row">
        ${pending?'<button class="btn" data-ho-resend>原样重试保存</button>':temporary?'<button class="btn" data-ho-retry>重新核对</button>':""}
        <a class="btn" href="${route(d,r?.id)}" target="_blank" rel="noopener noreferrer">另开当前版 ↗</a>
        <button class="btn" data-ho-abandon>${dirty?"放弃修改并刷新":"刷新页面"}</button>
      </div>`;
  }
  function resume(){
    held=false;status.hidden=true;status.replaceChildren();live.hidden=false;
    if(focusTarget?.isConnected&&document.activeElement===document.body)focusTarget.focus({preventScroll:true});
    refresh(false);
  }
  async function check(background=false){
    if(!current()||away)return;
    if(busy){verifyLater=true;return;}
    if(redirect)return ctx.navigate(redirect,{replace:true});
    if(pending)return freeze("尚未收到明确的保存结果。可用相同内容重试，请勿重复新建。");
    const request=++seq;
    if(!background){waiting=true;mask();}
    try{
      const fresh=await ask(endpointFor(ctx.query));
      if(request!==seq||!current())return;
      waiting=false;
      if(fresh.ok&&d.workspaceId===fresh.workspaceId&&d.study.id===fresh.study?.id&&
         d.study.closed===fresh.study.closed&&d.stamp===fresh.stamp&&d.record?.latest===fresh.record?.latest&&
         d.record?.id===fresh.record?.id&&d.record?.paused===fresh.record?.paused){
        if(JSON.stringify(fresh.rows)!==JSON.stringify(d.rows)){
          const search=q("[data-ho-search]")?.value;
          d.rows=fresh.rows;
          q(".ho-rail").outerHTML=catalogue(d,r?.id);
          const input=q("[data-ho-search]");
          if(input&&search){input.value=search;filter(input,"[data-ho-group]","[data-ho-no-results]");}
        }
        if(!background)resume();
        return;
      }
      if(!dirty&&d.workspaceId===fresh.workspaceId&&!edit)return ctx.reload();
      freeze("专题、交接版本或材料已变化，请在当前版重新核对。");
    }catch(e){
      if(current()&&request===seq)freeze(errMessage(e),![404,409,412].includes(e.status));
    }
  }
  function visible(){
    if(away===hidden())return;
    away=hidden();++seq;waiting=false;
    if(away)mask();else check();
  }
  async function commit(){
    if(busy||!pending||!current()||away||waiting)return;
    busy=true;++seq;
    live.inert=true;status.inert=true;refresh(false);notice("");
    try{
      const saved=await ask(endpoint,pending);
      if(!current())return;
      if(!saved.ok||!saved.record?.id||saved.workspaceId!==d.workspaceId||saved.study?.id!==d.study.id||
         (r&&r.id!==saved.record.id))throw new Error("尚未确认保存结果。");
      pending=null;dirty=false;redirect=link(d.study.id,{id:saved.record.id});
      toastOk(saved.record.revision>(r?.revision||0)+1?"已保存，此后又有更新，请核对当前版。":"交接卡已保存 · 第 "+saved.record.revision+" 版");
    }catch(e){
      if(!current())return;
      if(e.status>=400&&e.status<500)pending=null;
      if(pending)freeze("尚未收到明确的保存结果。可用相同内容重试，请勿重复新建。");
      else if([404,409,412].includes(e.status))freeze(errMessage(e));
      else {if(!away)resume();notice(errMessage(e));}
    }finally{
      busy=false;live.inert=false;status.inert=false;
      if(current()){
        refresh(false);
        if(redirect&&!away)ctx.navigate(redirect,{replace:true});
        else if(verifyLater){verifyLater=false;check();}
      }
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(!edit||busy||away||waiting||held||side||pending||redirect||save.disabled)return;
    pending={studyId:d.study.id,workspaceId:d.workspaceId,stamp:d.stamp,id:r?.id||null,revision:r?.revision||0,
      requestId:crypto.randomUUID(),rechecked:fix(),body:{...body,
        refs:body.refs.map(ref=>({...ref,checked:field("ack").checked})),
        fact:body.fact?{...body.fact,checked:field("ack").checked}:null}};
    commit();
  };
  ctx.protectEdits("交接复盘",()=>dirty,()=>busy);
  const observer=new MutationObserver(visible);
  observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
  document.addEventListener("visibilitychange",visible,{signal:signal.signal});
  window.addEventListener("focus",()=>{if(!waiting&&!away&&!busy)check();},{signal:signal.signal});
  const timer=setInterval(()=>{
    if(!away&&!held&&!waiting&&!busy&&!pending&&!redirect)check(true);
  },60000);
  ctx.onCleanup(()=>{++seq;clearInterval(timer);observer.disconnect();signal.abort();});
  if(away)mask();
}

export const handoffsView={
  title:"一单一交接",subtitle:"把约定、交出和接到放在一起，找出下一处值得核对的差异",
  load,render,mount
};
