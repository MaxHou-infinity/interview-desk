import {confirmDialog,esc} from "../core.js";
import {calculateCapacity} from "../capacityMath.js";
import {periods} from "./start-paths.js";

function handover(){
  const [a,b]=periods;
  return {name:"工作地图 · 夜班退单（上期 "+a.weeks+" 周，本期 "+b.weeks+" 周）",
    priorOrders:a.total,priorCases:a.returned,priorHours:a.hours,currentOrders:b.total,currentCases:b.returned,currentHours:b.hours};
}

const cases=[
  {name:"单量上涨",priorOrders:2000,priorCases:120,priorHours:180,currentOrders:3000,currentCases:150,currentHours:210,
    goalRate:4,goalTime:1.25,low:50,high:80,cost:100,spend:3800},
  {name:"少而费时",priorOrders:2500,priorCases:100,priorHours:120,currentOrders:2000,currentCases:60,currentHours:150,
    goalRate:2.5,goalTime:2.2,low:25,high:50,cost:120,spend:3000}
];
const regular=new Intl.NumberFormat("zh-CN",{maximumFractionDigits:4});
const tiny=new Intl.NumberFormat("zh-CN",{maximumSignificantDigits:4});
function fmt(value,signed=false){
  if(value==null)return "—";
  const abs=Math.abs(value);
  const digits=abs>=1e12||abs>0&&abs<1e-6?value.toExponential(4):
    abs>0&&abs<0.01?tiny.format(value):regular.format(value);
  return signed&&value>0?"+"+digits:digits;
}
function metric(value,suffix=""){
  return value==null?"—":fmt(value)+suffix;
}
function field(key,label,unit="",integer=false){
  return `<span class="cp-field">
    <span><input class="input" id="cp-${key}" data-cp-input="${key}" inputmode="${integer?"numeric":"decimal"}"
      aria-label="${label}" aria-describedby="cp-error-${key}" placeholder="—" autocomplete="off" spellcheck="false">
      ${unit?`<small>${unit}</small>`:""}</span>
    <small class="cp-read" hidden></small>
    <small id="cp-error-${key}" hidden></small>
  </span>`;
}
const goal=(key,title,unit)=>`<label>${title}${field(key,title,unit)}</label>`;
const check=(key,title)=>`<label class="check"><input type="checkbox" autocomplete="off" data-cp-input="${key}" id="cp-${key}">${title}</label>`;
const columns=[["Orders","订单总量","单"],["Cases","异常订单","单"],["Hours","返工工时","小时"]];
const results=[["rate","异常发生率"],["per100","每百单工时"],["each","每例工时"]];

function render(){
  return `<div class="capacity">
    <div class="cp-tools"><div><b>私人试算</b><span data-cp-mode>只在本页，离开后清空</span></div>
      <div role="group" aria-label="加载虚构数字">
        ${cases.map((s,i)=>`<button class="btn sm" type="button" data-cp-demo="${i}">虚构例 · ${esc(s.name)}</button>`).join("")}
        <button class="btn sm ghost" type="button" data-cp-reset disabled>清空</button>
      </div>
    </div>
    <section class="cp-ledger card">
      <section class="cp-base">
        <h2>返工用了多少时间？</h2>
        <p>同一订单多次返工只算一单，工时加总。未知留空，确实没有才填 0。</p>
        <table aria-label="两期订单与返工，工时以小时计">
          <thead><tr><th scope="col">指标</th><th scope="col">上期</th><th scope="col">本期</th></tr></thead>
          <tbody>${columns.map(([key,title,unit])=>`<tr><th scope="row">${title}<small>${unit}</small></th>
            <td>${field("prior"+key,"上期"+title,"",key!=="Hours")}</td>
            <td>${field("current"+key,"本期"+title,"",key!=="Hours")}</td></tr>`).join("")}</tbody>
          <tbody class="cp-results">${results.map(([key,title])=>`<tr>
            <th scope="row">${title}${key!=="rate"?"<small>小时</small>":""}</th>
            <td data-cp-prior="${key}">—</td><td data-cp-current="${key}">—</td></tr>`).join("")}
          </tbody>
        </table>
        <p class="cp-notice" data-cp-limits hidden></p>
        <div class="cp-checks">
          ${check("samePeriod","两期时长相同，都已完整结算")}
          ${check("sameScope","订单范围、异常定义与返工计时口径一致")}
        </div>
      </section>
      <section class="cp-bridge">
        <h2>把订单量和返工负担拆开</h2>
        <div data-cp-bridge></div>
        <details><summary>计算顺序与边界</summary>
          <p>异常率 = 异常单 ÷ 总订单。每百单工时 = 总返工工时 ÷ 总订单 × 100。每例工时 = 总返工工时 ÷ 异常单。</p>
          <p>先只换订单量，用上期每单工时乘本期订单量。再用本期异常单量乘上期每例工时。最后换成本期每例工时，回到本期总数。</p>
          <p>先后顺序会改变各项分摊，不能由此判断原因、个人表现或应配人数。分类和产品组合变化也可能带来差异。</p>
          <p>按原始数字算完再分别取近似值，显示的各项之和可能有尾差。极大或极小的数字用科学计数法。</p>
        </details>
      </section>
    </section>

    <section class="cp-ledger card">
      <section class="cp-inputs">
        <h2>假如只改一道流程</h2>
        <p>固定本期单量。目标可只填一项，另一项按本期算。</p>
        <div class="cp-pair">${goal("goalRate","目标异常率","%")}${goal("goalTime","目标每例工时","小时")}</div>
        <p>腾出的工时，有多少能重新安排？留空只看 0% 到 100% 的理论范围。</p>
        <div class="cp-pair">${goal("low","可利用比例下限","%")}${goal("high","可利用比例上限","%")}</div>
        <p>想算投入门槛，可再填同一期间的工时成本和总投入。不要重复计入相同工时。</p>
        <div class="cp-pair">${goal("cost","每小时成本","元")}${goal("spend","方案总投入","元")}</div>
      </section>
      <section class="cp-projection">
        <h2>这笔投入要换回多少小时？</h2>
        <div data-cp-projection></div>
      </section>
    </section>
    <section class="cp-ask"><div><h2>带到业务讨论</h2><a href="#/mix">按订单构成再比一次 →</a></div><div data-cp-ask></div></section>
    <footer>不读取访谈、名册或手记。输入和问题都不会保存、写入累计或发送给模型。所有计算只在本页完成。</footer>
    <div role="status" class="cp-sr" data-cp-live></div>
  </div>`;
}

