import { createHash } from "node:crypto";
import {speakerMatch} from "./speaker-match.js";
import {parseTimepoints} from "../public/js/timecode.js";

export function sourceKey(source) {
  const label=sourceLabel(source);
  return label ? createHash("sha256").update(label.toLowerCase().replace(/[\s\p{P}]/gu,"")).digest("hex") : null;
}

export function uncertainty(text) {
  const body = String(text || "").normalize("NFKC").replace(/[*_\x60\s]/g,"")
    .replace(/(?:以|用)未经核实的(?:传闻|消息)(?:或推断)?(?:发问|提问)|(?:减少|避免|不要)带着未经核实的(?:传闻|消息)(?:与假设)?(?:进场|进入面谈)|(?:多条)?传闻并存的|传闻(?:持续)?影响/g,"");
  if (/瞎蒙|瞎猜|没打听|依我看|没找.{0,12}(?:核对|核实|确认)|如果.{0,30}怎么办/.test(body)) return "尚未查证，仅限本场。";
  if (/(?:多方|多源|独立来源|多个独立渠道|交叉)(?:已|相互)?(?:证实|确认|印证|验证|佐证)/.test(body))
    return "来源编号无法证明彼此独立，请改写为各方实际陈述和核实范围。";
  if (/(?:尚未|还没(?:有)?|未曾?|不能|无法|有待|未经|待)(?:经)?(?:核实|证实|查证|确认真伪)|缺乏证据|(?:没有|暂无|毫无)证据|消息待证|寻思|琢磨着|估摸|八九不离十|十有八九|照这架势|看样子|没(?:有)?(?:问|查证|核实|核对)过?(?:财务|人事|本人|当事人|薪酬)|我看多半|感觉像|想必|猜的|说不准|说不定|搞不好|保不齐|怕是|估计|多半|八成(?:是|会|想|不)|按我(?:的)?感觉|感觉会|猜想|恐怕|大概率|听闻|传言|传闻|风传|群里传|群内传|小道消息|道听途说|未经确认|好像|猜测会|推测会|据我猜测|我感觉|没找.{1,8}问过|据说|听说|听人说|我猜|大概|也许|可能|或许|看起来像|纯属猜测|怀疑是|应该会|尚无依据|没有依据|没有核实|似乎|疑似|据传|据闻|我怀疑|推断为|未经证实|猜测[:：]|推测[:：]|假设[:：]/.test(body))
    return "含传闻、猜测或尚未查证的内容。保留原话，另行核实后只填写可确认的范围。";
  return null;
}

export function sourceLabel(value) {
  const s = typeof value==="string" ? value.normalize("NFKC").trim().replace(/\s+/g," ") : "";
  if (/[\p{Cf}\p{Cc}]/u.test(s)) return "";
  return s.replace(/[^\p{L}\p{N}]/gu,"").length>=4 && s.length<=120 && /\p{L}/u.test(s) && /\d{2}/.test(s) && !/^(?:我|本人|人工)?(?:已|已经)?(?:核实|确认|核对|复核|查证|审核|验证|查验)(?:过|完成|无误|属实)?[\d\p{P}\s]*$/u.test(s) && !uncertainty(s) ? s : "";
}

