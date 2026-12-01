"""Adapter: the LiDAR surface products (profile_metrics.py in a run folder) -> contours, profile, sections, roughness.

The run measures along the drive's smoothed path (chain_ft, 1-ft rows; offsets right of travel). That path is rebuilt
here exactly as v7_common.smooth_path builds it, from the same trajectory rows the run used, so every row can be placed
on the road's own stations. IRI is kept with its noise floor and flagged unvalidated: nothing has checked it yet.
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.interpolate import UnivariateSpline
from scipy.ndimage import median_filter

from ..datum import for_road
from ..lrs import to_lonlat
from ..store import provenance, write_dataset

FLOOR_X = 1.5      # under 1.5x its noise floor the noise correction is not trusted (it holds to ~1.2x: docs/iri.md 3.5)
WHEEL = {"L_outer": ("L", "outer"), "L_inner": ("L", "inner"), "R_inner": ("R", "inner"), "R_outer": ("R", "outer")}


def smooth_path(traj_csv, track, step=1.0):
    """v7_common.smooth_path on a trajectory file: points (absolute EPSG:3435), right normals, one per `step` ft."""
    st = pd.read_csv(traj_csv)
    st.columns = [c.strip() for c in st.columns]
    O = st[["Easting", "Northing"]].iloc[0].to_numpy(float)
    q = st[st.Title.str.contains(f"_T{track}_")]
    xy = q[["Easting", "Northing"]].to_numpy(float) - O
    xy = xy[np.r_[True, np.hypot(*np.diff(xy, axis=0).T) > 0.5]]
    c = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
    s = np.arange(0, c[-1], step)
    k = min(3, len(c) - 1)
    sx = UnivariateSpline(c, xy[:, 0], k=k, s=len(c) * 0.5)
    sy = UnivariateSpline(c, xy[:, 1], k=k, s=len(c) * 0.5)
    T = np.c_[sx.derivative()(s), sy.derivative()(s)]
    T /= np.hypot(*T.T)[:, None]
    return np.c_[sx(s), sy(s)] + O, np.c_[T[:, 1], -T[:, 0]]


class Frame:
    """chain_ft (+ offset from the path) -> road station and offset."""

    def __init__(self, road, traj_csv, track):
        self.P, self.N = smooth_path(traj_csv, track)
        self.road = road

    def xy(self, chain, off=0.0):
        i = int(np.clip(round(chain), 0, len(self.P) - 1))
        return self.P[i] + off * self.N[i]

    def ref(self, chain, off=0.0):
        x, y = self.xy(chain, off)
        st, o = self.road.locate_xy(x, y)
        return self.road.ref(st, o)


def _m(v, unit, method, k=2):
    return {"value": None if v is None or not np.isfinite(v) else round(float(v), k), "unit": unit, "method": method}


def _num(v):
    return None if v is None or not np.isfinite(v) else float(v)


def contours(run, fr, web_dir=None):
    """1-ft contours at whole feet of NAVD88 (3DEP): (records, method, validation).

    The run's own surface_contours.geojson is at whole feet of the survey datum; adding the tie would give lines at
    x.21, x.37 ... ft, not contours. So the ground grid is rebuilt from the point tiles (lidar_contours.py), tied row by
    row at each row's road station, and contoured at whole feet; with no tiles, contours are left out rather than shown
    at labels that are not contours."""
    T = for_road(fr.road.id)
    if web_dir is not None and (Path(web_dir) / "points_index.json").exists():
        from . import lidar_contours
        G, offs = lidar_contours.ground_grid(web_dir, fr.P, fr.N)
        tie_rows = T.at(row_stations(fr))
        contours.last_grid = (G, offs, tie_rows)                  # for the 3DEP join check (terrain)
        return (lidar_contours.contour_lines(G, fr.P, fr.N, tie_rows),
                "1-ft contours at whole feet of NAVD88: the LiDAR ground (cloth simulation, 1 x 0.5 ft grid, from the web point tiles) "
                f"{T.method}, row by row, then contoured", lidar_contours.grid_check(G, run))
    return [], ("no contours: the run's contours are at whole feet of the survey datum, and the point tiles to re-level them "
                "on NAVD88 are not on disk"), None


def row_stations(fr, every=25):
    """road station of every 1-ft row of the drive path (located every `every` rows, linear between)"""
    rows = np.arange(len(fr.P), dtype=float)
    at = np.r_[rows[::every], rows[-1]]
    return np.interp(rows, at, [fr.ref(c)["station_ft"] for c in at])


CROWN_STEP_FT = 0.3     # a 1-ft crown step this big against both neighbours (or at the ends, the one) is not the road


def crown_1ft(p):
    """the run's 1-ft crown column with single-row spikes blanked (its first row drops 0.6 ft in a foot, which made a
    6.1 % grade at 0+70; the road's steepest 100-ft grade is 5.9 %)"""
    z = p["crown_z_ft"].to_numpy(float).copy()
    d = np.abs(np.diff(z))
    bad = np.zeros(len(z), bool)
    bad[1:-1] = (d[:-1] > CROWN_STEP_FT) & (d[1:] > CROWN_STEP_FT)
    bad[0], bad[-1] = d[0] > CROWN_STEP_FT, d[-1] > CROWN_STEP_FT
    z[bad] = np.nan
    return z


