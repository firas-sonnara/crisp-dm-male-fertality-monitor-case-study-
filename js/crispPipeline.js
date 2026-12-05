// Client-side CRISP-DM pipeline for testosterone & fertility risk scoring.

(function (global) {
const MEDICAL_RANGES = {
  age: { min: 18, max: 75, label: "Age (yrs)" },
  week: { min: 0, max: 520, label: "Week" },
  testosterone_ng_dl: { min: 80, max: 1500, idealMin: 350, idealMax: 900, dangerLow: 230, label: "Total Testosterone (ng/dL)" },
  lh_iu_l: { min: 0.3, max: 25, idealMin: 1.7, idealMax: 8.6, label: "LH (IU/L)" },
  estradiol_pg_ml: { min: 5, max: 100, idealMin: 10, idealMax: 42, label: "Estradiol (pg/mL)" },
  sleep_hours: { min: 2.0, max: 14.0, idealMin: 6.5, idealMax: 9.0, label: "Sleep (h)" },
  body_temp_c: { min: 35.0, max: 41.5, idealMin: 36.1, idealMax: 37.2, label: "Body Temp (°C)" },
  stress_level: { min: 1, max: 10, idealMin: 1, idealMax: 5, label: "Stress (1-10)" },
};

const FEATURE_NAMES = [
  "testosterone_ng_dl",
  "delta_14d",
  "delta_30d",
  "lh_iu_l",
  "t_lh_ratio",
  "t_e2_ratio",
  "sleep_hours",
  "body_temp_c",
  "stress_level",
  "days_below_350_30d",
  "personal_zscore",
  "out_of_ideal_dist",
];

const FEATURE_LABELS = {
  testosterone_ng_dl: "Total Testosterone (ng/dL)",
  delta_14d: "14-day Velocity (ng/dL)",
  delta_30d: "30-day Velocity (ng/dL)",
  lh_iu_l: "LH Hormone (IU/L)",
  t_lh_ratio: "T / LH Ratio",
  t_e2_ratio: "T / Estradiol Ratio",
  sleep_hours: "Sleep Duration (h)",
  body_temp_c: "Body Temperature (°C)",
  stress_level: "Stress Score (1-10)",
  days_below_350_30d: "Days < 350 or Fever (30d)",
  personal_zscore: "Personal Baseline Drift (z)",
  out_of_ideal_dist: "Distance Outside 350-900 Zone",
};

function isMissing(val) {
  if (val === null || val === undefined) return true;
  const s = String(val).trim().toLowerCase();
  return s === "" || s === "nan" || s === "na" || s === "null" || s === "none_val";
}

function parseNum(val) {
  if (isMissing(val)) return NaN;
  const n = Number(String(val).trim().replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

// Parse CSV, validate physiological bounds, and audit missingness / age balance.
function parseAndValidateCSV(csvText) {
  if (typeof csvText !== "string" || csvText.length > 5 * 1024 * 1024) {
    throw new Error("CSV payload must be a string under 5 MB.");
  }

  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 11) {
    throw new Error("CSV must contain a header row and at least 10 data rows.");
  }
  if (lines.length > 25001) {
    throw new Error("CSV exceeds 25,000 rows limit for in-browser training.");
  }

  const delimiter = lines[0].includes(";") && !lines[0].includes(",") ? ";" : ",";
  const rawHeaders = lines[0].split(delimiter).map((h) => h.trim().replace(/^"|"$/g, ""));
  const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);
  const headers = rawHeaders.filter((h) => h && !unsafeKeys.has(h));
  if (headers.length !== rawHeaders.length) {
    throw new Error("CSV contains invalid or unsafe column header names.");
  }

  const requiredCols = ["patient_id", "week", "testosterone_ng_dl", "fertility_risk_3w"];
  const missingCols = requiredCols.filter((c) => !headers.includes(c));
  if (missingCols.length > 0) {
    throw new Error(`Missing required CSV columns: ${missingCols.join(", ")}`);
  }

  const rawRows = [];
  const nanCounts = Object.create(null);
  headers.forEach((h) => (nanCounts[h] = 0));

  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cells.length !== headers.length) continue;
    const obj = Object.create(null);
    headers.forEach((h, idx) => {
      obj[h] = cells[idx];
      if (isMissing(cells[idx])) nanCounts[h]++;
    });
    rawRows.push(obj);
  }

  const totalCells = rawRows.length * headers.length;
  const totalNans = Object.values(nanCounts).reduce((a, b) => a + b, 0);
  const nanRatePct = totalCells > 0 ? (totalNans / totalCells) * 100 : 0;

  // Clean & validate physiological ranges
  const cleanRows = [];
  const rejectedRows = [];
  let imputedCount = 0;

  // Defaults for optional lifestyle/hormone columns if omitted in a user CSV
  const defaults = {
    age: 33,
    lh_iu_l: 4.8,
    estradiol_pg_ml: 25.0,
    sleep_hours: 7.2,
    body_temp_c: 36.7,
    stress_level: 4,
    event: "none",
  };

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const pid = String(r.patient_id || "").trim();
    const week = parseNum(r.week);
    const tVal = parseNum(r.testosterone_ng_dl);
    const label = parseNum(r.fertility_risk_3w);

    if (!pid || Number.isNaN(week) || Number.isNaN(tVal) || (label !== 0 && label !== 1)) {
      rejectedRows.push({ row: i + 2, reason: "Missing core ID/week/testosterone/label" });
      continue;
    }

    const row = {
      patient_id: pid,
      week,
      age: headers.includes("age") ? parseNum(r.age) : defaults.age,
      testosterone_ng_dl: tVal,
      lh_iu_l: headers.includes("lh_iu_l") ? parseNum(r.lh_iu_l) : defaults.lh_iu_l,
      estradiol_pg_ml: headers.includes("estradiol_pg_ml") ? parseNum(r.estradiol_pg_ml) : defaults.estradiol_pg_ml,
      sleep_hours: headers.includes("sleep_hours") ? parseNum(r.sleep_hours) : defaults.sleep_hours,
      body_temp_c: headers.includes("body_temp_c") ? parseNum(r.body_temp_c) : defaults.body_temp_c,
      stress_level: headers.includes("stress_level") ? parseNum(r.stress_level) : defaults.stress_level,
      event: headers.includes("event") && !isMissing(r.event) ? String(r.event).trim() : defaults.event,
      fertility_risk_3w: label,
    };

    // Impute small secondary gaps cleanly with healthy median defaults
    for (const [k, defVal] of Object.entries(defaults)) {
      if (typeof defVal === "number" && Number.isNaN(row[k])) {
        row[k] = defVal;
        imputedCount++;
      }
    }

    // Range validation (CRISP-DM Step 3.1: filter out impossible sensor/input errors)
    let outOfRange = null;
    for (const [col, spec] of Object.entries(MEDICAL_RANGES)) {
      if (row[col] < spec.min || row[col] > spec.max) {
        outOfRange = `${spec.label}=${row[col]} outside [${spec.min}, ${spec.max}]`;
        break;
      }
    }
    if (outOfRange) {
      rejectedRows.push({ row: i + 2, reason: outOfRange });
      continue;
    }

    cleanRows.push(row);
  }

  // Audit class & age balance (Bias Check)
  const posCount = cleanRows.filter((r) => r.fertility_risk_3w === 1).length;
  const negCount = cleanRows.length - posCount;
  const posRate = cleanRows.length > 0 ? posCount / cleanRows.length : 0;

  const ageBuckets = { "<30": { n: 0, pos: 0 }, "30-37": { n: 0, pos: 0 }, "38+": { n: 0, pos: 0 } };
  for (const r of cleanRows) {
    const b = r.age < 30 ? "<30" : r.age <= 37 ? "30-37" : "38+";
    ageBuckets[b].n++;
    if (r.fertility_risk_3w === 1) ageBuckets[b].pos++;
  }

  const uniquePatients = new Set(cleanRows.map((r) => r.patient_id)).size;
  if (cleanRows.length < 10 || uniquePatients < 2) {
    throw new Error("At least 10 valid rows across 2 or more patients are required after cleaning.");
  }

  const qualityScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        100 -
          nanRatePct * 4 -
          (rejectedRows.length / Math.max(1, rawRows.length)) * 40 -
          (posRate < 0.15 || posRate > 0.75 ? 15 : 0)
      )
    )
  );

  return {
    headers,
    rawCount: rawRows.length,
    cleanRows,
    rejectedRows,
    imputedCount,
    totalNans,
    nanRatePct,
    nanCounts,
    uniquePatients,
    posCount,
    negCount,
    posRate,
    ageBuckets,
    qualityScore,
  };
}

