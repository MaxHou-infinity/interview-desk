import {esc,get,post,icon,errMessage,toastErr,toastOk,openModal} from "../core.js";

const topics=new Map([["handoff","交接"],["rework","返工"],["wait","等待"],["feedback","反馈"]]);
const starters=[
  ["业务协作","交付的哪一步有变化？","交接 验收 返工","看同一环节的不同经历，留意是否有顺利交付的例子。"],
  ["人的选择","不同意见是怎样说出来的？","反馈 意见 顾虑","连同前后文一起读，分清亲身感受和替他人做的解释。"],
  ["管理方式","我和对方如何描述决策空间？","决定 建议 选择","在右组场次中，左看我的提问，右看其他人的说法。"]
];
const roles={signal:"线索",contrast:"反例",context:"背景"};
const labels={left:"左组",right:"右组"};
const sides=Object.keys(labels);
const tabs={hits:"命中",misses:"未命中场",other:"其他发言",excluded:"已排除"};
const hints={
  hits:"各说话人轮流展示。否定句和转述也可能命中。",
  misses:"每份未命中稿抽一段供核对，没搜到不代表没有发生。",
  other:"查看未命中词的发言，也包括命中场次中的其他说法。",
  excluded:"这些段落含排除词，只计入发言总段数。"
};
const options=items=>items.map(([key,label])=>`<option value="${esc(key)}">${esc(label)}</option>`).join("");
const href=t=>"#/sessions/"+encodeURIComponent(t.sessionId||t.id)+"?tab=transcript"+(t.segment==null?"":"&seg="+t.segment);
const title=t=>(t.date||"未标日期")+" · "+t.title;
const posted=(body)=>post("/api/studies",body);
const date=d=>new Date(d+"T00:00:00Z");
const move=(d,k)=>new Date(+date(d)+k*86400000).toISOString().slice(0,10);
function filters(side,sessionOpts,deptOpts){
  return `<section class="cmp-filter" data-group="${side}" aria-label="${labels[side]}">
    <header><strong>${labels[side]}</strong><span data-scope-count></span>
      <button type="button" data-when="${side==="left"?"previous":"same"}">${side==="left"?"取右组的上一期":"与左组同期"}</button>
    </header>
    <div class="cmp-dates"><input type="date" class="input" name="from" aria-label="${labels[side]}开始日期"><span>至</span>
      <input type="date" class="input" name="to" aria-label="${labels[side]}结束日期">
      <button type="button" data-all>不限日期</button></div>
    <div class="cmp-two">
      <select class="input" name="dept" aria-label="${labels[side]}发言部门"><option value="">全部部门</option>${deptOpts}</select>
      <select class="input" name="role" aria-label="${labels[side]}发言范围">
        <option value="other">有标签的其他人</option><option value="self">我（访谈人）</option>
        <option value="all">全部发言</option><option value="speaker">指定说话人</option></select>
    </div>
    <input name="speaker" class="input" maxlength="180" hidden aria-label="${labels[side]}说话人" placeholder="输入与原文完全一致的说话人标签">
    <select class="input" name="sessionId" aria-label="${labels[side]}场次"><option value="">范围内全部场次</option>${sessionOpts}</select>
  </section>`;
}

