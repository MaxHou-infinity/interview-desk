export const metrics=["main","guard"];
export const windows=["before","after"];
export const checks={
  scope:"样本范围和单位一致，两期没有重复计数",
  source:"资料来源与统计规则一致，可回查原始台账",
  timing:"两期在业务节奏和工作量上可比较"
};
export const currentDay=()=>{
  const d=new Date();
  return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
};
export const periodDays=(from,to)=>1+(Date.parse(to)-Date.parse(from))/86400000;
export const isDay=x=>typeof x==="string" && /^[1-9]\d{3}-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x;
const error=message=>({ok:false,message,status:400});
const shape=(x,keys)=>x && typeof x==="object" && !Array.isArray(x) && Object.keys(x).every(k=>keys.includes(k));
const text=(x,n=80)=>typeof x==="string" && x.length<=n && x.trim() && !x.includes("\0");
const number=(x,integer=false)=>typeof x==="string" && (integer?/^\d{1,9}$/:/^\d{1,9}(\.\d{1,4})?$/).test(x);
const fixed=n=>{
  const [whole,dec=""]=n.split(".");
  return 10000n*BigInt(whole)+BigInt(dec.padEnd(4,"0"));
};
const scale=m=>m.kind==="rate"?100n:1n;
const clean=x=>String(Number(x));
const names={main:"主指标",guard:"护栏指标"};
const times={before:"基线期",after:"观察期"};

export function checkPlan(input){
  const dates=["beforeFrom","beforeTo","afterFrom","afterTo"];
  if(!shape(input,["change","scope","source",...dates,...metrics]) ||
     !text(input.change,150) || !text(input.scope,180) || !text(input.source,180))
    return error("请写明业务调整、样本范围和计划采用的资料来源。");
  if(!dates.every(k=>isDay(input[k])))return error("请完整填写两期起止日期。");
  const {beforeFrom,beforeTo,afterFrom,afterTo}=input;
  if(beforeFrom>beforeTo || afterFrom>afterTo || beforeTo>=afterFrom)
    return error("基线期必须早于观察期，两期不可重叠。");
  const value={change:input.change.trim(),scope:input.scope.trim(),source:input.source.trim(),
    beforeFrom,beforeTo,afterFrom,afterTo};
  for(const key of metrics){
    const m=input[key];
    if(!shape(m,["name","kind","totalLabel","nLabel","unit","direction","target"]) ||
      !text(m.name,60) || !text(m.totalLabel,80) || !text(m.nLabel,80) || !text(m.unit,20) ||
      !["rate","mean"].includes(m.kind) || !["lte","gte"].includes(m.direction))
      return error("请核对"+names[key]+"的名称、分子、分母、单位及目标方向。");
    if(!number(m.target) || m.kind==="rate" && (Number(m.target)>100||m.unit!=="%") ||
       m.kind==="mean" && m.unit.trim()==="%")
      return error(names[key]+"的界限应为非负数，最多四位小数。占比请用 %，界限不超过 100。");
    value[key]={name:m.name.trim(),kind:m.kind,totalLabel:m.totalLabel.trim(),nLabel:m.nLabel.trim(),
      unit:m.unit.trim(),direction:m.direction,target:clean(m.target)};
  }
  if(value.main.name===value.guard.name)return error("请用另一个指标关注业务调整可能带来的代价。");
  return {ok:true,value};
}

export function checkRecords(plan,input,today=currentDay()){
  if(!shape(input,windows))return error("请核对两期记录。");
  const value={};
  for(const k of windows){
    const w=input[k];
    if(!shape(w,["source",...metrics]) || typeof w.source!=="string" || w.source.includes("\0") || w.source.length>180)
      return error("请核对"+times[k]+"的数据出处。");
    value[k]={source:w.source.trim()};
    let any=false;
    for(const name of metrics){
      const m=plan[name],x=w[name],label=times[k]+names[name];
      if(!shape(x,["total","n"]))return error("请核对"+label+"。");
      const {total,n}=x;
      if(total==="" && n===""){
        value[k][name]={total:"",n:""};
        continue;
      }
      if(!number(total,m.kind==="rate") || !number(n,true))
        return error(label+"需成对填写。样本量和发生数为非负整数，合计值最多四位小数。");
      if(Number(n)===0 && Number(total)!==0 || m.kind==="rate" && Number(total)>Number(n))
        return error(label+"的分子超出样本范围。允许重复发生时，可按平均值观察。");
      value[k][name]={total:clean(total),n:clean(n)};
      any=true;
    }
    if(any && !value[k].source)return error("记录数字时要写明"+times[k]+"的实际数据出处和版本。");
    if(any && plan[k+"From"]>today)return error(times[k]+"尚未开始，不能提前填写结果。");
  }
  if(!windows.some(k=>metrics.some(name=>value[k][name].n!=="")))return error("请至少填写一组分子和分母。");
  return {ok:true,value};
}

