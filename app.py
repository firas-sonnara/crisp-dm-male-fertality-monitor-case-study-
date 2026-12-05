"""Simple CRISP-DM Testosterone & Fertility Monitor (Python + Streamlit)."""

import os
import time
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import streamlit as st
from sklearn.ensemble import GradientBoostingClassifier, IsolationForest
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.model_selection import GroupShuffleSplit

DEFAULT_CSV = os.path.join(os.path.dirname(__file__), "data", "testosterone_fertility_clean.csv")
SIMPLE_CSV = os.path.join(os.path.dirname(__file__), "data", "testosterone_sample_simple.csv")

FEATURES = [
    "testosterone_ng_dl",
    "delta_14d",
    "lh_iu_l",
    "t_lh_ratio",
    "t_e2_ratio",
    "sleep_hours",
    "body_temp_c",
    "stress_level",
    "personal_zscore",
    "out_of_ideal_dist",
]

BOUNDS = {
    "age": (18, 75),
    "testosterone_ng_dl": (80, 1500),
    "lh_iu_l": (0.3, 25),
    "estradiol_pg_ml": (5, 100),
    "sleep_hours": (2.0, 14.0),
    "body_temp_c": (35.0, 41.5),
    "stress_level": (1, 10),
}

st.set_page_config(page_title="CRISP-DM Testosterone & Fertility Monitor", layout="wide")

# Match the clean blue medical dashboard header
st.markdown(
    """
    <style>
      .top-banner {
        background: linear-gradient(135deg, #0b3a63, #0f4c81 60%, #0369a1);
        color: white; padding: 18px 24px; border-radius: 12px; margin-bottom: 18px;
      }
      .top-banner h1 { margin: 0; font-size: 1.5rem; }
      .top-banner p { margin: 4px 0 10px; opacity: 0.9; font-size: 0.9rem; }
      .pill { display: inline-block; background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.3);
              padding: 3px 10px; border-radius: 999px; font-size: 0.78rem; margin-right: 6px; font-weight: 600; }
    </style>
    <div class="top-banner">
      <h1>CRISP-DM Testosterone &amp; Fertility Monitor</h1>
      <p>Simple Python + scikit-learn Pipeline &bull; Early Detection (+3 Weeks)</p>
      <span class="pill">Target Sensitivity &ge; 90%</span>
      <span class="pill">False Alerts &lt; 2/mo</span>
      <span class="pill">On-Device &lt; 1s</span>
    </div>
    """,
    unsafe_allow_html=True,
)


