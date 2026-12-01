"""Edge drop-off, foreslopes and ditches: are the published numbers right? (docs/roadside_check.md)

1. The published drop-off (median height 0.25-1 ft inside the edge minus 0.25-1 ft outside) against the step alone:
   a line fitted to the pavement and one to the shoulder, their vertical gap at the edge.
2. Edge position: both methods with the edge moved 0.5 ft in and out.
3. Repeat passes: two drives over the same edge (Caledonia, Garden Prairie grids from the IRI diagnosis), both
   methods, 25-ft sections; the difference is our measurement error.
4. Photo-check sample: 30 Beaverton sections, stratified, written to roadside_photo_sample.csv.
5. USGS 3DEP 1-m DEM: ditch depth below the edge and foreslope steepness at 30 sections, against our LiDAR.

usage (from pipeline/): .venv/bin/python verify/roadside_check.py <iri_diag folder>
"""
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "verify"))
from aria.lrs import Road  # noqa: E402

D = HERE.parent / "data/boone-il/roads/beaverton-rd"
OUT = HERE / "verify"
DIAG = Path(sys.argv[1])


URL = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples"
M2FT = 3937 / 1200


def dem(lonlat):
    """USGS 3DEP bare-earth elevation (ft) at lon/lat points (as in elevation_check.py)"""
    out = []
    for s in range(0, len(lonlat), 200):
        g = {"points": [[round(a, 7), round(b, 7)] for a, b in lonlat[s:s + 200]], "spatialReference": {"wkid": 4326}}
        q = urllib.parse.urlencode(dict(geometry=json.dumps(g), geometryType="esriGeometryMultipoint", returnFirstValueOnly="true",
                                        interpolation="RSP_BilinearInterpolation", f="json"))
        for _ in range(6):
            try:
                r = json.load(urllib.request.urlopen(URL, q.encode(), timeout=120))
                break
            except Exception:
                time.sleep(10)
        v = {x["locationId"]: float(x["value"]) * M2FT if x["value"] not in ("NoData", None) else np.nan for x in r["samples"]}
        out += [v.get(i, np.nan) for i in range(len(g["points"]))]
    return np.array(out)


def zat(o, z, x):
    return float(np.interp(x, o, z))


def window_drop(o, z, e, side):
    """published method: median z 0.25-1 ft inside minus 0.25-1 ft outside (side = +1 right, -1 left; e signed)"""
    a = np.abs(o - e)
    inside = (a >= 0.25) & (a <= 1.0) & (side * (o - e) < 0)
    outside = (a >= 0.25) & (a <= 1.0) & (side * (o - e) > 0)
    if inside.sum() < 1 or outside.sum() < 1:
        return np.nan
    return (np.median(z[inside]) - np.median(z[outside])) * 12


def tire_drop(o, z, e, side):
    """what a wheel leaving the pavement drops: pavement height at the edge (line over 0.5-3 ft inside) minus the lowest ground 0.25-2 ft outside, in"""
    d = side * (o - e)
    ip = (d <= -0.5) & (d >= -3.0); op = (d >= 0.25) & (d <= 2.0)
    if ip.sum() < 3 or op.sum() < 2:
        return np.nan
    return (np.polyval(np.polyfit(o[ip], z[ip], 1), e) - z[op].min()) * 12


def step_drop(o, z, e, side, h=None):
    """step alone: pavement line over 0.5-3 ft inside, shoulder line over 0.5-2 ft outside (to the hinge if nearer); gap at e, in"""
    d = side * (o - e)                       # positive = outside the edge
    ip = (d <= -0.5) & (d >= -3.0)
    span = 2.0 if h is None else max(1.0, min(2.0, abs(h - e) - 0.1))
    sp = (d >= 0.5) & (d <= 0.5 + span)
    if ip.sum() < 3 or sp.sum() < 2:
        return np.nan, np.nan
    pi = np.polyfit(o[ip], z[ip], 1); ps = np.polyfit(o[sp], z[sp], 1)
    gap = (np.polyval(pi, e) - np.polyval(ps, e)) * 12
    shoulder_fall = -side * ps[0] * 100        # % falling away from the road
    return gap, shoulder_fall


# ---------------------------------------------------------------- 1 and 2: Beaverton sections
sec = json.loads((D / "sections.json").read_text())["records"]
rows = []
for r in sec:
    fl = (r.get("quality") or {}).get("flags") or []
    if "edges-assumed" in fl or any(f.startswith("unpaved") for f in fl):
        continue
    c = r["ref"].get("offset_ft") or 0
    p = np.array(sorted(r["points"]))
    o, z = p[:, 0] + c, p[:, 1]
    for s, side in (("L", -1), ("R", 1)):
        e = (r.get("pavement_edge_ft") or {}).get(s)
        if e is None:
            continue
        h = (r.get("shoulder_edge_ft") or {}).get(s)
        pub = ((r.get("edge_dropoff_in") or {}).get(s) or {}).get("value")
        g, sf = step_drop(o, z, e, side, h)
        row = dict(station=r["ref"]["station_ft"], side=s, edge=e, published=pub, window=window_drop(o, z, e, side), step=g, tire=tire_drop(o, z, e, side), shoulder_fall_pct=sf)
        for k, de in (("in", -0.5), ("out", 0.5)):
            ee = e + side * de
            row[f"window_{k}"] = window_drop(o, z, ee, side)
            row[f"step_{k}"] = step_drop(o, z, ee, side, h)[0]
            row[f"tire_{k}"] = tire_drop(o, z, ee, side)
        rows.append(row)
