import { icon } from "./core.js";

const paths=[
  {name:"访谈准备",title:"准备下一场访谈",hint:"从常用场景开始，或回看上次访谈，带着问题去见面。",
    links:[["prepare","edit","制作访谈提纲"],["coach","max","复盘上次提问"],["brief","users","查看员工简报"]]},
  {name:"听不同视角",title:"同一件事，谁的经历还没听到？",hint:"先看看哪些团队的经历还没听到，再带着共同问题去访谈。",
    links:[["coverage?plan=1","scale","试排下一轮"],["rounds","message","同题走访"],["sampling","users","安排访谈"]]},
  {name:"业务讨论",title:"把分歧带回业务现场",hint:"用两种解释检验手头的材料，再选一项变化跟踪效果。",
    links:[["studies","book","专题与讨论稿"],["agreements","target","业务约定"],["measures","scale","业务观察"]]},
  {name:"管理复盘",title:"下次谈话，我想改变什么？",hint:"回到问答现场，看哪句追问让对方补充了具体经历。",
    links:[["growth","max","看自己的变化"],["echo","message","复述与纠偏"],["practice","target","练习复测"]]}
];
let selected=0;
function panel(){
  const p=paths[selected];
  return `<h2>${p.title}</h2><p>${p.hint}</p><div class="row">
    ${p.links.map(([key,glyph,label],i)=>`<a class="btn${i?"":" primary"}" href="#/${key}">${icon(glyph,16)} ${label}</a>`).join("")}
  </div>`;
}
export function deskPaths(){
  return `<section class="desk-intro">
    <div><div role="tablist" class="desk-paths" aria-label="当前工作">${paths.map(({name},i)=>
      `<button id="desk-path-${i}" type="button" role="tab" aria-controls="deskPath" aria-selected="${i===selected}" tabindex="${i===selected?0:-1}">${name}</button>`).join("")}</div>
      <div role="tabpanel" id="deskPath" aria-labelledby="desk-path-${selected}">${panel()}</div></div>
    <a class="desk-map" href="#/start">${icon("split",15)} 工作地图 <span>·</span> 案例练习</a>
    <img src="/interview.svg" alt="" />
  </section>`;
}
export function mountPaths(root){
  const tabs=[...root.querySelectorAll(".desk-paths button")],target=root.querySelector("#deskPath");
  function select(i){
    selected=i;
    tabs.forEach((t,j)=>{t.tabIndex=i===j?0:-1;t.setAttribute("aria-selected",String(i===j));});
    target.setAttribute("aria-labelledby",tabs[i].id);
    target.innerHTML=panel();
    tabs[i].focus({preventScroll:true});
  }
  tabs.forEach((tab,i)=>{
    tab.onclick=()=>select(i);
    tab.onkeydown=e=>{
      const keys={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1};
      if(e.altKey||e.metaKey||e.ctrlKey||!Object.hasOwn(keys,e.key))return;
      e.preventDefault();select(keys[e.key]);
    };
  });
}
