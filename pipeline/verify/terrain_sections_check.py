"""Independent checks of the terrain and cross-section additions (2026-11-27). docs/roadside_check.md, "Terrain, backslope
and clear zone".

1. Point-tile seams: the per-point tie (lidar_web.tie_points). Step at every tile join, measured from the ground points
   (a plane fitted across each join with a step term), before (one tie per tile) and after; tiles minus the crown;
   the .bin header origin equals the index origin; the contour ground grid is unchanged (contours identical).
2. USGS 3DEP terrain beyond the LiDAR: the downloaded raster against 3DEP point queries (getSamples), the join to the
   LiDAR at +-60 ft (terrain.json validation), size and levels.
3. Drainage: ditch flow direction against the 3DEP DEM along the same ditch line; low points against the DEM's lowest
   point nearby.
4. Edge = paint + 0.45 ft: before (data/) and after (the rebuild) counts of the step, foreslope and edge position.
5. Backslope against 3DEP at the 3DEP check sections (roadside_3dep.csv): the DEM's own ditch and back slope, found
   on the DEM section with the same rule.
6. Clear zone: recoverable width and RDG status; the recoverable width on the DEM section at the same check sections.
7. Fixed objects: counts by type and source; the photo check (terrain_objects_photo.csv: each object marked in the
   nearest photo face looking at it, judged by eye).

usage (from pipeline/): python verify/terrain_sections_check.py AFTER_ROAD_DIR [--before-web DIR --before-index FILE]
  [--dem-cache DIR]. AFTER_ROAD_DIR is the rebuilt road folder; BEFORE (data/boone-il/roads/beaverton-rd) is read only.
"""
import argparse
import collections
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters import dem_terrain as dt  # noqa: E402
from aria.adapters import roadside_edges as rse  # noqa: E402
from aria.adapters.lidar_surface import smooth_path  # noqa: E402
from aria.adapters.lidar_web import PathRows  # noqa: E402
from aria.datum import for_road  # noqa: E402
from aria.lrs import Road, to_lonlat  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("after"); ap.add_argument("--before-web"); ap.add_argument("--before-index"); ap.add_argument("--dem-cache")
a = ap.parse_args()
A = Path(a.after)
B = HERE.parent / "data/boone-il/roads/beaverton-rd"
RUN = Path.home() / "aria-data/runs/beaverton_out"
TRAJ = RUN / "beaverton_T4.csv"
road = Road("beaverton-rd", json.loads((B / "road.json").read_text())["records"][0]["stations"])
T = for_road("beaverton-rd")


def q(v, k=2):
    v = np.asarray(v, float)
    v = v[np.isfinite(v)]
    return f"n {len(v)}, median {np.median(v):+.{k}f}, IQR {np.percentile(v, 25):+.{k}f} to {np.percentile(v, 75):+.{k}f}"


def load(d, n):
    p = Path(d) / f"{n}.json"
    return json.loads(p.read_text()) if p.exists() else None


# ---- 1. seams
print("1. POINT-TILE SEAMS (per-point tie)")
W = A / "web"
ii = json.loads((W / "intensity_index.json").read_text())
rows = PathRows(ii)


def ground(Wd, pi):
    out = []
    for t in pi["tiles"]:
        b = (Path(Wd) / t["file"]).read_bytes()
        n = int(np.frombuffer(b, np.uint32, 1, 8)[0])
        xyz = np.frombuffer(b, np.int16, 3 * n, 40).reshape(n, 3) / 100 + np.array(t["origin"], float)
        g = xyz[np.frombuffer(b, np.uint8, n, 40 + 9 * n) == 0]
        ch, off = rows.chain_off(g[:, :2])
        out.append((g, ch, off, float(np.frombuffer(b[32:40], "<f8")[0])))
    return out


def joins(G, pi):
    st = []
    for k in range(len(pi["tiles"]) - 1):
        J = pi["tiles"][k]["chain_to"]
        parts = []
        for kk, side in ((k, 0), (k + 1, 1)):
            g, ch, off, _ = G[kk]
            m = (np.abs(off) < 9) & (np.abs(ch - J) < 15)
            parts.append(np.c_[ch[m] - J, off[m], g[m, 2], np.full(m.sum(), side)])
        X = np.concatenate(parts)
        if (X[:, 3] == 0).sum() < 200 or (X[:, 3] == 1).sum() < 200:
            st.append(np.nan); continue
        M = np.c_[np.ones(len(X)), X[:, 0], X[:, 0] ** 2, X[:, 1], np.abs(X[:, 1]), X[:, 1] ** 2, X[:, 3]]
        st.append(np.linalg.lstsq(M, X[:, 2], rcond=None)[0][-1])
    return np.array(st)