def profile(run, fr, every=25, sections=None):
    """crown and ditch bottoms every 25 ft. sections: the published cross-sections, whose roadside ditch (not the run's
    lowest ground, which can be a field 60 ft out) gives the ditch offset and height where they have one"""
    T = for_road(fr.road.id)
    by_id = {r["id"].rsplit("-", 1)[-1]: r for r in (sections or [])}
    p = pd.read_csv(run / "surface_profile_1ft.csv").set_index("chain_ft")
    p["crown_z_ft"] = crown_1ft(p)
    m = pd.read_csv(run / "surface_metrics_25ft.csv").set_index("chain_ft")
    sec = np.load(run / "surface_sections_25ft.npz")
    offs, Z = sec["offset_from_path_ft"], sec["z_ft"]
    row_of = {float(c): j for j, c in enumerate(sec["chain_ft"])}
    out = []
    for c in np.arange(0, p.index.max() + 1, every, dtype=float):
        if c not in p.index or not np.isfinite(p.at[c, "crown_z_ft"]):
            continue
        centre = float(p.at[c, "centre_offset_from_path_ft"])
        sc = fr.ref(c, centre)["station_ft"]
        rec = {"station_ft": round(sc, 1), "crown_z_ft": T.z(p.at[c, "crown_z_ft"], sc),
               "grade_pct": _num(p.at[c, "grade_pct"])}
        sr = by_id.get(f"{int(c):05d}")
        if sr is not None and sr.get("pavement_edge_ft"):
            P = np.array(sr["points"], float)
            k0 = sr["ref"].get("offset_ft") or 0.0
            for side, s in (("left", "L"), ("right", "R")):
                o = (sr.get("ditch_offset_ft") or {}).get(s)
                if o is not None and len(P):
                    rec[f"ditch_{side}_offset_ft"] = round(float(o), 1)
                    rec[f"ditch_{side}_z_ft"] = round(float(np.interp(o, P[:, 0] + k0, P[:, 1])), 2)
        elif c in m.index and c in row_of:
            for side, s in (("left", "L"), ("right", "R")):
                o = m.at[c, f"ditch_{s}_offset_ft"]           # from the centre line
                if np.isfinite(o):
                    z = Z[row_of[c], int(np.argmin(np.abs(offs - (o + centre))))]
                    rec[f"ditch_{side}_offset_ft"] = round(float(o), 1)
                    rec[f"ditch_{side}_z_ft"] = T.z(z, sc) if np.isfinite(z) else None      # the crown's station: same row
        out.append(rec)
    out.sort(key=lambda r: r["station_ft"])
    return out


