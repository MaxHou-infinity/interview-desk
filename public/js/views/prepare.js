import { esc, icon, toastOk, toastErr, confirmDialog, errMessage, get, state } from "../core.js";
import {mountPace} from "../pace.js";
import {mountProbe} from "../probe.js";
import {offerOutlines,outlineSlots} from "../outlineSlots.js";
import {beginNotebook,localDay,localTime} from "../notebookStart.js";
import {sheetHref,loadSheet,renderSheet,mountSheet} from "../sheet.js";

const scenes = [
  ["regular", "日常一对一", "了解近期体验，约定一件能提供的支持。", [
    "今天你最想聊哪件事？",
    "最近哪次工作让你觉得很有成就感？当时做对了什么？",
    "哪件事比你预想的更费力？能从最近一次说起吗？",
    "你试过哪些办法？还有什么是你希望我帮忙的？",
    "我们各自接下来做什么，什么时候一起看进展？",
  ]],
  ["hiring", "招聘面试", "围绕岗位要求，区分个人贡献与团队成果。", [
    "这个岗位的哪些工作与你做过的项目最接近？能选一个例子吗？",
    "当时要实现什么目标？你本人负责哪一部分？",
    "遇到最大的难点时，你考虑过哪些方案？最后怎么选择的？",
    "你如何确认结果达到了要求？哪些结果来自团队其他成员的工作？",
    "如果再做一次，你会调整哪一步？",
    "关于这个岗位或未来的合作方式，你还希望了解什么？",
  ]],
  ["onboarding", "入职回访", "找出适应过程中的具体障碍和支持需求。", [
    "到目前为止，实际工作和入职前的预期有哪些相同和不同？",
    "最近一次独立完成任务时，哪一步最顺利，哪一步卡住了？",
    "你是怎么找到需要的信息或协作人的？",
    "对于接下来一个月的目标，哪些地方还需要说清楚？",
    "我们先补上哪一项支持？什么时候再看看是否有用？",
  ]],
  ["review", "绩效沟通", "回到事先约定的目标和可观察的结果。", [
    "回顾这个周期，你最想先讨论哪个目标？",
    "原来的约定是什么？目前有哪些可以核对的结果？",
    "选一个关键节点，当时你做了什么，带来了什么变化？",
    "哪些条件影响了结果？有没有和我们现在的理解不同的例子？",
    "下个周期想尝试什么调整？我们用什么信号判断是否有效？",
  ]],
  ["stay", "留任访谈", "了解继续投入的条件，确认可以改变的部分。", [
    "最近什么工作最让你愿意投入？能说说具体的一天吗？",
    "有什么事情在持续消耗你的精力？它通常在什么情况下出现？",
    "往后半年，你希望在哪方面有更多发展机会？",
    "如果能先调整一件事，你希望从哪件开始？",
    "哪些内容可以由我带去沟通？我们约在什么时候反馈？",
  ]],
  ["exit", "离职访谈", "尊重对方可分享的范围，梳理事实和改进建议。", [
    "关于这段工作经历，你希望我们先聊哪些部分？",
    "在你愿意分享的范围内，哪些因素影响了这次决定？",
    "有没有一个具体时刻，让你的想法发生了变化？",
    "哪些做法值得保留？如果给下一位同事改善一件事，你会选什么？",
    "还有哪些交接或支持需要确认？哪些反馈可以转述，如何转述？",
  ]],
  ["business", "业务走访", "从一次真实交付，找出值得验证的业务问题。", [
    "最近哪一次交付最能说明你们现在的工作情况？",
    "从收到需求到交付，能按先后带我走一遍吗？",
    "哪一步最影响客户或结果？你是怎么知道的？",
    "有没有一次看起来很相似，最后结果却不同？",
    "我们可以从哪些原始记录、哪些亲历者那里再核对？",
    "如果只试一个改变，你想试什么？我们怎么判断它有用？",
  ]],
  ["leadership", "管理者反馈", "了解自己的做法如何影响团队，约好可观察的改变。", [
    "最近一次我们一起做决定时，我做的哪件事对你有帮助？",
    "有没有哪一刻，你本来想补充或提出不同意见？",
    "当时我说了什么、做了什么？对你接下来的选择有什么影响？",
    "哪一类决定你想自己做？你希望我什么时候介入？",
    "下一次碰到类似的事，我可以换一种什么做法？",
    "我们什么时候回来看，这个变化有没有帮到你？",
  ]],
];

