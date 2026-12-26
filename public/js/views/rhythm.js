import { esc, pct, icon } from "../core.js";
import { speakerTurns } from "../turns.js";

export function rhythmPanel(d) {
  const transcript = d.transcript;
  if (!transcript?.segments.length) return "";
  return `<section class="card rhythm">
    <div class="card-head"><h3>发言节奏</h3><span class="sub">按字数统计，不参与评分</span>
      <span class="spacer"></span><a class="btn sm ghost" href="#/sessions/${encodeURIComponent(d.id)}?tab=transcript">完整原文 ${icon("chevronRight",14)}</a>
    </div>
    <div class="card-body"></div>
  </section>`;
}

export function mountRhythm(root, d) {
  const panel = root.querySelector(".rhythm .card-body");
  if (!panel) return;
  const { speakers, segments } = d.transcript;
  const groups = speakerTurns(segments);
  const people = speakers.filter(s => groups.has(s.name));
  if (!people.length) {
    panel.textContent = "原文没有标注说话人，无法分开统计。导入时可使用「姓名：发言内容」格式。";
    return;
  }
  const punctuated = new Map();
  segments.forEach((s, index) => {
    const pos = s.text.search(/[？?]/);
    if (pos < 0 || !s.speaker) return;
    if (!punctuated.has(s.speaker)) punctuated.set(s.speaker, []);
    const snippet = (pos > 45 ? "…" : "") + s.text.slice(Math.max(0,pos-45), pos+1);
    punctuated.get(s.speaker).push({ index, timecode:s.timecode, snippet });
  });
  const initial = people.find(p => p.name === d.detail.talkRatio?.selfLabel) || people[0];
  panel.innerHTML = `<div class="rhythm-people">${people.map((p,i) =>
    `<button data-speaker="${i}"><span>${esc(p.name)}</span> <b>${pct(p.share,1)}</b></button>`).join("")}</div>
    <div class="rhythm-detail" aria-live="polite"></div>
    <p class="help">同一说话人连续发言算一轮。按非空白字数排序，包含标点，不能换算成时长。${people.length === 1 ? "只识别到一个说话人，无法比较双方发言。" : ""}</p>`;
  function select(person) {
    const turns = groups.get(person.name);
    const longest = [...turns].sort((a,b) => b.chars-a.chars).slice(0,3);
    const questions = punctuated.get(person.name) || [];
    panel.querySelectorAll("[data-speaker]").forEach(b => b.setAttribute("aria-pressed", String(people[b.dataset.speaker] === person)));
    panel.querySelector(".rhythm-detail").innerHTML = `
      <div class="rhythm-label">${esc(person.name)} 共 ${person.chars} 字，${turns.length} 轮发言 · 回看最长的 ${longest.length} 轮</div>
      ${longest.map(t => `<a href="#/sessions/${encodeURIComponent(d.id)}?tab=transcript&seg=${t.index}">
        <span>${esc(t.timecode || "第 " + (t.index+1) + " 段")}</span>
        <span class="truncate">${esc(t.snippet)}</span><span>${t.chars} 字</span>${icon("chevronRight",14)}
      </a>`).join("")}
      ${questions.length ? `<details class="rhythm-questions">
        <summary>回看带问号的发言 · ${questions.length} 段</summary>
        <p class="help">只按问号定位。打开原文，连同前后回应一起看。</p>
        <div>${questions.map(q => `<a href="#/sessions/${encodeURIComponent(d.id)}?tab=transcript&seg=${q.index}">
          <span>${esc(q.timecode || "第 " + (q.index+1) + " 段")}</span><span>${esc(q.snippet)}</span>${icon("chevronRight",14)}
        </a>`).join("")}</div>
      </details>` : ""}`;
  }
  panel.querySelectorAll("[data-speaker]").forEach(btn => btn.onclick = () => select(people[btn.dataset.speaker]));
  select(initial);
}
