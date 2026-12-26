import {restoredMark} from "./mark-upgrade.js";
import {openDb} from "./db.js";
const rows=["fact","judgment"].map(type=>`SELECT t.id, t.session_id,
      '${type}' AS type,t.dept_tag AS tag,t.revision,s.date,
      substr(s.title,1,100) AS title,t.updated_at AS updatedAt,
      CASE WHEN t.origin='clarification' AND t.draft_state='superseded'
        THEN (SELECT p.link_id FROM conflict_proofs p WHERE p.former_id=t.id LIMIT 1) END AS formerLink
    FROM ${type}s t INNER JOIN sessions s ON s.id=t.session_id
    WHERE t.dept_tag IN ('needs_clarification','possible_conflict')
      AND s.in_rollup=1 AND s.temporary_view=0 AND s.archived_at IS NULL
      AND (t.draft_state IS NOT 'superseded' OR
        (t.origin='clarification' AND EXISTS(SELECT 1 FROM conflict_proofs p WHERE p.former_id=t.id)))
      AND (t.analysis_id=s.current_analysis_id OR
        (t.analysis_id IS NULL AND (t.origin IN ('clarification','legacy') OR s.current_analysis_id IS NULL)))`).join(" UNION ALL ");
export function markCounts(db=openDb()){
  return db.prepare(`SELECT count(*) AS total,
    count(*) FILTER (WHERE tag='needs_clarification') AS needsClarification,
    count(*) FILTER (WHERE tag='possible_conflict') AS possibleConflicts FROM (${rows})`).get();
}
export function markPage({kind="all",page="1"}={},db=openDb()){
  if(!["all","needs_clarification","possible_conflict"].includes(kind) ||
     !/^[1-9]\d{0,6}$/.test(String(page)))
    return {ok:false,status:400,message:"请选择有效的人工标记和页码。"};
  const own=!db.isTransaction;
  if(own)db.exec("BEGIN");
  try{
    const counts=markCounts(db);
    const total=kind==="all"?counts.total:kind==="needs_clarification"?counts.needsClarification:counts.possibleConflicts;
    const limit=30,pages=Math.max(1,Math.ceil(total/limit)),current=Math.min(Number(page),pages);
    const items=total?db.prepare(`SELECT * FROM (${rows}) WHERE ?='all' OR tag=?
      ORDER BY updatedAt DESC, session_id, type, id LIMIT ? OFFSET ?`)
      .all(kind,kind,limit,(current-1)*limit):[];
    if(items.length){
      const latest=db.prepare(`SELECT reason FROM versions WHERE entity_type=? AND entity_id=? AND session_id=? ORDER BY rowid DESC LIMIT 1`);
      for(const item of items)if(latest.get(item.type,item.id,item.session_id)?.reason===restoredMark)item.restored=true;
    }
    return {ok:true,items,counts,kind,total,page:current,pages};
  }finally{if(own)db.exec("ROLLBACK");}
}
