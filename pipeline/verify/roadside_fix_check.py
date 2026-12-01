"""Roadside fixes: before and after, and every independent comparison (docs/roadside_check.md, "Fixes applied").

1. Pavement edge position. Per edge, relative to the LiDAR edge-line paint (lidar_lane_paint.geojson): the old
   photo-mask edge, the asphalt past the paint measured inside each photo, the LiDAR-traced edge (edges_lidar.py:
   slope / intensity / roughness), the LiDAR intensity orthoimage (web/intensity tiles: where the asphalt-to-soil
   brightness changes), the start of the roll-off in the LiDAR ground; and pavement width against IDOT SURF_WTH.
2. Edge step: published (old window) vs the step at the old photo edge vs the step at the new edge; the step at the
   other edge estimates; the measured per-edge uncertainty.
3. Ground beside the edge (edge fall).
4. Ditch and foreslope, edge to ditch: steeper than 1:3 and 1:4; USGS 3DEP 1-m DEM at the same sections as
   roadside_check.py, with the new edges.
5. Shoulder / unpaved strip: photo masks vs LiDAR trace vs LiDAR intensity vs IDOT.

usage (from pipeline/): .venv/bin/python verify/roadside_fix_check.py <new sections.json> [--no-dem]
  run folder ~/aria-data/runs/beaverton_out, trajectory <run>/beaverton_T4.csv (the rows the run used).
Writes verify/roadside_fix_check.csv (one row per edge) and verify/roadside_fix_3dep.csv.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from PIL import Image

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "verify"))
from aria.adapters import roadside_edges as rse  # noqa: E402
from aria.adapters.lidar_surface import Frame  # noqa: E402
from aria.lrs import Road  # noqa: E402

D = HERE.parent / "data/boone-il/roads/beaverton-rd"
RUN = Path.home() / "aria-data/runs/beaverton_out"
OUT = HERE / "verify"
NEW = Path(sys.argv[1])
road = Road("beaverton-rd", json.loads((D / "road.json").read_text())["records"][0]["stations"])
fr = Frame(road, RUN / "beaverton_T4.csv", 4)
sec = np.load(RUN / "surface_sections_25ft.npz")
prof = pd.read_csv(RUN / "surface_profile_1ft.csv").set_index("chain_ft")
met = pd.read_csv(RUN / "surface_metrics_25ft.csv").set_index("chain_ft")
OFFS, CEN = sec["offset_from_path_ft"], sec["centre_offset_ft"].astype(float)
old = {r["id"]: r for r in json.loads((D / "sections.json").read_text())["records"]}
new = {r["id"]: r for r in json.loads(NEW.read_text())["records"]}
paved = lambda r: not (r.get("quality") or {}).get("flags")  # noqa: E731
q = lambda x: f"median {np.nanmedian(x):+.2f}, IQR {np.nanpercentile(x, 25):+.2f} to {np.nanpercentile(x, 75):+.2f}"  # noqa: E731
pct = lambda m: f"{np.nanmean(m):.0%}"  # noqa: E731

measured = set(met.index[met.edge_source == "measured"].astype(float))
meas, T = rse.measure(RUN, fr, sec, prof, measured)
T["id"] = [f"beaverton-rd:sec-{int(c):05d}" for c in T.chain]
T = T[T.id.map(lambda i: i in new and paved(new[i]) and i in old and paved(old[i]))].copy()
sg = {"L": -1, "R": 1}
T["new_edge"] = [meas.get(r.j, {}).get(r.side, {}).get("edge", np.nan) for r in T.itertuples()]


URL = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples"
M2FT = 3937 / 1200


def dem(lonlat):
    """USGS 3DEP bare-earth elevation (ft) at lon/lat points (as in roadside_check.py)"""
    import time
    import urllib.parse
    import urllib.request
    out = []
    for s in range(0, len(lonlat), 200):
        g = {"points": [[round(a, 7), round(b, 7)] for a, b in lonlat[s:s + 200]], "spatialReference": {"wkid": 4326}}
        qs = urllib.parse.urlencode(dict(geometry=json.dumps(g), geometryType="esriGeometryMultipoint", returnFirstValueOnly="true",
                                         interpolation="RSP_BilinearInterpolation", f="json"))
        for _ in range(6):
            try:
                r = json.load(urllib.request.urlopen(URL, qs.encode(), timeout=120))
                break
            except Exception:
                time.sleep(10)
        v = {x["locationId"]: float(x["value"]) * M2FT if x["value"] not in ("NoData", None) else np.nan for x in r["samples"]}
        out += [v.get(i, np.nan) for i in range(len(g["points"]))]
    return np.array(out)


# ---------------------------------------------------------------- intensity orthoimage (independent LiDAR signal)
W = D / "web"
idx = json.loads((W / "intensity_index.json").read_text())
tiles = {t["chain_from"]: t for t in idx["tiles"]}
VOFF = -80 + (np.arange(640) + 0.5) * 0.25
_cache = {}


def grey(ch, half=5):
    c0 = int(ch // 250 * 250)
    if c0 not in tiles:
        return None
    if c0 not in _cache:
        _cache.clear()
        _cache[c0] = np.asarray(Image.open(W / tiles[c0]["file"])).astype(float)
    a = _cache[c0]
    u0, u1 = max(0, int((ch - half - c0) / 0.25)), min(a.shape[1], int((ch + half - c0) / 0.25))
    g = np.where(a[:, u0:u1, 1] > 0, a[:, u0:u1, 0], np.nan)
    with np.errstate(all="ignore"):
        return np.nanmedian(g, axis=1)


def side_prof(j, s, z=None):
    o = sg[s] * ((OFFS if z is None else VOFF) - CEN[j])
    v = sec["z_ft"][j] if z is None else z
    m = np.isfinite(v) & (o > 0)
    i = np.argsort(o[m])
    return o[m][i], v[m][i]


def crossing(o, g, a, b, lo, hi, rising):
    """first offset in [a, b] where g crosses halfway between its median over lo and hi (each (from, to))"""
    la = np.nanmedian(g[(o >= lo[0]) & (o <= lo[1])]); hb = np.nanmedian(g[(o >= hi[0]) & (o <= hi[1])])
    if not np.isfinite(la) or not np.isfinite(hb) or abs(hb - la) < 15 or (hb > la) != rising:
        return np.nan
    w = np.where((o >= a) & (o <= b) & ((g > (la + hb) / 2) if rising else (g < (la + hb) / 2)))[0]
    return float(o[w[0]]) if len(w) else np.nan


def rolloff(o, z, p):
    """first offset from 3 ft inside the paint where the ground falls >= 8% over the next 1 ft"""
    for b in np.arange(p - 3, p + 6, 0.25):
        if np.interp(b, o, z) - np.interp(b + 1, o, z) >= 0.08:
            return b
    return np.nan


rows = []
for r in T.itertuples():
    o, z = side_prof(r.j, r.side)
    g = grey(r.chain)
    oi, gi = side_prof(r.j, r.side, g) if g is not None else (np.array([]), np.array([]))
    p, e = r.paint, r.new_edge
    x = dict(id=r.id, chain=r.chain, side=r.side, paint=p, old_edge=r.mask, new_edge=e, photo_width=r.width, traced=r.traced,
             m_line=r.m_line, m_pave=r.m_pave, station=new[r.id]["ref"]["station_ft"])
    if np.isfinite(p) and len(oi):
        # asphalt -> unpaved strip: darker; from 0.5 ft past the paint (clear of its glow) to 2.5 ft
        x["int_edge"] = crossing(oi, gi, p + 0.5, p + 2.5, (p + 0.5, p + 0.75), (p + 1.5, p + 2.25), rising=False)
        x["rolloff"] = rolloff(o, z, p)
    if np.isfinite(e) and len(oi):
        x["int_turf"] = crossing(oi, gi, e + 0.5, e + 6, (e + 0.5, e + 1.5), (e + 4, e + 6), rising=True)
    x["step_old_edge"] = rse.step_at(o, z, r.mask)[0] if np.isfinite(r.mask) else np.nan
    for k, dv in (("055", 0.55), ("080", 0.80), ("100", 1.00)):
        x[f"step_p{k}"] = rse.step_at(o, z, p + dv)[0] if np.isfinite(p) else np.nan
    nr = new[r.id]
    x["step_new"] = (nr.get("edge_dropoff_in", {}).get(r.side) or {}).get("value")
    x["step_unc"] = ((nr.get("edge_dropoff_in", {}).get(r.side) or {}).get("uncertainty") or {}).get("value")
    x["edge_spread"] = (nr.get("pavement_edge_spread_ft") or {}).get(r.side)
    x["fall_new"] = (nr.get("edge_fall_pct", {}).get(r.side) or {}).get("value")
    x["published_old"] = ((old[r.id].get("edge_dropoff_in") or {}).get(r.side) or {}).get("value")
    x["fore_new"] = ((nr.get("foreslope_ratio") or {}).get(r.side) or {}).get("value")
    x["ditch_new"] = ((nr.get("ditch_depth_ft") or {}).get(r.side) or {}).get("value")
    x["ditch_off_new"] = (nr.get("ditch_offset_ft") or {}).get(r.side)
    # old-edge foreslope, same edge-to-ditch definition, for before/after
    dold = rse.ditch_at(o, z, r.mask) if np.isfinite(r.mask) else None
    x["fore_old_edge"] = (dold[0] - r.mask) / dold[2] if dold and dold[2] >= rse.FORE_MIN else np.nan
    rows.append(x)
B = pd.DataFrame(rows)
B.to_csv(OUT / "roadside_fix_check.csv", index=False)
P = B.dropna(subset=["paint"])
n_sec = B.id.nunique()
print(f"Beaverton Rd paved sections with measured edges (before and after): {n_sec} sections, {len(B)} edges; "
      f"LiDAR edge-line paint found at {len(P)} edges ({len(P) / len(B):.0%})")

print("\n1. PAVEMENT EDGE POSITION, ft outward from the LiDAR edge-line paint (centre of the stripe)")
for lab, col, how in [
        ("photo-mask edge (old, published)", "old_edge", "photo masks, absolute position"),
        ("photo edge line (old masks)", "m_line", "photo masks: their edge line vs the LiDAR paint = photo registration"),
        ("asphalt past the paint, inside each photo", "photo_width", "mask pavement edge minus mask edge line, same image"),
        ("new edge (published)", "new_edge", "paint + local median of the line above"),
        ("LiDAR-traced edge (edges_lidar.py)", "traced", "slope >= 4%/ft, intensity step, roughness; heavily smoothed"),
        ("LiDAR intensity: asphalt-to-strip change", "int_edge", "halfway crossing, only where the change is >= 15 grey"),
        ("LiDAR ground: roll-off starts", "rolloff", "first fall >= 8% over 1 ft")]:
    v = P[col] - (0 if col == "photo_width" else P.paint)
    print(f"   {lab:44s} n {v.notna().sum():4d}  {q(v)}   [{how}]")
pw = P.photo_width; ie = P.int_edge - P.paint; tr = P.traced - P.paint
m = pw.notna() & ie.notna()
print(f"   edge by edge, photo width vs intensity edge: r = {np.corrcoef(pw[m], ie[m])[0, 1]:.2f} (n {m.sum()}); "
      f"photo width vs LiDAR trace: r = {np.corrcoef(pw[pw.notna() & tr.notna()], tr[pw.notna() & tr.notna()])[0, 1]:.2f}")
print("   -> no signal resolves the edge-by-edge variation; the independent estimates of the asphalt past the paint are "
      f"LiDAR trace {np.nanmedian(tr):.2f}, photos {np.nanmedian(pw):.2f}, intensity {np.nanmedian(ie):.2f} ft (where it shows)")
print(f"   new edge minus old photo-mask edge: {q(B.new_edge - B.old_edge)} ft; |diff| > 1 ft at {pct((B.new_edge - B.old_edge).abs() > 1)}")
print(f"   per-edge spread published (max - min of the estimates at that edge): {q(B.edge_spread)} ft; 90% under {np.nanpercentile(B.edge_spread, 90):.2f}")
# smoothness along the road: 25-ft to 25-ft jumps
for col in ("old_edge", "new_edge"):
    j = B.sort_values("chain").groupby("side")[col].diff().abs()
    print(f"   section-to-section change, {col:9s}: median {np.nanmedian(j):.2f} ft, over 1 ft at {pct(j > 1)}")

# IDOT surface width
idot = json.loads((HERE.parent / "raw_data/idot_beaverton_rd_lrs.geojson").read_text())["features"]
seg = []
for f in idot:
    c = np.asarray(f["geometry"]["coordinates"] if f["geometry"]["type"] == "LineString" else f["geometry"]["coordinates"][0])[:, :2]
    a, b = road.locate(*c[0]), road.locate(*c[-1])
    if abs(a[1]) < 100 and abs(b[1]) < 100 and abs(a[0] - b[0]) > 100:
        seg.append((min(a[0], b[0]), max(a[0], b[0]), f["properties"]))
Wd = B.pivot_table(index=["id", "station"], columns="side", values=["old_edge", "new_edge", "paint"]).dropna()
print("   pavement width against IDOT SURF_WTH (per section, both edges measured):")
for s0, s1, pr in seg:
    w = Wd[(Wd.index.get_level_values(1) >= s0) & (Wd.index.get_level_values(1) < s1)]
    if len(w) < 5:
        continue
    print(f"     {s0:7.0f}-{s1:7.0f}  IDOT SURF_TYP {pr['SURF_TYP']} width {pr['SURF_WTH']} ft (lanes {pr['LN_WTH']} ft, outside shoulder type {pr['O_SHD1_TYP']} {pr['O_SHD1_WTH']} ft, surface {pr['SURF_YR'].strip() or '?'}), n {len(w):3d}:"
          f"  paint to paint {np.median(w.paint.L + w.paint.R):5.2f}  new {np.median(w.new_edge.L + w.new_edge.R):5.2f}"
          f"  old photo {np.median(w.old_edge.L + w.old_edge.R):5.2f}")
ww = Wd.new_edge.L + Wd.new_edge.R
print(f"   whole road: new width {q(ww)} ft, old photo width {q(Wd.old_edge.L + Wd.old_edge.R)} ft, paint to paint {q(Wd.paint.L + Wd.paint.R)} ft")

print("\n2. EDGE STEP, in (+ = pavement higher than the ground at the edge)")
for lab, col in [("published before (window medians, old edge)", "published_old"), ("step at the old photo-mask edge", "step_old_edge"),
                 ("step at the new edge (published after)", "step_new"), ("step at paint + 0.55 ft (LiDAR trace)", "step_p055"),
                 ("step at paint + 0.80 ft (photos)", "step_p080"), ("step at paint + 1.00 ft (intensity)", "step_p100")]:
    v = B[col].astype(float)
    print(f"   {lab:46s} n {v.notna().sum():4d}  {q(v)};  at or over 2 in: {int((v >= 2).sum()):4d} ({np.mean(v[v.notna()] >= 2):.1%});  under 0.5 in: {np.mean(v[v.notna()].abs() < 0.5):.0%}")
u = B.step_unc.astype(float)
print(f"   measured per-edge uncertainty (max change at the other edge estimates): {q(u)} in; 90% under {np.nanpercentile(u, 90):.2f}")
v = B.step_new.astype(float)
print(f"   edges at or over 2 in even at the lower end of their uncertainty: {int((v - u.fillna(0) >= 2).sum())}; "
      f"over 2 in at the upper end: {int((v + u.fillna(0) >= 2).sum())}")
print("   repeat passes (roadside_check.out 3): step pass-to-pass median 0.06 in, 90% under 0.85 in")

print("\n3. GROUND BESIDE THE EDGE (0.5-2.5 ft out), % falling away")
print(f"   new edge: {q(B.fall_new.astype(float))}; over 1V:4H (25%): {pct(B.fall_new.astype(float) > 25)}; "
      f"before (roadside_check, old edge): median +21.80, IQR +17.20 to +25.80")

print("\n4. FORESLOPE, edge to ditch bottom (1V:nH), and ditch depth")
for lab, col in [("old photo edge", "fore_old_edge"), ("new edge (published)", "fore_new")]:
    f = B[col].astype(float)
    st = B[f < 3.05].sort_values("station")
    print(f"   {lab:22s} sides with a ditch >= 0.3 ft: {f.notna().sum()};  steeper than 1:3: {int((f < 3).sum())};  "
          f"1:3.0 after rounding: {int(((f >= 3) & (f < 3.05)).sum())};  steeper than 1:4: {int((f < 4).sum())} sides at "
          f"{B[f < 4].id.nunique()} sections;  median 1:{np.nanmedian(f):.1f}")
    for r in st.itertuples():
        s = r.station
        print(f"      {int(s // 100)}+{s % 100:05.2f} {'LT' if r.side == 'L' else 'RT'}  1V:{getattr(r, col):.2f}H")
print("   before, 2-ft slope bands on the Roadside page: about 70 'critical' runs (roadside_check.md); bands are now a picture only")

if "--no-dem" not in sys.argv:
    old3 = pd.read_csv(OUT / "roadside_3dep.csv")
    rows3 = []
    offs = np.arange(-50, 50.01, 1.0)
    for st_ in sorted(old3.station.unique()):
        rid = min(new, key=lambda i: abs(new[i]["ref"]["station_ft"] - st_))
        r = new[rid]
        if not paved(r) or "pavement_edge_ft" not in r:
            continue
        c = r["ref"].get("offset_ft") or 0
        p = np.array(sorted(r["points"])); o, z = p[:, 0] + c, p[:, 1]
        dz = dem([road.point(r["ref"]["station_ft"], x) for x in offs])
        if not np.isfinite(dz).all():
            continue
        for s in "LR":
            e = r["pavement_edge_ft"][s]
            far = (sg[s] * offs > sg[s] * e + 2) & (np.abs(offs) <= np.abs(o).max() - 1)
            if far.sum() < 5 or s not in (r.get("ditch_depth_ft") or {}):
                continue
            dd = float(np.interp(e, offs, dz)) - dz[far].min()
            jd = np.argmin(np.where(far, dz, np.inf))
            rows3.append(dict(station=r["ref"]["station_ft"], side=s, lidar_depth=r["ditch_depth_ft"][s]["value"], dem_depth=dd,
                              lidar_ratio=(r.get("foreslope_ratio") or {}).get(s, {}).get("value"), dem_ratio=abs(offs[jd] - e) / dd if dd > 0.3 else np.nan,
                              lidar_off=r["ditch_offset_ft"][s], dem_off=offs[jd]))
    T3 = pd.DataFrame(rows3)
    T3.to_csv(OUT / "roadside_fix_3dep.csv", index=False)
    d = T3.lidar_depth - T3.dem_depth
    print(f"   USGS 3DEP 1-m DEM, same sections as roadside_check.py, new edges ({T3.station.nunique()} sections, {len(T3)} sides with a published ditch):")
    print(f"     ditch depth LiDAR minus DEM {q(d)} ft; |diff| under 0.5 ft: {pct(d.abs() < 0.5)}; r = {T3[['lidar_depth', 'dem_depth']].corr().iloc[0, 1]:.2f}")
    print(f"     ditch position LiDAR minus DEM: median {np.median(T3.lidar_off - T3.dem_off):+.1f} ft, |diff| under 3 ft: {pct((T3.lidar_off - T3.dem_off).abs() < 3)}")
    k = T3.dropna(subset=["lidar_ratio", "dem_ratio"])
    print(f"     foreslope 1V:nH LiDAR median {k.lidar_ratio.median():.1f}, DEM median {k.dem_ratio.median():.1f}; LiDAR minus DEM {q(k.lidar_ratio - k.dem_ratio)}; "
          f"same class at 1:3 {pct((k.lidar_ratio < 3) == (k.dem_ratio < 3))}, at 1:4 {pct((k.lidar_ratio < 4) == (k.dem_ratio < 4))} of {len(k)} sides; "
          f"DEM steeper than 1:4 at {int((k.dem_ratio < 4).sum())}, LiDAR at {int((k.lidar_ratio < 4).sum())}")

print("\n5. SHOULDER / UNPAVED STRIP: outer line, ft past the pavement edge")
st = pd.read_csv(RUN / "road_lines_steps.csv")
shm = {}
for s, nm in (("L", "left"), ("R", "right")):
    a = st[(st.kind == "shoulder edge") & (st.side == nm)].groupby("chain_ft").pos.median()
    b = st[(st.kind == "pavement edge") & (st.side == nm)].groupby("chain_ft").pos.median()
    shm[s] = (sg[s] * (a - b)).dropna()
B["photo_strip"] = [shm[r.side].get(r.chain, np.nan) for r in B.itertuples()]
le = rse.traced_edges(RUN, fr)
gj = json.loads((RUN / "lidar_edges.geojson").read_text())["features"]
tsh = {}
for f in gj:
    if f["properties"]["kind"] == "shoulder edge":
        dd = rse._project([f], fr)
        tsh[f["properties"]["side"]] = dd.groupby("chain").off.median()


def near(sr, c):
    v = sr[(sr.index >= c - 3) & (sr.index <= c + 3)]
    return float(np.median(v)) if len(v) else np.nan


B["lidar_strip"] = [sg[r.side] * (near(tsh["left" if r.side == "L" else "right"], r.chain) - near(le["left" if r.side == "L" else "right"], r.chain)) for r in B.itertuples()]
B["int_strip"] = B.int_turf - B.new_edge
for lab, col in [("photo masks: shoulder edge - pavement edge", "photo_strip"), ("LiDAR trace: shoulder edge - pavement edge", "lidar_strip"),
                 ("LiDAR intensity: turf begins (from the new edge)", "int_strip")]:
    print(f"   {lab:50s} n {B[col].notna().sum():4d}  {q(B[col])}")
mm = B.photo_strip.notna() & B.int_strip.notna()
print(f"   edge by edge: photo vs intensity r = {np.corrcoef(B.photo_strip[mm], B.int_strip[mm])[0, 1]:.2f}; |photo - intensity| median {np.median((B.photo_strip - B.int_strip)[mm].abs()):.2f} ft;"
      f" |photo - LiDAR trace| median {np.nanmedian((B.photo_strip - B.lidar_strip).abs()):.2f} ft")
print("   IDOT: outside shoulder 4-7 ft on every Beaverton segment (type code 2 or 3; code meanings not in the repo)")
print("   photos (roadside_check.md 4): no paved shoulder; ~1 ft asphalt past the edge line, then 1-2 ft soil or gravel, often rutted, then turf")
print("   strip slope = the edge fall (section 3, median ~22%); rollover against a ~2-3% lane would read ~19-20% everywhere: the strip is the")
print("   top of the foreslope, not a shoulder. VERDICT: shoulder width, slope and rollover NOT MEASURED (published as null with the reason).")
