import {openDb} from "./db.js";

export function clarificationPeople(input,db=openDb()){
  const q=typeof input?.q==="string"?input.q.trim():"",offset=input?.offset??0,limit=input?.limit??8;
  if(!q||q.length>100||/[\x00-\x1f]/.test(q)||!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>8)
    return {ok:false,status:400,message:"请输入姓名、工号或部门，每次最多查看 8 位。"};
  const where=` FROM people WHERE from_roster=1 AND roster_active=1 AND trim(employee_id)<>''
    AND (instr(lower(name),lower(?)) OR instr(lower(employee_id),lower(?))
      OR instr(lower(dept_l1),lower(?)) OR instr(lower(dept_l2),lower(?)))`;
  const {total}=db.prepare("SELECT count(*) total"+where).get(q,q,q,q);
  const rows=db.prepare("SELECT id,name,employee_id,dept_l1,dept_l2"+where+
    " ORDER BY employee_id=? COLLATE NOCASE DESC,name=? DESC,name,employee_id,id LIMIT ? OFFSET ?").all(q,q,q,q,q,q,limit,offset);
  return {ok:true,rows,total};
}
