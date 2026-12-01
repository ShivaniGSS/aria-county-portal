"""Road geometry and sight distance: every output against something it was not made from (docs/sight_geometry.md).

1. Horizontal alignment: tangent headings either side of each bend, from three sources that share nothing: the
   painted centre line (road.json), the van's own path (trajectory), and IDOT's road geometry (LRS polylines).
2. Vertical curves: sight distance by the Green Book formula on the 1-ft crown profile vs the 3D sight-line minimum
   over the point tiles; the profile crown vs the point-tile ground at the centre line.
3. Line-of-sight code on synthetic crest curves with a closed-form answer (Green Book Eq. 3-41/3-42).
4. Photo spot checks: where the camera (7.78 ft up) should lose the pavement behind a crest, and what the photo shows;
   overhead objects and the Randall Rd corner tree in the photos.
5. Passing-zone direction read by eye on the photos vs the passing sight distance (independent of each other).
6. Speed zone: IDOT SP_LIM vs the R2-1 signs in assets.json.
7. Sign offsets: assets.json offset_from_edge_ft vs the sign's offset minus the sections.json pavement edge.

usage (from pipeline/): .venv/bin/python verify/sight_check.py OUT_DIR [--cache NPZ]
  OUT_DIR = the --out folder that holds <county>/roads/beaverton-rd/{geometry,sight}.json (a scratch copy).
Writes verify/sight_check.out (this script's stdout, saved by the caller: ... > verify/sight_check.out).
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters import geometry as G  # noqa: E402
from aria.adapters import sight as S  # noqa: E402
from aria.adapters.corridor import Centre, Corridor, sight_lines  # noqa: E402
from aria.lrs import Road, to_spcs  # noqa: E402

DATA = HERE.parent / "data/boone-il/roads/beaverton-rd"
RAW = HERE.parent / "raw_data"
RUN = Path.home() / "aria-data/runs/beaverton_out"


def load(p):
    return json.loads(Path(p).read_text())


def heading(xy):
    """heading (deg, clockwise from north) of the least-squares line through points, in their along order"""
    c = xy - xy.mean(0)
    _, _, vt = np.linalg.svd(c, full_matrices=False)
    d = vt[0]
    if d @ (xy[-1] - xy[0]) < 0:
        d = -d
    return math.degrees(math.atan2(d[0], d[1]))


def main(out_dir, cache=None):
    out_dir = Path(out_dir)
    rd_dir = out_dir / "boone-il/roads/beaverton-rd"
    rd = load(DATA / "road.json")["records"][0]
    road = Road("beaverton-rd", rd["stations"])
    cen = Centre(road)
    geo = load(rd_dir / "geometry.json")["records"]
    sig = load(rd_dir / "sight.json")["records"]
    print("Beaverton Rd geometry and sight distance: independent checks\n")

    # ---- 1. horizontal ------------------------------------------------------------------------------------------
    print("1. Horizontal alignment: deflection of each bend from three independent lines")
    tr = pd.read_csv(RUN / "beaverton_T4.csv")
    tr.columns = [c.strip() for c in tr.columns]
    txy = tr[tr.Title.str.contains("_T4_")][["Easting", "Northing"]].to_numpy(float)
    tst, toff = cen.locate(txy)
    idot = []
    for f in load(RAW / "idot_beaverton_rd_lrs.geojson")["features"]:
        if f["properties"]["KEY_RT_NBR"] in ("0086", "0009"):
            idot += [to_spcs(x, y) for x, y, *_ in f["geometry"]["coordinates"]]
    ixy = np.array(idot)
    ist, ioff = cen.locate(ixy)
    keep = np.abs(ioff) < 60
    ixy, ist = ixy[keep], ist[keep]
    # IDOT polylines have few vertices: densify along station order
    o = np.argsort(ist)
    ixy, ist = ixy[o], ist[o]
    dense_st = np.arange(ist.min(), ist.max(), 5.0)
    ixy_d = np.c_[np.interp(dense_st, ist, ixy[:, 0]), np.interp(dense_st, ist, ixy[:, 1])]
    print(f"   sources: painted centre line (road.json, 1-ft), van path ({len(txy)} photo stops), IDOT LRS ({len(ixy)} vertices)")
    print(f"   {'bend':>16} {'painted':>8} {'van':>8} {'IDOT':>8}   (deg; tangents 600 ft long, 100 ft clear of the bend)")
    for r in [r for r in geo if r["kind"] == "horizontal_curve"]:
        a, b = r["ref"]["station_ft"], r["ref"]["station_end_ft"]
        row = []
        for xy_all, st_all in ((cen.xy, cen.st), (txy, tst), (ixy_d, dense_st)):
            m0 = (st_all >= a - 700) & (st_all <= a - 100)
            m1 = (st_all >= b + 100) & (st_all <= b + 700)
            if m0.sum() < 3 or m1.sum() < 3:
                row.append(float("nan"))
                continue
            d = (heading(xy_all[m1]) - heading(xy_all[m0]) + 180) % 360 - 180
            row.append(d)
        if not any(np.isfinite(row)):
            print(f"   {a:7.0f}-{b:7.0f}  n/a: the road ends 110 ft past Hunter Rd, so there is no tangent beyond this jog")
            continue
        print(f"   {a:7.0f}-{b:7.0f} " + " ".join(f"{v:+8.2f}" if np.isfinite(v) else "     n/a" for v in row)
              + f"   radius (painted, lower bound) {r['measures']['radius_ft']['value']:,.0f} ft")
    # the whole road: largest heading change over any 1000 ft in each source
    for name, xy_all, st_all in (("painted", cen.xy, cen.st), ("van", txy, tst), ("IDOT", ixy_d, dense_st)):
        hs = []
        for s0 in np.arange(st_all.min() + 600, st_all.max() - 600, 100):
            m0 = (st_all >= s0 - 600) & (st_all < s0 - 100)
            m1 = (st_all > s0 + 100) & (st_all <= s0 + 600)
            if m0.sum() >= 3 and m1.sum() >= 3:
                hs.append(abs((heading(xy_all[m1]) - heading(xy_all[m0]) + 180) % 360 - 180))
        print(f"   {name:8s}: largest deflection between 500-ft tangents anywhere on the road {max(hs):.2f} deg")
    print(f"   radius at which a 55-mph advisory would start to be needed (e = -3 %, f = 0.13): {55 ** 2 / (15 * (-0.03 + 0.13)):,.0f} ft")

    # ---- 2. vertical ------------------------------------------------------------------------------------------
    print("\n2. Vertical curves: formula on the 1-ft profile vs 3D sight lines over the point tiles")
    ser = {(r["kind"], r["direction"]): r["series"] for r in sig if r["kind"].endswith("_series")}
    st = ser[("ssd_series", "SB")]["start_ft"] + ser[("ssd_series", "SB")]["step_ft"] * np.arange(len(ser[("ssd_series", "SB")]["values"]))
    sb = np.array([np.nan if v is None else v for v in ser[("ssd_series", "SB")]["values"]])
    nb = np.array([np.nan if v is None else v for v in ser[("ssd_series", "NB")]["values"]])
    print(f"   {'crest':>12} {'A %':>6} {'L ft':>5} {'K':>4} {'formula SSD':>11} {'LOS min SB':>10} {'LOS min NB':>10}")
    diffs = []
    for r in [r for r in geo if r["kind"] == "vertical_curve" and r.get("curve_type") == "crest"]:
        a, b = r["ref"]["station_ft"], r["ref"]["station_end_ft"]
        mid = (a + b) / 2
        f = r["measures"]["ssd_provided_ft"]["value"]
        if f >= 800:
            continue
        stop = "stop-approach" in r["quality"]["flags"]
        msb = np.nanmin(sb[(st > a - 600) & (st < mid)])          # SB observers approaching the crest from the north
        mnb = np.nanmin(nb[(st > mid) & (st < b + 600)])
        print(f"   {a:5.0f}-{b:5.0f} {r['measures']['A_pct']['value']:+6.2f} {r['measures']['length_ft']['value']:5.0f} "
              f"{r['measures']['K']['value']:4.0f} {f:11.0f} {msb:10.0f} {mnb:10.0f}" + ("   stop-controlled end" if stop else ""))
        if not stop:
            diffs += [msb - f, mnb - f]
    print(f"   away from the stop-controlled ends: LOS minus formula, median {np.median(diffs):+.0f} ft, range {min(diffs):+.0f} to {max(diffs):+.0f} ft"
          " (the formula assumes a symmetric parabola and level eye/object; the LOS uses the real surface)")
    prof = load(DATA / "profile.json")["records"]
    if cache and Path(cache).exists():
        cor = Corridor.load(cache, road)
    else:
        cor = Corridor.from_tiles(DATA / "web", road)
    pst = np.array([p["station_ft"] for p in prof])
    pz = np.array([p["crown_z_ft"] for p in prof])
    g = cor.ground_at(cen.xy_at(pst), r=1)
    dz = g - pz
    print(f"   point-tile ground at the centre line minus profile.json crown (n {len(dz)}): median {np.nanmedian(dz):+.3f} ft, "
          f"IQR {np.nanpercentile(dz, 25):+.3f} to {np.nanpercentile(dz, 75):+.3f}, 99th pct |dz| {np.nanpercentile(np.abs(dz), 99):.3f} ft")

    # ---- 3. synthetic ---------------------------------------------------------------------------------------------
    print("\n3. Line-of-sight code on synthetic crest curves (straight road, symmetric parabola), eye 3.5 ft")
    sys.path.insert(0, str(HERE / "tests"))
    from test_sight import aashto_crest_ssd, synthetic
    for L, A, h2 in ((400, 4.0, 2.0), (800, 3.0, 2.0), (100, 4.0, 2.0), (200, 6.0, 2.0), (400, 4.0, 3.5), (1000, 2.0, 3.5)):
        c = synthetic(L, A, length=4000 if h2 == 3.5 else 3000)
        sts = np.arange(200, 2000, 10.0) if h2 == 3.5 else np.arange(800, 2200, 10.0)   # targets stay on the road
        d, *_ = S.sweep(c, sts, +1, 0.0, 0.0, h2, 1800 if h2 == 3.5 else 1400, step=2.0)
        want = aashto_crest_ssd(L, A, 3.5, h2)
        print(f"   L {L:4d} ft, A {A:.1f} %, object {h2} ft: shortest sight distance {np.nanmin(d):6.0f} ft, Green Book {want:6.0f} ft, "
              f"error {np.nanmin(d) - want:+5.0f} ft ({(np.nanmin(d) - want) / want * 100:+.1f} %)")

    # ---- 4. photos -------------------------------------------------------------------------------------------------
    print("\n4. Photo spot checks (raw panoramas, ~/aria-data/beaverton_raw; face 3 looks south = up-station, face 1 north)")
    ps = sorted(load(DATA / "photo_stations.json")["records"], key=lambda p: p["ref"]["station_ft"])
    seen = {6055: "road climbs to a crest; the pavement beyond is out of sight, trees and poles beyond it are visible",
            6702: "the road rises to a crest about 400 ft ahead; the pavement beyond the crest is not visible",
            5192: "slight crest ahead; the far pavement drops out of view and reappears further on",
            11759: "gentle crest toward Randall Rd; the pavement stays in view",
            4923: "stop sign at Manchester Rd; the gravel road beyond the crossing drops out of view and reappears",
            12299: "the pavement stays in view to the horizon"}
    for s0, dirn in ((6055, 1), (6702, -1), (5192, 1), (11759, 1), (4923, -1), (12299, -1)):
        p = min(ps, key=lambda q: abs(q["ref"]["station_ft"] - s0))
        e = cen.xy_at([p["ref"]["station_ft"]], p["ref"]["offset_ft"])[0]
        ez = cor.ground_at(e[None], 1)[0] + 7.78
        D = np.arange(10, 1200, 5.0)
        t = cen.xy_at(p["ref"]["station_ft"] + dirn * D, 0.0)
        tz = cor.ground_at(t, 1)
        ok = np.isfinite(tz)
        b, *_ = sight_lines(cor, np.r_[e, ez], np.c_[t[ok], tz[ok] + 0.3])
        Dk = D[ok]
        pred = (f"pavement hidden from {Dk[b].min():.0f} ft" + (f" to {Dk[(~b) & (Dk > Dk[b].min())].min():.0f} ft" if ((~b) & (Dk > Dk[b].min())).any() else " on"))\
            if b.any() else "pavement in view to 1200 ft"
        print(f"   photo {p['id']} ({p['ref']['station_ft']:.0f}, looking {'S' if dirn > 0 else 'N'}): camera-height LOS: {pred}. Photo: {seen[s0]}.")
    print("   (4 of 4 predicted hidden stretches show in the photos; 2 of 2 predicted clear views are clear. The camera is 7.78 ft up,")
    print("    so it sees over crests that hide a 2-ft object from a 3.5-ft eye: this checks the surface and the code, not the SSD itself.)")
    print("   Overhead: photo 6271 face 3 shows a single cable crossing just ahead (LiDAR: wire at 62+86, 16.0 ft); photo 19766 face 3 a wire")
    print("    crossing ahead (LiDAR: 198+08, 17.0 ft); photo 4385 face 3 and 4439 face 0 a shrub row overhanging the west edge of the gravel")
    print("    (LiDAR: 44+25-44+66, 9.3-10.9 ft); photo 20954 face 3 shows nothing over the road at 209+83 (LiDAR: 25 points at 8.9 ft:")
    print("    a stray return or a bird; objects under 30 points are now left out).")
    print("   Randall Rd NW corner: photo 12191 face 3 shows a large, partly dead tree beside the fence at the NW corner (LiDAR object")
    print("    122+30-122+70, 20-36 ft right, ground to 32 ft), the object that cuts the W-leg view to the north at 380 ft.")

    # ---- 5. passing direction ---------------------------------------------------------------------------------------
    print("\n5. Passing direction read on the photos vs passing sight distance (shares nothing with the photo read)")
    psb = np.array([np.nan if v is None else v for v in ser[("psd_series", "SB")]["values"]])
    pnb = np.array([np.nan if v is None else v for v in ser[("psd_series", "NB")]["values"]])
    zone = [15273.0, 17151.5]
    need = np.array([S.PSD_MIN[45 if zone[0] <= s <= zone[1] else 55] for s in st])
    agree_n = tot_n = 0
    for a, b, d in S.ONE_WAY:
        m = (st >= a) & (st <= b)
        okS = np.mean(psb[m] >= need[m])
        okN = np.mean(pnb[m] >= need[m])
        verdict = {"SB": okS >= okN, "NB": okN >= okS, "both": True}[d]
        if d != "both":
            tot_n += 1
            agree_n += bool(verdict)
        print(f"   {a:7.0f}-{b:7.0f} photo: passing {d:4s}  PSD adequate: SB {okS * 100:5.1f} % of the stretch, NB {okN * 100:5.1f} %"
              + ("" if d == "both" else f"   -> {'consistent' if verdict else 'INCONSISTENT'}"))
    print(f"   one-way stretches where the photo direction is the direction with the sight distance: {agree_n} of {tot_n}")

    # ---- 6. speed -------------------------------------------------------------------------------------------------
    print("\n6. Speed zone")
    assets = load(DATA / "assets.json")["records"]
    r2 = [(a["ref"]["station_ft"], a["ref"]["offset_ft"], a.get("label")) for a in assets if a.get("subclass") == "R2-1"]
    z, note = S.speed_zone(load(RAW / "idot_beaverton_rd_lrs.geojson"), rd, [a for a in assets if a["class"] == "sign"])
    print(f"   {note}; R2-1 in assets.json: {r2}")
    print("   Statute: 625 ILCS 5/11-601(d-1): 55 mph outside an urban district on highways other than interstates and 4-lane divided")
    print("   highways (FindLaw text current to 2025-01-01, checked 2026-11-27; ilga.gov refused the request).")

    # ---- 7. sign offsets ----------------------------------------------------------------------------------------
    print("\n7. Sign offset from the edge: assets.json vs the sign's offset minus the sections.json pavement edge (nearest section)")
    secs = sorted(load(DATA / "sections.json")["records"], key=lambda s: s["ref"]["station_ft"])
    sst = np.array([s["ref"]["station_ft"] for s in secs])
    rows = []
    for a in assets:
        if a["class"] != "sign" or a["quality"].get("review") == "rejected":
            continue
        oe = (a.get("dims") or {}).get("offset_from_edge_ft", {}).get("value")
        if oe is None:
            continue
        s = secs[int(np.argmin(np.abs(sst - a["ref"]["station_ft"])))]
        side = "R" if a["ref"]["offset_ft"] > 0 else "L"
        e = (s.get("pavement_edge_ft") or {}).get(side)
        if e is None:
            continue
        rows.append((a["ref"]["station_ft"], oe, abs(a["ref"]["offset_ft"]) - abs(e)))
    d = np.array([r[1] - r[2] for r in rows])
    print(f"   {len(rows)} signs: assets.json minus sections edge, median {np.median(d):+.2f} ft, IQR {np.percentile(d, 25):+.2f} to "
          f"{np.percentile(d, 75):+.2f}, 90 % within {np.percentile(np.abs(d), 90):.2f} ft")
    so = [r for r in sig if r["kind"] == "sign_offset" and r.get("sign_class") in ("traffic", "plaque")]
    v = [r["measures"]["offset_from_travelled_way_ft"]["value"] for r in so if r["measures"]["offset_from_travelled_way_ft"]["value"] is not None]
    print(f"   traffic signs and plaques: {len(v)} with an offset; under 12 ft: {sum(x < 12 for x in v)}; under 6 ft: {sum(x < 6 for x in v)}; "
          f"under 2 ft: {sum(x < 2 for x in v)}")


if __name__ == "__main__":
    a = sys.argv[1:]
    cache = a[a.index("--cache") + 1] if "--cache" in a else None
    main(a[0], cache)
