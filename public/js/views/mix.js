import {confirmDialog} from "../core.js";
import {orderMix} from "../orderMix.js";

const sample=[[100,10,900,108],[900,270,100,32]];
const names=["A","B","C","D","E","F"];
const keys=["n0","k0","n1","k1"];
const labels=["上期订单","上期异常","本期订单","本期异常"];
function render(){
  return `<div class="capacity mx">
    <div class="cp-tools"><div><a href="#/capacity">← 算一笔业务账</a><span data-mix-mode></span></div>
      <div><button class="btn sm" data-mix-demo>虚构例 · 总率下降，两类都上升</button>
      <button class="btn sm ghost" data-mix-reset>清空</button></div></div>
    <div class="cp-ledger card"><section>
      <h2>两期处理的订单一样吗？</h2>
      <p>按难度、产品或渠道选一个分类维度。每笔订单只算一次，分到唯一一组。只填数量，别填姓名。</p>
      <table><thead><tr><th>分类</th>${labels.map(x=>`<th>${x}</th>`).join("")}</tr></thead><tbody>
      ${names.map((name,i)=>`<tr data-mix-row="${i}" ${i>=2?"hidden":""}><th>${name} 类</th>
        ${keys.map((key,j)=>`<td><input class="input" id="mix-${i}-${key}" inputmode="numeric" autocomplete="off" placeholder="—" aria-label="${name} 类${labels[j]}"></td>`).join("")}</tr>`).join("")}
      </tbody></table>
      <button class="btn sm ghost" data-mix-add>＋ 再分一类</button>
      <p>最多六类。已知没有请填 0，未知留空。第三类起整行空白时不计入。</p>
      <p role="alert" data-mix-error></p>
      <label class="check"><input type="checkbox" autocomplete="off" data-mix-check>两期分类一致、不重不漏，异常定义与结算口径相同</label>
      <label class="mx-method">两期都按哪种订单构成计算？
        <select class="input" data-mix-method><option value="both">两期合在一起的构成</option><option value="before">上期构成</option><option value="after">本期构成</option></select>
      </label>
    </section>
    <section><h2>先比实际总率，再比同一种构成</h2><div data-mix-result aria-live="polite"></div></section></div>
    <section class="cp-ask"><h2>下一场怎么问</h2>
      <p>先核对哪一类订单的比重变了。请两位经办人各带一笔异常订单和一笔相近的正常订单，讲讲在哪里开始出现差别。</p>
      <p>固定构成是把每类的异常率乘以同一组订单占比后相加。换一种占比再看结果是否稳定。小样本、漏记和未拆开的类别仍会影响判断。不能由此认定培训效果或个人能力。</p></section>
    <footer>不读取访谈或名册。本页只做私人试算，离开会清空。试算不进入累计、打印或模型。</footer>
  </div>`;
}
const fmt=x=>Math.abs(x)>0&&Math.abs(x)<0.001?x.toExponential(3):String(+x.toFixed(3));
function result(d){
  const line=(label,p)=>`<div class="mx-line"><p>${label}</p>
    <strong>${fmt(p.before)}% → ${fmt(p.after)}%</strong>
    <span>${p.delta>0?"+":""}${fmt(p.delta)} 个百分点</span></div>`;
  const first=d.raw?line("实际异常率",d.raw):"";
  if(d.message)return first+`<p class="mx-tip">${d.message}</p>`;
  const message=d.reversed?"变化方向反了。订单构成变化可能掩盖了组内变化。":d.adjusted.delta===0?"固定构成后，两期异常率相同。":"对照每个类别，看看变化是否集中在某一类。";
  return first+line("固定构成后的异常率",d.adjusted)+`<p class="mx-tip">${message}</p>
    <table><thead><tr><th>分类</th><th>固定占比</th><th>上期异常率</th><th>本期异常率</th></tr></thead>
      <tbody>${d.parts.map(r=>`<tr><th>${names[r.i]} 类</th><td>${fmt(r.weight)}%</td><td>${fmt(r.before)}%</td><td>${fmt(r.after)}%</td></tr>`).join("")}</tbody>
    </table><p>显示值经过舍入。方向按未舍入的原数比较。</p>`;
}

function mount(ctx,root){
  const q=sel=>root.querySelector(sel),panel=q(".mx");
  const rows=[...panel.querySelectorAll("[data-mix-row]")],check=q("[data-mix-check]"),method=q("[data-mix-method]");
  const fields=rows.map(tr=>[...tr.querySelectorAll("input")]);
  const values=()=>fields.map(set=>Object.fromEntries(set.map((el,i)=>[keys[i],el.value])));
  const snapshot=()=>JSON.stringify([values(),check.checked,method.value]);
  let baseline="",example=false,asking=false;
  const dirty=()=>snapshot()!==baseline;
  ctx.protectEdits("分组试算",dirty,()=>asking);
  function draw(){
    const d=orderMix(values(),check.checked,method.value);
    q("[data-mix-result]").innerHTML=result(d);
    for(const el of fields.flat())el.setAttribute("aria-invalid",String(el.id==="mix-"+d.key));
    const err=d.key?q("#mix-"+d.key):null;
    q("[data-mix-error]").textContent=err?err.getAttribute("aria-label")+"，"+d.message:"";
    q("[data-mix-mode]").textContent=(example?"虚构例":"仅本页")+(dirty()?" · 已修改":"");
    q("[data-mix-reset]").disabled=!dirty()&&!example;
    q("[data-mix-add]").disabled=!rows.some(r=>r.hidden);
  }
  function fill(demo){
    example=demo;
    rows.forEach((r,i)=>{
      r.hidden=i>=2;
      fields[i].forEach((el,j)=>el.value=demo?sample[i]?.[j]??"":"");
    });
    check.checked=demo;method.value="both";
    baseline=snapshot();draw();
  }
  panel.oninput=e=>{
    if(e.target.id.startsWith("mix-"))check.checked=false;
    draw();
  };
  q("[data-mix-add]").onclick=()=>{
    const next=rows.find(r=>r.hidden);
    if(next){next.hidden=false;next.querySelector("input").focus();draw();}
  };
  for(const demo of [true,false])q(demo?"[data-mix-demo]":"[data-mix-reset]").onclick=async()=>{
    if(asking)return;
    if(dirty()){
      asking=true;
      try{
        if(!await confirmDialog({title:demo?"改用虚构例？":"清空分组试算？",message:"仅替换当前页数字，原输入无法恢复。",
          confirmText:demo?"替换":"清空",cancelText:"继续试算",danger:true}))return;
      }finally{asking=false;}
    }
    if(panel.isConnected&&!document.querySelector("[data-privacy-cover]"))fill(demo);
  };
  const clear=()=>fill(false);
  clear();
  window.addEventListener("pagehide",clear);
  ctx.onCleanup(()=>{window.removeEventListener("pagehide",clear);panel.oninput=null;clear();});
}
export const mixView={title:"订单构成与异常率",subtitle:"把两期放在相同的构成下比较",render,mount};
