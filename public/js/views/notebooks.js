import {get,post,icon,esc,toastErr,confirmDialog,errMessage} from "../core.js";
import {beginNotebook,localDay,localTime,notebookPath} from "../notebookStart.js";

const api="/api/notebooks";
const origin={scene:"场景提纲",study:"专题提纲",brief:"访谈简报",manual:"自由记录",followup:"复访问题",recovery:"独立副本"};
const pad=i=>String(i+1).padStart(2,"0");
const empty=()=>({text:"",note:"",asked:false,follow:false,next:""});
const savedAt=book=>localTime(new Date(book.updated_at));
const updated=book=>{
  const d=new Date(book.updated_at);
  const day=d.toDateString()===new Date().toDateString()?"今天":d.toLocaleDateString("zh-CN");
  return day+" "+localTime(d);
};
const privacy="私人手记仅在本机保存，不关联员工或转写，不参与累计和模型分析。";
const prompts=[
  "能从最近一次说起，带我走一遍当时的过程吗？",
  "你当时考虑了哪些选择？",
  "有没有一次情况不同？当时发生了什么？",
  "你希望我下次做出怎样的调整？"
];

function index(rows){
  return `<div class="nb-page nb-library">
    <header class="nb-line">
      <div><h2>每场面谈，单独记一份</h2><p>从提纲带入问题，或直接开始速记。${privacy}</p></div>
      <a class="btn" href="#/prepare">从提纲开始</a>
      <button class="btn primary" data-nb-create>${icon("plus",16)} 空白手记</button>
    </header>
    ${rows.length?`<div class="nb-line nb-search">
      <input class="input" type="search" aria-label="查找手记" placeholder="按标题或面谈日期查找" data-nb-find>
      <label><input type="checkbox" data-nb-pending> 只看待补问</label>
      <span data-nb-total></span>
    </div><div data-nb-list></div>`:
    `<div class="nb-first card"><strong>还没有保存的手记</strong>
      <p>面谈时在每个问题下记要点，勾选需要补问的地方。会后写下新的问法，就能开始下一场。</p></div>`}
  </div>`;
}
function mountIndex(root,rows,workspaceId){
  root.querySelector("[data-nb-create]").onclick=()=>beginNotebook({workspaceId});
  if(!rows.length)return;
  const find=root.querySelector("[data-nb-find]"),pending=root.querySelector("[data-nb-pending]");
  const show=()=>{
    const key=find.value.trim().toLowerCase();
    const filtered=rows.filter(b=>(!pending.checked||b.pending) && (b.title+" "+b.date).toLowerCase().includes(key));
    root.querySelector("[data-nb-total]").textContent=filtered.length+" 场";
    root.querySelector("[data-nb-list]").innerHTML=filtered.map(b=>`<a class="nb-entry" href="${notebookPath(b.id)}">
      <time>${esc(b.date)}</time><div><strong>${esc(b.title)}</strong>
      <small>${origin[b.origin]} · ${esc(updated(b))} 保存</small></div>
      <span>已问 ${b.asked} / ${b.total}</span><span>${b.noted} 条笔记</span>
      <span class="${b.pending?"nb-amber":""}">${b.pending?"待补问 "+b.pending:""}</span>${icon("chevronRight",16)}
    </a>`).join("")||'<p class="nb-first">没有匹配的手记。可以换个关键词或取消筛选。</p>';
  };
  find.oninput=pending.onchange=show;
  show();
}
function field(r,i,k,label,limit,n,placeholder){
  return `<textarea spellcheck="false" autocomplete="off" class="textarea nb-${k}" data-field="${k}" rows="${n}" maxlength="${limit}" aria-label="第 ${i+1} 题${label}" placeholder="${placeholder}">${esc(r[k])}</textarea>`;
}
function card(r,i){
  return `<article class="card nb-card" data-row="${i}">
    <div class="nb-line">
      <b>第 ${pad(i)} 问</b><span class="spacer"></span>
      <label><input type="checkbox" data-field="asked" ${r.asked?"checked":""}> 已问</label>
      <label class="nb-follow"><input type="checkbox" data-field="follow" ${r.follow?"checked":""}> 待补问</label>
    </div>
    ${field(r,i,"text","问题",3000,2,"输入问题或话题…")}
    <div class="nb-line nb-caption">
      <span>私人速记</span><span class="spacer"></span>
      <button type="button" class="btn sm ghost" data-insert>插入当前时间</button>
    </div>
    ${field(r,i,"note","笔记",30000,7,"记录具体事例，分开写下对方的说法和你的疑问…")}
    <div class="nb-next-box" ${r.follow?"":"hidden"}>
      <div class="nb-line"><strong>下次可以这样问</strong><span>先写开放问题，留出不同回答的空间。</span></div>
      ${field(r,i,"next","下次问法",3000,2,"新场次只带入这里写的新问题…")}
      <div class="nb-prompts">${["回到现场","了解选择","找反例","请对方反馈"].map((v,j)=>`<button type="button" title="${esc(prompts[j])}" data-prompt="${j}">＋ ${v}</button>`).join("")}</div>
    </div>
    <div class="nb-turn nb-line">
      <button type="button" class="btn" data-prev ${i?"":"disabled"}>← 上一问</button>
      <span>⌘ / Ctrl + Enter 继续</span>
      <button type="button" class="btn primary" data-go>下一问 →</button>
    </div>
  </article>`;
}
function editor(book){
  return `<section class="nb-page nb-editor">
    <header>
      <div class="nb-line">
        <a href="#/notebooks">← 全部手记</a><span>${origin[book.origin]}</span>
        <span class="spacer"></span>
        <span role="status" data-nb-status></span>
        <button class="btn sm" data-nb-save>立即保存</button>
      </div>
      <div class="nb-line nb-title">
        <input class="input" maxlength="120" autocomplete="off" data-book="title" aria-label="手记标题" value="${esc(book.title)}">
        <label>面谈日期 <input class="input" type="date" data-book="date" value="${esc(book.date)}" required></label>
      </div>
      <p>${privacy} 修改自动保存。</p>
      <div class="banner warn" data-nb-conflict hidden>
        <div><strong>另一窗口修改了这份手记</strong><p>现在显示本窗口的草稿，已暂停自动保存。可分别保留两份，再核对差异。</p>
          <div class="nb-line"><button class="btn sm" data-nb-fork>保留本页副本</button>
          <button class="btn sm ghost" data-nb-revert>查看已存版</button></div>
        </div>
      </div>
    </header>
    <div class="nb-toolbar nb-line">
      <div class="nb-modes"><button data-mode="live" aria-pressed="true">逐题速记</button><button data-mode="review" aria-pressed="false">会后整理</button></div>
      <span data-progress></span><span class="spacer"></span>
      <button class="btn" data-nb-add>${icon("plus",15)} 加一问</button>
      <button class="btn primary" data-nb-follow disabled>准备复访</button>
    </div>
    <div class="nb-desk">
      <aside>
        <div class="nb-tabs"><button data-filter="all" aria-pressed="true">全部</button><button data-filter="follow" aria-pressed="false">待补问</button><button data-filter="unasked" aria-pressed="false">未问</button></div>
        <nav data-nb-nav aria-label="切换问题"></nav>
        <p data-nb-hint></p>
      </aside>
      <div class="nb-main"></div>
    </div>
  </section>`;
}