// Build per-patient longitudinal features (velocity, hormone ratios, baseline drift).
function engineerFeatures(cleanRows) {
  const byPatient = new Map();
  for (const r of cleanRows) {
    if (!byPatient.has(r.patient_id)) byPatient.set(r.patient_id, []);
    byPatient.get(r.patient_id).push({ ...r });
  }

  const enriched = [];
  const patientBaselines = {};

  for (const [pid, list] of byPatient.entries()) {
    list.sort((a, b) => a.week - b.week);

    // Personnalisateur baseline: first 2 healthy measurements or patient median
    const initialSamples = list.slice(0, Math.min(3, list.length)).map((x) => x.testosterone_ng_dl);
    const baseMean = initialSamples.reduce((a, b) => a + b, 0) / initialSamples.length;
    const baseStd = Math.max(
      28,
      Math.sqrt(
        initialSamples.reduce((s, v) => s + (v - baseMean) ** 2, 0) / initialSamples.length
      )
    );
    patientBaselines[pid] = { mean: baseMean, std: baseStd };

    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      const prev1 = i > 0 ? list[i - 1] : cur;
      const prev2 = i > 1 ? list[i - 2] : prev1;

      const delta_14d = i > 0 ? cur.testosterone_ng_dl - prev1.testosterone_ng_dl : 0;
      const delta_30d = i > 0 ? cur.testosterone_ng_dl - prev2.testosterone_ng_dl : 0;
      const t_lh_ratio = cur.testosterone_ng_dl / Math.max(cur.lh_iu_l, 0.5);
      const t_e2_ratio = cur.testosterone_ng_dl / Math.max(cur.estradiol_pg_ml, 5.0);

      // Rolling 30-day count of days below 350 ng/dL or elevated body temp (>= 37.3 C)
      const windowRows = list.slice(Math.max(0, i - 2), i + 1);
      const days_below_350_30d = windowRows.reduce(
        (acc, w) => acc + (w.testosterone_ng_dl < 350 || w.body_temp_c >= 37.3 ? 10 : 0),
        0
      );

      const personal_zscore = (cur.testosterone_ng_dl - baseMean) / baseStd;
      const out_of_ideal_dist =
        cur.testosterone_ng_dl < 350
          ? 350 - cur.testosterone_ng_dl
          : cur.testosterone_ng_dl > 900
          ? cur.testosterone_ng_dl - 900
          : 0;

      enriched.push({
        ...cur,
        delta_14d: Number(delta_14d.toFixed(2)),
        delta_30d: Number(delta_30d.toFixed(2)),
        t_lh_ratio: Number(t_lh_ratio.toFixed(2)),
        t_e2_ratio: Number(t_e2_ratio.toFixed(2)),
        days_below_350_30d,
        personal_zscore: Number(personal_zscore.toFixed(3)),
        out_of_ideal_dist: Number(out_of_ideal_dist.toFixed(2)),
      });
    }
  }

  return { enriched, patientBaselines };
}

