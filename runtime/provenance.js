import { createHash } from "node:crypto";
import { parseTranscript } from "./transcript.js";
import {primarySpeaker,speakerMatcher} from "./speaker-match.js";
import { reportOnly, directSupportIssue } from "./source-policy.js";
import { unsupportedPhrase } from "./source-notes.js";
import { promiseHeading, parseFactsAndJudgments, parseFollowupPlan } from "./parse-facts.js";
import {resolveReferences,reviewReferenceIssue} from "./time-reference.js";

export function parseBasedOn(raw) {
  if (!raw) return [];
  const s = String(raw).trim();
  if (s.startsWith("[")) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map(x => String(x || "missing"));
    } catch { return ["invalid:" + s]; }
  }
  return s.split(/[\s,，;；]+/).filter(Boolean);
}

const tables = ["facts","judgments","actions"];
const marker = /[（(\[【〔]\s*(?:依据|参考)\s*[：:]?\s*([^）)\]】〕]+)[）)\]】〕]/g;
const token = /\b(fact|judgment|f|j)\s*[:：]\s*([\da-z_-]+)/gi;

export function basisResolver(db) {
  const lookup = new Map();
  for (const table of ["facts","judgments"]) {
    for (const {id} of db.prepare("SELECT id FROM " + table).all()) {
      const key = table[0] + ":" + id.split("_").at(-1).slice(0,8).toLowerCase();
      lookup.set(key, lookup.has(key) ? null : id);
    }
  }
  return text => {
    const refs = [];
    for (const [,kind,value] of text.matchAll(token)) {
      const key = kind[0].toLowerCase() + ":" + value.toLowerCase();
      refs.push(lookup.get(key) || "missing:" + key);
    }
    for (const [,body] of text.matchAll(marker)) {
      if (body.replace(token,"").replace(/[\s、，,;；]/g,"") && /[a-z]+\s*[:：]/i.test(body))
        refs.push("invalid:" + body);
    }
    return refs;
  };
}

