# CRISP-DM Testosterone & Fertility Monitor (Python + Streamlit)

A simple Python data science web application based on the **CRISP-DM testosterone & male fertility case study**. Uses standard Python libraries (`pandas`, `scikit-learn`, `matplotlib`, and `streamlit`) to run CSV validation, patient-grouped modeling, and live browser deployment.

## Features

1. **Import & Data Preparation (`CRISP-DM Steps 2 & 3`)**
   - Upload any `.csv` file or load the included clean dataset (`data/testosterone_fertility_clean.csv`).
   - Checks missing (`NaN`) values, physiological bounds (`80–1500 ng/dL` testosterone, `0.3–25 IU/L` LH, `5–100 pg/mL` estradiol, sleep, body temperature, stress, age), and age-group balance.
   - Engineers per-patient features (`delta_14d`, `t_lh_ratio`, `t_e2_ratio`, `personal_zscore`, `out_of_ideal_dist`).

2. **Modeling & Evaluation (`CRISP-DM Steps 4 & 5`)**
   - Splits patients with `GroupShuffleSplit` (no patient overlap between train and test).
   - Trains `GradientBoostingClassifier` + `IsolationForest` from `scikit-learn`.
   - Reports Accuracy, Sensitivity (target >= 90%), False Alerts/Month (target < 2), Confusion Matrix, Feature Importances, unseen patient trajectories, and comparison vs. a simple doctor threshold rule.

3. **Live Deployment (`CRISP-DM Step 6`)**
   - Interactive patient simulator with clinical presets (*Healthy*, *Early Drop*, *Danger <230*, *Excess >900*), **Silent Mode**, and Patient → Doctor alert escalation.

## Project Files

| File | Description |
| --- | --- |
| `app.py` | Main Streamlit web application |
| `dataset.py` | Script that generates `data/testosterone_fertility_clean.csv` |
| `data/testosterone_fertility_clean.csv` | Clean 200-row dataset (20 patients × 10 biweekly visits, 0% NaNs) |
| `requirements.txt` | Python dependencies (`streamlit`, `pandas`, `scikit-learn`, `matplotlib`) |

## Run Locally

```bash
pip install -r requirements.txt
streamlit run app.py
```

Then open `http://localhost:8501` in your browser.
