import {effectiveActionKind,isNonObligationKind,parseFollowupPlan} from "./parse-facts.js";

export const isStrictReport=version=>version==="prompt-v12" || version==="prompt-v13";
export function projectAction(db,row,reports) {
  if(!row) return row;
  const report=row.kind==="conditional"&&row.analysis_id
    ?(reports ? reports.get(row.analysis_id) : db.prepare("SELECT content_md,prompt_version FROM analyses WHERE id=? AND session_id=?").get(row.analysis_id,row.session_id)):null;
  const usable=isStrictReport(report?.prompt_version) && (!reports || report.session_id===row.session_id);
  const kind=effectiveActionKind(row,usable?report.content_md:null,usable?report.items:null);
  return (isNonObligationKind(kind)||isNonObligationKind(row.original_kind)) ? {...row,kind,stored_kind:row.kind,stored_due:row.due,stored_in_rollup:row.in_rollup,in_rollup:0,due:null,local_only:row.local_only||"仅限本场 · 非履约任务"} : row;
}

export function projectActions(db,rows) {
  const ids=[...new Set(rows.filter(r=>r.kind==="conditional"&&r.analysis_id).map(r=>r.analysis_id))];
  const reports=new Map();
  if(ids.length) {
    const query=db.prepare("SELECT id,session_id,content_md,prompt_version FROM analyses "+
      "WHERE prompt_version IN ('prompt-v12','prompt-v13') AND content_md IS NOT NULL AND id IN (SELECT value FROM json_each(?))");
    for(const r of query.iterate(JSON.stringify(ids))) {
      reports.set(r.id,{...r,items:parseFollowupPlan(r.content_md,undefined,undefined,{strict:true}).items});
    }
  }
  return rows.map(r=>projectAction(db,r,reports));
}
