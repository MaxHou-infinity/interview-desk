import {esc,icon,get,post,openModal,errMessage,state,toastOk} from "./core.js";

export function attachModelUse(ctx,root,detail){
  const button=root.querySelector("[data-model-use]");
  if(!button)return;
  const path="/api/sessions/"+encodeURIComponent(detail.session.id)+"/model-use";
  const refresh=blocked=>{
    button.innerHTML=icon("shield",15)+" "+(blocked?"禁止用于模型":"模型用途");
    button.classList.toggle("warn",blocked);
    for(const el of root.querySelectorAll('[data-action="sess:analyze"],[data-action="sess:reanalyze"]')){
      if(blocked){
        if(!el.disabled)el.dataset.heldByUsage="1";
        el.disabled=true;
        el.title="本场或另一份同文记录禁止用于模型";
      }else if(el.dataset.heldByUsage){
        el.disabled=false;delete el.dataset.heldByUsage;el.removeAttribute("title");
      }
    }
    const alert=root.querySelector("[data-model-restricted]");
    alert.hidden=!blocked;
  };
  refresh(detail.modelRestricted);
  let close;
  ctx.onCleanup(()=>{close?.();close=null;});
  button.onclick=()=>{
    const scope=state.workspaceId;
    let active=true;
    openModal({
      title:"本次访谈的模型用途",size:"md",
      body:`<section data-use-dialog>
        <div data-use-status role="status">正在核对相同文字稿…</div>
        <p class="help">禁止后，本场与可识别的同文副本不再用于新的模型分析。其他场次的前序摘要和洞察生成也会排除已知关联材料。</p>
        <p class="help">本机仍保留原文、旧报告、累计、备份与导出。已发出的材料无法追回。改写、节选和过去没有留下来源记录的内容仍需人工核对。</p>
        <label data-use-label hidden><input type="checkbox" data-use-check> <span></span></label>
        <p class="banner danger" data-use-error role="alert" hidden></p>
      </section>`,
      footer:'<button type="button" class="btn" data-use-back>返回</button><button type="button" class="btn primary" data-use-save disabled>正在核对</button>',
      onClose(){active=false;close=null;},
      async onMount(modal,handle){
        close=()=>handle.close();
        const q=s=>modal.querySelector(s);
        const slot=q("[data-use-status]"),label=q("[data-use-label]"),check=q("[data-use-check]"),save=q("[data-use-save]"),err=q("[data-use-error]");
        q("[data-use-back]").onclick=close;
        function error(e){
          save.hidden=true;label.hidden=true;err.textContent=errMessage(e);err.hidden=false;
        }
        try{
          const r=await get(path);
          if(!active||!modal.isConnected)return;
          refresh(r.blocked);
          const now=r.blocked?"禁止用于模型":"每次使用前需确认材料";
          slot.innerHTML=`<p><strong>${esc(detail.session.title)}</strong></p>
            <p>当前状态　<strong>${now}</strong></p>
            <p>同文访谈共 ${Number(r.groupCount)} 场，含本场和已归档记录。</p>
            ${r.fromCopy?`<div class="banner warn"><div>同文限制需从原来设置的访谈解除。
            ${r.sources.filter(s=>s.sessionId!==r.sessionId).map(s=>s.removed?"<p>原访谈已移除，仍保留同文限制。</p>":
              `<p><a href="#/sessions/${encodeURIComponent(s.sessionId)}">${esc(s.date||"未填日期")} · ${esc(s.title)}</a></p>`).join("")}</div></div>`:""}`;
          if(!r.canRelease&&!r.canRestrict){save.hidden=true;return;}
          const block=r.canRestrict;
          save.textContent=block?"禁止用于模型":"解除本场限制";
          label.hidden=false;
          label.querySelector("span").textContent=block?"我已核对以上范围，禁止本场用于模型。":
            "我已重新核对使用许可。解除本场限制后，具体分析仍需逐次确认。";
          check.onchange=()=>{save.disabled=!check.checked;};
          save.onclick=async()=>{
            if(!active||save.disabled||!check.checked)return;
            check.disabled=true;save.disabled=true;
            try{
              const result=await post(path,{localOnly:block,workspaceId:scope,version:r.version,checked:true});
              if(!root.contains(button))return;
              refresh(result.blocked);handle.close();
              toastOk(result.blocked?"已禁止用于模型":"已解除本场限制，使用前仍需逐次确认");
            }catch(e){if(active)error(e);}
          };
        }catch(e){if(active){slot.textContent="无法核对最新范围，请关闭后重试。";error(e);}}
      }
    });
  };
}