def sections(run, fr, road_id, dem=None, objects=None, speed_mph=55):
    """Cross-sections every 25 ft with the pavement edges, edge step, ground fall beside the edge, ditch and foreslope,
    backslope, recoverable width, the Roadside Design Guide clear zone and the fixed objects inside it
    (roadside_edges.py). Edge, shoulder and ditch offsets are from the road centre line, the same frame as
    points + ref.offset_ft. dem: dem_terrain.Dem (backslopes that run past the LiDAR); objects: fixed objects
    (roadside_edges.fixed_objects); speed_mph: design speed for the clear zone."""
    from . import roadside_edges as rse
    T = for_road(road_id)
    sec = np.load(run / "surface_sections_25ft.npz")
    m = pd.read_csv(run / "surface_metrics_25ft.csv").set_index("chain_ft")
    pe = pd.read_csv(run / "surface_profile_1ft.csv").set_index("chain_ft")[["pave_L_ft", "pave_R_ft", "centre_offset_from_path_ft"]]
    measured_rows = set(m.index[m.edge_source == "measured"].astype(float))
    refs = [fr.ref(float(c), float(sec["centre_offset_ft"][j])) for j, c in enumerate(sec["chain_ft"])]
    dem_side, objects_side = rse.side_lookups(sec, fr, refs, dem, objects)
    meas, _ = rse.measure(run, fr, sec, pe, measured_rows, dem_side, objects_side)
    edge_how = (f"pavement edge = LiDAR edge-line paint + {rse.PAST_PAINT} ft at every edge (the painted line used as a ruler "
                f"in 2048-px photos, 44 edges: bias -0.01 ft, median abs error {rse.EDGE_MAE} ft, 84% within 0.25 ft; "
                "pipeline/verify/edge_ruler_check.out); without paint, the photo-mask edge moved by the photo-to-LiDAR "
                "offset (flag edge-no-paint)")
    step_how = ("edge step: line fitted to the pavement 0.5-3 ft inside the edge, line fitted to the ground 0.5-2.5 ft "
                "outside, their vertical gap at the edge (+ = pavement higher). " + edge_how + ". Uncertainty (max) = the "
                f"change in the step when the edge moves {rse.EDGE_MAE} ft (the ruler error) either way. Repeat passes agree "
                "within 0.06 in (median). Not field-checked")
    fall_how = "slope of the ground 0.5-2.5 ft outside the pavement edge (the step's outside line), % falling away from the road"
    ditch_how = ("ground height at the pavement edge minus the bottom of the roadside ditch: the first low more than 2 ft past "
                 "the edge that is 0.5 ft deep with the ground rising 0.3 ft within 12 ft beyond it; the lowest ground in the "
                 "LiDAR section only where there is no such low (none where the ground is still falling at the section's end)")
    fore_how = "foreslope: run over rise, 1V:nH (Roadside Design Guide), {}; only where the ditch is 0.3 ft deep or more"
    sh_how = ("not measured: no paved shoulder; past the asphalt is a 1-2.5 ft unpaved strip falling with the ground, and its "
              "outer line differs by about 1 ft between the photo masks, the LiDAR trace and the LiDAR intensity "
              "(pipeline/verify/roadside_fix_check.out)")
    out = []
    for j, c in enumerate(sec["chain_ft"]):
        centre = float(sec["centre_offset_ft"][j])
        z = sec["z_ft"][j]
        oc = sec["offset_from_path_ft"] - centre
        ok = np.isfinite(z)
        if ok.sum() < 20:
            continue
        r = m.loc[float(c)] if float(c) in m.index else None
        ref = dict(refs[j])
        k0 = ref.get("offset_ft") or 0.0                          # section centre line from the road centre line
        mj = meas.get(j, {})
        measured = len(mj) == 2
        rec = {"id": f"{road_id}:sec-{int(c):05d}", "ref": ref,
               "points": [[round(float(o), 1), v] for o, v in zip(oc[ok], T.z(z[ok], ref["station_ft"]).tolist())],   # heights tied at the section's station; relative values from untied z
               "quality": {"review": "unreviewed", "flags": [] if measured else ["edges-assumed"]}}
        if measured:
            sg = {"L": -1, "R": 1}
            rec["pavement_edge_ft"] = {s: round(sg[s] * mj[s]["edge"] + k0, 2) for s in "LR"}
            if not all(mj[s]["painted"] for s in "LR"):
                rec["quality"]["flags"].append("edge-no-paint")
            rec["shoulder_width_ft"] = {s: {"value": None, "unit": "ft", "method": sh_how} for s in "LR"}

            def meas_(v, unit, how, unc=None, k=1):
                q = _m(v, unit, how, k)
                if unc is not None and np.isfinite(unc) and q["value"] is not None:
                    q["uncertainty"] = {"value": round(float(unc), k), "level": "max"}
                return q
            rec["edge_dropoff_in"] = {s: meas_(mj[s]["step"], "in", step_how, mj[s]["step_unc"]) for s in "LR"}
            rec["edge_fall_pct"] = {s: meas_(mj[s]["fall"], "pct", fall_how, k=0) for s in "LR"}
            dd = {s: mj[s]["ditch"] for s in "LR" if mj[s]["ditch"] is not None}
            if dd:
                rec["ditch_depth_ft"] = {s: _m(d[2], "ft", ditch_how) for s, d in dd.items()}
                rec["ditch_offset_ft"] = {s: round(sg[s] * d[0] + k0, 1) for s, d in dd.items()}
                for s, d in dd.items():                           # no ground points over 5 ft between edge and ditch (100+45 L)
                    o_ = np.sort(sg[s] * oc[ok & (sg[s] * oc >= mj[s]["edge"]) & (sg[s] * oc <= d[0])])
                    if len(o_) > 1 and np.max(np.diff(o_)) >= SCAN_GAP_FT:
                        rec["quality"]["flags"].append(f"ditch-beyond-scan-gap:{s}")
            fo = {s: mj[s]["fore"] for s in "LR" if mj[s]["fore"] is not None}
            if fo:
                rec["foreslope_ratio"] = {s: {"value": round(float(v), 1), "unit": "H:1V", "method": fore_how.format(mj[s]["fore_how"])}
                                          for s, v in fo.items()}
            rec.update(rse.roadside_fields(mj, k0, ref["station_ft"], objects_side.found(j), speed_mph))
        # cross slope and ruts over the lane: 1 ft off the painted centre line to 1 ft inside the pavement edge. The run's
        # own values went to the photo-mask edge, 13-30 ft out at driveways (136+45 L read 12.8 % for 3.0 %).
        rl = oc + k0                                              # offset from the road's painted centre line
        xs, ruts = {}, {}
        for s, sg in (("L", -1), ("R", 1)):
            outer = (abs(rec["pavement_edge_ft"][s]) - LANE_IN) if measured else LANE_ASSUMED
            w = ok & (sg * rl >= LANE_IN) & (sg * rl <= outer)
            if w.sum() >= 8:                                      # single stray points (one 8 ft low at 57+20 R) are not the road
                iw = np.flatnonzero(w)
                bad = np.abs(z[iw] - median_filter(z[iw], size=5, mode="nearest")) > DESPIKE_FT
                w[iw[bad]] = False
            if w.sum() >= 8 and np.ptp(rl[w]) >= 4:
                xs[s] = -np.polyfit(sg * rl[w], z[w], 1)[0] * 100
                a, b = sorted((sg * LANE_IN, sg * outer))
                ruts[s] = _rut_6ft(np.where(w, z, np.nan), rl, a, b)
        how = ("LiDAR ground, lane from 1 ft off the painted centre line to 1 ft inside the pavement edge" if measured else
               f"LiDAR ground, 1 to {LANE_ASSUMED:.0f} ft from the painted centre line (pavement edges not measured here)")
        rec["cross_slope_pct"] = {s: _m(xs.get(s, np.nan), "pct", how) for s in "LR"}
        RUTS[float(c)] = ruts
        out.append(rec)
    return out