pia = json.loads((W / "points_index.json").read_text())
Ga = ground(W, pia)
sa = joins(Ga, pia)
J = np.array([t["chain_to"] for t in pia["tiles"][:-1]])
feature = np.isin(J, [4750])          # 47+50: the gravel-to-asphalt change, a real surface step (seen before and after)
if a.before_web and a.before_index:
    pib = json.loads(Path(a.before_index).read_text())
    sb = joins(ground(a.before_web, pib), pib)
    tj = np.diff([t["tie_ft"] for t in pib["tiles"]])
    print(f"   before (one tie per tile): |step| at {np.isfinite(sb).sum()} joins median {np.nanmedian(np.abs(sb)):.3f} ft, p90 "
          f"{np.nanpercentile(np.abs(sb), 90):.3f}, max {np.nanmax(np.abs(sb[~feature])):.3f} (excluding 47+50); step vs the change of the "
          f"tile tie r = {np.corrcoef(sb[np.isfinite(sb)], tj[np.isfinite(sb)])[0, 1]:.2f}")
print(f"   after  (tie per point):    |step| median {np.nanmedian(np.abs(sa)):.3f} ft, p90 {np.nanpercentile(np.abs(sa), 90):.3f}, max "
      f"{np.nanmax(np.abs(sa[~feature])):.3f} (excluding 47+50, a gravel-to-asphalt change: {sa[feature][0]:+.3f} after)")
print(f"   tie carried by each point vs its own station: tiles step at most {pia['datum']['max_step_between_tiles_ft']} ft (whole centi-ft rounding)")
hdr = max(abs(G[3] - t["origin"][2]) for G, t in zip(Ga, pia["tiles"]))
print(f"   .bin header origin height - index origin height: max {hdr:.4f} ft")
prof = load(A, "profile")
pa = pd.DataFrame(prof["records"])
allg = np.concatenate([g[0] for g in Ga])
from scipy.spatial import cKDTree  # noqa: E402
gt = cKDTree(allg[:, :2])
d3 = []
for s, z in zip(pa.station_ft[::4], pa.crown_z_ft[::4]):
    x, y = road.point_xy(s)
    i = gt.query_ball_point([x, y], 1.5)
    if len(i) >= 5 and np.isfinite(z):
        d3.append(np.median(allg[i, 2]) - z)
print(f"   point-tile ground within 1.5 ft of the centre line - profile crown: {q(d3)} ft")
cb, ca = load(B, "contours"), load(A, "contours")
same = len(cb["records"]) == len(ca["records"]) and all(x["geometry"] == y["geometry"] and x["z_ft"] == y["z_ft"] for x, y in zip(cb["records"], ca["records"]))
print(f"   contours: {len(ca['records'])} lines after, {len(cb['records'])} before; identical geometry and levels: {same}")

# ---- 2. terrain
print("\n2. USGS 3DEP TERRAIN BEYOND THE LIDAR")
P, N = smooth_path(TRAJ, 4)
dem = dt.fetch(P, cache_dir=a.dem_cache or (HERE / ".cache/3dep"), tag="beaverton-rd")
rng = np.random.default_rng(1)
i = rng.integers(0, len(P), 60); o = rng.uniform(-480, 480, 60)
xy = P[i] + o[:, None] * N[i]
gs = dt.samples(list(zip(*to_lonlat(xy[:, 0], xy[:, 1]))))
print(f"   raster (exportImage, 1 m) - getSamples at 60 random corridor points: {q(dem.at(xy[:, 0], xy[:, 1]) - gs, 3)} ft")
tr = load(A, "terrain")
lev = sorted({r["z_ft"] for r in tr["records"]})
print(f"   terrain.json: {len(tr['records'])} lines, {(A / 'terrain.json').stat().st_size / 1e6:.2f} MB, levels {lev[0]:.0f}-{lev[-1]:.0f} ft, "
      f"whole feet {all(z == round(z) for z in lev)}, source {set(r['source'] for r in tr['records'])}")
for v in tr.get("validation", []):
    print(f"   {v['metric']} ({v.get('scope')}): {v['value']}; {v['reference']}")

# ---- 3. drainage
print("\n3. DRAINAGE ALONG THE DITCHES")
dr = load(A, "drainage")
reach = [r for r in dr["records"] if r["kind"] == "ditch_reach"]
print(f"   {len(reach)} ditch reaches: {dict(collections.Counter(r['flow_direction'] for r in reach))}")
sec_a = load(A, "sections")["records"]
_, num = dt.drainage(sec_a, road, dem, "beaverton-rd", P, N)
ag = num["agree"]
L = np.array([x[1] for x in ag]); g = np.array([x[0] for x in ag])
print(f"   flow direction vs the 3DEP DEM along the same ditch line (reaches where both grades are 0.1% or more): {g.sum()} of {len(g)} "
      f"agree ({(L * g).sum() / L.sum() * 100:.0f}% by length); {sum('3dep-flat' in r['quality']['flags'] for r in reach)} reaches flat in the DEM")