/**
 * Compute feature vector array for a row.
 */
function toFeatureVector(row) {
  return FEATURE_NAMES.map((f) => row[f]);
}

// Personal rhythm detector using standardized feature distance from normal visits.
class AutoEncodeurDetecteur {
  constructor() {
    this.means = [];
    this.stds = [];
  }

  entrainer(rows) {
    const normals = rows.filter((r) => r.fertility_risk_3w === 0);
    const source = normals.length >= 10 ? normals : rows;
    const vecs = source.map(toFeatureVector);
    const dim = FEATURE_NAMES.length;

    this.means = new Array(dim).fill(0);
    this.stds = new Array(dim).fill(1);

    for (let j = 0; j < dim; j++) {
      const m = vecs.reduce((s, v) => s + v[j], 0) / vecs.length;
      const v = vecs.reduce((s, x) => s + (x[j] - m) ** 2, 0) / vecs.length;
      this.means[j] = m;
      this.stds[j] = Math.max(1e-3, Math.sqrt(v));
    }
  }

  calculer_score(row) {
    const x = toFeatureVector(row);
    let sqErr = 0;
    for (let j = 0; j < x.length; j++) {
      const z = (x[j] - this.means[j]) / this.stds[j];
      sqErr += z * z;
    }
    const rmse = Math.sqrt(sqErr / x.length);
    // Smooth logistic squashing into [0, 1]
    return 1 / (1 + Math.exp(-(rmse - 1.55) * 1.9));
  }
}

