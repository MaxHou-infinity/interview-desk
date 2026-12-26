import { issuerKey, recordOrigin, independentRecord } from "./event-record.js";
import { createHash } from "node:crypto";
import { parseBasedOn } from "./provenance.js";
import { statementKey, materialKeys } from "./source-policy.js";

const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function evidenceGraph(db) {

  const nodes = new Map(), links = new Map();
  for (const r of db.prepare("SELECT clarification_fact_id AS id,a_id,b_id FROM fact_links WHERE status='resolved' AND clarification_fact_id IS NOT NULL").all()) {
    links.set(r.id,[...(links.get(r.id)||[]),r.a_id,r.b_id]);
  }
  let lookup;
  function nodeFor(id) {
    if (!nodes.has(id)) {
      lookup??=db.prepare(["facts","judgments"].map(t=>
        "SELECT id,session_id,analysis_id,timepoint,revision,content,speaker,based_on,source_key,event_record,source_segments,report_only FROM "+t+" WHERE id=?"
      ).join(" UNION ALL "));
      const node=lookup.get(id,id);
      if (node) node.refs=references(node);
      nodes.set(id,node);
    }
    return nodes.get(id);
  }
  function references(row) {
    const refs=parseBasedOn(row.based_on);
    return links.has(row.id) ? [...new Set([...refs,...links.get(row.id)])] : refs;
  }
  const memo = new Map();
  function walk(id, stack=new Set()) {
    if (memo.has(id)) return memo.get(id);
    const node=nodeFor(id);
    if (!node || stack.has(id)) return {stamp:"invalid:"+id,roots:[],sessions:[]};
    stack.add(id);
    const parents=node.refs.map(ref=>walk(ref,stack));
    stack.delete(id);
    const roots=parents.length ? parents.flatMap(p=>p.roots) : [node];
    const stamp=fingerprint([id,node.revision,parents.map(p=>p.stamp)]);
    const result={stamp,roots:[...new Set(roots)],sessions:[...new Set([node.session_id,...parents.flatMap(p=>p.sessions)])]};
    memo.set(id,result);
    return result;
  }
  function basisStamp(row) {
    const refs=Object.hasOwn(row,"based_on") ? references(row) : nodeFor(row.id)?.refs || [];
    return refs.length ? fingerprint(refs.map(ref=>walk(ref).stamp)) : null;
  }

  const checked=new WeakMap();
  function independentRoot(row) {
    if(!checked.has(row))checked.set(row,independentRecord(row));
    return checked.get(row);
  }
  function sources(ids) {
    const roots=[...new Set(ids.flatMap(id=>walk(id).roots))];

    const grouped=new Map();
    for(const r of roots) {
      const key=recordOrigin(r) || r.source_key || r.id;
      const group=grouped.get(key) || [];
      group.push(r); grouped.set(key,group);
    }
    const independent=[...grouped.values()].filter(g=>g.every(independentRoot));
    const named=[...grouped.values()].filter(g=>g.some(r=>r.source_key)).length;

    const possibleCommon=new Set(), seen=new Map();

    independent.forEach((group,i)=>{
      for (const r of group) {
        const keys=materialKeys(r).filter(k=>!k.includes(":by-"));

        for(const hash of JSON.parse(r.source_segments || "[]")) keys.push("segment:"+hash);
        for (const key of keys) {
          if (seen.has(key) && seen.get(key)!==i) { possibleCommon.add(i); possibleCommon.add(seen.get(key)); }
          else seen.set(key,i);
        }
      }
    });
    const independentCount=new Set(independent.filter((_,i)=>!possibleCommon.has(i)).map(g=>issuerKey(g[0]) || recordOrigin(g[0]))).size;
    return {root_count:grouped.size,identified_sources:named,independent_sources:independentCount,independence_uncertain:possibleCommon.size>0,multi_source:independentCount>1};
  }
  function description(id) {
    const roots=walk(id).roots;
    const labels=[...new Set(roots.map(r=>(issuerKey(r) || fingerprint(r.source_key || statementKey(r))).slice(0,10)))];
    return "["+(nodeFor(id)?.refs.length ? "派生，不能独立计数" : roots[0]?.source_key ? independentRoot(roots[0]) ? "人工查验原件" : "人工查验原件，独立性未确认" : "来源独立性未知")+" "+labels.join(",")+"] ";
  }

  function representatives(rows,scopes=null) {
    const selected=new Map();
    for (const row of rows) {
      const node=nodeFor(row.id);
      const roots=walk(row.id).roots;

      const material=node && roots.length===1 && (
        (node.source_key && roots[0].source_key===node.source_key) ||
        (recordOrigin(node) && recordOrigin(node)===recordOrigin(roots[0])) ||
        (node.source_key && node.source_key===recordOrigin(roots[0])) ||
        (recordOrigin(node) && recordOrigin(node)===roots[0].source_key) ||
        (materialKeys(roots[0]).length && materialKeys(node).length)
      );
      const key=JSON.stringify([statementKey(material ? roots[0] : row),scopes?.get(row.id)]);
      const rank=(node?.refs.length ? "1" : "0")+row.id;
      if (!selected.has(key) || rank<selected.get(key).rank) selected.set(key,{rank,id:row.id});
    }
    return new Set([...selected.values()].map(r=>r.id));
  }
  return {basisStamp,sources,description,representatives,dependsOnSession:(id,sid)=>walk(id).sessions.includes(sid),version:id=>walk(id).stamp,roots:id=>walk(id).roots.map(r=>r.id)};
}
