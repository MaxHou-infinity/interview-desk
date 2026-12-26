import { api, esc, icon, errMessage, state, runAction, closeAllLayers } from "./core.js";
import { navigate } from "./router.js";

const COMMANDS = [
  { title:"工作地图", sub:"从一个工作问题找到接下来的操作", href:"/start", icon:"split", alias:"上手 教程 指引 路线 帮助 入口" },
  { title:"退单翻倍，该培训吗？", sub:"听交接双方的说法，查业务口径，练一次建议", href:"/start?case=handover", icon:"scale", alias:"实战 案例 业务诊断 培训" },
  { title:"订单构成与异常率", sub:"按同一种构成对比两期异常率", href:"/mix", icon:"scale", alias:"分组 结构 辛普森 业务 试算 订单" },
  { title:"算一笔业务账", sub:"对比两期的工作量和返工率，估算可节省的工时", href:"/capacity", icon:"scale", alias:"成本 回报 测算 业务 订单 异常率 工时 返工" },
  { title:"难谈的那句话", sub:"试一句回应，再从对方的位置听一遍", href:"/lab", icon:"message", alias:"管理 对话 演练 隐私 定性 授权 修复 转岗 离职 升职 组长 职业发展 承诺 加班 沉默" },
  { title:"冲突核对", sub:"分开核对两条说法和各自的版本", href:"/conflicts", icon:"scale", alias:"澄清 对照 口径" },
  { title:"一单一交接", sub:"对照双方的约定、交出和收到的内容", href:"/handoffs", icon:"split", alias:"交付 流程 断点 上下游 复盘" },
  { title:"业务约定", sub:"核对会上决定、进度、交付或暂缓再议", href:"/agreements", icon:"target", alias:"会议 落实" },
  { title:"看自己的变化", sub:"回看多场问答，安排一个练习周期", href:"/growth", icon:"max", alias:"管理成长 趋势 自评" },
  { title:"我的一周", sub:"按日看约访、行动、反馈和回看", href:"/week", icon:"calendar", alias:"日程 周计划" },
  { title:"同题走访", sub:"按一组共同问题听取不同岗位的经历", href:"/rounds", icon:"users" },
  { title:"对照本人经历", sub:"从员工简报选择本人，再选两段原话", href:"/brief", icon:"person", alias:"复访 情境" },
  { title:"业务讨论稿", sub:"从跨场研究选择专题，再点准备业务讨论稿", href:"/studies", icon:"book", alias:"投屏 汇报" },
  { title:"两种解释", sub:"对照想法、反例与待核条件", href:"/hypotheses", icon:"scale" },
  { title:"复述与纠偏", sub:"核对我听到的和对方真正想表达的", href:"/echo", icon:"max" },
  { title: "访谈取样", sub: "看专题还缺哪些视角，安排下一场访谈", href: "/sampling", icon: "users" },
  { title: "业务观察", sub: "核对观察口径与前后两期数据", href: "/measures", icon: "scale" },
  { title: "练习复测", sub: "回到前后两场问答，看自己做了什么改变", href: "/practice", icon: "max" },
  { title: "反馈记录", sub: "记录进度、向对方反馈与回访", href: "/feedback", icon: "message" },
  { title: "面谈手记", sub: "只留本机的笔记和下一次追问", href: "/notebooks", icon: "edit" },
  { title: "跨场对照", sub: "对比两个时间段或部门的原话", href: "/compare", icon: "scale" },
  { title:"试排下一轮", sub:"比较团队覆盖缺口，试排有限访谈名额", href:"/coverage?plan=1", icon:"users", alias:"取样 补访 安排 名额" },
  { title: "访谈覆盖", sub: "看看还有哪些视角没听到", href: "/coverage", icon: "users" },
  { title: "跨场研究", sub: "对照原话与反例，设计一次小试验", href: "/studies", icon: "split" },
  { title: "管理复盘", sub: "回看自己的提问，选择下一次练习", href: "/coach", icon: "max" },
  { title: "准备访谈提纲", sub: "选择场景、编辑提问、记录要点", href: "/prepare", icon: "book" },
  { title: "员工简报", sub: "复访前查看上次记录", href: "/brief", icon: "users" },
  { title: "待澄清与冲突标记", sub: "查看人工标记，回到原场核对", href: "/clarifications", icon: "pending" },
  { title: "去总览", sub: "最近访谈、待办", href: "/overview", icon: "overview" },
  { title: "去场次列表", sub: "导入、分析、回收站", href: "/sessions", icon: "sessions" },
  { title: "去事实库", sub: "跨场次检索事实与判断", href: "/items", icon: "items" },
  { title: "去部门视角", sub: "业务事实、可能冲突、待澄清", href: "/insights/dept", icon: "dept" },
  { title: "去员工视角", sub: "按人看事实、判断与说法变化", href: "/insights/person", icon: "person" },
  { title: "去 访谈人 本人视角", sub: "分数趋势、做得好的点、承诺", href: "/insights/max", icon: "max" },
  { title: "去待确认", sub: "疑似同一人、未匹配说话人", href: "/pending", icon: "pending" },
  { title: "去花名册", sub: "导入刷新、预览差异", href: "/roster", icon: "roster" },
  { title: "去历史材料", sub: "临时查看、试算、原样纳入", href: "/history", icon: "history" },
  { title: "去版本记录", sub: "修改归档与恢复", href: "/versions", icon: "versions" },
  { title: "去设置", sub: "加权占比、agy、备份", href: "/settings", icon: "settings" },
  { title: "导入文字稿", sub: "拖入 TXT / Markdown", action: "import:open", icon: "upload" },
  { title: "切换试算视图", sub: "把历史临时查看场次并入计算（不写库）", action: "sandbox:toggle", icon: "eye" },
  { title: "切换深浅色", action: "theme:toggle", icon: "moon" },
  { title: "键盘快捷键", action: "shortcuts:open", icon: "info" },
];
const filters=[
  ["all","全部"],["command","功能"],["person","员工"],["study","专题"],["session","访谈"],["item","条目"],["insight","洞察"],["analysis","分析稿"],["pending","待确认"]
];
const iconFor={session:"message",item:"items",person:"person",analysis:"book",pending:"pending",insight:"sparkles",study:"split"};
const headingFor={session:"访谈记录",item:"已纳入条目",person:"人员名册",analysis:"单场分析稿 · 需回原文核对",pending:"待确认记录",insight:"已确认洞察",study:"研究专题"};
let dialog=null;
const compact=x=>x.normalize("NFKC").trim().toLowerCase();
const commands=term=>{
  const words=compact(term).split(/\s+/);
  return COMMANDS.filter(c=>{
    const text=compact(c.title+" "+(c.sub||"")+" "+(c.alias||""));
    return words.every(w=>text.includes(w));
  }).map(c=>({...c,command:true,kind:"功能"}));
};
function markup(){
  return `<div class="backdrop" id="paletteBackdrop"><div class="palette" role="dialog" aria-modal="true" aria-label="查找资料和功能">
    <div class="palette-input">${icon("search",18)}
      <input id="paletteInput" role="combobox" aria-label="搜索内容" aria-controls="paletteList"
        aria-expanded="true" aria-autocomplete="list" placeholder="找员工、访谈、原话或功能" maxlength="120" autocomplete="off" spellcheck="false" />
      <button type="button" class="btn sm" data-pl-close aria-label="关闭搜索">Esc</button></div>
    <div class="pl-filters" role="group" aria-label="检索范围">${filters.map(([k,name])=>`<button type="button" data-pl-filter="${k}" aria-pressed="${k==="all"}">${name}</button>`).join("")}</div>
    <div class="pl-meta"><span data-pl-status role="status"></span>
      <label><input type="checkbox" data-pl-text> 显示片段</label></div>
    <div class="palette-list" id="paletteList" role="listbox" aria-label="结果"></div>
    <div class="palette-foot"><span>↑ ↓ 选择</span><span>↵ 打开</span><span>只找功能时，先输入 &gt;</span></div>
  </div></div>`;
}