export function unsupportedAssertion(claim, evidence) {
  const topics = [/转岗|调岗|换岗|调去|调到.{0,6}岗位/, /辞呈|辞职|离职|离任|跳槽|找下家|离开公司/, /留任|续约/];
  const clauses = text=>text.normalize("NFKC").replace(/[ \t*_\u200b-\u200d]/g,"").split(/[，。！；,;\n]/).map(s=>s.replace(/[（(][^()（）]*\d:\d[^()（）]*[）)]/g,"").trim());
  const polarity = s=>/没有|没申请|没提|没说|没想|没打算|未|不想|不会|不准备|否认|无意|无.{0,4}打算|并不|不代表|不能|无法|暂不/.test(s) ? -1 : 1;

  const strong = [
    /(?:实际报损|超温|损失|报损|理赔金额).{0,10}(?:单|翻倍|倍|增加|下降)|(?:单|箱|全部).{0,12}(?:均已|已|全部|产生|都)?(?:报损|超温)/,
    /(?:接手|退出|不再接|接替).{0,5}夜线|夜线.{0,6}(?:停运|交接完成)/,
    /(?:因为|担心|否认|怕|影响).{0,8}竞聘|竞聘.{0,8}(?:才|导致)/,
    /(?:里程|每公里|报销).{0,16}(?:七毛|下调|砍|调低|降|减少|减半|0[.]7)/,
    /公司(?:没有|未制定|未规定).{0,10}(?:规定|权限|制度)/,
    /(?:津贴|补助|福利|工资|奖金|薪酬|补贴|报酬|提成).{0,18}(?:减半|一半|调整为|只发|减发|下调|降至|砍半|少发了|缩减|削减|涨了|打折|腰斩|五折|50%)/,
    /(?:全体|其他|另外|另[二两三四五六七八九十]|[两二三四五六七八九十\d]+[名个位人]).{0,16}(?:找工作|投简历|找下家|准备走|离职|跳槽|辞职|辞呈|不干了)/,
    /(?:替班|已.{0,8}接替|接替.{0,8}(?:值班|周|班次)|代班|已.{0,6}换班|接了.{0,8}班|接班|不再值|不带新(?:人|同事)|不再带新同事)/,
    /(?:否认|担心|怕|顾虑|因为|害怕).{0,14}(?:转正|晋升|考核|绩效)|(?:转正|晋升).{0,6}(?:顾虑|才不)/,
    /(?:[一二三四五六七八九十百千万\d]+台|均已|全部|全部已|全都|都已).{0,9}(?:返修|送修|损坏|报废|坏了)/,
    /(?:故障率|返修率|维修费用|维修成本|实际费用).{0,15}(?:百分之|翻|倍|%|％|达到|为零|元)/,
    /(?:多[个方]|分别|彼此|独立|[两二三四五六七八九十\d]+[份组个名位]).{0,10}(?:证实|互证|印证|佐证|一致确认)/,
    /(?:拒上|拒绝|不再|不上|不愿|取消|撤销).{0,8}(?:晚班|夜班|带新人)/,
    /(?:全体|所有|[两二三四五六七八九十\d]+[名个位]).{0,8}(?:一致|全都|都|均).{0,10}(?:决定|要求|想走|离开|离职|不想干)/,
    /(?:\d|[一二三四五六七八九十])+(?:名|个|人|笔|张).{0,10}(?:已|全|均|都).{0,5}(?:退票|退款)/,
    /(?:退款|退票).{0,7}(?:增加|上涨|翻|涨了|上升|达到|为).{0,8}(?:倍|%|％)/,
    /(?:交通费|车费|补助|津贴|补贴).{0,12}(?:停发|停了|会停|取消|砍了|停止)|(?:取消|停发|停止发放).{0,10}(?:交通费|车费|补助|津贴|补贴)/,
    /(?:一直|从来|从未|绝不|永远).{0,10}(?:离职|辞职|调岗|转岗)/,
    /(?:决定|已确定|不再).{0,10}带新人/,
  ];
  for (const clause of clauses(claim)) {
    if (!strong.some(p=>p.test(clause))) continue;
    if (evidence && /是否|是不是|有无|[?？]|不代表|并非|不是|不等于|不能(?:据此|用)|不构成/.test(clause)) continue;
    if (evidence && /^(\*{0,2}事实\*{0,2}[：:])?针对\s*访谈人\s*(?:转述|提到|追问|询问)/.test(clause) && /纠正|无法确认|只代表个人|没有给其发过/.test(claim)) continue;
    const assertion=clause.replace(/^(?:\*{0,2}(?:事实|判断|观察)\*{0,2}[：:])?/,"").replace(/[。！]$/,"");
    if (!clauses(evidence).some(x=>x===assertion && !uncertainty(x) && !/[?？]|未|没有|并非|否认|传达|转述|询问|猜/.test(x))) return true;
  }
  for (const topic of topics) {
    for (const s of clauses(claim).filter(s=>topic.test(s))) {
      if (/是否|有无|[?？]|猜测|揣测|询问|撤回|推断|不代表|不构成|不等于|不能|无法/.test(s)) continue;
      const lines = clauses(evidence).filter(x=>topic.test(x) && !/猜测|询问|是否|有无|撤回|没决定|未决定|不能推断|[?？]/.test(x));
      if (!lines.some(x=>!uncertainty(x) && polarity(x)===polarity(s)) || lines.some(x=>polarity(x)!==polarity(s))) return true;
      if (/(?:打算|意向|计划|决定|准备)/.test(s) && !lines.some(x=>/打算|意向|计划|决定|准备/.test(x))) return true;
      if (polarity(s)>0 && /肯定|一定|必然|确定会/.test(s) && !evidence.includes(s)) return true;
    }
  }
  return false;
}

