import { openDb, getSetting, setSetting, nowIso } from "./db.js";

import { FIXED_SCORE_DIMENSIONS } from "./dimensions.js";
export { FIXED_SCORE_DIMENSIONS };

export const SUGGESTED_SCORE_WEIGHTS = {
  "信任与关系": 0.15,
  "倾听与好奇": 0.20,
  "让对方多说": 0.10,
  "当下觉察与跟随": 0.15,
  "分寸与自我管理": 0.10,
  "推进行动与深化学习": 0.20,
  "风险敏感度": 0.10,
};

const WEIGHTS_KEY = "score_weights";

export function validateWeights(weights) {
  if (!weights || typeof weights !== "object") {
    return { ok: false, weights: null, message: "占比必须是对象" };
  }
  const keys = Object.keys(weights);
  const unknown = keys.filter((k) => !FIXED_SCORE_DIMENSIONS.includes(k));
  const missing = FIXED_SCORE_DIMENSIONS.filter((d) => !(d in weights));
  if (unknown.length || missing.length) {
    return {
      ok: false,
      weights: null,
      message: "占比必须恰好是固定 7 维" + (missing.length ? "；缺 " + missing.join("、") : "")
        + (unknown.length ? "；多出 " + unknown.join("、") : ""),
    };
  }
  const clean = {};
  let sum = 0;
  for (const d of FIXED_SCORE_DIMENSIONS) {
    const v = Number(weights[d]);
    if (!Number.isFinite(v) || v < 0 || v > 1) {
      return { ok: false, weights: null, message: "「" + d + "」的占比必须是 0 到 1 之间的数" };
    }
    clean[d] = Math.round(v * 10000) / 10000;
    sum += clean[d];
  }
  if (Math.abs(sum - 1) > 0.001) {
    return { ok: false, weights: null, message: "七维占比之和必须是 100%，现在是 " + (Math.round(sum * 10000) / 100) + "%" };
  }
  return { ok: true, weights: clean, message: "ok" };
}

export function getScoreWeights() {
  const saved = getSetting(WEIGHTS_KEY, null);
  if (saved && saved.confirmed === true) {
    const v = validateWeights(saved.weights);
    if (v.ok) {
      return {
        weights: v.weights,
        confirmed: true,
        confirmedAt: saved.confirmedAt || null,
        note: saved.note || "访谈人 已在界面确认",
        source: "confirmed",
      };
    }
  }
  return {
    weights: { ...SUGGESTED_SCORE_WEIGHTS },
    confirmed: false,
    confirmedAt: null,
    note: "使用建议占比，可在设置中调整和确认",
    source: "suggested",
  };
}

export function resetScoreWeightsCache() {}

export function suggestedWeightsMeta() {
  const w = getScoreWeights();
  return {
    confirmed: w.confirmed,
    label: w.confirmed ? "访谈人 已确认的占比" : "建议占比，尚未最终确认",
    note: w.note,
    weights: { ...w.weights },
    dimensions: [...FIXED_SCORE_DIMENSIONS],
    confirmedAt: w.confirmedAt,
    source: w.source,
  };
}

export function setScoreWeights({ weights, confirmed, note = "" } = {}) {
  openDb();
  if (confirmed === false) {
    setSetting(WEIGHTS_KEY, { weights: { ...SUGGESTED_SCORE_WEIGHTS }, confirmed: false, note: "已恢复为建议占比" });
    return { ok: true, meta: suggestedWeightsMeta() };
  }
  const v = validateWeights(weights);
  if (!v.ok) return { ok: false, error: "invalid_weights", message: v.message };
  setSetting(WEIGHTS_KEY, {
    weights: v.weights,
    confirmed: true,
    confirmedAt: nowIso(),
    note: String(note || "访谈人 在设置页确认"),
  });
  return { ok: true, meta: suggestedWeightsMeta() };
}

export function computeWeightedTotal(scoreRows, weightsOverride = null) {
  return totalFor(suggestedWeightsMeta(),scoreRows,weightsOverride);
}

function totalFor(meta,scoreRows,weightsOverride) {
  let weights = meta.weights;
  if (weightsOverride) {
    const v = validateWeights(weightsOverride);
    if (v.ok) weights = v.weights;
  }
  const rows = Array.isArray(scoreRows) ? scoreRows : [];
  const byDim = {};
  const unmatched = [];
  for (const row of rows) {
    const dim = String(row.dimension || "").trim();
    const score = Number(row.score);
    if (!dim || !Number.isFinite(score)) continue;
    if (FIXED_SCORE_DIMENSIONS.includes(dim)) {
      byDim[dim] = score;
    } else {
      unmatched.push(dim);
    }
  }
  const present = FIXED_SCORE_DIMENSIONS.filter((d) => byDim[d] != null);
  const missing = FIXED_SCORE_DIMENSIONS.filter((d) => byDim[d] == null);
  if (present.length === 0) {
    return {
      ...meta,
      method: "weighted_suggested",
      status: unmatched.length ? "dimension_mismatch" : "no_scores",
      score: null,
      missing,
      unmatched: [...new Set(unmatched)],
      message: unmatched.length
        ? "无法计算加权总分：现有维度名对不上固定 7 维（" + [...new Set(unmatched)].join("、") + "）"
        : "无法计算加权总分：尚无分维度分数",
    };
  }
  if (missing.length) {
    return {
      ...meta,
      method: "weighted_suggested",
      status: "incomplete",
      score: null,
      missing,
      present,
      unmatched: [...new Set(unmatched)],
      message: "无法计算加权总分：缺维 " + missing.join("、") + "（不按其余维度凑总分）",
    };
  }
  let total = 0;
  const breakdown = [];
  for (const d of FIXED_SCORE_DIMENSIONS) {
    const w = weights[d];
    const part = byDim[d] * w;
    total += part;
    breakdown.push({ dimension: d, score: byDim[d], weight: w, contribution: Math.round(part * 1000) / 1000 });
  }
  const score = Math.round(total * 100) / 100;
  return {
    ...meta,
    method: "weighted_suggested",
    status: "ok",
    score,
    missing: [],
    present,
    unmatched: [...new Set(unmatched)],
    breakdown,
    message: "加权总分 " + score + " / 5（" + (meta.confirmed ? "已确认占比" : "建议占比，尚未最终确认") + "）",
  };
}

export function weightedTotalStatus(scoreRows) {
  return statusFor(suggestedWeightsMeta(),scoreRows);
}

function statusFor(meta,scoreRows) {
  if (scoreRows) return totalFor(meta,scoreRows);
  return {
    ...meta,
    method: "weighted_suggested",
    status: "weights_suggested",
    score: null,
    message: "加权总分按" + (meta.confirmed ? "已确认占比" : "建议占比（尚未最终确认）") + "计算；单场须凑齐固定 7 维才出分",
  };
}

export function rollupScoring(){
  const meta=suggestedWeightsMeta();
  return {
    FIXED_SCORE_DIMENSIONS:meta.dimensions,
    suggestedWeightsMeta:()=>meta,
    computeWeightedTotal:(rows,override)=>totalFor(meta,rows,override),
    weightedTotalStatus:rows=>statusFor(meta,rows)
  };
}
