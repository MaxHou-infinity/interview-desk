import { isSelfLabel, splitLabelParts } from "./people.js";
import { isStructuralLabel } from "./textsim.js";
import {primarySpeaker} from "./speaker-match.js";

const GENERIC_SPEAKERS = new Set(["对方", "他", "她", "他们", "她们", "未标注说话人"]);

function isUnattributed(speaker) {
  const s = String(speaker ?? "").trim();
  return !s || GENERIC_SPEAKERS.has(s);
}

export function buildLabelResolver(people = [], aliases = [], owners = null) {
  const byName = new Map();
  for (const p of people) {
    if (!byName.has(p.name)) byName.set(p.name, []);
    byName.get(p.name).push(p);
  }
  const aliasIds = new Map();
  for (const a of aliases) {
    if (!aliasIds.has(a.alias)) aliasIds.set(a.alias, new Set());
    aliasIds.get(a.alias).add(a.person_id);
  }
  const personById = new Map(people.map((p) => [p.id, p]));

  function resolve(label,sessionId) {
    const name = String(label ?? "").trim();
    if (!name || GENERIC_SPEAKERS.has(name)) return { person: null, via: null, ambiguous: false };
    if (isSelfLabel(name)) return { person: null, via: "self", ambiguous: false };
    const owner=owners?.get(sessionId)?.get(name);
    if(owner!==undefined){
      const p=personById.get(owner);
      return p ? {person:p,via:"historical",ambiguous:false} : {person:null,via:null,ambiguous:true};
    }
    const hits = byName.get(name) || [];
    if(hits.length && [...(aliasIds.get(name)||[])].some(id=>id!==hits[0].id))return {person:null,via:null,ambiguous:true};
    if (hits.length === 1) return { person: hits[0], via: "name", ambiguous: false };
    if (hits.length > 1) return { person: null, via: null, ambiguous: true };
    const ids = aliasIds.get(name);
    if (ids) {
      const arr = [...ids];
      if (arr.length === 1) {
        const p = personById.get(arr[0]);
        if (p) return { person: p, via: "confirmed_alias", ambiguous: false };
      }
      if (arr.length > 1) return { person: null, via: null, ambiguous: true };
    }
    const found=new Set();
    for (const part of splitLabelParts(name)) {
      if (GENERIC_SPEAKERS.has(part) || isSelfLabel(part)) continue;
      for(const p of byName.get(part)||[])found.add(p);
    }
    if(found.size>1)return {person:null,via:null,ambiguous:true};
    if(found.size===1)return {person:found.values().next().value,via:"name_in_label",ambiguous:false};
    return { person: null, via: null, ambiguous: false };
  }

  function key(label) {
    if (!label) return "未标注说话人";
    if (isSelfLabel(label)) return "访谈人";
    const r = resolve(label);
    return r.person ? r.person.name : label;
  }

  function aliasesOf(personId) {
    return aliases.filter((a) => a.person_id === personId).map((a) => a.alias);
  }

  const shared = name => (byName.get(name)?.length || 0) > 1;

  const personKey = person => shared(person.name)||personById.has(person.name) ? person.id : person.name;
  return { resolve, key, personById, aliasesOf, shared, personKey };
}

export function speakerGroupKey(resolver,label,sessionId){
  const match=resolver.resolve(label,sessionId);
  if(match.ambiguous||resolver.shared(label)||resolver.shared(match.person?.name)||
    resolver.personById.has(label)||splitLabelParts(label).some(resolver.shared))return null;
  return match.person?resolver.personKey(match.person):resolver.key(label);
}

export function nameDerivedLink(role) {
  return ["speaker_exact","speaker_name_in_label","speaker_edited","legacy_title_exact"].includes(role);
}

function deptKeyOf(row) {
  return `${row.dept_l1 || "未分部门"}/${row.dept_l2 || "-"}`;
}