export const compareView={
  title:"跨场对照",subtitle:"在两个范围里找同一组词，听听还有谁说得不一样",
  async load(){
    const [{sessions},{rows}]=await Promise.all([get("/api/studies/choices"),get("/api/studies")]);
    return {sessions,studies:rows.filter(x=>x.state!=="closed")};
  },
  render(ctx,{sessions,studies}){
    if(!sessions.length)return `<section class="card cmp-empty"><h2>还没有可对照的原文</h2>
      <p>导入带说话人标签的访谈，就能按时间或部门并排查阅。归档和临时查看的场次已排除。</p>
      <button class="btn primary" data-action="import:open">导入文字稿</button></section>`;
    const departments=[...new Set(sessions.flatMap(s=>s.people.map(p=>p.dept)).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"));
    const sessionOpts=options(sessions.map(s=>[s.id,title(s)]));
    const deptOpts=options(departments.map(d=>[d,d]));
    return `<section class="cmp">
      <form autocomplete="off">
        <div class="cmp-search">
          <label>同一段发言里找什么<input class="input" name="query" type="search" maxlength="180" placeholder="如 交接 返工，空格分词" required></label>
          <select class="input" name="match" aria-label="匹配方式"><option value="any">任一词</option><option value="all">全部词</option></select>
          <label>排除词<input class="input" name="exclude" type="search" maxlength="180" placeholder="含任一词即排除"></label>
          <button class="btn primary" type="submit">${icon("search",16)} 对照原话</button>
        </div>
        <div class="cmp-tools">
          <div>试试 ${[...topics].map(([k,v])=>`<button type="button" data-topic="${k}">${v}</button>`).join("")}</div>
          <div>截至最近一场 ${[7,14,30].map(n=>`<button type="button" data-days="${n}">${n} 天</button>`).join("")}
            <button type="button" data-swap>交换两组</button></div>
        </div>
        <div class="cmp-two">${sides.map(s=>filters(s,sessionOpts,deptOpts)).join("")}</div>
      </form>
      <details class="cmp-note"><summary>命中只说明用过这个词，不能当作意见占比。查看口径</summary>
        <p>每期含首尾两天。选择部门时，只纳入当场关联到该部门且能用唯一姓名或已确认别名识别的发言。默认排除 访谈人 和无标签段落；同一标签可能对应不同的人。</p>
        <p>忽略大小写、空格和全半角，在每一段内匹配。含排除词的段落可在「已排除」或前后文中查看，分母包括已排除段落。组内发言标签、次序与文字完全一致的稿件只计一份，忽略稿头和时间码。</p>
        <p>跨稿同句只提示命中段落全文相同且至少 12 个字符的情形。人员重复只统计已关联且可唯一识别的人员。文字或人员不同也可能来自同一事件，请回看原话核对。</p>
        <p>搜索条件留在本页。摘录需要手动选择用途，仅进入本机私人专题，不写入档案、累计或 AI 输入。</p>
      </details>
      <div class="cmp-alert" data-overlap hidden></div>
      <div class="cmp-target" hidden>
        <label>摘录到 <select class="input" data-target aria-label="目标专题">
          <option value="">选择私人专题</option>${options(studies.map(s=>[s.id,s.title]))}</select></label>
        <button class="btn sm" data-new>${icon("plus",14)} 新建专题</button>
        <a data-study-link target="_blank" rel="noopener" hidden>打开专题 ↗</a>
      </div>
      <div data-status role="status"></div>
      <section class="cmp-starters" hidden>
        <h2>从一个问题开始</h2>
        <div>${starters.map(([lens,question,words,tip],i)=>`<button data-start="${i}">
          <b>${lens}</b><strong>${question}</strong><span>${tip}</span>
          <small>${words}　→</small></button>`).join("")}</div>
      </section>
      <div class="cmp-two" data-results hidden>
        ${sides.map(s=>`<section data-side="${s}" aria-label="${labels[s]}结果"></section>`).join("")}
      </div>
    </section>`;
  },
  mount(ctx,root,data){
    const host=root.querySelector(".cmp");
    if(host)mount(ctx,host,data);
  }
};

function highlight(text,terms){
  if(!terms.length)return esc(text);
  const normalize=x=>x.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
  const chars=Array.from(text),positions=[];
  const source=chars.map((ch,i)=>{
    const s=normalize(ch);
    for(let j=0;j<s.length;j++)positions.push(i);
    return s;
  }).join("");
  const marked=new Uint8Array(chars.length+1);
  for(const term of terms){
    const word=normalize(term);
    if(!word)continue;
    for(let p=source.indexOf(word);p!==-1;p=source.indexOf(word,p+word.length))
      marked.fill(1,positions[p],positions[p+word.length-1]+1);
  }
  let html="",start=0;
  for(let i=1;i<=chars.length;i++){
    if(i!==chars.length && marked[i]===marked[start])continue;
    const part=esc(chars.slice(start,i).join(""));
    html+=marked[start]?`<mark>${part}</mark>`:part;
    start=i;
  }
  return html;
}
const excerpt=(line,terms=[])=>`<p>${highlight(line.text,terms)}</p>`;
const link=t=>`<a href="${esc(href(t))}" target="_blank" rel="noopener" title="定位到原文">${esc(title(t))} ↗</a>`;
function quote(row,i,terms){
  if(row.filtered)return `<article>${link(row)}<p>符合范围的段落都被排除，可在「已排除」核对。</p></article>`;
  return `<article data-row="${i}">
    <header>${row.speaker?`<button data-speaker title="本组只看这个标签的发言">${esc(row.speaker)} <small>只看此标签</small></button>`:"未标说话人"}
      <time>${esc(row.timecode||"无时间码")}</time>${row.repeated?'<span>多稿同句</span>':""}</header>
    <div data-before hidden></div>${excerpt(row,terms)}<div data-after hidden></div>
    ${link(row)}
    <footer><button data-context aria-expanded="false">看前后文</button><div data-clip></div></footer>
  </article>`;
}
function panel(side,r,terms){
  const {selected,eligible,samples,matched,counts,offset,total,pageSize,view,rows}=r;
  const end=offset+rows.length;
  const pager=total>pageSize?`<div class="cmp-pages">
    <button data-offset="${Math.max(0,offset-pageSize)}" ${offset?"":"disabled"}>上一页</button>
    <span>${offset+1}–${end} / ${total}</span><button data-offset="${end}" ${end>=total?"disabled":""}>下一页</button></div>`:"";
  const empty=!selected?"该范围没有可用场次。试试不限日期或切换场次。":
    !samples?"没有符合条件的发言。试试全部发言或全部部门。":
    view==="hits"?"没有命中。试试同义词，或去「未命中场」抽查其他说法。":"此范围下没有这类样本。";
  return `<div class="cmp-metrics">
    <div><strong>${labels[side]}</strong><b>${matched} / ${samples}</b> 份稿命中</div>
    <span>${counts.hits} / ${r.turns} 段命中　${r.matchedLabels} / ${r.labels} 个标签命中</span>
    </div>
    <details class="cmp-sample"><summary>${selected} 场中 ${eligible} 场有符合条件的发言${samples<eligible?` · 已合并 ${eligible-samples} 份重复稿`:""}</summary>
      <p>${r.withoutTime} 段无时间码，${r.unlabeled} 段无标签。无标签的段落不计入标签数。</p>
      ${r.duplicates.map(d=>`<p>重复稿 ${link(d)}　<a href="${esc(href({id:d.kept}))}" target="_blank" rel="noopener">保留稿 ↗</a></p>`).join("")}
      ${eligible-samples>r.duplicates.length?"只列前 12 份重复稿。":""}</details>
    ${r.returning||r.most>1&&r.most*2>counts.hits?`<p class="cmp-warning">${[
      r.returning && `${r.returning} 位关联人员有多场命中`,
      r.most>1 && r.most*2>counts.hits && `同一标签占 ${r.most} 段命中`
    ].filter(Boolean).join("，")}。请留意重复陈述。</p>`:""}
    <nav class="cmp-tabs" aria-label="${labels[side]}样本类型">${Object.entries(tabs).map(([k,v])=>`<button data-view="${k}" aria-pressed="${k===view}">${v} ${counts[k]}</button>`).join("")}</nav>
    <p class="cmp-hint">${hints[view]}</p>
    ${rows.length?rows.map((t,i)=>quote(t,i,view==="hits"||view==="excluded"?terms:[])).join(""):`<p class="cmp-no">${empty}</p>`}
    ${pager}`;
}
function overlap({sessions,sources,labels,people,repeated}){
  return [sources && `两组共有 ${sources} 份同稿（重合 ${sessions} 场）`,labels && `${labels} 个命中标签相同`,
    people && `${people} 位关联人员在两组均命中`,repeated && `${repeated} 种长句在不同稿中重复`].filter(Boolean).join("，");
}
function mount(ctx,host,{sessions}){
  const q=s=>host.querySelector(s),form=q("form"),fields=form.elements;
  const group=side=>q(`[data-group="${side}"]`),field=(side,key)=>group(side).querySelector(`[name="${key}"]`);
  const out=side=>q(`[data-side="${side}"]`);
  const results=q("[data-results]"),note=q("[data-overlap]"),status=q("[data-status]"),target=q("[data-target]");
  const linked=sessions.find(s=>s.id===ctx.query.session);
  const latest=sessions.find(s=>/^\d{4}-\d\d-\d\d$/.test(s.date) && Number.isFinite(Date.parse(s.date)))?.date;
  const keys=["from","to","role","sessionId","dept","speaker"];
  const scope=side=>Object.fromEntries(keys.map(k=>[k,field(side,k).value]));
  const assign=(side,values)=>{
    for(const [k,v] of Object.entries(values))field(side,k).value=v;
    const role=field(side,"role").value, speaker=field(side,"speaker"), dept=field(side,"dept");
    speaker.hidden=role!=="speaker";
    if(speaker.hidden)speaker.value="";
    dept.disabled=role==="self";
    if(dept.disabled)dept.value="";
  };
  const count=()=>{
    for(const side of sides){
      const {sessionId:id,from,to}=scope(side);
      const n=sessions.filter(s=>(!id||id===s.id)&&(!from||s.date>=from)&&(!to||s.date&&s.date<=to)).length;
      group(side).querySelector("[data-scope-count]").textContent="选中 "+n+" 场";
    }
  };
  const period=(n,last=latest)=>{
    if(!last)return;
    assign("left",{from:move(last,1-2*n),to:move(last,-n),sessionId:""});
    assign("right",{from:move(last,1-n),to:last,sessionId:""});
  };
  const initial=()=>({view:"hits",offset:0});
  let seq=0,model=null,pages={},study=null,clipBusy=false,modal=null;
  ctx.onCleanup(()=>{++seq;modal?.close();});
  const clear=(message="")=>{
    seq++;model=null;note.hidden=results.hidden=q(".cmp-target").hidden=true;
    for(const side of sides)out(side).replaceChildren();
    count();
    status.textContent=message;
    q(".cmp-starters").hidden=!!message;
  };
  async function run(side=null){
    count();
    const query=fields.query.value.trim(),exclude=fields.exclude.value.trim(),match=fields.match.value;
    if(!query)return clear();
    if(!side)pages={left:initial(),right:initial()};
    const input={query,exclude,match};
    for(const name of sides){
      const f=scope(name);
      const error=(f.from&&f.to&&f.from>f.to)?"的开始日期应早于或等于结束日期。":
        (f.role==="speaker" && !f.speaker.trim())?"需要填写说话人标签。":"";
      if(error)return clear(labels[name]+error);
      input[name]={...f,...pages[name]};
    }
    const current=++seq;
    q(".cmp-starters").hidden=true;
    status.textContent="正在核对两组原文…";
    try{
      const data=await post("/api/compare",input);
      if(!host.isConnected || current!==seq)return;
      const terms=query.split(/\s+/u);
      const warning=overlap(data.overlap);
      note.textContent=warning?warning+"。请核对是否同源。":"";
      note.hidden=!warning;
      for(const name of sides){
        const r=data[name];
        pages[name]={offset:r.offset,view:r.view};
        if(!side || JSON.stringify(model?.[name])!==JSON.stringify(r))out(name).innerHTML=panel(name,r,terms);
      }
      model=data;
      redrawClips();
      status.textContent="";
      results.hidden=q(".cmp-target").hidden=false;
      if(side && out(side).getBoundingClientRect().top<0)out(side).scrollIntoView({block:"start"});
    }catch(err){if(current===seq)clear(errMessage(err));}
  }
  function dateShortcut(key){
    const {from,to}=scope(key==="same"?"left":"right");
    if(key==="same")assign("right",{from,to,sessionId:""});
    else{
      if(!from||!to||from>to)return toastErr("请先设好右组的起止日期。");
      const start=move(from,(date(from)-date(to))/86400000-1);
      if(!/^\d{4}-\d\d-\d\d$/.test(start))return toastErr("日期范围过大，请缩短。");
      assign("left",{from:start,to:move(from,-1),sessionId:""});
    }
    run();
  }
  form.onsubmit=e=>{e.preventDefault();run();};
  q(".cmp-starters").onclick=e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    const i=+btn.dataset.start;
    fields.query.value=starters[i][2];fields.match.value="any";
    if(i===2){
      const {from,to,sessionId}=scope("right");
      assign("left",{from,to,sessionId,role:"self"});
      assign("right",{role:"other"});
    }
    run();
  };
  form.oninput=e=>{
    if(e.target.tagName==="INPUT")clear(fields.query.value.trim()?"条件已变化，按 Enter 重新对照。":undefined);
  };
  form.onchange=e=>{
    const el=e.target,side=el.closest("[data-group]")?.dataset.group;
    if(side){
      if(el.name==="role"){
        assign(side,{});
        if(el.value==="speaker")field(side,"speaker").focus();
      }
      if(el.name==="sessionId"&&el.value){
        const selected=sessions.find(s=>s.id===el.value);
        const {from,to}=scope(side);
        if(selected && ((from&&selected.date<from)||(to&&(!selected.date||selected.date>to))))
          assign(side,{from:selected.date||"",to:selected.date||""});
      }
    }
    if(el.tagName==="SELECT"||el.type==="date")run();
  };
  form.onclick=e=>{
    const button=e.target.closest("button[type=button]");
    if(!button)return;
    const {topic,days,when}=button.dataset;
    if(topic)fields.query.value=topics.get(topic);
    else if(days)period(+days);
    else if(when)return dateShortcut(when);
    else if(button.hasAttribute("data-swap")){
      const a=scope("left"),b=scope("right");
      assign("left",b);assign("right",a);
    }else assign(button.closest("[data-group]").dataset.group,{from:"",to:""});
    run();
  };

  const key=t=>JSON.stringify([t.sessionId,t.segment]);
  function adopt({study:s,passages}){
    if(s.state==="closed")throw new Error("专题已收起，请选择其他专题。");
    study={id:s.id,revision:s.revision,refs:new Map(passages.map(p=>[key(p),{role:p.role,fingerprint:p.fingerprint}]))};
    target.selectedOptions[0].textContent=s.title;
    q("[data-study-link]").href="#/studies/"+encodeURIComponent(s.id);
  }
  function lock(value){
    clipBusy=value;
    target.disabled=q("[data-new]").disabled=value;
    redrawClips();
  }
  function redrawClips(){
    q("[data-study-link]").hidden=!study;
    if(!model)return;
    for(const side of sides)for(const item of out(side).querySelectorAll("[data-row]")){
      const row=model[side].rows[item.dataset.row],ref=study?.refs.get(key(row));
      item.querySelector("[data-clip]").innerHTML=ref?
        (ref.fingerprint===row.fingerprint?"已摘 · "+roles[ref.role]:"旧摘录已变化，请到专题核对"):
        Object.entries(roles).map(([k,v])=>`<button data-role="${k}" ${clipBusy?"disabled":""}>＋${v}</button>`).join("");
    }
  }
  target.onchange=async()=>{
    study=null;lock(true);
    try{if(target.value)adopt(await get("/api/studies/"+encodeURIComponent(target.value)));}
    catch(err){target.value="";toastErr(errMessage(err));}
    finally{lock(false);}
  };
  q("[data-new]").onclick=()=>{
    modal=openModal({title:"新建私人专题",
      body:`<div class="stack"><label>希望弄清的问题<input class="input" maxlength="100" autocomplete="off" name="title" placeholder="例如，怎样的交接减少了返工？"></label>
        <label>访谈视角<select class="input" name="lens"><option value="business">业务协作</option><option value="people">人的选择</option><option value="leadership">管理方式</option></select></label></div>`,
      footer:'<button class="btn" data-cancel>取消</button><button class="btn primary" data-create>创建并选中</button>',
      onMount(root,h){
        const title=root.querySelector("[name=title]"),btn=root.querySelector("[data-create]");
        title.focus();
        btn.onclick=async()=>{
          btn.disabled=true;
          try{
            const data=await posted({op:"create",title:title.value,lens:root.querySelector("[name=lens]").value});
            if(!host.isConnected||!root.isConnected)return;
            target.add(new Option(data.study.title,data.study.id,false,true));adopt(data);redrawClips();h.close();
          }catch(err){toastErr(errMessage(err));}
          finally{btn.disabled=false;}
        };
      }});
  };
  async function clip(row,role){
    if(clipBusy || study?.refs.has(key(row)))return;
    if(!study){
      toastErr("先选择一个私人专题，再点原话下的用途。");
      target.focus();return;
    }
    lock(true);
    try{
      const {sessionId,segment,fingerprint}=row;
      const data=await posted({op:"passage",id:study.id,revision:study.revision,sessionId,segment,fingerprint,role});
      if(!host.isConnected)return;
      adopt(data);toastOk("已摘为"+roles[role]+"，仅保存在私人专题");
    }catch(err){
      if(!host.isConnected)return;
      toastErr(errMessage(err));
      if(err.status===409){study=null;target.value="";run();}
    }finally{lock(false);}
  }
  async function context(btn,row,item){
    const before=item.querySelector("[data-before]"),after=item.querySelector("[data-after]");
    const show=btn.getAttribute("aria-expanded")==="false";
    btn.disabled=true;
    try{
      if(show){
        const {rows}=await post("/api/studies/search",{sessionId:row.sessionId,segment:row.segment});
        const turn=rows[0];
        if(!item.isConnected)return;
        if(turn?.fingerprint!==row.fingerprint)throw new Error("原文已变更，请重新核对。");
        const text=(intro,line)=>line?`<b>${intro} · ${esc(line.speaker||"未标说话人")}　${esc(line.timecode)}</b>${excerpt(line)}`:"";
        before.innerHTML=text("上文",turn.before);
        after.innerHTML=text("下文",turn.after)||(!turn.before?"本场只有这段发言。":"");
      }
      before.hidden=after.hidden=!show;
      btn.setAttribute("aria-expanded",String(show));
      btn.textContent=show?"收起前后文":"看前后文";
    }catch(err){if(item.isConnected){toastErr(errMessage(err));run();}}
    finally{btn.disabled=false;}
  }
  results.onclick=e=>{
    const btn=e.target.closest("button");
    if(!btn||!model)return;
    const side=btn.closest("[data-side]").dataset.side;
    const {view,offset,role}=btn.dataset;
    if(view || offset!==undefined){
      pages[side]=view?{view,offset:0}:{view:pages[side].view,offset:+offset};
      return run(side);
    }
    const item=btn.closest("[data-row]"),row=model[side].rows[item.dataset.row];
    if(role)return clip(row,role);
    if(btn.hasAttribute("data-context"))return context(btn,row,item);
    if(btn.hasAttribute("data-speaker")){
      assign(side,{role:"speaker",speaker:row.speaker});run();
    }
  };
  if(!latest)for(const b of host.querySelectorAll("[data-days]"))b.disabled=true;
  period(14,linked?.date||latest);
  if(linked)assign("right",{sessionId:linked.id,...(!linked.date && {from:"",to:""})});
  fields.query.value=topics.get(ctx.query.topic)||"";
  if(ctx.query.session && !linked)clear("指定场次已不可用，请重新选择范围后再对照。");
  else run();
}