export function statementKey(row) {
  const body = String(row.content || "").normalize("NFKC").replace(/[*_`]/g,"")
    .replace(/^\s*(?:事实|判断|观察)\s*:\s*/,"")
    .replace(/〔(?:依据|参考)[^〕]*〕/g,"")
    .replace(/\([^()]*\d{1,2}:\d\d[^()]*\)/g,m=>/[日号点]|上午|下午|截止|以前|之前|前|后/.test(m) ? m : "")
    .replace(/[\s。！.!]+/g,"");
  return JSON.stringify([row.speaker || "",body || row.id]);
}

export function reportOnly(text) {
  const body=String(text).normalize("NFKC").replace(/[\s*]/g,"");
  if (/尚未核实是否|没有核实是否|未经核实不应|没核实是否/.test(body)) return true;
  return /转述|转发|截图|截屏|语音|录音|同一来源/.test(body)
    && /估摸|猜测|传闻|尚未证实|没问过|未提供核实|未经核查|未.{0,6}核实|不能据此|没保存|未保存|(?:查证|核实|核对).{0,10}(?:出自|来自|源自)/.test(body);
}

export function speakerSupportIssue(row,matched,match=speakerMatch,segments=matched) {
  if(!row.speaker)return null;
  const own=matched.filter(s=>match(row.speaker,s));
  if(matched.length&&!own.length)return "发言定位与所选说话人不符，请核对姓名及原话。";
  const quote=plain(row.content);
  if(quote.length<3)return null;

  const carries=s=>String(s.text||"").includes(quote)||plain(s.text).includes(quote);
  if(!own.some(carries)&&segments.some(s=>carries(s)&&!match(row.speaker,s))&&
    (matched.length||!segments.some(s=>carries(s)&&match(row.speaker,s))))
    return "对应原句出自其他发言人。请更正说话人，不能借用同组的其他时间码。";

  if(!row.report_only&&own.some(s=>oppositeStatement(quote,s.text)))
    return "原话明确否定了该陈述。请核对说话人及完整原句，独立原件不能代替本人发言。";
  return null;
}

function oppositeStatement(quote,text){
  const negative=/(?:并没有|并未|尚未|从未|未曾|没有|并非|不是|不曾|未|没|不)/;
  if(negative.test(quote))return false;
  const claim=quote.replace(/已经|已/,"");
  if(claim.length<4)return false;
  return String(text).split(/[。！？!?；;\n]/).some(sentence=>{
    const line=plain(sentence);
    return negative.test(line)&&line.replace(negative,"")===claim;
  });
}

export function directSupportIssue(table,row,matched,match=speakerMatch) {
  if (table==="actions") {
    if ((row.owner && (uncertainty(row.owner) || unsupportedAssertion(row.owner,""))) ||
        (row.human_edited && unsupportedAssertion(row.content,matched.map(s=>s.text).join("\n"))))
      return "行动描述添加了原话不能支持的结论，请只保留实际约定。";
    return null;
  }
  if (row.speaker && (uncertainty(row.speaker) || unsupportedAssertion(row.speaker,"")))
    return "说话人栏只能填写姓名，请核对原始发言。";
  const matches=x=>match(row.speaker,x);
  const attribution=speakerSupportIssue(row,matched,match);
  if(attribution)return attribution;
  const own=row.speaker ? matched.filter(matches) : matched;

  const quoted=plain(row.content);
  if (!row.report_only && quoted.length>=4 && own.some(x=>{
    const speech=plain(x.text);
    const at=speech.indexOf(quoted);
    if (at<0) return false;
    const before=speech.slice(0,at).split(/[。;!?]/).at(-1);
    if (/(?:并非|没(?:有)?|并未|未曾|不曾|尚未|不是|否认|并不)(?:说过|说|已经|曾经)?$/.test(before)) return true;
    return /(?:直觉|猜测|推测|假设|转引|私下说|只是闲聊|仅供讨论|不能当通知)/.test(speech) ||
      (uncertainty(speech) && !completeStatement(row.content,x.text));
  })) return "原发言中有否定、猜想或转引限定。请保留完整语境，另用独立原件查证。";
  if (!row.report_only && own.length && own.every(x=>uncertainty(x.text)) && !/转发|截屏|截图|同一条语音/.test(row.content))
    return "对应原话只给出推测或未经核实的转述，请另行查证。";
  const evidence=own.filter(x=>!/^访谈人(?:$|[（( ])/i.test(x.speaker)).map(x=>x.text).join("\n");
  if (!row.report_only && row.text_edited && own.length && !supportsEditedStatement(row.content,own))
    return "改写内容须与对应发言中的完整原句一致，请保留条件、主体及否定词。";

  if (!row.report_only && !row.based_on && own.length && /已经|全部|集体|一致|决定|证实|确定|都已|实际|均已/.test(row.content)) {
    const terms=plain(row.content).replaceAll(row.speaker || "","").replace(/已经|全部|集体|一致|决定|证实|确定|都已|实际|均已|表示|说明|认为/g," ");
    const words=[...terms.matchAll(/(?=([\p{L}\d]{2}))/gu)].map(m=>m[1]);
    if (words.length && !own.some(x=>words.some(w=>x.text.includes(w))))
      return "原话与陈述缺少对应内容，不能仅凭时间码确认。请检查是否引用了其他发言。";
  }
  if (!row.report_only && /(?:集体|全体|全部|所有).{0,12}(?:搬迁|迁移|离开|关闭|停工|已完成)/.test(row.content) && !own.some(x=>completeStatement(row.content,x.text)))
    return "整体状态变化必须直接定位完整原话，不能由其他发言推断。";
  if (!row.report_only && unsupportedAssertion(row.content,evidence))
    return "原话无法支持该断言，请核对主体、否定、数量单位与适用范围。";
  return null;
}

function plain(text) {
  return String(text || "").normalize("NFKC")
    .replace(/\(([^()]*)\)/g,(all,inside)=>parseTimepoints(inside)?.length?"":all)
    .replace(/[*_\x60\s]/g,"")
    .replace(/^(?:事实|判断|观察):/,"")
    .replace(/〔(?:依据|参考)(?:[fj]:[0-9a-z_-]+[、,]?)+〕/gi,"")
    .replace(/[。！.!]+$/,"");
}
function completeStatement(text, original) {
  const body=plain(text);
  return !!body && [original,...original.split(/[。\n！]/)].some(line=>
    body===plain(line) && !uncertainty(line) && !/[？?]|是否|有无/.test(line));
}

function completedTransfer(claim,line) {
  const assertion=claim.match(/^([\p{L}\d]{2,24})(?:已经|已)([\p{L}]{2,4})$/u);
  if(!assertion||/[未没不否无猜若如假或想拟将]|可能|大概|听说|据说/.test(claim+line))return false;
  const [,object,action]=assertion;
  return ["我"+action+"了"+object,"我已经"+action+"了"+object,"我已"+action+"了"+object,
    "我已把"+object+action,"我已经把"+object+action,"我把"+object+action+"了"].includes(line);
}

export function supportsEditedStatement(text,own,{allowScopeNote=true}={}){
  if(own.some(x=>completeStatement(text,x.text)))return true;
  const claim=plain(text);
  if(!claim)return false;
  if(allowScopeNote&&scopeNote(text,own.filter(x=>!/^访谈人(?:$|[（( ])/i.test(x.speaker)).map(x=>x.text).join("\n")))return true;

  return own.some(s=>{
    if(uncertainty(s.text)||/[？?]/.test(s.text))return false;
    const spoken=plain(s.text);
    return claim.replace("已经","已")===spoken.replace("已经","已") || completedTransfer(claim,spoken);
  });
}

function scopeNote(text,evidence) {
  const topic=plain(text).match(/^(?:更正|修订)(?:记录|说明),仅保留([\p{Script=Han}]{2,8})(?:排期|时间|编号|范围)$/u)?.[1];
  return Boolean(topic && evidence.includes(topic));
}

function boundedDenial(text,evidence) {

  const lead=/^(?:本人(?:明确说明|自述|表示|说明)(?:目前|当时)?|自己|我)/;
  if (!lead.test(plain(text))) return false;
  const speech=plain(evidence).replace(/^(?:针对|回应)访谈人[^。]*?,/,"");
  const first=speech.match(/^(?:本人|自己|我)(?!们)(.+)$/) ||
    speech.match(/^[\p{L}·]{1,18}(?:明确表示|说明|自述|陈述)(?:本人|自己)(.+)$/u);
  if (!first) return false;
  const key=s=>{
    const m=s.match(/^(?:也)?(?:没(?:有)?|未)(申请|提出?|说过)(?:要)?(调岗|转岗|辞职|离职)$/);
    return m && m[1].replace("提出","提")+m[2];
  };
  const supported=new Set();
  for (const clause of first[1].split(/[,、;。]/)) {
    const k=key(clause.replace(/\(此为当时自述\)$/,""));
    if (!k) break;
    supported.add(k);
  }
  return plain(text).replace(lead,"").split(/[,、;]/).every(part=>supported.has(key(part)));
}

export function wrongPersonalSubject(row,evidence) {
  const personal=[row.title,row.claim,row.implication].filter(Boolean)
    .some(x=>/^(?:本人|自己|我)(?:自述|明确|表示|说明|没有|没|未)/.test(plain(x)));
  if (!personal) return false;
  return row.scope!=="person" || evidence.some(e=>{
    if (e.speaker!==row.subject_key) return true;
    const body=plain(e.content||"").replace(/^(?:针对|回应)访谈人[^。]*?,/,"");
    if (/^(?:本人|自己|我)(?!们)/.test(body)) return false;
    return e.proofSubject!==row.subject_key || !body.startsWith(row.subject_key) ||
      !/^(?:当时)?(?:明确表示|明确说明|说明|自述|陈述)(?:自己|本人)/.test(body.slice(row.subject_key.length));
  });
}

function countedClause(field,text) {
  const m=plain(field).match(/^([一二三四五六七八九\d]+)(单|台|件|人)中([一二三四五六七八九\d]+)\2(?:是|为)([^,;。]+)$/);
  if (!m) return false;
  const n=x=>/^\d+$/.test(x)?x:String("零一二三四五六七八九".indexOf(x));
  const [,total,unit,count,detail]=m;
  const scope=plain(text).match(/^(?:在)?[\p{L}]{0,12}(?:查看|抽查|核对|检查)的([一二三四五六七八九\d]+)(单|台|件|人)中,有?([一二三四五六七八九\d]+)\2(?:是|为)([^,;。]+)/u);
  return !!scope && unit===scope[2] && n(total)===n(scope[1]) && n(count)===n(scope[3]) &&
    detail.replace("没校准","未校准")===scope[4].replace("没校准","未校准") && !/并非|没有查看|未查看|更正|改为|有误|不实|取消|实际为/.test(text);
}

export function unsupportedInsight(row, evidence) {
  const fields=[row.title,row.claim,row.implication].filter(Boolean);
  const body=fields.join("。");
  if (uncertainty(body) || !evidence.length || evidence.some(text=>unsupportedAssertion(body,text))) return true;
  for (const field of fields) {
    if (evidence.every(text=>plain(field)===plain(text) || boundedDenial(field,text) || countedClause(field,text))) continue;

    const s=plain(field);

    if (/^(?:请|建议)?(?:逐项|继续|再次|先|另行)?(?:核对|核实|复核|核查|查证|跟进|追问|回访|比对|检查)?(?:本次|本人|当日|当时|当事人|原始|访谈|原话|交接|交付|约定|材料|信息|发言|陈述|自述|记录|范围|时间|期限|来源|口径|进度|编号|依据|状态|表述|适用|联系|边界|待核|复盘|回访|证据|原件|提醒|原文|反馈|模拟|资料|其他|审核|内容|事实|情况|确认|核实|核验|核查|复核|跟进|核对|备注|的)+$/.test(s)) continue;
    if (/^(?:请|建议)?(?:逐项|继续|再次|先|另行)?(?:核对|核实|复核|核查|查证|跟进|追问|回访|比对|检查)$/.test(s)) continue;
    if (/^(?:仅代表|仅记录|以)(?:当日|本次|本人|当时|受访者|的)*(?:自述|陈述|表述|反馈)(?:为限)?$/.test(s)) continue;
    return true;
  }
  return false;
}

export function materialKeys(row,query=false) {
  const body=String(row.content || "").normalize("NFKC").replace(/[\s*]/g,"");
  if (!/转发|截屏|截图|语音|同一段录音|转成文字|转写/.test(body)) return [];
  const keys=JSON.parse(row.source_segments || "[]").map(s=>"segment:"+s);
  const kind=/语音|录音/.test(body) ? "audio" : "message";
  const datePattern=/[一二三四五六七八九十\d]{1,3}月[一二三四五六七八九十\d]{1,3}[日号]/;
  const day=body.match(datePattern)?.[0];
  const bare=body.replace(datePattern,"").replace(/(?:原文|来自|源于|来自于|源自|改写自|当日|那天|同日|转自|下午|上午|晚上)/g," ");
  const sender=bare.match(/([\p{Script=Han}]{2,4})在([\p{Script=Han}]{1,12}群)(?:里|内|中)?(?:所)?发/u);
  const author=(sender?.[1] || bare.match(/([\p{Script=Han}]{2,4})发(?:的|出|布|送)/u)?.[1])?.slice(-2);
  const group=sender?.[2];
  if (!author) return keys;
  const number=s=>{
    if (/^\d+$/.test(s)) return Number(s);
    const [t,u]=s.split("十");
    const digit=x=>"零一二三四五六七八九".indexOf(x);
    return u===undefined ? digit(t) : (t ? digit(t) : 1)*10+digit(u);
  };
  const date=day?.slice(0,-1).split("月").map(number).join("-");
  const base=kind+":"+author+":";

  if (group && date) {
    keys.push(base+group+":"+date);
    if (!query) keys.push(base+"by-group:"+group,base+"by-day:"+date);
    else keys.push(base+"missing-day:"+group,base+"missing-group:"+date);
  } else if (group) {
    keys.push(base+"missing-day:"+group);
    if (query) keys.push(base+"by-group:"+group);
  } else if (date) {
    keys.push(base+"missing-group:"+date);
    if (query) keys.push(base+"by-day:"+date);
  }
  return keys;
}

export function originKeys(row,query=false) {
  const keys=["statement:"+statementKey(row),...materialKeys(row,query)];
  if (row.origin==="clarification") keys.push("clarified:"+statementKey({...row,speaker:null}));
  return keys;
}
