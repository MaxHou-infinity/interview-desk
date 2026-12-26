import {esc,openModal,state} from "./core.js";

const approaches=[
  ["核对理解","把我的解读暂时放下，给对方纠正我的机会。","刚才我可能听偏了。你希望我怎么理解那一段？","原来的回应中，有哪些细节改变了我的理解？"],
  ["倾听顾虑","让对方自己说出在意什么，别替对方命名情绪。","在那次交接中，对你最重要的是什么？","对方主动表达的需要和我替对方设想的需要，分别是什么？"],
  ["支持自主","把想给的答案先留一轮，听听对方希望自己决定什么。","如果下一步由你安排，你想从哪里开始？","我给了选择空间吗？谁来定、谁来做还要确认什么？"],
  ["接住异议","允许对方不同意，也允许对方不当场表态。","如果你愿意说，哪一点和你看到的不一样？","当对方纠正或拒绝时，我接下来做了什么？"],
  ["查找反例","暂时放下最顺手的因果解释，找一次结果相反的经历。","能回想一次条件相似、结果却不同的情况吗？","还差哪些条件没对齐？原话能说明的是哪一段经历？"]
];
const plain=(turn,label)=>turn?.speaker?`<div class="replay-turn">
  <p>${esc(label)}　·　${esc(turn.speaker)}　${esc(turn.timecode||"")}</p>
  <blockquote>${esc(turn.text)}</blockquote></div>`:"";

export function rehearse(c,initial,reload,trigger){
  if(!c.ready || !c.sourceHash || c.turns[initial]?.speaker!==c.speaker)return;
  const options=c.turns.flatMap((t,i)=>t.speaker===c.speaker?[`<option value="${i}" ${i===initial?"selected":""}>
    第 ${i+1} 轮　${esc(t.timecode||"")}　${esc(t.text.slice(0,26))}${t.text.length>26?"…":""}</option>`]:[]).join("");
  return openModal({
    title:"重练这一句",size:"lg",
    body:`<div class="replay">
      <label>选择我当时的一轮发言<select class="input" data-round>${options}</select></label>
      <div class="replay-grid">
        <section><div data-original></div><div data-response></div></section>
        <section>
          <label>我想练什么<select class="input" data-angle>${approaches.map(([name],i)=>`<option value="${i}">${name}</option>`).join("")}</select></label>
          <p data-tip></p>
          <label>如果再问一次<textarea class="input" rows="4" maxlength="800" spellcheck="false" autocomplete="off" data-rewrite placeholder="试着用自己的话，只问一个问题。"></textarea></label>
          <details><summary>看看示例问法</summary><p data-example></p></details>
          <button type="button" class="btn primary" data-compare>对照当时的回应</button>
          <p class="help" data-notice role="status"></p>
        </section>
      </div>
      <p class="help" data-store></p>
    </div>`,
    onClose:()=>trigger?.isConnected && trigger.focus({preventScroll:true}),
    onMount(dialog){
      const q=s=>dialog.querySelector(s),round=q("[data-round]"),angle=q("[data-angle]"),
        input=q("[data-rewrite]"),compare=q("[data-compare]"),notice=q("[data-notice]");
      const storage=()=>`cdd.rehearsal.v2:${state.workspaceId}:${c.id}:${c.sourceHash}:${round.value}`;
      const hint="改写仅暂存在此标签页，不改动原话，不进入员工资料、简报和模型。";
      const unavailable="此标签页暂存不可用，关闭前请自行保留改写。";
      let seq=0;
      function refresh(){
        seq++;
        q("[data-response]").replaceChildren();
        notice.textContent="";
        compare.disabled=!input.value.trim();
        q("[data-tip]").textContent=approaches[angle.selectedIndex][1];
        q("[data-example]").textContent=approaches[angle.selectedIndex][2];
      }
      function select(){
        const index=Number(round.value);
        q("[data-original]").innerHTML=plain(c.turns[index-1],"前一轮")+plain(c.turns[index],"我的原话");
        input.value="";
        angle.selectedIndex=0;
        q("[data-store]").textContent=hint;
        try {
          const draft=JSON.parse(sessionStorage.getItem(storage()));
          if(typeof draft?.text==="string" && approaches[draft.angle]){
            input.value=draft.text;
            angle.selectedIndex=draft.angle;
          }
        }catch{q("[data-store]").textContent=unavailable;}
        refresh();
      }
      function save(){
        refresh();
        try {
          sessionStorage.setItem(storage(),JSON.stringify({angle:angle.selectedIndex,text:input.value}));
          q("[data-store]").textContent=hint;
        }catch{q("[data-store]").textContent=unavailable;}
      }
      round.onchange=select;angle.onchange=save;input.oninput=save;
      compare.onclick=async()=>{
        if(compare.disabled)return;
        const request=++seq;
        compare.disabled=true;
        try {
          const current=(await reload())?.current;
          if(request!==seq||!dialog.isConnected)return;
          if(!current?.ready || current.id!==c.id || current.sourceHash!==c.sourceHash || current.speaker!==c.speaker){
            notice.textContent="原稿或说话人已变化。请刷新后重新选段。";
            return;
          }
          const i=Number(round.value), next=current.turns[i+1],following=current.turns[i+2];
          q("[data-response]").innerHTML=`<div class="replay-actual" tabindex="-1">
            ${next?.speaker && next.speaker!==c.speaker ? plain(next,"原话之后的回应")+
              (following?.speaker===c.speaker?plain(following,"我接着说"):"") :
              "<p>没有可对照的相邻署名回应。</p>"}
            <p>这里只回放当时的对话。改写后的效果要在下次交流中观察。</p></div>`;
          notice.textContent=approaches[angle.selectedIndex][3];
          q(".replay-actual").focus({preventScroll:true});
        }catch{if(request===seq){notice.textContent="未能重新核对原稿，请重试。";compare.disabled=false;}}
      };
      select();
    }
  });
}
