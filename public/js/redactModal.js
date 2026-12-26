import {esc,h,openModal,confirmDialog} from "./core.js";
import {reviewCopy,locations,labelHints,ruleLimit,sourceLimit} from "./redaction.js";

const attrs='autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"';
function passage(text,start,end){
  const left=text.slice(Math.max(0,start-26),start).split("\n").at(-1);
  const right=text.slice(end,end+26).split("\n")[0];
  return esc(left)+"<mark>"+esc(text.slice(start,end))+"</mark>"+esc(right);
}
function batch(){
  const letters="ABCDEFGHJKLNPQRSTUVWXYZ";
  return Array.from(crypto.getRandomValues(new Uint8Array(5)),n=>letters[n%letters.length]).join("");
}

export function openRedaction({initialText="",initialFiles=null,accept,closed}){
  const events=new AbortController();
  return openModal({
    title:"导入前 · 本地脱敏副本",size:"xl",closable:false,
    body:`<div class="redact">
      <div class="red-intro">仅在此窗口处理，不读取花名册。逐字匹配，区分大小写、空格与全半角。请自行核对别名、编号和上下文。</div>
      <div class="red-grid">
        <section>
          <div class="red-line"><h3>原稿</h3><small data-size></small><button class="btn sm" data-file>选取本地文件</button>
            <input type="file" hidden data-read accept=".txt,.md,.markdown,text/plain,text/markdown"></div>
          <textarea aria-label="待脱敏的原稿" class="textarea red-text" rows="7" data-source ${attrs} placeholder="在这里粘贴，或拖入一份 TXT / Markdown。原稿不会进入查重。"></textarea>
          <div class="red-line">
            <button class="btn sm" data-select>将选中文字加入替换</button>
            <button class="btn sm ghost" data-labels>列出说话人标签</button>
          </div>
          <div data-suggestions class="red-picks" hidden></div>
          <div class="red-line"><h3>替换规则</h3><small>一处设置，全文替换</small><button class="btn sm" data-add-rule>＋ 加一项</button></div>
          <div data-rules></div>
          <label data-long-label hidden><input type="checkbox" data-long> 出现包含关系时只替换完整长词</label>
          <div data-error role="alert" hidden></div>
          <div class="red-line"><button class="btn primary" data-review>生成副本，逐项核对</button><small>改动原稿或规则后需重新核对</small></div>
        </section>
        <section>
          <div data-placeholder>
            <h3>核对副本</h3>
            <p>选原稿里要替换的姓名、项目或编号。可直接使用每份稿件独立的随机代号，也可改成易读的代号。</p>
            <p>如果两条规则重叠，或代号和现有文字冲突，会先提示你处理。生成副本后还可以搜索遗漏。</p>
          </div>
          <div data-result hidden>
            <div class="red-line"><h3>副本全文</h3><small data-total></small></div>
            <textarea aria-label="将带入导入的副本全文" readonly class="textarea red-text" rows="7" data-output ${attrs}></textarea>
            <div class="red-line"><strong data-hit></strong><button class="btn sm" data-back>上一处</button><button class="btn sm" data-next>下一处</button></div>
            <div class="red-compare" data-compare></div>
            <div class="red-line"><strong>说话人标签</strong><small>核对别名和设备名</small></div>
            <div data-speakers></div>
            <div class="red-line"><input type="search" class="input" data-finder aria-label="在副本逐字查找" placeholder="在副本查找可能遗漏的词" ${attrs}>
              <button class="btn sm" data-more disabled>下一处</button><button class="btn sm" data-rule-from-search disabled>加入替换</button>
            </div>
            <p class="help" data-match role="status"></p>
            <label class="red-ack"><input type="checkbox" data-checked> 我已核对全文和剩余称呼。脱敏后仍可能辨认个人，人员关联及跨场复盘也可能变化。</label>
          </div>
        </section>
      </div>
    </div>`,
    footer:`<small class="help">加入后仅用副本查重，原文件名和替换表不带入。还需在上一步点「导入」。</small>
      <span class="spacer"></span><button type="button" class="btn" data-red-cancel>取消</button>
      <button type="button" class="btn primary" disabled data-accept>仅将副本加入查重</button>`,
    onClose(){events.abort();closed();},
    onMount(root,modal){
      const q=s=>root.querySelector(s),source=q("[data-source]"),out=q("[data-output]"),rules=q("[data-rules]");
      const send=q("[data-accept]"),checked=q("[data-checked]"),longest=q("[data-long]"),file=q("[data-read]");
      const finder=q("[data-finder]"),error=q("[data-error]"),prefix=batch();
      let preview=null,stamp="",busy=false,confirming=false,serial=0,index=0,search=[],found=0;
      const rows=()=>[...rules.querySelectorAll(".red-rule")];
      const pairs=()=>rows().map(r=>({from:r.querySelector("[data-from]").value,to:r.querySelector("[data-to]").value}));
      const key=()=>JSON.stringify([source.value,pairs(),longest.checked]);
      const dirty=()=>busy || source.value.trim() || pairs().some(r=>r.from);
      function notice(msg=""){error.textContent=msg;error.hidden=!msg;}
      function reset(keep=false){
        preview=null;stamp="";
        send.disabled=true;checked.checked=false;
        q("[data-result]").hidden=true;q("[data-placeholder]").hidden=false;
        out.value=finder.value="";search=[];
        q("[data-compare]").replaceChildren();q("[data-speakers]").replaceChildren();
        if(!keep){longest.checked=false;q("[data-long-label]").hidden=true;}
        for(const b of rules.querySelectorAll("[data-count]")){b.textContent="";b.hidden=true;}
        notice();
      }
      function editSource(){
        reset();
        q("[data-size]").textContent=source.value?source.value.length.toLocaleString("zh-CN")+" 字符":"";
        q("[data-suggestions]").replaceChildren();q("[data-suggestions]").hidden=true;
      }
      function add(value=""){
        if(value){
          const duplicate=rows().find(el=>el.querySelector("[data-from]").value===value);
          if(duplicate){duplicate.querySelector("[data-to]").focus();return;}
          const blank=rows().find(el=>!el.querySelector("[data-from]").value);
          if(blank){blank.querySelector("[data-from]").value=value;blank.querySelector("[data-to]").focus();reset();return;}
        }
        if(rows().length>=ruleLimit)return notice("最多支持 "+ruleLimit+" 条规则。");
        reset();
        const code="代"+prefix+String(++serial).padStart(2,"0");
        const el=h(`<div class="red-rule">
          <input class="input" data-from ${attrs} placeholder="要替换的原词" aria-label="要替换的原词" value="${esc(value)}">
          <span>→</span><input class="input" data-to ${attrs} aria-label="替换后的代号" value="${code}">
          <button data-count class="btn sm ghost" hidden></button>
          <button type="button" class="btn sm ghost" aria-label="移除此规则" data-drop-rule>×</button></div>`);
        rules.append(el);
        el.querySelector(value?"[data-to]":"[data-from]").focus();
      }
      function show(i){
        if(!preview)return;
        const all=preview.changes;
        index=(i+all.length)%all.length;
        const c=all[index];
        q("[data-hit]").textContent="第 "+(index+1)+" / "+all.length+" 处 · 第 "+c.line+" 行";
        q("[data-compare]").innerHTML=`<div>原稿　${passage(source.value,c.start,c.end)}</div><div>副本　${passage(out.value,c.afterStart,c.afterEnd)}</div>`;
        q("[data-back]").disabled=q("[data-next]").disabled=all.length===1;
      }
      function approval(){
        send.disabled=busy || !preview || !checked.checked || !!search.length;
      }
      function locate(next=false){
        if(!preview)return;
        if(!next){
          search=locations(out.value,finder.value);
          found=0;checked.checked=false;
        }else if(search.length)found=(found+1)%search.length;
        approval();
        q("[data-more]").disabled=search.length<=1;
        q("[data-rule-from-search]").disabled=!search.length || !source.value.includes(finder.value);
        const hint=q("[data-match]");
        if(!search.length){
          hint.textContent=finder.value?"未找到这个写法，请再核对其他写法。":"仅检查设置过的原词，不能确保完全匿名。";
        }else{
          const pos=search[found];
          hint.innerHTML=`还找到 ${found+1} / ${search.length+(search.length>20000?"+":"")} 处。${passage(out.value,pos,pos+finder.value.length)}<br>处理后请清空查找框，再确认副本。`;
        }
      }
      function run(){
        const data=reviewCopy(source.value,pairs(),{longest:longest.checked});
        reset(true);
        if(!data.ok){
          if(data.nested){
            q("[data-long-label]").hidden=false;
            const lines=data.nested.slice(0,12).map(n=>"第 "+n.line+" 行，规则 "+(n.inside+1)+" 包含 "+(n.rule+1));
            notice(data.message);
            error.append(h(`<details><summary>核对包含位置${data.nested.length>12?"（前 12 处）":""}</summary>${lines.join("<br>")}</details>`));
            return;
          }
          return notice(data.message);
        }
        preview=data;stamp=key();
        out.value=data.output;
        q("[data-result]").hidden=false;q("[data-placeholder]").hidden=true;
        q("[data-total]").textContent="替换 "+data.changes.length+" 处"+(data.nested.length?" · 长词覆盖 "+data.nested.length+" 处短词":"");
        rows().forEach((r,i)=>{
          const b=r.querySelector("[data-count]");
          b.hidden=false;b.textContent=data.counts[i]+" 处";b.disabled=!data.counts[i];
        });
        q("[data-speakers]").innerHTML=data.labels.map(({from,to})=>`<p>${esc(from)} → ${from===to?'<strong>未换</strong>':esc(to)}</p>`).join("")||"没有识别到署名，请直接核对全文。";
        if(data.remainingAliases.length || data.aliasTruncated){
          const hints=h('<div class="red-alias"></div>');
          if(data.remainingAliases.length){
            hints.append("副本仍包含原标签里的字词。点开核对，必要时缩短原规则，一起替换正文。");
            for(const alias of data.remainingAliases){
              const b=h(`<button type="button" class="btn sm" data-alias>${esc(alias)}</button>`);
              b.onclick=()=>{finder.value=alias;locate();finder.focus();};
              hints.append(b);
            }
          }
          if(data.aliasTruncated)hints.append("仅核对前 "+ruleLimit+" 个标签片段。");
          q("[data-speakers]").prepend(hints);
        }
        show(0);locate();
      }
      async function read(files){
        if(busy||confirming)return;
        if(files.length!==1){reset();return notice("请一次只放入一份文件。");}
        const f=files[0];
        if(!/\.(txt|md|markdown)$/i.test(f.name) || f.size>4*sourceLimit){reset();return notice("请选择不超过 4 MB 的 TXT / Markdown 文件。");}
        if(dirty()){
          confirming=true;
          const replace=await confirmDialog({title:"更换本地原稿？",message:"更换后会清空此处的规则和预览。",confirmText:"更换原稿"});
          confirming=false;
          if(!replace||!root.isConnected)return;
        }
        busy=true;reset();q(".red-grid").inert=true;
        try{
          const value=await f.text();
          if(!root.isConnected)return;
          if(!value.trim()||value.length>sourceLimit||/[\0\uFFFD]/.test(value))
            return notice("请选择非空的 UTF-8 文本，最多 100 万个字符。");
          source.value=value;rules.replaceChildren();editSource();add();
        }catch{notice("未能读取文件，请检查格式，再重新选择。");}
        finally{busy=false;q(".red-grid").inert=false;approval();}
      }
      async function cancel(){
        if(confirming)return;
        if(dirty()){
          confirming=true;
          const yes=await confirmDialog({title:"放弃本次脱敏？",message:"原稿和规则仅在此窗口。关闭后不会加入查重。",confirmText:"放弃并关闭",cancelText:"继续核对",danger:true});
          confirming=false;
          if(!yes)return;
        }
        modal.close();
      }
      source.value=initialText;
      initialText="";
      editSource();add();source.focus();
      source.oninput=editSource;
      q("[data-labels]").onclick=()=>{
        const panel=q("[data-suggestions]"),list=labelHints(source.value);
        panel.hidden=false;panel.replaceChildren();
        if(!list.length){panel.textContent="没有读到署名，请手动选择原词。";return;}
        for(const {label,count} of list.slice(0,80)){
          const b=h(`<button type="button" class="btn sm">＋ ${esc(label)} · ${count}</button>`);
          b.onclick=()=>add(label);
          panel.append(b);
        }
        if(list.length>80)panel.append("只列出前 80 种标签，请逐项核对。");
      };
      q("[data-select]").onclick=()=>{
        const term=source.value.slice(source.selectionStart,source.selectionEnd);
        if(!term.trim() || /[\r\n]/.test(term))return notice("请在原稿中选一个单行词。");
        add(term);
      };
      q("[data-add-rule]").onclick=()=>add();
      rules.oninput=()=>reset();
      rules.onclick=e=>{
        const b=e.target.closest("button");
        if(!b)return;
        const r=b.closest(".red-rule");
        if(b.hasAttribute("data-drop-rule")){r.remove();reset();}
        else if(preview)show(preview.changes.findIndex(c=>c.rule===rows().indexOf(r)));
      };
      longest.onchange=()=>reset(true);
      q("[data-review]").onclick=run;
      q("[data-back]").onclick=()=>show(index-1);
      q("[data-next]").onclick=()=>show(index+1);
      finder.oninput=()=>locate();
      q("[data-more]").onclick=()=>locate(true);
      q("[data-rule-from-search]").onclick=()=>add(finder.value);
      checked.onchange=approval;
      send.onclick=()=>{
        if(send.disabled || busy || confirming || !preview || !checked.checked || search.length)return;
        if(key()!==stamp || out.value!==preview.output || (finder.value && out.value.includes(finder.value))){
          reset();return notice("内容已经变化，请重新生成副本。");
        }
        send.disabled=true;
        const value=preview.output;
        if(accept(value)===false){notice("原导入窗口已变化，无法加入。");approval();return;}
        modal.close();
      };
      q("[data-red-cancel]").onclick=cancel;
      q("[data-file]").onclick=()=>file.click();
      file.onchange=()=>{const files=Array.from(file.files);file.value="";if(files.length)read(files);};
      const listen=(event,fn)=>window.addEventListener(event,fn,{capture:true,signal:events.signal});
      for(const event of ["dragover","drop"])listen(event,e=>{
        e.preventDefault();e.stopImmediatePropagation();
        if(event==="drop" && !confirming)read(Array.from(e.dataTransfer?.files||[]));
      });
      listen("keydown",e=>{
        if(root!==root.parentElement?.lastElementChild)return;
        if(e.key==="Escape"){e.stopImmediatePropagation();if(!e.isComposing){e.preventDefault();cancel();}}
        if(e.key==="?" || e.key==="/" || ((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"))e.stopImmediatePropagation();
      });
      listen("beforeunload",e=>{if(dirty()){e.preventDefault();e.returnValue="";}});
      if(initialFiles?.length)read(initialFiles);
      initialFiles=null;
    }
  });
}