def prepare_dataset(raw_df):
    df = raw_df.copy()
    df.columns = [str(c).strip() for c in df.columns]

    # Support both full schema and simple Excel-style schema (patient, age, date, moment, testosterone, risque)
    df = df.rename(columns={
        "patient": "patient_id",
        "testosterone": "testosterone_ng_dl",
        "risque": "fertility_risk_3w",
    })

    if "week" not in df.columns and "date" in df.columns:
        parsed_dt = pd.to_datetime(df["date"], errors="coerce")
        df["week"] = (parsed_dt - parsed_dt.groupby(df["patient_id"]).transform("min")).dt.days / 7.0

    if not {"patient_id", "week", "testosterone_ng_dl"}.issubset(df.columns):
        raise ValueError("CSV must contain patient/patient_id, week/date, and testosterone/testosterone_ng_dl.")

    nan_pct = float(raw_df.isna().sum().sum()) / max(1, raw_df.size) * 100
    df = df.dropna(subset=["patient_id", "week", "testosterone_ng_dl"]).copy()

    defaults = {"age": 33, "lh_iu_l": 4.8, "estradiol_pg_ml": 25.0, "sleep_hours": 7.2, "body_temp_c": 36.7, "stress_level": 4}
    for col, val in defaults.items():
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce").fillna(val)
        else:
            df[col] = float(val)

    # Enrich defaults from simple 'moment' column when detailed sensor columns aren't provided
    if "moment" in df.columns and "body_temp_c" not in raw_df.columns:
        m = df["moment"].astype(str).str.lower()
        df.loc[m.str.contains("fievre"), ["body_temp_c", "stress_level", "sleep_hours"]] = [38.0, 8, 5.3]
        df.loc[m.str.contains("chaleur"), ["body_temp_c", "stress_level", "sleep_hours"]] = [37.6, 7, 5.5]
        df.loc[m.str.contains("traitement"), ["lh_iu_l", "estradiol_pg_ml", "stress_level"]] = [1.5, 45.0, 6]
        df.loc[m.str.contains("sport"), "stress_level"] = 5

    valid = pd.Series(True, index=df.index)
    for col, (lo, hi) in BOUNDS.items():
        valid &= df[col].between(lo, hi)
    dropped = int((~valid).sum())
    df = df[valid].sort_values(["patient_id", "week"]).reset_index(drop=True)

    if len(df) < 10 or df["patient_id"].nunique() < 2:
        raise ValueError("Need at least 10 valid rows across 2 or more patients.")

    # Feature engineering (CRISP-DM Step 3.2)
    df["delta_14d"] = df.groupby("patient_id")["testosterone_ng_dl"].diff().fillna(0.0).round(1)
    df["t_lh_ratio"] = (df["testosterone_ng_dl"] / df["lh_iu_l"].clip(lower=0.5)).round(2)
    df["t_e2_ratio"] = (df["testosterone_ng_dl"] / df["estradiol_pg_ml"].clip(lower=5.0)).round(2)

    base_mean = df.groupby("patient_id")["testosterone_ng_dl"].transform(lambda s: s.iloc[:3].mean())
    df["personal_zscore"] = ((df["testosterone_ng_dl"] - base_mean) / 40.0).round(2)
    df["out_of_ideal_dist"] = np.where(
        df["testosterone_ng_dl"] < 350,
        350 - df["testosterone_ng_dl"],
        np.where(df["testosterone_ng_dl"] > 900, df["testosterone_ng_dl"] - 900, 0.0),
    ).round(1)

    if "fertility_risk_3w" not in df.columns:
        df["fertility_risk_3w"] = (
            (df["testosterone_ng_dl"] < 230)
            | (df["testosterone_ng_dl"] > 900)
            | ((df["testosterone_ng_dl"] < 430) & (df["delta_14d"] <= -45))
            | ((df["testosterone_ng_dl"] < 350) & (df["stress_level"] >= 6))
        ).astype(int)
    else:
        df["fertility_risk_3w"] = pd.to_numeric(df["fertility_risk_3w"], errors="coerce").fillna(0).astype(int)

    quality = max(0, round(100 - nan_pct * 4 - (dropped / max(1, len(raw_df))) * 40))
    return df, {"nan_pct": nan_pct, "dropped": dropped, "quality": quality}


def train_pipeline(df, test_ratio, threshold):
    splitter = GroupShuffleSplit(n_splits=1, test_size=test_ratio, random_state=42)
    train_idx, test_idx = next(splitter.split(df[FEATURES], df["fertility_risk_3w"], groups=df["patient_id"]))
    train_df, test_df = df.iloc[train_idx], df.iloc[test_idx].copy()

    t0 = time.perf_counter()
    gb = GradientBoostingClassifier(n_estimators=60, max_depth=2, learning_rate=0.12, random_state=42)
    weights = np.where(train_df["fertility_risk_3w"] == 1, 1.6, 1.0)
    gb.fit(train_df[FEATURES], train_df["fertility_risk_3w"], sample_weight=weights)

    normals = train_df[train_df["fertility_risk_3w"] == 0][FEATURES]
    iso = IsolationForest(contamination=0.12, random_state=42)
    iso.fit(normals if len(normals) >= 10 else train_df[FEATURES])
    train_ms = (time.perf_counter() - t0) * 1000

    t1 = time.perf_counter()
    gb_prob = gb.predict_proba(test_df[FEATURES])[:, 1]
    iso_raw = -iso.decision_function(test_df[FEATURES])
    iso_prob = 1 / (1 + np.exp(-iso_raw * 4))
    test_df["pred_score"] = 0.85 * gb_prob + 0.15 * iso_prob
    test_df["pred_flag"] = (test_df["pred_score"] >= threshold).astype(int)
    infer_ms = (time.perf_counter() - t1) * 1000 / max(1, len(test_df))

    y_true = test_df["fertility_risk_3w"].values
    y_pred = test_df["pred_flag"].values
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    n_pts = max(1, test_df["patient_id"].nunique())
    false_mo = fp / (n_pts * max(1.0, len(test_df) / n_pts / 2))

    doc_pred = ((test_df["testosterone_ng_dl"] < 250) | (test_df["delta_14d"] <= -100) | (test_df["testosterone_ng_dl"] > 920)).astype(int)

    return {
        "gb": gb,
        "iso": iso,
        "threshold": threshold,
        "test_df": test_df,
        "acc": accuracy_score(y_true, y_pred) * 100,
        "sens": recall_score(y_true, y_pred, zero_division=0) * 100,
        "prec": precision_score(y_true, y_pred, zero_division=0) * 100,
        "f1": f1_score(y_true, y_pred, zero_division=0) * 100,
        "false_mo": false_mo,
        "cm": (tp, fn, fp, tn),
        "train_ms": train_ms,
        "infer_ms": infer_ms,
        "doc_acc": accuracy_score(y_true, doc_pred) * 100,
        "doc_sens": recall_score(y_true, doc_pred, zero_division=0) * 100,
    }