export const prepareView = {
  title: (ctx,d)=>d.sheet?"面谈准备单":"访谈提纲",
  subtitle: (ctx,d)=>d.sheet?"确定目标和边界，再带着问题去听":"选择场景，按实际需要调整问题",
  load(ctx) {
    if (ctx.query.standby==="1") return {standby:true};
    if (ctx.query.sheet==="1") return loadSheet(ctx);
    const [key, title, goal, prompts] = scenes.find(s => s[0] === ctx.query.scene) || scenes[0];
    return { key, title, goal, questions: prompts.map(text => ({ text })) };
  },
  render(ctx, d) {
    if (d.sheet) return renderSheet(ctx,d,scenes);
    if (d.standby) return `<section class="card pad" data-guide-standby><h2>已暂停展示</h2>
      <p>结束共享后，可回到编辑页继续准备。</p><button class="btn" data-return-guide>返回编辑</button></section>`;
    return `<div class="guide-wrap">
      <nav class="guide-scenes no-print" aria-label="访谈场景">${scenes.map(([id, name]) =>
        `<a href="#/prepare?scene=${id}" ${id === d.key ? 'aria-current="page"' : ""}>${name}</a>`).join("")}</nav>
      <article class="card guide-page">
        <div class="row between"><h2>${d.title}</h2><a class="btn sm no-print" href="${esc(sheetHref({scene:d.key}))}" data-open-sheet>用模板做面谈准备单</a></div><p class="muted">${d.goal}</p>
        <div class="guide-tip no-print">${icon("message",18)}<span>开场先说明目的、预计时长和记录用途。如需录音，先征得对方同意。</span></div>
        ${questionEditor()}
      </article>
      <div class="row between no-print guide-after">访谈结束后，可导入文字稿复盘。<button class="btn" data-action="import:open">${icon("upload")} 导入文字稿</button></div>
    </div>`;
  },
  mount(ctx, root, d) {
    if (d.sheet) return mountSheet(ctx,root,d,scenes,startPresentation);
    if (d.standby) {
      if (document.querySelector("[data-guide-stage]")) {
        root.querySelector("[data-guide-standby]")?.remove();
        return;
      }
      const dest=history.state?.guideReturn || "";
      const stage=document.createElement("section");
      stage.dataset.guideStage="";
      stage.className="guide-paused";
      stage.append(root.querySelector("[data-guide-standby]"));
      document.body.classList.add("guide-projecting");
      document.body.append(stage);
      const events=new AbortController();
      protectStage(events,location.href,dest,()=>{});
      window.addEventListener("keydown",e=>e.stopImmediatePropagation(),{capture:true,signal:events.signal});
      stage.querySelector("[data-return-guide]").onclick=()=>{
        events.abort();
        stage.remove();
        document.body.classList.remove("guide-projecting");
        ctx.navigate(/^#\/(prepare|brief|studies)(?:$|[?\/])/.test(dest)?dest:"/prepare",{replace:true});
      };
      return;
    }
    return mountEditor(root, "scene:" + d.key, d.questions,null,{ctx,origin:"scene",title:d.title});
  },
};

export function questionEditor() {
  return `<section class="guide">
    <div class="row between no-print guide-tools">
      <span class="guide-progress" role="status"></span>
      <div class="row">
        <button class="btn sm ghost" data-reset>重置</button>
        <button class="btn sm ghost" data-copy disabled>${icon("copy",14)} 只复制问题</button>
        <button class="btn sm" data-guide-print disabled>只打印问题</button>
        <button class="btn sm" data-action="brief:print" disabled>完整打印</button>
        <button class="btn primary" data-guide-focus disabled>${icon("message",15)} 面谈专注</button>
      </div>
    </div>
    <div class="nb-start no-print">
      <span class="guide-save" role="status"></span>
      <button type="button" class="btn sm" hidden data-outline-switch>切换面谈</button>
      <button type="button" class="btn sm" disabled data-nb-start>${icon("edit",14)} 存为面谈手记</button>
      <button type="button" class="btn sm" hidden data-nb-notes>仅保留私人笔记</button>
    </div>
    <p class="guide-privacy no-print">专注、复制和单独打印只展示问题，请先检查问题文字。打印或存 PDF 请用上方按钮，完整打印会带上笔记和参考资料。</p>
    <button class="btn sm no-print" data-guide-keep hidden>核对后沿用草稿</button>
    <ol class="brief-questions"></ol>
    <button class="btn no-print" data-add>${icon("plus",15)} 添加问题</button>
  </section>`;
}

async function draftVersion(questions,version) {
  if (!globalThis.crypto?.subtle) return null;
  const bytes=new TextEncoder().encode(JSON.stringify([questions,version]));
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
}

const printGuards=new WeakMap();
export async function printEditor(button) {
  const editor=button.closest(".guide");
  if (!editor || !editor.isConnected || button.disabled) return;
  const check=printGuards.get(editor);
  if (editor.classList.contains("guarded") && (!check || !await check())) return;
  if (!editor.isConnected || button.disabled) return;

  const original=location.href,prior=history.state,title=document.title;
  const masked=location.origin+location.pathname+"#/prepare?standby=1";
  try {
    history.replaceState(null,"",masked);
    document.title="内部访谈资料";
    editor.classList.add("guide-print-approved");
    window.print();
  } catch { toastErr("无法安全打开打印，请检查浏览器设置。"); }
  finally {
    editor.classList.remove("guide-print-approved");
    if(location.href===masked){
      history.replaceState(prior,"",original);
      document.title=title;
    }
  }
}

export async function mountEditor(root, key, questions, version=null, {ctx,validate,origin="scene",title="面谈"}={}) {
  ctx?.protectEdits("面谈记录",()=>!!root.querySelector(".guide[data-outline-unsaved]"));
  const editor = root.querySelector(".guide");
  if (validate) {
    editor.classList.add("guarded");
    editor.querySelector(".guide-privacy").textContent="专注、复制和单独打印只展示问题，请先检查问题文字。打印或存 PDF 请用上方按钮核对资料，完整打印会带上笔记和参考记录。";
  }

  if(origin==="scene")await get("/api/health?view=version");
  const workspaceId=state.workspaceId;
  if(!editor.isConnected)return;
  const options=outlineSlots(key,workspaceId);
  const open=(host,slot)=>openDraft(host,slot,questions,version,{validate,origin,title,workspaceId,root,key});
  if(options.list.length)return offerOutlines(editor,options,workspaceId,open);
  return open(editor,options.fresh);
}

async function openDraft(editor,slot,questions,version,{validate,origin,title,workspaceId,root,key}){
  const storageKey=slot?.key;
  const list=editor.querySelector("ol");
  const saveLabel=editor.querySelector(".guide-save");
  const swap=editor.querySelector("[data-outline-switch]");
  let started=localTime();
  const returnToOutlines=()=>{
    if(!editor.isConnected||document.querySelector("[data-privacy-cover]")||swap.disabled)return;
    const page=document.createElement("template");
    page.innerHTML=questionEditor();
    editor.replaceWith(page.content);
    return mountEditor(root,key,questions,version,{validate,origin,title}).catch(()=>toastErr("无法切换，请核对服务后刷新。"));
  };
  swap.onclick=returnToOutlines;
  swap.textContent=slot?"面谈 "+slot.number+" · 另开或切换":"切换面谈";
  swap.hidden=!slot;
  const blank = () => questions.map((q,i) => ({ original: i, text: q.text, asked: false, note: "" }));
  const signature = await draftVersion(questions,version).catch(()=>null);
  if(!editor.isConnected)return;
  let rows = blank(), day=localDay();
  let changed = false, blocked=false, validating=false, restored=false;
  const blockedNotice="参考资料已变化，已暂停展示、复制和打印。请保留草稿并刷新核对。";
  const unavailable = "暂存不可用，离开前请保存手记。";
  const stale = "日期或参考资料已变化。旧稿已隔离，核对后才能继续。新场次请另开一场。";
  const info = "改动暂存在本标签页。下次要用，请存为私人手记。";
  saveLabel.textContent = storageKey?info:unavailable;
  try {
    const data = storageKey && JSON.parse(sessionStorage.getItem(storageKey));
    if (data && Array.isArray(data.rows) && data.rows.length && data.rows.every(r => typeof r?.text === "string" && typeof r.note === "string")) {
      rows = data.rows.map(r=>({ original:Number.isInteger(r.original)?r.original:undefined,
        text:r.text, asked:r.asked===true && !!r.text.trim(), note:r.note }));
      const legacy = version==null && data.base===JSON.stringify(questions);
      restored=true;
      started=typeof data.started==="string"&&/^\d{2}:\d{2}$/.test(data.started)?data.started:"";
      changed = (!legacy && (!signature || data.base !== signature)) || data.day!==day;
      if(typeof data.day==="string" && /^\d{4}-\d{2}-\d{2}$/.test(data.day))day=data.day;
      saveLabel.textContent = "已打开这场的提纲和笔记。换人请另开一场。";
    }
  } catch { saveLabel.textContent = unavailable; }
  if (changed) saveLabel.textContent = stale;
  const nonEmpty=()=>rows.filter(r=>r.text.trim());
  const keep=editor.querySelector("[data-guide-keep]");
  const capture=editor.querySelector("[data-nb-start]");
  const notes=editor.querySelector("[data-nb-notes]");
  function progress() {
    const active=nonEmpty();
    editor.querySelector(".guide-progress").textContent = "已问 " + active.filter(r=>r.asked).length + " / " + active.length;
    editor.querySelectorAll("[data-copy],[data-guide-focus],[data-guide-print]").forEach(b=>b.disabled=changed || blocked || validating || !active.length);
    editor.querySelector("[data-action='brief:print']").disabled=changed || blocked || validating;
    editor.classList.toggle("guide-stale",changed || blocked);
    capture.disabled=!workspaceId || changed || blocked || validating || !rows.some(r=>r.text.trim() || r.note.trim());

    notes.hidden=!workspaceId || !(changed || blocked) || !rows.some(r=>r.note.trim());
    capture.hidden=!notes.hidden;
    list.inert=changed;
    list.classList.toggle("nb-hidden",changed);
    editor.querySelector("[data-add]").disabled=changed;
    keep.hidden=!changed || blocked;
    if (blocked) saveLabel.textContent=blockedNotice;
  }
  function save() {
    progress();
    editor.dataset.outlineUnsaved="";
    if(!storageKey){saveLabel.textContent=unavailable;return;}
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ base: changed ? null : signature, day, started, rows }));
      delete editor.dataset.outlineUnsaved;
      swap.disabled=false;
      saveLabel.textContent = blocked ? blockedNotice : changed ? stale : info;
    } catch { swap.disabled=true;saveLabel.textContent = changed ? stale+" "+unavailable : unavailable; }
  }
  function draw() {
    list.innerHTML = rows.map((r,i) => {
      const q = !changed && questions[r.original];
      const src = q?.source;
      const op = (cmd, name, glyph, disable) => `<button class="icon-btn" type="button" data-cmd="${cmd}" aria-label="${name}第 ${i+1} 问" title="${name}" ${disable ? "disabled" : ""}>${icon(glyph,15)}</button>`;
      return `<li data-index="${i}" class="${r.asked ? "asked" : ""}">
        <input class="no-print" type="checkbox" aria-label="第 ${i+1} 问已问" ${!r.text.trim()?"disabled":""} ${r.asked ? "checked" : ""}>
        <div class="guide-line">
          <textarea rows="1" class="brief-q-text no-print" aria-label="问题 ${i+1}" placeholder="输入想问的问题" spellcheck="false">${esc(r.text)}</textarea>
          <div class="print-text" data-print-q>${esc(r.text)}</div>
          ${src ? `<div class="question-context">${esc(src.context)} <a class="brief-src" href="${esc(src.href)}">${r.text === q.text ? "参考" : "改写前参考"} · ${esc(src.label)} ↗</a></div>` : ""}
          <details class="no-print" ${r.note ? "open" : ""}><summary>访谈笔记</summary>
            <textarea rows="2" class="textarea" aria-label="问题 ${i+1} 的笔记" placeholder="记下具体事例、待核实的细节或约定…">${esc(r.note)}</textarea>
          </details>
          <div class="print-text" data-print-note>${esc(r.note)}</div>
        </div>
        <div class="guide-ops no-print">${op("up","上移","arrowUp",i===0)}${op("down","下移","arrowDown",i===rows.length-1)}${op("remove","移除","x",rows.length===1)}</div>
      </li>`;
    }).join("");
    progress();
  }
  draw();
  keep.onclick=async()=>{
    if (!await confirmDialog({title:"确认仍是同一次面谈？", message:"核对以下旧稿和面谈对象。沿用后保留文字、已问标记和笔记，移除旧参考。",
      html:`<ol class="nb-preview">${rows.map(r=>`<li>${esc(r.text)}<p>${esc(r.note)}</p></li>`).join("")}</ol>`,confirmText:"沿用草稿"})) return;
    rows=rows.map(r=>({...r,original:undefined}));
    changed=false;
    save();
    draw();
  };
  async function check(target=editor) {

    if (validating || blocked || changed || !target.isConnected) return false;
    if (!validate) return true;
    validating=true;
    progress();
    try {
      const valid=await validate();
      if (!target.isConnected || document.querySelector("[data-privacy-cover]")) return false;
      if (valid!==true) {
        blocked=true;
        toastErr(blockedNotice);
        return false;
      }
      return !changed;
    } catch (err) {
      if (editor.isConnected) toastErr("未能核对参考资料，请稍后重试。"+errMessage(err));
      return false;
    } finally {validating=false;progress();}
  }
  if (validate) printGuards.set(editor,check);
  function handoff(notesOnly){
    if(notesOnly ? notes.hidden : capture.disabled)return;
    const snapshot=JSON.stringify(rows);
    let draft;
    try { if(storageKey)draft=sessionStorage.getItem(storageKey); } catch {}
    beginNotebook({
      workspaceId,notesOnly,restored,origin:notesOnly?"recovery":origin,
      title:(notesOnly?"私人笔记":title)+" · "+localTime(),date:day,
      rows:notesOnly ? rows.flatMap(({note},i)=>note.trim()?[{text:"第 "+(i+1)+" 问的笔记",note}]:[]) :
        rows.map(({text,asked,note})=>({text,asked,note})),
      validate:async()=>editor.isConnected && (notesOnly || await check()) && JSON.stringify(rows)===snapshot,
      after:()=>{
        if (JSON.stringify(rows)===snapshot)delete editor.dataset.outlineUnsaved;
        try {
          if (draft && JSON.stringify(rows)===snapshot && sessionStorage.getItem(storageKey)===draft)
            sessionStorage.removeItem(storageKey);
        } catch {}
      }
    });
  }
  capture.onclick=()=>handoff(false);
  notes.onclick=()=>handoff(true);
  const present=async print=>{
    if (validate && !await check()) return;
    const active=nonEmpty();
    if (changed || !active.length) return;
    startPresentation(editor,active,r=>{
      const li=list.children[rows.indexOf(r)];
      li.querySelector("input").checked=r.asked;
      li.classList.toggle("asked",r.asked);
      save();
    },print,validate ? check : null);
  };
  editor.querySelector("[data-guide-focus]").onclick=()=>present(false);
  editor.querySelector("[data-guide-print]").onclick=()=>present(true);
  list.oninput = e => {
    const li = e.target.closest("li");
    const r = rows[li.dataset.index];
    if (e.target.type === "checkbox") {
      r.asked = e.target.checked;
      li.classList.toggle("asked", r.asked);
    } else if (e.target.matches(".brief-q-text")) {
      if (r.text.trim()!==e.target.value.trim()) {
        r.asked=false;
        li.querySelector("input").checked=false;
        li.classList.remove("asked");
      }
      r.text = e.target.value;
      li.querySelector("input").disabled=!r.text.trim();
      li.querySelector("[data-print-q]").textContent = r.text;
      const link = li.querySelector(".brief-src");
      if (link) link.textContent = (r.text === questions[r.original].text ? "参考" : "改写前参考") + " · " + questions[r.original].source.label + " ↗";
    } else {
      r.note = e.target.value;
      li.querySelector("[data-print-note]").textContent = r.note;
    }
    save();
  };
  list.onclick = async e => {
    const btn = e.target.closest("[data-cmd]");
    if (!btn) return;
    const i = Number(btn.closest("li").dataset.index);
    const cmd = btn.dataset.cmd;
    let dest = i;
    if (cmd === "remove") {
      if (!await confirmDialog({ title: "移除这个问题？", message: "问题和对应笔记将从当前草稿移除。", confirmText: "移除", danger: true })) return;
      rows.splice(i, 1);
      dest = Math.min(i,rows.length-1);
    } else {
      dest += cmd === "up" ? -1 : 1;
      [rows[i],rows[dest]] = [rows[dest],rows[i]];
    }
    save();
    draw();
    list.children[dest].querySelector("textarea").focus();
  };
  editor.querySelector("[data-add]").onclick = () => {
    rows.push({ text: "", note: "", asked: false });
    save();
    draw();
    list.lastElementChild.querySelector("textarea").focus();
  };
  editor.querySelector("[data-reset]").onclick = async () => {
    if (!await confirmDialog({ title: "恢复初始提纲？", message: "当前提纲的编辑、勾选和笔记都会清除。", confirmText: "重置", danger: true })) return;
    rows = blank();
    day=localDay();started=localTime();
    changed=restored=false;
    draw();
    try {
      if(storageKey)sessionStorage.removeItem(storageKey);
      delete editor.dataset.outlineUnsaved;
      swap.disabled=false;
      saveLabel.textContent = blocked ? blockedNotice : storageKey?"已重置。"+info:unavailable;
    } catch { saveLabel.textContent = unavailable; }
  };
  editor.querySelector("[data-copy]").onclick = async () => {
    if (validate && !await check()) return;
    const text = rows.map(r => r.text.trim()).filter(Boolean).map((s,i) => (i+1) + ". " + s).join("\n");
    try { await navigator.clipboard.writeText(text); toastOk("已复制问题，未包含笔记和参考记录"); }
    catch { toastErr("浏览器未允许复制，请手动选择问题文本。"); }
  };
}

