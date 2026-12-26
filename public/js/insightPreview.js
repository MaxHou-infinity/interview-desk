import {api,esc,errMessage,openModal,state} from "./core.js";

const label=scope=>scope==="person"?"员工":"部门";
const token=v=>typeof v==="string"&&v.length>0;
const same=(tokens,set)=>Array.isArray(tokens)&&tokens.length===set.size&&new Set(tokens).size===set.size&&tokens.every(t=>set.has(t));
const valid=(condition)=>{if(!condition)throw new Error("范围或材料与当前选择不符，请重新选择。");};
const badge=o=>label(o.scope)+" · "+o.label;
const find=(q,text)=>!q || text.toLocaleLowerCase().includes(q);
let active=null;

export function inspectInsights(trigger,started){
  if(active?.isConnected)return;
  const source=trigger?.closest?.("[data-insight-scope]")?.dataset;
  const anchor=location.href,events=new AbortController(),app=document.getElementById("app"),previous=app?.inert;
  let sequence=0,request,timer,sending=false;
  function invalidate(){
    sequence++;request?.abort();clearInterval(timer);
  }
  return openModal({
    title:"生成洞察候选前，核对本次输入",size:"xl",closable:false,
    body:`<section class="ip-panel"><div data-ip-pane></div></section>`,
    footer:`<div class="ip-status" role="status" data-ip-status></div><span class="spacer"></span>
      <button class="btn" type="button" data-ip-cancel>取消</button>
      <button class="btn" type="button" data-ip-back hidden>返回调整</button>
      <button class="btn primary" type="button" data-ip-review disabled>核对发送全文</button>
      <button class="btn primary" type="button" data-ip-run hidden disabled>授权本次生成</button>`,
    onClose(){
      invalidate();events.abort();active=null;
      if(app)app.inert=previous;
      if(trigger?.isConnected)trigger.focus({preventScroll:true});
    },
    onMount(root,modal){
      active=root;
      if(app)app.inert=true;
      const q=s=>root.querySelector(s);
      const pane=q("[data-ip-pane]"),status=q("[data-ip-status]"),cancel=q("[data-ip-cancel]"),
        review=q("[data-ip-review]"),back=q("[data-ip-back]"),run=q("[data-ip-run]");
      const subjects=new Map(),selected=new Set(),checked=new Set();
      let options=[],space,configured,model,blocked,items=[],batch=false,preview=null,loading=false,step="";
      const current=()=>root.isConnected && location.href===anchor;
      const idle=()=>{if(!sending)modal.close();};
      function changeStep(next,html){
        invalidate();preview=null;step=next;
        pane.innerHTML=html;
        q(".modal-body").scrollTop=0;
        review.hidden=next!=="choose";back.hidden=next!=="preview"&&next!=="loading";
        run.hidden=next!=="preview";run.disabled=review.disabled=true;
        cancel.disabled=sending;status.textContent="";
      }
      function restart(message){
        changeStep("restart",`<div class="ip-empty"><h3>${esc(message)}</h3>
          <button type="button" class="btn" data-ip-retry>重新选择</button></div>`);
        q("[data-ip-retry]").onclick=begin;
      }
      async function ask(path,payload,accept){
        invalidate();
        const id=sequence;
        const controller=new AbortController();
        request=controller;
        const signal=controller.signal;
        let timeout;
        try{
          const data=await Promise.race([
            api("/api/insights/"+path,{method:"POST",body:JSON.stringify(payload),signal}),
            new Promise((_,reject)=>{timeout=setTimeout(()=>{reject(new Error("本机服务响应超时。"));controller.abort();},20000);})
          ]);
          if(id!==sequence || !root.isConnected)return;
          if(!sending&&!current())return idle();
          valid(data?.ok && state.workspaceId && (!space||space===state.workspaceId));
          accept(data);
        }catch(e){
          if(id!==sequence || !root.isConnected)return;
          const uncertain=sending&&!e.status;
          sending=false;
          restart(uncertain?"未能确认提交结果，请先查看任务状态，避免重复生成。":
            "本次核对已停止。"+errMessage(e));
        }finally{clearTimeout(timeout);}
      }
      function begin(){
        cancel.textContent="取消";
        changeStep("options",'<p class="ip-empty">正在读取可用对象，尚未调用模型…</p>');
        options=[];space=null;batch=false;loading=false;selected.clear();checked.clear();items=[];subjects.clear();
        ask("options",{},d=>{
          valid(d.workspaceId===state.workspaceId && typeof d.model==="string" && typeof d.configured==="boolean" && Array.isArray(d.options));
          const seen=new Set();
          for(const o of d.options){
            const id=JSON.stringify([o.scope,o.key]);
            valid(token(o.token)&&!subjects.has(o.token)&&!seen.has(id)&&["person","dept"].includes(o.scope)&&token(o.key)&&token(o.label));
            subjects.set(o.token,o);seen.add(id);
          }
          options=d.options;space=d.workspaceId;configured=d.configured;model=d.model;blocked=d.blockedSessions;
          if(!options.length){
            changeStep("empty",`<div class="ip-empty"><h3>还没有可供生成的材料</h3>
              <p>先回到访谈记录核实事实或判断。只核对发言或写下澄清备注不会自动入选。</p>
              ${blocked?`<p>另有 ${Number(blocked)} 场不在可用范围内。</p>`:""}</div>`);
            cancel.textContent="关闭";return;
          }
          const match=source&&options.find(o=>o.scope===source.insightScope&&o.key===source.insightKey);
          if(match)selected.add(match.token);
          choose(source&&!match?"当前对象没有可选材料。请核对本页记录，或另选对象。":"");
          if(match)materials();
        });
      }
      function choose(note=""){
        changeStep("choose",`<div class="ip-intro"><strong>选择对象和材料</strong>
          <p>尚未调用模型。勾选的记录会用于所列对象，陈述和判断都需结合上下文核对。</p></div>
          <div class="ip-columns">
            <section class="ip-objects"><div class="ip-row"><h3>对象</h3>
              <label><input type="checkbox" data-ip-batch ${batch?"checked":""}> 批量选择</label></div>
              <input class="input" type="search" data-ip-filter autocomplete="off" spellcheck="false" aria-label="查找部门或员工" placeholder="查找部门或员工">
              <div data-ip-subjects class="ip-scroll"></div>
              <p class="ip-note">改变对象后需重选材料。${blocked?`有 ${Number(blocked)} 场不在可用范围内。`:""}</p>
            </section>
            <section class="ip-right">
              <div class="ip-row"><h3>逐条选择</h3><span data-ip-total></span></div>
              <div data-ip-picked></div>
              <div data-ip-materials></div>
            </section>
          </div>
          <p class="ip-note">本次使用 ${esc(model||"未配置的模型")}。${configured?"本机调用 agy，模型服务可能在云端运行。下一步仍是本地预览。":"此资料库未启用模型，只可本地预览。"}</p>`);
        q("[data-ip-filter]").oninput=showOptions;
        q("[data-ip-batch]").onchange=e=>{
          batch=e.target.checked;
          if(!batch && selected.size>1){selected.clear();materials();}
          showOptions();
        };
        q("[data-ip-subjects]").onchange=e=>{
          const option=options[Number(e.target.dataset.ipSubject)];
          if(!option)return;
          if(batch && e.target.checked && selected.size>=200){
            e.target.checked=false;status.textContent="一次最多选择 200 个对象，请分批核对。";return;
          }
          if(!batch)selected.clear();
          if(e.target.checked)selected.add(option.token);
          else selected.delete(option.token);
          materials();
        };
        q("[data-ip-picked]").onclick=e=>{
          const button=e.target.closest("[data-ip-clear]");
          if(!button)return;
          selected.delete(options[Number(button.dataset.ipClear)].token);
          showOptions();materials();
        };
        showOptions();
        showMaterials(note);
        if(!selected.size)q("[data-ip-filter]").focus();
      }
      function showOptions(){
        const phrase=q("[data-ip-filter]").value.trim().toLocaleLowerCase();
        const slot=q("[data-ip-subjects]");
        slot.innerHTML=options.map((o,i)=>find(phrase,badge(o)+" "+o.key)?
          `<label class="ip-option">
            <input type="${batch?"checkbox":"radio"}" name="ip-scope" data-ip-subject="${i}" ${selected.has(o.token)?"checked":""}>
            <span><small>${label(o.scope)}</small>${esc(o.label)}${o.label!==o.key?`<small class="ip-key">${esc(o.key)}</small>`:""}</span>
            <small>${Number(o.total)} 条</small></label>`:"").join("")||'<p class="ip-note">没有匹配的对象</p>';
        if(!phrase && selected.size===1)slot.querySelector("input:checked")?.closest("label")?.scrollIntoView({block:"nearest"});
      }
      function materials(){
        invalidate();checked.clear();items=[];
        loading=!!selected.size;
        showMaterials();
        if(!selected.size)return;
        ask("materials",{workspaceId:space,selection:[...selected]},d=>{
          valid(d.workspaceId===space && same(d.selection,selected) && Array.isArray(d.items));
          const seen=new Set();
          for(const r of d.items){
            valid(token(r.token)&&!seen.has(r.token)&&["fact","judgment"].includes(r.kind)&&token(r.content)&&
              Array.isArray(r.scopes)&&r.scopes.length&&r.scopes.every(t=>selected.has(t)));
            seen.add(r.token);
          }
          items=d.items;loading=false;showMaterials();
        });
      }
      function count(){
        const counts=new Map([...selected].map(t=>[t,0]));
        for(const r of items)if(checked.has(r.token))for(const t of r.scopes)counts.set(t,counts.get(t)+1);
        const missing=[...counts.values()].filter(n=>!n).length;
        q("[data-ip-picked]").innerHTML=[...counts].map(([t,n])=>{
          const o=subjects.get(t);
          return `<button type="button" class="ip-tag" data-ip-clear="${options.indexOf(o)}" aria-label="移除${esc(badge(o))}">${esc(badge(o))} · ${n} 条　×</button>`;
        }).join("");
        q("[data-ip-total]").textContent=items.length?"已选 "+checked.size+" / "+items.length+" 条":"";
        status.textContent=loading?"正在读取材料…":!selected.size?"请先选一个对象":missing?
          "还有 "+missing+" 个对象未勾选材料":selected.size+" 个对象 · 去重后 "+checked.size+" 条";
        review.disabled=loading||!!missing||!checked.size;
      }
      function showMaterials(note=""){
        count();
        const box=q("[data-ip-materials]");
        if(!items.length){
          box.innerHTML=`<div class="ip-empty">${esc(note || (loading?"正在核对可用材料…":selected.size?"暂无可用材料，请重新选择对象。":"请从左侧选择这次要了解的部门或员工。"))}</div>`;
          return;
        }
        box.innerHTML=`<div class="ip-row ip-filters">
          <input class="input" type="search" data-ip-search autocomplete="off" spellcheck="false" placeholder="在材料内查找" aria-label="在材料内查找">
          <select class="input" data-ip-filter-items aria-label="筛选材料">
            <option value="">全部材料</option><option value="fact">陈述</option><option value="judgment">判断</option><option value="checked">仅看已选</option>
          </select>
        </div>
        <div class="ip-scroll" data-ip-items></div><p class="ip-note" data-ip-hidden></p>`;
        const rows=q("[data-ip-items]"),filter=q("[data-ip-filter-items]"),search=q("[data-ip-search]");
        rows.innerHTML=items.map((r,i)=>`<label class="ip-item">
          <input type="checkbox" data-ip-item="${i}" ${checked.has(r.token)?"checked":""}>
          <span><small>${r.kind==="fact"?"陈述":"判断 · 观点"}　${esc([r.date,r.speaker,r.timepoint].filter(Boolean).join(" · "))}</small>
            ${esc(r.content)}${selected.size>1?`<small class="ip-owners">适用　${esc(r.scopes.map(t=>badge(subjects.get(t))).join("、"))}</small>`:""}</span>
        </label>`).join("");
        const labels=[...rows.children],words=labels.map(el=>el.textContent.toLocaleLowerCase());
        function apply(){
          const term=search.value.trim().toLocaleLowerCase(),type=filter.value;
          let hidden=0,total=0;
          labels.forEach((el,i)=>{
            const r=items[i],on=checked.has(r.token);
            el.hidden=!words[i].includes(term) || (type==="checked"?!on:!!type&&type!==r.kind);
            if(el.hidden && on)hidden++;if(!el.hidden)total++;
          });
          q("[data-ip-hidden]").textContent=(total?"":"没有匹配的材料。")+(hidden?"另有 "+hidden+" 条已选材料未显示，仍会加入预览。":"");
        }
        search.oninput=filter.onchange=apply;
        rows.onchange=e=>{
          const r=items[Number(e.target.dataset.ipItem)];
          if(!r)return;
          if(e.target.checked && checked.size>=3000){
            e.target.checked=false;status.textContent="一次最多选择 3,000 条材料，请分批核对。";return;
          }
          if(e.target.checked)checked.add(r.token);
          else checked.delete(r.token);
          count();apply();
        };
      }
      review.onclick=()=>{
        if(step!=="choose"||review.disabled||!current())return;
        const params={workspaceId:space,selection:[...selected],items:[...checked]};
        changeStep("loading",'<p class="ip-empty">正在准备完整输入，尚未调用模型…</p>');
        ask("preview",params,p=>{
          valid(p.workspaceId===space && p.model===model && p.configured===configured && same(p.selection,selected) && same(p.items,checked) &&
            p.scopeCount===selected.size && p.evidenceCount===checked.size && token(p.text)&&token(p.prompt));
          if(configured)valid(token(p.ticket)&&Date.parse(p.expiresAt)>Date.now());
          showPreview(p);
        });
      };
      function showPreview(p){
        changeStep("preview",`<section class="ip-review">
          <div class="ip-intro"><strong>${p.scopeCount} 个对象 · ${p.evidenceCount} 条材料</strong>
            <p>${esc(p.selection.map(t=>badge(subjects.get(t))).join("、"))}</p></div>
          <div class="ip-row ip-preview-head"><div class="row">
            <button type="button" class="btn sm" aria-pressed="true" data-ip-text>材料全文</button>
            <button type="button" class="btn sm" aria-pressed="false" data-ip-prompt>完整提示词</button></div>
            <strong>${esc(model||"未配置的模型")}</strong></div>
          <pre tabindex="0" aria-label="本次模型输入" data-ip-full></pre>
          <p>仅用于生成待确认的洞察。所选材料可能含姓名、原话和身份线索。判断仍是观点，记录条数不代表独立来源。</p>
          ${configured?`<p>本机调用 agy，模型服务可能在云端运行。请先核对访谈授权、敏感内容和接收范围。</p>
          <label class="ip-consent"><input type="checkbox" data-ip-authorize> 我已核对材料、对象及授权范围，允许本次发送给上述模型。</label>`:
          '<p class="banner warn">未启用模型。可核对完整输入，不会发送。</p>'}
        </section>`);
        preview=p;
        const full=q("[data-ip-full]"),text=q("[data-ip-text]"),prompt=q("[data-ip-prompt]");
        function view(all){
          full.textContent=all?p.prompt:p.text;full.scrollTop=0;
          text.setAttribute("aria-pressed",String(!all));prompt.setAttribute("aria-pressed",String(all));
        }
        text.onclick=()=>view(false);prompt.onclick=()=>view(true);view(false);
        if(!configured){status.textContent="仅本地预览";return;}
        const check=q("[data-ip-authorize]");
        function tick(){
          const remaining=Math.ceil((Date.parse(p.expiresAt)-Date.now())/1000);
          if(remaining<=0)return restart("核对已过期，请重新选择材料。");
          const countdown="预览约 "+Math.ceil(remaining/60)+" 分钟后失效 · 尚未发送";
          if(status.textContent!==countdown)status.textContent=countdown;
          run.disabled=!check.checked;
        }
        check.onchange=tick;timer=setInterval(tick,3000);tick();
      }
      run.onclick=()=>{
        if(step!=="preview"||sending||run.disabled||!configured||!preview||!q("[data-ip-authorize]")?.checked||!current())return;
        const p=preview;
        if(space!==state.workspaceId || Date.parse(p.expiresAt)<=Date.now() || !same(p.selection,selected) || !same(p.items,checked) ||
          q("[data-ip-full]").textContent!==(q("[data-ip-prompt]").getAttribute("aria-pressed")==="true"?p.prompt:p.text))
          return restart("核对内容已变化，请重新选择材料。");
        sending=true;
        changeStep("send",'<p class="ip-empty">已授权，正在提交本次请求…</p>');
        ask("generate",{workspaceId:space,selection:p.selection,items:p.items,ticket:p.ticket,authorized:true},r=>{
          modal.close();started(r);
        });
      };
      cancel.onclick=idle;
      back.onclick=()=>{if(!sending)choose();};
      const listen=(target,name,fn)=>target.addEventListener(name,fn,{capture:true,signal:events.signal});
      listen(window,"keydown",e=>{
        if(root!==root.parentElement?.lastElementChild)return;
        if(e.key==="Escape"){e.stopImmediatePropagation();if(!e.isComposing){e.preventDefault();idle();}}
        if(e.key==="?"||e.key==="/"||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"))e.stopImmediatePropagation();
      });
      listen(window,"hashchange",idle);
      listen(root,"mousedown",e=>{if(e.target===root)idle();});
      const pause=()=>{
        if(!sending && step!=="restart")restart("窗口已切出，请重新核对后再授权。");
      };
      listen(window,"blur",e=>{if(e.target===window)pause();});
      listen(document,"visibilitychange",()=>{if(document.hidden)pause();});
      begin();
    }
  });
}