tab1, tab2, tab3 = st.tabs(["1. Import & Data Preparation", "2. On-Browser Modeling", "3. Live Deployment"])

# --- STEP 1: IMPORT & AUDIT ---
with tab1:
    st.subheader("Import & Validate Dataset (CRISP-DM Steps 2 & 3)")
    col_up, col_btn = st.columns([3, 1])
    with col_up:
        uploaded = st.file_uploader("Upload a clean CSV file", type=["csv"])
    with col_btn:
        st.write("")
        st.write("")
        load_default = st.button("Load Default Clean Dataset", type="primary", use_container_width=True)

    with st.expander("See expected CSV format & download sample"):
        st.markdown(
            "**Simple format (6 columns):** `patient`, `age`, `date`, `moment`, `testosterone`, `risque`  \n"
            "**Or full format:** `patient_id`, `week`, `testosterone_ng_dl`, `fertility_risk_3w` (+ hormones/lifestyle)."
        )
        sample_snippet = (
            "patient,age,date,moment,testosterone,risque\n"
            "P1,24,1/1/2026,matin_7h_10h,656.0,0\n"
            "P1,24,1/15/2026,matin_7h_10h,686.4,0\n"
            "P2,25,2/26/2026,matin_fievre,426.3,0\n"
            "P2,25,3/12/2026,matin_fievre,339.8,1\n"
            "P2,25,4/23/2026,matin_7h_10h,193.8,1"
        )
        st.code(sample_snippet, language="csv")
        dl1, dl2 = st.columns(2)
        if os.path.exists(SIMPLE_CSV):
            with open(SIMPLE_CSV, "rb") as f:
                dl1.download_button("Download Simple Sample CSV (6 cols)", f, file_name="testosterone_sample_simple.csv", mime="text/csv")
        if os.path.exists(DEFAULT_CSV):
            with open(DEFAULT_CSV, "rb") as f:
                dl2.download_button("Download Full Sample CSV (11 cols)", f, file_name="testosterone_fertility_clean.csv", mime="text/csv")

    if uploaded is not None or load_default:
        try:
            raw = pd.read_csv(uploaded if uploaded is not None else DEFAULT_CSV)
            df_clean, audit = prepare_dataset(raw)
            st.session_state["df"] = df_clean
            st.session_state["audit"] = audit
            st.session_state.pop("model_res", None)
            st.success(f"Loaded {len(df_clean)} valid rows across {df_clean['patient_id'].nunique()} patients.")
        except Exception as exc:
            st.error(str(exc))

    if "df" in st.session_state:
        df = st.session_state["df"]
        audit = st.session_state["audit"]
        c1, c2, c3, c4 = st.columns(4)
        c1.metric("Quality Score", f"{audit['quality']}/100")
        c2.metric("Missing (NaN) Rate", f"{audit['nan_pct']:.2f}%")
        c3.metric("Valid Rows / Patients", f"{len(df)} / {df['patient_id'].nunique()}")
        pos = int(df["fertility_risk_3w"].sum())
        c4.metric("At-Risk Labels", f"{pos} ({pos / len(df) * 100:.1f}%)")

        st.caption("Age-group risk balance check & engineered features preview:")
        age_groups = pd.cut(df["age"], bins=[17, 29, 37, 100], labels=["<30", "30-37", "38+"])
        st.bar_chart(df.groupby(age_groups, observed=False)["fertility_risk_3w"].mean() * 100, height=180)
        st.dataframe(df[["patient_id", "week", "age", "testosterone_ng_dl", "delta_14d", "t_lh_ratio", "personal_zscore", "fertility_risk_3w"]].head(20), use_container_width=True)

