import {esc,errMessage,openModal,post} from "./core.js";
export const localDay=()=>{
  const d=new Date();
  return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
};
export const localTime=(d=new Date())=>d.toTimeString().slice(0,5);
export const notebookPath=id=>"#/notebooks/"+encodeURIComponent(id);

export function beginNotebook({workspaceId,origin="manual",rows=[{text:""}],date=localDay(),title,from,validate,after,notesOnly=false,restored=false}={}){
  const follow=!!from;
  const recovery=origin==="recovery";
  const id=crypto.randomUUID();
  const initial=(title || (follow?"复访":"面谈")+" · "+localTime()).slice(0,120);
  const pending=follow?from.rows.filter(r=>r.follow && r.next.trim()):[];
  const summary=follow?
    `<p>只带入以下 ${pending.length} 个新问题。核对措辞，避免把未经确认的想法放进问题。</p>
     <ol class="nb-preview">${pending.map(r=>`<li>${esc(r.next)}</li>`).join("")}</ol>
     <p class="help">不复制原笔记、标题和标记。原记录保持不变。</p>`:
    notesOnly?`只保留 ${rows.length} 条本人笔记。原问题、参考资料和已问标记不带入。保存后重置这份提纲的标签页草稿。`:
    recovery?"保留当前窗口的全部问题和笔记，另一窗口的修改不会被覆盖。":
    origin==="manual"?"先记下想聊的事，稍后可以修改标题和日期。":
    `本次 ${rows.length} 个问题栏，${rows.filter(r=>r.note?.trim()).length} 条笔记。保存后从手记继续，仅移出这场的标签页草稿。`;
  const events=new AbortController();
  openModal({title:follow?"准备下一场面谈":notesOnly?"仅保留私人笔记":recovery?"保留为独立副本":"新建面谈手记",closable:false,
    body:`<form class="nb-dialog stack" autocomplete="off">
      <div>${summary}</div>
      ${restored&&!notesOnly?'<p class="banner warn">这份提纲从标签页恢复。请确认仍是同一次面谈，已换对象时请取消并另开一场。</p>':""}
      <label class="field"><span class="field-label">标题</span><input class="input" name="title" maxlength="120" value="${esc(initial)}" required></label>
      <label class="field"><span class="field-label">面谈日期</span><input type="date" class="input" name="date" required value="${esc(date)}"></label>
      <p class="help">仅存本机，后续修改自动保存。手记独立于录音转写，不关联员工，不进累计，不发给模型。</p>
      <div role="alert" data-nb-error hidden></div>
    </form>`,
    footer:`<button class="btn" data-nb-cancel>取消</button><button class="btn primary" data-nb-confirm>保存并速记</button>`,
    onClose:()=>events.abort(),
    onMount(root,h){
      const form=root.querySelector("form"),send=root.querySelector("[data-nb-confirm]"),cancel=root.querySelector("[data-nb-cancel]");
      const notice=form.querySelector("[data-nb-error]");
      const start=location.href;
      cancel.onclick=()=>h.close();
      window.addEventListener("keydown",e=>{
        if(e.key==="Escape" && !e.isComposing && root===root.parentElement?.lastElementChild){
          e.preventDefault();e.stopImmediatePropagation();cancel.click();
        }
      },{capture:true,signal:events.signal});
      window.addEventListener("hashchange",()=>h.close(),{signal:events.signal});
      send.onclick=async()=>{
        if(send.disabled || !form.reportValidity())return;
        const fields=Object.fromEntries(new FormData(form));
        send.disabled=cancel.disabled=form.inert=true;
        notice.hidden=true;
        try{
          if(validate && !await validate())throw Error("资料或问题已变化，请返回核对。原草稿已保留。");
          if(!root.isConnected || location.href!==start)return;
          const body=follow?{op:"followup",id,...fields,from:from.id,revision:from.revision}:
            {op:"create",id,...fields,origin,rows};
          if(!workspaceId)throw Error("暂时无法确认当前资料库，请刷新后重试。");
          const {book}=await post("/api/notebooks",{...body,workspaceId});
          if(!root.isConnected || location.href!==start)return;
          after?.();
          h.close();
          location.hash=notebookPath(book.id);
        }catch(err){
          notice.textContent=errMessage(err)+(err instanceof TypeError?"。可在此重试，不会重复创建。":"");
          notice.hidden=false;
        }finally{send.disabled=cancel.disabled=form.inert=false;}
      };
      form.onsubmit=e=>{e.preventDefault();send.click();};
    }
  });
}
