import {busy,bytes,esc,fmtDateTime,icon,post,errMessage} from "./core.js";
const labels={sessions:"访谈",analyses:"分析版本",people:"人员档案",facts:"事实条目",judgments:"判断条目",actions:"行动条目",studies:"专题",notebooks:"手记",feedback_threads:"反馈安排",practice_pairs:"练习对照",sample_slots:"取样计划",study_measures:"业务观察"};
export function backupList(rows){
 if(!rows.length)return '<p class="help">还没有备份。点击「立即备份」创建并校验一份快照。</p>';
 return `<p class="help">恢复演练只在内存中打开选定快照，检查后立即关闭。不会替换当前资料库，也不写入恢复副本。文件上限为 128 MiB。</p>
 <div class="list drill-list">${rows.map((b,i)=>`<div class="drill-row">
   <div class="list-item">${icon("database",14)}<div class="li-main">
   <div class="li-title">${esc(fmtDateTime(b.createdAt))}　·　${bytes(b.bytes)}</div>
   <div class="li-sub mono">${esc(b.name)}</div></div>
   <button class="btn sm" type="button" data-drill="${i}" aria-controls="drill-${i}">恢复演练</button></div>
   <div id="drill-${i}" class="drill-result" hidden aria-live="polite"></div></div>`).join("")}</div>`;
}
function report(r){
 const counts=Object.entries(labels).filter(([k])=>Object.hasOwn(r.counts,k)).map(([k,title])=>`<span>${title}<b>${r.counts[k]}</b></span>`).join("");
 return `<strong>${icon("check",15)} 已在内存中打开并关闭快照</strong>
   <p>${esc(fmtDateTime(r.checkedAt))}　·　库版本 ${esc(r.schema)}　·　完整性、外键及 ${r.tableCount} 张必要表通过检查。</p>
   ${r.needsUpgrade?'<p class="banner warn">这是较早版本，实际使用前还需迁移。这里没有执行升级。</p>':""}
   ${r.legacyCheckpoint?'<p class="banner warn">旧版备份只能查看主文件中已保存的记录，无法确认最后一批变更是否已写入。请另核对近期场次和版本数量。</p>':""}
   ${r.missing?`<p class="banner warn">有 ${r.missing} 场缺少原文，请另行核对原始材料。</p>`:""}
   <div class="drill-counts">${counts}</div>
   <p>包含历史和未核实条目，数量不等于当前有效结论数。请与备份时的预期范围核对。</p>
   <details><summary>文件核对值</summary><p class="mono">SHA-256　${esc(r.fingerprint)}</p><p>可与之前单独留存的核对值比较。单次检查无法证明内容从未改动。</p></details>`;
}
export function mountDrills(root,backups){
 const buttons=[...root.querySelectorAll("[data-drill]")];
 for(const button of buttons)button.onclick=async()=>{
   const {name,stamp}=backups[Number(button.dataset.drill)];
   const area=root.querySelector("#"+button.getAttribute("aria-controls"));
   const release=busy(button,"演练中…");
   for(const b of buttons)b.disabled=true;
   area.hidden=false;area.textContent="正在只读核对选定快照…";
   try{
     const result=await post("/api/backups/rehearse",{name,stamp});
     if(button.isConnected)area.innerHTML=report(result);
   }catch(error){area.innerHTML=`<p class="banner warn">未通过演练。${esc(errMessage(error))}</p>`;}
   finally{release();for(const b of buttons)b.disabled=false;}
 };
}
