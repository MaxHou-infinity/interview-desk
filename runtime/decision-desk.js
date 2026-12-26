import { createHash } from "node:crypto";
import { openDb } from "./db.js";
import { reviewedRows } from "./review.js";
import {resolveReferences} from "./time-reference.js";
import { clarificationKey, listSessionClarifications } from "./links.js";
import { parsedTranscriptOf } from "./views.js";
import {speakerMatcher} from "./speaker-match.js";
import { utteranceClassification } from "./utterance.js";
import { localOnlyReason } from "./provenance.js";
import { readAiDecisionIssues, matchingAiIssue } from "./decision-issue-groups.js";
import { projectActions } from "./action-state.js";

const RULES = [
  ["exhibition","展会与项目交付","展会及交付事项的责任、验收和下一次确认是什么？", /展会|参展|展台|布展|撤展|展位|展品|展柜|展厅|展商|参会|交付物|样机|活动现场|库存|发货|备货|运输|物流|交付排期|参展计划/gu],
  ["onboarding","入职与培养","新人需要先掌握什么，谁提供支持，怎样验收？", /入职|新人|新同事|带教|导师|试用期|培训|培养|熟悉业务|学习计划|学习优先|培训计划|学习任务|入司|融入|试用|上手|入门/gu],
  ["workload","编制与工作负荷","目前的工作量、人员缺口和分配是否有原始记录？", /工作量|工作负荷| workload|负荷|人手|编制|缺人|缺员|增员|排班|加班|招聘|工时|人力配置|任务量|产能|人员配置|人员缺口|人员增补|人力规划|工作压力|人员安排|饱和|HC|headcount/giu],
  ["expenses","报销与费用流程","费用规则、单据、审批及实际执行如何核对？", /报销|凭证|替票|贴票|票据|发票|单据|开票|差旅|费用|垫付|审批流程|审批单|出差|财务流程|报账|结报|付款|报支|核销|差旅费/gu],
  ["compensation","薪酬与激励规则","规则适用对象、口径、金额或比例，是否有原始制度及事实记录？", /薪酬|调薪|工资|底薪|月薪|奖金|提成|激励|绩效|薪资|年终|计件|津贴|补贴|待遇|收入|薪级|薪酬预算|成本预算|调薪预算|薪酬制度|奖金规则/gu],
  ["transition","人员变化与留任","哪些只是意向或讨论，哪些已确认？是否要安排复访？", /离职|辞职|转岗|调岗|调动|留任|流失|挽留|人员变动|人员变化|人员交接|岗位交接|工作交接|接任|去留|竞聘|转部门|转正|人员调整|留用|人员退出|转组|人才保留|人员异动/gu],
  ["roles","角色与责任分工","角色、决策权、汇报关系和交付责任如何确认？", /汇报关系|职责|分工|负责[人者]|责任人|负责人|牵头|角色|归属|权责|授权|决策权|拍板|组织架构|谁负责|岗位职责|岗位[是的在]|汇报|权限|职责划分|岗位分工|职责范围|职能边界|业务归属|负责人清单/gu],
  ["intervention","沟通干预与复访","本次沟通后的复访、验证以及闭环由谁安排？", /复访|跟进|复盘|干预|闭环|下一步|后续沟通|回访|再沟通|再次沟通|回看|观察期|验证结果|行动计划|推进计划|明确行动|确认节点|定期沟通|再确认|后续安排|确认进展|下次沟通/gu],
];
const FALLBACK=["unclassified","待归类 / 交叉议题","这些候选未能可靠归入单一议题。逐条检查来源与下一步。"];
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,24);
const nonempty=x=>typeof x==="string"&&x.trim().length>0;
function classify(row) {
  const t=String(row.content||"");

  if(row.type==="question"&&row.kind==="identity")return {rule:["identity","身份与称谓待确认","先确认标准名及称谓，不由文字相似自动合并人员。"],reason:"问题明确属于身份类别"};
  if(row.type==="question"&&row.kind==="transcript")return {rule:["transcript","转写与原词待确认","检查音频或原稿，不用常见词替换不确定的原词。"],reason:"问题明确属于转写类别"};
  const matches=RULES.map(rule=>({rule,terms:[...new Set(t.match(rule[3])||[])],contextTerms:[...new Set(String(row.source_ref||"").match(rule[3])||[])]})).filter(x=>x.terms.length||x.contextTerms.length);
  if(!matches.length)return {rule:FALLBACK,reason:"未命中明确议题词"};

  const direct=matches.filter(m=>m.terms.length);

  const pool=direct.length?direct:matches;
  const domain=pool.filter(m=>!["roles","intervention"].includes(m.rule[0]));
  const eligible=domain.length ? domain : pool;
  eligible.sort((a,b)=>b.terms.length-a.terms.length);
  if(eligible.length>1 && eligible[0].terms.length===eligible[1].terms.length)
    return {rule:FALLBACK,reason:"同时命中多个议题："+eligible.map(m=>m.rule[1]).join("、")};
  return {rule:eligible[0].rule,reason:eligible[0].terms.length?"命中候选议题词："+eligible[0].terms.join("、"):"来源小标题含议题词："+eligible[0].contextTerms.join("、")};
}
function candidate(type,r,sessionId){
  if(!r || !nonempty(r.content) || (r.session_id&&r.session_id!==sessionId) || r.draft_state==="superseded")return null;
  const id=type==="question"?(r.key||r.id||clarificationKey(sessionId,r.content)):r.id;
  if(!nonempty(id))return null;
  const verified=r.verified===true;
  const kind=type==="question"?r.category||r.kind||"business":r.kind||null;
  if(type==="question"&&r.status&&r.status!=="open")return null;
  const conditional=type==="action"&&!r.local_only&&!["rejected","unresolved"].includes(kind)&&(kind==="conditional"||/[如果若倘][^。；]{0,40}(?:再|才|就)|(?:视情况|看情况|如有需要|可以考虑|建议|要不要)/.test(r.content));
  const needsConfirmation=!verified && (type==="fact"||type==="judgment"||(type==="question"&&kind!=="transcript")||(type==="action"&&kind==="promise"&&!conditional));
  const assertionKind=type==="question"?"question":type==="action"?"action":verified?"event":r.assertionKind||"hypothesis";
  const state=type==="question"?(kind==="transcript"?"转写线索 · 仅供核对":"待澄清"):verified?"原条目已核":type==="action"?(conditional?"条件提议 · 非承诺":kind==="promise"?"承诺候选 · 待核":kind==="rejected"?"已拒绝 · 非承诺":kind==="unresolved"?"未定 · 非承诺":"行动建议 · 非承诺"):assertionKind==="hypothesis"?"判断 / 假设候选 · 待核":r.utteranceState==="reviewed"?"已核对发言 · 事件待核":"发言定位 · 事件待核";
  const row={id,type,verified,content:r.content,speaker:r.speaker||null,timepoint:r.timepoint||null,source_ref:r.source_ref||null,kind,state,needsConfirmation,assertionKind,utteranceState:r.utteranceState||null};
  if(type==="question")Object.assign(row,{clarificationRevision:r.revision||null,canAct:r.canAct,stale:r.stale,pauseReason:r.pauseReason});
  row.revision=hash([id,type,r.analysis_id||null,r.revision||null,r.updated_at||null,r.content,r.speaker,r.timepoint,r.kind,r.status,r.due,r.owner,verified,r.speech_note||null]);
  return row;
}
export function groupDecisionCandidates({sessionId,facts=[],judgments=[],actions=[],questions=[],contentMd="",segments=[],analysisId=null}) {
  if(!nonempty(sessionId))throw new Error("sessionId required");
  const map=new Map(),seen=new Set();
  const aiIssues=readAiDecisionIssues(contentMd,segments);
  const empty=()=>({fact:0,judgment:0,action:0,question:0,confirmation:0});
  const aiGroups=new Map(aiIssues.map((i,order)=>{
    const category="ai:"+hash(i.titleKey);
    return [i,{id:"dg_"+hash([sessionId,category]),category,title:i.title,question:i.question,
      why:"本场诊断报告的工作入口；原话已按说话人、时间和原词定位，不代表事件已核实",
      anchors:i.anchors.map(({seconds,speaker,quote})=>({seconds,speaker,quote})),
      counts:empty(),rows:[],ai:true,order}];
  }));
  for(const g of aiGroups.values())map.set(g.category,g);
  for(const [type,rows] of [["fact",facts],["judgment",judgments],["action",actions],["question",questions]])for(const r of rows){
    const row=candidate(type,r,sessionId);
    if(!row||seen.has(type+":"+row.id))continue;
    seen.add(type+":"+row.id);
    const ai=matchingAiIssue(row,aiIssues), aiGroup=aiGroups.get(ai);
    if(aiGroup){
      aiGroup.rows.push({...row,reason:"与本议题的原话定位和内容，或业务待答问题措辞匹配；非核实。"});
      aiGroup.counts[type]++; if(row.needsConfirmation)aiGroup.counts.confirmation++;
      continue;
    }
    const {rule,reason}=classify(row),[category,title,question]=rule;
    if(!map.has(category))map.set(category,{id:"dg_"+hash([sessionId,category]),category,title,question,
      why:category==="unclassified"?"无明确词或多个议题同样匹配。仅供逐条检查。":"仅按候选文字中的类别或主题词分组；不是事实结论或证据关联。",counts:{fact:0,judgment:0,action:0,question:0,confirmation:0},rows:[]});
    const g=map.get(category);
    g.rows.push({...row,reason});g.counts[type]++;if(row.needsConfirmation)g.counts.confirmation++;
  }
  const groups=[...map.values()].map(g=>{
    const business=g.rows.filter(r=>r.type==="question"&&r.kind==="business").length;
    const pendingPromise=g.rows.filter(r=>r.type==="action"&&r.kind==="promise"&&r.needsConfirmation).length;
    const queue=["identity","transcript"].includes(g.category);
    const priority=g.category==="unclassified"?-1:queue?-2:business*7+pendingPromise*5+Math.min(g.counts.confirmation,8)+Math.min(g.counts.action,5);
    const revision=hash([analysisId,g.title,g.question,g.anchors||null,g.rows.map(r=>[r.type,r.id,r.revision]).sort()]);
    return {...g,priority,revision,queue};
  }).sort((a,b)=>Number(!!b.ai)-Number(!!a.ai)||(a.ai&&b.ai?a.order-b.order:b.priority-a.priority||a.category.localeCompare(b.category,"en")));
  const total=groups.reduce((s,g)=>s+g.rows.length,0);
  const aiCount=aiGroups.size;
  const priorityCount=aiCount||Math.min(5,groups.filter(g=>g.priority>=0).length);
  return {sessionId,total,priorityCount,groups,confirmationQueue:groups.flatMap(g=>g.rows.filter(r=>r.type==="question"&&r.needsConfirmation).map(r=>({...r,category:g.category,groupId:g.id}))),counts:groups.reduce((counts,g)=>{for(const k of Object.keys(g.counts))counts[k]=(counts[k]||0)+g.counts[k];return counts;},{fact:0,judgment:0,action:0,question:0,confirmation:0})};
}

