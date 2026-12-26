import {api,patch,openModal,esc,busy,emit,toastOk,toastErr,errMessage} from "./core.js";
import {render} from "./router.js";
import {KIND_LABEL} from "./components.js";
import {parseTimepoints} from "./timecode.js";
import {indexTranscriptStarts} from "./transcript.js";
import {loadImpact,renderImpact} from "./views/impact.js";

const titles={fact:"事实",judgment:"判断",promise:"承诺",action:"行动"};
const status={open:"未完成",done:"已完成",dropped:"已放下"};
const fields={content:"内容",speaker:"说话人",timepoint:"原话时间码",kind:"类型",status:"状态",owner:"负责人",due:"期限"};
const unavailable="条目已变化。请保留当前文字，重新打开场次核对最新版本。";
const path=session=>"/api/sessions/"+encodeURIComponent(session);
const options=(choices,selected)=>Object.entries(choices).map(([k,v])=>
  `<option value="${esc(k)}" ${k===selected?"selected":""}>${esc(v)}</option>`).join("");

export function evidenceLines(row){
  const lines=[...(row.excerpts||[]).map(x=>({...x,cited:true})),...(row.context||[])];
  lines.sort((a,b)=>(a.index??Infinity)-(b.index??Infinity));
  return lines.map(x=>`<p class="${x.cited?"":"dim"}" data-source-index="${Number.isInteger(x.index)?x.index:""}">
    <b>${esc(x.speakerRaw||x.speaker)}${x.speakerRaw&&x.speakerRaw!==x.speaker?"（归属："+esc(x.speaker)+"）":""}
    · ${esc(x.timecode||"无时码")}${Number.isInteger(x.index)?" · 段 "+(x.index+1):""}${x.cited?" · 引用":" · 上下文"}</b>　
    <span style="white-space:pre-wrap">${esc(x.text)}</span></p>`).join("") ||
    "<p>未直接定位到发言。没有其他核实依据时，请保留待核。</p>";
}

function form(row,action){
  const promise=[row.kind,row.original_kind].includes("promise");
  const kinds=Object.fromEntries(Object.entries(KIND_LABEL).filter(([k])=>
    k===row.kind || (!promise && !["promise","conditional","rejected","unresolved"].includes(k))));
  return `<div data-edit-form>
    <div class="grid grid-2">
      <div class="stack tight">
        <label class="field">内容
          <textarea class="textarea" id="editContent" rows="6" data-autofocus autocomplete="off">${esc(row.content)}</textarea></label>
        ${action?`<div class="grid grid-2">
          <label class="field">类型<select class="select" id="editKind" ${promise?"disabled":""}>${options(kinds,row.kind||"other")}</select></label>
          <label class="field">状态<select class="select" id="editStatus">${options(status,row.status||"open")}</select></label>
          <label class="field">负责人<input class="input" autocomplete="off" id="editOwner" value="${esc(row.owner)}"></label>
          <label class="field">期限<input class="input" autocomplete="off" id="editDue" value="${esc(row.due)}" placeholder="YYYY-MM-DD 或留空"></label>
        </div>
        <p class="help">${promise?"承诺不能改为普通行动。":""}改动内容、负责人、期限或类型后需要重新核对。只更新状态不会改变承诺原文。</p>`:
        `<label class="field">说话人<input class="input" autocomplete="off" id="editSpeaker" value="${esc(row.speaker)}" placeholder="留空表示未标注"></label>
        <label class="field">原话时间码<input class="input" autocomplete="off" id="editTimepoint" value="${esc(row.timepoint)}" placeholder="如 00:10、100:00"></label>
        <p class="help">填发言起点，多个用顿号隔开。单组括号中的纯时码可在预览中同步更正。改姓名可能改变人员关联。</p>`}
      </div>
      <div>
        <strong>原条目的依据</strong>
        <div class="basis-box" data-edit-origin>${evidenceLines(row)}</div>
      </div>
    </div>
  </div>
  <div data-edit-check hidden></div>`;
}

const samePositions=(a,b)=>{
  const x=parseTimepoints(a),y=parseTimepoints(b);
  return Boolean(x && y && x.length===y.length && x.every((n,i)=>n===y[i]));
};