# --- STEP 2: MODELING & EVALUATION ---
with tab2:
    st.subheader("Train Hybrid Model & Patient-Grouped Evaluation (CRISP-DM Steps 4 & 5)")
    if "df" not in st.session_state:
        st.info("Load a dataset in Step 1 first.")
    else:
        c_split, c_thresh, c_go = st.columns([2, 2, 1])
        test_ratio = c_split.slider("Test Patient Split", 0.20, 0.40, 0.30, 0.05)
        threshold = c_thresh.slider("Alert Threshold", 0.25, 0.75, 0.48, 0.01)
        with c_go:
            st.write("")
            if st.button("Train Hybrid Model", type="primary", use_container_width=True):
                st.session_state["model_res"] = train_pipeline(st.session_state["df"], test_ratio, threshold)

        if "model_res" in st.session_state:
            res = st.session_state["model_res"]
            tp, fn, fp, tn = res["cm"]
            m1, m2, m3, m4 = st.columns(4)
            m1.metric("Test Accuracy", f"{res['acc']:.1f}%")
            m2.metric("Sensitivity (Recall)", f"{res['sens']:.1f}%", "Goal >= 90%")
            m3.metric("False Alerts / Mo", f"{res['false_mo']:.2f}", "Goal < 2.0")
            m4.metric("Train / Infer Speed", f"{res['train_ms']:.0f}ms / {res['infer_ms']:.2f}ms")

            st.write(
                f"**Confusion Matrix:** `TP={tp}`, `FN={fn}`, `FP={fp}`, `TN={tn}` (Precision `{res['prec']:.1f}%`, F1 `{res['f1']:.1f}%`)  \n"
                f"**Vs. Doctor's Simple Rule (`T<250 or Δ14d≤-100`):** Rule Accuracy `{res['doc_acc']:.1f}%`, Sensitivity `{res['doc_sens']:.1f}%`"
            )

            left, right = st.columns(2)
            with left:
                fig, ax = plt.subplots(figsize=(5, 3.3))
                pd.Series(res["gb"].feature_importances_, index=FEATURES).sort_values().plot(kind="barh", ax=ax, color="#0f4c81")
                ax.set_title("Feature Importances (Gradient Boosting)")
                plt.tight_layout()
                st.pyplot(fig)
                plt.close(fig)

            with right:
                test_df = res["test_df"]
                pid = st.selectbox("Unseen Test Patient Trajectory", sorted(test_df["patient_id"].unique()))
                pt = test_df[test_df["patient_id"] == pid].sort_values("week")
                fig2, ax2 = plt.subplots(figsize=(5, 3.3))
                ax2.axhspan(350, 900, color="#16a34a", alpha=0.1, label="Ideal (350-900)")
                ax2.axhline(230, color="#dc2626", linestyle="--", label="Danger (<230)")
                ax2.plot(pt["week"], pt["testosterone_ng_dl"], marker="o", color="#0f4c81")
                risk_pts = pt[pt["pred_flag"] == 1]
                ax2.scatter(risk_pts["week"], risk_pts["testosterone_ng_dl"], color="#dc2626", zorder=5, label="Predicted Alert")
                ax2.set_title(f"Patient {pid} Testosterone Trajectory")
                ax2.set_xlabel("Week")
                ax2.set_ylabel("ng/dL")
                ax2.legend(fontsize=8)
                plt.tight_layout()
                st.pyplot(fig2)
                plt.close(fig2)

