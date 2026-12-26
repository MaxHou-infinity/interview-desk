const frac=(n,d=1n)=>({n,d});
const ZERO=frac(0n),HUNDRED=frac(100n);
const mul=(x,y)=>frac(x.n*y.n,x.d*y.d);
const sub=(x,y)=>frac(x.n*y.d-y.n*x.d,x.d*y.d);
const ratio=(x,y)=>!x||!y?.n?null:frac(x.n*y.d,x.d*y.n);
const percent=(x,y)=>y?.n&&x?mul(HUNDRED,ratio(x,y)):null;
const value=x=>x?Number(x.n)/Number(x.d):null;
const numberMap=record=>Object.fromEntries(Object.entries(record).map(([k,v])=>[k,value(v)]));
const MAX=1_000_000_000n;

function parse(fields,key,errors,kind="decimal"){
  const input=String(fields[key]??"").trim();
  if(!input)return null;
  const fail=why=>{errors[key]=why;return null;};
  if(input.length>40)return fail("请缩短数字");
  let s=input.replace(/[０-９，．％]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248));
  if(kind==="percent")s=s.replace(/%$/,"").trim();
  if(/^[−-]/.test(s))return fail("不能为负数");
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\.\d+$/.test(s))return fail("请检查数字格式");
  const [whole,part=""]=s.replaceAll(",","").split(".");
  if(kind==="count"&&part)return fail("请填整数");
  if(part.length>4)return fail("最多 4 位小数");
  const n=BigInt(whole+part),d=10n**BigInt(part.length);
  if(kind==="percent"&&n>100n*d)return fail("不能超过 100%");
  if(n>MAX*d)return fail("最大可填 10 亿");
  return frac(n,d);
}

function period(fields,id,errors){
  const orders=parse(fields,id+"Orders",errors,"count");
  const cases=parse(fields,id+"Cases",errors,"count");
  const hours=parse(fields,id+"Hours",errors);
  if(cases&&orders&&cases.n>orders.n)errors[id+"Cases"]="异常单不能多于订单";
  if((cases?.n===0n||orders?.n===0n)&&hours?.n>0n)errors[id+"Hours"]="请核对零笔与非零工时";
  const bad=["Orders","Cases","Hours"].some(field=>errors[id+field]);
  const rate=!errors[id+"Cases"]?percent(cases,orders):null;
  const per100=!bad?percent(hours,orders):null;
  const each=!bad?ratio(hours,cases):null;
  return {orders,cases,hours,rate,per100,each,bad};
}
function describe(p){
  const {orders,cases,hours,rate,per100,each,bad}=p;
  return {...numberMap({orders,cases,hours,rate,per100,each}),bad};
}

function compare(a,b){
  if(!a.per100||!b.per100)return null;
  const brought=mul(b.orders,ratio(a.hours,a.orders));

  const mix=a.each&&b.each?mul(b.cases,a.each):null;
  return numberMap({
    total:sub(b.hours,a.hours),brought,volume:sub(brought,a.hours),burden:sub(b.hours,brought),
    rateDelta:a.rate&&b.rate?sub(b.rate,a.rate):null,
    per100Delta:sub(b.per100,a.per100),eachDelta:mix?sub(b.each,a.each):null,
    mix,rateEffect:mix?sub(mix,brought):null,timeEffect:mix?sub(b.hours,mix):null
  });
}

function trial(fields,current,errors,comparable){
  const rate=parse(fields,"goalRate",errors,"percent"),time=parse(fields,"goalTime",errors);
  const low=parse(fields,"low",errors,"percent"),high=parse(fields,"high",errors,"percent");
  const cost=parse(fields,"cost",errors),spend=parse(fields,"spend",errors);
  if(low&&high&&sub(high,low).n<0n)errors.high="上限不能低于下限";
  const skip=reason=>({reason,scenario:null});
  if(!rate&&!time)return skip("至少填一个目标。另一项留空就沿用本期。");
  if(!comparable||!current.rate||!current.per100)return skip("请先核对两期口径，并填齐本期订单、异常单与返工工时。");
  if(Object.keys(errors).length)return skip("请先更正标出的数字。");
  if(!!low!==!!high)return skip("请补齐可利用比例的上下限，或两项都留空。");
  const targetRate=rate||current.rate,targetTime=time||current.each;
  if(targetRate.n&&!targetTime)return skip("本期没有异常单，无法沿用每例时长。请自行填写假设时长。");
  const projectedCases=mul(current.orders,ratio(targetRate,HUNDRED));
  const projected=targetRate.n?mul(projectedCases,targetTime):ZERO;
  const change=sub(current.hours,projected);
  const capacity=change.n>0n?change:ZERO;
  const min=mul(capacity,ratio(low||ZERO,HUNDRED)),max=mul(capacity,ratio(high||HUNDRED,HUNDRED));
  const minValue=cost?mul(min,cost):null,maxValue=cost?mul(max,cost):null;
  const minNet=cost&&spend?sub(minValue,spend):null,maxNet=cost&&spend?sub(maxValue,spend):null;
  const threshold=spend?.n===0n?ZERO:ratio(spend,cost);
  const required=percent(threshold,capacity);
  const coverage=!spend?null:spend.n===0n?"free":!cost?null:
    minNet.n>=0n?"both":maxNet.n<0n?"neither":"partial";
  return {reason:"",scenario:{...numberMap({targetRate,targetTime,projectedCases,projected,change,min,max,cost,spend,
    minValue,maxValue,minNet,maxNet,threshold,required}),coverage,rangeSpecified:!!low,
    usesRate:!rate,usesTime:!time&&targetRate.n!==0n,impossible:!!spend?.n&&!!cost&&(!cost.n||!capacity.n||sub(threshold,capacity).n>0n)}};
}

export function calculateCapacity(fields={}){
  const errors={};
  const a=period(fields,"prior",errors),b=period(fields,"current",errors);
  const comparable=fields.sameScope===true&&fields.samePeriod===true&&!a.bad&&!b.bad;
  return {errors,prior:describe(a),current:describe(b),comparable,
    comparison:comparable?compare(a,b):null,...trial(fields,b,errors,comparable)};
}