function limits(p,name){
  if(p.bad)return "";
  if(p.orders===0)return name+"无订单，不能计算每百单工时或发生率。";
  if(p.cases===0)return name+"无异常单，每例工时无定义。";
  if(p.cases>0&&p.hours===0)return name+"异常单有记录、工时为零。若工时未知，请留空。";
  return "";
}
const note=text=>`<p class="cp-note">${text}</p>`;
function short(value,signed){
  const all=fmt(value,signed);
  return all.length>11?(signed&&value>0?"+":"")+value.toExponential(4):all;
}
function comparisonView({prior:a,current:b,comparison:c}){
  if(!c){
    return `<div class="cp-empty">
      <b>先问一句，如果只是单量变了呢？</b>
      <p>把上期每百单工时放到本期单量，和本期实际工时对照，就能看到有多少差额还需往下追。</p>
      <p>${a.bad||b.bad?"请更正表里标出的数字。":a.per100==null||b.per100==null?
        "两期都需有订单和总返工工时。异常单量未知时，仍可先拆总工时。":"请确认两期可比。周期、定义或范围不同，建议先回到业务台账核对。"}</p></div>`;
  }
  const points=[["上期总计",0,a.hours],["只换单量",a.hours,c.brought],
    ...(c.mix==null?[["返工负担",c.brought,b.hours,c.burden]]:[
      ["再换异常率",c.brought,c.mix,c.rateEffect],["再换每例工时",c.mix,b.hours,c.timeEffect]]),
    ["本期总计",0,b.hours]];
  const max=Math.max(...points.map(x=>x[2]))||1;
  return `<div class="cp-result" data-cp-total>
    <strong>${fmt(c.total,true)} <small>小时</small></strong><span>本期总工时变化</span></div>
    <p>若本期维持上期每百单工时，按本期 ${fmt(b.orders)} 单折算为 <b>${fmt(c.brought)} 小时</b>。</p>
    <div class="cp-plot" role="list" aria-label="从上期到本期的返工工时变化，单位小时">
      ${points.map(([name,from,to,effect],i)=>{
        const delta=i===1?c.volume:effect,total=delta==null;
        return `<div class="cp-line" role="listitem"><span>${name}</span>
          <div aria-hidden="true"><i class="${total?"all":delta===0?"zero":delta>0?"up":"down"}"
            style="left:${100*Math.min(from,to)/max}%;width:${100*Math.abs(from-to)/max}%"></i></div>
          <b title="${fmt(total?to:delta,!total)} 小时">${short(total?to:delta,!total)}</b></div>`;
      }).join("")}
    </div>
    <p class="cp-tally">单量变化 <b>${fmt(c.volume,true)}</b> 小时，返工负担变化 <b>${fmt(c.burden,true)}</b> 小时。</p>
    <p>${c.mix==null?"有一期的异常笔数缺失或为零。无法继续拆出异常率和每例工时的变化。":
      "异常率变化 "+fmt(c.rateDelta,true)+" 个百分点，每例工时变化 "+fmt(c.eachDelta,true)+" 小时。"}顺序会影响分摊，不能据此归因。</p>`;
}

