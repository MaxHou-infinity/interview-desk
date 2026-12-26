import {speakerMatch} from "./speaker-match.js";
import {normalizeClock,timecodeSeconds,timepointLabels} from "../public/js/timecode.js";

function iso(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day
    ? d.toISOString().slice(0, 10) : null;
}

export function actionDue(content, sessionDate) {
  const base = String(sessionDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!base || !iso(+base[1], +base[2], +base[3])) return null;
  const text = normalizeClock(String(content)).replace(/(\d{4}-\d{2}-\d{2})\s+(?=\d{1,2}:)/g, "$1T").replace(/[\s*`_]/g, "");
  const field = text.match(/(?:截止日期|截止时间|截止[到至]?|期限|最迟|不晚于|请于)[：:]?(.*)$/);
  const lead = field ? field[1] : text.replace(/^(?:访谈人|我)[：:]?/, "");
  const rel = lead.match(/^(今天|今日|当天|当日|明天|明日|后天)/);
  let relative;
  if (rel) {
    const offset = /明/.test(rel[1]) ? 1 : rel[1] === "后天" ? 2 : 0;
    relative = new Date(Date.UTC(+base[1], +base[2] - 1, +base[3] + offset)).toISOString().slice(0, 10);
  }
  const rest = rel ? lead.slice(rel[0].length).replace(/^[（(]/, "") : lead;
  const match = rest.match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]|^(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (!match && !relative) return null;
  const suffix = rest.slice(match?.[0].length || 0).replace(/^[）)]/, "");
  if (/^(?:至|到|或|[~—–-]|以后|之后|后|起|开始|以来|已|曾|收到|发生)/.test(suffix)) return null;
  if (!field && !rel && !/^(?:$|前|内|之前|截止|T?\d{1,2}:|上午|中午|下午|晚上|早上|\d{1,2}[点时]|复盘前|[：:])/.test(suffix)) return null;
  if (!match) return relative;
  const year = +(match[1] || match[4] || (relative || sessionDate).slice(0, 4));
  const date = iso(year, +(match[2] || match[5]), +(match[3] || match[6]));
  if (!date || (relative && date !== relative)) return null;

  return date >= sessionDate ? date : null;
}

const clean = text => String(text || "").normalize("NFKC").replace(/\s/g,"");

function attribution(segments){
  const labels=new Map();
  for(const s of segments)if(s.speaker)labels.set(clean(s.speaker),s);
  const owners=new Map();
  return (s,who)=>{
    if(!s?.speaker||!who)return false;
    if(!owners.has(who)){
      const possible=[...labels].filter(([,segment])=>speakerMatch(who,segment));
      owners.set(who,possible.length===1?possible[0][0]:null);
    }
    return owners.get(who)===clean(s.speaker);
  };
}
const conditional = /如果|假如|倘若|要是|若|视情况|除非|前提(?:条件|是|为|下)|待.{0,16}(?:确认|批准|核实)后|等.{0,16}(?:确认|批准|核实)后|考虑|试试看|不一定|我建议|仅建议|转述|听说|假设/;
const multiple = /[,;。!?]|(?:并且|并在|随后|另(?:外|行)?|同时|以及|还(?:要|会|需)|又(?:要|会|需)|(?:并|和|再|及)(?:将|把|向|找|发|给|提|交|问|做|核|补|提交|发送|检查|更新))/;

function parseTask(content) {
  let body=clean(content).replace(/[。!;.]+$/,"");
  const field=body.match(/^期限(\d{4}-\d\d-\d\d)(?:\(([^()]+)\))?:?/);
  if(field) body=body.slice(field[0].length);
  const who=body.match(/^([^,;。:]{1,30}?)(?:答应|承诺|共同约定)/);
  if(who) body=body.slice(who[0].length);
  const notes=[];

  const note=body.match(/\(((?:[^()]|\([^()]*\))*)\)$/);
  if(note) {
    body=body.slice(0,note.index);
    notes.push(...note[1].split(/[;,、]/).filter(Boolean));
  }
  body=body.replace(/^(?:要|会|负责|及时|尽快)+/,"");
  if(body.length<3 || multiple.test(body) || conditional.test(body) || /[()]/.test(body) ||
      /^(?:没|不|未|拒绝|否认|取消|撤回|暂缓|转告|请|试着)/.test(body)) return null;
  return {body,actor:who?.[1],day:field?.[1],clock:field?.[2],notes};
}

export function singleDeliverable(content) {
  return parseTask(content)?.body || null;
}

export function sameDeliverable(deliverable, clause) {
  if(!deliverable)return false;
  const c=clean(clause);
  if(c.includes(deliverable))return true;
  const parsed=transfer(deliverable);
  return Boolean(parsed && c.includes(parsed.item));
}

function transfer(text) {
  const reversed=text.match(/^(?:把|将)(.+?)(?:交给|提交给|发送给|发给|递给|提供给)([^,;。]{1,24})$/);
  if(reversed) return {item:reversed[1],recipient:reversed[2]};
  const forward=text.match(/^(?:(?:向|给)(.{1,24}?))?(?:提供|发送|提交|交付|递交|发给|交给|发|给)(?:给)?([你您我])?(.{2,})$/);
  if(!forward || (forward[1] && forward[2])) return null;
  return {item:forward[3],recipient:forward[1] || forward[2]};
}

function taskMatches(task,clause,matched,matchesName) {
  if(task.body===clause) return true;
  const wanted=transfer(task.body), actual=transfer(clause);
  if(!wanted || !actual || wanted.item!==actual.item) return false;
  if(!wanted.recipient || wanted.recipient===actual.recipient) return true;
  if (!/^[你您]$/.test(actual.recipient || "")) return false;

  return matched.some(s=>matchesName(s,wanted.recipient) && !matchesName(s,task.actor) &&
    clean(s.text).split(/[。;!?,]/).some(c=>!conditional.test(c) &&
      !/不|没|拒绝/.test(c) && c.endsWith("给我"+wanted.item)));
}

function excludes(s,item) {
  return clean(s.text).split(/[。;!,]/).some(c=>{
    const m=c.match(/^(?:我)?(?:不是|不含|不包括|不会|不|没有答应|没答应|拒绝)(?:交付|交给|交|发送给|提供|提交|发送|发给|发|给)?(?:你|您)?(.+)$/);
    return m?.[1]===item;
  });
}

function position(s) {
  const n=s.timecode==null?s.seconds:timecodeSeconds(s.timecode);
  return Number.isInteger(n) && n>=0 && (s.seconds==null || s.seconds===n)?n:null;
}

function supportedNotes(task,s,matched,matchesName) {
  const item=transfer(task.body)?.item;
  const plain=matched.every(r=>!Object.hasOwn(r,"speaker") && !Object.hasOwn(r,"timecode") && !Object.hasOwn(r,"seconds"));
  let referenced=false,cited=false;
  for(const part of task.notes) {
    const ref=part.match(/^(?:(?:原始|当场|重申|最终|末尾|再次|原文)?(?:答应|承诺|确认|复述|约定|重申|发言|时间码)?:?)?([\d:–—~-]+)(?:\(([^()]+)\))?$/);
    if(ref) {
      const labels=timepointLabels(ref[1]);
      if(!labels?.length)return false;
      referenced=true;
      for(const label of labels) {
        const at=timecodeSeconds(label);
        if(plain && !ref[2])continue;
        const cites=r=>position(r)===at && (!ref[2] || matchesName(r,ref[2]));
        if(!matched.some(cites))return false;
        if(cites(s))cited=true;
      }
      continue;
    }
    if(!item) return false;
    const limited=part.match(/^(?:只|仅)(?:交付|交|提交|发送|提供|发)(?:该|这)?(.+)$/);
    if(limited) {
      const summary=limited[1];
      if(summary===item) continue;

      const quantity=item.match(/^[零〇一二两三四五六七八九十百千万\d]+[\p{Script=Han}]/u)?.[0];
      if(!quantity || !summary.startsWith(quantity) || summary.length<quantity.length+2 || !item.endsWith(summary.slice(-2))) return false;
      const modifier=summary.slice(quantity.length,-2);
      if(modifier && !item.slice(quantity.length,-2).includes(modifier)) return false;
      continue;
    }
    const excluded=part.match(/^(?:不含|不包括|不交付|不提供|不提交|不发送)(.+)$/);
    if(!excluded || excluded[1]===item || !excludes(s,excluded[1])) return false;
  }
  return !referenced || cited || plain;
}

const timing = /^(?:最迟|最晚|在|于|到)?((?:\d{4}年)?(?:[一二三四五六七八九十\d]{1,3}月)?[一二三四五六七八九十\d]{1,3}[日号]|\d{4}-\d\d-\d\d|今天|今日|当天|当日|明天|明日|后天)((?:(?:上午|中午|下午|晚上|早上|凌晨|傍晚)?(?:[零一二两三四五六七八九十\d]{1,3}(?:点|时)(?:半|[零一二三四五六七八九十\d]+分)?|\d{1,2}:\d\d))?(?:之前|以前|前|内)?),?/;
const dateNumbers=new Map();
for(let n=1;n<=31;n++){
  const digits="零一二三四五六七八九";
  const chinese=n<10?digits[n]:(n>=20?digits[Math.floor(n/10)]:"")+"十"+(n%10?digits[n%10]:"");
  for(const key of [String(n),String(n).padStart(2,"0"),chinese])dateNumbers.set(key,n);
}
function calendarDay(text,base) {
  if(!text || !base)return null;
  const exact=text.match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if(exact)return iso(+exact[1],+exact[2],+exact[3]);
  const offset=[/^(?:今天|今日|当天|当日)$/, /^明[天日]$/, /^后天$/].findIndex(r=>r.test(text));
  if(offset>=0){
    const day=Date.parse(base);
    return Number.isFinite(day)?new Date(day+offset*86400000).toISOString().slice(0,10):null;
  }
  const [,year,month,day]=text.match(/^(?:(\d{4})年)?(?:([^月]+)月)?([^月]+)[日号]$/) || [];
  return iso(+(year || base.slice(0,4)),dateNumbers.get(month || base.slice(5,7)),dateNumbers.get(day));
}

function directTask(sentence,task,matched,matchesName) {

  const tail=sentence.match(/,(?:但(?:是)?|不过)([^,]+)$/);
  if(tail){
    const refusal=refusalIn(tail[1],task);
    if(refusal?.words && transfer(refusal.words) && !concerns(task,refusal.words))sentence=sentence.slice(0,tail.index);
  }
  if(conditional.test(sentence) || /[?「」“”"]|^(?:我)?(?:曾经|已经)|(?:但|不过|除非).*(?:不|未|没|才|要先)/.test(sentence)) return false;
  const before=sentence.match(timing);
  let rest=sentence.slice(before?.[0].length || 0);
  const accepted=rest.match(/^(?:(?:好|行|没问题),?)?我(答应|承诺|保证|会|来|负责|将)?/);
  if(!accepted) return false;
  rest=rest.slice(accepted[0].length);
  const after=rest.match(timing);
  if(before && after) return false;
  const when=before||after;
  const clause=rest.slice(after?.[0].length || 0).split(",")[0].replace(/^(?:会|负责|尽快|及时)/,"");
  if(!accepted[1] && !when && !transfer(clause)) return false;
  return taskMatches(task,clause,matched,matchesName) && {day:when?.[1],clock:when?.[2]};
}

function concerns(task,words) {
  if(words===task.body)return true;
  const target=transfer(task.body);
  if(!target)return false;
  if(words===target.item || words==="交"+target.item)return true;
  const other=transfer(words);
  if(!other || other.item!==target.item)return false;
  const a=target.recipient,b=other.recipient;

  return !a || !b || a===b || /^[你您我]$/.test(a) || /^[你您我]$/.test(b);
}

function refusalIn(part,task) {
  let rest=part.replace(/^(?:更正|纠正|澄清|补充|但(?:是)?|不过|还有|另外):?/,"");
  let date=null;
  function readDate(){
    const when=rest.match(timing);
    if(when){date=when[1];rest=rest.slice(when[0].length);}
  }
  readDate();
  const topic=[task.body,transfer(task.body)?.item].find(x=>x && rest.startsWith(x));
  if(topic)rest=rest.slice(topic.length).replace(/^(?:这件事|的承诺)?,?/,"");
  rest=rest.replace(/^(?:我(?:这边)?|本人)?(?:刚才|之前|现在|明确|暂时|已经|其实|还是|也|再三)*(?:(?:承诺|答应|决定)(?=[不未没拒]))?/,"");
  readDate();
  if(/^(?:(?:撤回|撤销|取消|收回)(?:刚才|这个|这项|之前|上述|刚刚|前面)?的?(?:约定|承诺)|(?:这项|上述|刚才的)?(?:约定|承诺)(?:已经|已)?(?:作废|取消|撤回))(?:$|[,了])/.test(rest))
    return {withdrawn:true};
  const no=rest.match(/^(?:不再|不能|不会|无法|没法|不愿意?|不打算|没有|从未|未曾|拒绝|否认|未|没|不|撤回|撤销|收回|取消|作废)(?:了|再)?(?:答应|承诺|同意|接受|负责|保证|确认|是|含|包括)?/);
  if(!no)return null;
  rest=rest.slice(no[0].length).replace(/^(?:刚才|先前|之前)?(?:的|关于|对)?/,"");
  readDate();
  let words=rest.split(",")[0].replace(/^(?:会|再|按期|按时|准时|提前|负责)/,"")
    .replace(/(?:这件事|的承诺|的约定)?了?$/,"");
  if(topic && /^(?:提供|发送|提交|交付|递交|交|发)?$/.test(words))words=topic;
  if(!words && /(?:答应|承诺|保证)$/.test(no[0]))return {withdrawn:true};
  return {words,date};
}

function deniesDelivery(task,s,base) {
  const text=clean(String(s.text||"").replace(/\r?\n/g,"。"));
  for(const sentence of text.split(/[。;!?]/)){
    const clauses=sentence.split(",");
    for(let i=0;i<clauses.length;i++){

      const refusal=refusalIn(clauses[i]+(clauses[i+1]?","+clauses[i+1]:""),task);
      if(!refusal)continue;
      if(refusal.withdrawn)return true;
      if(!concerns(task,refusal.words))continue;
      const otherDay=calendarDay(refusal.date,base);

      if(otherDay && task.day && otherDay!==task.day &&
         !/(?:撤回|取消|撤销|收回|作废|更正|改期|说错)/.test(text))continue;
      return true;
    }
  }
  return false;
}

function supported(task,matched,owners,due,base,segments) {
  if(!task || !owners.length) return false;
  const matchesName=attribution(segments);

  const plain=due && base && segments.every(s=>!Object.hasOwn(s,"speaker"));
  return owners.every(owner=>{
    const mine=s=>plain || matchesName(s,owner);
    const own=matched.filter(mine);
    if(new Set(own.map(s=>s.speaker)).size!==1) return false;

    const acceptance=own.find(s=>{
      const text=clean(s.text);
      if(/(?:转述|复述|引用).{0,12}(?:如下|原话|说法|内容)[。;:]/.test(text)) return false;
      return text.split(/[。;!]/).some(sentence=>{
        const claim=directTask(sentence,task,matched,matchesName);
        if(!claim || (due && calendarDay(claim.day,base)!==due) || (task.clock && claim.clock!==task.clock))return false;
        return supportedNotes(task,s,matched,matchesName);
      });
    });
    if(!acceptance)return false;
    const start=segments.findIndex(s=>s===acceptance ||
      (s.speaker===acceptance.speaker && s.timecode===acceptance.timecode &&
       s.seconds===acceptance.seconds && s.text===acceptance.text));
    if(start<0)return false;
    const acceptedAt=position(acceptance);
    const writtenDays=new Set();
    for(let i=0;i<segments.length;i++){
      const s=segments[i];
      if(!mine(s))continue;

      const at=position(s);
      if(i<start && at!==null && acceptedAt!==null && at<acceptedAt)continue;
      if(deniesDelivery(task,s,base))return false;
      for(const sentence of clean(s.text).split(/[。;!]/)){
        const claim=directTask(sentence,task,matched,matchesName);
        if(!claim?.day)continue;
        writtenDays.add(claim.day);
        if(due && calendarDay(claim.day,base)!==due)return false;
        if(task.clock && claim.clock && claim.clock!==task.clock)return false;
      }
    }
    return writtenDays.size<=1 || Boolean(due && [...writtenDays].every(day=>calendarDay(day,base)===due));
  });
}

export function supportsPromise(row,matched,segments=matched,sessionDate=null) {
  const task=parseTask(row.content);
  const owners=clean(row.owner).split("、").filter(Boolean);
  if(!task?.actor || (task.day && row.due!==undefined && task.day!==row.due)) return false;
  if(task.actor!==owners.join("与") && task.actor!==owners.join("和") && task.actor!==owners.join("、")) return false;
  return supported(task,matched,owners,sessionDate?task.day:null,sessionDate,segments);
}

export function scopedActionDue(content, sessionDate, matched = [], segments=matched) {
  const due=actionDue(content,sessionDate), task=parseTask(content);
  if(!due || !task?.actor) return null;
  return supported(task,matched,[task.actor],due,sessionDate,segments) ? due : null;
}

export function sourceDateDisagrees(header,date) {
  const m=String(header||"").match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  return Boolean(m&&date&&iso(+m[1],+m[2],+m[3])!==date);
}
