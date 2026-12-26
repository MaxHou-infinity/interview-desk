import {openDb} from "./db.js";
import {previewEvidenceImpact} from "./impact.js";
import {isNonObligationKind} from "./parse-facts.js";
import {projectAction} from "./action-state.js";

const fields={
  fact:["content","speaker","kind","timepoint","source_ref"],
  judgment:["content","speaker","timepoint","based_on","source_ref"],
  action:["content","status","owner","due","kind","outcome"]
};
const failure=(error,message,status=409)=>({ok:false,error,status,message});
const stale=()=>failure("stale","条目、完成情况或所在场次已经改变，请先保留输入，刷新后核对。");
export function atomicEdit(work){
  const db=openDb();
  const nested=db.isTransaction;
  db.exec(nested?"SAVEPOINT item_change":"BEGIN IMMEDIATE");
  let success=false;
  try{
    const result=work(db);
    if(result.ok){
      db.exec(nested?"RELEASE item_change":"COMMIT");
      success=true;
    }
    return result;
  }finally{
    if(!success&&db.isTransaction)
      db.exec(nested?"ROLLBACK TO item_change; RELEASE item_change":"ROLLBACK");
  }
}

export function changeItem(type,id,input,apply){
  return atomicEdit(db=>{
    const table=type+"s";
    const before=db.prepare("SELECT * FROM "+table+" WHERE id=?").get(id);
    if(!before)return failure("not_found","找不到该条目。",404);
    if(!input||typeof input!=="object"||Array.isArray(input))return failure("invalid","请检查修改内容。",400);
    const {revision,impactStamp}=input;
    const session=db.prepare("SELECT current_analysis_id,archived_at,temporary_view FROM sessions WHERE id=?").get(before.session_id);
    const editable=session?.current_analysis_id ?? db.prepare("SELECT id FROM analyses WHERE session_id=? AND status='draft' ORDER BY version DESC LIMIT 1").get(before.session_id)?.id;
    if(!session||session.archived_at||session.temporary_view||before.draft_state==="superseded"||
       (revision!==undefined&&(!revision||before.revision!==revision||
         (before.analysis_id && editable!==before.analysis_id))))return stale();
    if(type==="action"){
      if(before.local_only||isNonObligationKind(projectAction(db,before).kind)||isNonObligationKind(before.original_kind)||isNonObligationKind(input.kind))
        return failure("non_obligation","非承诺事项只能留在本场，请另行登记明确约定。",400);
      if(input.kind==="promise"&&before.original_kind!=="promise")
        return failure("missing_promise","原文未提取为承诺，不能将建议直接改成承诺。",400);
      if((before.original_kind==="promise"||before.kind==="promise")&&input.kind!==undefined&&input.kind!=="promise")
        return failure("promise_kind","原始承诺不允许改成其他行动。可撤回核实并在新场次登记实际约定。",400);
    }
    const delta={};
    for(const k of fields[type]){
      const value=input[k];
      if(value===undefined||before[k]===value)continue;
      if(value!==null&&typeof value!=="string" || ["content","status","kind"].includes(k)&&!value?.trim())
        return failure("invalid","请检查正文、类型和各字段格式。",400);
      if(value===null&&["source_ref","based_on","timepoint"].includes(k))continue;
      delta[k]=value;
    }
    if(!Object.keys(delta).length)return {ok:true,unchanged:true,[type]:before,note:"内容未改变，保留原核对。"};
    const material=type!=="action"||delta.status==="dropped"||Object.keys(delta).some(k=>k!=="status"&&k!=="outcome");
    if(material&&before.review_note?.trim()&&(revision!==undefined||impactStamp!==undefined)){
      if(!impactStamp)return failure("impact_changed","请先查看本次修改会影响的记录。");
      const live=previewEvidenceImpact({type,id,revision:before.revision});
      if(!live.ok||live.stamp!==impactStamp)return failure("impact_changed","关联范围已变化，尚未写入，请重新核对。");
    }
    return apply(db,before,delta);
  });
}