LANE_IN, LANE_ASSUMED = 1.0, 9.0    # ft: lane window from the painted centre line, and its outer end where no edge was measured
SCAN_GAP_FT = 5.0                   # a hole in the scan this wide before the ditch: its depth is not observed directly
DESPIKE_FT = 0.10                  # a lane point this far from the median of its 5 neighbours (2 ft) is a stray return
RUTS = {}                           # chain -> {side: 6-ft straightedge reading, in} over the same lane window, for roughness()


IRI_SCALE_MAX = 1267   # in/mi = 20 m/km: the top of the IRI scale (rough unpaved roads with deep depressions)
SPIKE_RATIO = 8.0      # ... reached by one wheel path while the other path of the same lane, 5.6 ft away, reads 8x less
IRI_PER_FT_NOISE = 32_000.0   # in/mi of IRI per ft of white height noise at 1-ft spacing (docs/iri.md 3.4)
WP_FT = {"L_outer": -7.65, "L_inner": -2.05, "R_inner": 2.05, "R_outer": 7.65}   # the run's wheel paths, from ITS centre line
BAND_HALF_FT = 0.5        # each path is read over a 1-ft band
MISPLACED_FT = 1.0        # the run's centre line more than this from the road's painted centre line moves every path with it
MISPLACED_ROWS = 10       # ... withheld when that, or a band past the LiDAR pavement edge, holds on this many 1-ft rows


