import { createHash } from "node:crypto";
import { sourceKey, uncertainty, reportOnly } from "./source-policy.js";
import {parseTimepoints} from "../public/js/timecode.js";

export function recordText(value) {
  return String(value ?? "").normalize("NFKC").trim()
    .replace(/^(?:\*\*)?(?:事实|判断|观察)(?:\*\*)?\s*:\s*/, "")
    .replace(/〔(?:依据|参考)\s*(?:[fj]:[a-z0-9_-]+[、, ]*)+〕/gi,"")
    .replace(/\(([^()]*)\)(?=[。.]?$)/u,(all,inside)=>parseTimepoints(inside)?.length?"":all)
    .replace(/\s+/g," ").trim().replace(/[。.]$/,"").trim();
}
const digest = s => createHash("sha256").update(s).digest("hex");
const kinds = new Set(["ledger","policy","signed"]);
const indirect = /转发|截图|截屏|录音|语音|转述|纪要摘录|传抄|聊天|访谈|口述|复述|群消息|转写/;
const disputed = /直觉|闲聊|拍脑袋|私下转述|纯粹.{0,8}猜|尚未确定|尚未定|询问.{0,3}能否|问.{0,5}能否|未经查证|[?？]|是否|有无|提问|猜测|推测|假设|收回|尚未决定|还没决定|不作评价|没打听|没找.{0,12}核对|瞎蒙|依我看|据称|据悉|揣测|动机|传言|怀疑|据.+说|个人认为|只是想法|看来会|没决定|没定下来|有可能/;
export function eventIssue(row) {
  const text=recordText(row.content).replace(/[\s*_\u200b-\u200d]/g,"");

  const reply=text.replace(/^(?:针对|回应)访谈人[^。]*?,/,"");
  if (/(?:提议|建议|询问|请问|能否|是不是|转述|转引|听人讲|私下说|据.{1,16}透露)|(?:本条|该条|上述|此项|以上|前述|原文|上文).{0,16}(?:不实|有误|已撤销|作废|无效|不属实|仅供讨论|不生效)|(?:草案|草稿|拟议|假如|倘若|纯属个人)/.test(reply))
    return "提议、转述或已失效的内容只能核对发言。请查验当前生效的原件。";
  if (!text || row.report_only || reportOnly(text) || uncertainty(text) || disputed.test(text) || /据传|听人|听到.{0,10}说|有人说|道听途说|只是猜|问道|询问.{0,20}(?:吗|是不是|对吧)|没有核对|未核对|纯属推断/.test(text))
    return "提问、推测、待定或转述不能确认为事件。请单独记录原件能证明的内容。";
  return null;
}

function normalized(value) {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/g," ") : "";
}
function mentions(excerpt,subject,limit=100) {

  if (!subject || subject.length>limit || !/[\p{L}\p{N}]/u.test(subject)) return false;
  const part=c=>/[A-Za-z0-9]/.test(c||"");
  for(let i=excerpt.indexOf(subject);i>=0;i=excerpt.indexOf(subject,i+1)){
    if (part(excerpt[i-1]) && part(subject[0])) continue;
    if (part(subject.at(-1)) && part(excerpt[i+subject.length])) continue;
    return true;
  }
  return false;
}