export function closePalette(){dialog?.close();}
export function isPaletteOpen(){return !!dialog;}
export {closeAllLayers};
export function openPalette(){
  const root=document.getElementById("paletteRoot");
  if(!root||dialog||document.querySelector("[data-guide-stage],.modal,.drawer"))return;
  const opener=document.activeElement,app=document.getElementById("app"),inert=app?.inert;
  root.innerHTML=markup();
  const q=s=>root.querySelector(s),input=q("#paletteInput"),list=q("#paletteList");
  const status=q("[data-pl-status]"),show=q("[data-pl-text]");
  const events=new AbortController(),listen=(node,kind,fn)=>node.addEventListener(kind,fn,{signal:events.signal});
  const self=dialog={close};
  let mode="all",items=[],groups=[],idx=-1,seq=0,timer,flight,composing=false;
  const live=()=>dialog===self&&input.isConnected;
  if(app)app.inert=true;
  function cancel(){
    seq++;clearTimeout(timer);flight?.abort();flight=null;
  }
  function close(){
    if(dialog!==self)return;
    cancel();events.abort();dialog=null;
    groups=[];items=[];root.replaceChildren();
    if(app)app.inert=!!inert;
    if(opener?.isConnected)opener.focus({preventScroll:true});
  }
  function reset(message){
    groups=[];items=[];idx=-1;list.replaceChildren();
    input.removeAttribute("aria-activedescendant");
    list.setAttribute("aria-busy","false");status.textContent=message;
  }
  function move(next){
    if(!items.length)return;
    idx=Math.max(0,Math.min(next,items.length-1));
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected","false");
    const line=q("#pl-item-"+idx);
    line.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",line.id);
    line.scrollIntoView({block:"nearest"});
  }
  function paint(keep=false){
    items=[];list.setAttribute("aria-busy","false");
    list.innerHTML=groups.map(g=>`<div role="group" aria-label="${esc(g.label)}">
      <div class="palette-group" aria-hidden="true">${esc(g.label)}</div>
      ${g.items.map(it=>{
        const i=items.push(it)-1;
        return `<div id="pl-item-${i}" class="palette-item" role="option" aria-selected="false" data-i="${i}">
          <span class="dim">${icon(it.icon||"search",16)}</span>
          <div class="pi-main"><div class="pi-title">${esc(!show.checked&&it.safeTitle?it.safeTitle:it.title)}</div>
          ${it.sub?`<div class="pi-sub">${esc(it.sub)}</div>`:""}
          ${show.checked&&it.snippet?`<div class="pi-sub pl-excerpt">${esc(it.snippet)}</div>`:""}</div>
          <span class="pi-kind">${esc(it.kind)}</span>
        </div>`;
      }).join("")}</div>`).join("");
    if(!items.length){
      input.removeAttribute("aria-activedescendant");
      list.innerHTML='<div class="palette-empty">没有匹配的内容。试试更短的词，或切换检索范围。</div>';
      idx=-1;return;
    }
    if(!keep)list.scrollTop=0;
    move(keep?idx:0);
  }
  function choose(i){
    const it=items[i];
    if(!it||!live()||composing||document.querySelector("[data-guide-stage]"))return;
    if(!it.command&&!/^#\/[a-z]/.test(it.href||""))return;
    close();
    if(it.href)navigate(it.href);
    else if(it.command&&it.action)runAction(it.action);
  }
  function search(){
    cancel();
    const id=seq,raw=input.value.trim(),command=raw.startsWith(">")||raw.startsWith("＞");
    const term=command?raw.slice(1).trim():raw,scope=command?"command":mode;
    root.querySelectorAll("[data-pl-filter]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.plFilter===scope)));
    reset("");
    if(composing){status.textContent="完成拼写后查找";return;}
    if(!term&&scope!=="all"&&scope!=="command"){
      status.textContent="请输入关键词";
      list.innerHTML='<div class="palette-empty">按所选范围查找。不会搜索手记或个人解释。</div>';
      return;
    }
    const matches=scope==="all"||scope==="command"?commands(term):[];
    const local=matches.length?[{label:"快捷操作",items:matches}]:[];
    if(!term||scope==="command"){
      groups=local;
      status.textContent=term?`找到 ${matches.length} 个功能`:"输入内容开始查找";
      paint();return;
    }
    status.textContent="正在本机查找…";list.setAttribute("aria-busy","true");
    timer=setTimeout(async()=>{
      if(!live()||id!==seq)return;
      flight=new AbortController();
      const limit=scope==="all"?6:25;
      try{
        const body={q:term,limit,sandbox:!!state.sandbox,...(scope==="all"?{}:{kinds:[scope]})};
        const data=await api("/api/search",{method:"POST",body:JSON.stringify(body),signal:flight.signal});
        if(!live()||id!==seq||composing||input.value.trim()!==raw)return;
        if(!Array.isArray(data.groups)||data.query!==term)throw new Error("检索结果与当前请求不一致。");
        const hits=data.groups.filter(g=>Object.hasOwn(iconFor,g.kind)).map(g=>({
          label:headingFor[g.kind],
          items:g.items.map(r=>({title:r.title,safeTitle:r.safeTitle,sub:r.sub,snippet:r.snippet,href:r.href,kind:filters.find(([key])=>key===g.kind)[1],icon:iconFor[g.kind]}))
        }));
        groups=[...hits,...local];
        status.textContent=`显示 ${data.total} 条资料${matches.length?" · "+matches.length+" 个功能":""}，每类上限 ${limit} 条`;
        paint();
      }catch(e){
        if(!live()||id!==seq)return;
        reset("检索未完成。可修改关键词后重试。");
        list.innerHTML=`<div class="palette-empty">${esc(errMessage(e))}</div>`;
      }
    },155);
  }
  listen(input,"compositionstart",()=>{composing=true;search();});
  listen(input,"compositionend",()=>{composing=false;search();});
  listen(input,"input",search);
  listen(show,"change",()=>{if(items.length)paint(true);input.focus();});
  listen(root,"click",e=>{
    const b=e.target.closest("button");
    if(b?.hasAttribute("data-pl-filter")){
      mode=b.dataset.plFilter;
      if(mode!=="command")input.value=input.value.replace(/^\s*[>＞]\s*/,"");
      search();input.focus();
    }else if(b?.hasAttribute("data-pl-close"))close();
    else{
      const el=e.target.closest(".palette-item");
      if(el&&list.contains(el))choose(Number(el.dataset.i));
    }
  });
  listen(q("#paletteBackdrop"),"mousedown",e=>{if(e.target.id==="paletteBackdrop")close();});
  listen(root,"keydown",e=>{
    if(e.isComposing||composing||e.keyCode===229)return;
    if(e.key==="Escape"){e.preventDefault();close();return;}
    if(e.key==="Tab"){
      const buttons=[...root.querySelectorAll("button,input")],first=buttons[0],last=buttons.at(-1);
      if(e.shiftKey&&e.target===first||!e.shiftKey&&e.target===last){e.preventDefault();(e.shiftKey?last:first).focus();}
      return;
    }
    if(e.target!==input)return;
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();move(idx+(e.key==="ArrowDown"?1:-1));}
    else if(e.key==="Enter"){e.preventDefault();choose(idx);}
  });
  listen(window,"hashchange",close);
  listen(window,"blur",()=>{if(!document.querySelector("[data-guide-stage]"))close();});
  listen(document,"visibilitychange",()=>{if(document.hidden)close();});
  search();input.focus();
}
