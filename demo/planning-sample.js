import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {getSampling,changeSampling} from "../runtime/sampling.js";
import {getPractice,changePractice} from "../runtime/practice.js";
import {listMeasures,changeMeasure} from "../runtime/measures.js";
import {plan,records,review} from "./metrics.js";
export function seedPlanning(studyId,ids,day){
  const d=getSampling(studyId);
  const input={workspaceId:d.workspaceId,topicVersion:d.topic.version,studyId};
  for(const [role,question,name,date,heard] of [
    ["operator","上一次交接需要补做什么？","许澄",day(7),true],
    ["contrast","哪次完成图纸确认，仍然有等待？","秦川",day(1),true],
    ["recipient","接到新图纸的第一步要核对什么？","唐心",day(0),false],
    ["decision","上一次谁在交期和质量之间作了取舍？",null,day(-5),false]
  ]){
    const id=randomUUID(),who=d.people.find(p=>p.name===name);
    const c=changeSampling({...input,id,op:"create",role,question,personId:who?.id||null,personVersion:who?.version,due:date});
    assert.ok(c.ok,c.message);
    if(heard){
      const clip=d.choices.find(x=>x.personId===who.id);
      assert.ok(clip,"演示原话必须能归属给参与者");
      const h=changeSampling({...input,id,op:"hear",revision:1,clip:clip.version,checked:true});
      assert.ok(h.ok,h.message);
    }
  }
  const p=getPractice({sessionId:ids[0],after:ids[1]});
  const pick=s=>({id:s.id,index:s.pairs[0].index,version:s.version});
  const pair=changePractice({before:pick(p.before),after:pick(p.after),notes:{
    goal:"一次只问一件事",beforeChoice:"我先给出一种解释，留给对方的选择较少。",
    afterChoice:"我让对方自己挑一次经历。",next:"问完第一句，等例子讲完再继续。"}});
  assert.ok(pair.ok,pair.message);
  const stamp=listMeasures(studyId).study.stamp;
  let card=changeMeasure({op:"create",stamp,studyId,plan:{...plan,change:"试行交接前确认图纸",
    beforeFrom:day(31),beforeTo:day(18),afterFrom:day(17),afterTo:day(4)}});
  assert.ok(card.ok,card.message);
  for(const event of [{op:"freeze"},{op:"record",records:{...records,after:{...records.after,guard:{total:"910",n:"100"}}}},{op:"review",review}]){
    card=changeMeasure({stamp,id:card.card.id,revision:card.card.revision,...event});
    assert.ok(card.ok,card.message);
  }
}