export function sessionDecisionDesk(sessionId,db=openDb()){
  const session=db.prepare("SELECT * FROM sessions WHERE id=?").get(sessionId);
  if(!session)return null;
  const analysis=session.current_analysis_id ? db.prepare("SELECT id,version,content_md,status FROM analyses WHERE id=? AND session_id=?").get(session.current_analysis_id,sessionId):db.prepare("SELECT id,version,content_md,status FROM analyses WHERE session_id=? AND status='committed' AND content_md IS NOT NULL ORDER BY version DESC LIMIT 1").get(sessionId);
  const current={};
  const segments=parsedTranscriptOf(session)?.segments || [];
  const match=speakerMatcher(db,sessionId,segments);
  const starts=new Set(segments.map(s=>s.seconds));
  for(const table of ["facts","judgments","actions"]){
    const verified=new Set(reviewedRows(db,table,sessionId).map(r=>r.id));
    const rows=analysis?db.prepare(`SELECT * FROM ${table} WHERE session_id=? AND analysis_id=? AND coalesce(draft_state,'')!='superseded' ORDER BY created_at,id`).all(sessionId,analysis.id):[];
    current[table]=(table==="actions"?projectActions(db,rows):rows).map(r=>{
      const checked=verified.has(r.id), {matched}=resolveReferences(table,r,segments,{starts});
      let speechCheck=null;try{speechCheck=JSON.parse(r.speech_note||"null")}catch{}
      const classification=utteranceClassification(table,{...r,local_only:localOnlyReason(table,r),speechCheck},matched,checked,match);
      return {...r,verified:checked,...classification};
    });
  }
  const questions=(listSessionClarifications(sessionId,db).items||[])
    .filter(r=>!r.historical).map(r=>({...r,analysis_id:r.analysisId,updated_at:r.decided_at}));
  const desk=groupDecisionCandidates({sessionId,...current,questions,contentMd:analysis?.content_md,segments,analysisId:analysis?.id});
  return {...desk,analysisId:analysis?.id||null,readOnly:Boolean(session.archived_at||session.temporary_view||!analysis||analysis.status!=="committed")};
}
