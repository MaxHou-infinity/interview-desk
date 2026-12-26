const fieldsInOrder=["ask","scope","unknown","test","measure","when"];
const priority=["idcard","phone","email","quote","employee","name","alias","speaker"];
const segments=new Intl.Segmenter("und",{granularity:"grapheme"});
const invisible=/\p{Cf}/gu;
const blank=/[\s\p{Cf}]/gu;
const normalize=s=>s.normalize("NFKC").toLowerCase().replace(invisible,"").replace(/[‐‑‒–—―−﹣]/gu,"-");
const latin=/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}_]/u;
const generic=new Set(["对方","他","她","他们","她们","未标注说话人"]);
const contacts=[
  ["email",/[a-z0-9_+.%'-]{1,64}\s*@\s*(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}(?![a-z0-9-])/g],
  ["idcard",/(?<!\d)[1-9]\d{5}[ -]?(?:18|19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[ -]?\d{3}[\dx](?![\dx])/g],
  ["idcard",/(?<=身份证(?:号码|号)?\s{0,3}[:为]?\s{0,3})[1-9]\d{13}(?:\d{3})?[\dx](?![\dx])/g],
  ["phone",/(?<!\d)(?:(?:\(\s*)?(?:(?:\+|00)\s*)?86[\s)-]*)?(?:\(1[3-9]\d\)|1[\s.-]*[3-9][\s.-]*\d)(?:[\s.-]*\d){8}(?!\d)/g],
  ["phone",/(?<!\d)\+(?!86)[1-9](?:[\s().-]*\d){8,14}(?!\d)/g]
];

function prepare(text){
  let flat="";
  const pos=[],chars=[],quote=[];
  for(const {segment,index} of segments.segment(text)){
    const span={start:index,end:index+segment.length};
    for(const ch of segment.normalize("NFC").replace(blank,""))quote.push({ch,...span});
    for(const ch of normalize(segment)){
      const lo=flat.length;
      flat+=ch;
      for(let i=0;i<ch.length;i++)pos.push(span);
      if(!/\s/u.test(ch))chars.push({ch,lo,hi:flat.length,...span});
    }
  }
  return {flat,pos,chars,quote};
}

function directory(db){
  const root=new Map();
  function add(value,kind){
    if(typeof value!=="string")return;
    const key=normalize(value).replace(blank,"");
    if(!/[\p{L}\p{N}]/u.test(key)||generic.has(key))return;
    let node=root;
    for(const ch of key){
      if(!node.has(ch))node.set(ch,new Map());
      node=node.get(ch);
    }
    if(!node.kind||priority.indexOf(kind)<priority.indexOf(node.kind))node.kind=kind;
  }

  for(const r of db.prepare(`SELECT name,employee_id FROM people UNION
      SELECT json_extract(before_json,'$[1]'),json_extract(before_json,'$[0]')
      FROM roster_history WHERE json_valid(before_json)`).iterate()){
    add(r.name,"name");
    add(r.employee_id,"employee");
  }
  for(const r of db.prepare("SELECT alias FROM person_aliases").iterate())add(r.alias,"alias");
  for(const r of db.prepare("SELECT DISTINCT label FROM speaker_owners WHERE person_id IS NOT NULL").iterate())add(r.label,"speaker");
  return root;
}

function scanDirectory(index,{flat,chars},add){
  for(let i=0;i<chars.length;i++){
    const first=chars[i],prev=chars[i-1];
    if(prev?.hi===first.lo&&latin.test(prev.ch)&&latin.test(first.ch))continue;
    let node=index;
    for(let j=i;j<chars.length;j++){
      const last=chars[j],next=chars[j+1];
      node=node.get(last.ch);
      if(!node)break;
      if(!node.kind||next?.lo===last.hi&&latin.test(last.ch)&&latin.test(next.ch))continue;
      const before=flat.slice(Math.max(0,first.lo-28),first.lo),after=flat.slice(last.hi,last.hi+8);
      if(/^\d[\d\s]*$/.test(flat.slice(first.lo,last.hi))){

        if(j-i<4&&!/(?:工号|员工编号|员工号|员工\s*id|emp(?:loyee)?\s*id)\s*(?:为|是|[:#=])?\s*$/u.test(before))continue;
      }else if(i===j){
        const separate=!/[\p{L}\p{N}]$/u.test(before)&&!/^[\p{L}\p{N}]/u.test(after);
        if(!separate&&!/(?:@|姓名|联系人|负责人)\s*:?\s*$/u.test(before)&&!/^(?:总|经理|主任|先生|女士|老师|同事|主管|同学)/u.test(after))continue;
      }
      add(first.start,last.end,node.kind);
    }
  }
}

function scanQuotes(drafts,passages){
  if(!passages?.length)return;
  const waiting=new Map(),lengths=new Map(),width=12;
  for(const {quote,add} of drafts){
    for(let i=0;i+width<=quote.length;i++){
      const key=quote.slice(i,i+width).map(x=>x.ch).join("");

      if(!lengths.has(key[0]))lengths.set(key[0],new Set());
      lengths.get(key[0]).add(key.length);
      if(!waiting.has(key))waiting.set(key,[]);
      waiting.get(key).push({add,start:quote[i].start,end:quote[i+width-1].end});
    }
  }
  for(const p of passages){
    if(!waiting.size)break;
    const text=typeof p==="string"?p:!p?.unavailable&&!p?.detached&&p?.text;
    if(typeof text!=="string")continue;
    const source=text.normalize("NFC").replace(blank,"");
    for(let i=0;i+width<=source.length&&waiting.size;i++){
      const sizes=lengths.get(source[i]);
      if(!sizes)continue;
      for(const size of sizes){
        const key=source.slice(i,i+size);
        const hits=waiting.get(key);
        if(!hits)continue;
        for(const h of hits)h.add(h.start,h.end,"quote");
        waiting.delete(key);
      }
    }
  }
}

export function scanDisclosure(db,fields,passages=[]){
  const drafts=[],out=[];
  for(const field of fieldsInOrder){
    const value=fields?.[field];
    if(typeof value!=="string"||!value.trim())continue;
    const hits=[];
    const add=(start,end,kind)=>hits.push({field,start,end,kind});
    drafts.push({...prepare(value),hits,add});
  }
  if(!drafts.length)return out;
  const index=directory(db);
  scanQuotes(drafts,passages);
  for(const draft of drafts){
    const {flat,pos,hits,add}=draft;
    scanDirectory(index,draft,add);
    for(const [kind,regex] of contacts)for(const m of flat.matchAll(regex))
      add(pos[m.index].start,pos[m.index+m[0].length-1].end,kind);
    hits.sort((a,b)=>a.start-b.start||b.end-a.end);
    for(const hit of hits){
      const prev=out.at(-1);
      if(!prev||prev.field!==hit.field||prev.end<=hit.start){out.push(hit);continue;}
      prev.end=Math.max(prev.end,hit.end);
      if(priority.indexOf(hit.kind)<priority.indexOf(prev.kind))prev.kind=hit.kind;
    }
  }
  return out;
}