export function localOnlyReason(table, row) {
  if (row.local_only) return row.local_only;
  const label = row.content.replace(/[*_`]/g,"").trim();
  if (/^(?:期限\s*\d{4}-\d{2}-\d{2}[：:]?\s*)?(?:(?:事实|判断|观察|建议)[：:]\s*)?(?:假设|推测|猜测|推断|待验证假设|可核实问题|复访问题|待核实问题)/.test(label)
      || /^(?:假设|推测|猜测|推断)| · 同组观察 /.test(row.source_ref || ""))
    return "仅供查证假设或复访，不能作为累计依据。请另行记录查证结果。";
  if (table === "actions" && (/^观察\s*[：:]/.test(label) || (row.kind === "promise" && /承诺/.test(row.source_ref || "") && !promiseHeading(row.source_ref.split("\n")[0]))))
    return "来自观察或推测，不能作为行动或承诺。";
  return null;
}

export function sourceTrace(row,segments) {
  const current=resolveReferences(null,row,segments);
  const times=new Set([...JSON.parse(row.source_times || "[]"),...(current.invalid?[]:current.seconds)]);
  const hashes=new Set(JSON.parse(row.source_segments || "[]"));
  for (const s of segments) {
    if (!times.has(s.seconds)) continue;
    const text=s.text.normalize("NFKC").replace(/[\s\p{P}]/gu,"");
    if (text.length<8) continue;
    hashes.add(createHash("sha256").update(s.speaker+"|"+text).digest("hex"));
  }
  return [JSON.stringify([...times]),JSON.stringify([...hashes]),row.report_only || (reportOnly(row.content) ? "attribution" : null)];
}

function promiseOwner(text,segments) {
  const body=text.replace(/^期限[^：]*：/,"").replace(/^期限\s*\d{4}-\d\d-\d\d(?:[（(][^）)]*[）)])?\s*:/,"").trim();

  const labels=new Map();
  for(const {speaker} of segments) {
    if(!speaker) continue;
    for(const name of [speaker,primarySpeaker(speaker)].filter(Boolean)) {
      if(!labels.has(name)) labels.set(name,new Set());
      labels.get(name).add(speaker);
    }
  }
  const names=[...labels.keys()].filter(name=>labels.get(name).size===1).sort((a,b)=>b.length-a.length);
  const first=names.find(n=>body.startsWith(n));
  if (!first) return null;
  const rest=body.slice(first.length).trim();
  if (/^(?:答应|承诺)/.test(rest)) return first;
  const partner=names.find(n=>n!==first && rest.replace(/^[与和、]\s*/,"").startsWith(n+"共同约定"));
  return partner ? first+"、"+partner : null;
}

export function bindSources(db, analysisId, { historical = false, resolve = basisResolver(db) } = {}) {
  if (!analysisId) return;
  const originals = new Map();
  let match;
  const original = db.prepare("SELECT original_text FROM sessions s JOIN analyses a ON a.session_id=s.id WHERE a.id=?").get(analysisId)?.original_text || "";
  const segments=parseTranscript(original).segments;
  if (historical) {
    const md = db.prepare("SELECT content_md FROM analyses WHERE id=?").get(analysisId)?.content_md || "";
    if (/[依据参考].*[fj]\s*[:：]/i.test(md)) {
      for (const j of parseFactsAndJudgments(md).judgments) {
        const old = j.content.replace(marker,"").replace(/\s{2,}/g," ").trim();
        originals.set(old,[...(originals.get(old) || []),...resolve(j.content)]);
      }
    }
  }
  for (const table of tables) {
    const write = db.prepare("UPDATE "+table+" SET based_on=?,source_times=?,source_segments=?,report_only=?,local_only=?,review_warning=? WHERE id=?");
    let group = null, observations = [];
    for (const row of db.prepare("SELECT * FROM "+table+" WHERE analysis_id=? ORDER BY rowid").all(analysisId)) {
      const label = row.content.replace(/[*_`]/g,"").trim();
      const heading = row.source_ref?.split(" · 同组观察 ")[0];
      const refs = [...parseBasedOn(row.based_on),...resolve(row.content)];
      if (table === "judgments") {
        refs.push(...(originals.get(row.content) || []));
        if (heading !== group) { group = heading; observations = []; }
        if (/^观察/.test(label)) observations.push(row.id);
        if (localOnlyReason(table,row)) refs.push(...observations);
      }
      if (table==="actions" && row.kind==="promise" && !row.owner && !row.human_edited && !row.review_note) {
        const owner=promiseOwner(row.content,segments);
        if (owner) db.prepare("UPDATE actions SET owner=? WHERE id=?").run(owner,row.id);
      }
      const trace=sourceTrace(row,segments);
      let issue=null;
      if(row.review_note && row.origin!=="clarification"){
        const current=resolveReferences(table,row,segments);
        match??=speakerMatcher(db,row.session_id,segments);
        issue=reviewReferenceIssue(table,row,current,match)
          || directSupportIssue(table,{...row,report_only:trace[2]},current.matched,match);
      }
      write.run(refs.length ? JSON.stringify([...new Set(refs)]) : null,
        ...trace,localOnlyReason(table,row),row.review_warning || issue || unsupportedPhrase(row.content,original) || null,row.id);
    }
  }
  if (historical) {
    const md=db.prepare("SELECT content_md FROM analyses WHERE id=?").get(analysisId)?.content_md || "";
    const promises=new Set(parseFollowupPlan(md).items.filter(a=>a.kind==="promise").map(a=>a.content));
    const save=db.prepare("UPDATE actions SET original_kind=? WHERE id=? AND original_kind IS NULL");
    for (const a of db.prepare("SELECT id,kind,content FROM actions WHERE analysis_id=?").all(analysisId))
      save.run(a.kind==="promise" && !promises.has(a.content) ? "unverified" : a.kind,a.id);
  }
  bindAgreements(db,analysisId,{rebuild:true});

  const originalActions=parseFollowupPlan(db.prepare("SELECT content_md FROM analyses WHERE id=?").get(analysisId)?.content_md || "").items;
  for(const row of db.prepare("SELECT * FROM actions WHERE analysis_id=? AND agreement_seal IS NULL").all(analysisId)){
    if(row.original_kind!=="promise" || !originalActions.some(a=>a.kind==="promise" && a.content===row.content)) continue;
    const expectedOwner=promiseOwner(row.content,segments);
    if(expectedOwner && row.owner && row.owner!==expectedOwner) continue;
    db.prepare("UPDATE actions SET agreement_seal=? WHERE id=?").run(JSON.stringify([row.content,row.owner,row.due,row.kind]),row.id);
  }
}

function containsDay(content,iso) {
  if (!/^\d{4}-\d\d-\d\d$/.test(iso || "")) return false;
  const n=Number(iso.slice(-2)), digits="零一二三四五六七八九";
  const cn=(n>=20 ? digits[Math.floor(n/10)] : "")+(n>=10 ? "十" : "")+(n%10 ? digits[n%10] : "");
  const weekday="日一二三四五六"[new Date(iso+"T00:00:00Z").getUTCDay()];

  const relative=new RegExp("(?<!上)(?:周|星期|礼拜)"+(weekday==="日" ? "[日天]" : weekday)+
    "[^。；，]{0,12}(?:[零一二两三四五六七八九十\\d]{1,3}(?:点|时|[:：]\\d{2})|前|截止|交|提交|约定|开会|核对|填写|录入|放进|写入|填入|登记|上传|发给|补齐)");
  return relative.test(content) || content.includes(iso) || new RegExp("(?<![0-9一二三四五六七八九十])(?:0?"+n+"|"+cn+")[日号]").test(content);
}
export function obsoleteDate(row) {
  return JSON.parse(row.obsolete_dates || "[]").some(d=>containsDay(row.content,d));
}