export function createRecordResolver(input,resolver=buildLabelResolver(input.people,input.aliases,input.owners)){
  const attending=new Map(),cache=new Map();
  for(const link of input.links||[]){
    if(link.role==="unlabeled_assigned")continue;
    if(!attending.has(link.session_id))attending.set(link.session_id,new Map());
    attending.get(link.session_id).set(link.person_id,link.role);
  }
  const unassigned={key:"未标注说话人",person:null,dept:null};
  const assigned=p=>({key:resolver.personKey(p),person:p,dept:p.dept_l1?deptKeyOf(p):null});
  return row=>{
    const label=row.speaker?.trim();
    if(isUnattributed(label)||row.origin==="clarification")return unassigned;
    const sid=row.session_id,links=attending.get(sid);
    if(row.attributedPersonId){
      const p=resolver.personById.get(row.attributedPersonId);
      return p&&links?.has(p.id)?assigned(p):unassigned;
    }
    if(!cache.has(sid))cache.set(sid,new Map());
    const known=cache.get(sid);
    if(known.has(label))return known.get(label);
    const {person,via,ambiguous}=resolver.resolve(label,sid);
    let result=unassigned;
    if(person&&links?.has(person.id)){
      const role=links.get(person.id);
      const shared=resolver.shared(label)||resolver.shared(person.name)||splitLabelParts(label).some(resolver.shared);
      const local=via==="historical"&&(role==="speaker_assigned"||input.confirmedOwner?.(sid,person,label));
      if(local||!shared&&(via==="name"||via==="historical"||via==="name_in_label"&&primarySpeaker(label)===person.name))
        result=assigned(person);
    }else if(!ambiguous&&!person&&!resolver.personById.has(label)&&!resolver.shared(label)){
      result={key:via==="self"?"访谈人":label,self:via==="self",person:null,dept:null};
    }
    known.set(label,result);
    return result;
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function enrichRelated(content, items, textEngine, opts = {}) {
  if (!textEngine || typeof textEngine.findRelatedPairs !== "function") return;
  try {
    const sourceItems = opts.speakerOnly ? items.filter((x) => x.attribution !== "session") : items;
    const all = sourceItems.map((x, i) => ({
      index: i, content: x.content, speaker: x.speaker, session_id: x.session_id, date: x.date, title: x.session || x.title, id: x.id,
    }));
    const pairs = textEngine.findRelatedPairs(all, { threshold: 0.5, maxPairs: 28 }) || [];

    if (opts.topics !== false && typeof textEngine.findTopicPairs === "function") {
      const seen = new Set(pairs.map((p) => (p.a < p.b ? p.a + ":" + p.b : p.b + ":" + p.a)));
      const topics = textEngine.findTopicPairs(all, { threshold: 0.1, maxPairs: 16 }) || [];
      for (const p of topics) {
        const k = p.a < p.b ? p.a + ":" + p.b : p.b + ":" + p.a;
        if (!seen.has(k)) { seen.add(k); pairs.push(p); }
      }
    }
    content.related = pairs.map((p) => ({
      a: all[p.a], b: all[p.b], similarity: p.similarity, relation: p.relation, reason: p.reason, topic: Boolean(p.topic),
    }));
    content.conflictCandidates = content.related.filter((p) => String(p.relation).startsWith("conflict"));
    content.relatedNote = "机器只比对文字。跨场出现的相似说法可能是转述，请核对原始来源和表述方向。";
  } catch {
    content.related = [];
    content.conflictCandidates = [];
  }
}

function enrichTopics(content, items, textEngine, stopNames = []) {
  if (!textEngine || typeof textEngine.keyphrases !== "function") return;
  try {
    const texts = items.map((x) => [x.title, x.content].filter(Boolean).join("。"));
    content.topics = textEngine.keyphrases(texts, { top: 10, stop: [...stopNames, "访谈人", "访谈者"] }) || [];
  } catch {
    content.topics = [];
  }
}

export function buildViews(input) {
  const scoring = input.scoring;
  const sessions = input.sessions || [];
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const inSet = (row) => sessionById.has(row.session_id);

  const facts = (input.facts || []).filter(inSet).filter((f) => !isStructuralLabel(f.content));
  const judgments = (input.judgments || []).filter(inSet).filter((j) => !isStructuralLabel(j.content));
  const actions = (input.actions || []).filter(inSet);
  const scores = (input.scores || []).filter(inSet);
  const people = input.people || [];
  const aliases = input.aliases || [];
  const talkRatios = input.talkRatios || {};
  const sandbox = Boolean(input.sandbox);
  const legacySessionIds = new Set(input.legacySessionIds || []);
  const textEngine = input.textEngine || null;
  const resolver = buildLabelResolver(people, aliases, input.owners);
  const { personById } = resolver;
  const links = (input.links || []).filter(inSet).filter(l=>l.role!=="unlabeled_assigned").filter(l=>
    !resolver.shared(personById.get(l.person_id)?.name) || !nameDerivedLink(l.role));

  const withSession = (row) => {
    const s = sessionById.get(row.session_id) || {};
    return {
      id: row.id,
      session_id: row.session_id,
      date: s.date || null,
      session: s.title || null,
      content: row.content,
      title: row.title || null,
      speaker: row.speaker || null,
      kind: row.kind || null,
      timepoint: row.timepoint || null,
      source_ref: row.source_ref || null,
      dept_tag: row.dept_tag || null,
      origin: row.origin || "analysis",
      human_edited: Number(row.human_edited) === 1,
      legacy: legacySessionIds.has(row.session_id),
    };
  };

  const byDim = {};
  const scoresBySession = new Map();
  for (const sc of scores) {
    if (!scoresBySession.has(sc.session_id)) scoresBySession.set(sc.session_id, []);
    scoresBySession.get(sc.session_id).push(sc);
    const s = sessionById.get(sc.session_id) || {};
    (byDim[sc.dimension] ||= []).push({
      dimension: sc.dimension,
      score: sc.score,
      date: s.date || null,
      title: s.title || null,
      session_id: sc.session_id,
      legacy: legacySessionIds.has(sc.session_id),
    });
  }

  const perSessionTotals = sessions.map((s) => {
    const rows = scoresBySession.get(s.id) || [];
    return {
      session_id: s.id,
      date: s.date,
      title: s.title,
      legacy: legacySessionIds.has(s.id),
      total: scoring.computeWeightedTotal(rows),
    };
  });

  const fixed = scoring.FIXED_SCORE_DIMENSIONS;
  const dimensionStats = [];
  const legacyDimensions = [];
  for (const [dim, arr] of Object.entries(byDim)) {
    const pts = arr.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    const values = pts.map((p) => Number(p.score)).filter((v) => Number.isFinite(v));
    if (!values.length) continue;
    const avg = round2(values.reduce((a, b) => a + b, 0) / values.length);
    const first = values[0];
    const latest = values[values.length - 1];
    const stat = {
      dimension: dim,
      count: values.length,
      avg,
      first,
      latest,
      delta: values.length >= 2 ? round2(latest - first) : null,
      min: Math.min(...values),
      max: Math.max(...values),
      series: pts,
    };
    if (fixed.includes(dim)) dimensionStats.push(stat);
    else legacyDimensions.push(stat);
  }
  dimensionStats.sort((a, b) => fixed.indexOf(a.dimension) - fixed.indexOf(b.dimension));

  const trend = perSessionTotals
    .filter((r) => r.total && r.total.status === "ok")
    .map((r) => ({ session_id: r.session_id, date: r.date, title: r.title, score: r.total.score, legacy: r.legacy }));

  let latestComplete = null;
  for (const row of perSessionTotals) {
    if (row.total?.status === "ok" &&
        (!latestComplete || String(row.date || "") >= String(latestComplete.date || ""))) {
      latestComplete = row;
    }
  }
  const radar = {
    dimensions: fixed,
    average: Object.fromEntries(dimensionStats.map((d) => [d.dimension, d.avg])),
    latest: Object.fromEntries((latestComplete?.total.breakdown || []).map(d=>[d.dimension,d.score])),
    latestSessionId: latestComplete?.session_id ?? null,
  };

  const strengths = (input.strengths || []).filter(inSet);
  const improvements = (input.improvements || []).filter(inSet);

  const actionRows = actions.filter(a=>a.ownerAssigned).map((a) => {
    const s = sessionById.get(a.session_id) || {};
    return {
      id: a.id,
      revision: a.revision,
      session_id: a.session_id,
      date: s.date || null,
      session: s.title || null,
      kind: a.kind || "other",
      content: a.content,
      owner: a.owner,ownerSelf:a.ownerSelf,ownerId:a.ownerId,ownerDept:a.ownerDept,ownerAssigned:true,
      due: a.due || null,
      status: a.status || "open",
      origin: a.origin || "analysis",
      legacy: legacySessionIds.has(a.session_id),
    };
  });
  const promises = actionRows.filter(a=>a.ownerSelf&&a.kind==="promise");
  const todoActions = actionRows.filter(a=>a.ownerSelf&&a.kind!=="promise");
  const perPerson=new Map(),perDept=new Map();
  for(const a of actionRows){
    if(!a.ownerId||a.ownerSelf)continue;
    if(!perPerson.has(a.ownerId))perPerson.set(a.ownerId,[]);
    perPerson.get(a.ownerId).push(a);
    if(!a.ownerDept)continue;
    if(!perDept.has(a.ownerDept))perDept.set(a.ownerDept,[]);
    perDept.get(a.ownerDept).push(a);
  }

  const talkSeries = sessions
    .map((s) => {
      const r = talkRatios[s.id];
      if (!r) return null;
      return {
        session_id: s.id,
        date: s.date,
        title: s.title,
        legacy: legacySessionIds.has(s.id),
        selfShare: r.selfShare,
        otherShare: r.otherShare,
        selfLabel: r.selfLabel || null,
        selfDetected: r.selfDetected !== false,
      };
    })
    .filter(Boolean);

  const weightsMeta = scoring.suggestedWeightsMeta();
  const maxContent = {
    pendingNotes: [
      weightsMeta.confirmed
        ? "加权总分使用 访谈人 已确认的占比"
        : "加权总分使用建议占比（尚未最终确认；可在设置中调整）",
      "核对来源和适用范围后再引用。",
      "编辑文字不会重新计算分数。",
    ],
    fixedDimensions: fixed,
    suggestedWeights: weightsMeta,
    weightedTotal: scoring.weightedTotalStatus(),
    sessionWeightedTotals: perSessionTotals,
    strengths,
    improvements,
    scoreSeries: byDim,
    sessionCount: sessions.length,

    sandbox,
    legacySessionCount: sessions.filter((s) => legacySessionIds.has(s.id)).length,
    trend,
    dimensionStats,
    legacyDimensions,
    legacyDimensionsNote: "旧稿维度名与固定 7 维对不上：原样保留，不折算、不改写，因此不参与加权总分。",
    radar,
    talkRatio: talkSeries,
    talkRatioNote: "发言占比按文字稿字数统计（访谈人 / 对方），是客观指标，不参与评分。",
    promises,
    actions: todoActions,
    counts: {
      strengths: strengths.length,
      improvements: improvements.length,
      promises: promises.length,
      openActions: todoActions.filter((a) => a.status === "open").length,
      scoredSessions: trend.length,
    },
  };

  const maxView = {
    subject_key: "max",
    subject_label: "访谈人 本人视角",
    content: maxContent,
    session_ids: sessions.map((s) => s.id),
  };

  const groups = new Map();
  const ensureGroup = (key) => {
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        person: null,
        facts: [],
        judgments: [],
        sessionIds: new Set(),
        linkedSessionIds: new Set(),
      });
    }
    return groups.get(key);
  };

  const linksBySession = new Map();
  for (const l of links) {
    const p = personById.get(l.person_id);
    if (!p) continue;
    if (!linksBySession.has(l.session_id)) linksBySession.set(l.session_id, []);
    linksBySession.get(l.session_id).push({ person: p, role: l.role || null });
    const g = ensureGroup(resolver.personKey(p));
    g.person = p;
    g.linkedSessionIds.add(l.session_id);
    g.sessionIds.add(l.session_id);
  }

  const resolveRecord=createRecordResolver({...input,links:(input.links||[]).filter(inSet)},resolver);
  for(const [slot,rows] of [["facts",facts],["judgments",judgments]]){
    for(const row of rows){
      const {key,person,self}=resolveRecord(row);
      const group=ensureGroup(key);
      if(person)group.person=person;
      group[slot].push({row,attribution:person||self?"speaker":"unassigned"});
      group.sessionIds.add(row.session_id);
    }
  }

  const comparisons=(facts,judgments)=>{
    if(!input.conflictLinks?.length)return [];
    const ids=new Set([...facts,...judgments].map(r=>r.id));
    return input.conflictLinks.filter(l=>l.status!=="dismissed"&&ids.has(l.a.id)&&ids.has(l.b.id));
  };
  const totalBySession = new Map(perSessionTotals.map((r) => [r.session_id, r]));
  const persons = [];
  for (const g of groups.values()) {
    const ambiguousIdentity = resolver.shared(g.person?.name);
    const subject_label = ambiguousIdentity || g.person&&g.key!==g.person.name ? g.person.name+" · "+(g.person.employee_id || "未登记工号") : g.key;
    if (input.waitingOnly) {
      persons.push({subject_key:g.key,subject_label,
        content:{person:Boolean(g.person),facts:g.facts,judgments:g.judgments}});
      continue;
    }
    const factsOut = g.facts.map(({ row, attribution }) => ({ ...withSession(row), attribution }));
    const judgmentsOut = g.judgments.map(({ row, attribution }) => ({ ...withSession(row), attribution }));
    const conflictLinks = ambiguousIdentity ? [] : comparisons(factsOut,judgmentsOut);
    const sessionList = [...g.sessionIds]
      .map((sid) => {
        const s = sessionById.get(sid);
        if (!s) return null;
        return {
          id: sid,
          date: s.date || null,
          title: s.title || null,
          legacy: legacySessionIds.has(sid),
          linked: g.linkedSessionIds.has(sid),
        };
      })
      .filter(Boolean)
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));

    const sessionActions=(perPerson.get(g.person?.id)||[]).filter(a=>g.sessionIds.has(a.session_id));
    const content = {
      pendingNotes: ["人名未确认前不自动合并"],
      ambiguousIdentity,
      person: g.person
        ? {
            id: g.person.id,
            name: g.person.name,
            employee_id: g.person.employee_id || null,
            dept_l1: g.person.dept_l1 || null,
            dept_l2: g.person.dept_l2 || null,
            from_roster: Number(g.person.from_roster) === 1,
            roster_active: g.person.roster_active == null ? true : Number(g.person.roster_active) === 1,
            aliases: resolver.aliasesOf(g.person.id),
          }
        : null,
      facts: factsOut,
      judgments: judgmentsOut,
      sessions: sessionList,
      conflictLinks,
      counts: {
        facts: factsOut.length,
        judgments: judgmentsOut.length,
        sessions: sessionList.length,
        speakerFacts: factsOut.filter((x) => x.attribution === "speaker").length,
        sessionFacts: factsOut.filter((x) => x.attribution === "session").length,
        conflictCandidates: conflictLinks.filter((l) => l.status === "candidate" || l.status === "confirmed").length,
      },
      self: g.key === "访谈人",
      maxScores: sessionList
        .map((s) => totalBySession.get(s.id))
        .filter(Boolean)
        .map((r) => ({ session_id: r.session_id, date: r.date, title: r.title, total: r.total })),
      actions: sessionActions.filter((a) => a.kind !== "promise"),
      promises: sessionActions.filter((a) => a.kind === "promise"),
      sandbox,
    };

    enrichRelated(content, [...factsOut, ...judgmentsOut], textEngine, { topics: true, speakerOnly: true });
    persons.push({
      subject_key: g.key,
      subject_label,
      content,
      session_ids: [...g.sessionIds],
    });
  }
  persons.sort((a, b) => {
    const pa = a.content.person ? 0 : 1;
    const pb = b.content.person ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return a.subject_key.localeCompare(b.subject_key, "zh-Hans-CN");
  });

  const deptLinks = [];
  for (const l of links) {
    const p = personById.get(l.person_id);
    if (!p || !p.dept_l1) continue;
    const s = sessionById.get(l.session_id) || {};
    deptLinks.push({
      session_id: l.session_id,
      date: s.date || null,
      title: s.title || null,
      dept_l1: p.dept_l1,
      dept_l2: p.dept_l2 || null,
      person_id: p.id,
      person_name: p.name,
      role: l.role || null,
    });
  }

  const byDept = {};
  const sessionDeptKeys = {};
  const registerDepartment=(link)=>{
    const key = deptKeyOf(link);
    if (!byDept[key]) {
      byDept[key] = {
        sessionIds: new Set(),
        facts: [],
        judgments: [],
        possibleConflicts: [],
        needsClarification: [],
        people: new Map(),
      };
    }
    byDept[key].sessionIds.add(link.session_id);
    byDept[key].people.set(link.person_id, { id: link.person_id, name: link.person_name, role: link.role,
      ...(resolver.shared(link.person_name)||personById.has(link.person_name) ? { ambiguousIdentity:true, employee_id:personById.get(link.person_id).employee_id } : {}) });
    return key;
  };
  for (const link of deptLinks) {
    (sessionDeptKeys[link.session_id] ||= new Set()).add(registerDepartment(link));
  }

  const pushItem = (bagList, row, extra = {}) => {
    const s = sessionById.get(row.session_id) || {};
    bagList.push({
      id: row.id,
      session_id: row.session_id,
      date: s.date || null,
      session: s.title || null,
      content: row.content,
      title: row.title || null,
      speaker: row.speaker || null,
      timepoint: row.timepoint || null,
      entity: row._entity,
      dept_tag: row.dept_tag || null,
      origin: row.origin || "analysis",
      legacy: legacySessionIds.has(row.session_id),
      ...extra,
    });
  };

  const eventDepartments=row=>{
    const {person,dept}=resolveRecord(row);
    if(!dept)return null;

    if(!linksBySession.get(row.session_id)?.some(l=>l.person.id===person.id))
      registerDepartment({...person,person_id:person.id,person_name:person.name,session_id:row.session_id,role:"event"});
    return [dept];
  };
  for (const f of facts) {
    const keys = eventDepartments(f);
    if (!keys) continue;
    if (input.waitingOnly) {
      for (const key of keys) byDept[key].facts.push({row:f});
      continue;
    }
    const row = { ...f, _entity: "fact" };
    for (const key of keys) {
      const bag = byDept[key];
      pushItem(bag.facts, row);
      if (row.dept_tag === "possible_conflict") pushItem(bag.possibleConflicts, row, { source: "max_mark" });
      if (row.dept_tag === "needs_clarification") pushItem(bag.needsClarification, row, { source: "max_mark" });
    }
  }
  for (const j of judgments) {
    const keys = eventDepartments(j);
    if (!keys) continue;
    if (input.waitingOnly) {
      for (const key of keys) byDept[key].judgments.push({row:j});
      continue;
    }
    const row = { ...j, _entity: "judgment" };
    for (const key of keys) {
      const bag = byDept[key];
      pushItem(bag.judgments, row);
      if (row.dept_tag === "possible_conflict") pushItem(bag.possibleConflicts, row, { source: "max_mark" });
      if (row.dept_tag === "needs_clarification") pushItem(bag.needsClarification, row, { source: "max_mark" });
    }
  }

  for (const item of input.pendingItems || []) {
    const keys = sessionDeptKeys[item.session_id];
    if (!keys) continue;
    for (const key of keys) {
      byDept[key].needsClarification.push({
        id: null,
        session_id: item.session_id,
        date: item.date,
        session: item.session,
        content: item.content,
        key: item.key || null,
        category: item.category || "business",
        entity: "analysis_pending",
        source: "analysis_pending",
        sourceLabel: "来自分析稿待核（尚未经 访谈人 确认）",
        dept_tag: null,
        legacy: legacySessionIds.has(item.session_id),
      });
    }
  }

  const assignedSessionIds = new Set(Object.keys(sessionDeptKeys));
  const unassigned=row=>!resolveRecord(row).dept;
  const unassignedFacts = facts.filter(unassigned);
  const unassignedJudgments = judgments.filter(unassigned);

  const deptPendingNotes = [
    "按事项核对来源。",
    "可能冲突 / 需要进一步澄清：可在单场页对已累计事实或判断标记或取消；分析稿「待核」会进入待澄清并标明来源",
    "事实与判断仅按条目对应人员归入本人部门，其他参会人的部门不计入",
  ];

  const depts = [];
  for (const [key, bag] of Object.entries(byDept)) {
    if (input.waitingOnly) {
      depts.push({subject_key:key,subject_label:key,content:{facts:bag.facts,judgments:bag.judgments}});
      continue;
    }
    const conflictLinks = comparisons(bag.facts,bag.judgments);
    const sessionList = [...bag.sessionIds]
      .map((sid) => sessionById.get(sid))
      .filter(Boolean)
      .map((s) => ({ id: s.id, date: s.date || null, title: s.title || null, legacy: legacySessionIds.has(s.id) }))
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    const content = {
      pendingNotes: deptPendingNotes,
      facts: bag.facts.map((x) => ({
        id: x.id, session_id: x.session_id, date: x.date, session: x.session, content: x.content,
        title: x.title || null, speaker: x.speaker, timepoint: x.timepoint || null, dept_tag: x.dept_tag,
        origin: x.origin || "analysis", legacy: x.legacy,
      })),
      judgments: bag.judgments.map((x) => ({
        id: x.id, session_id: x.session_id, date: x.date, session: x.session, content: x.content,
        title: x.title || null, speaker: x.speaker, timepoint: x.timepoint || null, dept_tag: x.dept_tag,
        origin: x.origin || "analysis", legacy: x.legacy,
      })),
      possibleConflicts: bag.possibleConflicts,
      needsClarification: bag.needsClarification,
      sessions: sessionList,
      people: [...bag.people.values()],
      actions:(perDept.get(key)||[]).filter(a=>bag.sessionIds.has(a.session_id)&&a.kind!=="promise"),
      promises:(perDept.get(key)||[]).filter(a=>bag.sessionIds.has(a.session_id)&&a.kind==="promise"),
      conflictLinks,
      counts: {
        facts: bag.facts.length,
        judgments: bag.judgments.length,
        sessions: sessionList.length,
        possibleConflicts: bag.possibleConflicts.length,
        needsClarification: bag.needsClarification.length,
        conflictCandidates: conflictLinks.filter((l) => l.status === "candidate" || l.status === "confirmed").length,
      },
      sandbox,
    };

    enrichRelated(content, [...content.facts, ...content.judgments], textEngine, { topics: true });
    enrichTopics(content, [...content.facts, ...content.judgments], textEngine, [...bag.people.values()].map((p) => p.name));
    depts.push({
      subject_key: key,
      subject_label: key,
      content,
      session_ids: [...bag.sessionIds],
    });
  }

  const showUnassigned = !Object.keys(byDept).length || unassignedFacts.length || unassignedJudgments.length;
  if (showUnassigned && input.waitingOnly) {
    depts.push({subject_key:"_unassigned",subject_label:"尚未关联部门的事实",
      content:{facts:unassignedFacts.map(row=>({row})),judgments:unassignedJudgments.map(row=>({row}))}});
  } else if (showUnassigned) {
    const uFacts = Object.keys(byDept).length ? unassignedFacts : facts;
    const uJudgments = Object.keys(byDept).length ? unassignedJudgments : judgments;
    const uConflicts = [];
    const uClarify = [];
    for (const f of uFacts) {
      const row = {
        id: f.id, session_id: f.session_id, date: sessionById.get(f.session_id)?.date || null,
        session: sessionById.get(f.session_id)?.title || null, content: f.content, title: f.title || null,
        speaker: f.speaker, entity: "fact", dept_tag: f.dept_tag || null, source: "max_mark",
        origin: f.origin || "analysis", legacy: legacySessionIds.has(f.session_id),
      };
      if (f.dept_tag === "possible_conflict") uConflicts.push(row);
      if (f.dept_tag === "needs_clarification") uClarify.push(row);
    }
    for (const j of uJudgments) {
      const row = {
        id: j.id, session_id: j.session_id, date: sessionById.get(j.session_id)?.date || null,
        session: sessionById.get(j.session_id)?.title || null, content: j.content, title: j.title || null,
        speaker: j.speaker, entity: "judgment", dept_tag: j.dept_tag || null, source: "max_mark",
        origin: j.origin || "analysis", legacy: legacySessionIds.has(j.session_id),
      };
      if (j.dept_tag === "possible_conflict") uConflicts.push(row);
      if (j.dept_tag === "needs_clarification") uClarify.push(row);
    }
    for (const item of input.pendingItems || []) {
      if (Object.keys(byDept).length && assignedSessionIds.has(item.session_id)) continue;
      uClarify.push({
        id: null, session_id: item.session_id, date: item.date, session: item.session, content: item.content,
        key: item.key || null, category: item.category || "business",
        entity: "analysis_pending", source: "analysis_pending",
        sourceLabel: "来自分析稿待核（尚未经 访谈人 确认）", dept_tag: null,
        legacy: legacySessionIds.has(item.session_id),
      });
    }
    const unassignedSessionIds = Object.keys(byDept).length
      ? [...new Set([...unassignedFacts, ...unassignedJudgments].map((x) => x.session_id))]
      : sessions.map((s) => s.id);
    const unassignedConflictLinks = comparisons(uFacts,uJudgments);
    depts.push({
      subject_key: "_unassigned",
      subject_label: "尚未关联部门的事实",
      content: {
        pendingNotes: [
          "未确认归属的业务记录仅在此处保留，不按参会名单分配",
          "花名册按工号区分人员。",
          "无花名册或姓名对不上时保持未关联，不猜部门",
          "以下仅列出已进入累计、但尚未挂上部门的事实；可能冲突/待澄清含人工标记与分析稿待核",
        ],
        facts: uFacts.map((x) => ({
          id: x.id, session_id: x.session_id, date: sessionById.get(x.session_id)?.date || null,
          session: sessionById.get(x.session_id)?.title || null, content: x.content, title: x.title || null,
          speaker: x.speaker, dept_tag: x.dept_tag || null, origin: x.origin || "analysis",
          legacy: legacySessionIds.has(x.session_id),
        })),
        judgments: uJudgments.map((x) => ({
          id: x.id, session_id: x.session_id, date: sessionById.get(x.session_id)?.date || null,
          session: sessionById.get(x.session_id)?.title || null, content: x.content, title: x.title || null,
          speaker: x.speaker, dept_tag: x.dept_tag || null, origin: x.origin || "analysis",
          legacy: legacySessionIds.has(x.session_id),
        })),
        possibleConflicts: uConflicts,
        needsClarification: uClarify,
        sessions: unassignedSessionIds.map((sid) => sessionById.get(sid)).filter(Boolean)
          .map((s) => ({ id: s.id, date: s.date || null, title: s.title || null, legacy: legacySessionIds.has(s.id) })),
        people: [],
        actions:[],promises:[],
        conflictLinks: unassignedConflictLinks,
        counts: {
          facts: uFacts.length,
          judgments: uJudgments.length,
          sessions: unassignedSessionIds.length,
          possibleConflicts: uConflicts.length,
          needsClarification: uClarify.length,
          conflictCandidates: unassignedConflictLinks.filter((l) => l.status === "candidate" || l.status === "confirmed").length,
        },
        sandbox,
      },
      session_ids: unassignedSessionIds,
    });
  }

  depts.sort((a, b) => {
    if (a.subject_key === "_unassigned") return 1;
    if (b.subject_key === "_unassigned") return -1;
    return a.subject_key.localeCompare(b.subject_key, "zh-Hans-CN");
  });

  return { max: maxView, persons, depts };
}