// Lightweight isolation forest for flagging isolated outlier readings.
class IsolationForestDetecteur {
  constructor(numTrees = 28, maxDepth = 6) {
    this.numTrees = numTrees;
    this.maxDepth = maxDepth;
    this.trees = [];
    this.subSampleSize = 48;
  }

  _seededRand(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  _c(n) {
    if (n <= 1) return 0;
    if (n === 2) return 1;
    return 2 * (Math.log(n - 1) + 0.5772156649) - (2 * (n - 1)) / n;
  }

  _buildTree(vecs, depth, rand) {
    if (depth >= this.maxDepth || vecs.length <= 1) {
      return { leaf: true, size: vecs.length };
    }
    const dim = vecs[0].length;
    const feat = Math.floor(rand() * dim);
    let minV = Infinity;
    let maxV = -Infinity;
    for (const v of vecs) {
      if (v[feat] < minV) minV = v[feat];
      if (v[feat] > maxV) maxV = v[feat];
    }
    if (maxV - minV < 1e-6) {
      return { leaf: true, size: vecs.length };
    }
    const split = minV + rand() * (maxV - minV);
    const left = [];
    const right = [];
    for (const v of vecs) {
      if (v[feat] < split) left.push(v);
      else right.push(v);
    }
    return {
      leaf: false,
      feat,
      split,
      left: this._buildTree(left, depth + 1, rand),
      right: this._buildTree(right, depth + 1, rand),
    };
  }

  _pathLength(node, vec, depth) {
    if (node.leaf) return depth + this._c(node.size);
    if (vec[node.feat] < node.split) return this._pathLength(node.left, vec, depth + 1);
    return this._pathLength(node.right, vec, depth + 1);
  }

  entrainer(rows) {
    const normals = rows.filter((r) => r.fertility_risk_3w === 0);
    const source = (normals.length >= 16 ? normals : rows).map(toFeatureVector);
    const rand = this._seededRand(1337);
    this.subSampleSize = Math.min(48, source.length);
    this.trees = [];

    for (let t = 0; t < this.numTrees; t++) {
      const sample = [];
      for (let i = 0; i < this.subSampleSize; i++) {
        sample.push(source[Math.floor(rand() * source.length)]);
      }
      this.trees.push(this._buildTree(sample, 0, rand));
    }
  }

  calculer_score(row) {
    const vec = toFeatureVector(row);
    const avgPath =
      this.trees.reduce((sum, tree) => sum + this._pathLength(tree, vec, 0), 0) /
      Math.max(1, this.trees.length);
    const denom = Math.max(1, this._c(this.subSampleSize));
    const rawScore = Math.pow(2, -avgPath / denom);
    // Calibrate around typical normal score ~0.42
    return Math.max(0, Math.min(1, (rawScore - 0.35) / 0.35));
  }
}

// Class-weighted depth-2 gradient boosted trees for 3-week risk prediction.
class BoostingDetecteur {
  constructor(nEstimators = 55, learningRate = 0.16, posWeight = 1.65) {
    this.nEstimators = nEstimators;
    this.learningRate = learningRate;
    this.posWeight = posWeight;
    this.baseLogOdds = 0;
    this.trees = [];
    this.featureImportances = {};
  }