function planView({scenario:s,reason}){
  if(!s)return note(reason)+`<div class="cp-method">
    <p><b>先看时间</b>　用本期订单量试算新方案，比较新旧返工工时。若腾出的时间很零散，还要看排班能否用上。</p>
    <p><b>再看投入</b>　总投入除以每小时成本，就是需要重新用上的工时。工时价值不能直接当作现金节省。</p>
  </div>`;
  const summary=`<p>本期单量下，${s.usesRate?"沿用本期异常率":"目标异常率"} ${fmt(s.targetRate)}%，
    ${s.targetRate===0?"异常单为零，不用每例时长":(s.usesTime?"沿用本期每例":"目标每例")+" "+fmt(s.targetTime)+" 小时"}。
    预计相当于 ${fmt(s.projectedCases)} 单，共 <b>${fmt(s.projected)} 小时</b>。</p>`;
  if(s.change<=0){
    return summary+note(s.change===0?"总返工工时不变，没有可腾出的工时。":
      "返工预计增加 "+fmt(-s.change)+" 小时，无法靠腾出工时回收投入。")+
      (s.threshold>0?`<p>投入仍需 ${fmt(s.threshold)} 小时的价值才能覆盖。</p>`:"");
  }
  const interval=(min,max)=>max===min?fmt(min):fmt(min)+" 至 "+fmt(max);
  const verdict={free:"本期投入为 0，无需回收。",both:"按区间下限也能覆盖投入。",partial:"能否覆盖投入，取决于可利用的工时能否达到门槛。",
    neither:s.impossible?"即使全部可用，折算价值也不足以覆盖投入。":"按区间上限仍不能覆盖投入。"};
  return `${summary}
    <div class="cp-result" data-cp-range>
      <strong>${interval(s.min,s.max)} <small>小时</small></strong>
      <span>${s.rangeSpecified?"按假设可重新安排":"可利用工时的数学边界"}</span>
    </div>
    <div class="cp-meter" aria-hidden="true">
      <i style="left:${100*s.min/s.change}%;width:${100*(s.max-s.min)/s.change}%"></i>
      ${s.threshold>0&&!s.impossible?`<b style="left:${100*s.threshold/s.change}%"></b>`:""}
    </div>
    <div class="cp-scale"><span>0 小时</span><span>理论可腾出 ${fmt(s.change)} 小时</span></div>
    <p>${s.cost==null?"填入每小时成本，可看这些时间的折算价值。":"时间折算价值 "+interval(s.minValue,s.maxValue)+" 元。工时可被重新安排，未必减少实际支出。"}</p>
    ${s.spend==null?note("填入同周期总投入与每小时成本后显示盈亏平衡点。"):
      s.coverage==="free"?note(verdict.free):s.cost==null?note("尚未填写每小时成本，暂时无法判断投入门槛。"):
      s.cost===0?note("每小时成本为 0，不能用工时价值覆盖这笔投入。"):
      `<div class="cp-threshold" data-cp-coverage="${s.coverage}">
        <b>覆盖投入需用上约 ${fmt(s.threshold)} 小时（${s.impossible&&fmt(s.required)==="100"?"超过 100":fmt(s.required)}%）</b>
        <p>${verdict[s.coverage]}折算价值减去投入，差额约 ${interval(s.minNet,s.maxNet)} 元。</p>
      </div>`}`;
}
function questions(d){
  const {comparison:c,scenario:s,prior:a,current:b}=d,items=[];
  if(c){
    items.push(c.per100Delta===0?`两期每百单工时相同。把复杂单单列出来，有没有被平均数遮住的差异？`:
      `每百单的返工时间从 ${fmt(a.per100)} 小时到 ${fmt(b.per100)} 小时。哪类订单能解释这个差异？有没有漏计的跨班次返工？`);
    if(c.rateDelta<0&&c.eachDelta>0)items.push("异常率下降，每例却更费时。如果只挑两单回看，谁能讲清时间花在了等待、补料还是重复处理？");
    else if(!s)items.push("把新品、急单和常规单分开看，结论还一样吗？先查哪一组最容易推翻我们的判断？");
  }
  if(s?.change>0&&s.coverage==="neither")items.push(`按目前假设，工时价值不足以覆盖投入。可否先做更小的试验，或明确还有哪些业务收益值得验证？`);
  else if(s?.change>0)items.push(s.threshold>0?
    `要腾出 ${fmt(s.threshold)} 小时来覆盖投入，哪个班次能真正用上这些时间？试一轮后，看到什么情况就停？`:
    `按目标，理论上可腾出 ${fmt(s.change)} 小时。能重新安排进哪项工作？下期用什么记录检查返工有没有转移到别处？`);
  else if(s)items.push("方案不会减少返工总工时。还有哪些值得投入的收益，需要单独验证？");
  return items.length?items.map(line=>`<p>${line}</p>`).join(""):"<p>核对口径和数字后，这里会给出可向负责人追问的问题。</p>";
}

