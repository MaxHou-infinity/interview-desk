import {api,esc} from "../core.js";

const names={report:"已采用报告",candidate:"候选报告",fact:"事实",judgment:"判断",action:"行动",
  promise:"承诺",insight:"洞察",score:"评分",feedback:"反馈",issue:"议题",link:"比对关联"};
const causes={
  reference:"引用的依据将失效，需重新核实",
  agreement:"属于同一项约定，需核对交付范围",
  resolution:"澄清依据不再完整，需重新核实",
  prior:"分析时使用过这份材料，报告将过期",
  corrections:"原先使用的澄清将失效",
  context:"前序材料将变化，缺少独立依据",
  score:"评分将移出趋势与平均分",
  carried:"沿用评分的原始报告将过期",
  insight:"证据不再齐全，洞察将转为需复核",
  feedback:"关联行动将暂停，私人记录保留",
  issue:"当前依据或关联承诺会失效，请复查议题进展",
  pointer:"仅候选标记会失效，备注保留，不涉及已核证据",
  link:"两端的比对关联将隐藏，历史记录保留",
  independent:"有独立核实的原件",
  other:"另有仍有效的上游依据",
  pledge:"本场承诺有独立的发言定位"
};
function href(row) {
  if(row.kind==="feedback")return "#/feedback/"+encodeURIComponent(row.id);
  if(row.kind==="issue"&&row.scope==="session")return "#/sessions/"+encodeURIComponent(row.key)+"?tab=overview";
  if(row.kind==="insight"||row.kind==="issue")return row.scope==="person" ? "#/insights/person/"+encodeURIComponent(row.key) :
    "#/insights/dept?key="+encodeURIComponent(row.key);
  const dest="#/sessions/"+encodeURIComponent(row.sessionId)+"?tab=";
  if(row.kind==="link")return dest+"items&focus="+encodeURIComponent(row.focus);
  if(row.kind==="score")return dest+"scores";
  if(["candidate","report"].includes(row.kind))return dest+"doc&ver="+encodeURIComponent(row.version);
  return dest+(["action","promise"].includes(row.kind)?"actions":"items")+"&focus="+encodeURIComponent(row.id);
}
function followup(row){
  return row.followup?(row.scheduled?"会退出跟进和本周安排。":"会退出跟进记录。"):"";
}
function issueLabel(row){
  const scope={session:"单场",person:"员工",dept:"部门"}[row.scope];
  const affected=[row.evidence?"证据":"",row.action?"承诺":"",row.candidate?"候选标记":""].filter(Boolean);
  return scope+"议题 · "+row.events+" 条进展涉及"+affected.join("、");
}
function record(row) {
  const version=row.version?" · 第 "+row.version+" 版":"";
  const extra=row.kind==="score"?" · "+row.dimensions+" 个维度":"";
  const title=row.kind==="feedback"?"关联反馈记录":row.kind==="issue"?issueLabel(row):
    row.kind==="link"?"原记录之间的关联":row.title+version+extra;
  const text=row.text?.replace(/\*\*/g,"").replace(/〔(?:依据|参考)[^〕]*〕/g,"");
  return `<li>
    <span class="im-kind">${esc(names[row.kind])}</span>
    <div><strong>${esc(text || title)}</strong>
      <span>${text ? esc(title)+" · ":""}${esc(causes[row.reason])}${row.depth&&row.followup?"，"+followup(row):""}</span></div>
    <a href="${esc(href(row))}" target="_blank" rel="noopener" aria-label="在新标签查看${esc(names[row.kind])}">${esc(row.date||"查看")} ↗</a>
  </li>`;
}
function group(key,label,items) {
  if(!items.length)return "";
  const types=Object.keys(names).map(k=>[names[k],items.filter(r=>r.kind===k).length])
    .filter(([,n])=>n).map(([k,n])=>k+" "+n).join(" · ");
  return `<details class="im-group ${key}" ${key==="direct"?"open":""}>
    <summary><b>${label} ${items.length}</b><span>${types}</span></summary>
    <ul>${items.map(record).join("")}</ul></details>`;
}

export async function loadImpact(type,row) {
  const path="/api/impact/"+encodeURIComponent(type)+"/"+encodeURIComponent(row.id)+"?revision="+encodeURIComponent(row.revision);
  const data=await api(path,{cache:"no-store"});
  if(!data.ok || !data.stamp || data.target?.id!==row.id || data.target.revision!==row.revision)
    throw new Error("未能核对本条的当前版本，请刷新场次。");
  return data;
}

export function renderImpact(data,{changed=false,editing=false,droppedOnly=false}={}) {
  const {direct,indirect,retained}=data.groups;
  const title=editing?"修改影响预览":"撤回影响预览";
  const verb=editing?"保存修改":"确认撤回";
  return `<section class="impact" aria-label="${title}">
    ${changed?`<p class="im-changed" role="alert">刚刚有相关记录发生变化，已更新下方预览。请重新核对后再${verb}。</p>`:""}
    <header><strong>${title}</strong><span>只读 · 尚未${editing?"保存":"撤回"}</span></header>
    <p>${droppedOnly?"本条将归入跟进的「已放下」，不再列入本周安排。":
      (editing?"更改已核实内容后，本条需重新核实。":"")+followup(data.target)}
      ${data.total?`预计另有 <b>${data.total}</b> 项需要复核或暂停使用。`:"未发现其他会暂停的有效记录。"}本条将留在原场次，原话和历史记录保留。</p>
    ${group("direct","直接影响",direct)}
    ${group("indirect","连带影响",indirect)}
    ${group("retained","预计保留",retained)}
    ${data.total ? `<p class="im-note">每项只计一次。${retained.length?"报告使用过这条材料，仍有独立依据的条目可以保留。":"确认时会再次核对影响范围。"}</p>` : ""}
  </section>`;
}
