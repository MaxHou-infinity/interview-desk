import {parseTranscript} from "./transcriptParser.js";

export const sourceLimit=1_000_000, ruleLimit=80;
const occurrenceLimit=20000;
const err=(message,extra={})=>({ok:false,message,...extra});
const prohibited=/[\r\n\u0000-\u001f\u007f\u2028\u2029]/u;
const target=/^[\p{Script=Han}a-zA-Z][\p{Script=Han}a-zA-Z0-9_-]{0,23}$/u;
const compact=s=>s.normalize("NFKC").toLowerCase();
export function locations(text,term,limit=occurrenceLimit){
  const found=[];
  if(!term)return found;
  for(let pos=text.indexOf(term);pos!==-1;pos=text.indexOf(term,pos+1)){
    found.push(pos);
    if(found.length>limit)break;
  }
  return found;
}
export function labelHints(text){
  if(!text.trim() || text.length>sourceLimit)return [];
  const counts=new Map();
  for(const s of parseTranscript(text).segments){
    if(s.speakerRaw)counts.set(s.speakerRaw,(counts.get(s.speakerRaw)||0)+1);
  }
  return [...counts].map(([label,count])=>({label,count}));
}
function checkLayout(text,copy){
  const before=parseTranscript(text).segments,after=parseTranscript(copy).segments;
  const forward=new Map(),reverse=new Map(),labels=new Map(),aliases=new Set();
  if(before.length!==after.length)return err("替换改变了发言段数，请核对说话人格式和时间码。");
  for(const [i,a] of before.entries()){
    const b=after[i];
    if(a.line!==b.line || a.timecode!==b.timecode || !!a.speaker!==!!b.speaker)
      return err("替换改变了第 "+(i+1)+" 段的时间码或说话人格式，请调整规则。");
    if(!a.speakerRaw)continue;
    if(forward.has(a.speaker) && forward.get(a.speaker)!==b.speaker)
      return err("同一说话人被拆成不同标签，请核对第 "+(i+1)+" 段的代号。");
    if(reverse.has(b.speaker) && reverse.get(b.speaker)!==a.speaker)
      return err("两种说话人标签合并成同一代号，请核对第 "+(i+1)+" 段。");
    forward.set(a.speaker,b.speaker);
    reverse.set(b.speaker,a.speaker);
    labels.set(a.speakerRaw,b.speakerRaw);

    if(a.speakerRaw!==b.speakerRaw)
      for(const alias of a.aliases)if(alias!==a.speakerRaw)aliases.add(alias);
  }
  const remainingAliases=[...aliases].slice(0,ruleLimit).filter(alias=>copy.includes(alias));
  return {ok:true,labels:[...labels].map(([from,to])=>({from,to})),remainingAliases,aliasTruncated:aliases.size>ruleLimit};
}
export function reviewCopy(text,rules,{longest=false}={}){
  if(typeof text!=="string" || !text.trim())return err("请先放入一份文字稿。");
  if(text.length>sourceLimit)return err("单次最多 100 万个字符，请分段处理。");
  if(text.includes("\0") || text.includes("\uFFFD"))return err("检测到无法确认的字符，请用 UTF-8 文本重新打开。");
  if(!Array.isArray(rules)||!rules.length||rules.length>ruleLimit)return err("请填写 1 至 "+ruleLimit+" 组替换规则。");
  const original=new Map(),codes=new Map(),matches=[],counts=rules.map(()=>0);
  const normalized=compact(text);
  for(const [i,item] of rules.entries()){
    const {from,to}=item||{},n=i+1;
    if(typeof from!=="string" || !from.trim() || from!==from.trim() || from.length>150 || prohibited.test(from))
      return err("第 "+n+" 项原词需为 1 至 150 字的单行文字，首尾不留空格。");
    if(typeof to!=="string" || !target.test(to) || /^(?:说话人\d+|你|https?|ftp|关键词|文字记录)$/i.test(to) || /访谈人/i.test(to))
      return err("第 "+n+" 项请用独立代号。以中文或英文字母开头，可含数字、下划线或短横线，最多 24 字。");
    if(original.has(from))return err("第 "+original.get(from)+"、"+n+" 项原词重复，每个原词只保留一条规则。");
    const code=compact(to);
    if(codes.has(code))return err("第 "+codes.get(code)+"、"+n+" 项代号冲突，请使用不同代号。");
    if(normalized.includes(code))return err("第 "+n+" 项代号已在原稿出现，包括大小写或全半角变体。请换一个代号。");
    original.set(from,n);codes.set(code,n);
    const positions=locations(text,from,occurrenceLimit-matches.length);
    if(!positions.length)return err("第 "+n+" 项未命中。请检查大小写、空格和全半角，或移除该项。");
    if(positions.length+matches.length>occurrenceLimit)return err("命中超过 2 万处。请缩小范围或拆分文本。");
    for(const start of positions)matches.push({start,end:start+from.length,rule:i});
  }
  matches.sort((a,b)=>a.start-b.start || b.end-a.end);
  const selected=[],nested=[];
  let scan=0,line=1;
  for(const hit of matches){
    while(scan<hit.start){if(text.charCodeAt(scan)===10)line++;scan++;}
    hit.line=line;
    const prev=selected.at(-1);
    if(!prev||hit.start>=prev.end){selected.push(hit);continue;}
    if(hit.end>prev.end)
      return err("第 "+line+" 行的规则 "+(prev.rule+1)+(prev.rule===hit.rule?" 自身":" 和 "+(hit.rule+1))+" 部分重叠，无法确定边界。请改用完整词。");
    nested.push({line,rule:hit.rule,inside:prev.rule});
  }
  if(nested.length && !longest){
    const n=nested[0];
    return err("有 "+nested.length+" 处包含关系。第 "+n.line+" 行规则 "+(n.inside+1)+" 包含规则 "+(n.rule+1)+"。可修改规则，或确认只替换完整长词。",{nested});
  }
  let cursor=0,output="";
  const changes=[];
  for(const hit of selected){
    const gap=text.slice(cursor,hit.start);
    output+=gap;
    const start=output.length;
    output+=rules[hit.rule].to;
    changes.push({...hit,afterStart:start,afterEnd:output.length});
    cursor=hit.end;
    counts[hit.rule]++;
  }
  output+=text.slice(cursor);
  const normalizedOutput=compact(output);
  for(const [i,{from,to}] of rules.entries()){
    if(output.includes(from))return err("副本还含第 "+(i+1)+" 项原词，可能由替换后相邻文字拼成。请调整代号。");
    if(locations(normalizedOutput,compact(to)).length!==counts[i])
      return err("第 "+(i+1)+" 项代号与其他替换结果重叠或重合，请换用更独立的代号。");
  }
  const check=checkLayout(text,output);
  if(!check.ok)return check;
  return {...check,output,counts,changes,nested};
}