B = pd.DataFrame(rows)
B.to_csv(OUT / "roadside_check.csv", index=False)
q = lambda x: f"median {x.median():+.2f}, IQR {x.quantile(.25):+.2f} to {x.quantile(.75):+.2f}"   # noqa: E731
print(f"1. Beaverton paved sections with measured edges: {B.station.nunique()} sections, {len(B)} edges")
print(f"   published drop-off, in      {q(B.published)};  at or over 2 in: {(B.published >= 2).mean():.0%}")
print(f"   same window from sections   {q(B.window)}  (reproduces the published value: r = {B[['published', 'window']].corr().iloc[0, 1]:.2f})")
print(f"   step alone (two lines), in  {q(B.step)};  at or over 2 in: {(B.step >= 2).mean():.0%};  under 0.5 in: {(B.step.abs() < 0.5).mean():.0%}")
print(f"   lowest ground 2 ft outside  {q(B.tire)};  at or over 2 in: {(B.tire >= 2).mean():.0%}")
print(f"   published minus step, in    {q(B.published - B.step)}")
print(f"   shoulder falls away at      {q(B.shoulder_fall_pct)} %")
print("2. Edge moved 0.5 ft (in / out): change in the value, median absolute, in")
for m in ("window", "step", "tire"):
    print(f"   {m:7s} in {(B[f'{m}_in'] - B[m]).abs().median():.2f}   out {(B[f'{m}_out'] - B[m]).abs().median():.2f}   "
          f"share of edges crossing 2 in either way: {(((B[f'{m}_in'] >= 2) != (B[m] >= 2)) | ((B[f'{m}_out'] >= 2) != (B[m] >= 2))).mean():.0%}")

# ---------------------------------------------------------------- 3: repeat passes
PAIRS = [("Caledonia 2 vs 1", "cal_o1_s2", "cal_o1_s1"), ("Caledonia 2 vs 3", "cal_o3_s2", "cal_o3_s3"),
         ("Garden Prairie 3 vs 2", "garp_o2_s3", "garp_o2_s2"), ("Garden Prairie 3 vs 4", "garp_o4_s3", "garp_o4_s4")]


def edges_of(o, z):
    """pavement edges on a mean section: outward from the path, the first place the ground falls faster than 8% over 1 ft"""
    out = {}
    for side in (-1, 1):
        prev = None
        for x in np.arange(2.0, 28.0, 0.5):
            a, b = zat(o, z, side * x), zat(o, z, side * (x + 1))
            if (a - b) > 0.08 and prev is not None:
                out[side] = side * x
                break
            prev = x
    return out


rep = []
for name, fa, fb in PAIRS:
    A_, B_ = np.load(DIAG / f"{fa}.npz"), np.load(DIAG / f"{fb}.npz")
    o = A_["offs"]
    with np.errstate(all="ignore"):
        mean = np.nanmean(A_["z"], axis=0)
    ok = np.isfinite(mean)
    E = edges_of(o[ok], mean[ok])
    for a0 in range(0, min(len(A_["chain"]), len(B_["chain"])) - 25, 25):
        with np.errstate(all="ignore"):
            za, zb = np.nanmean(A_["z"][a0:a0 + 25], axis=0), np.nanmean(B_["z"][a0:a0 + 25], axis=0)
        m = np.isfinite(za) & np.isfinite(zb)
        if m.sum() < 60:
            continue
        for side, e in E.items():
            rep.append(dict(pair=name, chain=a0, side=side,
                            win_a=window_drop(o[m], za[m], e, side), win_b=window_drop(o[m], zb[m], e, side),
                            step_a=step_drop(o[m], za[m], e, side)[0], step_b=step_drop(o[m], zb[m], e, side)[0],
                            tire_a=tire_drop(o[m], za[m], e, side), tire_b=tire_drop(o[m], zb[m], e, side)))
R = pd.DataFrame(rep).dropna()
R.to_csv(OUT / "roadside_repeat.csv", index=False)
print(f"3. Repeat passes, same edge, 25-ft sections: {len(R)} section-edges in {R.pair.nunique()} pairs")
for m in ("win", "step", "tire"):
    d = (R[f"{m}_a"] - R[f"{m}_b"]).abs()
    print(f"   {m:6s}: pass-to-pass difference median {d.median():.2f} in, 90% under {d.quantile(.9):.2f} in; "
          f"values median {R[f'{m}_a'].median():+.2f} in")
for name, g in R.groupby("pair"):
    print(f"   {name:22s} n {len(g):3d}  window diff {np.median(np.abs(g.win_a - g.win_b)):.2f}  step diff {np.median(np.abs(g.step_a - g.step_b)):.2f}")