export function checkReview(input){
  if(!shape(input,[...Object.keys(checks),"exception","alternative","next"]) ||
    Object.keys(checks).some(k=>!["same","different","unknown"].includes(input[k])))
    return error("请逐项核对两期可比条件。");
  const value=Object.fromEntries(Object.keys(checks).map(k=>[k,input[k]]));
  for(const key of ["exception","alternative","next"]){
    if(!text(input[key],500))return error("请记录反例或已查范围、同期变化和下一步核对计划，每项 1 至 500 字。");
    value[key]=input[key].trim();
  }
  return {ok:true,value};
}

const fmt=x=>x!==0 && Math.abs(x)<0.00005?"<0.00005":x.toLocaleString("zh-CN",{maximumFractionDigits:4});
function point(metric,row){
  if(!row || row.n==="")return "待录入";
  if(!Number(row.n))return "无样本";
  const reading=fmt(Number(row.total)*Number(scale(metric))/Number(row.n));

  const limit=fixed(row.total)*scale(metric)-fixed(metric.target)*BigInt(row.n);
  const sign=reading===fmt(Number(metric.target)) && limit!==0n?(limit<0n?"< ":"> "):"";
  return sign+reading+metric.unit;
}
function between(m,a,b){
  const scaleBy=scale(m),x=fixed(a.total),y=fixed(b.total),n=BigInt(a.n),p=BigInt(b.n);
  const delta=(y*n-x*p)*scaleBy,limit=y*scaleBy-fixed(m.target)*p;
  const unit=m.kind==="rate"?" 个百分点":m.unit;
  const amount=Number(delta<0n?-delta:delta)/Number(n*p*10000n);
  return {change:delta===0n?"无变化":(delta>0n?"增加 ":"减少 ")+fmt(amount)+unit,
    within:m.direction==="lte"?limit<=0n:limit>=0n};
}

export function describeMeasure(card,today=currentDay()){
  const {plan,records,review,frozenDay,sourceIssue,historical}=card;
  const blocked=[],reminders=[],readings={};
  if(historical)blocked.push("这是历史版本，仅供回看。");
  if(sourceIssue)blocked.push(sourceIssue);
  if(!frozenDay)blocked.push("口径尚未锁定。");
  if(frozenDay && frozenDay>=plan.afterFrom)reminders.push("未在观察期开始前锁定口径，请按回顾性记录看待。");
  if(plan.afterTo>=today)blocked.push("观察期尚未结束。");
  const days=windows.map(k=>periodDays(plan[k+"From"],plan[k+"To"]));
  if(days[0]!==days[1])reminders.push("两期长度不同（"+days.join(" / ")+" 天），请核对节假日和业务节奏。");
  if(!records || windows.some(k=>metrics.some(name=>records[k][name].n==="")))
    blocked.push("两期的主指标与护栏尚未录全。");
  if(records && windows.some(k=>metrics.some(name=>records[k][name].n==="0")))
    blocked.push("有一期缺少样本，分母为零。");
  if(records && windows.some(k=>metrics.some(name=>records[k][name].n==="1")))
    reminders.push("有一项读数只来自单个样本，请勿推断整体情况。");
  if(!review)blocked.push("尚未完成人工核对。");
  else for(const [k,label] of Object.entries(checks)){
    if(review[k]!=="same")blocked.push((review[k]==="different"?"条件不同":"尚未确定")+" · "+label);
  }
  for(const name of metrics){
    const m=plan[name],a=records?.before[name],b=records?.after[name];
    const values={before:point(m,a),after:point(m,b)};
    readings[name]=blocked.length?values:{...values,...between(m,a,b)};
  }
  return {blocked,reminders,readings};
}
