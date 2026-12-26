export const normalizeClock=text=>text.replace(/[０-９：～]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0));
const single=/^(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/;
export function timecodeSeconds(raw){
  const m=typeof raw==="string"&&normalizeClock(raw.trim()).match(single);
  if(!m)return null;
  return m[3]===undefined?Number(m[1])*60+Number(m[2]):Number(m[1])*3600+Number(m[2])*60+Number(m[3]);
}

export function timepointLabels(raw){
  if(raw==null)return [];
  if(typeof raw!=="string")return null;
  const clean=raw.trim();
  if(!clean)return [];
  const result=[];
  const joined=clean.replace(/\s+/g," ").replace(/ ?([–—~～-]) ?/g,"$1");
  for(const group of joined.split(/[ 、，,;；/]+/)){
    const parts=group.split(/[–—~～-]/);
    if(parts.length>2)return null;
    const start=timecodeSeconds(parts[0]);
    if(start===null)return null;
    result.push(parts[0]);
    if(parts.length===2){
      const end=timecodeSeconds(parts[1]);
      if(end===null||end<start)return null;
      result.push(parts[1]);
    }
  }
  return result;
}

export function parseTimepoints(raw){
  return timepointLabels(raw)?.map(timecodeSeconds)??null;
}

export function findTimecodes(text){
  return normalizeClock(String(text||"")).match(/(?<!\d)(?<!\d:)\d{1,3}:[0-5]\d(?::[0-5]\d)?(?![\d:])/g)||[];
}
