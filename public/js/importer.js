import { on, api, esc, icon, toastOk, toastErr, openModal, confirmDialog, errMessage, emit, bytes, h } from "./core.js";
import { navigate } from "./router.js";
import { openRedaction } from "./redactModal.js";

const pad = n => String(n).padStart(2,"0");
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}

function exportDate(text) {
  const hit = text.trimStart().match(/^(?:#*\s*)?(\d{4})年(\d{1,2})月(\d{1,2})日[ \t]*(?:上午|下午|晚上)?[ \t]*\d{1,2}[:：]\d{2}/);
  if (!hit) return null;
  const date=hit[1]+"-"+pad(hit[2])+"-"+pad(hit[3]);
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date ? date : null;
}

async function request(path,payload,timeout) {
  const controller=new AbortController();
  let timer;
  try {
    return await Promise.race([
      api(path,{method:"POST",signal:controller.signal,body:JSON.stringify(payload)}),
      new Promise((_,reject)=>{
        timer=setTimeout(()=>{reject(new Error("本机服务响应超时"));controller.abort();},timeout);
      })
    ]);
  } finally {clearTimeout(timer);}
}

let active=null;
export function openImportModal(initialFiles=null) {
  if (active?.el.isConnected) {
    if (initialFiles?.length) active.addFiles(initialFiles);
    return active;
  }
  const events=new AbortController();
  return openModal({
    title:"导入文字稿", size:"lg", closable:false,
    body:`<div class="stack">
      <div class="red-entry">
        <div><strong>需要先替换姓名或项目编号？</strong><p class="help" data-red-help>请先打开本地脱敏。直接加入下方队列会立即在本机查重。</p></div>
        <button type="button" class="btn" data-redact>先做脱敏副本</button>
      </div>
      <div class="dropzone" id="impDrop" tabindex="0" role="button" aria-label="选择或拖入文字稿" data-autofocus>
        <div class="dz-icon">${icon("upload",20)}</div>
        <div class="dz-title">拖入 TXT / Markdown，或点击选择文件</div>
        <div class="dz-sub">支持多份文字稿。导入只在本机存档，不会启动分析。</div>
        <input type="file" id="impFiles" accept=".txt,.md,.markdown,text/plain,text/markdown" multiple hidden />
      </div>
      <details id="impPasteBox">
        <summary class="muted" style="cursor:pointer">或者直接粘贴文字稿</summary>
        <div class="stack" style="margin-top:10px">
          <textarea class="textarea" id="impPaste" rows="5" spellcheck="false" autocomplete="off" autocorrect="off" aria-label="粘贴文字稿" placeholder="粘贴已经转好的文字稿…"></textarea>
          <div class="row"><button type="button" class="btn sm" id="impAddPaste">${icon("plus",13)} 加入待导入</button>
          <span class="help" data-unsent hidden>粘贴区还有内容，请先加入或清空。</span></div>
        </div>
      </details>
      <div id="impList" class="stack tight"></div>
      <div data-receipt hidden></div>
      <div class="banner">${icon("info",15)}<div>导入后点「分析」先预览输入，确认后才调用模型。默认先看候选版，核对后再决定是否将场次纳入累计。<strong>事实、判断、行动和承诺仍须逐条核实。</strong></div></div>
    </div>`,
    footer:`<span class="muted" id="impCount" role="status"></span><span class="spacer"></span>
      <button type="button" class="btn" data-cancel>取消</button>
      <button type="button" class="btn primary" data-import disabled>导入</button>`,
    onClose() {
      events.abort();
      active=null;
    },
    onMount(root,handle) {
      active=handle;
      const q=selector=>root.querySelector(selector);
      const drop=q("#impDrop"), input=q("#impFiles"), paste=q("#impPaste"), add=q("#impAddPaste");
      const list=q("#impList"), submit=q("[data-import]"), cancel=q("[data-cancel]");
      const close=h(`<button class="icon-btn" type="button" aria-label="关闭" data-close>${icon("x",18)}</button>`);
      q(".modal-head").append(close);
      const entries=[], receipts=[], saved=new Map();
      let serial=0, reading=0, running=false, confirming=false, redacting=false, privateBatch=false;
      const redact=q("[data-redact]");

      function startPrivate(files=null) {
        if(redacting || running || confirming || reading || (!privateBatch && (entries.length || receipts.length)))return;
        privateBatch=redacting=root.inert=true;
        drop.hidden=q("#impPasteBox").hidden=true;
        openRedaction({
          initialText:paste.value,initialFiles:files,
          accept(content){
            if(!root.isConnected || !redacting || running || reading || confirming)return false;
            enqueue(content,"脱敏副本-"+(serial+1)+".txt");
            return true;
          },
          closed(){redacting=root.inert=false;update();redact.focus();}
        });
        paste.value="";
        update();
      }
      redact.onclick=()=>startPrivate();
      for(const event of ["dragover","drop"])window.addEventListener(event,e=>{
        if(!privateBatch || redacting)return;
        e.preventDefault();e.stopImmediatePropagation();
        if(event==="drop" && e.dataTransfer?.files.length)startPrivate(Array.from(e.dataTransfer.files));
      },{capture:true,signal:events.signal});
      const dirty=()=>reading || entries.length || paste.value.trim();
      const ready=entry=>!entry.checking && !entry.checkError && (!entry.blocked || entry.override.checked);
      function update() {
        const peer=new Map();
        for (const f of entries) {
          const same=peer.get(f.key);
          if (!same) peer.set(f.key,f);
          const existing=saved.get(f.key) || f.duplicate;
          const reason=existing ? "与已存档的「"+(existing.title||existing.id)+"」重复" : same ? "与本批第 "+same.serial+" 份内容相同" : "";
          f.blocked=!!reason;
          if (!reason) f.override.checked=false;
          f.override.parentElement.hidden=!reason || f.checking || !!f.checkError;
          f.retry.parentElement.hidden=!f.checkError;
          f.status.textContent=f.checking?"正在查重…":f.checkError || reason;
          f.view.hidden=!existing?.id || f.checking || !!f.checkError;
          if (!f.view.hidden) f.view.href="#/sessions/"+encodeURIComponent(existing.id);
          f.error.textContent=f.failure;
        }
        const checking=entries.filter(f=>f.checking).length;
        const n=entries.filter(ready).length;
        const unsent=!!paste.value.trim();
        q("[data-unsent]").hidden=!unsent;
        q("#impCount").textContent=running?"正在导入，请勿关闭…":reading?"正在读取文件…":checking?"正在查重 "+checking+" 份":
          unsent?"粘贴内容待加入":entries.length?`待导入 ${n} 场${entries.length>n?" · 暂跳过 "+(entries.length-n)+" 份":""}`:"";
        submit.disabled=redacting || running || !!reading || !!checking || unsent || !n;
        redact.disabled=redacting || running || !!reading || (!privateBatch && !!(entries.length || receipts.length));
        redact.textContent=privateBatch?(serial?"再做一份脱敏副本":"打开脱敏窗口"):unsent?"将粘贴内容移到脱敏窗口":"先做脱敏副本";
        q(".red-entry strong").textContent=privateBatch?"本次只导入已核对的脱敏副本":"需要先替换姓名或项目编号？";
        q("[data-red-help]").textContent=privateBatch?
          "可继续拖入下一份原稿，逐份核对。请勿在标题中填回真实姓名。":entries.length || receipts.length?
          "已加入的内容已进入本机查重。请在另一次导入开始前选择脱敏。":
          "请先打开本地脱敏。直接加入下方队列会立即在本机查重。";
        submit.textContent=running?"导入中…":entries.some(f=>f.failure && ready(f))?"重试导入":"导入";
        cancel.textContent=receipts.length?"结束导入":"取消";
      }
      function remove(f) {
        entries.splice(entries.indexOf(f),1);
        f.el.remove();
      }

      async function check(f) {
        f.checking=true;
        f.checkError="";
        f.override.checked=false;
        update();
        try {
          const r=await request("/api/sessions/check-duplicate",{content:f.content},15000);
          f.duplicate=r.duplicate || null;
        } catch(e) {
          f.checkError="查重未完成，请重试。"+errMessage(e);
        } finally {
          f.checking=false;
          if (f.el.isConnected) update();
        }
      }
      function enqueue(content,name) {
        const id=++serial, header=exportDate(content);
        const size=new TextEncoder().encode(content).byteLength;
        let chars=0;
        for(const _ of content) chars++;
        const title=name?name.replace(/\.(txt|md|markdown)$/i,""):"粘贴文字稿 "+id;
        const filename=name || "粘贴-"+id+".txt";
        const el=h(`<div class="file-row" data-i="${id}">
          <span class="dim num">${pad(id)}</span>
          <div class="fr-name">
            <input class="input" data-field="title" aria-label="第 ${id} 场标题" value="${esc(title)}" placeholder="场次标题">
            <div class="help" style="overflow-wrap:anywhere;margin-top:4px">
              ${esc(filename)} · <span title="UTF-8 · ${size} 字节">${bytes(size)} · ${chars} 字符</span> ·
              <span data-date-note></span>
              <div style="color:var(--warn)" data-status></div>
              <div style="color:var(--danger)" data-error></div>
              <span hidden><button class="btn xs" type="button" data-recheck>重新查重</button></span>
              <a data-existing target="_blank" rel="noopener" hidden>在新标签页核对原稿 ↗</a>
              <label hidden><input type="checkbox" data-extra> 仍作为新场次导入</label>
            </div>
          </div>
          <input class="input" type="date" aria-label="第 ${id} 场访谈日期" data-field="date" value="${header||today()}" style="width:150px" required>
          <button class="icon-btn" type="button" data-remove aria-label="移除第 ${id} 份">${icon("x",15)}</button>
        </div>`);
        const field=s=>el.querySelector(s);
        const f={el,serial:id,content,name:filename,key:content.trim().replace(/\r\n?/g,"\n"),failure:"",
          title:field("[data-field=title]"),date:field("[data-field=date]"),retry:field("[data-recheck]"),
          override:field("[data-extra]"),view:field("[data-existing]"),status:field("[data-status]"),error:field("[data-error]")};
        const initialDate=f.date.value;
        f.date.oninput=()=>{
          field("[data-date-note]").textContent=!f.date.value?"请填写访谈日期":
            f.date.value!==initialDate ? (header?"已改日期，原稿首行为 "+header:"已手动修改日期"):
            header?"日期取自文字稿首行":"默认今天，请核对访谈日期";
        };
        f.date.oninput();
        entries.push(f);
        list.append(el);
        field("[data-remove]").onclick=()=>{if(!running){remove(f);update();}};
        f.override.onchange=update;
        f.retry.onclick=()=>{if(!running && !f.checking) check(f);};
        check(f);
      }
      handle.addFiles=async fileList=>{
        if (redacting)return;
        if (privateBatch)return startPrivate(Array.from(fileList||[]));
        if (running) return toastErr("正在导入，请完成后再添加文件。");
        reading++;
        update();
        try {
          for (const file of Array.from(fileList||[])) {
            if (!root.isConnected) break;
            if (!/\.(txt|md|markdown)$/i.test(file.name) && !/^text\/(plain|markdown)$/.test(file.type)) {
              toastErr("请使用 TXT 或 Markdown 文件，已跳过 "+file.name);
              continue;
            }
            try {
              const content=await file.text();
              if (!root.isConnected) break;
              if (!content.trim()) toastErr("文字稿为空，已跳过 "+file.name);
              else enqueue(content,file.name);
            } catch (e) {toastErr("无法读取 "+file.name+"，"+errMessage(e));}
          }
        } finally {reading--;update();}
      };
      drop.onclick=e=>{if(e.target!==input && !running) input.click();};
      drop.onkeydown=e=>{if(e.key==="Enter" || e.key===" "){e.preventDefault();if(!running) input.click();}};
      drop.ondragover=e=>{e.preventDefault();drop.classList.add("drag");};
      drop.ondragleave=()=>drop.classList.remove("drag");
      drop.ondrop=e=>{e.preventDefault();drop.classList.remove("drag");handle.addFiles(e.dataTransfer.files);};
      input.onchange=()=>{handle.addFiles(input.files);input.value="";};
      paste.oninput=update;
      add.onclick=()=>{
        if (redacting || privateBatch || running) return;
        if (!paste.value.trim()) return toastErr("请先粘贴文字稿");
        const content=paste.value;
        paste.value="";
        enqueue(content);
      };
      function finish() {
        handle.close();
        if (receipts.length) navigate("/sessions/"+encodeURIComponent(receipts[0].id));
      }
      async function requestClose() {
        if (redacting || running || confirming) return;
        if (!dirty()) return finish();
        confirming=true;
        const yes=await confirmDialog({title:"放弃尚未导入的文字稿？",message:"关闭后会清空此窗口的待导入内容。已经存档的场次会保留。",confirmText:"放弃并关闭",cancelText:"继续导入",danger:true});
        confirming=false;
        if (yes) finish();
      }
      cancel.onclick=close.onclick=requestClose;
      root.addEventListener("mousedown",e=>{if(e.target===root) requestClose();});
      window.addEventListener("keydown",e=>{
        if(e.key==="Escape" && root===root.parentElement?.lastElementChild){
          e.preventDefault();e.stopImmediatePropagation();requestClose();
        }
      },{capture:true,signal:events.signal});
      window.addEventListener("beforeunload",e=>{if(dirty()){e.preventDefault();e.returnValue="";}},{signal:events.signal});
      function lock(value) {
        running=value;
        root.querySelectorAll("input,textarea,button").forEach(el=>el.disabled=value);
        drop.setAttribute("aria-disabled",String(value));
        update();
      }
      submit.onclick=async()=>{
        if (redacting || running || confirming || submit.disabled) return;
        const batch=entries.filter(ready);
        for(const f of batch) if(!f.date.reportValidity()) return;
        lock(true);
        const before=receipts.length;
        try {
          for (const [index,f] of batch.entries()) {
            q("#impCount").textContent=`正在存档 ${index+1} / ${batch.length}，请勿关闭`;
            try {
              const r=await request("/api/sessions/import",{title:f.title.value.trim()||f.name,date:f.date.value,filename:f.name,content:f.content,requireUnique:!f.override.checked},60000);
              if (!r.session?.id) throw new Error("没有收到场次编号");
              const item={id:r.session.id,title:r.session.title};
              saved.set(f.key,item);
              receipts.push(item);
              remove(f);
            } catch (e) {
              f.failure="未确认导入成功。"+errMessage(e);

              await check(f);
            }
          }
        } finally {lock(false);}
        const count=receipts.length-before;
        if (count) emit("status:refresh");
        if (!entries.length) {
          toastOk(`已导入 ${receipts.length} 场。点「分析」可先预览输入。`);
          return finish();
        }
        const receipt=q("[data-receipt]");
        receipt.hidden=!receipts.length;
        if (receipts.length) receipt.className="banner accent";
        receipt.textContent=`已存档 ${receipts.length} 场。剩余材料保留在此处，重试时只提交待导入项。`;
        if (entries.some(f=>f.failure)) toastErr("有材料未确认导入成功，请核对提示后重试。");
      };
      update();
      if (initialFiles?.length) handle.addFiles(initialFiles);
    }
  });
}

on("import:open",()=>openImportModal());
