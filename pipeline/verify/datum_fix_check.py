"""After the along-road vertical tie (aria/datum.py; aria/datum_ties/<road>.csv, a quarter-mile running median of
USGS 3DEP DEM - LiDAR crown): is every absolute elevation on 3DEP, and is every relative number unchanged?

1. Crown elevation every 100 ft against the USGS 3DEP 1-m DEM (DEM values cached by elevation_check.py in
   elevation_check.csv), overall and per half mile; and the held-out block cross-validation of the tie
   (verify/datum_tie_build.py), which is the honest error: the in-sample residual is smaller by construction.
2. Photo-stop elevations (trajectory - camera height + the same tie) against the LiDAR crown at the same station.
3. Point tiles (heights from the index origins, one tie per tile) against the crown.
4. Contours: whole-foot levels; each level against the DEM at 300 random contour vertices (new 3DEP query, cached in
   datum_fix_dem_v2.csv); and, on the survey datum, the contours from the point tiles against the Colab run's own.
5. Relative numbers before vs after: grade, ditch depth below the crown, section shapes and every section measure,
   IRI, markings, assets.

usage (from pipeline/): python verify/datum_fix_check.py AFTER_ROAD_DIR [BEFORE_ROAD_DIR]
  BEFORE defaults to data/boone-il/roads/beaverton-rd (read only); AFTER is a rebuilt road folder.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from pyproj import Transformer
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.datum import CAMERA_ABOVE_GROUND_FT, for_road  # noqa: E402

A = Path(sys.argv[1])
B = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE.parent / "data/boone-il/roads/beaverton-rd"
RUN = Path.home() / "aria-data/runs/beaverton_out"
fwd = Transformer.from_crs(4326, 3435, always_xy=True)


def dem(lonlat):
    """USGS 3DEP 1-m DEM (bare earth, NAVD88) at lon/lat points, US survey ft: elevation_check.py's query."""
    import time
    import urllib.parse
    import urllib.request
    url = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples"
    out = []
    for s in range(0, len(lonlat), 200):
        g = {"points": [[round(a, 7), round(b, 7)] for a, b in lonlat[s:s + 200]], "spatialReference": {"wkid": 4326}}
        body = urllib.parse.urlencode(dict(geometry=json.dumps(g), geometryType="esriGeometryMultipoint", returnFirstValueOnly="true",
                                           interpolation="RSP_BilinearInterpolation", f="json")).encode()
        for _ in range(6):
            try:
                r = json.load(urllib.request.urlopen(url, body, timeout=120))
                break
            except Exception:
                time.sleep(10)
        v = {x["locationId"]: float(x["value"]) * 3937 / 1200 if x["value"] not in ("NoData", None) else np.nan for x in r["samples"]}
        out += [v.get(i, np.nan) for i in range(len(g["points"]))]
    return np.array(out)


def load(d, n):
    p = d / f"{n}.json"
    return json.loads(p.read_text()) if p.exists() else None


def q(v):
    v = np.asarray(v, float)
    v = v[np.isfinite(v)]
    return f"n {len(v)}, median {np.median(v):+.2f}, IQR {np.percentile(v, 25):+.2f} to {np.percentile(v, 75):+.2f}"


pb, pa = pd.DataFrame(load(B, "profile")["records"]), pd.DataFrame(load(A, "profile")["records"])
T = for_road(load(A, "road")["road_id"])
print(f"before: {B}\nafter:  {A}\nbefore-profile datum: {load(B, 'profile').get('vertical_datum')}\n"
      f"after-profile datum:  {load(A, 'profile').get('vertical_datum')}\n")

# ---- 1. crown vs the DEM
ec = pd.read_csv(HERE / "verify/elevation_check.csv")
ec["before"] = np.interp(ec.station_ft, pb.station_ft, pb.crown_z_ft) - ec.dem
ec["after"] = np.interp(ec.station_ft, pa.station_ft, pa.crown_z_ft) - ec.dem
asp = ec.stretch == "asphalt"
print("1. LiDAR crown - USGS 3DEP DEM, every 100 ft (DEM cached in elevation_check.csv)")
for k in ("before", "after"):
    print(f"   {k:6s} {q(ec[k])}; asphalt σ {ec.loc[asp, k].std():.2f} ft; trend {np.polyfit(ec.station_ft, ec[k], 1)[0] * 5280:+.3f} ft per mile")
print("   per half mile (median, ft):")
for h0 in np.arange(0, ec.station_ft.max(), 2640):
    m = (ec.station_ft >= h0) & (ec.station_ft < h0 + 2640)
    print(f"     {h0:6.0f}-{h0 + 2640:6.0f}: n {m.sum():2d}  before {ec.before[m].median():+.2f}  after {ec.after[m].median():+.2f}")
