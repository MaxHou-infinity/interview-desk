import {timecodeSeconds} from "./timecode.js";

const TIME_SUFFIX = /\s([[【(（]?[0-9０-９]+(?:[:：][0-9０-９]+)+(?:[.．,，][0-9０-９]+)?[\]】)）]?[:：。．.，,、;；!?！？]?)$/;
function speakerLine(line) {
  const m = line.match(TIME_SUFFIX);
  if (!m?.index) return null;
  const head = line.slice(0, m.index);
  const label = head.trimEnd() || head[0];
  if (/[\r\u2028\u2029]/u.test(label)) return null;
  if(timecodeSeconds(m[1])===null && /[。！？：:；]/.test(label))return null;
  return { speakerRaw: label.trim(), timecode: m[1] };
}

function normalizeSpeaker(raw) {
  let s = String(raw || "").replace(/\s+/g, " ").trim();
  s = s.replace(/\s*用\s*.+?的设备\s*$/, "").trim();
  s = s.replace(/^@+/, "").trim();
  const spk = s.match(/^说话人\s*(\d+)\b/);
  if (spk) s = "说话人 " + spk[1];
  const aliases = new Set([s]);
  const m = s.match(/^(.+?)\s*[（(]\s*([^）)]+?)\s*[）)]\s*$/);
  if (m) {
    aliases.add(m[1].trim());
    for (const part of m[2].split(/[，,、/／\s]+/)) {
      const p = part.trim();
      if (p) aliases.add(p);
    }
  }
  return { speaker: s, aliases: [...aliases].filter(Boolean) };
}

function countChars(text) {
  return String(text || "").replace(/\s+/g, "").length;
}

function parseHeader(lines) {
  const header = { dateLine: null, duration: null, keywords: [], lines: [] };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (/^关键词\s*[:：]?\s*$/.test(l)) {
      const next = (lines[i + 1] || "").trim();
      if (next) header.keywords = next.split(/[、,，;；]/).map((k) => k.trim()).filter(Boolean);
      continue;
    }
    if (/^关键词\s*[:：]\s*(.+)$/.test(l)) {
      header.keywords = l.replace(/^关键词\s*[:：]\s*/, "").split(/[、,，;；]/).map((k) => k.trim()).filter(Boolean);
      continue;
    }
    if (/^文字记录\s*[:：]?\s*$/.test(l)) continue;
    header.lines.push(l);
    if (!header.dateLine && /\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/.test(l)) header.dateLine = l;
    if (!header.duration) {
      const pipe = l.split("|").pop().trim();
      const dm = pipe.match(/^(?:(\d+)\s*小时\s*)?(?:(\d+)\s*分钟\s*)?(?:(\d+)\s*秒)?$/);
      if (dm && (dm[1] || dm[2] || dm[3])) {
        const parts = [];
        if (dm[1] && Number(dm[1]) > 0) parts.push(dm[1] + " 小时");
        if (dm[2] && Number(dm[2]) > 0) parts.push(dm[2] + " 分钟");
        if (dm[3] && Number(dm[3]) > 0) parts.push(dm[3] + " 秒");
        header.duration = parts.join(" ");
      } else {
        const range = l.match(/(\d{1,2}):(\d{2})\s*[-–—~至]\s*(\d{1,2}):(\d{2})/);
        if (range) {
          const mins = (Number(range[3]) * 60 + Number(range[4])) - (Number(range[1]) * 60 + Number(range[2]));
          if (mins > 0) header.duration = mins >= 60 ? Math.floor(mins / 60) + " 小时 " + (mins % 60) + " 分钟" : mins + " 分钟";
        }
      }
    }
  }
  return header;
}

