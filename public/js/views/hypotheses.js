import {get,post,esc,icon,fmtDateTime,errMessage,toastOk} from "../core.js";

const api="/api/hypotheses";
const drafts=new Map();
const draftKey=d=>d.workspaceId+"|"+d.study.id+"|"+d.revision+"|"+d.stamp;
const link=(id,rev)=>"#/hypotheses?study="+encodeURIComponent(id)+(rev?"&revision="+rev:"");
const studyHref=d=>"#/studies/"+encodeURIComponent(d.study.id);
const historical=d=>d.revision!==d.latest;
const locked=d=>historical(d)||d.study.closed;
const endpoint=(study,revision)=>api+"?study="+encodeURIComponent(study)+(revision?"&revision="+encodeURIComponent(revision):"");
const examples={
 business:["同一步交接发生得太晚。","产品与订单难度不同。","如果交接提前，类似订单还会返工吗？","对比难度相近的两单，哪一步不同？"],
 people:["会上发言的人少，可能和准备时间有关。","也可能是决定在会前已经做完。","会前给过材料时，也有人选择会后再说吗？","哪次会议上当场改变了决定？"],
 leadership:["我太早给了建议。","当时的职责范围不够清楚。","我先听完想法时，对方仍会等我的方案吗？","上一次对方自己做决定时，我事先约定了什么？"]
};
const options=[["","不标记"],["fit","与解释相符"],["doubt","与解释相悖"],["unknown","无法区分"]];
const fields=["first","second","expectFirst","expectSecond","distinguish","next"];
function idea(body,label,name,placeholder,rows=2){
  return `<label class="hp-field">${label}<textarea name="${name}" rows="${rows}" maxlength="600" class="textarea" placeholder="${esc(placeholder)}">${esc(body[name])}</textarea></label>`;
}
function speaker(p){return [p.date,p.speaker||"原文未署名",p.timecode].filter(Boolean).join(" · ");}
function excerpt(d,p,i){
  const m=d.body.marks.find(m=>m.ref===p.ref);
  const select=(k,label)=>`<label>${label}<select class="input" data-side="${k}">${options.map(([v,t])=>`<option value="${v}" ${v===m?.[k]?"selected":""}>${t}</option>`).join("")}</select></label>`;
  return `<details class="hp-excerpt" data-row="${i}">
    <summary><span class="hp-label"><span>${esc(speaker(p))}</span>${p.sameText?'<b>存在同文</b>':""}<i></i></span>
      <span class="hp-quote">${esc(p.text)}</span></summary>
    <div class="hp-open">
    <a href="#/sessions/${encodeURIComponent(p.sessionId)}?tab=transcript&amp;seg=${p.segment}" target="_blank" rel="noopener noreferrer">回看上下文 ↗</a>
    <div class="hp-direction">${select("first","解释一")}${select("second","解释二")}</div>
    <label class="hp-field">哪处让我这样想，局限是什么？<textarea class="textarea" data-why rows="2" maxlength="360" placeholder="不复制原话。写下先后次序、例外情况或仍需查证的部分。">${esc(m?.note||"")}</textarea></label>
    ${locked(d)?"":`<label class="hp-check" hidden><input type="checkbox" data-checked>我已将这段话和当前解释逐一比对</label>`}
    </div></details>`;
}
function render(ctx,d){
  if(!d.study)return `<section class="card pad stack"><h2>选择一个值得推敲的问题</h2>
    <p>先写下两种可能的原因，再用相同的原话检查各自的局限。</p>
    ${d.studies.filter(t=>t.state!=="closed").map(t=>`<a href="${link(t.id)}">${esc(t.title)}</a>`).join("")}
    <a href="#/studies">回到跨场研究</a></section>`;
  const old=historical(d),view=locked(d),changed=d.topicChanged||d.paused;
  const example=examples[d.study.lens]||examples.business;
  return `<form class="hp" autocomplete="off">
    <div class="hp-head">
      <div><a href="${studyHref(d)}">← 原专题</a> <span>个人研究 · 未核实</span></div>
      <div class="row"><label>版本 <select class="input" data-version>${d.history.map(h=>`<option ${h.revision===d.revision?"selected":""} value="${h.revision}">第 ${h.revision} 版 · ${fmtDateTime(h.created_at)}</option>`).join("")||'<option>未保存</option>'}</select></label>
      ${old?`<a class="btn sm" href="${link(d.study.id)}">回到当前版</a>`:""}
      ${!view?'<span data-state role="status"></span><button class="btn primary" type="submit">保存对照</button>':""}</div>
    </div>
    <h2>${esc(d.study.title)}</h2>
    ${view?`<div class="banner warn">${old?"仅回看这版个人记录，引用按当前可用性检查。右侧同时列出当前专题的其他摘录。":"专题已收起，重新打开后才能编辑。"}</div>`:""}
    ${changed||d.unavailable?`<div class="banner warn hp-warning">
      <div>${d.topicChanged?"专题问题已变化。保留当时的想法，原标记全部暂停。":""}${d.paused?d.paused+" 条原标记失去关联，已隐藏标记与理由。":""}
      ${d.unavailable?d.unavailable+" 段摘录已失效，请在原专题重新核对。":""}
      ${changed&&!view?'<label><input type="checkbox" data-renew>已核对想法和现有引用，本次另存新版本</label>':""}
      </div></div>`:""}
    <div data-error role="alert" class="banner danger" hidden></div>
    <div data-recover class="banner warn" hidden>本页还有未保存的修改。<button type="button" class="btn sm" data-restore>继续编辑</button></div>
    <fieldset ${view?"disabled":""}>
      <div class="hp-writing">
        <div class="hp-pair">${["first","second"].map((k,i)=>`<section class="card">
          <h3><b>${i+1}</b>${i?"还有哪种可能？":"我最先想到什么？"}</h3>
          ${idea(d.body,"可能的解释",k,example[i],3)}
          ${idea(d.body,"什么情况会让我改主意？",i?"expectSecond":"expectFirst",example[i+2],3)}
        </section>`).join("")}</div>
        <section class="card">
          <h3>下一次如何分辨</h3>
          ${idea(d.body,"找得到的差异或反例","distinguish","如果两种解释都说得通，还缺哪个具体环节的记录？")}
          ${idea(d.body,"下一步准备怎么核对","next","找谁听另一种经历？要对照哪份业务记录？")}
          <div class="row hp-foot"><a href="#/sampling?study=${encodeURIComponent(d.study.id)}" rel="noopener noreferrer" target="_blank">另开访谈取样 ↗</a>
          <a href="#/measures?study=${encodeURIComponent(d.study.id)}" rel="noopener noreferrer" target="_blank">另开业务观察 ↗</a></div>
          <small>个人解释不会进入分析和累计。文字只随本机备份保存，不会自动带给访谈对象。</small>
        </section>
      </div>
      <section class="card hp-clips">
        <h3>逐段对照 <span>${d.passages.length} 段</span></h3>
        <p>同一句话可以符合两种解释。不同访谈可能讲的是同一件事，标记不代表独立证据。</p>
        <div class="hp-status" data-summary></div>
        ${d.passages.map((p,i)=>excerpt(d,p,i)).join("")||`<div class="hp-empty">可以先记下一个想法。<br><a href="${studyHref(d)}">去原专题核对或摘录原话</a></div>`}
      </section>
    </fieldset>
  </form>`;
}
function mount(ctx,root,d){
  if(!d.study)return;
  const form=root.querySelector(".hp"),q=s=>form.querySelector(s),field=k=>form.elements.namedItem(k);
  const current=()=>form.isConnected&&location.hash===initial;
  const initial=location.hash,editable=!locked(d),key=draftKey(d);
  const rows=Array.from(form.querySelectorAll("[data-row]")).map((el,i)=>({
    el,p:d.passages[i],before:d.body.marks.find(m=>m.ref===d.passages[i].ref),
    a:el.querySelector('[data-side="first"]'),b:el.querySelector('[data-side="second"]'),
    note:el.querySelector("[data-why]"),checked:el.querySelector("[data-checked]")
  }));
  let busy=false,dirty=false,obsolete=false,checking=0;
  q("[data-version]").onchange=e=>{
    const v=Number(e.target.value);if(v)location.hash=link(d.study.id,v===d.latest?null:v);
  };
  function message(text){
    const node=q("[data-error]");node.hidden=!text;node.textContent=text;
    if(text)node.scrollIntoView({block:"nearest"});
  }
  function inspect(r){
    const changed=["first","second"].some(k=>field(k).value.trim()!==d.body[k]);
    const first=r.a.value,second=r.b.value,note=r.note.value;
    const marked=Boolean(first||second);
    const needs=marked&&(changed||!r.before||r.before.first!==first||r.before.second!==second||r.before.note!==note.trim());
    const desc=v=>options.find(([k])=>v===k)?.[1];
    const priorChanged=changed&&r.before&&needs&&!r.checked?.checked;
    r.el.querySelector("i").textContent=marked?(priorChanged?"解释已更改 · 待重核":(first?"一 "+desc(first):"")+(first&&second?" / ":"")+(second?"二 "+desc(second):"")):"未标记";
    if(r.checked)r.checked.parentElement.hidden=!needs;
    return {ref:r.p.ref,first,second,note,checked:!!r.checked?.checked};
  }
  function values(){
    const body=Object.fromEntries(fields.map(k=>[k,field(k).value]));
    const all=rows.map(inspect);
    body.marks=all.filter(m=>m.first||m.second||m.note.trim());
    const pending=rows.some(r=>r.checked&&!r.checked.parentElement.hidden&&!r.checked.checked);
    q("[data-summary]").textContent=pending?"有标记需重新核对，展开对应原话后确认。":
      body.marks.some(m=>m.first==="doubt"||m.second==="doubt")?"回到原文核对相悖之处，也留意相同事件的重复转述。":
      "试着找一段和预期不同的经历。缺少反例不等于解释正确。";
    return body;
  }
  values();
  if(editable&&drafts.has(key)){
    q("[data-recover]").hidden=false;
    q("[data-restore]").onclick=()=>{
      const pending=drafts.get(key);
      if(!pending||busy||dirty)return;
      for(const k of fields)field(k).value=pending[k];
      for(const r of rows){
        const m=pending.marks.find(m=>m.ref===r.p.ref);
        r.a.value=m?.first||"";r.b.value=m?.second||"";r.note.value=m?.note||"";
        if(m)r.el.open=true;
      }
      remember();
    };
  }
  function remember(){
    dirty=true;
    q("[data-recover]").hidden=true;
    q("[data-state]").textContent="未保存";
    drafts.set(key,values());
    if(drafts.size>8)drafts.delete(drafts.keys().next().value);
  }
  form.oninput=e=>{
    if(!editable||busy||e.target===q("[data-version]"))return;
    if(["first","second"].includes(e.target.name))rows.forEach(r=>{r.checked.checked=false;});
    else if(e.target.matches("[data-why],[data-side]"))e.target.closest("details").querySelector("[data-checked]").checked=false;
    if(!obsolete)message("");
    remember();
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(busy||!editable||obsolete)return;
    const body=values(),marks=new Map(body.marks.map(m=>[m.ref,m]));
    for(const r of rows){
      const m=marks.get(r.p.ref);
      if(!m)continue;
      const missing=!m.first&&!m.second?r.a:!m.note.trim()?r.note:!r.checked.parentElement.hidden&&!m.checked?r.checked:null;
      if(missing){
        r.el.open=true;missing.focus();
        message("请核对这段原话的方向、依据与局限，或清空该段的标记和说明。");
        return;
      }
    }
    busy=true;q("fieldset").disabled=true;q("[type=submit]").disabled=true;
    try{
      const saved=await post(api,{workspaceId:d.workspaceId,stamp:d.stamp,studyId:d.study.id,revision:d.revision,
        body,rechecked:!!q("[data-renew]")?.checked});
      if(!current())return;
      drafts.delete(key);
      dirty=false;toastOk(saved.unchanged?"内容没有变化":"已保存第 "+saved.revision+" 版对照");
      ctx.reload();
    }catch(err){if(current())message(errMessage(err));}
    finally{busy=false;if(current()&&!obsolete){q("fieldset").disabled=false;q("[type=submit]").disabled=false;}}
  };
  async function recheck(){
    if(document.hidden||obsolete||busy||!current())return;
    const id=++checking;
    try{
      const fresh=await get(endpoint(d.study.id,historical(d)?d.revision:null));
      if(id!==checking||!current())return;
      if(fresh.stamp===d.stamp){q(".hp-clips").hidden=false;return;}
      if(!dirty){ctx.reload();return;}
    }catch{if(!current()||id!==checking)return;}
    obsolete=true;q(".hp-clips").hidden=true;
    if(editable)q("[type=submit]").disabled=true;
    message("未能确认原话与专题版本，已暂停保存并收起摘录。请保留刚才的想法，另开专题复核。");
  }
  const visible=()=>{if(document.hidden){checking++;q(".hp-clips").hidden=true;}else recheck();};
  const warn=e=>{if(dirty){e.preventDefault();e.returnValue="";}};
  document.addEventListener("visibilitychange",visible);
  window.addEventListener("beforeunload",warn);
  ctx.onCleanup(()=>{checking++;document.removeEventListener("visibilitychange",visible);window.removeEventListener("beforeunload",warn);});
}
export const hypothesesView={
  title:"两种解释",subtitle:"从同一段原话出发，寻找能分辨两种解释的线索",
  load:ctx=>get(endpoint(ctx.query.study||"",ctx.query.revision)),render,mount
};
