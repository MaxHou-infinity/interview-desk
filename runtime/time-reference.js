import {normalizeClock,parseTimepoints} from "../public/js/timecode.js";
import {speakerSupportIssue} from "./source-policy.js";

const token=/(?<!\d)(?<!\d:)\d+(?::\d+)+(?:\.\d+)?(?:\s*[–—~-]\s*\d+(?::\d+)+(?:\.\d+)?)?(?![\d:])/g;
const locator=/(?:录音|时间码|时间点|原文)\s*[：:]?$/;
const grouped=/[（(【\[；;]\s*(?:[\p{L}·]{1,16})?[\d:\s、,，;；/–—~.\-]*$/u;
const beforeClock=/(?:上午|下午|中午|凌晨|傍晚|晚上|早上|今晚|今天|明天|昨天|点钟|\d\s*[日号])$/;
const afterClock=/^(?:前|以后|之前|后|截止|下班|开会|到岗|左右|[ap]m\b)/i;

export function scanTimeReferences(text,starts=null){
  const source=normalizeClock(String(text||""));
  const marked=[],bare=[];
  let end=-1;
  for(const m of source.matchAll(token)){
    const label=m[0].replace(/\s+/g,"");
    const before=source.slice(0,m.index).trimEnd();
    const rest=source.slice(m.index+m[0].length);
    if(beforeClock.test(before)||afterClock.test(rest.trimStart()))continue;
    const explicit=locator.test(before) || grouped.test(before) ||
      /^[\s、，,;；/]+\d+:\d/.test(rest) ||
      (end>=0 && /^[\s、，,;；/]+$/.test(source.slice(end,m.index)));
    const parsed=parseTimepoints(label);

    if(!parsed && !explicit)continue;
    if(explicit||starts?.has(parsed?.[0])){
      marked.push(label);
      end=m.index+m[0].length;
    }else if(parsed)bare.push(label);
  }
  const labels=[...new Set(marked.length||starts?.size?marked:bare)];
  const refs=labels.filter(x=>parseTimepoints(x)!==null);
  return {labels,refs,invalid:refs.length!==labels.length};
}

export function storedTimepoint(text,starts){
  return scanTimeReferences(text,starts).labels.join(" ") || null;
}

export function resolveReferences(table,row,segments=[],{starts,migration=false}={}){
  starts??=new Set(segments.map(s=>s.seconds).filter(Number.isFinite));
  const source=scanTimeReferences(row.content,starts);
  const field=parseTimepoints(row.timepoint);
  const body=parseTimepoints(source.labels.join(" "));
  const explicit=Boolean(String(row.timepoint??'').trim()||source.labels.length);
  const seconds=new Set([...(field||[]),...(body||[])]);
  let issue=null;
  if(!field||!body)issue="时间码格式有误，请核对所有引用。";
  else if(field.length&&body.length&&
    (new Set(field).size!==seconds.size||new Set(body).size!==seconds.size))
    issue="条目时间码和正文引用不一致，请逐一核对原文。";
  else if([...seconds].some(t=>!starts.has(t)))
    issue="时间码未命中原文发言，请先修正时间码。";
  if(migration&&!issue&&seconds.size){

    const collision=segments.some(s=>s.seconds===null && /^\d{1,2}:\d\d(?::\d\d)?$/.test(s.timecode) &&
      seconds.has(s.timecode.split(":").reduce((n,x)=>n*60+Number(x),0)));
    if(collision)issue="旧版异常时间可能与其他发言重合，请重新核对原文。";
  }
  const matched=!issue&&seconds.size?segments.filter(s=>seconds.has(s.seconds)):[];
  return {matched,seconds,explicit,issue,invalid:!!issue,segments};
}

export function reviewReferenceIssue(table,row,resolved,match){
  if(resolved.issue)return resolved.issue;
  if(table==="actions")return null;
  return speakerSupportIssue(row,resolved.matched,match,resolved.segments);
}