export function parseTranscript(text) {
  const lines = String(text || "").split(/\r?\n/);
  const warnings = [];
  const markerIdx = lines.findIndex((l) => /^\s*文字记录\s*[:：]?\s*$/.test(l));
  const firstSpeakerIdx = lines.findIndex((l) => speakerLine(l.trimEnd()));
  const headEnd = markerIdx >= 0 ? markerIdx : Math.min(firstSpeakerIdx >= 0 ? firstSpeakerIdx : lines.length, 14);
  const header = parseHeader(lines.slice(0, headEnd));
  const start = markerIdx >= 0 ? markerIdx + 1 : 0;
  const hasTimecoded = firstSpeakerIdx >= 0;

  const segments = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const body = cur.buf.join("\n").trim();
    if (body) {
      const norm = normalizeSpeaker(cur.speakerRaw);
      segments.push({
        index: segments.length,
        speakerRaw: cur.speakerRaw,
        speaker: norm.speaker,
        aliases: norm.aliases,
        timecode: cur.timecode,
        seconds: timecodeSeconds(cur.timecode),
        text: body,
        line: cur.line,
      });
    }
    cur = null;
  };

  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (!line.trim()) { flush(); continue; }
    if (/^\s*>/.test(line)) continue;
    const m = speakerLine(line);
    if (m) {
      flush();
      cur = { ...m, buf: [], line: i + 1 };
      continue;
    }
    if (cur) { cur.buf.push(line.trim()); continue; }

  }
  flush();

  if (!segments.length && !hasTimecoded) {

    for (let i=start;i<lines.length;i++) {
      const l=lines[i].trim();
      if(!l || /^>|^#{1,6}\s/.test(l))continue;
      const marks=[...l.matchAll(/(?:^|(?<=[。？！!?]))([\p{L}@][\p{L}\p{N}_·@.（）()\-]{0,23})[：:]/gu)]
        .filter(m=>!/^(?:https?|ftp|关键词|文字记录)$/i.test(m[1]))
        .filter(m=>!/\d$/.test(m[1])||!/^\d{2}(?!\d)/.test(l.slice(m.index+m[0].length)));
      const first=marks[0]?.index ?? l.length;
      const push=(raw,body)=>{
        if(!body)return;
        const {speaker,aliases}=normalizeSpeaker(raw);
        segments.push({index:segments.length,speakerRaw:raw,speaker,aliases,timecode:null,seconds:null,text:body,line:i+1});
      };
      if(first){
        const prefix=l.slice(0,first).trim();

        if(!segments.length||segments.at(-1).speaker)push("",prefix);
        else segments.at(-1).text+="\n"+prefix;
      }
      for(let k=0;k<marks.length;k++){
        const m=marks[k];
        const body=l.slice(m.index+m[0].length,marks[k+1]?.index).trim();
        push(m[1],body);
      }
    }
    if (segments.length) warnings.push(segments.some(s=>s.speaker) ? "缺少时间码，已按「名字：内容」分段" : "未找到说话人和时间码");
  }
  if (segments.some(s=>s.timecode&&s.seconds===null)) warnings.push("存在格式异常的时间码，已保留内容，不能据此定位发言。");
  if (!segments.length) {

    const body = lines.join("\n").trim();
    if (body) {
      segments.push({
        index: 0, speakerRaw: "", speaker: "", aliases: [], timecode: null, seconds: null, text: body, line: 1,
      });
      warnings.push("未识别到「说话人 + 时间码」行，已整篇作为一段解析");
    }
  }

  const bySpeaker = new Map();
  let totalChars = 0;
  for (const s of segments) {
    const chars = countChars(s.text);
    totalChars += chars;
    const key = s.speaker || "（未标注说话人）";
    if (!bySpeaker.has(key)) bySpeaker.set(key, { name: key, aliases: s.aliases, segments: 0, chars: 0 });
    const bag = bySpeaker.get(key);
    bag.segments += 1;
    bag.chars += chars;
  }
  const speakers = [...bySpeaker.values()]
    .map((sp) => ({ ...sp, share: totalChars ? Math.round((sp.chars / totalChars) * 10000) / 10000 : 0 }))
    .sort((a, b) => b.chars - a.chars);

  return { header, segments, speakers, totalChars, warnings };
}
