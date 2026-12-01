"""The method check for IRI: Caledonia Rd, where IDOT measured IRI with an inertial profiler, against our LiDAR IRI
computed the same way as Beaverton's (colab/aria_lidar/profile_metrics.py on drive 2).

IDOT gives one IRI for the whole rated section (route 5030), so the comparison is the length-weighted mean of our
0.1-mi lane values over the same stretch (IRI averages linearly). Shown as measured and with the noise removed,
per lane. usage: python verify/caledonia_iri.py <work dir with inventory/caledonia-rd/surface_iri_0.1mi.csv>
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from shapely.geometry import LineString, Point
from shapely.ops import unary_union

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.lrs import to_spcs  # noqa: E402

work = Path(sys.argv[1])
TRAJ = Path.home() / "Downloads/Trajectory_Spreadsheet/REV_Data_CaledoniaRD.csv"

rated, props = [], set()
for f in json.loads((HERE.parent / "raw_data/idot_boone_roads.geojson").read_text())["features"]:
    p = f["properties"]
    if "CALEDONIA" in p["ROAD_NAME"] and float(p.get("IRI_WITH") or 0) > 0:
        c = np.asarray(f["geometry"]["coordinates"])[:, :2]
        rated.append(LineString(np.c_[to_spcs(c[:, 0], c[:, 1])]))
        props.add((p["IRI_WITH"], p["CRS_WITH"], p["SURF_TYP"], p["SURF_YR"]))
R = unary_union(rated)
print(f"IDOT rated section: {R.length:.0f} ft; IRI / CRS / surface / surface year: {sorted(props)}")

# drive 2's smoothed path, as profile_metrics builds it (same spline), to place each segment
sys.path.insert(0, str(work))
from v7_common import smooth_path, stations  # noqa: E402
P, T, N = smooth_path("caledonia-rd", 2)
O = stations("caledonia-rd")[["x", "y"]].iloc[0].to_numpy(float)
P = P + O

for name, base in (("0.1mi", 528), ("100ft", 100)):
    df = pd.read_csv(work / f"inventory/caledonia-rd/surface_iri_{name}.csv")
    mid = ((df.from_ft + df.to_ft) / 2).clip(0, len(P) - 1).astype(int)
    df["on_rated"] = [R.distance(Point(*P[i])) < 40 for i in mid]
    rows = []
    for lane in ("L", "R"):
        o, n = df[f"iri_{lane}_outer_in_mi"], df[f"iri_{lane}_inner_in_mi"]
        fo, fn = df[f"floor_{lane}_outer_in_mi"], df[f"floor_{lane}_inner_in_mi"]
        mri = (o + n) / 2
        corr = (np.sqrt(np.clip(o ** 2 - fo ** 2, 0, None)) + np.sqrt(np.clip(n ** 2 - fn ** 2, 0, None))) / 2
        sel = df.on_rated & mri.notna()
        rows.append(dict(lane=lane, segments=int(sel.sum()), length_ft=int(sel.sum() * base), mri_measured=mri[sel].mean(),
                         mri_noise_removed=corr[sel].mean(), median=corr[sel].median(), p10=corr[sel].quantile(.1), p90=corr[sel].quantile(.9),
                         floor_median=((fo + fn) / 2)[sel].median()))
    t = pd.DataFrame(rows)
    print(f"\n{name} segments on the IDOT-rated section (drive 2, both lanes):")
    print(t.round(1).to_string(index=False))
    both = df[df.on_rated]
    print(f"  both lanes, noise removed: mean {t.mri_noise_removed.mean():.0f} in/mi vs IDOT 72")
