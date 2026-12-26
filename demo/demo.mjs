import assert from "node:assert/strict";
import {mkdtempSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";

const home=realpathSync(mkdtempSync(join(tmpdir(),"cdd-workshop-")));
const port=Number(process.argv[2]||18821);
assert.ok(Number.isSafeInteger(port)&&port>=1024&&port<=65535);
for(const name of Object.keys(process.env))if(name.startsWith("CDD_"))delete process.env[name];
Object.assign(process.env,{
  CDD_PORT:String(port),CDD_AGY_CONFIGURED:"0",CDD_DEMO:"1",
  CDD_CONFIG:fileURLToPath(new URL("../config.example.json",import.meta.url)),CDD_DATA_DIR:home
});
const {openDb,nowIso}=await import("../runtime/db.js");
const svc=await import("../runtime/services.js");
const {changeStudy,searchPassages}=await import("../runtime/studies.js");
const {changeFeedback,feedbackContext}=await import("../runtime/feedback.js");
const {changeNotebook}=await import("../runtime/notebooks.js");
const {getCoach,saveCoach}=await import("../runtime/coach.js");
const db=openDb();
assert.equal(realpathSync(db.prepare("PRAGMA database_list").get().file),join(home,"dashboard.sqlite"));
const day=ago=>{const d=new Date();d.setDate(d.getDate()-ago);return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(x=>String(x).padStart(2,"0")).join("-");};
const samples=[
  ["许澄","客户交付","从样品到量产","上回交付为什么要改三次？是需求改了吗？","第一次交接时客户才看样品，标签返工了两轮。","下一次，你希望先改变什么？","我想先让客户在图纸上圈出要改的地方。"],
  ["林朔","产品设计","设计评审的另一种走法","请挑一次顺利的交接，从准备说起。","第二批没有返工。交接前客户已经签了图纸，当天就发货了。","你觉得还可能有哪些不同？","那单用的是旧材料，验收过程本来就短。"],
  ["简宁","车间运营","排班和带教","新同事准备好了吗？排班能排开吗？","上周两个人都在带教，我那条线有一班没排满。","能从最近一班的情况说起吗？","培训跟出货撞在一起了。是否调整优先级还没决定。"],
  ["杜言","产品设计","评审里的不同声音","上周评审你为什么没有反对？","我担心图纸还没定稿，先单独发了反馈。不能推断别人都跟我一样。","什么场合你会直接说？","上次轮流讲建议时，我就提了。"],
  ["肖若","客户交付","谁来决定补寄","上一单需要补寄时，你做了什么？","我先找主管审批。客户等了半天，我当时不清楚授权范围。","如果再来一次，你希望怎么处理？","交接前我想先看可直接决定的清单。有没有制度我还没查。"],
  ["秦川","车间运营","验收标准与交接","最近一次交接，现场发生了什么？","图纸签了，验收还是多等了一天。客户临时改了收货地点。","能再说说时间顺序吗？谁看到了变更？","我周四早上才看到消息，只知道我这一班的情况。"]
];
svc.importRosterText("工号,姓名,一级部门,二级部门\n"+samples.map(([name,dept],i)=>`DEMO${200+i},${name},${dept},示例组`).join("\n")+"\nDEMO209,唐心,产品设计,示例组\nDEMO210,严白,客户交付,示例组\nDEMO211,温凛,客户交付,示例组");
const ids=[];
for(const [i,[name,,topic,ask,reply,follow,answer]] of samples.entries()){
  const date=day((samples.length-i)*3);
  const {session}=svc.importTranscript({
    title:`【模拟】${topic}`,date,filename:"fiction.txt",
    content:`文字记录:\n访谈人 00:00\n${ask}\n${name} 00:09\n${reply}\n访谈人 00:33\n${follow}\n${name} 00:39\n${answer}`
  });
  ids.push(session.id);
  const md=`## 1. 结论
本页为手写演示样例，未经核实。先看${name}在本场描述的范围。
### 待决策议题
1. **${topic}**
   - **需 访谈人 回答**：要向谁核对${topic}的具体情况？
   - **【原文发言】**：${name}（00:09）：「${reply}」
   - **【待核业务事件】**：回看相应记录。
   - **【AI 待验证假设】**：仅供演示，无已核实结论。

## 2. 业务事实
### ${name} 说的
- **事实**：${name}说「${reply}」（00:09）。
- **判断**：${name}补充「${answer}」（00:39）。

## 3. 人性洞察
- **可核实问题**：回到那一刻，你当时最在意的是什么？

## 4. 访谈人 需要关注的
### 当场答应过什么
无

## 5. Action
无

## 7. 待核
### 业务事实待核
- ${topic}还缺哪些独立记录？（00:09）`;
  const aid="an_demo"+i;
  db.prepare("INSERT INTO analyses(id,session_id,version,status,content_md,prompt_version,created_at) VALUES(?,?,1,'draft',?,'prompt-v13',?)").run(aid,session.id,md,nowIso());
  svc.extractFactsAndJudgments(session.id,md,{analysisId:aid,version:1});
  svc.afterAnalysisPeoplePipeline(session.id,md);
  assert.ok(svc.commitSessionToRollup(session.id,{analysisId:aid}).ok);
}
function create(title,lens,sources,notes,due){
  let s=changeStudy({op:"create",lens,title}).study;
  for(const [index,role] of sources){
    const t=searchPassages({sessionId:ids[index],segment:1}).rows[0];
    s=changeStudy({op:"passage",id:s.id,revision:s.revision,role,...t}).study;
  }
  assert.ok(changeStudy({op:"edit",id:s.id,revision:s.revision,title,notes,due}).ok);
  return s.id;
}
const studyId=create("客户提前确认图纸，能减少多少返工？","business",[[0,"signal"],[1,"context"],[5,"contrast"]],{
  impact:"有两次返工的口述，也有签图后依然延迟的例子。先分开核对返工和等待。",need:"交付同事希望先约定验收口径。设计和现场是否有相同需要？",
  alternative:"可能是材料成熟度、收货变更影响了结果。要对照相同批量与产品。",question:"上次没有返工的订单，和需要返工的那次，哪些地方不同？",
  test:"用两批同规格订单，在生产前安排一次十分钟图纸确认。",measure:"核对每批返工轮数和等待小时。若增加等待，暂停试行。",owner:"演示协调人"
},day(0));
create("什么样的评审更容易听到不同意见？","people",[[3,"context"]],{
  need:"单独反馈和会上表达，都可能是主动选择。还需要核对当事人当时的考虑。",
  question:"能带我回到一次你愿意当面提出异议的讨论吗？"
});
const notebook=changeNotebook({op:"create",title:"样品交接的不同经历",date:day(2),rows:[{text:"客户在什么时候确认过交付标准？",asked:true,note:"只记录了个人的说法，等复访核对时间顺序。",follow:true,next:"能按时间顺序讲一次不用返工的交接吗？"},{text:"如果只能改一个动作，你希望先改什么？",asked:true,note:"私人记录，不形成行动承诺。",follow:false,next:""}]});
assert.ok(notebook.ok,notebook.message);
function feedback(index,subject,contact,nextDate,permission,note) {
  const sessionId=ids[index],ctx=feedbackContext({sessionId});
  const r=changeFeedback({op:"create",sessionId,stamp:ctx.source.stamp,subject,contact,nextDate,permission,note});
  assert.ok(r.ok,r.message);
  return r.thread;
}
feedback(4,"补寄授权范围有新进展吗？","客户交付同事",day(0),"private","先回访请对方核对理解。涉及客户的信息不对外引用。");
const waiting=feedback(0,"图纸确认改到交接前","许澄",day(2),"private","希望交接前能先看到图纸。");
assert.ok(changeFeedback({id:waiting.id,revision:waiting.revision,op:"shared",checked:true,nextDate:day(-2),note:"已说明下批次的试行流程，约在试行后聊一次。"}).ok);
feedback(3,"评审会上怎样征集不同意见","设计团队代表",day(-4),"ask","先确认是否愿意让我带到会上谈。");
const c=getCoach({sessionId:ids[4]}).current;
assert.ok(saveCoach({mode:"plan",sessionId:c.id,speaker:c.speaker,sourceHash:c.sourceHash,revision:c.revision,exercise:"one"}).ok);
const {getJourney,changeJourney}=await import("../runtime/journey.js");
const personId=db.prepare("SELECT id FROM people WHERE employee_id='DEMO203'").get().id;
const moments=getJourney(personId);
assert.equal(moments.rows.length,2);
const savedMoment=changeJourney({op:"save",personId,workspaceId:moments.workspaceId,stamp:moments.stamp,
  revision:0,checked:true,clips:moments.rows.map(x=>x.version),
  title:"什么时候愿意当面提不同意见？",context:"一次图纸还没定稿，一次会上轮流讲建议。同场口述，尚不清楚两次是否可比。",
  choices:"当场说明或单独联系。还需要问当时是否掌握足够材料。",
  alternative:"也可能与议题成熟度有关，不能单凭发言场合判断个人意愿。",
  question:"把那两次经历放在一起看，什么因素影响了你当时的选择？"});
assert.ok(savedMoment.ok,savedMoment.message);
const {seedPlanning}=await import("./planning-sample.js");
seedPlanning(studyId,ids,day);
const {getRounds,changeRounds}=await import("../runtime/rounds.js");
let round=getRounds(studyId);
const linkRound=body=>{
  round=changeRounds({studyId,version:round.version,workspaceId:round.workspaceId,...body});
  assert.ok(round.ok,round.message);
};
linkRound({op:"design",questions:["回到最近一次交接，当时客户确认了什么？之后发生了什么？","从交接到发货，哪里出现过变化？","如果重来一次，哪一步你想换一种做法？"]});
for(const r of round.rows.filter(r=>r.state==="heard"))
  linkRound({op:"match",slotId:r.id,questionId:round.questions[0].id,clip:r.clip,checked:true});
const {getHypotheses,changeHypotheses}=await import("../runtime/hypotheses.js");
const demo=getHypotheses(studyId);
const comparison=changeHypotheses({studyId,revision:0,workspaceId:demo.workspaceId,stamp:demo.stamp,body:{
  first:"确认图纸的时点可能影响标签返工。",second:"材料是否熟悉也可能影响返工。",
  expectFirst:"同样的材料和订单，提前签图仍重复返工。",expectSecond:"使用旧材料的订单，在晚确认图纸时也反复修改标签。",
  distinguish:"找两单同规格、同材料的订单，看客户第一次提出标签变更的时间。",
  next:"先问交付同事最近一次改标签的经过，再对照图纸记录和返工单。",
  marks:demo.passages.filter(p=>p.sessionId===ids[1]||p.sessionId===ids[5]).map(p=>p.sessionId===ids[1]?
    {ref:p.ref,first:"fit",second:"unknown",note:"只凭这一次当天发货，分不清提前签图与材料是否熟悉的作用。",checked:true}:
    {ref:p.ref,first:"unknown",second:"unknown",note:"等待可能发生在签图之后，等待与返工需要分开核对。",checked:true})
}});
assert.ok(comparison.ok,comparison.message);

const {getHandoffs,changeHandoff}=await import("../runtime/handoffs.js");
const handoffs=getHandoffs({study:studyId});
const quote=handoffs.choices.find(c=>c.sessionId===ids[0]);
assert.ok(quote);
const handoff=changeHandoff({studyId,id:null,revision:0,workspaceId:handoffs.workspaceId,
  stamp:handoffs.stamp,requestId:crypto.randomUUID(),body:{
    code:"样例甲",step:"首次交样",sent:"交付同事说，客户在交接时才看到样品。",received:"",
    impact:"有两轮标签返工的说法，返工单和发生时间待查。",
    counter:"提前签图后仍要修改标签的订单里，验收标准变了吗？",
    next:"先看这单的交样记录和签收时间，再请接收方描述当时收到的版本。",
    refs:[{clip:quote.version,side:"sent",mode:"unknown",origin:"",checked:true}]
  }});
assert.ok(handoff.ok,handoff.message);
assert.equal(handoff.record.paused,false);
console.log("仅含虚构样例 / 禁用外部模型 / 每次启动另建空白库");
if(process.argv[3]!=="--seed-only")await import("../runtime/server.js");