function mountBook(ctx,root,initial,workspaceId){
  const q=selector=>root.querySelector(selector);
  const key="cdd.notebook.v1:"+initial.id+":"+workspaceId;
  const status=q("[data-nb-status]"),saveBtn=q("[data-nb-save]"),follow=q("[data-nb-follow]");
  const now=()=>({title:book.title,date:book.date,rows:book.rows});
  let book=initial,dirty=false,conflict=false,busy=false,stored=null,timer,live=true;
  let mode="live",filter="all",pos=0,reviewDraft=false;
  function message(text,warn=false){status.textContent=text;status.classList.toggle("nb-amber",warn);}
  function clearDraft(){
    try{if(stored && sessionStorage.getItem(key)===stored)sessionStorage.removeItem(key);}catch{}
    stored=null;
  }
  function draft(){
    if(!live || !workspaceId)return;
    try{
      const data=JSON.stringify({workspaceId,id:book.id,revision:book.revision,...now()});
      sessionStorage.setItem(key,data);
      stored=data;
    }catch{stored=null;}
  }
  function restore(){
    try{
      stored=sessionStorage.getItem(key);
      if(!stored)return;
      const d=JSON.parse(stored);
      if(!d || !workspaceId || d.workspaceId!==workspaceId || d.id!==initial.id || !Number.isSafeInteger(d.revision) || d.revision<1 ||
        typeof d.title!=="string" || typeof d.date!=="string" || !Array.isArray(d.rows) || !d.rows.length ||
        !d.rows.every(r=>r && ["text","note","next"].every(k=>typeof r[k]==="string") &&
        typeof r.follow==="boolean" && typeof r.asked==="boolean"))return;
      if(d.title===book.title && d.date===book.date && JSON.stringify(d.rows)===JSON.stringify(book.rows))return clearDraft();
      book={...initial,title:d.title,date:d.date,revision:d.revision,rows:d.rows};
      dirty=reviewDraft=true;
      conflict=d.revision!==initial.revision;
    }catch{}
  }
  function state(){
    q("[data-nb-conflict]").hidden=!conflict;
    saveBtn.disabled=conflict||busy||!dirty;
    const ready=book.rows.filter(r=>r.follow && r.next.trim()).length;
    follow.disabled=conflict||busy||!ready;
    follow.textContent=ready?"准备复访 · "+ready+" 问":"准备复访";
    q("[data-nb-hint]").textContent=ready?"仅带入打勾后写好的 "+ready+" 个新问题，原笔记会留在这里。":"勾选「待补问」，写下新的问法，即可准备复访。";
  }
  function schedule(){clearTimeout(timer);timer=setTimeout(save,850);}
  function changed(){
    reviewDraft=false;
    dirty=true;
    draft();
    clearTimeout(timer);
    if(!conflict && !busy)schedule();
    message(conflict?"本页草稿未合并":stored?"等待自动保存…":"无法暂存，请勿关闭页面",conflict||!stored);
    state();
  }
  async function save(){
    clearTimeout(timer);
    if(conflict || busy)return false;
    if(!dirty)return true;
    if(!book.title.trim() || !book.date){
      message("请补全标题和日期",true);
      return false;
    }
    busy=true;
    state();
    message("正在保存…");
    const snapshot=JSON.stringify(now());
    try{
      if(!workspaceId)throw Error("暂时无法确认当前资料库，请刷新后重试。");
      const result=await post(api,{op:"edit",id:book.id,workspaceId,revision:book.revision,...now()});
      book.revision=result.book.revision;
      book.updated_at=result.book.updated_at;
      dirty=JSON.stringify(now())!==snapshot;
      if(!dirty){
        clearDraft();
        message("已保存 · "+savedAt(book));
      }else if(live){
        draft();
        schedule();
      }
      return !dirty;
    }catch(err){
      if(err.status===409 && err.data?.ok===false)conflict=true;
      message(conflict?"本页草稿未合并":"未保存 · "+(stored?"本标签页已暂存":"请勿关闭，保留输入"),true);
      if(live && !conflict)toastErr(errMessage(err));
      return false;
    }finally{busy=false;state();}
  }
  function nav(){
    const counts={asked:0,follow:0};
    const items=book.rows.map((r,i)=>{
      if(r.asked)counts.asked++;
      if(r.follow)counts.follow++;
      if(filter==="follow"&&!r.follow || filter==="unasked"&&r.asked)return "";
      return `<button data-jump="${i}" aria-current="${i===pos}">
        <span>${pad(i)}</span><b>${esc(r.text.trim().slice(0,120)||"自由记录")}</b>
        <small>${r.asked?"已问":""}${r.note.trim()?r.asked?" · 已记":"已记":""}${r.follow?'<strong>补问</strong>':""}</small>
      </button>`;
    }).join("");
    const menu=q("[data-nb-nav]");
    const y=menu.scrollTop;
    menu.innerHTML=items||'<p>没有符合条件的问题。</p>';
    menu.scrollTop=y;
    q("[data-progress]").textContent="已问 "+counts.asked+" / "+book.rows.length+"　待补问 "+counts.follow;
    for(const btn of root.querySelectorAll("[data-filter]"))btn.setAttribute("aria-pressed",btn.dataset.filter===filter);
    state();
  }
  function display(focus){
    root.classList.toggle("nb-review",mode==="review");
    for(const b of root.querySelectorAll("[data-mode]"))b.setAttribute("aria-pressed",b.dataset.mode===mode);
    for(const c of root.querySelectorAll("[data-row]")){
      c.hidden=mode!=="review" && Number(c.dataset.row)!==pos;
      c.querySelector("[data-go]").textContent=Number(c.dataset.row)===book.rows.length-1?"会后整理 →":"下一问 →";
    }
    q("[data-nb-add]").disabled=book.rows.length>=120;
    nav();
    if(focus){
      const target=q('[data-row="'+pos+'"]');
      target.querySelector(focus).focus({preventScroll:true});
      target.scrollIntoView({block:"nearest"});
    }
  }
  function draw(){
    q("[data-book=title]").value=book.title;
    q("[data-book=date]").value=book.date;
    q(".nb-main").innerHTML=book.rows.map(card).join("");
    pos=Math.max(0,book.rows.findIndex(r=>!r.asked));
    display();
    message(dirty?"已恢复本标签页草稿，请核对":"已保存 · "+savedAt(book),dirty);
  }
  function move(i){
    if(i<0)return;
    if(i>=book.rows.length){mode="review";display();return;}
    pos=i;
    display(".nb-note");
  }
  function insert(field,text){
    const pos=field.selectionEnd;
    const prefix=pos && !/\s/.test(field.value[pos-1])?"\n":"";
    if(field.value.length+prefix.length+text.length>field.maxLength)return toastErr("内容已到上限，请加一问继续。");
    field.setRangeText(prefix+text,pos,pos,"end");
    field.focus();field.dispatchEvent(new Event("input",{bubbles:true}));
  }
  root.oninput=e=>{
    const f=e.target,k=f.dataset.field,meta=f.dataset.book;
    if(meta){book[meta]=f.value;changed();return;}
    if(!k)return;
    const row=f.closest("[data-row]"),i=Number(row.dataset.row),r=book.rows[i];
    pos=i;
    const wasNoted=!!r.note.trim();
    r[k]=f.type==="checkbox"?f.checked:f.value;
    if(k==="follow")row.querySelector(".nb-next-box").hidden=!r.follow;
    changed();
    if(k!=="next" && (k!=="note" || wasNoted!==!!r.note.trim()))nav();
  };
  root.onclick=async e=>{
    const btn=e.target.closest("button");
    if(!btn || btn.disabled)return;
    const x=btn.dataset;
    const row=btn.closest("[data-row]"),i=Number(row?.dataset.row);
    if(x.mode){mode=x.mode;display();}
    if(x.filter){filter=x.filter;nav();}
    if("jump" in x)move(Number(x.jump));
    if("prev" in x)move(i-1);
    if("go" in x)move(i+1);
    if("insert" in x)insert(row.querySelector(".nb-note"),"["+localDay()+" "+localTime()+"] ");
    if("prompt" in x)insert(row.querySelector(".nb-next"),prompts[Number(x.prompt)]);
    if("nbAdd" in x){
      filter="all";pos=book.rows.push(empty())-1;
      q(".nb-main").insertAdjacentHTML("beforeend",card(book.rows[pos],pos));
      changed();display(".nb-text");
    }
    if("nbSave" in x)await save();
    if("nbFollow" in x){
      if(!await save()|| !live)return;
      const from=structuredClone(book);
      beginNotebook({workspaceId,from,validate:async()=>live && !dirty && !busy && !conflict && book.revision===from.revision});
    }
    if("nbFork" in x){
      const snapshot=JSON.stringify(now());
      beginNotebook({workspaceId,origin:"recovery",...structuredClone(now()),validate:async()=>live && JSON.stringify(now())===snapshot,
        after:()=>{dirty=false;clearDraft();}});
    }
    if("nbRevert" in x){
      try{
        const {book:current,workspaceId:other}=await get(api+"/"+book.id);
        if(!workspaceId || other!==workspaceId)return toastErr("资料库已切换，请回到原资料库继续。");
        if(!live)return;
        const yes=await confirmDialog({title:"已存版 · "+current.title,message:"以下是本机已存的内容。如果需要保留两版，请取消并选择「保留本页副本」。",
          html:`<ol class="nb-preview">${current.rows.map(r=>`<li>${esc(r.text)}<p>${esc(r.note)}</p>${r.follow?"待补问　":""}${esc(r.next)}</li>`).join("")}</ol>`,
          confirmText:"放弃当前草稿，载入已存版",danger:true});
        if(!yes||!live)return;
        clearDraft();
        book=current;
        conflict=dirty=false;filter="all";draw();
      }catch(err){toastErr(errMessage(err));}
    }
  };
  const unload=e=>{if(dirty){e.preventDefault();e.returnValue="";}};
  const keydown=e=>{
    if(e.isComposing || !(e.ctrlKey||e.metaKey) || document.querySelector(".backdrop"))return;
    if(e.key.toLowerCase()==="s"){e.preventDefault();save();}
    if(e.key==="Enter" && mode==="live" && root.contains(e.target)){e.preventDefault();move(pos+1);}
  };
  window.addEventListener("beforeunload",unload);
  window.addEventListener("keydown",keydown);
  ctx.onCleanup(()=>{
    live=false;clearTimeout(timer);
    window.removeEventListener("beforeunload",unload);
    window.removeEventListener("keydown",keydown);
    if(dirty && !busy && !conflict && !reviewDraft)void save();
  });
  restore(); draw();
}

export const notebooksView={
  title:"面谈手记",
  subtitle:"私人速记与会后补问",
  load(ctx){return get(ctx.params.id?api+"/"+encodeURIComponent(ctx.params.id):api);},
  render(ctx,d){return d.book?editor(d.book):index(d.rows);},
  mount(ctx,root,d){
    const page=root.querySelector(".nb-page");
    return d.book?mountBook(ctx,page,d.book,d.workspaceId):mountIndex(page,d.rows,d.workspaceId);
  }
};
