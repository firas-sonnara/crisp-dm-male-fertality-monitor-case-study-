(function () {
  const {
    parseAndValidateCSV,
    engineerFeatures,
    trainAndEvaluate,
    FEATURE_LABELS,
  } = window.CrispPipeline;

  const state = {
    audit: null,
    enriched: [],
    patientBaselines: {},
    evalResult: null,
    activeStep: 1,
    patientAcked: false,
    doctorNotified: false,
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const MAX_CSV_BYTES = 5 * 1024 * 1024;

  function escapeHtml(val) {
    return String(val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showStep(stepNum) {
    state.activeStep = stepNum;
    [1, 2, 3].forEach((n) => {
      $(`panel-step-${n}`).classList.toggle("active", n === stepNum);
      $(`tab-step-${n}`).classList.toggle("active", n === stepNum);
    });
  }

  function showToast(msg, isError = false) {
    const el = $("importToast");
    el.textContent = msg;
    el.className = `toast show ${isError ? "error" : "success"}`;
  }

  // Stepper navigation
  document.querySelectorAll(".step-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const s = Number(btn.dataset.step);
      if (!btn.disabled) showStep(s);
    });
  });

  // Dropzone & file upload
  const dropzone = $("dropzone");
  const fileInput = $("csvFileInput");

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    const file = e.dataTransfer.files[0];
    if (file) readFile(file);
  });
  fileInput.addEventListener("change", (e) => {
    if (e.target.files[0]) readFile(e.target.files[0]);
  });

  function readFile(file) {
    if (file.size > MAX_CSV_BYTES) {
      showToast("File exceeds 5 MB limit for in-browser processing.", true);
      return;
    }
    if (file.name && !file.name.toLowerCase().endsWith(".csv") && file.type && !file.type.includes("csv") && !file.type.includes("text")) {
      showToast("Please select a valid .csv file.", true);
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => handleCSVText(ev.target.result, file.name);
    reader.onerror = () => showToast("Failed to read CSV file.", true);
    reader.readAsText(file);
  }

  // Load default clean dataset (fetch over HTTP, fallback to bundled DEFAULT_CLEAN_CSV on file://)
  $("btnLoadDefault").addEventListener("click", async () => {
    try {
      const resp = await fetch("data/testosterone_fertility_clean.csv");
      if (resp.ok) {
        const txt = await resp.text();
        handleCSVText(txt, "data/testosterone_fertility_clean.csv");
        return;
      }
    } catch (_) {
      // Fallback for file:// protocol
    }
    if (window.DEFAULT_CLEAN_CSV) {
      handleCSVText(window.DEFAULT_CLEAN_CSV, "testosterone_fertility_clean.csv");
    } else {
      showToast("Default dataset could not be loaded.", true);
    }
  });

  $("btnDownloadSample").addEventListener("click", () => {
    const csv = window.DEFAULT_CLEAN_CSV || "";
    if (!csv) return;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "testosterone_fertility_clean.csv";
    a.click();
    URL.revokeObjectURL(url);
  });

  function handleCSVText(csvText, sourceName) {
    try {
      const audit = parseAndValidateCSV(csvText);
      const { enriched, patientBaselines } = engineerFeatures(audit.cleanRows);

      state.audit = audit;
      state.enriched = enriched;
      state.patientBaselines = patientBaselines;
      state.evalResult = null;

      renderAudit(audit, enriched);
      $("tab-step-1").classList.add("done");
      $("tab-step-2").disabled = false;
      $("btnGoStep2").disabled = false;
      $("tab-step-3").disabled = true;
      $("btnGoStep3").disabled = true;
      $("evalSection").style.display = "none";

      showToast(
        `Loaded "${sourceName}": ${audit.cleanRows.length} valid rows across ${audit.uniquePatients} patients (NaN rate: ${audit.nanRatePct.toFixed(1)}%).`,
        false
      );
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function renderAudit(audit, enriched) {
    $("auditSection").style.display = "block";

    const qEl = $("kpiQuality");
    qEl.textContent = `${audit.qualityScore}/100`;
    qEl.className = `kpi-value ${audit.qualityScore >= 85 ? "status-ok" : audit.qualityScore >= 65 ? "status-warn" : "status-bad"}`;
    $("kpiQualityNote").textContent = audit.qualityScore >= 85 ? "Clean & training-ready" : "Moderate issues cleaned";

    const nanEl = $("kpiNan");
    nanEl.textContent = `${audit.nanRatePct.toFixed(2)}%`;
    nanEl.className = `kpi-value ${audit.nanRatePct <= 2 ? "status-ok" : "status-warn"}`;
    $("kpiNanNote").textContent = `${audit.totalNans} missing cells (${audit.imputedCount} imputed)`;

    $("kpiRows").textContent = `${audit.cleanRows.length} / ${audit.uniquePatients} pts`;
    $("kpiRejected").textContent = `${audit.rejectedRows.length} out-of-range rows dropped`;

    const pctPos = (audit.posRate * 100).toFixed(1);
    $("kpiBalance").textContent = `${audit.posCount} (${pctPos}%)`;

    // Age bias bars
    const biasEl = $("biasBars");
    biasEl.innerHTML = Object.entries(audit.ageBuckets)
      .map(([bucket, stats]) => {
        const rate = stats.n > 0 ? Math.round((stats.pos / stats.n) * 100) : 0;
        return `
          <div class="bar-row">
            <span>Age ${bucket} (${stats.n} rows)</span>
            <div class="bar-track"><div class="bar-fill" style="width:${rate}%"></div></div>
            <strong>${rate}%</strong>
          </div>
        `;
      })
      .join("");

    // Feature preview table (first 25 rows across patients — DOM-safe against XSS)
    const tbody = document.querySelector("#previewTable tbody");
    tbody.innerHTML = "";
    const sample = enriched.slice(0, 25);
    sample.forEach((r) => {
      const tr = document.createElement("tr");
      const cells = [
        { text: r.patient_id, bold: true },
        { text: String(r.week) },
        { text: String(r.testosterone_ng_dl) },
        { text: `${r.delta_14d >= 0 ? "+" : ""}${r.delta_14d}` },
        { text: String(r.t_lh_ratio) },
        { text: `${r.sleep_hours}h` },
        { text: `${r.body_temp_c}°C` },
        { text: String(r.personal_zscore) },
      ];
      cells.forEach((c) => {
        const td = document.createElement("td");
        if (c.bold) {
          const strong = document.createElement("strong");
          strong.textContent = c.text;
          td.appendChild(strong);
        } else {
          td.textContent = c.text;
        }
        tr.appendChild(td);
      });
      const tdRisk = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = r.fertility_risk_3w === 1 ? "tag tag-bad" : "tag tag-ok";
      badge.textContent = r.fertility_risk_3w === 1 ? "Risk (1)" : "Normal (0)";
      tdRisk.appendChild(badge);
      tr.appendChild(tdRisk);
      tbody.appendChild(tr);
    });
  }

  $("btnGoStep2").addEventListener("click", () => showStep(2));
  $("btnGoStep3").addEventListener("click", () => {
    showStep(3);
    runLiveDeployPrediction();
  });

  // Step 2: Training & Evaluation
  $("inpTestSplit").addEventListener("input", (e) => {
    $("lblTestSplit").textContent = `${e.target.value}%`;
  });
  $("inpThreshold").addEventListener("input", (e) => {
    $("lblThreshold").textContent = Number(e.target.value).toFixed(2);
    if (state.evalResult) runTraining();
  });

  $("btnTrainModel").addEventListener("click", runTraining);

  function runTraining() {
    if (!state.enriched.length) return;
    const testRatio = Number($("inpTestSplit").value) / 100;
    const threshold = Number($("inpThreshold").value);

    let res;
    try {
      res = trainAndEvaluate(state.enriched, testRatio, threshold);
    } catch (err) {
      showToast(err.message, true);
      showStep(1);
      return;
    }
    state.evalResult = res;

    $("evalSection").style.display = "block";
    $("tab-step-2").classList.add("done");
    $("tab-step-3").disabled = false;
    $("btnGoStep3").disabled = false;

    const tm = res.testMetrics;
    const doc = res.doctorRuleMetrics;

    $("kpiAcc").textContent = `${tm.accuracy}%`;
    $("kpiAcc").className = `kpi-value ${tm.accuracy >= 88 ? "status-ok" : "status-warn"}`;
    $("kpiSplitNote").textContent = `Train: ${res.trainPatientCount} pts (${res.trainCount}) | Test: ${res.testPatientCount} pts (${res.testCount})`;

    $("kpiSens").textContent = `${tm.sensitivity}%`;
    $("kpiSens").className = `kpi-value ${tm.sensitivity >= 90 ? "status-ok" : "status-bad"}`;

    $("kpiFalseAlert").textContent = `${tm.falseAlertsPerMonth}`;
    $("kpiFalseAlert").className = `kpi-value ${tm.falseAlertsPerMonth < 2 ? "status-ok" : "status-bad"}`;

    $("kpiSpeed").textContent = `${res.trainMs}ms / ${tm.avgLatencyMs}ms`;
    $("kpiSpeed").className = "kpi-value status-ok";

    $("cmTp").textContent = tm.tp;
    $("cmFn").textContent = tm.fn;
    $("cmFp").textContent = tm.fp;
    $("cmTn").textContent = tm.tn;

    $("evalCompNote").textContent = `Evaluated on ${res.testPatientCount} unseen patients (${res.testPids.join(", ")}). Precision: ${tm.precision}% | F1: ${tm.f1}%`;

    $("baselineCompare").innerHTML = `
      <strong>Comparison vs. Doctor's Simple Rule (T &lt; 250 or &Delta;14d &le; -100):</strong><br/>
      Hybrid ML Accuracy: <strong>${tm.accuracy}%</strong> (Sensitivity <strong>${tm.sensitivity}%</strong>) vs.
      Simple Rule Accuracy: <strong>${doc.accuracy}%</strong> (Sensitivity <strong>${doc.sensitivity}%</strong>).
    `;

    // Feature importance bars
    const sortedImp = Object.entries(res.featureImportances)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7);
    const maxImp = Math.max(1, sortedImp[0][1]);
    $("featImpBars").innerHTML = sortedImp
      .map(
        ([fname, val]) => `
        <div class="bar-row">
          <span>${escapeHtml(FEATURE_LABELS[fname] || fname)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${(val / maxImp) * 100}%"></div></div>
          <strong>${val}%</strong>
        </div>
      `
      )
      .join("");

    // Populate unseen test patient dropdown safely (DOM textContent)
    const sel = $("selTestPatient");
    sel.innerHTML = "";
    res.testPids.forEach((pid) => {
      const opt = document.createElement("option");
      opt.value = pid;
      opt.textContent = pid;
      sel.appendChild(opt);
    });
    sel.onchange = () => drawPatientTrajectory(sel.value);
    if (res.testPids.length > 0) drawPatientTrajectory(res.testPids[0]);
  }

  function drawPatientTrajectory(pid) {
    const canvas = $("trajCanvas");
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const rows = state.evalResult.testMetrics.preds
      .filter((p) => p.row.patient_id === pid)
      .sort((a, b) => a.row.week - b.row.week);
    if (!rows.length) return;

    const padL = 55, padR = 25, padT = 20, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const minY = 100, maxY = 1100;
    const yToPx = (y) => padT + plotH - ((y - minY) / (maxY - minY)) * plotH;
    const xToPx = (i) => padL + (i / Math.max(1, rows.length - 1)) * plotW;

    // Ideal zone band (350-900)
    ctx.fillStyle = "rgba(22, 163, 74, 0.09)";
    ctx.fillRect(padL, yToPx(900), plotW, yToPx(350) - yToPx(900));

    // Danger line (230)
    ctx.strokeStyle = "#dc2626";
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(padL, yToPx(230));
    ctx.lineTo(W - padR, yToPx(230));
    ctx.stroke();

    // Watch line (350)
    ctx.strokeStyle = "#d97706";
    ctx.beginPath();
    ctx.moveTo(padL, yToPx(350));
    ctx.lineTo(W - padR, yToPx(350));
    ctx.stroke();
    ctx.setLineDash([]);

    // Y-axis labels
    ctx.fillStyle = "#64748b";
    ctx.font = "11px Segoe UI, sans-serif";
    [230, 350, 600, 900].forEach((val) => {
      ctx.fillText(`${val}`, 12, yToPx(val) + 4);
    });

    // Trajectory line
    ctx.strokeStyle = "#0f4c81";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    rows.forEach((p, i) => {
      const x = xToPx(i);
      const y = yToPx(p.row.testosterone_ng_dl);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Points & predicted alerts
    rows.forEach((p, i) => {
      const x = xToPx(i);
      const y = yToPx(p.row.testosterone_ng_dl);
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = p.res.riskFlag === 1 ? "#dc2626" : "#16a34a";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#334155";
      ctx.fillText(`W${p.row.week}`, x - 10, H - 12);
    });
  }

  // Step 3: Live Deployment Simulator
  const deployInputs = [
    ["in_t", "v_t"],
    ["in_d14", "v_d14"],
    ["in_base", "v_base"],
    ["in_lh", "v_lh"],
    ["in_e2", "v_e2"],
    ["in_sleep", "v_sleep"],
    ["in_temp", "v_temp"],
    ["in_stress", "v_stress"],
  ];

  deployInputs.forEach(([inId, lblId]) => {
    $(inId).addEventListener("input", () => {
      $(lblId).textContent = $(inId).value;
      state.patientAcked = false;
      state.doctorNotified = false;
      runLiveDeployPrediction();
    });
  });

  $("chkSilentMode").addEventListener("change", runLiveDeployPrediction);

  const PRESETS = {
    healthy: { t: 620, d14: 10, base: 610, lh: 4.5, e2: 26, sleep: 7.6, temp: 36.6, stress: 3 },
    early: { t: 380, d14: -65, base: 560, lh: 7.4, e2: 22, sleep: 5.4, temp: 37.5, stress: 8 },
    danger: { t: 195, d14: -75, base: 540, lh: 10.2, e2: 16, sleep: 5.0, temp: 37.0, stress: 8 },
    excess: { t: 960, d14: 75, base: 620, lh: 1.2, e2: 49, sleep: 6.0, temp: 37.0, stress: 7 },
  };

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = PRESETS[btn.dataset.preset];
      if (!p) return;
      $("in_t").value = p.t; $("v_t").textContent = p.t;
      $("in_d14").value = p.d14; $("v_d14").textContent = p.d14;
      $("in_base").value = p.base; $("v_base").textContent = p.base;
      $("in_lh").value = p.lh; $("v_lh").textContent = p.lh;
      $("in_e2").value = p.e2; $("v_e2").textContent = p.e2;
      $("in_sleep").value = p.sleep; $("v_sleep").textContent = p.sleep;
      $("in_temp").value = p.temp; $("v_temp").textContent = p.temp;
      $("in_stress").value = p.stress; $("v_stress").textContent = p.stress;
      state.patientAcked = false;
      state.doctorNotified = false;
      runLiveDeployPrediction();
    });
  });

  function runLiveDeployPrediction() {
    if (!state.evalResult) return;
    const t = Number($("in_t").value);
    const d14 = Number($("in_d14").value);
    const base = Number($("in_base").value);
    const lh = Number($("in_lh").value);
    const e2 = Number($("in_e2").value);
    const sleep = Number($("in_sleep").value);
    const temp = Number($("in_temp").value);
    const stress = Number($("in_stress").value);

    const sampleRow = {
      testosterone_ng_dl: t,
      delta_14d: d14,
      delta_30d: d14 * 1.6,
      lh_iu_l: lh,
      t_lh_ratio: Number((t / Math.max(lh, 0.5)).toFixed(2)),
      t_e2_ratio: Number((t / Math.max(e2, 5)).toFixed(2)),
      sleep_hours: sleep,
      body_temp_c: temp,
      stress_level: stress,
      days_below_350_30d: t < 350 || temp >= 37.3 ? 20 : 0,
      personal_zscore: Number(((t - base) / 40).toFixed(3)),
      out_of_ideal_dist: t < 350 ? 350 - t : t > 900 ? t - 900 : 0,
    };

    const pred = state.evalResult.pipeline.predire(sampleRow);
    const silent = $("chkSilentMode").checked;

    $("deployScoreText").textContent = `${pred.riskPct}%`;
    $("gaugeMarker").style.left = `${pred.riskPct}%`;
    $("deployLatency").textContent = `${pred.latencyMs} ms`;
    $("deployZone").textContent = `Medical Zone: ${pred.zone}`;
    $("compBoost").textContent = `${pred.components.boosting}%`;
    $("compAe").textContent = `${pred.components.autoEncodeur}%`;
    $("compIso").textContent = `${pred.components.isolationForest}%`;

    const banner = $("deployBanner");
    if (pred.riskFlag === 1) {
      banner.className = "alert-banner risk-high";
      $("deployHeadline").textContent = silent
        ? "HIGH RISK (Silent Mode — Logged, No Alert Sent)"
        : "HIGH RISK (+3w Fertility Alert Triggered)";
    } else if (pred.zoneCode === "watch") {
      banner.className = "alert-banner risk-watch";
      $("deployHeadline").textContent = "WATCH ZONE — Monitor Closely";
    } else {
      banner.className = "alert-banner risk-ok";
      $("deployHeadline").textContent = "NORMAL — Fertility Protected";
    }

    // Explicateur bars
    const maxImpact = Math.max(0.15, ...pred.explanations.map((e) => Math.abs(e.impact)));
    $("explicateurBars").innerHTML = pred.explanations
      .map((ex) => {
        const pct = Math.min(100, Math.round((Math.abs(ex.impact) / maxImpact) * 100));
        const dirClass = ex.impact >= 0 ? "pos" : "neg";
        const sign = ex.impact >= 0 ? "+" : "";
        return `
          <div class="bar-row">
            <span>${escapeHtml(ex.label)} (${escapeHtml(ex.value)})</span>
            <div class="bar-track"><div class="bar-fill ${dirClass}" style="width:${pct}%"></div></div>
            <strong>${sign}${ex.impact}</strong>
          </div>
        `;
      })
      .join("");

    // Figure 7 Daily Escalation Sequence
    if (silent) {
      $("escalationStatus").textContent = "Silent Mode active: score saved in evaluation log without disturbing patient.";
      $("btnPatientAck").disabled = true;
      $("btnEscalateDoc").disabled = true;
    } else if (pred.riskFlag === 1) {
      if (state.doctorNotified) {
        $("escalationStatus").textContent = "Doctor Alerted (Andrologist/Urologist notified via HDS API Gateway).";
      } else if (state.patientAcked) {
        $("escalationStatus").textContent = "Patient confirmed alert ('Vu / Confirmé'). Advice sent; doctor standby.";
      } else {
        $("escalationStatus").textContent = "Alert sent to Patient App first. Awaiting confirmation...";
      }
      $("btnPatientAck").disabled = state.patientAcked;
      $("btnEscalateDoc").disabled = state.doctorNotified;
    } else {
      $("escalationStatus").textContent = "No high-risk alert required. Routine tracking continues.";
      $("btnPatientAck").disabled = true;
      $("btnEscalateDoc").disabled = true;
    }
  }

  $("btnPatientAck").addEventListener("click", () => {
    state.patientAcked = true;
    runLiveDeployPrediction();
  });

  $("btnEscalateDoc").addEventListener("click", () => {
    state.doctorNotified = true;
    runLiveDeployPrediction();
  });

  $("btnExportModel").addEventListener("click", () => {
    if (!state.evalResult) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      architecture: "CRISP-DM PipelineHybride (AutoEncodeur + IsolationForest + Boosting)",
      threshold: state.evalResult.pipeline.threshold,
      metrics: {
        accuracy: state.evalResult.testMetrics.accuracy,
        sensitivity: state.evalResult.testMetrics.sensitivity,
        falseAlertsPerMonth: state.evalResult.testMetrics.falseAlertsPerMonth,
      },
      boostingTrees: state.evalResult.pipeline.boosting.trees.length,
      featureImportances: state.evalResult.featureImportances,
      modelArtifact: state.evalResult.pipeline.boosting,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "crisp_dm_fertility_model.json";
    a.click();
    URL.revokeObjectURL(url);
  });
})();