# --- STEP 3: LIVE DEPLOYMENT ---
with tab3:
    st.subheader("Live Patient Simulator & Alert Flow (CRISP-DM Step 6)")
    if "model_res" not in st.session_state:
        st.info("Train the model in Step 2 first.")
    else:
        res = st.session_state["model_res"]
        presets = {
            "Healthy": (620, 10, 610, 4.5, 26, 7.6, 36.6, 3),
            "Early Drop": (380, -65, 560, 7.4, 22, 5.4, 37.5, 8),
            "Danger <230": (195, -75, 540, 10.2, 16, 5.0, 37.0, 8),
            "Excess >900": (960, 75, 620, 1.2, 49, 6.0, 37.0, 7),
        }
        choice = st.radio("Quick Preset", list(presets.keys()), horizontal=True, index=1)
        p = presets[choice]

        c_a, c_b = st.columns(2)
        with c_a:
            t_val = st.slider("Testosterone (ng/dL)", 120, 1100, p[0], 5)
            d14 = st.slider("14-Day Velocity (Δ ng/dL)", -160, 160, p[1], 5)
            base = st.slider("Patient Baseline (ng/dL)", 350, 800, p[2], 10)
            lh = st.slider("LH Hormone (IU/L)", 0.8, 14.0, float(p[3]), 0.2)
        with c_b:
            e2 = st.slider("Estradiol (pg/mL)", 10, 58, p[4], 1)
            sleep = st.slider("Sleep (hours)", 4.0, 9.5, float(p[5]), 0.1)
            temp = st.slider("Body Temp (°C)", 36.1, 39.0, float(p[6]), 0.1)
            stress = st.slider("Stress (1-10)", 1, 10, p[7], 1)

        silent = st.checkbox("Silent Mode (log prediction without sending alerts)")

        sample = pd.DataFrame([{
            "testosterone_ng_dl": t_val,
            "delta_14d": d14,
            "lh_iu_l": lh,
            "t_lh_ratio": t_val / max(lh, 0.5),
            "t_e2_ratio": t_val / max(e2, 5.0),
            "sleep_hours": sleep,
            "body_temp_c": temp,
            "stress_level": stress,
            "personal_zscore": (t_val - base) / 40.0,
            "out_of_ideal_dist": max(0.0, 350 - t_val) if t_val < 350 else max(0.0, t_val - 900),
        }])

        t_inf = time.perf_counter()
        gb_p = float(res["gb"].predict_proba(sample[FEATURES])[0, 1])
        iso_raw = float(-res["iso"].decision_function(sample[FEATURES])[0])
        iso_p = float(1 / (1 + np.exp(-iso_raw * 4)))
        score = 0.85 * gb_p + 0.15 * iso_p
        lat_ms = (time.perf_counter() - t_inf) * 1000
        is_risk = score >= res["threshold"]

        zone = "Danger (<230 ng/dL)" if t_val < 230 else "Watch (230-350 ng/dL)" if t_val < 350 else "Ideal (350-900 ng/dL)" if t_val <= 900 else "High (>900 ng/dL)"

        if is_risk and silent:
            st.warning(f"HIGH RISK ({score*100:.0f}%) — Silent Mode logged ({lat_ms:.2f} ms) | Zone: {zone}")
        elif is_risk:
            st.error(f"HIGH RISK (+3w Fertility Alert): {score*100:.0f}% ({lat_ms:.2f} ms) | Zone: {zone}")
            b1, b2 = st.columns(2)
            if b1.button("Patient: Mark Seen / Confirmed"):
                st.info("Patient confirmed alert. Advice sent; doctor on standby.")
            if b2.button("No Reply -> Alert Doctor"):
                st.error("Doctor notified for clinical review.")
        else:
            st.success(f"NORMAL — Fertility Protected: {score*100:.0f}% ({lat_ms:.2f} ms) | Zone: {zone}")
