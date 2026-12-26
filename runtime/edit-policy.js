import {speakerMatch} from "./speaker-match.js";
import {supportsEditedStatement} from "./source-policy.js";

function hasPriorReferences(row) {
  for(const field of [row.source_times,row.source_segments]){
    if(!field)continue;
    try {
      const values=JSON.parse(field);
      if(!Array.isArray(values)||values.length)return true;
    } catch { return true; }
  }
  return false;
}

export function editReferenceIssue(table,row,resolved,match=speakerMatch){
  if(!["facts","judgments"].includes(table)||row.origin==="clarification"||row.report_only||row.local_only)return null;
  if(!row.text_edited&&!row.reference_edited)return null;
  if(resolved?.issue)return resolved.issue;
  const matched=resolved?.matched||[];
  if(!matched.length)return hasPriorReferences(row)
    ? "原话定位已移除。请补回所依据的发言和时间码，上游记录或业务原件不能代替本人的发言。"
    : "修改后需定位本人发言。请核对说话人、完整原句和时间码。";
  const speaker=String(row.speaker||"").trim();
  if(!speaker)return "无法确定改写后的发言归属。请按原文注明说话人，避免把陈述挂到其他参会人名下。";
  const own=matched.filter(segment=>match(speaker,segment));
  if(!own.length)return "发言定位与所选说话人不符，请核对姓名及原话。";

  if(!supportsEditedStatement(row.content,own,{allowScopeNote:!row.reference_edited}))
    return "所选发言人的原话无法支持修改后的陈述。请补回完整原句和时间码，独立业务原件另行核对。";
  return null;
}