const finalLabel=/^(?:最终(?:结论|核对结果|确认(?:结果)?|有效记录)|(?:经)?复核(?:后)?(?:确认|结论|结果)|核实后确认|正式更正(?:为)?|更正(?:为|后(?:的)?(?:结论|记录|结果)?)?|修订后有效记录|现行有效记录)\s*:\s*/u;
const voided=/(?:作废|撤回|撤销|收回|取消|废止|失效|无效|不生效|不再有效|不属实|有误|误录|记错|错误|不实)/u;
const correction=/(?:更正|纠正|修正|修订|更新为|改(?:为|到|至)|应为|应是|实为|以[^,。;]{1,80}为准|(?:实际|正确|真实|其实)[^,。;]{0,32}(?:是|为|仅|只有|并非|:))/u;
const example=/(?:仅(?:供|作|为|用于)|只(?:供|作|是|用于)|纯属|(?:本条|该条|这条|本次|本页)(?:内容)?(?:是|为))(?:内部|参考|流程|业务|培训|教学|系统|操作){0,3}(?:演练|示例|示范|模拟|测试|练习|样例|举例|假定|虚构|讨论|培训|参考)|(?:^|[。;])(?:演练|示例|虚构|模拟|测试)(?:用例|样例|数据|记录|场景|材料|案例)?[:。;]|不(?:可|能|应|得)(?:用于|作为|当作|视为)(?:业务|正式|实际|真实|已核实)?(?:原件|凭证|依据|证明|事实|结论|记录)/u;
const compact=text=>text.replace(/[\s\p{Cf}*_\x60]/gu,"");
const units=text=>text.split(/[。;!]|(?<!\d)\.(?!\d)/u).map(s=>s.trim()).filter(Boolean);
const contextError=message=>({ok:false,error:"local_only",message});
const opposite="原件中还有相反记载，或主体、数量、日期不一致。请核对当前生效的完整结论，没有定论时只核对发言。";
const retired="原件有作废、撤回或更正说明。请查验现行有效原件，完整摘录更正后的结论。";

const when=/(?:\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}|\d{1,2}[月/]\d{1,2})[日号]?|(?:[零〇一二三四五六七八九十]{4}年)?[一二三四五六七八九十]{1,3}月[初一二三四五六七八九十]{1,3}[日号]|(?:上|本|下)?(?:星期|周)[一二三四五六日天]|[昨今明]天|[昨今明次]日|\d{1,2}:\d\d(?::\d\d)?/gu;
const amount=/(?<![a-zA-Z0-9])(?:[-+]?\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万亿]+)(?:%|公斤|小时|分钟|[份台笔人件单吨元包批套箱次个名张项辆组条家支只天页米枚本万])/gu;
const negative=/(?:尚未|并未|从未|未曾|未能|并没有|没有|并无|并非|不是|并不|否认|未|没|不|无)/gu;
function frame(raw){

  const value=raw.replace(/^(?:最终(?:结论|确认)|(?:经)?(?:复核|核对|核实)(?:结果|结论)?|结论|说明|情况|原记录|状态|实际|备注|原文|实际情况):/,"")
    .replace(/^(?:本次|实际|其实|最终|经(?:核对|复核|核实|查)|确实|事实上|确认)/,"")
    .replace(/^(.{1,32})的(并非|不是|是)(.{1,80})$/,(_,action,copula,who)=>who+(copula==="是"?"":copula)+action);
  const dates=value.match(when)||[];
  const daily=dates.length===1&&value.startsWith(dates[0]);
  const undated=value.replace(when,"\0").replace(/(?:截至|截止|在|于)?\0/g,"");
  const implicit=undated.match(/^(?:(?:该|此|这(?:一)?|本)(?:单|批次?|项|件|货物|货|样品|产品|笔)|它|其)?(?=并未|尚未|并没有|没有|并无|未|没|已|不|并非|仅|只)/)?.[0];
  const event=implicit===undefined?undated:undated.slice(implicit.length);
  const numbers=event.match(amount)||[];
  const polarity=(event.match(negative)||[]).length;
  const body=event.replace(amount,"").replace(negative,"")
    .replace(/(?:已经|已|实际|最终|仅有|只有|仅|只|共计|合计|一共|共|全部|均|都|曾经|曾|被|如期|了$)/gu,"");
  const predicate=implicit===undefined?"":body;
  return {body,polarity,predicate,numbers:numbers.join("|"),date:dates.join("|"),daily};
}
function conflict(a,b){
  if(!a.body||!b.body)return false;
  if(a.daily&&b.daily&&a.date!==b.date)return false;
  if(a.body!==b.body&&!(b.predicate&&a.body.endsWith(b.predicate))&&!(a.predicate&&b.body.endsWith(a.predicate)))return false;
  return a.polarity!==b.polarity||!!(a.numbers&&b.numbers&&a.numbers!==b.numbers)||!!(a.date&&b.date&&a.date!==b.date);
}
function invalidates(part,subject,claim,embedded=false){
  const match=voided.exec(part)||(embedded&&correction.exec(part));
  if(!match)return false;

  const scope=part.slice(0,match.index).split(":").at(-1)
    .replace(/(?:已经|被|均|都|已|现|正式|全部|予以|决定|宣布|确认|标记为|状态为)+$/u,"");

  if(!scope||mentions(claim,scope)||mentions(scope,subject)&&(!embedded||mentions(claim,subject)))return true;
  return /^(?:本|这|该|原|此|上(?:述|文|一)|前(?:述|项|文)|以上|全部|整份|对应|相关|现将|经核对|经查)/.test(scope)||
    /^(?:单据?|记录|通知|附件|说明|文件|事实|凭证|订单|原件|出货单|发货单|申请|内容|结果|决定|结论|材料|数据|有效性|状态|台账)$/.test(scope);
}