def _rut_6ft(z, oc, a, b, se=6.0):
    """The run's straightedge (profile_metrics.rut): largest gap under a 6-ft chord across the lane, in."""
    w = (oc >= a) & (oc <= b) & np.isfinite(z)
    o, zz, best = oc[w], z[w], np.nan
    if len(o) < 10:
        return np.nan
    for j in range(len(o)):
        k = np.searchsorted(o, o[j] + se)
        if k >= len(o):
            break
        ln = zz[j] + (zz[k] - zz[j]) * (o[j:k + 1] - o[j]) / (o[k] - o[j])
        gap = np.max(ln - zz[j:k + 1])
        best = gap if not np.isfinite(best) else max(best, gap)
    return best * 12


_RUT_P99 = []


def rut_noise_p99_per_ft():
    """99th percentile of the straightedge reading on a flat 3% lane carrying only white height noise, per ft of noise
    (0.5-ft cells across a 10-ft lane, seeded): what the rut number reads when there is no rut at all."""
    if not _RUT_P99:
        rng, oc, sig = np.random.default_rng(0), np.arange(-9.75, 0, 0.5), 0.001
        sim = [_rut_6ft(-0.03 * oc + rng.normal(0, sig, len(oc)), oc, -9.5, -0.5) for _ in range(3000)]
        _RUT_P99.append(float(np.percentile(sim, 99)) / sig)
    return _RUT_P99[0]


def roughness(run, fr, base, sections=None):
    name = {100: "100ft", 528: "0.1mi"}[base]
    df = pd.read_csv(run / f"surface_iri_{name}.csv")
    rut = pd.read_csv(run / "surface_metrics_25ft.csv")
    place = _placement(run, fr, sections)
    how = "quarter-car IRI on the LiDAR ground profile, 1-ft spacing (ASTM E1926 model)"
    out = []
    for r in df.itertuples(index=False):
        mid = (r.from_ft + r.to_ft) / 2
        ref = fr.ref(mid)
        a, b = fr.ref(r.from_ft)["station_ft"], fr.ref(min(r.to_ft, len(fr.P) - 1))["station_ft"]
        ref["station_ft"], ref["station_end_ft"] = round(min(a, b), 1), round(max(a, b), 1)
        ref.pop("offset_ft", None)
        ref.pop("side", None)
        seg = {ln: pd.Series([RUTS[c].get(ln, np.nan) for c in RUTS if r.from_ft <= c < r.to_ft], dtype=float) for ln in "LR"} \
            if RUTS else {ln: rut[(rut.chain_ft >= r.from_ft) & (rut.chain_ft < r.to_ft)][f"rut_{ln}_in"] for ln in "LR"}
        vals = {}
        for col, (ln, wp) in WHEEL.items():
            v, f = getattr(r, f"iri_{col}_in_mi"), getattr(r, f"floor_{col}_in_mi")
            if np.isfinite(v) and np.isfinite(f):
                vals[(ln, wp)] = (float(v), float(f))
        lane = {}
        for (ln, wp), (v, f) in vals.items():
            other = vals.get((ln, "inner" if wp == "outer" else "outer"))
            spike = None
            if v > IRI_SCALE_MAX and other is not None and v > SPIKE_RATIO * other[0]:
                # a bump in the road reaches both wheel paths of a lane; a value off the IRI scale in one 1-ft band
                # only, with the other path normal, is a defect of the LiDAR surface there, not the road
                spike = (f"one wheel path only: {v:.0f} in/mi here, {other[0]:.0f} in/mi in the other path of the lane "
                         f"5.6 ft away; over {IRI_SCALE_MAX} in/mi (20 m/km, the top of the IRI scale) a road bump would "
                         "reach both paths, so this is a defect in the LiDAR surface")
            flag = "excluded:single-wheel-path-spike"
            mis = _misplaced(place, f"{ln}_{wp}", int(r.from_ft), int(r.to_ft))
            if spike is None and mis:
                spike, flag = mis, "excluded:wheel-path-misplaced"
            lane.setdefault(ln, []).append((v, f, spike, flag))
            out.append(_rec(ref, ln, wp, base, v, f, how, spike, flag))
        for ln, vs in lane.items():
            if len(vs) == 2:         # MRI: the mean of both wheel paths, as IDOT reports it
                spike, flag = next(((s, fl) for _, _, s, fl in vs if s), (None, None))
                rec = _rec(ref, ln, "mean", base, np.mean([v for v, _, _, _ in vs]), np.mean([f for _, f, _, _ in vs]), how,
                           spike and f"the lane mean would include a wheel path that is withheld ({spike})", flag)
                rv = seg[ln].dropna()
                if len(rv):
                    med = float(rv.median())
                    dl = rut_noise_p99_per_ft() * float(np.mean([f for _, f, _, _ in vs])) / IRI_PER_FT_NOISE
                    if med < dl:
                        rec["rut_in"] = {"value": None, "unit": "in",
                                         "method": f"no measurable rutting: the 25-ft readings have a median of {med:.2f} in, under "
                                                   f"this segment's detection limit of {dl:.2f} in (the 99th percentile of what LiDAR "
                                                   "height noise alone reads on the 6-ft straightedge)"}
                        rec["quality"]["flags"].append("no-measurable-rutting")
                    else:
                        rec["rut_in"] = _m(med, "in", f"6-ft straightedge on the LiDAR cross-section over the lane (1 ft off the "
                                                      f"centre line to 1 ft inside the edge), median of 25-ft rows "
                                                      f"(detection limit {dl:.2f} in)")
                out.append(rec)
    return out


