"""Checks every placed asset on Beaverton Rd three ways:
1. its station/offset against its own coordinates (re-located on the road line),
2. its offset/side against the LiDAR run's own offset from the drive path (final_assets.csv),
3. its LiDAR position projected into the photo it was detected in: does it fall inside the detector's box?

usage (from pipeline/): python verify/asset_check.py
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.lrs import Road, to_spcs  # noqa: E402

D = HERE.parent / "data/boone-il/roads/beaverton-rd"
RUN = Path.home() / "aria-data/runs/beaverton_out"
FV = {0: ((-1, 0), (0, 1)), 1: ((0, 1), (1, 0)), 2: ((1, 0), (0, -1)), 3: ((0, -1), (-1, 0))}
F = 1024.0

road = Road("beaverton-rd", json.loads((D / "road.json").read_text())["records"][0]["stations"])
A = json.loads((D / "assets.json").read_text())["records"]
fa = pd.read_csv(RUN / "final_assets.csv").set_index("asset_id")
tr = pd.read_csv(RUN / "beaverton_T4.csv")
tr.columns = [c.strip() for c in tr.columns]
cam = {t.lower(): np.array([e, n, z]) for t, e, n, z in zip(tr.Title, tr.Easting, tr.Northing, tr.Elevation)}

rows = []
for a in A:
    aid = a["id"].split(":")[1]
    x, y = to_spcs(*a["geometry"]["coordinates"])
    st, off = road.locate_xy(float(x), float(y))
    f = fa.loc[aid] if aid in fa.index else None
    r = dict(id=aid, cls=a["class"], review=a["quality"]["review"], st=a["ref"]["station_ft"], off=a["ref"].get("offset_ft"),
             side=a["ref"].get("side"), st_re=st, off_re=off, has_pos="position" in a["quality"])
    if f is not None:
        r.update(run_off=f.offset_from_path_ft, run_side=f.side, run_x=f.x_ft, run_y=f.y_ft, height=f.height_ft, source=f.source)
        r["xy_vs_run_ft"] = float(np.hypot(x - f.x_ft, y - f.y_ft))
    # projection into each photo it was seen in: horizontal pixel of the LiDAR position vs the detector's box
    ins, du = [], []
    for v in a.get("seen_in", []):
        c = cam.get(v["photo_station"])
        if c is None or "bbox" not in v:
            continue
        (fx, fy), (rx, ry) = FV[v["face"]]
        d = np.array([x, y]) - c[:2]
        fz = d[0] * fx + d[1] * fy
        if fz <= 0:
            ins.append(False); du.append(np.nan); continue
        u = F + F * (d[0] * rx + d[1] * ry) / fz
        bx, by, bw, bh = v["bbox"]
        ins.append(bx - 0.25 * bw <= u <= bx + 1.25 * bw)       # within a quarter box-width of the box
        du.append(0 if bx <= u <= bx + bw else min(abs(u - bx), abs(u - bx - bw)) / max(bw, 1))
    r.update(n_views=len(ins), in_box=sum(ins), du_boxes=np.nanmax(du) if du and np.isfinite(du).any() else np.nan,
             cam_dist=min((float(np.hypot(*(np.array([x, y]) - cam[v["photo_station"]][:2]))) for v in a.get("seen_in", [])
                           if v["photo_station"] in cam), default=np.nan))
    rows.append(r)
df = pd.DataFrame(rows)
live = df[df.review != "rejected"]

print("assets", len(df), "| not rejected", len(live), "| with a LiDAR source", int(live.source.str.contains("LiDAR", na=False).sum()))
print("\n1. station/offset vs own coordinates: |dst| max %.2f ft, |doff| max %.2f ft" % ((df.st - df.st_re).abs().max(), (df.off - df.off_re).abs().max()))
print("\n2. offset vs the LiDAR run's offset from the drive path")
m = live.dropna(subset=["run_off"]).copy()
m["run_signed"] = np.where(m.run_side == "left", -1, 1) * m.run_off.abs()
m["doff"] = m.off - m.run_signed
print("   coordinates vs run x/y: max %.2f ft" % m.xy_vs_run_ft.max())
print("   offset difference (portal - run): median %.2f ft, 95th pct |d| %.2f, max |d| %.2f" % (m.doff.median(), m.doff.abs().quantile(.95), m.doff.abs().max()))
print("   side disagreements:", int((np.sign(m.off) != np.sign(m.run_signed)).sum()))
bad = m[m.doff.abs() > 3].sort_values("st")
print(bad[["id", "cls", "review", "st", "off", "run_signed", "doff"]].round(2).to_string(index=False) if len(bad) else "   none over 3 ft")

print("\n3. LiDAR position projected into the photo it was detected in (horizontal only; within 1/4 box width)")
p = live[live.n_views > 0]
for cls, g in p.groupby("cls"):
    allv = g.in_box.sum() / g.n_views.sum()
    print(f"   {cls:13s} assets {len(g):3d}  views {g.n_views.sum():4d}  in box {allv:6.1%}  assets with every view in box {np.mean(g.in_box == g.n_views):6.1%}")
print("   overall views in box %.1f%%" % (100 * p.in_box.sum() / p.n_views.sum()))
off = p[p.in_box < p.n_views].sort_values("du_boxes", ascending=False)
print("   assets with a view outside its box:", len(off))
print(off[["id", "cls", "review", "st", "off", "n_views", "in_box", "du_boxes", "cam_dist"]].head(25).round(2).to_string(index=False))
print("\n   camera-to-asset distance (nearest view), ft: median %.0f, 95th pct %.0f, max %.0f" % (p.cam_dist.median(), p.cam_dist.quantile(.95), p.cam_dist.max()))
print("\n4. offsets by class (not rejected): |offset| ft")
print(live.groupby("cls").off.apply(lambda s: s.abs().describe()[["count", "min", "25%", "50%", "75%", "max"]]).unstack().round(1).to_string())
print("\n   positions claimed (+-0.1 ft):", int(live.has_pos.sum()), "of", len(live))
df.to_csv(HERE / "verify/asset_check.csv", index=False)
