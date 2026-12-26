const HEADING=/^ {0,3}(#{2,4})[ \t]+待决策议题(?:[（(]工作入口[，,]\s*非结论(?:或员工评价)?[）)])?\s*#*\s*$/;
const CONCLUSION=/^ {0,3}##\s+(?:[1一][\.、．)]?\s*)?结论(?:\s|[（(]|$)/;
const TITLE=/^ {0,3}\d{1,2}[.)、]\s+\*\*([^*<>]{2,120})\*\*\s*[：:]?\s*$/;
const FIELD=/^\s*(?:[-+*]\s+)?(?:\*\*)?(【(?:原文发言|待核业务事件|AI\s*待验证假设)】|需\s*访谈人\s*回答(?:的(?:问题|关键问题))?)(?:[：:]\*\*|\*\*[：:]?|[：:])?\s*(.*?)\s*$/i;
const TIME=/(?<![\d:])(?:\d{1,3}:[0-5]\d:[0-5]\d|\d{1,3}:[0-5]\d)(?![\d:])/g;
const sec=x=>x.split(":").reduce((a,b)=>a*60+Number(b),0);
const compact=x=>String(x||"").normalize("NFKC").replace(/\s+/g,"").toLowerCase();
const terms=x=>compact(x).split(/[^\p{L}\p{N}]+/u).filter(x=>x.length>=8);
const semantic=x=>terms(String(x||"").slice(0,2400));
const clean=x=>x.trim().replace(/^\*\*(.*?)\*\*$/,"$1").trim();
const safe=x=>x&&!/[<>\u0000-\u001f]/.test(x);
function parseAnchors(line,byTime,aliasOwners){
  const sets=[...line.matchAll(/(?:[（(【[])\s*(\d{1,3}:(?:[0-5]\d:)?[0-5]\d(?:\s*[、,，/]\s*\d{1,3}:(?:[0-5]\d:)?[0-5]\d)*)\s*[）)】\]]\s*[：:]?/g)];
  const quotes=x=>[...x.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"/g)];
  const anchors=[];
  let afterLastQuote=0, hasQuotation=false;
  for(let n=0;n<sets.length;n++){
    const m=sets[n],start=m.index+m[0].length,end=sets[n+1]?.index??line.length;

    const label=compact(line.slice(afterLastQuote,m.index).replace(/^[\s;；，,。|]+/,"").replace(/^(?:(?:说话人|发言人|姓名)\s*[：:]\s*)/,"").replace(/\s*[，,：:|]+\s*$/,""));
    const qs=quotes(line.slice(start,end));
    if(qs.length){
      hasQuotation=true;
      afterLastQuote=start+qs.at(-1).index+qs.at(-1)[0].length;
    }
    if(!label||!qs.length||/[<>「」“”]/.test(label)||aliasOwners.get(label)?.size!==1)continue;
    const times=[...m[1].matchAll(TIME)].map(t=>sec(t[0]));
    if(times.length!==1&&times.length!==qs.length)continue;
    for(let k=0;k<qs.length;k++){
      const q=qs[k], quote=(q[1]||q[2]||q[3]||q[4]).trim();
      const exact=x=>String(x||"").replace(/\s+/g,"");
      if(!safe(quote)||/[【】]|\.{3}|…/.test(quote)||exact(quote).replace(/[^\p{L}\p{N}]/gu,"").length<8)continue;
      const seconds=times[times.length===1?0:k];

      const matching=(byTime.get(seconds)||[]).filter(s=>[s.speakerRaw,s.speaker,...(s.aliases||[])].map(compact).includes(label)&&exact(s.text)===exact(quote));
      if(matching.length===1){
        const m=matching[0];
        const aliases=[m.speakerRaw,m.speaker,...(m.aliases||[])].map(compact).filter(x=>aliasOwners.get(x)?.size===1);
        anchors.push({seconds,quote:m.text,speaker:m.speaker,aliases,key:String(m.index)});
      }
    }
  }

  if(!sets.length){
    const prefix=line.match(/^(.{1,100}?)\s+(\d{1,3}:(?:[0-5]\d:)?[0-5]\d)\s*[：:]\s*(.+)$/);
    if(prefix)return parseAnchors(prefix[1]+"（"+prefix[2]+"）："+prefix[3],byTime,aliasOwners);
  }

  return hasQuotation ? anchors : null;
}
export function readAiDecisionIssues(md,segments) {
  if(typeof md!=="string"||md.length>350_000||!segments?.length||segments.length>10_000)return [];
  const byTime=new Map(),aliasOwners=new Map();
  for(const s of segments){
    for(const a of [s.speakerRaw,s.speaker,...(s.aliases||[])].map(compact).filter(Boolean)){
      if(!aliasOwners.has(a))aliasOwners.set(a,new Set());
      aliasOwners.get(a).add(compact(s.speakerRaw||s.speaker));
    }
  }
  for(const s of segments)if(Number.isInteger(s.seconds)&&s.timecode){
    if(!byTime.has(s.seconds))byTime.set(s.seconds,[]);
    byTime.get(s.seconds).push(s);
  }
  const lines=md.split(/\r?\n/);
  let inSection=false, fenced="", cur=null, sectionCount=0, inQuotes=false, outsideConclusion=false;
  const issues=[];
  for(const line of lines){
    const fence=line.match(/^\s*(\x60{3,}|~{3,})/);
    if(fence){
      inQuotes=false;
      if(!fenced)fenced=fence[1];
      else if(fenced[0]===fence[1][0]&&fence[1].length>=fenced.length)fenced="";
      continue;
    }
    if(fenced || !line.trim())continue;
    if(/^ {0,3}#{1,6}\s/.test(line)){
      inQuotes=false;
      cur=null;
      inSection=HEADING.test(line);
      if(inSection){
        if(outsideConclusion || ++sectionCount>1)return [];
      }else if(/^ {0,3}##\s/.test(line))outsideConclusion=!CONCLUSION.test(line);
      continue;
    }
    if(!inSection)continue;
    const title=line.match(TITLE);
    if(title){
      if(issues.length>=24)return [];
      inQuotes=false;
      cur={title:title[1].trim(),questions:[],anchors:[],claims:[]};issues.push(cur);continue;
    }
    if(/^\s*\d{1,2}[.)、]\s+\*\*/.test(line)){cur=null;continue;}
    if(!cur||line.length>2200){inQuotes=false;continue;}
    const f=line.match(FIELD);

    if(f)inQuotes=f[1]==="【原文发言】";
    else if(!inQuotes)continue;
    const v=clean(f ? f[2] : line.replace(/^\s*[-+*]\s+/,""));
    if(inQuotes && f && !v)continue;
    if(!safe(v)){inQuotes=false;continue;}
    if(inQuotes){
      const anchors=parseAnchors(v,byTime,aliasOwners);
      if(!anchors){inQuotes=false;continue;}
      for(const a of anchors)if(cur.anchors.length<12&&!cur.anchors.some(x=>x.key===a.key))cur.anchors.push(a);
    }else if(/^需/i.test(f[1])){
      if(v.length<=500)cur.questions.push(v);
    }else if(f[1]==="【待核业务事件】" && cur.claims.length<24)cur.claims.push(v);
  }
  const seen=new Map();
  for(const i of issues)seen.set(compact(i.title),(seen.get(compact(i.title))||0)+1);
  return issues.filter(i=>safe(i.title)&&seen.get(compact(i.title))===1&&i.questions.length===1&&i.anchors.length)
    .map(i=>({...i,question:i.questions[0],titleKey:compact(i.title)}));
}
function sharesPhrase(left,right,min=8){
  for(const a of left)for(const b of right){
    const shorter=a.length<=b.length?a:b,longer=a.length<=b.length?b:a;
    if(shorter.length<min)continue;
    if(longer.includes(shorter))return true;
    for(let i=0;i<=shorter.length-min;i++)if(longer.includes(shorter.slice(i,i+min)))return true;
  }
  return false;
}
export function matchingAiIssue(row,issues){
  if(row.type==="question"&&row.kind!=="business")return null;
  const txt=semantic(row.content);
  const textTimes=[...String(row.timepoint||"").matchAll(TIME)];
  const explicit=textTimes.length?textTimes:[...String(row.content||"").slice(0,2400).matchAll(TIME)];
  const cited=new Set(explicit.map(t=>sec(t[0])));
  const rowSpeaker=compact(row.speaker);
  const hit=issues.filter(i=>{
    if(explicit.length){
      const same=i.anchors.filter(a=>cited.has(a.seconds) &&
        (!rowSpeaker || (a.aliases?.includes(rowSpeaker) ?? compact(a.speaker)===rowSpeaker)));
      if(!same.length)return false;

      return same.some(a=>sharesPhrase(txt,semantic(a.quote))) ||
        (row.type==="question" && sharesPhrase(txt,semantic([i.question,...i.claims].join("；"))));
    }

    if(row.type!=="question")return false;
    return sharesPhrase(txt,semantic(i.question),12);
  });
  return hit.length===1?hit[0]:null;
}