def _placement(run, fr, sections=None):
    """Per 1-ft chain row of the run: how far its centre line sits from the road's painted centre line (ft, + = right),
    and the LiDAR pavement edges (edge-line paint + 0.45 ft, sections.json pavement_edge_ft) from the painted centre
    line. The run placed its wheel paths from its own centre line (photo masks, 51-row median), so where that line
    jumps, every path moves with it."""
    p = Path(run) / "surface_profile_1ft.csv"
    if not p.exists():
        return None
    pr = pd.read_csv(p)
    n = len(pr)
    ch = np.arange(0, n, 2.0)
    refs = [fr.ref(min(c, len(fr.P) - 1)) for c in ch]
    true_c = np.interp(np.arange(n), ch, [-r.get("offset_ft", 0.0) for r in refs])      # painted centre, from the path
    shift = pr.centre_offset_from_path_ft.to_numpy(float) - true_c
    edge = {"L": np.full(n, np.nan), "R": np.full(n, np.nan)}
    if sections:
        st = np.array([r["station_ft"] for r in refs])
        ok = np.r_[True, np.diff(st) > 0]
        rows = [(s["ref"]["station_ft"], s.get("pavement_edge_ft") or {}) for s in sections]
        for side in "LR":
            xs = np.array([a for a, e in rows if e.get(side) is not None])
            ys = np.array([e[side] for a, e in rows if e.get(side) is not None])
            if len(xs) > 1:
                o = np.argsort(xs)
                chain_of = np.interp(xs[o], st[ok], ch[ok])
                e = np.interp(np.arange(n), chain_of, ys[o], left=np.nan, right=np.nan)
                k = np.clip(np.searchsorted(chain_of, np.arange(n)), 1, len(chain_of) - 1)
                gap = np.minimum(np.abs(np.arange(n) - chain_of[k]), np.abs(np.arange(n) - chain_of[k - 1]))
                edge[side] = np.where(gap <= 30, e, np.nan)       # no edge more than 30 ft from a measured section
    return {"shift": shift, "edge": edge}


def _misplaced(place, path, a, b):
    """Reason text when the path's band was not where the run says on >= MISPLACED_ROWS rows of [a, b), else None."""
    if place is None:
        return None
    sh = place["shift"][a:b]
    pos = WP_FT[path] + sh                                        # true band centre from the painted centre line
    side = path[0]
    e = place["edge"][side][a:b]
    beyond = np.isfinite(e) & (np.abs(pos) + BAND_HALF_FT > np.abs(e)) & (np.sign(pos) == np.sign(e))
    moved = np.abs(sh) > MISPLACED_FT
    n_moved, n_beyond = int(moved.sum()), int(beyond.sum())
    if max(n_moved, n_beyond) < MISPLACED_ROWS:
        return None
    worst = float(sh[np.argmax(np.abs(sh))])
    txt = (f"wheel path not where the run placed it: on {n_moved} ft of this segment the run's centre line (photo masks) sits "
           f"up to {abs(worst):.1f} ft {'left' if worst < 0 else 'right'} of the painted centre line, so this path's 1-ft band "
           f"(nominally {abs(WP_FT[path]):.2f} ft {'left' if WP_FT[path] < 0 else 'right'} of centre) moved with it")
    if n_beyond:
        txt += f"; on {n_beyond} ft the band lay past the LiDAR pavement edge (paint + 0.45 ft) and read the shoulder"
    return txt