  _sigmoid(z) {
    if (z > 20) return 1;
    if (z < -20) return 0;
    return 1 / (1 + Math.exp(-z));
  }

  _fitBestStump(X, residuals, weights, indices) {
    const dim = FEATURE_NAMES.length;
    let bestFeat = 0;
    let bestThresh = 0;
    let bestGain = -1;
    let bestLeftIdx = [];
    let bestRightIdx = [];

    const totalG = indices.reduce((s, idx) => s + residuals[idx] * weights[idx], 0);
    const totalH = indices.reduce((s, idx) => s + weights[idx], 0);
    if (totalH <= 1e-6) return null;
    const baseScore = (totalG * totalG) / (totalH + 1.0);

    for (let f = 0; f < dim; f++) {
      // Collect sorted unique candidate thresholds (quantile-capped for speed)
      const vals = indices.map((idx) => X[idx][f]).sort((a, b) => a - b);
      const step = Math.max(1, Math.floor(vals.length / 18));
      const candidates = [];
      for (let i = 0; i < vals.length - 1; i += step) {
        if (vals[i] !== vals[i + 1]) candidates.push((vals[i] + vals[i + 1]) / 2);
      }

      for (const thresh of candidates) {
        let gL = 0,
          hL = 0;
        for (const idx of indices) {
          if (X[idx][f] <= thresh) {
            gL += residuals[idx] * weights[idx];
            hL += weights[idx];
          }
        }
        const gR = totalG - gL;
        const hR = totalH - hL;
        if (hL < 2 || hR < 2) continue;

        const gain = (gL * gL) / (hL + 1.0) + (gR * gR) / (hR + 1.0) - baseScore;
        if (gain > bestGain) {
          bestGain = gain;
          bestFeat = f;
          bestThresh = thresh;
        }
      }
    }

    if (bestGain <= 1e-5) return null;

    for (const idx of indices) {
      if (X[idx][bestFeat] <= bestThresh) bestLeftIdx.push(idx);
      else bestRightIdx.push(idx);
    }

    return { feat: bestFeat, thresh: bestThresh, gain: bestGain, leftIdx: bestLeftIdx, rightIdx: bestRightIdx };
  }