function citation(text){
  const hits=[...text.matchAll(/[（(]([０-９\d：:\s、,，;；/–—~～-]+)[）)]/g)].filter(x=>/[:：]/.test(x[1]));
  return hits.length===1?hits[0]:null;
}
function draft(root,row,action){
  const read=id=>root.querySelector("#edit"+id).value.trim();
  const changes={};
  const put=(key,value)=>{
    if(String(row[key]??"").trim()!==value)changes[key]=value||null;
  };
  let content=read("Content"),note="",point;
  if(!content)return {error:"请填写条目内容。"};
  if(action){
    put("status",read("Status"));put("owner",read("Owner"));put("due",read("Due"));
    const was=citation(row.content),now=citation(content);
    if(was && !now)return {error:"请保留原话时间码。"};
    if(now && now[1]!==was?.[1]){
      point=now[1].trim();
      if(!parseTimepoints(point))return {error:"请核对正文中的原话时间码。"};
    }
    if(!root.querySelector("#editKind").disabled)put("kind",read("Kind"));
  }else{
    put("speaker",read("Speaker"));
    point=read("Timepoint");
    const original=(row.timepoint||"").trim(),was=citation(row.content),now=citation(content);
    if(!point && original)return {error:"原条目已有定位，请保留或更正时间码。"};
    const prior=!row.indirectSource && (row.excerpts.length ||
      [row.source_times,row.source_segments].some(value=>value && value!=="[]"));
    if(!point && !now && (was || prior))
      return {error:"不能移除原话定位，请保留原文时间码。"};
    if(now && now[1]!==was?.[1] && point===original){
      point=now[1].trim();
      if(point!==original)note="按正文同步原话时间码。";
    }else if(now && point!==original && now[1]===was?.[1] && !samePositions(point,now[1])){
      const start=now.index+1;
      content=content.slice(0,start)+point+content.slice(start+now[1].length);
      note="将新时间码同步到正文括号内。";
    }else if(now && point && !samePositions(point,now[1])){
      return {error:"正文和原话时间码不同，请核对两处位置。"};
    }
    if(point && !parseTimepoints(point))return {error:"时间码格式无效。请核对分秒及范围，例如 01:23、100:00。"};
    put("timepoint",point);
    if(point && !samePositions(point,original))note+=" 对照位置 "+point+"。";
  }
  put("content",content);
  const keys=Object.keys(changes);
  if(!keys.length)return {error:"尚未修改。"};

  if(!action && changes.content && point)changes.timepoint=point;
  const substantive=keys.some(k=>k!=="status" && k!=="outcome");
  const droppedOnly=changes.status==="dropped" && !substantive;
  return {changes,note,point,impact:Boolean(String(row.review_note||"").trim() && (substantive||droppedOnly)),substantive,droppedOnly};
}

async function locate(row,point,signal){
  if(!point || (samePositions(point,row.timepoint) && row.excerpts.length))return row;

  const url=path(row.session_id);
  const [{transcript},latest]=await Promise.all([api(url+"/transcript",{signal,cache:"no-store"}),api(url,{signal,cache:"no-store"})]);
  if(latest.session.archived_at || ![...latest.facts,...latest.judgments,...latest.actions]
    .some(r=>r.id===row.id && r.revision===row.revision))throw new Error(unavailable);
  const segments=transcript.segments;
  const {starts,unordered}=indexTranscriptStarts(segments);
  const selected=new Set();
  let repeated=false;
  for(const at of parseTimepoints(point)){
    const hits=starts.get(at);
    if(!hits?.length)throw new Error("至少一处时间码没有对应发言。请按原稿段落的起始时间填写。");
    if(hits.length>1)repeated=true;
    for(const i of hits)selected.add(i);
  }
  const excerpts=[],context=[];
  segments.forEach((s,i)=>{
    if(selected.has(i))excerpts.push(s);
    else if(selected.has(i-1)||selected.has(i+1))context.push(s);
  });
  return {excerpts,context,unordered,repeated};
}

