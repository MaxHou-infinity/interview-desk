import { get, post, esc, icon, toastOk, toastErr, errMessage, busy, emit, fmtDateTime, debounce } from "../core.js";
import { render } from "../router.js";
import { emptyState } from "../components.js";

export const rosterView = {
  title: "花名册",
  subtitle: "格式已定：工号, 姓名, 一级部门, 二级部门 · 可再次导入刷新",
  async load(ctx) {
    const [roster, settings] = await Promise.all([get("/api/roster"), get("/api/settings").catch(() => ({ rosterImports: [] }))]);
    return { people: roster.people || [], departments: roster.departments || [], imports: settings.rosterImports || [], q: ctx.query };
  },
  skeleton() {
    return `<div class="stack"><div class="skeleton" style="height:200px;border-radius:15px"></div><div class="skeleton" style="height:360px;border-radius:15px"></div></div>`;
  },
  render(ctx, { people, imports, q }) {
    const search = (q.q || "").toLowerCase();
    const dept = q.dept || "";
    const status = q.status || "";
    const depts = [...new Set(people.map((p) => p.dept_l1).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    const names=new Set(), shared=new Set();
    for (const p of people) {
      if (names.has(p.name)) shared.add(p.name);
      names.add(p.name);
    }
    const rows = people.filter((p) => {
      if (search && ![p.name, p.employee_id, p.dept_l1, p.dept_l2].some((v) => String(v || "").toLowerCase().includes(search))) return false;
      if (dept && (p.dept_l1 || "") !== dept) return false;
      const fromRoster = Number(p.from_roster) === 1;
      const active = Number(p.roster_active) !== 0;
      if (status === "active" && !(fromRoster && active)) return false;
      if (status === "inactive" && !(fromRoster && !active)) return false;
      if (status === "other" && fromRoster) return false;
      return true;
    });
    const counts = {
      all: people.length,
      active: people.filter((p) => Number(p.from_roster) === 1 && Number(p.roster_active) !== 0).length,
      inactive: people.filter((p) => Number(p.from_roster) === 1 && Number(p.roster_active) === 0).length,
      other: people.filter((p) => Number(p.from_roster) !== 1).length,
    };
    return `
      <div class="stack loose">
        <div class="card">
          <div class="card-head"><h3>导入 / 刷新花名册</h3><span class="sub">只收四列：工号、姓名、一级部门、二级部门</span></div>
          <div class="card-body stack">
            <div class="dropzone" id="rosterDrop" tabindex="0" role="button" aria-label="选择或拖入花名册文件">
              <div class="dz-icon">${icon("upload", 20)}</div>
              <div class="dz-title">把 CSV / TSV / XLSX 拖到这里，或点击选择文件</div>
              <div class="dz-sub">也可以在下面粘贴；导入前会先给你看差异预检，确认后才写入</div>
              <input type="file" id="rosterFile" accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden />
            </div>
            <textarea class="textarea" id="rosterText" rows="5" placeholder="工号,姓名,一级部门,二级部门&#10;DEMO201,林朔,产品设计,示例组"></textarea>
            <div class="row">
              <span class="muted" id="rosterFileName"></span>
              <span class="spacer" style="flex:1"></span>
              <button class="btn" data-action="roster:preview">${icon("eye", 14)} 预检差异</button>
            </div>
            <div id="rosterPreview"></div>
            <div class="row roster-submit"><span class="muted" role="status" data-roster-progress></span><span class="spacer"></span>
              <button class="btn primary" data-action="roster:import" disabled>确认导入</button></div>
            <div class="banner">${icon("info", 15)}<div>请上传完整花名册。名单里没有的人将标为<strong>已不在册</strong>，原档案仍保留。姓名变化或工号再次启用时，请先核对人员归属。</div></div>
          </div>
        </div>

        <div class="card flush">
          <div class="card-head roster-head"><h3>人员</h3><span class="sub">${rows.length} / ${people.length}</span><span class="spacer"></span>
            <div class="search-input" style="max-width:240px">${icon("search", 14)}<input class="input" id="rosterQ" value="${esc(q.q || "")}" placeholder="搜姓名 / 工号 / 部门…" autocomplete="off" /></div>
            <select class="select" id="rosterDept" style="width:160px"><option value="">全部一级部门</option>${depts.map((d) => `<option value="${esc(d)}" ${d === dept ? "selected" : ""}>${esc(d)}</option>`).join("")}</select>
            <div class="seg">
              <button data-action="roster:status" data-status="" class="${status === "" ? "active" : ""}">全部 ${counts.all}</button>
              <button data-action="roster:status" data-status="active" class="${status === "active" ? "active" : ""}">在册 ${counts.active}</button>
              <button data-action="roster:status" data-status="inactive" class="${status === "inactive" ? "active" : ""}">已不在当前花名册 ${counts.inactive}</button>
              <button data-action="roster:status" data-status="other" class="${status === "other" ? "active" : ""}">非花名册 ${counts.other}</button>
            </div>
          </div>
          ${rows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>工号</th><th>姓名</th><th>一级部门</th><th>二级部门</th><th>状态</th></tr></thead><tbody>
            ${rows.map((p) => `<tr>
              <td class="mono">${esc(p.employee_id || "—")}</td>
              <td class="title"><a href="#/insights/person/${encodeURIComponent(shared.has(p.name)?p.id:p.name)}">${esc(p.name)}</a></td>
              <td>${esc(p.dept_l1 || "—")}</td>
              <td>${esc(p.dept_l2 || "—")}</td>
              <td>${Number(p.from_roster) === 1 ? (Number(p.roster_active) === 0 ? '<span class="chip warn">已不在当前花名册</span>' : '<span class="chip accent">当前花名册</span>') : '<span class="chip ghost">非花名册（由确认同一人新建）</span>'}</td>
            </tr>`).join("")}
          </tbody></table></div>` : `<div class="card-body">${emptyState({ iconName: "roster", title: "没有匹配的人员" })}</div>`}
        </div>

        <div class="card flush">
          <div class="card-head"><h3>导入记录</h3><span class="sub">${imports.length} 次</span></div>
          ${imports.length ? `<div class="list">${imports.map((r) => `<div class="list-item" style="cursor:default"><span class="dim">${icon("history", 14)}</span><div class="li-main"><div class="li-title">${esc(r.filename || "粘贴导入")} · ${r.row_count} 行</div><div class="li-sub">${esc(fmtDateTime(r.imported_at))} · ${esc(r.format_note || "")}</div></div></div>`).join("")}</div>` : `<div class="card-body">${emptyState({ title: "还没有导入记录" })}</div>`}
        </div>
      </div>`;
  },
  mount(ctx, root) {
    const drop = root.querySelector("#rosterDrop");
    const file = root.querySelector("#rosterFile");
    const label = root.querySelector("#rosterFileName");
    const importBtn = root.querySelector("[data-action='roster:import']");
    const previewBox = root.querySelector("#rosterPreview");
    const text = root.querySelector("#rosterText");
    const previewBtn=root.querySelector("[data-action='roster:preview']");
    const progress=root.querySelector("[data-roster-progress]");
    let staged=null,reviewed=null,sequence=0,saving=false;
    function reset(payload=null,name="") {
      sequence++;
      staged=payload;
      reviewed=null;
      label.textContent=name?"已选文件："+name:"";
      previewBox.innerHTML="";
      progress.textContent="";
      importBtn.disabled=true;
      previewBtn.disabled=!payload;
    }
    reset();
    async function readFile(f) {
      if(saving)return;
      reset();
      text.value="";
      const serial=sequence;
      try{
        let payload;
        if(/\.xlsx$/i.test(f.name)){
          const bytes=new Uint8Array(await f.arrayBuffer());
          let bin="";
          for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));
          payload={contentBase64:btoa(bin),filename:f.name};
        }else payload={content:await f.text(),filename:f.name};
        if(serial===sequence)reset(payload,f.name);
      }catch(err){if(serial===sequence)toastErr(errMessage(err));}
    }
    drop.addEventListener("click", () => file.click());
    drop.addEventListener("keydown",e=>{if(e.key==="Enter" || e.key===" "){e.preventDefault();file.click();}});
    drop.addEventListener("dragover",e=>{e.preventDefault();drop.classList.add("drag");});
    drop.addEventListener("dragleave",()=>drop.classList.remove("drag"));
    drop.addEventListener("drop",e=>{e.preventDefault();drop.classList.remove("drag");if(e.dataTransfer.files[0])readFile(e.dataTransfer.files[0]);});
    file.addEventListener("change",()=>{if(file.files[0])readFile(file.files[0]);});
    text.addEventListener("input",()=>{
      file.value="";
      reset(text.value.trim()?{content:text.value,filename:"pasted.csv"}:null);
    });

    function reject(err) {
      reset(staged,staged?.content===text.value?"":staged?.filename);
      previewBox.innerHTML=`<div class="banner danger" role="alert">${icon("alert",16)}<div><strong>导入被拒绝</strong><p>${esc(errMessage(err))}</p></div></div>`;
    }
    async function preview(decisions=null) {
      if(!staged || saving)return;
      const serial=++sequence;
      const basis=decisions?reviewed?.basis:undefined;
      if(!decisions){reviewed=null;previewBox.innerHTML="";}
      importBtn.disabled=true;
      progress.textContent="正在核对人员与部门…";
      try{
        const next=await post("/api/roster/preview",{...staged,basis,decisions:decisions||[]});
        if(serial!==sequence || !root.isConnected)return;
        reviewed=next;
        if(!decisions)previewBox.innerHTML=(next.choices.length?identityChoices(next.choices):"")+'<div data-roster-diff></div>';
        previewBox.querySelector("[data-roster-diff]").innerHTML=renderPreview(next);
        const badge=previewBox.querySelector(".roster-decisions .chip");
        if(badge){
          badge.textContent=next.pending?"待选择 "+next.pending+" 人":"已核对 "+next.choices.length+" 人";
          badge.className=next.pending?"chip warn":"chip accent";
        }
        progress.textContent=next.pending?"还有 "+next.pending+" 个工号需要核对":!next.rowCount?"未识别有效人员":"已核对名单，确认后才写入";
        importBtn.disabled=!next.stamp || !next.rowCount;
      } catch(err) { if(serial===sequence)reject(err); }
    }
    previewBtn.onclick=()=>preview();
    previewBox.addEventListener("change",e=>{
      if(!e.target.matches("input[type=radio]") || saving || !reviewed)return;
      const selected=[];
      for(const field of previewBox.querySelectorAll("fieldset[data-employee]")){
        const radio=field.querySelector("input:checked");
        if(radio)selected.push({employee_id:field.dataset.employee,mode:radio.value,personId:radio.dataset.person||null});
      }
      preview(selected);
    });
    importBtn.addEventListener("click",async()=>{
      if(!reviewed?.stamp || !staged || importBtn.disabled || saving)return;
      const {stamp,decisions,basis}=reviewed;
      const restore=busy(importBtn,"导入中…");
      saving=true;
      text.disabled=file.disabled=previewBtn.disabled=true;
      previewBox.inert=true;
      try{
        const r=await post("/api/roster/import",{...staged,stamp,decisions,basis});
        toastOk(`更新 ${r.updated} · 新增 ${r.inserted} · 不再在册 ${r.deactivated}`,{title:"花名册已刷新"});
        emit("status:refresh");
        if(root.isConnected)render({keepScroll:true});
      } catch(err){if(root.isConnected)reject(err);}
      finally{
        saving=false;
        text.disabled=file.disabled=false;
        previewBtn.disabled=!staged;
        previewBox.inert=false;
        restore();
        importBtn.disabled=true;
      }
    });
    const q = root.querySelector("#rosterQ");
    const push = (extra = {}) => {
      const u = new URLSearchParams(ctx.query);
      for (const [k, v] of Object.entries(extra)) { if (v) u.set(k, v); else u.delete(k); }
      const s = u.toString();
      location.hash = "#/roster" + (s ? "?" + s : "");
    };
    if (q) q.addEventListener("input", debounce(() => push({ q: q.value.trim() }), 280));
    const deptSel = root.querySelector("#rosterDept");
    if (deptSel) deptSel.addEventListener("change", () => push({ dept: deptSel.value }));
    root.querySelectorAll("[data-action='roster:status']").forEach((b) => b.addEventListener("click", () => push({ status: b.dataset.status })));
  },
};

function identityChoices(rows) {
  const dept=r=>[r.dept_l1,r.dept_l2].filter(Boolean).join(" / ")||"未登记部门";
  return `<section class="roster-decisions" aria-label="核对人员归属">
    <div class="row between"><strong>核对人员归属</strong><span class="chip warn">待选择 ${rows.length} 人</span></div>
    <p>以下工号对应的姓名有变化，或曾经停用。请逐人核对，避免把旧访谈归给新人。</p>
    ${rows.map((r,index)=>{
      const old=r.options.find(p=>p.roster_active);
      const control=(mode,id,title,note)=>`<label><input type="radio" name="owner-${index}" value="${mode}" data-person="${esc(id)}">
        <span><b>${esc(title)}</b><small>${esc(note)}</small></span></label>`;
      return `<fieldset data-employee="${esc(r.employee_id)}">
        <legend><span class="mono">${esc(r.employee_id)}</span> ${esc(old?.name||"已停用")} → ${esc(r.name)} <small>${esc(dept(r))}</small></legend>
        <div>
        ${old?control("rename",old.id,"本人改名",old.name+" · "+dept(old)+"。保留原档案，相关员工洞察转待复核。"):""}
        ${r.options.filter(p=>!p.roster_active).map(p=>control("restore",p.id,"恢复历史档案 · "+p.name,
          dept(p)+" · "+(p.created_at?p.created_at.slice(0,10)+" 建档 · ":"")+"档案尾号 "+p.id.slice(-8)
          +"。"+(p.name===r.name?"":"将同步改名并复核员工洞察。")+"原访谈继续归属该人员。")).join("")}
        ${control("new","","工号换人，另建档案","原档案和访谈保留。新人不继承原有事实、洞察和承诺。")}
        </div></fieldset>`;
    }).join("")}
  </section>`;
}

function renderPreview(r) {
  const c = r.counts || {};
  const row = (title, rows, fmt) => rows.length
    ? `<div class="group-head"><b>${title}</b><span class="num">${rows.length}</span></div>${rows.slice(0, 60).map(fmt).join("")}${rows.length > 60 ? `<div class="dim" style="font-size:12px">…另有 ${rows.length - 60} 条</div>` : ""}`
    : "";
  return `
    <div class="card pad" style="background:var(--surface-2)">
      <div class="row between"><strong>预检结果（未写入）</strong><span class="muted num">共 ${r.rowCount} 行 · 跳过 ${c.skipped || 0}</span></div>
      <div class="row" style="margin-top:8px">
        <span class="chip accent">更新 ${c.updated || 0}</span>
        <span class="chip info">新增 ${c.inserted || 0}</span>
        <span class="chip warn">标为已不在当前花名册 ${c.deactivated || 0}</span>
        <span class="chip ghost">不变 ${c.unchanged || 0}</span>
      </div>
      <div style="margin-top:10px">
        ${row("更新", r.updated || [], (x) => `<div class="diff"><div class="d-del">- ${esc(x.employee_id)} ${esc(x.oldName)}（${esc(x.oldDept || "无部门")}）</div><div class="d-add">+ ${esc(x.employee_id)} ${esc(x.newName)}（${esc(x.newDept || "无部门")}）${x.reactivated ? " · 恢复在册" : ""}</div></div>`)}
        ${row("新增", r.inserted || [], (x) => `<div class="diff"><div class="d-add">+ ${esc(x.employee_id)} ${esc(x.name)}（${esc([x.dept_l1, x.dept_l2].filter(Boolean).join("/") || "无部门")}）</div></div>`)}
        ${row("将标为已不在当前花名册", r.deactivated || [], (x) => `<div class="diff"><div class="d-del">- ${esc(x.employee_id)} ${esc(x.name)}（${esc([x.dept_l1, x.dept_l2].filter(Boolean).join("/") || "无部门")}）</div></div>`)}
      </div>
      <p class="help" style="margin-top:8px">${esc(r.note || "")}</p>
    </div>`;
}