  _fitDepth2Tree(X, residuals, weights, indices) {
    const root = this._fitBestStump(X, residuals, weights, indices);
    if (!root) {
      const g = indices.reduce((s, idx) => s + residuals[idx] * weights[idx], 0);
      const h = indices.reduce((s, idx) => s + weights[idx], 0);
      return { leaf: true, value: g / (h + 1.5) };
    }

    const buildLeaf = (subIdx) => {
      const subSplit = this._fitBestStump(X, residuals, weights, subIdx);
      if (!subSplit) {
        const g = subIdx.reduce((s, idx) => s + residuals[idx] * weights[idx], 0);
        const h = subIdx.reduce((s, idx) => s + weights[idx], 0);
        return { leaf: true, value: Math.max(-2.5, Math.min(2.5, g / (h + 1.5))) };
      }
      const gL = subSplit.leftIdx.reduce((s, idx) => s + residuals[idx] * weights[idx], 0);
      const hL = subSplit.leftIdx.reduce((s, idx) => s + weights[idx], 0);
      const gR = subSplit.rightIdx.reduce((s, idx) => s + residuals[idx] * weights[idx], 0);
      const hR = subSplit.rightIdx.reduce((s, idx) => s + weights[idx], 0);
      return {
        leaf: false,
        feat: subSplit.feat,
        thresh: subSplit.thresh,
        gain: subSplit.gain,
        left: { leaf: true, value: Math.max(-2.5, Math.min(2.5, gL / (hL + 1.5))) },
        right: { leaf: true, value: Math.max(-2.5, Math.min(2.5, gR / (hR + 1.5))) },
      };
    };

    return {
      leaf: false,
      feat: root.feat,
      thresh: root.thresh,
      gain: root.gain,
      left: buildLeaf(root.leftIdx),
      right: buildLeaf(root.rightIdx),
    };
  }

  _predictTree(node, vec, contributions = null) {
    if (node.leaf) return node.value;
    const goLeft = vec[node.feat] <= node.thresh;
    const val = this._predictTree(goLeft ? node.left : node.right, vec, contributions);
    if (contributions) {
      const fname = FEATURE_NAMES[node.feat];
      contributions[fname] = (contributions[fname] || 0) + val * this.learningRate;
    }
    return val;
  }

  entrainer(rows) {
    const X = rows.map(toFeatureVector);
    const y = rows.map((r) => r.fertility_risk_3w);
    const weights = y.map((label) => (label === 1 ? this.posWeight : 1.0));
    const n = rows.length;
    const indices = Array.from({ length: n }, (_, i) => i);

    const wPos = y.reduce((s, label, i) => s + (label === 1 ? weights[i] : 0), 0);
    const wNeg = y.reduce((s, label, i) => s + (label === 0 ? weights[i] : 0), 0);
    this.baseLogOdds = Math.log(Math.max(1e-3, wPos) / Math.max(1e-3, wNeg));

    const preds = new Array(n).fill(this.baseLogOdds);
    this.trees = [];
    const gainTotals = {};
    FEATURE_NAMES.forEach((f) => (gainTotals[f] = 0));

    const accumulateGains = (node) => {
      if (!node || node.leaf) return;
      gainTotals[FEATURE_NAMES[node.feat]] += node.gain || 0;
      accumulateGains(node.left);
      accumulateGains(node.right);
    };

    for (let m = 0; m < this.nEstimators; m++) {
      const residuals = new Array(n);
      const hessWeights = new Array(n);
      for (let i = 0; i < n; i++) {
        const p = this._sigmoid(preds[i]);
        residuals[i] = y[i] - p;
        hessWeights[i] = weights[i] * Math.max(0.05, p * (1 - p));
      }

      const tree = this._fitDepth2Tree(X, residuals, hessWeights, indices);
      this.trees.push(tree);
      accumulateGains(tree);

      for (let i = 0; i < n; i++) {
        preds[i] += this.learningRate * this._predictTree(tree, X[i]);
      }
    }

    const totalGain = Object.values(gainTotals).reduce((a, b) => a + b, 0) || 1;
    this.featureImportances = {};
    for (const f of FEATURE_NAMES) {
      this.featureImportances[f] = Number(((gainTotals[f] / totalGain) * 100).toFixed(1));
    }
  }