function protectStage(events,masked,origin,pause) {
  const protect=e=>{
    e?.stopImmediatePropagation();
    if (location.href!==masked) history.replaceState({guideReturn:origin},"",masked);
    document.title="面谈问题";
    pause();
  };
  window.addEventListener("popstate",protect,{capture:true,signal:events.signal});
  window.addEventListener("hashchange",protect,{capture:true,signal:events.signal});
  return protect;
}

function startPresentation(editor,rows,onMark,printOnly,recheck,planned) {
  if (!editor.isConnected || document.querySelector("[data-guide-stage]")) return;
  const title=document.title, href=location.href, state=history.state, y=window.scrollY;
  const previous=document.activeElement;
  const stage=document.createElement("section");
  stage.dataset.guideStage="";
  stage.setAttribute("aria-label","面谈问题");
  stage.tabIndex=-1;
  stage.innerHTML=`<div class="guide-screen no-print">
    <header><b data-guide-counter></b><span data-guide-count></span>
      <button class="btn ghost" data-pause>结束展示</button></header>
    <div class="guide-stage-body"><h1 aria-live="polite"></h1></div>
    <footer>
      <div class="guide-track"></div>
      <div class="guide-control">
        <button class="btn" data-prev>← 上一问</button>
        <button class="btn primary" data-mark aria-pressed="false">标记已问</button>
        <button class="btn" data-next>下一问 →</button>
      </div>
      <p>用 ← → 切换问题，空格标记，Esc 暂停</p>
    </footer>
  </div>
  <div class="guide-paused no-print" hidden>
    <h2>已暂停展示</h2>
    <p>结束共享后再返回编辑。</p>
    <div class="guide-control">
      <button class="btn primary" data-resume>继续面谈</button>
      <button class="btn" data-leave>返回编辑</button>
    </div>
  </div>
  <ol class="guide-print-list">${rows.map(r=>`<li>${esc(r.text.trim())}</li>`).join("")}</ol>`;

  try {
    history.replaceState({guideReturn:location.hash},"",location.pathname+"#/prepare?standby=1");
  } catch {
    toastErr("无法隐藏当前页面地址，已取消展示。");
    return;
  }
  const masked=location.href;
  document.title="面谈问题";
  document.body.classList.add("guide-projecting");
  document.body.append(stage);
  const find=sel=>stage.querySelector(sel);
  const screen=find(".guide-screen"), pause=find(".guide-paused"), mark=find("[data-mark]");
  const events=new AbortController();
  const probe=printOnly?null:mountProbe(stage);
  const pace=printOnly?null:mountPace(stage,planned);
  let epoch=0;
  const protect=protectStage(events,masked,new URL(href).hash,()=>{ epoch++; if (!screen.hidden) togglePause(); });
  stage.addEventListener("privacy:pause",protect,{signal:events.signal});
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden)protect();
  },{signal:events.signal});
  window.addEventListener("pagehide",protect,{signal:events.signal});
  const observer=new MutationObserver(()=>{ if (!editor.isConnected) protect(); });
  observer.observe(document.getElementById("main"),{childList:true});
  function leave() {
    if (!stage.isConnected) return;
    events.abort();
    pace?.destroy();
    probe?.destroy();
    observer.disconnect();
    stage.remove();
    document.body.classList.remove("guide-projecting");
    if (location.href===masked) {
      history.replaceState(state,"",href);
      document.title=title;
      if (!editor.isConnected) window.dispatchEvent(new HashChangeEvent("hashchange"));
      previous?.focus({preventScroll:true});
      window.scrollTo(0,y);
    }
  }
  async function togglePause() {
    probe?.reset();
    const resume=find("[data-resume]");
    if (screen.hidden && recheck) {
      if (resume.disabled) return;
      const token=++epoch;
      resume.disabled=true;
      const valid=await recheck(stage);
      resume.disabled=false;
      if (!stage.isConnected || token!==epoch) return;
      if (!valid) {
        pause.querySelector("p").textContent="暂时无法恢复。结束共享后请返回编辑页核对。";
        return;
      }
    }
    screen.hidden=!screen.hidden;
    if(screen.hidden)pace?.pause();else pace?.resume();
    stage.classList.toggle("guide-hold",screen.hidden);
    pause.hidden=!screen.hidden;
    (screen.hidden?resume:stage).focus();
  }
  let pos=Math.max(0,rows.findIndex(r=>!r.asked));
  function show(index) {
    if (!Number.isInteger(index) || !rows[index]) return;
    probe?.reset();
    pos=index;
    const row=rows[pos];
    find("[data-guide-counter]").textContent="第 "+(pos+1)+" 问 / "+rows.length;
    find("[data-guide-count]").textContent="已问 "+rows.filter(r=>r.asked).length;
    find("h1").textContent=row.text.trim();
    find("[data-prev]").disabled=pos===0;
    find("[data-next]").disabled=pos===rows.length-1;
    mark.setAttribute("aria-pressed",String(row.asked));
    mark.textContent=row.asked?"✓ 已问":"标记已问";
    find(".guide-track").innerHTML=rows.map((r,i)=>`<button type="button" data-jump="${i}" class="${r.asked?"done":""}"
      aria-current="${i===pos}" aria-label="第 ${i+1} 问，${r.asked?"已问":"未问"}">${i+1}</button>`).join("");
    stage.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  function toggleMark() {
    if(probe?.active())return;
    rows[pos].asked=!rows[pos].asked;
    onMark(rows[pos]);
    show(pos);
  }
  stage.onclick=e=>{
    const b=e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.hasAttribute("data-prev")) show(pos-1);
    else if (b.hasAttribute("data-next")) show(pos+1);
    else if (b.hasAttribute("data-jump")) show(Number(b.dataset.jump));
    else if (b===mark) toggleMark();
    else if (b.hasAttribute("data-leave")) leave();
    else togglePause();
  };
  window.addEventListener("keydown",e=>{

    e.stopImmediatePropagation();
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if(e.target.tagName==="SELECT"&&e.key!=="Escape")return;
    if(!screen.hidden&&probe?.key(e))return;
    if (e.key==="Escape") {
      e.preventDefault();
      if (!e.repeat) togglePause();
    } else if (!screen.hidden && ["ArrowLeft","ArrowRight"].includes(e.key)) {
      e.preventDefault();
      show(pos+(e.key==="ArrowLeft"?-1:1));
    } else if (!screen.hidden && e.key===" " && e.target.tagName!=="BUTTON") {
      e.preventDefault();
      if (!e.repeat) toggleMark();
    }
  },{capture:true,signal:events.signal});
  if (document.getElementById("app").getClientRects().length) {
    leave();
    toastErr("未能隐藏内部页面，已取消展示。请刷新页面后重试。");
    return;
  }
  show(pos);
  if (printOnly) {
    stage.dataset.guidePaper="";
    try { window.print(); }
    catch { toastErr("无法打开打印，请检查浏览器设置。"); }
    finally { leave(); }
  }
}