const statusField=/^(?:(?:本|此|该)?(?:审批|审核|复核|核验|核实|核对|签批|生效|有效性|发布|流程|单据|单证|凭证|文件|原件|文书|文档|通知|记录|材料|台账|公文))?(?:状态|结果|结论)(?:为|是)?[:=]?/u;
const currentDocument=/^(?:(?:本|此|该|整份)?(?:原件|文件|单据|凭证|台账|公文|文书|通知|材料|决定)|(?:本项|本次|事项)?(?:审批|审核))(?:状态)?(?:为|是)?[:=]?/u;
const invalidStatus=/^(?:现|已经|已|被|予以|正式|仍|暂|尚){0,3}(?:作废|撤销|撤回|撤消|废止|失效|无效|取消|驳回|否决|退回|不予批准|不再有效|未获批准|(?:不|未)(?:审批|审核)?(?:生效|通过|批准)|(?:未|待)(?:核|核验|核实|确认|复核|审批|审核|生效|批准)|(?:审批|审核)中|草稿|预测|预判|不属实|不成立|与事实不符)$/u;
const disclaimer=/^(?:(?:以上|以下|上述|下述|本条|该条|本项|前述|全文)(?:内容|文字|结论|数据|记录|信息|说法|描述)?)?(?:仅为|只是|仅是|纯属|均为|仅供|为)?(?:风险)?(?:预测|预判|预估|推演)(?:数据|结果|内容|情景|场景|说明)?(?:如下)?(?::|$)/u;
const denial=/^(?:经(?:查证|查|核实|核对|复核):?)?(?:(?:本|该|此|上述|以上|前述)(?:项|条|说法|事实|信息|消息|内容|结论|记载|描述|陈述|事项)?(?:内容|结论)?:?)?(?:已确认|确认|并)?(?:与事实不符|与实际不符|不成立|不属实|未发生|没有发生|不实|为假)$/u;
function documentIssue(lines){
  for(const line of lines){

    const fields=line.replace(/[【】\[\]「」“”]/gu,"")
      .replace(/\s+(?=[\p{L}]{1,10}\s*[:=])/gu,"|");
    for(const part of fields.split(/[,()|]/u)){
      const text=compact(part).replace(/^(?:备注|说明|提示|特别声明|声明):/u,"");
      const prefix=text.match(statusField)?.[0]||text.match(currentDocument)?.[0];
      if(prefix&&invalidStatus.test(text.slice(prefix.length)))
        return "原件状态显示未获批准、尚待核实或已经失效。请查验其他有效记录，或仅核对发言。";
      if(denial.test(text))return opposite;
      if(disclaimer.test(text))return "原件明确标注为预测，不能作为事件。请另行核对实际发生的情况。";
    }
  }
  return null;
}
function revokedDocument(lines,source,originId){

  const labels=[source,originId].map(x=>compact(normalized(x)).toLowerCase()).filter(Boolean);
  return lines.some(s=>{
    if(!/(?:作废|撤回|撤销|取消|废止|失效|无效|不生效|不再有效)/.test(s))return false;
    if(/(?:整份|整张|(?:本|该|此)(?:原件|文件|凭证|台账|记录)|全文|全部内容).{0,12}(?:作废|撤回|撤销|失效|无效|不生效)/.test(s))return true;
    return labels.some(label=>mentions(s.toLowerCase(),label,120));
  });
}
function contextIssue(context,quoted,subject,source,originId){
  const lines=units(context);
  const claim=compact(quoted),who=compact(subject);

  const finals=lines.map(s=>s.match(finalLabel)?.[0]||"");
  const chosen=lines.findIndex((s,i)=>finals[i]&&(s===quoted||s.slice(finals[i].length)===quoted));
  if(context!==quoted&&context.replace(/[。.]$/,"")!==quoted&&!lines.includes(quoted)&&chosen<0)
    return {ok:false,error:"claim_contract_required",message:"请摘录原件中的完整句子，保留主语、条件和否定。"};
  const all=compact(context);
  if(example.test(all))return contextError("原件标明仅供演练、示例或参考。请查验真实业务记录，或只核对发言。");
  const statusIssue=documentIssue(lines);
  if(statusIssue)return contextError(statusIssue);
  if(voided.test(all)&&revokedDocument(lines.map(compact),source,originId))return contextError(retired);
  const final=chosen>=0;

  if(finals.some((label,i)=>label&&(!final||lines[i].slice(label.length)!==lines[chosen].slice(finals[chosen].length))))
    return contextError(opposite);
  const relevant=final?lines.filter((s,i)=>i>=chosen||!invalidates(compact(s),who,claim)).join("。"):context;
  if(eventIssue({content:relevant})||/只是.{0,12}(?:想法|直觉|提议)|不能当.{0,8}(?:通知|政策|结论)|同一.{0,8}(?:闲聊)/.test(relevant))
    return contextError("原件上下文有推测、转述或待定，不能作为事件。");
  const body=final?quoted.replace(finalLabel,""):quoted;
  const clauses=s=>s.split(/[,()]|但是?|然而|不过(?=并未|尚未|没有|已|未)/u).filter(Boolean);
  const assertions=[...new Set(units(body).flatMap(s=>clauses(compact(s))))];
  if(assertions.length===1&&lines.length===1)return null;
  const claims=assertions.map(frame);
  const visited=new Set();
  for(let i=0;i<lines.length;i++){
    const text=compact(lines[i].slice(finals[i].length));
    if(final&&i<chosen&&!finals[i])continue;
    for(const part of clauses(text)){
      if(visited.has(part))continue;
      visited.add(part);
      const exact=assertions.includes(part);
      const heading=exact&&part===assertions[0]&&/^(?:更正|修订)(?:记录|说明)$/.test(part);
      if(exact&&assertions.length===1)continue;
      if(!exact&&(invalidates(part,who,claim)||correction.test(part)))return contextError(retired);
      if(exact&&!heading&&(voided.test(part)||correction.test(part))&&
          invalidates(part,who,assertions.filter(s=>s!==part).join("。"),true))return contextError(retired);
      const candidate=frame(part);
      if(claims.some(c=>conflict(c,candidate)))return contextError(opposite);
    }
  }
  return null;
}

