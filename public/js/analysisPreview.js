import {get,openModal,esc,errMessage} from "./core.js";

export function inspectInput(id,{replace=false,candidateOnly=false}={},start) {
  const base="/api/sessions/"+encodeURIComponent(id)+"/analysis-preview?replace="+Number(replace);
  let seq=0, preview=null, close,clear,expiry;
  openModal({
    title:replace?"按澄清重新分析 · 核对材料":"分析前核对材料",size:"lg",
    body:`<section class="input-preview">
      <p>材料将交给本机配置的 agy，模型服务可能在云端运行。请先核对访谈授权和敏感内容。访谈者评分对象为 访谈人。</p>
      <fieldset><legend>这次分析带上哪些材料？</legend>
        <label><input type="radio" name="run-scope" value="solo" checked> 仅本场${replace?"及已核实的澄清":""}</label>
        <label><input type="radio" name="run-scope" value="reviewed"> 另附其他场次已核实的摘要</label>
      </fieldset>
      <div role="status" data-material></div>
      <div data-rubric></div>
      <button type="button" class="btn sm" data-renew-preview hidden>重新核对</button>
      <p class="help">诊断指引和所选材料将放入单独的任务目录。私人专题、复述练习和面谈手记不加入提示词。预览不调用模型，十分钟内限用一次。</p>
      <div data-destination></div>
      <label><input type="checkbox" data-authorize disabled> 我已核对上述材料及授权范围，允许本次分析</label>
    </section>`,
    footer:'<button class="btn" data-cancel>取消</button><button class="btn primary" disabled data-run>开始分析</button>',
    onClose(){
      seq++;clearTimeout(expiry);preview=null;
      if(close)window.removeEventListener("hashchange",close);
      if(clear)window.removeEventListener("blur",clear);
    },
    onMount(root,handle){
      const q=s=>root.querySelector(s),check=q("[data-authorize]"),run=q("[data-run]");
      close=()=>handle.close();
      window.addEventListener("hashchange",close,{once:true});
      q("[data-cancel]").onclick=close;
      const block=(title,text)=>text?`<details><summary>${title} · ${text.length.toLocaleString()} 字符</summary><pre tabindex="0">${esc(text)}</pre></details>`:"";
      const reset=message=>{
        if(!root.isConnected)return;
        seq++;clearTimeout(expiry);preview=null;check.checked=false;check.disabled=run.disabled=true;
        q("[data-material]").textContent=message;
        q("[data-rubric]").replaceChildren();q("[data-destination]").replaceChildren();
        q("[data-renew-preview]").hidden=false;
      };
      clear=()=>reset("已收起材料。请重新核对内容和授权。");
      window.addEventListener("blur",clear);
      q("[data-renew-preview]").onclick=refresh;
      async function refresh(){
        const ticket=++seq;
        clearTimeout(expiry);q("[data-renew-preview]").hidden=true;q("[data-rubric]").replaceChildren();
        preview=null;check.checked=false;check.disabled=run.disabled=true;
        const slot=q("[data-material]"),dest=q("[data-destination]");
        slot.textContent="正在核对原文和材料版本…"; dest.innerHTML="";
        try {
          const input=await get(base+"&mode="+q("[name=run-scope]:checked").value);
          if(ticket!==seq||!root.isConnected)return;
          preview=input;
          q("[data-rubric]").innerHTML=block("完整诊断指引与提示词",input.prompt);
          expiry=setTimeout(()=>reset("预览已超过十分钟。"),Math.max(0,Date.parse(input.expiresAt)-Date.now()));
          slot.innerHTML=`<strong>${esc(input.title)}</strong>　<span>第 ${input.version} 版 · ${esc(input.model)}</span>
            ${block("本场完整文字稿",input.transcript)}${block("本场澄清",input.clarifications)}${block("前序摘要",input.prior)}
            ${input.blockedSessions?`<p class="banner">已有 ${Number(input.blockedSessions)} 场禁止用于模型。受限材料和无法排除关联的内容可能不会出现在摘要中。</p>`:""}
            ${replace&&!input.clarifications?'<p class="banner warn">本场暂无可用的已核实澄清，请先核对。</p>':""}
            ${input.configured?"":'<p class="banner warn">本库未启用模型，仅供核对材料。</p>'}`;
          if(input.inRollup||candidateOnly)dest.textContent="只生成候选版。看过差异并采用后，才会更新累计。";
          else dest.innerHTML=`<label><input type="checkbox" data-candidate checked> 先看候选版，再决定是否将访谈纳入累计</label>
            <p class="help">不勾选时，首次分析成功后场次自动进入累计，事实、判断、行动与承诺仍须逐条核实。</p>`;
          check.disabled=!input.configured||(replace&&!input.clarifications);
        }catch(e){if(ticket===seq)reset(errMessage(e));}
      }
      root.onchange=e=>{
        if(e.target.name==="run-scope")return refresh();
        if(e.target.hasAttribute("data-candidate"))check.checked=false;
        run.disabled=check.disabled||!check.checked;
      };
      run.onclick=()=>{
        if(!preview||check.disabled||!check.checked||run.disabled)return;
        if(Date.parse(preview.expiresAt)<=Date.now())return reset("预览已超过十分钟。");
        run.disabled=true;
        const body={authorized:true,mode:preview.mode,inputRevision:preview.inputRevision,candidateOnly:candidateOnly||!!q("[data-candidate]")?.checked};
        const model=preview.model;
        close();
        start(body,model);
      };
      refresh();
    }
  });
}
