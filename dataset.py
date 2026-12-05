"""Generates the clean testosterone & fertility CSV dataset (20 patients, 200 rows)."""

import csv
import math
import os
import random

OUTPUT_PATH = os.path.join(os.path.dirname(__file__), "data", "testosterone_fertility_clean.csv")


def generate_dataset(seed: int = 42) -> list[dict]:
    rng = random.Random(seed)
    rows = []

    # 20 anonymized patients: balanced ages (24-44), interleaved risk types (no age bias)
    decline_ids = {2, 5, 8, 11, 14, 17}
    excess_ids = {6, 15}
    profiles = []
    for idx in range(1, 21):
        patient_id = f"PAT_{idx:03d}"
        age = 24 + ((idx - 1) * 21) // 20  # evenly spread 24..44
        if idx in decline_ids:
            kind = "decline"
            base_t = rng.uniform(490, 610)
        elif idx in excess_ids:
            kind = "excess"
            base_t = rng.uniform(560, 660)
        else:
            kind = "stable"
            base_t = rng.uniform(490, 760)
        profiles.append((patient_id, age, kind, base_t))

    for patient_id, age, kind, base_t in profiles:
        prev_t = base_t
        for step in range(10):
            week = step * 2  # biweekly checkups: weeks 0..18
            event = "none"

            if kind == "stable":
                t_val = base_t + math.sin(step * 0.7) * 24 + rng.uniform(-20, 20)
                lh = rng.uniform(3.2, 6.8)
                e2 = rng.uniform(18, 34)
                sleep = rng.uniform(6.8, 8.4)
                temp = rng.uniform(36.4, 36.9)
                stress = rng.randint(2, 5)
                if step == 4 and rng.random() < 0.5:
                    event = "intense_sport"
                    t_val -= 25
                    stress = 5

            elif kind == "decline":
                if step < 3:
                    t_val = base_t + rng.uniform(-16, 16)
                    lh = rng.uniform(3.5, 6.2)
                    e2 = rng.uniform(20, 32)
                    sleep = rng.uniform(6.6, 8.0)
                    temp = rng.uniform(36.5, 36.9)
                    stress = rng.randint(3, 5)
                else:
                    drop = (step - 2) * rng.uniform(52, 64)
                    t_val = max(145.0, base_t - drop + rng.uniform(-12, 12))
                    lh = rng.uniform(7.5, 12.2) if t_val < 380 else rng.uniform(5.4, 7.8)
                    e2 = rng.uniform(12, 22) if t_val < 320 else rng.uniform(18, 29)
                    sleep = rng.uniform(4.7, 6.1)
                    stress = rng.randint(6, 9)
                    if step in (4, 5):
                        event = "fever"
                        temp = rng.uniform(37.7, 38.5)
                    elif step in (6, 7):
                        event = "high_heat"
                        temp = rng.uniform(37.4, 37.9)
                    else:
                        temp = rng.uniform(36.7, 37.3)

            else:  # excess (>900 ng/dL)
                if step < 4:
                    t_val = base_t + rng.uniform(-16, 16)
                    lh = rng.uniform(3.5, 6.0)
                    e2 = rng.uniform(22, 34)
                    sleep = rng.uniform(6.5, 8.0)
                    temp = rng.uniform(36.5, 36.9)
                    stress = rng.randint(3, 5)
                else:
                    rise = (step - 3) * rng.uniform(62, 74)
                    t_val = min(1080.0, base_t + rise + rng.uniform(-12, 12))
                    lh = rng.uniform(0.9, 1.8) if t_val > 850 else rng.uniform(1.8, 3.0)
                    e2 = rng.uniform(40, 54) if t_val > 850 else rng.uniform(32, 42)
                    sleep = rng.uniform(5.3, 6.7)
                    temp = rng.uniform(36.7, 37.2)
                    stress = rng.randint(5, 8)
                    if step >= 5:
                        event = "medication"

            # Keep all values strictly in valid physiological ranges
            t_val = round(min(1150.0, max(120.0, t_val)), 1)
            lh = round(min(15.0, max(0.7, lh)), 2)
            e2 = round(min(60.0, max(10.0, e2)), 1)
            sleep = round(min(9.5, max(4.2, sleep)), 1)
            temp = round(min(39.0, max(36.1, temp)), 2)

            delta_14d = round(t_val - prev_t, 1) if step > 0 else 0.0
            prev_t = t_val

            # Ground truth risk at +3 weeks (early warning 2-4 weeks before sperm degradation)
            is_risk = (
                t_val < 230
                or t_val > 900
                or (t_val < 430 and delta_14d <= -45)
                or (t_val < 350 and (stress >= 6 or sleep < 6.3 or temp >= 37.3 or lh > 7.5))
            )

            rows.append({
                "patient_id": patient_id,
                "week": week,
                "age": age,
                "testosterone_ng_dl": t_val,
                "lh_iu_l": lh,
                "estradiol_pg_ml": e2,
                "sleep_hours": sleep,
                "body_temp_c": temp,
                "stress_level": stress,
                "event": event,
                "fertility_risk_3w": 1 if is_risk else 0,
            })

    return rows


def main():
    os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
    rows = generate_dataset()
    fieldnames = list(rows[0].keys())
    with open(OUTPUT_PATH, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    pos = sum(r["fertility_risk_3w"] for r in rows)
    print(f"Generated {len(rows)} rows ({pos} at-risk, {len(rows) - pos} normal) -> {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