function claimProof(row, source, record) {
  const subject=normalized(record?.subject);
  const context=normalized(record?.sourceContext);
  const originId=normalized(record?.originId);
  const independence=record?.independence || "unknown";
  const independenceNote=normalized(record?.independenceNote);
  const excerpt=normalized(record?.excerpt);
  const quoted=excerpt.replace(/[。.]$/,"");
  if (record?.assertionKind !== "event" || !mentions(excerpt,subject) || !context.includes(subject)
      || !originId || originId.length>120 || !sourceKey(originId)
      || !context || context.length>8000
      || !["unknown","independent"].includes(independence)
      || independenceNote.length>500 || (independence==="independent" && independenceNote.length<8))
    return {ok:false,error:"claim_contract_required",message:"请明确原件证明的主体、完整上下文、原始来源编号与独立性；核对发言或未定事项不得确认为事件。"};
  const issue=contextIssue(context,quoted,subject,source,originId);
  if(issue)return issue;
  const replay=/(?:截图|截屏|转发|转述|改写自|转引).{0,80}(?:语音|同一|来源)|(?:来自|改写自).{0,80}(?:语音|同一)/.test(excerpt);
  return {subject,context,originId,independence:replay && sourceKey(originId)===sourceKey(source) ? "unknown" : independence,independenceNote:replay && sourceKey(originId)===sourceKey(source) ? "" : independenceNote,assertionKind:"event"};
}

