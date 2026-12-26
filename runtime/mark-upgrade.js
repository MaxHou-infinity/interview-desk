import {randomUUID} from "node:crypto";
export const restoredMark="旧版取消标记后未见重新核实，恢复标记并暂停累计";

export function recoverMarks(db){
  const remember=db.prepare(`INSERT INTO versions(id,entity_type,entity_id,session_id,before_json,after_json,changed_by,reason,created_at)
    VALUES(?,?,?,?,?,?,'本机升级',?,?)`);
  for(const type of ["fact","judgment"]){
    const pending=new Map();
    const history=db.prepare(`SELECT v.entity_id AS id,v.session_id,v.before_json,v.after_json
      FROM versions v INNER JOIN ${type}s t ON t.id=v.entity_id AND t.session_id=v.session_id
      WHERE v.entity_type=? AND t.in_rollup=1 AND t.dept_tag IS NULL AND t.draft_state IS NULL
      ORDER BY v.rowid`);
    for(const h of history.iterate(type)){
      let a,b;
      try{a=JSON.parse(h.before_json);b=JSON.parse(h.after_json);}catch{continue;}
      const same=r=>r&&r.id===h.id&&r.session_id===h.session_id;
      if(!same(a)||!same(b))continue;
      const tag=b.dept_tag||a.dept_tag;
      if(["possible_conflict","needs_clarification"].includes(tag))pending.set(h.id,tag);

      if(!b.dept_tag&&!a.in_rollup&&b.in_rollup&&b.review_note&&b.event_record&&
         b.revision!==a.revision)pending.delete(h.id);
    }
    if(!pending.size)continue;
    const read=db.prepare("SELECT * FROM "+type+"s WHERE id=?");
    const update=db.prepare("UPDATE "+type+"s SET dept_tag=?,updated_at=? WHERE id=?");
    for(const [id,tag] of pending){
      const before=read.get(id),time=new Date().toISOString();
      update.run(tag,time,id);
      remember.run("ver_"+randomUUID(),type,id,before.session_id,JSON.stringify(before),JSON.stringify(read.get(id)),restoredMark,time);
    }
  }
}