def _rec(ref, lane, wp, base, v, f, how, excluded=None, flag="excluded:single-wheel-path-spike"):
    flags = ["unvalidated"]
    if excluded:
        flags.append(flag or "excluded:single-wheel-path-spike")
        return {"ref": dict(ref), "lane": lane, "wheel_path": wp, "base_length_ft": base,
                "iri_in_mi": {"value": None, "unit": "in/mi", "method": f"not measured: {excluded}"},
                "noise_floor_in_mi": round(float(f)),
                "iri_corrected_in_mi": {"value": None, "unit": "in/mi", "method": "not measured: see iri_in_mi"},
                "quality": {"review": "unreviewed", "flags": flags}}
    if v < FLOOR_X * f:
        flags.append("near-noise-floor")
    return {"ref": dict(ref), "lane": lane, "wheel_path": wp, "base_length_ft": base,
            "iri_in_mi": _m(v, "in/mi", how, 0), "noise_floor_in_mi": round(float(f)),
            "iri_corrected_in_mi": _m(np.sqrt(max(v * v - f * f, 0.0)), "in/mi", "noise removed: sqrt(IRI^2 - noise floor^2)", 0),
            "quality": {"review": "unreviewed", "flags": flags}}


def surface_types(idot_geojson, road_name):
    """lon, lat -> IDOT SURF_TYP of the nearest segment with this road name (IDOT codes: < 300 earth or gravel)."""
    from shapely.geometry import LineString, Point
    from shapely.strtree import STRtree
    from ..lrs import to_spcs
    segs, codes = [], []
    for f in json.loads(Path(idot_geojson).read_text())["features"]:
        p = f["properties"]
        if str(p.get("ROAD_NAME", "")).strip().upper() != road_name.strip().upper() or f["geometry"]["type"] != "LineString":
            continue
        xy = np.c_[to_spcs(*np.asarray(f["geometry"]["coordinates"])[:, :2].T)]
        segs.append(LineString(xy)); codes.append(int(p.get("SURF_TYP") or 0))
    tree = STRtree(segs)
    return lambda x, y: codes[int(tree.nearest(Point(x, y)))] if segs else None


def tag_surface(recs, fr, lookup):
    """Unpaved stretches are flagged so roughness and D6433-style numbers for paved roads are not read there."""
    for r in recs:
        code = lookup(*fr.road.point_xy(r["ref"]["station_ft"]))
        if code and code < 300:
            r["quality"]["flags"].append(f"unpaved-surface:IDOT-{code}")
    return recs


def run(run_dir, traj_csv, track, road, out, county, run_id=None, captured_on=None, idot=None, road_name=None, processed_on=None,
        dem_cache=None, speed_mph=55):
    T = for_road(road.id)                     # raises for a road with no tie table: no default
    run_dir = Path(run_dir)
    fr = Frame(road, traj_csv, track)
    lookup = surface_types(idot, road_name) if idot else (lambda x, y: None)
    kw = dict(run_id=run_id, captured_on=captured_on, processed_on=processed_on, crs="EPSG:3435")
    src = str(run_dir)
    web = Path(out) / county / "roads" / road.id / "web"
    crecs, cmethod, ccheck = contours(run_dir, fr, web)
    dem, objects = _terrain_inputs(fr, out, county, road, web, dem_cache)
    srecs = tag_surface(sections(run_dir, fr, road.id, dem, objects, speed_mph), fr, lookup)
    paths = [
        write_dataset(out, county, road.id, "contours", provenance("measurement", src, method=cmethod, **kw),
                      crecs, validation=T.validation + (ccheck or []), interval_ft=1, index_every_ft=5, vertical_datum=T.vertical_datum),
        write_dataset(out, county, road.id, "profile", provenance("measurement", src, method=f"crown and ditch bottoms from the LiDAR ground surface, {T.method}", **kw),
                      profile(run_dir, fr, sections=srecs), validation=T.validation, interval_ft=25, vertical_datum=T.vertical_datum),
        write_dataset(out, county, road.id, "sections", provenance("measurement", src, method=f"LiDAR ground cross-sections every 25 ft (3-row median), {T.method}", **kw),
                      srecs, validation=T.validation + _sections_validation(), vertical_datum=T.vertical_datum,
                      clear_zone_basis=_clear_zone_basis(speed_mph)),
        write_dataset(out, county, road.id, "roughness", provenance("measurement", src, method="IRI per wheel path with its noise floor; unvalidated", **kw),
                      tag_surface(roughness(run_dir, fr, 100, srecs) + roughness(run_dir, fr, 528, srecs), fr, lookup),
                      validation=[{"metric": "noise floor rule", "value": FLOOR_X, "scope": "iri_in_mi",
                                   "reference": "values under this multiple of their noise floor are flagged near-noise-floor; above it "
                                                "the noise-corrected value recovered a known IRI within about 6% on synthetic roads "
                                                "(docs/iri.md 3.5); no inertial-profiler or repeat-drive check has been run"}]),
    ]
    if dem is not None:
        paths += _write_terrain(out, county, road, fr, dem, crecs, srecs, src, kw)
    return paths


