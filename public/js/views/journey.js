import {get,post,esc,errMessage,confirmDialog,toastOk,state} from "../core.js";
import {mountJourneyAsk} from "../journeyAsk.js";

const api="/api/journey";
const enc=encodeURIComponent;
const drafts=new Map();
const code=r=>[r.timecode||"无时间码",r.speaker].filter(Boolean).join(" · ");
const neighbor=(label,x)=>x?`<p class="jy-other"><b>${label} · ${esc(x.speaker||"未署名")}</b>　${esc(x.text)}</p>`:"";
const raw=r=>`<a href="#/sessions/${enc(r.sessionId)}?tab=transcript&amp;seg=${r.segment}">回原文 · ${esc(r.timecode||"定位")} ↗</a>`;
const brief=p=>"#/brief/"+enc(p.id)+"?person=1";
const blank=()=>({title:"",context:"",choices:"",alternative:"",question:"",id:null,revision:0,clips:[]});
const draftKey=d=>JSON.stringify([d.workspaceId,d.person.id,d.identity]);
const lock=({workspaceId,person,stamp})=>({workspaceId,personId:person.id,stamp});
const dots=r=>[r.date||"日期待核",r.title].filter(Boolean).map(esc).join(" · ");
const notes=[
  ["context","当时有哪些条件？","说的是哪一次？当时的目标、参与人、授权范围是什么？",600],
  ["choices","我理解的选择和代价","当时还能怎么做？哪些来自本人描述，哪些只是我的推测？",360],
  ["alternative","换一种解释","如果换成另一班次、流程或沟通方式，同一个人可能怎么做？",360]
];
function headings(d){
  const p=d.person;
  return `<div class="jy-id">
    <div><a href="${brief(p)}">← 员工简报</a><span> / </span><a href="#/brief">切换员工</a></div>
    <span>仅供复访准备 · 不进员工评价、简报、累计或模型</span></div>
    <div class="jy-heading">
      <h2>${esc(p.name)} <small>${esc([p.number,p.dept,p.team].filter(Boolean).join(" · ")||"工号和部门未登记")}</small></h2>
      <span>${p.active===null?"未登记名册 · ":p.active?"":"未在当前名册 · "}${d.sessions.length} 场可查发言</span></div>`;
}
function catalog(d){
  if(!d.cards.length)return "";
  return `<div class="jy-catalog">
    <button type="button" class="btn sm" data-jy-new>＋ 新对照</button>
    ${d.cards.map((c,i)=>`<button type="button" data-jy-card="${i}" class="btn sm" aria-pressed="false">${c.paused?"来源待核 · 重新选材":esc(c.title)} <small>第 ${c.revision} 版</small></button>`).join("")}
  </div>`;
}
function finder(d){
  const {conflict,duplicate,unresolved}=d.exclusions;
  return `<section class="card jy-find"><header>
      <h3>从本人说过的话里选</h3>
      <form data-jy-filter autocomplete="off">
        <select class="input" aria-label="限定访谈场次" name="session">
          <option value="">所有场次</option>
          ${d.sessions.map(x=>`<option value="${esc(x.id)}">${dots(x)} · ${x.count} 段</option>`).join("")}
        </select>
        <div class="row"><input type="search" name="query" aria-label="在本人原话中查找" class="input" maxlength="80" placeholder="试试当时用过的一个词">
          <button class="btn sm" type="submit">查找</button></div>
      </form>
      <details class="jy-counts"><summary>仅看可确认归属的发言</summary>
        <p>暂未列入的段落　归属冲突 ${conflict} · 同稿重复 ${duplicate} · 无法确认 ${unresolved}。不能据此推算经历次数或判断对方是否知情。分段不同或改写的转述请人工核对。</p></details></header>
      <div data-jy-results></div>
      <footer></footer></section>`;
}
function results(d,picked){
  return d.rows.map((r,i)=>{
    const checked=picked.some(x=>x.version===r.version);
    return `<article class="jy-line ${checked?"picked":""}">
      <p class="jy-title">${dots(r)}</p>
      <p class="jy-code">${esc(code(r))}</p>
      <p class="jy-words">${esc(r.text)}</p>
      <details><summary>前后文</summary>${neighbor("前一句",r.before)+neighbor("后一句",r.after)}</details>
      <div>${raw(r)}
        <button type="button" data-jy-pick="${i}" aria-pressed="${checked}" class="btn sm" ${!checked&&picked.length>=2?"disabled":""}>${checked?"已选 · 移开":"＋ 选这段"}</button></div>
    </article>`;
  }).join("")||`<div class="jy-empty">${d.total?"请重试这一页。":"这个范围没有可用发言。可换词、换场次，或先回原稿核对说话人。"}</div>`;
}
function picks(clips){
  const [a,b]=clips;
  const msg=!a?"选一段当时的发言，再决定要不要找一次不同的经历。":!b?"仅有一段，也可以先准备求证问题。":
    a.sessionId===b.sessionId||a.sourceKey===b.sourceKey?"来自同一份访谈，不能当作两次独立的经历。":
    a.date===b.date?"两段日期相同。要先核对是否在说同一件事。":
    "不同场次也可能讲的是同一件事。先核对时间、条件和当时的选择。";
  return `<div class="jy-instruction">${msg}</div><div class="jy-pair">${[0,1].map(i=>{
    const r=clips[i];
    if(!r)return `<div class="jy-placeholder"><b>${i?"另一次经历":"第一次选材"}</b>
      <p>${i?"可以留空，也可以找一个条件不同的情境。":"从左侧选择本人原话，回到当时的问法。"}</p></div>`;
    return `<article><header><b>${i?"B":"A"}</b>${esc(r.date||"日期待核")}<button class="btn sm" data-jy-remove="${i}" type="button">移开</button></header>
      ${neighbor("前一句",r.before)}<blockquote>${esc(r.text)}</blockquote>${neighbor("后一句",r.after)}${raw(r)}
    </article>`;
  }).join("")}</div>`;
}
function compose(){
  return `<form class="card jy-compose" data-jy-compose autocomplete="off">
    <div class="jy-controls"><h3>在什么条件下，选择会不同？</h3><span data-jy-mode></span></div>
    <div data-jy-pair></div>
    <label class="jy-field">对照的情境<input type="text" name="title" required maxlength="100" class="input" placeholder="例如，在会上提建议和会后单独反馈"></label>
    <details class="jy-thinking"><summary>写下自己的解释与反例 <small>选填 · 仅供自己回看</small></summary>
      ${notes.map(([k,label,hint,n])=>`<label class="jy-field">${label}<textarea class="textarea" name="${k}" rows="2" maxlength="${n}" placeholder="${hint}"></textarea></label>`).join("")}
    </details>
    <div data-jy-ask></div>
    <footer><label><input type="checkbox" data-jy-checked> 已核对本人发言、前后文与范围。我的解释仍需向本人求证。</label>
      <button type="submit" disabled class="btn primary">保存私人对照</button></footer>
    <div role="status" data-jy-info></div>
  </form>`;
}
function render(ctx,d){
  if(!d.person)return '<section class="card pad"><h2>先从员工简报选择一位同事</h2><p>打开个人简报，点「对照本人经历」核对当时的情境。</p><a href="#/brief">查看员工简报</a></section>';
  return `<div class="jy">${headings(d)}
    <div data-jy-notice class="banner warn" role="alert" hidden></div>
    <div data-jy-private>
      <div data-jy-recover class="banner warn" hidden>这里还有本页未保存的编辑。
        <button type="button" class="btn sm">恢复问句和选材</button></div>
      <div data-jy-cards>${catalog(d)}</div>
      <div class="jy-layout">${finder(d)}${compose()}</div>
    </div></div>`;
}
function mount(ctx,root,d){
  if(!d.person)return;
  const q=s=>root.querySelector(s),page=q("[data-jy-private]"),form=q("[data-jy-compose]");
  const check=q("[data-jy-checked]"),submit=form.querySelector("[type=submit]"),info=q("[data-jy-info]");
  const filter=q("[data-jy-filter]"),notice=q("[data-jy-notice]"),recover=q("[data-jy-recover]");
  let value=blank(),dirty=false,busy=false,showing=false,gone=false,stale=false;
  let currentPage=d,criteria={sessionId:"",query:""},askClose=null,request=0,review=0;
  const live=()=>!gone&&page.isConnected;
  const remember=()=>{
    if(!d.identity)return;
    drafts.set(draftKey(d),value);
    while(drafts.size>6)drafts.delete(drafts.keys().next().value);
  };
  const hide=message=>{
    if(stale||!live())return;
    if(dirty)remember();
    stale=true;request++;review++;dirty=false;
    askClose?.();askClose=null;
    page.replaceChildren();
    notice.textContent=message+" 需重新核对本人的身份与材料。";
    notice.insertAdjacentHTML("beforeend",' <button class="btn sm" type="button" data-action="route:reload">重新核对</button>');
    notice.hidden=false;
  };
  const verify=async()=>{
    if(!live()||stale||busy)return false;
    const snapshot=d;
    const result=await post(api,{op:"validate",...lock(snapshot)}).catch(()=>null);
    return live()&&!stale&&snapshot===d&&result?.ok===true;
  };
  async function reviewPage(){
    if(!live()||showing||busy||stale||document.hidden)return;
    const ticket=++review;
    page.hidden=true;
    const valid=await verify();
    if(ticket!==review||!live()||stale)return;
    if(!valid)return hide("原话、归属或私稿可能已改变，旧内容已收起。");
    page.hidden=false;
  }
  const update=()=>{
    const ok=!!(value.clips.length&&value.title.trim()&&value.question.trim()&&value.question.length<=240);
    submit.disabled=busy||stale||!check.checked||!ok||!dirty;
    check.disabled=busy||!ok||!dirty;
    info.textContent=!value.clips.length?"先选一到两段本人原话。":!ok?"填写情境和 240 字以内的提问后可以保存。":!dirty?"已保存在本机。":check.checked?"可以保存。":"核对后勾选确认。";
    q("[data-jy-mode]").textContent=dirty?"还没保存":value.revision?"已保存 · 第 "+value.revision+" 版":"新建";
  };
  const changed=()=>{
    dirty=true;check.checked=false;recover.hidden=true;
    update();
  };
  const highlight=()=>{
    root.querySelectorAll("[data-jy-pick]").forEach((b,i)=>{
      const on=value.clips.some(r=>r.version===currentPage.rows[i].version);
      b.setAttribute("aria-pressed",String(on));
      b.textContent=on?"已选 · 移开":"＋ 选这段";
      b.disabled=!on&&value.clips.length>=2;
      b.closest("article").classList.toggle("picked",on);
    });
    q("[data-jy-pair]").innerHTML=picks(value.clips);
  };
  function drawRows(){
    const {offset,total,pageSize}=currentPage;
    q("[data-jy-results]").innerHTML=results(currentPage,value.clips);
    q(".jy-find footer").innerHTML=`<button class="btn sm" type="button" data-jy-offset="${Math.max(0,offset-pageSize)}" ${offset<=0?"disabled":""}>上一页</button>
      <span>${total?offset+1+"–"+Math.min(total,offset+pageSize)+" / ":""}${total} 段</span>
      <button class="btn sm" type="button" data-jy-offset="${offset+pageSize}" ${offset+pageSize>=total?"disabled":""}>下一页</button>`;
  }
  function load(model=blank(),edited=false){
    value={...blank(),...model,clips:[...(model.clips||[])]};
    dirty=edited;
    for(const name of ["title",...notes.map(n=>n[0])])form.elements[name].value=value[name]||"";
    q(".jy-thinking").open=notes.some(([k])=>!!value[k]);
    check.checked=false;
    askClose?.();
    const host=q("[data-jy-ask]");
    host.replaceChildren();
    askClose=mountJourneyAsk(host,{
      question:value.question,maxLength:240,
      onChange(next){value.question=next;changed();},
      validate:verify,
      onStart(){showing=true;review++;check.checked=false;update();},
      onReturn(){showing=false;reviewPage();}
    });
    root.querySelectorAll("[data-jy-card]").forEach((b,i)=>b.setAttribute("aria-pressed",String(value.id===d.cards[i].id)));
    update();highlight();
  }
  async function search(offset=0){
    const ticket=++request;
    if(!offset)criteria={query:filter.elements.query.value.trim(),sessionId:filter.elements.session.value};
    const progress=q("[data-jy-results]");
    progress.setAttribute("aria-busy","true");
    try{
      const result=await post(api,{op:"search",...lock(d),...criteria,offset});
      if(!live()||stale||busy||ticket!==request)return;
      if(result.stamp!==d.stamp||result.person?.id!==d.person.id||result.workspaceId!==d.workspaceId)
        return hide("已切换资料。");
      currentPage=result;drawRows();progress.scrollTop=0;
    }catch(e){
      if(ticket===request&&live()&&!stale){
        if(e.status===409)return hide(errMessage(e));
        progress.textContent=errMessage(e);q(".jy-find footer").replaceChildren();
      }
    }finally{if(live()&&ticket===request)progress.removeAttribute("aria-busy");}
  }
  filter.onsubmit=e=>{e.preventDefault();search();};
  filter.elements.session.onchange=()=>search();
  filter.elements.query.onsearch=()=>{if(!filter.elements.query.value)search();};
  form.oninput=e=>{
    const k=e.target.name;
    if(!["title","context","choices","alternative"].includes(k))return;
    value[k]=e.target.value;changed();
  };
  check.onchange=update;
  form.onsubmit=async e=>{
    e.preventDefault();
    if(submit.disabled||busy||!dirty||!check.checked||stale||showing||!live())return;
    request++;review++;busy=true;page.inert=true;q("[data-jy-results]").removeAttribute("aria-busy");
    const {id,revision,title,context,choices,alternative,question,clips}=value;
    try{
      const result=await post(api,{op:"save",...lock(d),...(id?{id}:{}),revision,title,context,choices,alternative,question,
        clips:clips.map(x=>x.version),checked:true});
      if(!live())return;
      const saved=result.cards?.find(c=>id?c.id===id:!d.cards.some(r=>r.id===c.id));
      if(!saved||saved.paused||result.workspaceId!==d.workspaceId||result.person?.id!==d.person.id)
        return hide("无法确认保存结果。");
      drafts.delete(draftKey(d));
      d=result;
      q("[data-jy-cards]").innerHTML=catalog(d);
      load(saved);
      toastOk("已保存在本机。不会写进员工评价。");
    }catch(e){
      if(!live())return;
      if(e.status===409)return hide(errMessage(e));
      info.textContent=errMessage(e);
    }finally{busy=false;page.inert=false;if(live()&&!stale){update();if(page.hidden)reviewPage();}}
  };
  async function restore(stored){
    busy=true;request++;review++;page.inert=true;
    const {id,revision,clips}=stored;
    try{
      const result=await post(api,{op:"resume",personId:d.person.id,workspaceId:d.workspaceId,identity:d.identity,
        ...(id?{id}:{}),revision,clips:clips.map(c=>c.version)});
      if(!live())return;
      if(result.workspaceId!==d.workspaceId||result.identity!==d.identity||result.stamp!==d.stamp)
        return hide("核对时资料又有变化，请再次核对。");
      drafts.delete(draftKey(d));
      load(stored,true);
    }catch(e){
      if(!live())return;
      if(e.status===409){
        drafts.delete(draftKey(d));
        notice.hidden=false;
        notice.textContent="人员、原话或已保存版本已经变化，不能沿用上次未保存的编辑。请按当前资料重新选材。";
      }else{
        recover.hidden=false;
        notice.hidden=false;notice.textContent=errMessage(e);
      }
    }finally{busy=false;page.inert=false;if(live()&&!stale){update();if(page.hidden)reviewPage();}}
  }
  const okToLeave=async()=>!dirty||await confirmDialog({title:"切换对照？",message:"当前还没有保存的问句、解释与选材会被替换。",confirmText:"切换"});
  page.onclick=async e=>{
    const b=e.target.closest("button");
    if(!b||b.disabled||busy||showing||stale)return;
    const k=b.dataset;
    if(recover.contains(b)&&recover.hidden)return;
    if("jyOffset" in k)return search(Number(k.jyOffset));
    if("jyPick" in k||"jyRemove" in k){
      const x="jyPick" in k?currentPage.rows[k.jyPick]:value.clips[k.jyRemove];
      if(!x)return;
      if(value.clips.some(r=>r.version===x.version))value.clips=value.clips.filter(r=>r.version!==x.version);
      else if(value.clips.length<2)value.clips.push(x);
      highlight();changed();
    }
    if("jyCard" in k||"jyNew" in k||recover.contains(b)){
      if(!await okToLeave()||!live()||stale)return;
      recover.hidden=true;
      const stored=drafts.get(draftKey(d)),c=d.cards[k.jyCard];
      if(recover.contains(b)&&stored)return restore(stored);
      drafts.delete(draftKey(d));
      if(c?.paused){
        load({...blank(),id:c.id,revision:c.revision});
        q("[data-jy-mode]").textContent="来源已变 · 请重新选材";
      }else load(c);
    }
  };
  const warn=e=>{if(dirty&&!stale){e.preventDefault();e.returnValue="";}};
  const conceal=()=>{
    if(!live()||stale||showing)return;
    check.checked=false;update();
    if(document.hidden)page.hidden=true;
  };
  const onVisible=()=>document.hidden?conceal():reviewPage();
  const events=new AbortController(),options={signal:events.signal};
  window.addEventListener("focus",reviewPage,options);
  window.addEventListener("blur",conceal,options);
  document.addEventListener("visibilitychange",onVisible,options);
  window.addEventListener("beforeunload",warn,options);
  ctx.onCleanup(()=>{
    if(!stale&&dirty&&!busy)remember();
    gone=true;events.abort();request++;review++;askClose?.();
  });
  drawRows();load();
  recover.hidden=!drafts.has(draftKey(d));
}
export const journeyView={
  title:"对照本人经历",subtitle:"先找具体情境，再把自己的理解交还给当事人核对",
  async load(ctx){
    if(!ctx.query.person)return {};
    const d=await get(api+"?person="+enc(ctx.query.person));
    if(d.person?.id!==ctx.query.person||state.workspaceId!==d.workspaceId)throw Error("人员或资料库已变化，请从员工简报重新进入。");
    return d;
  },render,mount
};
