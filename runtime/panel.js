export function panelReader(day,stale){
  const slots=new WeakMap();
  return function(db,load,peek=false){
    if(db.isTransaction)return load();
    const stamp=db.prepare("SELECT total_changes() AS local,data_version AS external FROM pragma_data_version");
    const at=()=>{
      const i=stamp.get();
      return [i.local,i.external,day(),process.env.TZ||"",new Date().getTimezoneOffset()].join("|");
    };
    const before=at(),prior=slots.get(db),cached=prior?.before===before?prior.value:null;
    if(cached&&!peek){
      const result=structuredClone(cached);
      return at()===before?result:stale();
    }
    if(!cached)slots.delete(db);
    const value=load(cached);
    if(at()!==before)return stale();
    if(!peek&&value.ok!==false&&JSON.stringify(value).length<=262144)slots.set(db,{before,value:structuredClone(value)});
    return value;
  };
}