function mount(ctx,main){
  const root=main.querySelector(".capacity"),q=s=>root.querySelector(s);
  const fields=Array.from(root.querySelectorAll("[data-cp-input]"));
  const read=()=>Object.fromEntries(fields.map(el=>[el.dataset.cpInput,el.type==="checkbox"?el.checked:el.value]));
  let sample=null,asking=false,baseline="",timer;
  const dirty=()=>JSON.stringify(read())!==baseline;
  ctx.protectEdits("业务试算",dirty,()=>asking);
  function draw(){
    const v=read(),d=calculateCapacity(v);
    let firstError="";
    for(const input of fields){
      const key=input.dataset.cpInput;
      if(input.type==="checkbox")continue;
      const el=q("#cp-error-"+key),error=d.errors[key];

      const long=input.value.trim().length>=10;
      input.classList.toggle("cp-long",long);
      const full=input.closest(".cp-field").querySelector(".cp-read");
      const unit=input.nextElementSibling?.textContent||"";
      full.hidden=!long||!!error||!unit&&input.value.trim().length<12;
      full.textContent=full.hidden?"":input.value.trim()+" "+unit;
      input.setAttribute("aria-invalid",String(!!error));
      el.hidden=!error;el.textContent=error||"";
      if(error&&!firstError)firstError=input.getAttribute("aria-label")+"，"+error;
    }
    for(const period of ["prior","current"])for(const [key] of results){
      const cell=q(`[data-cp-${period}="${key}"]`),v=d[period][key];
      cell.textContent=v==null?"—":short(v,false)+(key==="rate"?"%":"");
      cell.title=metric(v,key==="rate"?"%":"");
    }
    const alerts=[limits(d.prior,"上期"),limits(d.current,"本期")].join("");
    q("[data-cp-limits]").hidden=!alerts;q("[data-cp-limits]").textContent=alerts;
    q("[data-cp-bridge]").innerHTML=comparisonView(d);
    q("[data-cp-projection]").innerHTML=planView(d);
    q("[data-cp-ask]").innerHTML=questions(d);
    q("[data-cp-mode]").textContent=sample?"虚构例 · "+sample.name+(dirty()?"（已改动）":""):"只在本页，离开后清空";
    q("[data-cp-reset]").disabled=!Object.values(v).some(Boolean)&&!sample;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(root.isConnected)q("[data-cp-live]").textContent=firstError||alerts||
        (d.comparison?"总工时变化 "+fmt(d.comparison.total,true)+" 小时。":"未做跨期比较。")+
        (d.scenario?"方案返工工时 "+fmt(d.scenario.projected)+" 小时。":"");
    },280);
  }
  function fill(example){
    sample=example;
    for(const el of fields){
      if(el.type==="checkbox")el.checked=!!sample;
      else el.value=sample?.[el.dataset.cpInput]??"";
    }
    baseline=JSON.stringify(read());
    draw();
  }
  root.oninput=e=>{
    if(!e.target.dataset.cpInput||e.isComposing)return;
    if(/^(prior|current)/.test(e.target.dataset.cpInput)){
      q("#cp-sameScope").checked=false;
      q("#cp-samePeriod").checked=false;
    }
    draw();
  };
  root.onclick=async e=>{
    const button=e.target.closest("button");
    if(!button||button.disabled||asking)return;
    const example=cases[button.dataset.cpDemo];
    if(dirty()){
      asking=true;
      try{
        const yes=await confirmDialog({title:example?"用虚构数字替换本页？":"清空本页试算？",message:"当前输入和问题将一起清空，无法恢复。",
          confirmText:example?"替换数字":"确认清空",cancelText:"继续试算",danger:true});
        if(!yes||!root.isConnected)return;
      }finally{asking=false;}
    }
    fill(example);q("#cp-priorOrders").focus({preventScroll:true});
  };
  const clear=()=>fill(null);
  fill(ctx.query.case==="handover"?handover():null);
  window.addEventListener("pagehide",clear);
  ctx.onCleanup(()=>{
    window.removeEventListener("pagehide",clear);
    root.oninput=root.onclick=null;
    clear();clearTimeout(timer);
  });
}

export const capacityView={title:"算一笔业务账",subtitle:"先看单量与返工，再决定值不值得试",render,mount};
