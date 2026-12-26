import {resolveReferences} from "./time-reference.js";

const DOCUMENT = /(?:手册|制度|规章|流程|文件|合同|协议|政策|指南|规范|清单|文档)/g;
const ABSENT = /^(?:里|中|上)?(?:并)?(?:没(?:有)?|未)(?:写|规定|明确|列出|注明|提及|记载|要求)/;
const SEARCH = /(?:没(?:有)?|未)(?:能)?(?:在[^。！？；，]{1,12})?(?:找到|查到|看到|看见|搜到)/;

export function sourceNotes(md, segments = []) {
  if (!md || !segments.length) return [];
  const notes = [];
  const text = md.replace(/[*_`]/g, "");
  const original = segments.map(x => x.text).join("\n");
  for (const m of text.matchAll(DOCUMENT)) {
    const noun = m[0];
    const verb = text.slice(m.index + noun.length).match(ABSENT)?.[0];
    if (!verb || original.includes(noun + verb) || notes.some(n => n.term === noun)) continue;
    for (const s of segments) {
      const sentence = s.text.split(/[。！？；]/).find(line => line.includes(noun) && SEARCH.test(line));
      if (!sentence) continue;
      notes.push({ term: noun, phrase: noun + verb, segment: s.index, timecode: s.timecode,
        message: "原文提到未找到相关内容，分析稿写成了“" + noun + verb + "”。请核对" + noun + "原件。" });
      break;
    }
  }

  const starts=new Set(segments.map(s=>s.seconds).filter(Number.isFinite));
  for (const line of text.split("\n")) {
    if(!/[:：点]/.test(line))continue;
    const times=resolveReferences(null,{content:line},segments,{starts});
    if (/后.{0,16}(?:收回|撤回|导致|促成)/.test(line) && !times.invalid && [...times.seconds].some((s,i,a)=>i&&s<a[i-1]))
      notes.push({phrase:line.trim(),message:"发言时间有倒序，请核对先后。后来的提醒不能解释此前的收回。"});
    const duration=line.match(/(?:上午|下午|晚上)?[一二三四五六七八九十\d]+点[一二三四五六七八九十\d]+分钟/);
    if (duration) notes.push({phrase:duration[0],message:"开始时刻与持续时长连写，请对照原话，分别记录开始时间和时长。"});
  }

  for (const [claim,cue,message] of [
    [/无[^，。；\n]{1,6}不(?:看|查|办|付|发|签)[^，。；（\n]{1,6}/,/没(?:有)?[^，。！？]{1,12}，也没(?:看|查|办|付|发|签)/,
      "原话分别说明两件事，没有明确说明前者是后者的条件。请保留并列表述。"],
    [/未先识别|未能意识到|没有意识到/,/权限|授权|隐私/,
      "可核查的是提问前是否确认过权限。请勿从提问顺序推断访谈者当时的想法。"],
  ]) {
    const phrase=text.match(claim)?.[0];
    const source=segments.find(s=>cue.test(s.text));
    if (phrase && source && !original.includes(phrase)) notes.push({
      phrase,message,segment:source.index,timecode:source.timecode,excerpt:source.speaker+"（"+source.timecode+"）「"+source.text+"」",
    });
  }

  for (const [claim, cue, message] of [
    [/(?:失真|虚假|错误)(?:统计|考核|数据|口径)|(?:统计|考核)口径(?:失真|错误)/, /(?:统计|口径|绩效|考核|规则|数据)[^。！？]{0,16}(?:要等|等待|等|尚未|待).{0,10}核实/, "统计口径存在争议。请先核对原始记录和认定规则。"],
    [/(?:参会人员|与会者|全组|大家)(?:均|都)/, /有人说|有人提到/, "原话仅提到有人这样说，无法代表全体参会者。"],
    [/(?:一线|团队|全组).{0,8}(?:未形成.{0,5}共识|存在信息盲区)/, /我[^。！？]{0,25}(?:手册|规定|说明|规则|条款|文件|制度)[^。！？]{0,10}(?:没找到|没查到|未找到|未查到)/, "个人未查到规定，尚不足以判断整个团队是否了解规则。"],
  ]) {
    const phrase = text.match(claim)?.[0];
    const source = segments.find(s => cue.test(s.text));
    if (phrase && source && !claim.test(original)) notes.push({
      phrase, message, segment: source.index, timecode: source.timecode,
      excerpt: source.speaker + "（" + source.timecode + "）「" + source.text + "」",
    });
  }
  for (const [pattern, message] of boundaryChecks) {
    const phrase = asserted(text,pattern);
    if (phrase && !original.includes(phrase)) notes.push({phrase,message});
  }
  const singular = s => s.replace(/^#{1,6} .+$/gm, "").replace(/其他|[他她]们|他[人方乡国处日者]|[吉排]他/g, "");
  const added = ["她", "他"].filter(p => singular(text).includes(p) && !singular(original).includes(p));
  if (added.length) notes.push({ message: "原文未使用单数代词“" + added.join("”或“") + "”，请勿据此推断性别。" });
  return notes;
}

function asserted(text,pattern) {
  for (const m of text.matchAll(new RegExp(pattern,"g"))) {
    if (!/(?:未(?:见|自述|提及|发生|发现)|没有|并无|不能推断|无证据)[^，。；！？\n]{0,10}$/.test(text.slice(0,m.index))) return m[0];
  }
}
const boundaryChecks = [
  [/单一断章截屏|单一截图来源/, "请追溯截屏之前的原始发言，区分转述载体和源头。"],
  [/直接推定|直接认定/, "请区分疑问句和结论，分别标明谁提问、谁实际核对了来源。"],
  [/直接打断|打断了对方|抢话/, "文字稿若没有重叠发言记录，只能核对先后顺序。"],
  [/直接原因|必然导致|导致[^，。；\n]{0,40}纠正|安全空间/, "前后相邻不能证明直接因果，请对照当事人的明确说明。"],
  [/而非怕|当场否定|予以否定/, "拒绝猜测或解释一种原因，不能推导出当事人否认其他动机。"],
  [/留任意向已明确|反感/, "请区分当时的自述、情绪和长期意愿。"],
];

export function unsupportedPhrase(content, original) {
  return boundaryChecks.find(([pattern])=>{
    const phrase = asserted(content,pattern);
    return phrase && !original.includes(phrase);
  })?.[1];
}
