import {planCoverage} from "./coveragePlan.js";
import {esc} from "./core.js";

export const trialView=()=>`<section hidden class="card cv-trial" data-plan aria-labelledby="cv-plan-heading">
  <header><h2 id="cv-plan-heading">下一轮，有限的时间留给哪些团队？</h2>
    <p>只试排团队名额，不代选个人。聚焦某条业务线时，可先取消勾选无关团队。</p></header>
  <div class="cv-controls">
    <label>能再访谈几位？ <input class="input" inputmode="numeric" autocomplete="off" maxlength="8" value="5" data-plan-size aria-describedby="cv-size-help"></label>
    <label>安排方法 <select class="input" data-plan-mode>
      <option value="balance">先补署名比例低的团队</option><option value="spread">尽量多听不同团队</option>
    </select></label>
    <button type="button" class="btn sm ghost" data-plan-all>选回全部团队</button>
  </div>
  <div id="cv-size-help" class="cv-result" aria-live="polite"></div>
  <div data-plan-table></div>
  <footer>仅从「仅关联同场」和「未关联」中试排。待核人员请先核对身份。分组按当前名册，试排不会发出邀请、创建安排或修改覆盖数据。选定团队后，还应了解不同岗位、班次和相反经历。署名比例不能说明观点有代表性。</footer>
</section>`;

export function mountTrial(root,groups,{start,open,close,pick}){
  const q=s=>root.querySelector(s);
  const section=q("[data-plan]"),toggle=q("[data-plan-open]"),all=q("[data-plan-all]");
  const mode=q("[data-plan-mode]"),size=q("[data-plan-size]"),summary=q("#cv-size-help"),table=q("[data-plan-table]");
  const excluded=new Set();
  let result;
  function refresh(){
    result=planCoverage(groups,size.value,mode.value,excluded);
    size.setAttribute("aria-invalid",String(!result));
    all.disabled=!excluded.size;
    if(!result){
      summary.textContent="请填写 1 到 100 之间的整数。";
      table.replaceChildren();
      return;
    }
    const {rows,count,available,left,teams,unheard}=result;
    const help=mode.value==="balance"?
      "每次把一个名额暂算进所在组，重算该组署名人数占比，优先给占比低的组。比例相同时先给剩余可访人数多的组。":
      "先给每组一个名额再分下一轮。每轮优先本期零署名的组，其次看剩余可访人数。";
    summary.innerHTML=`<strong>试排 ${count-left} 位</strong>　涉及 ${teams} 组，其中 ${unheard} 组本期还没有署名。
      <span>可访范围 ${available} 人　·　未分配 <b data-plan-left>${left}</b> 位</span>
      <p>${help} 条件相同时按表格顺序。${left?"人数不足时保留空额，不用重复访谈补足。":""}</p>`;
    const max=rows.reduce((n,r)=>Math.max(n,r.take),1);
    table.innerHTML=`<table><thead><tr><th>纳入本轮</th><th>署名 / 在册</th><th>待核</th><th>可访范围</th><th>试排名额</th><th>私下核对</th></tr></thead>
      <tbody>${rows.map(r=>`<tr data-plan-row="${r.index}" data-plan-count="${r.take}" data-plan-eligible="${r.eligible}" data-plan-signed="${r.signed}" data-plan-identity="${r.identity}">
        <th><label><input type="checkbox" data-plan-include="${r.index}" ${r.include?"checked":""}> ${esc(r.dept)}</label></th>
        <td>${r.signed} / ${r.total}</td><td>${r.identity}</td><td>${r.eligible}</td>
        <td><span class="cv-meter"><b>${r.take}</b><i aria-hidden="true" style="width:${100*r.take/max}%"></i></span></td>
        <td><button type="button" class="btn xs" data-plan-go="${r.index}" ${!r.eligible||!r.include?"disabled":""} aria-label="查看${esc(r.dept)}可访名单">看名单</button></td>
      </tr>`).join("")}</tbody></table>`;
  }
  function change(show,focus=true){
    section.hidden=!show;
    toggle.setAttribute("aria-expanded",String(show));
    toggle.textContent=show?"回到私人名单":"试排下一轮";
    if(show){
      open();
      refresh();
      if(focus)size.focus();
    }else{
      table.replaceChildren();
      close();
    }
  }
  section.id="cv-plan";
  size.oninput=mode.onchange=refresh;
  toggle.onclick=()=>change(section.hidden);
  all.onclick=()=>{excluded.clear();refresh();mode.focus();};
  table.onchange=e=>{
    if(!e.target.matches("[data-plan-include]"))return;
    const i=Number(e.target.dataset.planInclude);
    if(e.target.checked)excluded.delete(i);else excluded.add(i);
    refresh();
    q('[data-plan-include="'+i+'"]')?.focus({preventScroll:true});
  };
  table.onclick=e=>{
    const b=e.target.closest("[data-plan-go]");
    if(!b||b.disabled||!result||document.querySelector("[data-privacy-cover]"))return;
    const index=Number(b.dataset.planGo);
    if(!result.rows[index]?.eligible||!result.rows[index]?.include)return;
    change(false);
    pick(index);
  };
  if(start)change(true,false);
}