lows = num.get("low", [])
dn = np.array([x[3] for x in lows])
print(f"   {len(lows)} low points; the DEM ditch line's lowest point is within 25 ft at {(dn <= 25).sum()}, within 100 ft at {(dn <= 100).sum()}")
for s, st, d, near, end in lows:
    print(f"     {st:8.0f} {s}: {d:.2f} ft below the lower rim; DEM low {near:.0f} ft away; DEM path {end}")

# ---- 4. edge rule
print("\n4. PAVEMENT EDGE = PAINT + 0.45 FT (before: paint + the photos' asphalt width, local median)")
sec_b = load(B, "sections")["records"]


def paved(recs):
    return [r for r in recs if "pavement_edge_ft" in r and not any(f.startswith("unpaved") for f in r["quality"]["flags"])]


def stats(recs, name):
    pv = paved(recs)
    st = np.array([r["edge_dropoff_in"][s]["value"] for r in pv for s in "LR" if r["edge_dropoff_in"][s]["value"] is not None])
    fo = np.array([v["value"] for r in pv for v in (r.get("foreslope_ratio") or {}).values()])
    fa = np.array([r["edge_fall_pct"][s]["value"] for r in pv for s in "LR" if r["edge_fall_pct"][s]["value"] is not None])
    w = np.array([r["pavement_edge_ft"]["R"] - r["pavement_edge_ft"]["L"] for r in pv])
    print(f"   {name}: {len(pv)} paved sections; step median {np.median(st):+.2f} in (IQR {np.percentile(st, 25):+.2f} to "
          f"{np.percentile(st, 75):+.2f}), at or over 2 in: {(st >= 2).sum()}; edge fall median {np.median(fa):.0f}%, steeper than "
          f"1V:4H at {np.mean(fa > 25) * 100:.0f}%; foreslopes {len(fo)}: steeper than 1:3 {(fo < 3).sum()}, steeper than 1:4 {(fo < 4).sum()}; "
          f"edge-to-edge width median {np.median(w):.2f} ft")
    return pv


stats(sec_b, "before")
pv = stats(sec_a, "after ")
big = [(r["ref"]["station_ft"], s, r["edge_dropoff_in"][s]["value"], "edge-no-paint" in r["quality"]["flags"]) for r in pv for s in "LR"
       if (r["edge_dropoff_in"][s]["value"] or 0) >= 2]
print("   edges at 2 in or more after: " + "; ".join(f"{st:.0f} {s} {v:+.1f} in{' (no paint: junction)' if np_ else ''}" for st, s, v, np_ in big))
unc = np.array([r["edge_dropoff_in"][s]["uncertainty"]["value"] for r in pv for s in "LR" if "uncertainty" in r["edge_dropoff_in"][s]])
print(f"   step uncertainty (edge moved 0.17 ft either way): median {np.median(unc):.1f} in, 90% under {np.percentile(unc, 90):.1f} in")
for lo, hi in ((8920, 9020), (21219, 21319)):
    rr = [r for r in pv if lo <= r["ref"]["station_ft"] <= hi]
    e = [r["pavement_edge_ft"]["L"] for r in rr]
    print(f"   {lo / 100:.0f}+{lo % 100:02.0f} to {hi / 100:.0f}+{hi % 100:02.0f} (photo-mask edge pulls in to 6-7 ft): left edge "
          f"{min(e):.2f} to {max(e):.2f} ft, steps {min(r['edge_dropoff_in']['L']['value'] for r in rr):+.1f} to "
          f"{max(r['edge_dropoff_in']['L']['value'] for r in rr):+.1f} in")

# ---- 5. backslope vs 3DEP
print("\n5. BACKSLOPE AGAINST USGS 3DEP (the 3DEP check sections of roadside_check.py)")
chk = pd.read_csv(HERE / "verify/roadside_3dep.csv").drop_duplicates(["station", "side"])
by_st = {}
for r in sec_a:
    by_st.setdefault(round(r["ref"]["station_ft"]), r)