print(f"   tie along the road: +{T.tie.min():.2f} to +{T.tie.max():.2f} ft; in-sample residuals are small by construction, so the "
      "honest error is held out:")
cvt = pd.DataFrame(T.meta["cross_validation"]).pivot(index="tie", columns="block_ft", values="held_out_median_abs_error_ft")
print("   block cross-validation, held-out median abs error vs the DEM (ft):\n" + "\n".join("     " + ln for ln in cvt.to_string().splitlines()))

# ---- 2. photo stops vs the LiDAR crown
ps = load(A, "photo_stations")["records"]
st = np.array([p["ref"]["station_ft"] for p in ps]); el = np.array([p["elevation_ft"] for p in ps], float)
psb = load(B, "photo_stations")["records"]
print(f"\n2. photo-stop elevation_ft - LiDAR crown at the same station ({len(ps)} stops; photo stops changed by the fix: "
      f"{sum(a.get('elevation_ft') != b.get('elevation_ft') for a, b in zip(ps, psb))})")
for k, pf in (("before", pb), ("after", pa)):
    print(f"   {k:6s} {q(el - np.interp(st, pf.station_ft, pf.crown_z_ft))}")
tr = pd.read_csv(RUN / "beaverton_T4.csv"); tr.columns = [c.strip() for c in tr.columns]
tz = dict(zip(tr.Title.str.lower(), tr.Elevation))
cam = np.array([tz[p["id"]] for p in ps])
exp = cam - CAMERA_ABOVE_GROUND_FT + T.at(st)
print(f"   photo stop - (trajectory - {CAMERA_ABOVE_GROUND_FT} + tie at its station): max |diff| {np.abs(el - exp).max():.3f} ft")
print(f"   photo stop - trajectory: {np.median(el - cam):+.2f} ft (range {np.min(el - cam):+.2f} to {np.max(el - cam):+.2f}); photo stop - DEM at the "
      f"nearest crown check point: {q(el[np.abs(st[:, None] - ec.station_ft.to_numpy()).argmin(0)] - ec.dem)}")

# ---- 3. point tiles vs the crown
W = A / "web"
pi = json.loads((W / "points_index.json").read_text())
road = load(A, "road")["records"][0]
c = np.asarray(road["geometry"]["coordinates"]); cx, cy = fwd.transform(c[:, 0], c[:, 1])
cd = np.r_[0, np.cumsum(np.hypot(np.diff(cx), np.diff(cy)))]
G = []
for t in pi["tiles"]:
    b = (W / t["file"]).read_bytes()
    n = int(np.frombuffer(b, np.uint32, 1, 8)[0])
    xyz = np.frombuffer(b, np.int16, 3 * n, 40).reshape(-1, 3) / 100 + np.array(t["origin"], float)
    G.append(xyz[np.frombuffer(b, np.uint8, n, 40 + 9 * n) == 0])
G = np.concatenate(G); gt = cKDTree(G[:, :2])
d3 = []
for s, z in zip(ec.station_ft, np.interp(ec.station_ft, pa.station_ft, pa.crown_z_ft)):
    s2 = s * cd[-1] / road["length_ft"]
    i = gt.query_ball_point([np.interp(s2, cd, cx), np.interp(s2, cd, cy)], 1.5)
    if len(i) >= 5:
        d3.append(np.median(G[i, 2]) - z)
print(f"\n3. point tiles (per-tile tie {pi.get('datum', {}).get('tie_range_ft')}, largest step between neighbouring tiles "
      f"{pi.get('datum', {}).get('max_step_between_tiles_ft')} ft) ground within 1.5 ft of the centre line - after crown: {q(d3)}")

# ---- 4. contours
ca = load(A, "contours")
lev = sorted({r["z_ft"] for r in ca["records"]})
print(f"\n4. contours after: {len(ca['records'])} lines, levels {lev[0]:.0f}-{lev[-1]:.0f} ft, all whole feet: "
      f"{all(z == round(z) for z in lev)}, index every 5 ft: {all(r['index'] == (round(r['z_ft']) % 5 == 0) for r in ca['records'])}")
cache = HERE / "verify/datum_fix_dem_v2.csv"
if cache.exists():
    cv = pd.read_csv(cache)
