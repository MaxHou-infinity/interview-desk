import { esc, highlight, timecodeToSeconds, pct } from "./core.js";

const SELF = ["访谈人", "访谈者", "你"];

export function isSelfSpeaker(seg) {
  if (!seg) return false;
  const label=String(seg.speaker||"").trim().toLowerCase();
  if(SELF.includes(label))return true;
  const m=label.match(/^(.+?)\s*[（(]\s*([^）)]*)\s*[）)]$/);
  if(!m)return false;
  const alias=m[2].trim();
  return SELF.includes(m[1].trim())||(alias.length<=12&&SELF.includes(alias.split(/[、，,;；/]/)[0].trim()));
}

export function renderTranscript(parsed, { query = "", allowClips = false, compact = false, activeIndex = -1 } = {}) {
  if (!parsed || !parsed.segments || !parsed.segments.length) {
    return `<div class="empty"><div class="empty-desc">没有可解析的文字稿</div></div>`;
  }
  const head = parsed.header && (parsed.header.dateLine || parsed.header.duration || (parsed.header.keywords || []).length)
    ? `<div class="row" style="margin-bottom:10px">
        ${parsed.header.dateLine ? `<span class="chip ghost">${esc(parsed.header.dateLine)}</span>` : ""}
        ${parsed.header.duration ? `<span class="chip ghost">时长 ${esc(parsed.header.duration)}</span>` : ""}
        ${(parsed.header.keywords || []).slice(0, 8).map((k) => `<span class="chip">${esc(k)}</span>`).join("")}
      </div>`
    : "";
  const segs = parsed.segments.map((s, i) => `
    <div class="tseg${isSelfSpeaker(s) ? " self" : ""}${i === activeIndex ? " active" : ""}" data-i="${i}" data-sec="${s.seconds ?? ""}" id="tseg-${i}">
      <span class="tseg-time" data-action="transcript:seek" data-sec="${s.seconds ?? ""}" title="点击复制时间码">${esc(s.timecode || "")}</span>
      <span class="tseg-speaker">${esc(s.speaker || "（未标注）")}</span>
      <div class="tseg-text">${highlight(s.text, query)}${allowClips && !compact && s.text ? `<button class="study-clip" type="button" data-action="study:clip" data-segment="${i}">摘到专题</button>`:""}</div>
    </div>`).join("");
  return `${head}<div class="transcript${compact ? " compact" : ""}">${segs}</div>`;
}

export function indexTranscriptStarts(segments) {
  const starts = new Map();
  let last = -1, unordered = false;
  for (const [i,s] of (segments || []).entries()) {
    const seconds = s?.seconds;
    if (!Number.isSafeInteger(seconds) || seconds < 0) continue;
    if (Object.hasOwn(s,"timecode") && timecodeToSeconds(s.timecode) !== seconds) continue;
    if (seconds < last) unordered = true;
    last = seconds;
    if (!starts.has(seconds)) starts.set(seconds, []);
    starts.get(seconds).push(i);
  }
  return {starts, unordered};
}

export function segmentIndexAt(segments, seconds) {
  if (!Number.isSafeInteger(seconds) || seconds < 0) return -1;
  const hits = indexTranscriptStarts(segments).starts.get(seconds);
  return hits?.length === 1 ? hits[0] : -1;
}