export function bindAgreements(db,analysisId,{rebuild=false}={}) {
  db.prepare("UPDATE actions SET original_kind=kind WHERE analysis_id=? AND original_kind IS NULL").run(analysisId);
  const promises=db.prepare("SELECT * FROM actions WHERE analysis_id=? AND original_kind='promise'").all(analysisId);
  const times=r=>JSON.parse(r.source_times || "[]");
  const speakers=db.prepare("SELECT DISTINCT speaker FROM facts WHERE analysis_id=? AND length(speaker)>=2").all(analysisId);
  const withoutNames=text=>speakers.reduce((s,r)=>s.replaceAll(r.speaker," "),text);

  const terms=r=>new Set((withoutNames(r.content.replace(/[（(][^（）()]*[）)]/g," ")).replace(/(?:访谈人|事实|判断|期限|上午|下午|中午)/gi," ").match(/[\p{Script=Han}]{4,}/gu)||[])
    .flatMap(w=>Array.from({length:w.length-3},(_,i)=>w.slice(i,i+4))));
  for (const table of tables) {
    const write=db.prepare("UPDATE "+table+" SET agreement_ids=? WHERE id=?");
    for (const row of db.prepare("SELECT * FROM "+table+" WHERE analysis_id=?").all(analysisId)) {
      const words=terms(row);
      const stale=new Set(JSON.parse(row.obsolete_dates || "[]"));
      const ids=promises.filter(p=>{
        if (row.id===p.id) return true;
        if (row.original_kind==="promise" || !times(p).some(t=>times(row).includes(t))) return false;
        const retired=JSON.parse(p.obsolete_dates || "[]").filter(d=>d!==p.due && containsDay(row.content,d));
        if (retired.length) {
          for (const d of retired) stale.add(d);
          return true;
        }
        if (containsDay(row.content,p.due)) return true;

        if (!/提交|放入|放进|录入|写入|登记|填写|填好|约定|安排|答应|承诺|交付|发给|提供|上传|补充|交给|交出|反馈|发送|私信|到期|截止/.test(row.content)) return false;
        return [...terms(p)].some(w=>words.has(w) && !promises.some(q=>q!==p && q.content.includes(w)));
      }).map(p=>p.id);
      const next=JSON.stringify([...new Set([...(rebuild ? [] : JSON.parse(row.agreement_ids || "[]")),...ids])]);
      if (next!==row.agreement_ids) write.run(next,row.id);
      if (stale.size>JSON.parse(row.obsolete_dates || "[]").length) {

        db.prepare("UPDATE "+table+" SET obsolete_dates=?,review_warning=?,legacy_review_note=coalesce(nullif(legacy_review_note,''),nullif(review_note,'')),review_note='',in_rollup=0,draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END WHERE id=?")
          .run(JSON.stringify([...stale]),"旧约定已经改期，请先核查原始约定与新日期。",row.id);
      }

      if (rebuild && !ids.length && row.review_warning==="关联约定已变化，请比对最新负责人、期限和交付内容。" &&
          row.draft_state==="review" && !JSON.parse(row.obsolete_dates || "[]").length)
        db.prepare("UPDATE "+table+" SET review_warning=NULL WHERE id=?").run(row.id);
    }
  }
}

export const stashReviewNote=`legacy_review_note=CASE
  WHEN coalesce(review_note,'')='' OR legacy_review_note=review_note THEN legacy_review_note
  WHEN coalesce(legacy_review_note,'')='' THEN review_note
  ELSE legacy_review_note||char(10)||review_note END`;

export function pauseRelated(db, table, row, {verifiedOnly=false}={}) {
  if (!row?.analysis_id) return 0;
  const ids=JSON.parse(row.agreement_ids || "[]");
  if (!ids.length) return 0;
  const changed=table==="actions" && row.original_kind==="promise" ? db.prepare("SELECT due FROM actions WHERE id=?").get(row.id) : null;
  let count=0;
  for (const target of tables) {
    const pause=db.prepare("UPDATE "+target+" SET "+stashReviewNote+",review_note='',in_rollup=0,draft_state=CASE WHEN in_rollup=1 THEN 'review' ELSE draft_state END,review_warning=?,obsolete_dates=?,revision=lower(hex(randomblob(16))) WHERE id=?");
    for (const other of db.prepare("SELECT * FROM "+target+" WHERE analysis_id=? AND origin!='clarification'").all(row.analysis_id)) {
      if (!JSON.parse(other.agreement_ids || "[]").some(id=>ids.includes(id))) continue;
      const dates=new Set(JSON.parse(other.obsolete_dates || "[]"));
      if (changed && row.due && changed.due!==row.due) {
        dates.add(row.due);
        dates.delete(changed.due);
      }
      if (row.id===other.id) {
        if (changed && changed.due!==row.due) db.prepare("UPDATE actions SET obsolete_dates=? WHERE id=?").run(JSON.stringify([...dates]),row.id);
        continue;
      }
      if (other.local_only || (table!=="actions" && target!=="actions")) continue;
      if (verifiedOnly && !other.in_rollup && !other.review_note) continue;
      const msg="关联约定已变化，请比对最新负责人、期限和交付内容。" +
        (dates.size ? " 已变更日期 "+[...dates].join("、")+"，请先修正旧表述。" : "");
      count+=pause.run(msg,JSON.stringify([...dates]),other.id).changes;
    }
  }
  return count;
}
