import {evidenceGraph} from "./lineage.js";
import {reviewedRows} from "./review.js";
import {validRecord} from "./event-record.js";

export function installConflictProofs(db){
  db.exec(`CREATE TABLE IF NOT EXISTS conflict_proofs(
    link_id TEXT PRIMARY KEY REFERENCES fact_links(id) ON DELETE CASCADE,
    revision TEXT NOT NULL, a_revision TEXT, b_revision TEXT, conclusion_revision TEXT,
    former_id TEXT
  );
  CREATE INDEX IF NOT EXISTS conflict_left ON fact_links(a_type,a_id);
  CREATE INDEX IF NOT EXISTS conflict_right ON fact_links(b_type,b_id);
  CREATE INDEX IF NOT EXISTS conflict_solution ON fact_links(clarification_fact_id);
  CREATE TRIGGER IF NOT EXISTS conflict_new AFTER INSERT ON fact_links BEGIN
    INSERT INTO conflict_proofs(link_id,revision) VALUES(NEW.id,lower(hex(randomblob(16))));
  END;
  CREATE TRIGGER IF NOT EXISTS conflict_changed AFTER UPDATE ON fact_links BEGIN
    UPDATE conflict_proofs SET revision=lower(hex(randomblob(16))),a_revision=NULL,b_revision=NULL,
      conclusion_revision=NULL,former_id=coalesce(OLD.clarification_fact_id,former_id)
      WHERE link_id=NEW.id;
  END;`);
  const unbound=db.prepare(`SELECT l.* FROM fact_links l LEFT JOIN conflict_proofs p ON p.link_id=l.id
    WHERE p.link_id IS NULL`).all();
  if(!unbound.length)return;

  const history=new Map();
  const waiting=new Set(unbound.filter(l=>l.relation!=="clarifies"&&!l.clarification_fact_id).map(l=>l.id));
  if(waiting.size){
    for(const v of db.prepare("SELECT entity_id,after_json FROM versions WHERE entity_type='fact_link' ORDER BY rowid").iterate()){
      if(!waiting.has(v.entity_id)||!v.after_json)continue;
      let item;
      try{item=JSON.parse(v.after_json);}catch{continue;}
      if(item?.id===v.entity_id&&item.status==="resolved"&&typeof item.clarification_fact_id==="string")
        history.set(item.id,item);
    }
  }
  const graph=evidenceGraph(db);
  const add=db.prepare("INSERT INTO conflict_proofs(link_id,revision) VALUES(?,lower(hex(randomblob(16))))");
  const row=db.prepare("SELECT * FROM facts WHERE id=?");
  const judgment=db.prepare("SELECT * FROM judgments WHERE id=?");
  const find=(type,id)=>(type==="fact"?row:judgment).get(id);
  for(const l of unbound){
    add.run(l.id);
    const previous=history.get(l.id);
    if(previous&&["relation","a_type","a_id","b_type","b_id"].every(k=>previous[k]===l[k])){
      const prior=row.get(previous.clarification_fact_id);
      if(prior?.origin==="clarification"&&prior.content===previous.note&&prior.draft_state==="superseded"&&!prior.in_rollup)
        db.prepare("UPDATE conflict_proofs SET former_id=? WHERE link_id=?").run(prior.id,l.id);
    }
    if(l.relation==="clarifies"||l.status!=="resolved"||!l.clarification_fact_id)continue;
    const a=find(l.a_type,l.a_id),b=find(l.b_type,l.b_id),c=row.get(l.clarification_fact_id);
    if(a?.revision&&b?.revision&&c?.revision&&c.origin==="clarification"&&c.session_id===a.session_id&&
        c.in_rollup&&c.content===l.note&&c.basis_stamp&&c.basis_stamp===graph.basisStamp(c)&&validRecord(c)){
      bindConflict(db,l.id,a,b,c);
    }else{
      db.prepare("UPDATE fact_links SET status='candidate',clarification_fact_id=NULL WHERE id=?").run(l.id);
      db.prepare("UPDATE facts SET in_rollup=0,draft_state='superseded' WHERE id=? AND origin='clarification'").run(l.clarification_fact_id);
    }
  }
}

export function bindConflict(db,id,a,b,conclusion=null){
  db.prepare("UPDATE conflict_proofs SET a_revision=?,b_revision=?,conclusion_revision=? WHERE link_id=?")
    .run(a.revision,b.revision,conclusion?.revision??null,id);
}
export function hasOpenConflict(db,type,id){
  const rows=db.prepare(`SELECT l.*,p.a_revision,p.b_revision FROM fact_links l JOIN conflict_proofs p ON l.id=p.link_id
    WHERE l.relation<>'clarifies' AND l.status='confirmed'
      AND ((l.a_type=? AND l.a_id=?) OR (l.b_type=? AND l.b_id=?))`).all(type,id,type,id);
  if(!rows.length)return false;
  const current=new Map();
  for(const table of ["facts","judgments"])for(const row of reviewedRows(db,table,null,{includeTagged:true}))current.set(row.id,row.revision);
  return rows.some(r=>r.a_revision===current.get(r.a_id)&&r.b_revision===current.get(r.b_id));
}
