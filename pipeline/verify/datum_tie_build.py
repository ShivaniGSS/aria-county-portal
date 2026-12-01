"""Build the along-road vertical tie table for a road: aria/datum_ties/<road>.csv (+ .json with how it was made).

Input: verify/elevation_check.csv (LiDAR crown and the USGS 3DEP 1-m DEM every 100 ft, from elevation_check.py).
The tie at a station = median of (DEM - LiDAR crown) over the check points within +-660 ft (a quarter mile in all); at
least 5 points, else the nearest 5. Rows every 100 ft; aria/datum.py interpolates linearly between rows.

Why a running median and not one constant: uGRIDD gives the survey's vertical error as 3.21-3.41 ft, and repeat drives
show GNSS height wander of about +-0.09 ft between drives. Block cross-validation decides the window: leave out each
block of the road, predict its check points from the rest, and take the median absolute error.

usage (from pipeline/): python verify/datum_tie_build.py [ROAD_ID]   (default beaverton-rd)
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
ROAD = sys.argv[1] if len(sys.argv) > 1 else "beaverton-rd"
HALF, MIN_N, STEP = 660.0, 5, 100.0


def running(st, v, at, half=HALF, min_n=MIN_N):
    """median of v within +-half ft of each station in `at` (the nearest min_n where fewer); and how many were used"""
    out, n = [], []
    for s in at:
        d = np.abs(st - s)
        m = d <= half
        if m.sum() < min_n:
            m = np.zeros(len(st), bool); m[np.argsort(d)[:min_n]] = True
        out.append(float(np.median(v[m]))); n.append(int(m.sum()))
    return np.array(out), np.array(n)


def cv(st, v, block, half):
    """held-out median abs error: each block left out in turn, predicted from the rest (half None = one constant)"""
    err = []
    for b0 in np.arange(0, st.max() + block, block):
        hold = (st >= b0) & (st < b0 + block)
        if not hold.any():
            continue
        if half is None:
            pred = np.full(hold.sum(), np.median(v[~hold]))
        else:
            pred = running(st[~hold], v[~hold], st[hold], half)[0]
        err += list(np.abs(pred - v[hold]))
    return float(np.median(err))


ec = pd.read_csv(HERE / "verify/elevation_check.csv").dropna(subset=["d"])
st, v = ec.station_ft.to_numpy(float), -ec.d.to_numpy(float)                 # DEM - LiDAR crown = the tie needed
length = json.loads((HERE.parent / f"data/boone-il/roads/{ROAD}/road.json").read_text())["records"][0]["length_ft"]
rows = np.arange(0, length + STEP, STEP)
rows[-1] = min(rows[-1], length)
tie, n = running(st, v, rows)
T = HERE / "aria/datum_ties"
T.mkdir(exist_ok=True)
pd.DataFrame({"station_ft": rows.round(1), "tie_ft": tie.round(3), "n_points": n}).to_csv(T / f"{ROAD}.csv", index=False)

table = []
for block in (1000, 2000):
    for name, half in (("constant", None), ("1320-ft running median", 660), ("2640-ft running median", 1320), ("5280-ft running median", 2640)):
        table.append({"block_ft": block, "tie": name, "held_out_median_abs_error_ft": round(cv(st, v, block, half), 3)})
half_mile = [{"from_ft": a, "median_ft": round(float(np.median(v[(st >= a) & (st < a + 2640)])), 2)}
             for a in np.arange(0, st.max(), 2640) if ((st >= a) & (st < a + 2640)).any()]
meta = {"road_id": ROAD, "points": int(len(v)), "window_ft": 2 * HALF, "min_points": MIN_N, "row_step_ft": STEP,
        "tie_min_ft": round(float(tie.min()), 2), "tie_max_ft": round(float(tie.max()), 2),
        "source": "verify/elevation_check.csv (USGS 3DEP 1-m DEM - LiDAR crown, every 100 ft)",
        "half_mile_medians": half_mile, "cross_validation": table}
(T / f"{ROAD}.json").write_text(json.dumps(meta, indent=1, ensure_ascii=False) + "\n")

print(f"{ROAD}: {len(v)} check points; tie {tie.min():+.2f} to {tie.max():+.2f} ft over {len(rows)} rows every {STEP:.0f} ft "
      f"(window +-{HALF:.0f} ft, at least {MIN_N} points); rows using the nearest-{MIN_N} rule: {int((n == MIN_N).sum())}")
print("DEM - LiDAR crown, half-mile medians: " + ", ".join(f"{h['from_ft']:.0f}: {h['median_ft']:+.2f}" for h in half_mile))
print("\nblock cross-validation, held-out median abs error (ft):")
print(pd.DataFrame(table).pivot(index="tie", columns="block_ft", values="held_out_median_abs_error_ft").to_string())
print(f"\nlargest change of the tie between 100-ft rows: {np.abs(np.diff(tie)).max():.3f} ft")