function checkedProof(row, source, record) {
  const issue=eventIssue(row);
  if (issue) return {ok:false,error:"local_only",message:issue};
  const issuer=typeof record?.issuer==="string" ? record.issuer.normalize("NFKC").trim() : "";
  if (!sourceKey(source) || !kinds.has(record?.kind) || record?.checked!==true ||
      !/^[\p{L}][\p{L}\p{N}· -]{1,59}$/u.test(issuer) || uncertainty(issuer) ||
      indirect.test(issuer+source.normalize("NFKC").replace(/\s/g,"")) ||
      typeof record.excerpt!=="string" || record.excerpt.length>4000)
    return {ok:false,error:"source_required",message:"请核对原始台账、正式文件或签署记录，登记出具方和原件编号并摘录原文。转发件不能作为独立原件。"};

  const excerpt=record.excerpt.normalize("NFKC").trim().replace(/\s+/g," ").replace(/[。.]$/,"").trim();
  if (!excerpt || excerpt!==recordText(row.content))
    return {ok:false,error:"record_mismatch",message:"原件摘录和条目不一致。请完整保留主体、范围、日期和否定词，或只核对发言。"};
  return claimProof(row,source,record);
}

export function checkRecord(row, source, record) {
  const result=checkedProof(row,source,record);
  return result.ok===false ? result : null;
}

export function sealRecord(row,source,record) {
  const proof=claimProof(row,source,record);
  if (proof?.ok===false) throw new Error(proof.message);
  return sealed(row,source,record,proof,sourceKey(source));
}

function sealed(row,source,record,proof,key) {
  const issuer=record.issuer.normalize("NFKC").trim();
  const excerpt=normalized(record.excerpt);
  const payload={version:2,kind:record.kind,issuer,source:source.trim(),excerpt,...proof};
  const stamp=digest(JSON.stringify([row.id,row.session_id,row.content,row.speaker,row.timepoint,row.analysis_id,key,payload]));
  return JSON.stringify({...payload,stamp});
}

export function validRecord(row) {
  if (!row.event_record || !row.source_key) return false;
  try {
    const record=JSON.parse(row.event_record);
    if(record.version!==2 || row.source_key!==sourceKey(record.source))return false;

    const proof=checkedProof(row,record.source,{...record,sourceContext:record.context,checked:true});
    return proof.ok!==false && row.event_record===sealed(row,record.source,record,proof,row.source_key);
  } catch { return false; }
}

export function recordOrigin(row) {
  try { const r=JSON.parse(row.event_record); return r.version===2 ? sourceKey(r.originId) : null; } catch {return null;}
}
export function independentRecord(row) {

  if(!validRecord(row))return false;
  try {
    const r=JSON.parse(row.event_record);
    const note=normalized(r.independenceNote);

    return r.version===2 && r.independence==="independent" && note.length>=8 && !uncertainty(note)
      && !/(?:未|尚未|不能|无法|未能|不敢|难以).{0,8}(?:排除|确认|确定|核实|证明)|(?:同一|同一份|相同|同个).{0,8}(?:来源|原件|底稿|材料|记录|凭证)|(?:仅|只是).{0,10}(?:编号|转发|转交)/.test(note);
  } catch {return false;}
}

export function issuerKey(row) {
  if (!row.event_record) return null;
  try {
    const issuer=JSON.parse(row.event_record).issuer;
    return digest(issuer.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu,""));
  } catch { return null; }
}
