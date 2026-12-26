export function compareSamples(input) {
  if(input==null)return {ok:true,sample:null};
  const invalid=message=>({ok:false,message});
  if(!input || typeof input!=="object" || Array.isArray(input))return invalid("请核对试验数据。");
  const {kind,metric}=input;
  if(!["rate","mean"].includes(kind)||typeof metric!=="string"||!metric.trim()||metric.length>80||metric.includes("\0"))
    return invalid("写明观察指标及单位。");
  const sample={kind,metric:metric.trim()};
  for(const field of ["beforeTotal","beforeN","afterTotal","afterN"]){
    const value=input[field];
    const integer=field.endsWith("N")||kind==="rate";
    if(!["string","number"].includes(typeof value)||!(integer?/^\d{1,9}$/:/^\d{1,9}(?:\.\d{1,4})?$/).test(String(value)))
      return invalid(integer?"样本量和发生件数需填写非负整数。":"合计值请输入非负数字，最多四位小数。");
    sample[field]=Number(value);
  }
  if(!sample.beforeN||!sample.afterN)return invalid("前后样本量都必须大于零。没有可比数据时，请选「只记观察」。");
  if(kind==="rate" && (sample.beforeTotal>sample.beforeN||sample.afterTotal>sample.afterN))
    return invalid("发生件数不能多于样本量。一次可重复发生时，请改选平均值。");
  const scale=kind==="rate"?100:1;
  const before=sample.beforeTotal*scale/sample.beforeN,after=sample.afterTotal*scale/sample.afterN;

  const fixed=n=>BigInt(Math.round(n*10000));
  const difference=fixed(sample.afterTotal)*BigInt(sample.beforeN)-fixed(sample.beforeTotal)*BigInt(sample.afterN);
  const delta=Number(difference)*scale/(10000*sample.beforeN*sample.afterN);
  const fmt=n=>n>0&&n<0.005?"<0.005":n.toLocaleString("zh-CN",{maximumFractionDigits:2});
  const unit=kind==="rate"?"%":"";
  const diff=delta===0?"无变化":((delta>0?"增加 ":"减少 ")+fmt(Math.abs(delta))+(unit?" 个百分点":""));
  const show=(key,val)=>fmt(val)+unit+"（"+sample[key+"Total"]+" / "+sample[key+"N"]+"）";
  const text=sample.metric+"　试验前 "+show("before",before)+" → 试验后 "+show("after",after)+"　"+diff;
  return {ok:true,sample,before,after,delta,text};
}