function comparison(row,change,source,impact){
  const {changes,note,substantive}=change;
  const value=(key,v)=>esc((key==="status"?status[v]:key==="kind"?KIND_LABEL[v]:v)||"未填写");
  const cells=(before,title)=>`<div>
    <strong>${title}</strong>
    ${Object.keys(fields).filter(k=>k==="content"||k in changes||(k==="speaker" && row.speaker)).map(k=>
      `<div class="basis-box"><b>${fields[k]}</b><div style="white-space:pre-wrap;overflow-wrap:anywhere">${value(k,before||!(k in changes)?row[k]:changes[k])}</div></div>`).join("")}
    </div>`;
  return `<div class="stack tight">
    <div class="grid grid-2" data-edit-diff>${cells(true,"原记录")}${cells(false,"本次修改")}</div>
    ${note?`<p class="help">${esc(note)}</p>`:""}
    ${substantive?`<div class="banner warn">更正只修改这条记录，不改原稿。保存后仍需核对依据，不能仅凭发言确认事件。</div>
      <div><strong>${source.indirectSource?"同行材料 · 仅供查找":"对照原话 · 原稿顺序"}</strong>
      ${source.repeated?"<p>同秒有多段发言，请逐段核对说话人。</p>":""}
      ${source.unordered?"<p>时码未按顺序排列，请以原稿段号为准。</p>":""}
      <div class="basis-box" data-edit-source>${evidenceLines(source)}</div></div>`:""}
    ${row.dept_tag?'<p class="banner warn">仍会保留冲突或待澄清标记，请处理后再核实。</p>':""}
    <div data-impact>${impact?renderImpact(impact,{editing:true,droppedOnly:change.droppedOnly}):""}</div>
  </div>`;
}

