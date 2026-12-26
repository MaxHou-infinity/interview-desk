const div=(n,d=1n)=>({n,d});
const plus=(a,b)=>div(a.n*b.d+b.n*a.d,a.d*b.d);
const minus=(a,b)=>plus(a,div(-b.n,b.d));
const percent=a=>100*Number(a.n)/Number(a.d);
const pair=(before,after)=>({before:percent(before),after:percent(after),delta:percent(minus(after,before))});
const fields=["n0","k0","n1","k1"];
const digits=x=>String(x??"").trim().replace(/[０-９，]/gu,c=>String.fromCharCode(c.charCodeAt(0)-65248));
const sum=(rows,field)=>rows.reduce((n,r)=>n+r[field],0n);

export function orderMix(input,checked,method="both"){
  const error=(message,key)=>({message,key});
  if(!Array.isArray(input)||input.length<2||input.length>6||!["both","before","after"].includes(method))return error("请填写两到六类订单。");
  const rows=[];
  let missing;
  for(const [i,line] of input.entries()){
    if(i>=2&&fields.every(k=>!digits(line?.[k])))continue;
    const r={i};
    for(const k of fields){
      const text=digits(line?.[k]),key=i+"-"+k;
      if(!text){missing??=key;continue;}
      if(text.length>20||!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text))return error("请填 0 到 10 亿之间的整数。",key);
      const n=BigInt(text.replaceAll(",",""));
      if(n>1000000000n)return error("每格最多 10 亿单。",key);
      r[k]=n;
    }
    for(const t of [0,1])if(r["k"+t]>r["n"+t])return error("异常单不能多于订单。",i+"-k"+t);
    rows.push(r);
  }
  if(missing)return error("请填齐每类的两期数据。没有订单请填 0，未知请留空。");
  if(checked!==true)return error("请先核对分类和两期口径，再看整体变化。");
  const a=sum(rows,"n0"),b=sum(rows,"n1");
  if(!a||!b)return error("有一期没有订单，无法固定构成或比较两期。");
  const raw=pair(div(sum(rows,"k0"),a),div(sum(rows,"k1"),b));
  if(rows.some(r=>!r.n0||!r.n1))return {raw,message:"有类别在其中一期没有订单，无法固定构成。不能把该类异常率记为零。"};
  const total=method==="before"?a:method==="after"?b:a+b;
  let x=div(0n),y=div(0n);
  const parts=rows.map(({n0,k0,n1,k1,i})=>{
    const w=method==="before"?n0:method==="after"?n1:n0+n1;
    x=plus(x,div(k0*w,n0*total));
    y=plus(y,div(k1*w,n1*total));
    return {i,weight:percent(div(w,total)),...pair(div(k0,n0),div(k1,n1))};
  });
  const adjusted=pair(x,y);
  return {raw,adjusted,parts,reversed:raw.delta*adjusted.delta<0};
}
