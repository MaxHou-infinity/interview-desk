import {esc,icon,state} from "../core.js";
import {emptyState} from "../components.js";

const pageSize=24;
const byName=new Intl.Collator("zh-Hans-CN",{numeric:true});
const normalize=value=>String(value||"").normalize("NFKC").toLowerCase().trim();
const compact=value=>normalize(value).replace(/\s+/g,"");

let lastSearch;

export function briefList(){
  return `<div class="brief-wrap card pad stack tight">
    <div class="row">
      <div class="search-input">${icon("search")}<input id="briefSearch" type="search" class="input"
        aria-label="搜索姓名、工号或部门" placeholder="姓名、工号、部门，可用空格组合查找" autocomplete="off" maxlength="120"></div>
      <label><select id="briefRoster" aria-label="在册状态" class="select">
        <option value="all">全部员工</option><option value="active">仅在册</option><option value="inactive">不在册</option>
      </select></label>
      <label><select id="briefOrder" aria-label="排列方式" class="select">
        <option value="recent">最近访谈优先</option><option value="name">按姓名排列</option>
      </select></label>
    </div>
    <div class="row between">
      <span class="help" id="briefCount" role="status"></span>
      <div class="row" id="briefPages"></div>
    </div>
    <div id="briefPeople"></div>
  </div>`;
}

function personRow(p){
  const id=p.employeeId?"工号 "+p.employeeId:"未登记工号";
  const caution=p.repeatedNumber?(p.sameNameAndNumber?"同名同工号 · 核对部门和日期":"工号重复 · 核对姓名"):
    p.ambiguous?(p.employeeId?"同名 · 核对工号":"同名 · 核对部门和日期"):"";
  return `<a class="brief-person" href="#/brief/${encodeURIComponent(p.id)}?person=1">
    <span class="avatar">${esc(Array.from(p.name)[0]||"")}</span>
    <div><strong>${esc(p.name)}</strong>
      ${caution?`<span class="chip warn">${caution}</span>`:""}
      ${!p.active?'<span class="chip ghost">不在册</span>':p.repeatedNumber?'<span class="chip info">在册</span>':""}
      <small>${esc(id)} · ${esc(p.dept||"未关联部门")}</small></div>
    <span>${p.sessions} 场 · ${p.lastDate?"最近 "+esc(p.lastDate):"未填日期"}</span>${icon("chevronRight",16)}
  </a>`;
}

export function mountBriefList(root,people){
  const find=id=>root.querySelector("#brief"+id);
  const search=find("Search"),roster=find("Roster"),order=find("Order"),list=find("People"),pages=find("Pages");
  const numbers=new Map(),pairs=new Map();
  for(const p of people)if(p.employeeId){
    const id=compact(p.employeeId);
    numbers.set(id,(numbers.get(id)||0)+1);
    const pair=JSON.stringify([id,p.name]);
    pairs.set(pair,(pairs.get(pair)||0)+1);
  }
  const indexed=people.map(p=>{
    const number=compact(p.employeeId),pair=JSON.stringify([number,p.name]);
    return {p:{...p,repeatedNumber:numbers.get(number)>1,sameNameAndNumber:pairs.get(pair)>1},fields:[compact(p.name),number,compact(p.dept)]};
  });
  let page=1,results=[];
  const key=history.state?.briefLookup||crypto.randomUUID();
  if(lastSearch?.key===key&&lastSearch.workspace===state.workspaceId){
    search.value=lastSearch.query;
    roster.value=lastSearch.roster;
    order.value=lastSearch.order;
    page=lastSearch.page;
  }
  function show(){
    const n=results.length,total=Math.ceil(n/pageSize);
    page=Math.max(1,Math.min(page,total));
    if(history.state?.briefLookup!==key)history.replaceState({...history.state,briefLookup:key},"");
    lastSearch={key,workspace:state.workspaceId,query:search.value,roster:roster.value,order:order.value,page};
    find("Count").textContent=n+" 人"+(n<people.length?" / 共 "+people.length+" 人":"")+" · 只列已关联且有正式累计访谈的员工";
    pages.innerHTML=total<2?"":`<button class="btn sm ghost" data-step="-1" ${page===1?"disabled":""}>上一页</button>
      <span class="dim num">${page} / ${total}</span>
      <button class="btn sm ghost" data-step="1" ${page===total?"disabled":""}>下一页</button>`;
    list.innerHTML=n?results.slice((page-1)*pageSize,page*pageSize).map(personRow).join(""):emptyState({
      title:people.length?"没有匹配的员工":"暂无可用的员工简报",
      desc:people.length?"可以少输几个字，或换用工号和部门查找。":"初次访谈可以先准备一份提纲。",
      action:(people.length?'<button id="briefReset" class="btn sm ghost">清除筛选</button> ':"")+'<a class="btn sm" href="#/prepare">选择访谈提纲</a>'
    });
  }
  function apply(reset=true){
    if(reset)page=1;
    const words=normalize(search.value).split(/\s+/).filter(Boolean);
    results=indexed.filter(({p,fields})=>(roster.value==="all"||p.active===(roster.value==="active"))&&
      words.every(w=>fields.some(v=>v.includes(w)))).map(r=>r.p);
    if(order.value==="name")results.sort((a,b)=>byName.compare(a.name,b.name));
    if(words.length===1){
      const exact=p=>compact(p.name)===words[0]||compact(p.employeeId)===words[0];
      results.sort((a,b)=>Number(exact(b))-Number(exact(a)));
    }
    show();
  }
  search.oninput=roster.onchange=order.onchange=()=>apply();
  search.onkeydown=e=>{
    if(e.key==="Enter"&&!e.isComposing&&results.length===1)list.querySelector("a.brief-person")?.click();
  };
  pages.onclick=e=>{
    const step=e.target.closest("[data-step]")?.dataset.step;
    if(step){page+=Number(step);show();}
  };
  list.onclick=e=>{
    if(e.target.closest("#briefReset")){search.value="";roster.value="all";apply();search.focus();}
  };
  apply(false);
}