export function findSegmentByText(segments, text) {
  const clean = String(text || "").replace(/[\s，,。.；;：:！!？?「」『』“”"'（）()【】]/g, "");
  if (!clean || !segments || !segments.length) return { index: -1, snippet: "" };
  const cands = [];
  for (const off of [0, 8, 16, 28, 44, 64]) {
    const piece = clean.slice(off, off + 8);
    if (piece.length >= 4) cands.push(piece);
  }
  for (const piece of cands) {
    for (let i = 0; i < segments.length; i++) {
      const t = String(segments[i].text || "").replace(/[\s，,。.；;：:！!？?「」『』“”"'（）()【】]/g, "");
      if (t.includes(piece)) return { index: i, snippet: piece };
    }
  }
  return { index: -1, snippet: "" };
}

export function speakerSummary(parsed) {
  if (!parsed || !parsed.speakers || !parsed.speakers.length) return "";
  return `<div class="pill-row">${parsed.speakers.map((s) => `
    <span class="chip${isSelfSpeaker({ speaker: s.name, aliases: s.aliases }) ? " accent" : " ghost"}" title="${esc(s.name)}：${s.segments} 段，${s.chars} 字">
      ${esc(s.name)} <b class="num">${pct(s.share)}</b>
    </span>`).join("")}</div>`;
}

export function scrollToSegment(root, index) {
  const el = root && root.querySelector("#tseg-" + index);
  if (!el) return false;
  root.querySelectorAll(".tseg.active").forEach((n) => n.classList.remove("active"));
  el.classList.add("active");
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  return true;
}

export { timecodeToSeconds };

export function mountTranscriptSearch(root,parsed,ctx) {
  const input=root.querySelector("#trSearch"),who=root.querySelector("#trWho");
  if(!input||!who)return;
  const toolbar=input.closest(".transcript-find"),body=root.querySelector("#trBody");
  const names=[...new Set(parsed.segments.map(s=>s.speaker))];
  const lower=parsed.segments.map(s=>s.text.toLowerCase());
  const controls=[...toolbar.querySelectorAll("[data-tr-go]")], counter=toolbar.querySelector("[data-tr-count]");
  let hits=[],at=0,pattern="",timer,active=body.querySelector(".tseg.active");
  const topbar=document.querySelector(".topbar");
  if(topbar){
    const resize=new ResizeObserver(()=>toolbar.style.top=topbar.offsetHeight+"px");
    resize.observe(topbar);ctx.onCleanup(()=>resize.disconnect());
  }
  function clearActive(){
    if(!active)return;
    active.classList.remove("active");active.removeAttribute("aria-current");
    const line=active.querySelector(".tseg-text"),i=Number(active.dataset.i);
    if(line.querySelector("mark")){
      const button=line.querySelector("button");
      line.textContent=parsed.segments[i].text;
      if(button)line.append(button);
    }
    active=null;
  }
  function show(){
    clearActive();
    controls.forEach(b=>b.disabled=hits.length<2);
    const filtering=pattern||who.value!=="";
    counter.textContent=!filtering?parsed.segments.length+" 段":hits.length?(at+1)+" / "+hits.length+" 段":"未找到";
    if(!hits.length)return;
    const i=hits[at];
    active=body.querySelector("#tseg-"+i);
    active.classList.add("active");active.setAttribute("aria-current","true");
    if(pattern){
      const line=active.querySelector(".tseg-text"),button=line.querySelector("button");
      line.innerHTML=highlight(parsed.segments[i].text,pattern);
      if(button)line.append(button);
    }
    active.scrollIntoView({block:"center",behavior:"instant"});
  }
  function search(){
    clearTimeout(timer);timer=null;
    pattern=input.value.trim().toLowerCase();
    const speaker=who.value===""?null:names[Number(who.value)];
    hits=[];at=0;
    if(pattern||speaker!==null)for(let i=0;i<lower.length;i++)
      if((speaker===null||speaker===parsed.segments[i].speaker)&&lower[i].includes(pattern))hits.push(i);
    show();
  }
  const step=direction=>{
    if(timer)return search();
    if(hits.length){at=(at+direction+hits.length)%hits.length;show();}
  };
  input.oninput=e=>{clearTimeout(timer);if(!e.isComposing)timer=setTimeout(search,90);};
  input.oncompositionend=search;
  input.onkeydown=e=>{
    if(e.key==="Enter"&&!e.isComposing){e.preventDefault();step(e.shiftKey?-1:1);}
  };
  for(const b of controls)b.onclick=()=>step(Number(b.dataset.trGo));
  who.onchange=search;
  ctx.onCleanup(()=>clearTimeout(timer));
}
