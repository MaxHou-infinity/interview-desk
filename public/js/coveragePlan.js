export function planCoverage(groups,input,mode="balance",excluded=new Set()){
  const raw=String(input??"").normalize("NFKC").trim();
  if(!/^(?:[1-9]\d?|100)$/.test(raw)||!["spread","balance"].includes(mode))return null;
  const rows=groups.map(({dept,voices:v},index)=>({
    index,dept,signed:v.signed,identity:v.identity,eligible:v.none+v.linked,
    total:v.signed+v.linked+v.none+v.identity,take:0,include:!excluded.has(index)
  }));

  const ratio=(a,b)=>(a.signed+a.take)*b.total-(b.signed+b.take)*a.total;
  const gap=(a,b)=>(b.eligible-b.take)-(a.eligible-a.take);
  const prefer=mode==="spread"?
    (a,b)=>a.take-b.take||(a.signed>0)-(b.signed>0)||gap(a,b)||a.index-b.index:
    (a,b)=>ratio(a,b)||gap(a,b)||a.index-b.index;
  const count=Number(raw);
  let left=count;
  while(left){
    let best=null;
    for(const r of rows)if(r.include&&r.eligible>r.take&&(!best||prefer(r,best)<0))best=r;
    if(!best)break;
    best.take++;
    left--;
  }
  const available=rows.filter(r=>r.include).reduce((n,r)=>n+r.eligible,0);
  const reached=rows.filter(r=>r.take>0);
  return {count,left,available,rows,teams:reached.length,unheard:reached.filter(r=>!r.signed).length};
}
