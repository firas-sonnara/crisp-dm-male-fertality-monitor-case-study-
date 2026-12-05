# CRISP-DM Testosterone & Fertility Monitor

A lightweight, client-side web application that turns the **CRISP-DM testosterone & male fertility case study** into an interactive browser workflow. You can import a clean CSV dataset, validate data ranges and missingness, train the hybrid detection model directly in your browser, and run live risk predictions with patient-to-doctor alert escalation.

Everything runs locally in the browser with no backend server, no external dependencies, and no patient data leaving your device.

---

## Live Workflow Overview

### 1. Import & Data Preparation (CRISP-DM Steps 2 & 3)
- Upload any `.csv` file (up to 5 MB / 25,000 rows) or load the bundled clean dataset (`data/testosterone_fertility_clean.csv`).
- Automatically audits:
  - Missing (`NaN`) cell rate and small-gap imputation
  - Valid physiological bounds (Testosterone `80–1500 ng/dL`, LH `0.3–25 IU/L`, Estradiol `5–100 pg/mL`, Sleep `2–14 h`, Body Temp `35.0–41.5 °C`, Stress `1–10`, Age `18–75`)
  - Class balance and age-bracket distribution (to catch sampling bias)
- Engineers per-patient longitudinal features:
  - 14-day and 30-day testosterone velocity (`delta_14d`, `delta_30d`)
  - Hormone ratios (`t_lh_ratio`, `t_e2_ratio`)
  - 30-day low-zone / fever count (`days_below_350_30d`)
  - Personal baseline z-score (`personal_zscore`) and distance outside the ideal `350–900 ng/dL` band (`out_of_ideal_dist`)

### 2. On-Browser Modeling & Evaluation (CRISP-DM Steps 4 & 5)
Implements the modular hybrid pipeline in plain JavaScript (`js/crispPipeline.js`):
- `AutoEncodeurDetecteur`: flags deviations from normal physiological rhythm.
- `IsolationForestDetecteur`: flags isolated outlier measurements.
- `BoostingDetecteur`: class-weighted depth-2 gradient boosted trees trained to anticipate fertility risk 2–4 weeks ahead.
- `PipelineHybride`: combines the three scores and exposes per-feature attributions (`Explicateur`).

Models are evaluated using a **patient-grouped split** (so no patient appears in both training and test sets) and benchmarked against a simple threshold rule (`T < 250` or `Δ14d <= -100` or `T > 920`).

### 3. On-Browser Deployment (CRISP-DM Step 6)
- Interactive patient simulator with clinical presets (*Healthy*, *Early Drop*, *Danger <230*, *Excess >900*).
- Sub-millisecond on-device risk scoring, zone classification (`<230` danger, `230–350` watch, `350–900` ideal, `>900` excess), and feature impact breakdown.
- **Silent Mode** toggle for logging evaluations without sending alerts, plus the Patient → Doctor escalation controls and JSON model export.

---

## Project Structure

| File | Purpose |
| --- | --- |
| `index.html` | Main 3-step browser interface with CSP and referrer headers |
| `styles.css` | Responsive clinical dashboard styles |
| `js/crispPipeline.js` | CSV audit, feature engineering, hybrid ML pipeline, and evaluation |
| `js/app.js` | UI controller, canvas trajectory chart, and deployment simulator |
| `js/defaultDataset.js` | Offline fallback copy of the clean dataset for `file://` usage |
| `data/testosterone_fertility_clean.csv` | Clean 200-row dataset (20 patients × 10 biweekly visits, 0% NaNs, balanced ages) |
| `dataset.py` | Deterministic Python script that reproduces the clean CSV dataset |
| `.github/workflows/pages.yml` | GitHub Actions workflow for automatic GitHub Pages deployment |
| `.nojekyll` | Serves static files as-is on GitHub Pages |

---

## Dataset Schema

Required CSV columns:
- `patient_id` — anonymized patient identifier (e.g., `PAT_001`)
- `week` — visit week (`0, 2, 4, ...`)
- `testosterone_ng_dl` — morning total testosterone in ng/dL
- `fertility_risk_3w` — binary label (`0` = normal, `1` = at risk in +3 weeks)

Optional columns (imputed to healthy medians if omitted):
`age`, `lh_iu_l`, `estradiol_pg_ml`, `sleep_hours`, `body_temp_c`, `stress_level`, `event`

---

## Running Locally

Open `index.html` directly in your browser, or run any static server from the project root:

```bash
python -m http.server 8765
# or
npx serve .
```

## Deploying on GitHub Pages

1. Push this repository to GitHub (`main` or `master` branch).
2. In your GitHub repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. The workflow in `.github/workflows/pages.yml` will build and publish your site automatically at:
   `https://<your-username>.github.io/<your-repo-name>/`