sts = np.array(sorted(by_st))
rows_out = []
DEM_WIN = 4.0          # 1-m cells: the levelling-off is judged over 4 ft on the DEM (2 ft on the LiDAR)
for c in chk.itertuples():
    r = by_st[sts[np.argmin(np.abs(sts - c.station))]]
    s, sg = c.side, (-1 if c.side == "L" else 1)
    if "pavement_edge_ft" not in r:
        continue
    k0 = r["ref"].get("offset_ft") or 0.0
    e = sg * (r["pavement_edge_ft"][s] - k0)
    oo = np.arange(0.0, 200.0, 1.0)
    xy = np.array([road.point_xy(r["ref"]["station_ft"], k0 + sg * v) for v in oo])
    zd = dem.at(xy[:, 0], xy[:, 1])
    near = oo <= 60.0                                   # the ditch within the LiDAR's reach, as ours is found
    d = rse.ditch_at(oo[near], zd[near], e)
    db = rse.backslope_at(oo, zd, d, win=DEM_WIN) if d is not None and d[2] >= rse.FORE_MIN else None
    lb = (r.get("backslope_ratio") or {}).get(s)
    lh = ((r.get("backslope_height_ft") or {}).get(s) or {}).get("value")
    dfore = None if d is None or d[2] < rse.FORE_MIN else (d[0] - e) / d[2]
    lrec = (r.get("recoverable_width_ft") or {}).get(s, {}).get("value")
    tw = sg * (r["traveled_way_edge_ft"][s] - k0) if "traveled_way_edge_ft" in r else None
    drec = rse.recoverable_at(oo[near], zd[near], tw, e, d, None if dfore is None else round(dfore, 1), [])[0] if tw is not None else None
    rows_out.append(dict(station=r["ref"]["station_ft"], side=s,
                         lidar_ratio=lb["value"] if lb else None, lidar_height=lh,
                         dem_ratio=db["ratio"] if isinstance(db, dict) else None, dem_height=db["height"] if isinstance(db, dict) else None,
                         lidar_src=(lb or {}).get("method", "")[-30:], lidar_rec=lrec, dem_rec=drec,
                         lidar_limit=(r.get("clear_zone_ft") or {}).get(s, {}).get("limit")))
R = pd.DataFrame(rows_out)
R.to_csv(HERE / "verify/terrain_sections_3dep.csv", index=False)
both = R.dropna(subset=["lidar_height", "dem_height"])
print(f"   {len(R)} sides; backslope found by both {len(both)}, LiDAR only {R.lidar_height.notna().sum() - len(both)}, DEM only "
      f"{R.dem_height.notna().sum() - len(both)}")
if len(both) > 2:
    dh = both.lidar_height - both.dem_height
    print(f"   height LiDAR - DEM: {q(dh)} ft; r = {np.corrcoef(both.lidar_height, both.dem_height)[0, 1]:.2f}; within 0.5 ft "
          f"{np.mean(np.abs(dh) <= 0.5) * 100:.0f}%")
    cl = lambda v: np.where(v < 3, "<1:3", np.where(v < 4, "1:3-1:4", np.where(v < 6, "1:4-1:6", ">=1:6")))  # noqa: E731
    agree = np.mean(cl(both.lidar_ratio.to_numpy()) == cl(both.dem_ratio.to_numpy()))
    print(f"   steepness LiDAR median 1V:{both.lidar_ratio.median():.1f}H, DEM 1V:{both.dem_ratio.median():.1f}H; same class "
          f"(<1:3, 1:3-1:4, 1:4-1:6, flatter) at {agree * 100:.0f}%; LiDAR steeper by {np.median(both.dem_ratio - both.lidar_ratio):.1f}H (median)")
rr = R.dropna(subset=["lidar_rec", "dem_rec"])
rr = rr[rr.lidar_limit.isin(["ditch", "foreslope steeper than 1V:4H"])]
if len(rr):
    print(f"   recoverable width where it ends at a ditch or a steep foreslope ({len(rr)} sides): LiDAR - DEM {q(rr.lidar_rec - rr.dem_rec, 1)} ft")

# ---- 6. clear zone
print("\n6. CLEAR ZONE (RDG 2011 Table 3-1, 55 mph, under 750 vpd)")
cz = [(r["clear_zone_ft"][s], r["recoverable_width_ft"][s]["value"]) for r in pv for s in (r.get("clear_zone_ft") or {})]
for k in ("slope_class", "status", "limit"):
    print(f"   {k}: " + ", ".join(f"{v} {n}" for v, n in collections.Counter(c[k] for c, _ in cz).most_common()))
w = np.array([x for _, x in cz])
print(f"   recoverable width from the traveled way: median {np.median(w):.1f} ft (10-90% {np.percentile(w, 10):.1f} to {np.percentile(w, 90):.1f})")

# ---- 7. fixed objects
print("\n7. FIXED OBJECTS INSIDE THE CLEAR ZONE")
fx = [(o, s) for r in sec_a for s, L_ in (r.get("fixed_objects") or {}).items() for o in L_]
print("   " + ", ".join(f"{t} {n}" for t, n in collections.Counter(o["type"] for o, _ in fx).most_common()) +
      f"; inside the low end: {sum(o['inside_low_end'] for o, _ in fx)} of {len(fx)}")
ph = pd.read_csv(HERE / "verify/terrain_objects_photo.csv")
for t, gg in ph.groupby("type"):
    print(f"   photo check, {t}: " + ", ".join(f"{v} {n}" for v, n in gg.verdict.value_counts().items()))