function mountEditor(row,type){
  const action=type==="action" || type==="promise";
  const table=action?"actions":type==="fact"?"facts":"judgments";
  const writePath="/api/"+table+"/"+encodeURIComponent(row.id);
  const events=new AbortController();
  let ticket=null,reading=null,writing=false;
  function cancelRead(){
    reading?.abort();
    reading=null;
  }
  openModal({size:"xl",title:"编辑"+titles[type],protectEdits:"条目修改",body:form(row,action),
    footer:`<span class="help" data-edit-message role="status"></span><span class="spacer"></span>
      <button type="button" class="btn" data-cancel>取消</button>
      <button type="button" class="btn" data-edit-back hidden>继续编辑</button>
      <button type="button" class="btn primary" data-edit-preview>核对修改</button>
      <button type="button" class="btn primary" data-save hidden disabled>确认保存</button>`,
    onClose(){events.abort();cancelRead();},
    onMount(root,handle){
      const q=selector=>root.querySelector(selector);
      const form=q("[data-edit-form]"),check=q("[data-edit-check]"),message=q("[data-edit-message]");
      const save=q("[data-save]"),preview=q("[data-edit-preview]"),back=q("[data-edit-back]");
      const notice=text=>{message.textContent=text;};
      function editing(){
        if(writing)return;
        cancelRead();
        ticket=null;
        check.hidden=save.hidden=back.hidden=save.disabled=true;
        form.hidden=preview.hidden=false;
        check.replaceChildren();
        const change=draft(root,row,action);
        preview.disabled=Boolean(change.error);
        notice(change.error||change.note||"先核对修改，再确认保存。");
      }
      function stop(){
        if(!reading)return;
        cancelRead();
        if(ticket){save.disabled=false;notice("尚未写入。请核对后确认保存。");}
        else editing();
      }
      const alive=read=>root.isConnected && !root.inert && !read.signal.aborted;

      const observer=new MutationObserver(()=>{if(root.inert || document.body.classList.contains("pc-covered"))stop();});
      observer.observe(root,{attributes:true,attributeFilter:["inert"]});
      observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
      events.signal.addEventListener("abort",()=>observer.disconnect(),{once:true});
      window.addEventListener("hashchange",stop,{capture:true,signal:events.signal});
      root.addEventListener("input",editing);
      root.addEventListener("change",editing);
      root.addEventListener("mousedown",e=>{if(e.target===root)stop();},true);
      root.addEventListener("click",e=>{if(e.target.closest("[data-cancel],[data-close]"))stop();},true);
      window.addEventListener("keydown",e=>{if(e.key==="Escape")stop();},{capture:true,signal:events.signal});
      q("[data-cancel]").onclick=()=>handle.dismiss();
      back.onclick=()=>{editing();q("#editContent").focus();};
      preview.onclick=async()=>{
        const change=draft(root,row,action);
        if(change.error || writing || reading)return;
        const read=reading=new AbortController();
        preview.disabled=true;
        notice("正在核对原话和相关记录…");
        try{
          const [source,impact]=await Promise.all([locate(row,change.point,read.signal),change.impact?loadImpact(type,row):null]);
          if(!alive(read))return;
          check.innerHTML=comparison(row,change,source,impact);
          ticket={change,impact};
          form.hidden=preview.hidden=true;
          check.hidden=save.hidden=save.disabled=back.hidden=false;
          handle.body.scrollTop=0;
          notice("尚未写入。请核对后确认保存。");
          back.focus({preventScroll:true});
        }catch(e){
          if(alive(read)){notice(errMessage(e));preview.disabled=false;}
        }finally{if(reading===read)reading=null;}
      };
      save.onclick=async()=>{
        if(!ticket || writing || reading)return;
        const {change,impact}=ticket;
        const read=reading=new AbortController();
        save.disabled=true;
        if(impact){
          notice("正在复核影响范围…");
          try{
            const latest=await loadImpact(type,row);
            if(!alive(read))return;
            if(latest.stamp!==impact.stamp){
              ticket.impact=latest;
              const slot=q("[data-impact]");
              slot.innerHTML=renderImpact(latest,{editing:true,droppedOnly:change.droppedOnly,changed:true});
              slot.scrollIntoView({block:"nearest"});
              notice("影响范围已更新，请重新核对。");
              save.disabled=false;
              return;
            }
          }catch(e){
            if(alive(read)){notice(errMessage(e));save.disabled=false;}
            return;
          }finally{if(reading===read)reading=null;}
        }
        if(!alive(read))return;
        reading=null;
        writing=true;
        root.dataset.proofSaving="1";
        const restore=busy(save,"保存中…");
        const lock=[...root.querySelectorAll("input:not(:disabled),select:not(:disabled),textarea:not(:disabled),button:not(:disabled)")];
        lock.forEach(el=>el.disabled=true);
        try{
          const result=await patch(writePath,{...change.changes,revision:row.revision,impactStamp:impact?.stamp});
          if(!root.isConnected)return;
          handle.close();
          toastOk(result.note || "修改已保存");
          emit("status:refresh");
          render({keepScroll:true});
        }catch(e){
          if(!root.isConnected)return;
          writing=false;
          delete root.dataset.proofSaving;
          lock.forEach(el=>el.disabled=false);
          restore();
          editing();
          notice(errMessage(e)+" 输入已保留。");
        }
      };
      editing();
    }
  });
}

export async function editItem(el){
  const {id,type,session,revision}=el.dataset;
  if(!session || !id || !Object.hasOwn(titles,type))return toastErr("请从原场次打开条目。");
  const href=location.href;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const restore=busy(el,"读取中…");
  window.addEventListener("keydown",e=>{if(e.key==="Escape")cancel();},{capture:true,signal:controller.signal});
  window.addEventListener("hashchange",cancel,{signal:controller.signal});
  let wait;
  const timer=setTimeout(()=>{
    if(!controller.signal.aborted && el.isConnected && href===location.href)
      wait=openModal({size:"sm",title:"读取条目",body:"正在核对当前版本…",onClose:cancel});
  },250);
  try{
    const detail=await api(path(session),{signal:controller.signal,cache:"no-store"});
    if(controller.signal.aborted || href!==location.href || !el.isConnected || document.querySelector("[data-guide-stage]"))return;
    const row=(type==="fact"?detail.facts:type==="judgment"?detail.judgments:detail.actions).find(r=>r.id===id);
    if(!row?.revision || row.session_id!==session || (revision && revision!==row.revision))return toastErr(unavailable);
    wait?.close();
    mountEditor(row,type);
  }catch(e){if(!controller.signal.aborted)toastErr(errMessage(e));}
  finally{
    clearTimeout(timer);
    wait?.close();
    controller.abort();
    restore();
  }
}