else:
    rng = np.random.default_rng(0)
    pts = [(r["z_ft"], *r["geometry"]["coordinates"][len(r["geometry"]["coordinates"]) // 2]) for r in ca["records"]]
    pick = rng.choice(len(pts), 300, replace=False)
    cv = pd.DataFrame([pts[i] for i in pick], columns=["z_ft", "lon", "lat"])
    cv["dem"] = dem(list(zip(cv.lon, cv.lat)))
    cv.to_csv(cache, index=False)
x, y = fwd.transform(cv.lon.to_numpy(), cv.lat.to_numpy())
rd = cKDTree(np.c_[cx, cy]).query(np.c_[x, y])[0]
cv["off"] = rd
print(f"   contour level - DEM at 300 random contour vertices: {q(cv.z_ft - cv.dem)}")
for lo, hi in ((0, 15), (15, 35), (35, 70)):
    m = (cv.off >= lo) & (cv.off < hi)
    print(f"     {lo}-{hi} ft from the centre line: {q((cv.z_ft - cv.dem)[m])}")
cb = load(B, "contours")
print(f"   before: {len(cb['records'])} lines, levels {min(r['z_ft'] for r in cb['records']):.0f}-{max(r['z_ft'] for r in cb['records']):.0f}")

from aria.adapters.lidar_contours import contour_lines, ground_grid  # noqa: E402
from aria.adapters.lidar_surface import smooth_path  # noqa: E402
P, N = smooth_path(RUN / "beaverton_T4.csv", 4)
Gr, _ = ground_grid(W, P, N)
mine = contour_lines(Gr, P, N, 0.0)
colab = json.loads((RUN / "surface_contours.geojson").read_text())["features"]


def by_level(feats, z):
    out = {}
    for f in feats:
        cc = np.asarray(f["geometry"]["coordinates"]); xx, yy = fwd.transform(cc[:, 0], cc[:, 1])
        out.setdefault(z(f), []).append(np.c_[xx, yy])
    return {k: np.vstack(v) for k, v in out.items()}


M, C = by_level(mine, lambda f: f["z_ft"]), by_level(colab, lambda f: f["properties"]["z_ft"])
dd = np.concatenate([cKDTree(M[k]).query(v)[0] for k, v in C.items() if k in M])
print(f"   survey datum, Colab contour vertex -> nearest re-levelled-procedure vertex at the same level: n {len(dd):,}, "
      f"median {np.median(dd):.2f} ft, 90% {np.percentile(dd, 90):.2f}, 95% {np.percentile(dd, 95):.2f}")
print(f"   lines: Colab {len(colab)}, from the tiles {len(mine)}")

# ---- 5. relative numbers
print("\n5. relative numbers, before vs after")
m = pb.merge(pa, on="station_ft", suffixes=("_b", "_a"))
d = m.crown_z_ft_a - m.crown_z_ft_b
exp = T.at(m.station_ft) - 3.21
print(f"   profile: {len(pb)} / {len(pa)} rows, {len(m)} on the same stations; crown after - before = new tie - 3.21 within "
      f"{np.abs(d - exp).max():.3f} ft (range {d.min():+.2f} to {d.max():+.2f})")
print(f"   grade identical: {np.allclose(m.grade_pct_a.fillna(-999), m.grade_pct_b.fillna(-999))}")
for s in ("left", "right"):
    db = m["crown_z_ft_b"] - m[f"ditch_{s}_z_ft_b"]; da = m["crown_z_ft_a"] - m[f"ditch_{s}_z_ft_a"]
    ok = db.notna() & da.notna()
    print(f"   ditch {s} depth below crown, max change {np.abs(da[ok] - db[ok]).max():.3f} ft over {ok.sum()} rows (0.01 = rounding); "
          f"offsets identical {m[f'ditch_{s}_offset_ft_b'].fillna(0).equals(m[f'ditch_{s}_offset_ft_a'].fillna(0))}")
sb, sa = {r["id"]: r for r in load(B, "sections")["records"]}, {r["id"]: r for r in load(A, "sections")["records"]}
both = sorted(set(sb) & set(sa))
spread, other = [], 0
for k in both:
    xb, xa = np.array(sb[k]["points"]), np.array(sa[k]["points"])
    if len(xb) == len(xa) and np.allclose(xb[:, 0], xa[:, 0]):
        spread.append(np.ptp(xa[:, 1] - xb[:, 1]))
    other += {a: b for a, b in sb[k].items() if a != "points"} != {a: b for a, b in sa[k].items() if a != "points"}
print(f"   sections: {len(both)} in both; within each section every point moves by the same amount (max spread "
      f"{max(spread):.3f} ft, 0.01 = rounding), so shapes are unchanged; sections with any other field changed: {other}")
for n in ("roughness", "markings", "assets"):
    b, a = load(B, n), load(A, n)
    print(f"   {n}: records identical {b['records'] == a['records']}")