def _terrain_inputs(fr, out, county, road, web, dem_cache):
    """the USGS 3DEP DEM over the corridor (cached) and the fixed objects for the clear zone"""
    from . import dem_terrain, roadside_edges as rse, roadside_objects
    dem = dem_terrain.fetch(fr.P, cache_dir=dem_cache or (Path(__file__).resolve().parents[2] / ".cache" / "3dep"), tag=road.id)
    ap = Path(out) / county / "roads" / road.id / "assets.json"
    assets = json.loads(ap.read_text())["records"] if ap.exists() else []
    cols = roadside_objects.columns(web) if (Path(web) / "points_index.json").exists() else []
    return dem, rse.fixed_objects(assets, cols, road)


def _clear_zone_basis(speed_mph):
    return {"guide": "AASHTO Roadside Design Guide, 4th ed. (2011), Table 3-1, clear-zone distances from the edge of the through traveled way",
            "design_speed_mph": speed_mph,
            "speed_basis": "55 mph: the Illinois statutory speed limit on rural roads (625 ILCS 5/11-601), a setting; no posted or design speed on file",
            "adt": "under 750 vpd (traffic volume unknown; the table's lowest band)",
            "not_applied": "horizontal-curve adjustment (Kcz), which applies on the outside of curves; ditch-section shape (RDG Figures 3-6 and 3-7)"}


def _sections_validation():
    from . import roadside_edges as rse
    return [{"metric": "pavement edge (paint + 0.45 ft) against the painted line used as a ruler in the photos, median abs error ft",
             "value": rse.EDGE_MAE, "scope": "pavement_edge_ft, edge_dropoff_in, edge_fall_pct, foreslope_ratio, recoverable_width_ft",
             "reference": "44 edges, repeatability 0.05 ft: bias -0.01 ft, 0.18 ft leave-one-out, 84% within 0.25 ft "
                          "(pipeline/verify/edge_ruler_check.out)"}] + rse.CHECKS


def _write_terrain(out, county, road, fr, dem, crecs, srecs, src, kw):
    """terrain (3DEP contours beyond the LiDAR, with the join check) and drainage (ditch flow, low points, flow paths)"""
    from . import dem_terrain
    dsrc = f"{dem_terrain.URL} (exportImage, 1-m cells, fetched {dem.meta.get('fetched_on')})"
    trecs = dem_terrain.contours(dem, fr.P, fr.N)
    val = []
    if getattr(contours, "last_grid", None) is not None:
        G, offs, tie_rows = contours.last_grid
        val, _ = dem_terrain.join_check(dem, fr.P, fr.N, G, offs, crecs, trecs, tie_rows)
    p1 = write_dataset(out, county, road.id, "terrain",
                       provenance("agency", dsrc, method="USGS 3DEP 1-m DEM (bare earth, NAVD88), contoured at whole feet after a 1-m "
                                  "Gaussian smoothing, from the edge of the LiDAR (60 ft from the drive) out to 500 ft; not our LiDAR",
                                  crs="EPSG:3435"),
                       trecs, validation=val, interval_ft=1, index_every_ft=5, corridor_ft=[dem_terrain.LIDAR_HALF, dem_terrain.CORRIDOR],
                       vertical_datum="NAVD88 (USGS 3DEP 1-m DEM)")
    drecs, _ = dem_terrain.drainage(srecs, fr.road, dem, road.id, fr.P, fr.N)
    p2 = write_dataset(out, county, road.id, "drainage",
                       provenance("measurement", src, method="ditch bottoms from the LiDAR cross-sections (25 ft): flow direction along "
                                  "each ditch and its low points, each checked against the USGS 3DEP DEM on the same line; flow paths from "
                                  "the low points traced down the 3DEP DEM (it does not see culverts)", **kw),
                       drecs, validation=None)
    return [p1, p2]