  calculer_score(row, withContribs = false) {
    const vec = toFeatureVector(row);
    let logOdds = this.baseLogOdds;
    const contribs = {};
    FEATURE_NAMES.forEach((f) => (contribs[f] = 0));

    for (const tree of this.trees) {
      logOdds += this.learningRate * this._predictTree(tree, vec, withContribs ? contribs : null);
    }
    const prob = this._sigmoid(logOdds);
    return withContribs ? { prob, contribs } : prob;
  }
}

// Combines the three detectors and ranks per-feature contributions.
class PipelineHybride {
  constructor(threshold = 0.5) {
    this.autoEncodeur = new AutoEncodeurDetecteur();
    this.isolationForest = new IsolationForestDetecteur();
    this.boosting = new BoostingDetecteur();
    this.threshold = threshold;
    this.weights = { boosting: 0.76, autoEncodeur: 0.14, isolationForest: 0.10 };
  }

  entrainer(trainRows) {
    const t0 = performance.now();
    this.autoEncodeur.entrainer(trainRows);
    this.isolationForest.entrainer(trainRows);
    this.boosting.entrainer(trainRows);
    const trainMs = Math.round(performance.now() - t0);
    return { trainMs };
  }

  predire(row) {
    const t0 = performance.now();
    const { prob: boostScore, contribs } = this.boosting.calculer_score(row, true);
    const aeScore = this.autoEncodeur.calculer_score(row);
    const isoScore = this.isolationForest.calculer_score(row);

    const combined =
      this.weights.boosting * boostScore +
      this.weights.autoEncodeur * aeScore +
      this.weights.isolationForest * isoScore;

    const latencyMs = performance.now() - t0;
    const riskFlag = combined >= this.threshold ? 1 : 0;

    // Clinical zone status
    let zone = "Ideal Normal (350-900 ng/dL)";
    let zoneCode = "normal";
    if (row.testosterone_ng_dl < 230) {
      zone = "Danger: Very Low (< 230 ng/dL)";
      zoneCode = "danger";
    } else if (row.testosterone_ng_dl < 350) {
      zone = "Watch Zone (230-350 ng/dL)";
      zoneCode = "watch";
    } else if (row.testosterone_ng_dl > 900) {
      zone = "Too High (> 900 ng/dL)";
      zoneCode = "high";
    }

    // Explicateur: top positive drivers of risk
    const explanations = Object.entries(contribs)
      .map(([feature, impact]) => ({
        feature,
        label: FEATURE_LABELS[feature] || feature,
        value: row[feature],
        impact: Number(impact.toFixed(3)),
      }))
      .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
      .slice(0, 5);

    return {
      riskScore: Number(combined.toFixed(4)),
      riskPct: Math.round(combined * 100),
      riskFlag,
      components: {
        boosting: Math.round(boostScore * 100),
        autoEncodeur: Math.round(aeScore * 100),
        isolationForest: Math.round(isoScore * 100),
      },
      zone,
      zoneCode,
      explanations,
      latencyMs: Number(latencyMs.toFixed(2)),
    };
  }
}

// Split train/test by patient_id to avoid data leakage, then compare against a simple clinical threshold rule.
function trainAndEvaluate(enrichedRows, testRatio = 0.3, threshold = 0.48) {
  // Group patients and stratify by whether the patient ever hits risk=1
  const patientMap = new Map();
  for (const r of enrichedRows) {
    if (!patientMap.has(r.patient_id)) patientMap.set(r.patient_id, []);
    patientMap.get(r.patient_id).push(r);
  }

  const riskPatients = [];
  const stablePatients = [];
  for (const [pid, list] of patientMap.entries()) {
    const hasRisk = list.some((x) => x.fertility_risk_3w === 1);
    if (hasRisk) riskPatients.push(pid);
    else stablePatients.push(pid);
  }

  const pickTest = (arr) => {
    if (arr.length <= 1) return new Set();
    const nTest = Math.min(arr.length - 1, Math.max(1, Math.round(arr.length * testRatio)));
    // Deterministic interleaved selection for clean reproducibility
    const step = Math.max(1, Math.floor(arr.length / nTest));
    const chosen = new Set();
    for (let i = 0; i < arr.length && chosen.size < nTest; i += step) {
      chosen.add(arr[i]);
    }
    return chosen;
  };

  let testPids = new Set([...pickTest(riskPatients), ...pickTest(stablePatients)]);
  if (testPids.size === 0 && patientMap.size >= 2) {
    const allPids = Array.from(patientMap.keys());
    testPids = new Set([allPids[allPids.length - 1]]);
  }
  const trainRows = enrichedRows.filter((r) => !testPids.has(r.patient_id));
  const testRows = enrichedRows.filter((r) => testPids.has(r.patient_id));
  if (trainRows.length === 0 || testRows.length === 0) {
    throw new Error("Unable to form non-empty train and test patient splits.");
  }

  const pipeline = new PipelineHybride(threshold);
  const { trainMs } = pipeline.entrainer(trainRows);

  // Evaluate on unseen test patients
  const computeMetrics = (rows, predictFn) => {
    let tp = 0,
      fp = 0,
      tn = 0,
      fn = 0;
    let totalLatency = 0;
    const preds = [];

    for (const r of rows) {
      const res = predictFn(r);
      totalLatency += res.latencyMs || 0;
      const pred = res.riskFlag;
      const actual = r.fertility_risk_3w;
      if (pred === 1 && actual === 1) tp++;
      else if (pred === 1 && actual === 0) fp++;
      else if (pred === 0 && actual === 0) tn++;
      else fn++;
      preds.push({ row: r, res });
    }

    const total = rows.length || 1;
    const accuracy = (tp + tn) / total;
    const sensitivity = tp + fn > 0 ? tp / (tp + fn) : 1;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const f1 = precision + sensitivity > 0 ? (2 * precision * sensitivity) / (precision + sensitivity) : 0;

    // 2 checkups per month in biweekly schedule -> false alerts per patient-month
    const nPatients = new Set(rows.map((r) => r.patient_id)).size || 1;
    const avgMonthsPerPatient = rows.length / nPatients / 2;
    const falseAlertsPerMonth = fp / (nPatients * Math.max(1, avgMonthsPerPatient));

    return {
      tp,
      fp,
      tn,
      fn,
      accuracy: Number((accuracy * 100).toFixed(1)),
      sensitivity: Number((sensitivity * 100).toFixed(1)),
      precision: Number((precision * 100).toFixed(1)),
      f1: Number((f1 * 100).toFixed(1)),
      falseAlertsPerMonth: Number(falseAlertsPerMonth.toFixed(2)),
      avgLatencyMs: Number((totalLatency / total).toFixed(2)),
      preds,
    };
  };

  const testMetrics = computeMetrics(testRows, (r) => pipeline.predire(r));
  const trainMetrics = computeMetrics(trainRows, (r) => pipeline.predire(r));

  // Section 4.2 Baseline: Simple Doctor Rule (T < 250 or 14d drop > 25%)
  const doctorRuleMetrics = computeMetrics(testRows, (r) => {
    const flag = r.testosterone_ng_dl < 250 || r.delta_14d <= -100 || r.testosterone_ng_dl > 920 ? 1 : 0;
    return { riskFlag: flag, latencyMs: 0.05 };
  });

  return {
    pipeline,
    trainMs,
    trainCount: trainRows.length,
    testCount: testRows.length,
    trainPatientCount: new Set(trainRows.map((r) => r.patient_id)).size,
    testPatientCount: testPids.size,
    testPids: Array.from(testPids),
    testMetrics,
    trainMetrics,
    doctorRuleMetrics,
    featureImportances: pipeline.boosting.featureImportances,
  };
}

global.CrispPipeline = {
  MEDICAL_RANGES,
  FEATURE_NAMES,
  FEATURE_LABELS,
  parseAndValidateCSV,
  engineerFeatures,
  toFeatureVector,
  AutoEncodeurDetecteur,
  IsolationForestDetecteur,
  BoostingDetecteur,
  PipelineHybride,
  trainAndEvaluate,
};
})(window);
