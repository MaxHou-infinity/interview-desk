import {get,esc,icon,on,emit,secToTime} from "./core.js";
import {navigate} from "./router.js";
const entries=new Map();
let timer;
function paint(){
  const box=document.getElementById("analysisActivity");
  if(!box)return;
  box.hidden=!entries.size;
  box.innerHTML=[...entries].map(([id,x])=>`<div class="activity-row">
    <button type="button" data-action="activity:open" data-session="${esc(id)}" title="回到访谈记录">
      ${icon(x.finished?"session":"sparkles",15)}<span>${x.finished?(x.failed?"查看分析状态":"查看分析结果"):"正在分析"}</span>
      ${x.finished?"":`<small data-elapsed="${esc(id)}"></small>`}
    </button>${x.finished?`<button type="button" aria-label="关闭结果提醒" data-action="activity:dismiss" data-session="${esc(id)}">×</button>`:""}
  </div>`).join("");
  clearInterval(timer);
  if(box.querySelector("[data-elapsed]")){
    function tick(){
      box.querySelectorAll("[data-elapsed]").forEach(el=>{
        const item=entries.get(el.dataset.elapsed);
        if(item)el.textContent=secToTime(Math.max(0,Date.now()-item.start)/1000);
      });
    }
    tick();
    timer=setInterval(tick,1000);
  }
}
on("activity:open",el=>navigate("/sessions/"+encodeURIComponent(el.dataset.session)+"?tab=overview"));
on("activity:dismiss",el=>{entries.delete(el.dataset.session);paint();});
export function seenAnalysis(id){
  if(entries.get(id)?.finished){entries.delete(id);paint();}
}

export function beginAnalysis(id){
  const entry={start:Date.now()};
  entries.set(id,entry);paint();
  return ok=>{
    if(entries.get(id)!==entry)return;
    entry.finished=true;
    entry.failed=!ok;
    paint();
    emit("analysis:settled",{id,ok});
  };
}

export function resumeAnalyses(jobs=[]){
  for(const job of jobs){
    const id=job.session_id;
    if(!id || !["analyze","reanalyze"].includes(job.kind))continue;
    const prior=entries.get(id);
    if(prior && !prior.finished)continue;
    const entry={start:Date.parse(job.started_at)||Date.now()};
    entries.set(id,entry);
    let retries=0;
    async function poll(){
      if(entries.get(id)!==entry)return;
      try{
        const r=await get("/api/jobs/"+encodeURIComponent(job.id));
        if(entries.get(id)!==entry)return;
        retries=0;
        if(r.job?.status==="running")return void setTimeout(poll,3000);
        entry.failed=r.job?.status!=="done";
      }catch{
        if(++retries<4)return void setTimeout(poll,5000);
        entry.failed=true;
      }
      if(entries.get(id)!==entry)return;
      entry.finished=true;
      paint();
      emit("analysis:settled",{id,ok:!entry.failed});
      emit("status:refresh");
    }
    setTimeout(poll,1800);
    paint();
  }
}