# ---------------------------------------------------------------- 4: photo sample
rng = np.random.default_rng(7)
strata = [("published 3 in or more", B.published >= 3), ("published 2-3 in", (B.published >= 2) & (B.published < 3)),
          ("published under 1 in", B.published < 1), ("step and published disagree by 1.5 in or more", (B.published - B.step).abs() >= 1.5)]
pick = []
for lab, msk in strata:
    sub = B[msk]
    for i in rng.choice(len(sub), size=min(8, len(sub)), replace=False):
        pick.append({**sub.iloc[i].to_dict(), "stratum": lab})
pd.DataFrame(pick).to_csv(OUT / "roadside_photo_sample.csv", index=False)
print(f"4. Photo-check sample: {len(pick)} edges written to verify/roadside_photo_sample.csv")

# ---------------------------------------------------------------- 5: 3DEP ditch depth and foreslope
if "--no-dem" in sys.argv:
    sys.exit(0)
road = Road("beaverton-rd", json.loads((D / "road.json").read_text())["records"][0]["stations"])
paved = [r for r in sec if not any(f.startswith("unpaved") for f in ((r.get("quality") or {}).get("flags") or [])) and "edges-assumed" not in ((r.get("quality") or {}).get("flags") or [])]
# the deepest ditches (fills, where slopes matter) plus an even spread
depth = []
for r in paved:
    c = r["ref"].get("offset_ft") or 0
    p = np.array(sorted(r["points"])); o, z = p[:, 0] + c, p[:, 1]
    lo_l, lo_r = z[o < r["pavement_edge_ft"]["L"] - 2], z[o > r["pavement_edge_ft"]["R"] + 2]
    depth.append(max(zat(o, z, r["pavement_edge_ft"]["L"]) - lo_l.min() if lo_l.size else 0,
                     zat(o, z, r["pavement_edge_ft"]["R"]) - lo_r.min() if lo_r.size else 0))
order = np.argsort(depth)[::-1]
chosen = sorted(set(list(order[:15]) + list(range(0, len(paved), max(1, len(paved) // 15)))[:15]))
D5 = []
offs = np.arange(-50, 50.01, 1.0)
for i in chosen:
    r = paved[i]
    s = r["ref"]["station_ft"]; c = r["ref"].get("offset_ft") or 0
    p = np.array(sorted(r["points"])); o, z = p[:, 0] + c, p[:, 1]
    dz = dem([road.point(s, off) for off in offs])
    if not np.isfinite(dz).all():
        continue
    for s_, side in (("L", -1), ("R", 1)):
        e = r["pavement_edge_ft"][s_]
        far = (side * offs > side * e + 2) & (np.abs(offs) <= np.abs(o).max() - 1)     # within our LiDAR section
        if far.sum() < 5:
            continue
        mine = np.array([zat(o, z, x) for x in offs])
        lid_d, dem_d = zat(o, z, e) - mine[far].min(), float(np.interp(e, offs, dz)) - dz[far].min()
        # foreslope: edge to ditch bottom, run over rise
        jl, jd = np.argmin(np.where(far, mine, np.inf)), np.argmin(np.where(far, dz, np.inf))
        lid_r = abs(offs[jl] - e) / lid_d if lid_d > 0.3 else np.nan
        dem_r = abs(offs[jd] - e) / dem_d if dem_d > 0.3 else np.nan
        D5.append(dict(station=s, side=s_, deep=i in order[:15], lidar_depth=lid_d, dem_depth=dem_d, lidar_ratio=lid_r, dem_ratio=dem_r,
                       lidar_ditch_off=offs[jl], dem_ditch_off=offs[jd]))
T = pd.DataFrame(D5)
T.to_csv(OUT / "roadside_3dep.csv", index=False)
dd = T.lidar_depth - T.dem_depth
print(f"5. USGS 3DEP 1-m DEM at {T.station.nunique()} sections ({len(T)} sides; {T[T.deep].station.nunique()} of the deepest ditches)")
print(f"   ditch depth below the edge: LiDAR minus DEM {q(dd)} ft; |diff| under 0.5 ft: {(dd.abs() < 0.5).mean():.0%}; r = {T[['lidar_depth', 'dem_depth']].corr().iloc[0, 1]:.2f}")
print(f"   ditch position across: LiDAR minus DEM median {np.median(T.lidar_ditch_off - T.dem_ditch_off):+.1f} ft, |diff| under 3 ft: {((T.lidar_ditch_off - T.dem_ditch_off).abs() < 3).mean():.0%}")
k = T.dropna(subset=["lidar_ratio", "dem_ratio"])
print(f"   foreslope edge-to-ditch, 1V:nH: LiDAR median {k.lidar_ratio.median():.1f}, DEM median {k.dem_ratio.median():.1f}; "
      f"same class (steeper than 1:3 or not) at {((k.lidar_ratio < 3) == (k.dem_ratio < 3)).mean():.0%} of {len(k)} sides")
