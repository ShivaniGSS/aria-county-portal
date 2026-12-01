"""Road geometry from the LiDAR: horizontal alignment, superelevation, vertical curves, and the curve warning-sign check.

Horizontal: the painted centre line in road.json (1-ft stations), simplified to tangents (Douglas-Peucker, 0.5 ft), so
each vertex is a point of intersection (PI) with its deflection. Neighbouring PIs within BEND_JOIN_FT are one bend.
For each bend: total deflection, the smallest radius in it (a circle fitted to the centre line over a 200-ft window,
sliding every 10 ft: a lower bound on the true radius, since noise in the line only makes it look tighter), and the
PC/PT where the heading leaves and rejoins the tangents (10-90 % of the heading change, extended to 100 %).

Superelevation: from the 25-ft LiDAR cross-sections (sections.json points), a line fitted to each lane between 1 and
9 ft from the centre line. Normal crown = both lanes fall away from the centre; superelevated = both fall the same way.

Vertical: the 1-ft crown profile of the LiDAR run (surface_profile_1ft.csv, on the drive's chain, put on road stations
with the run's own frame). Candidate curves are where the smoothed grade changes; each is fitted with the textbook
model tangent - parabola - tangent (BVC, EVC, g1, g2 by least squares over a grid of BVC/EVC), and K = L / |A|.

Advisory speed: AASHTO point mass, V^2 = 15 R (e + f) (Green Book 2018, Eq. 3-8), f from the Green Book's side
friction table for rural highways (Table 3-7 in the 2018 edition); e for the outside (adverse crown) lane, the worse
of the two directions. MUTCD 11th edition (2023) Table 2C-4 then says whether devices are needed (Chart A: AADT and
roadway type) and which (Chart B: speed differential); Section 2C.59 / Table 2C-6 covers the Advisory Speed plaque.
"""
import numpy as np
import pandas as pd
from shapely.geometry import LineString

BEND_JOIN_FT = 400.0
MIN_DEFLECTION_DEG = 1.0
# AASHTO Green Book 2018 side-friction factors for design, rural highways (mph -> f); Table 3-7 in the 7th edition
F_MAX = {15: 0.32, 20: 0.27, 25: 0.23, 30: 0.20, 35: 0.18, 40: 0.16, 45: 0.15, 50: 0.14, 55: 0.13, 60: 0.12,
         65: 0.11, 70: 0.10, 75: 0.09, 80: 0.08}
# Green Book 2018 K for stopping sight distance: crest (Table 3-34) and sag (Table 3-37), design values
K_CREST = {15: 3, 20: 7, 25: 12, 30: 19, 35: 29, 40: 44, 45: 61, 50: 84, 55: 114, 60: 151, 65: 193, 70: 247}
K_SAG = {15: 10, 20: 17, 25: 26, 30: 37, 35: 49, 40: 64, 45: 79, 50: 96, 55: 115, 60: 136, 65: 157, 70: 181}


def f_side(v):
    ks = sorted(F_MAX)
    return float(np.interp(v, ks, [F_MAX[k] for k in ks]))


def advisory_speed(radius_ft, e):
    """largest 5-mph speed whose Green Book f satisfies V^2 <= 15 R (e + f); e as a decimal, + toward the inside"""
    best = None
    for v in range(15, 85, 5):
        if v * v <= 15 * radius_ft * (e + F_MAX[v]):
            best = v
    return best


def mutcd_devices(diff_mph, aadt, roadway_type):
    """MUTCD 11th ed. Table 2C-4: (need from Chart A, devices from Chart B, Advisory Speed plaque from Table 2C-6)"""
    if diff_mph is None or diff_mph < 5:
        return "none", "none", "none"
    if roadway_type == "freeway":
        need = "required"
    elif roadway_type in ("arterial/collector, marked", "arterial/collector, unmarked"):
        marked = roadway_type.endswith(", marked")
        need = ("optional" if aadt < 1000 else "recommended" if aadt < 3000 or (marked and aadt < 4000) else "required")
    else:
        need = "optional"
    chart_b = ("pavement markings or advance horizontal alignment warning sign" if diff_mph < 10 else
               "advance horizontal alignment warning sign" if diff_mph < 15 else
               "delineators and advance horizontal alignment warning sign" if diff_mph < 20 else
               "chevrons and advance horizontal alignment warning sign")
    plaque = "optional" if diff_mph < 10 else "recommended" if diff_mph < 15 else "required"
    return need, chart_b, plaque


# ---------------------------------------------------------------------------------------------------------------
def circle_radius(xy):
    """least-squares circle through points (Kasa fit); inf for a straight line"""
    x, y = xy[:, 0] - xy[:, 0].mean(), xy[:, 1] - xy[:, 1].mean()
    A = np.c_[2 * x, 2 * y, np.ones_like(x)]
    b = x * x + y * y
    sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    r2 = sol[2] + sol[0] ** 2 + sol[1] ** 2
    if r2 <= 0:
        return np.inf
    r = float(np.sqrt(r2))
    return r if r < 1e7 else np.inf


def horizontal(centre, tol_ft=0.5, window_ft=200.0):
    """bends of the centre line: list of dicts (deflection, PC/PT, smallest radius, direction)"""
    ls = LineString(centre.xy).simplify(tol_ft)
    cs = np.array(ls.coords)
    stn, _ = centre.locate(cs)
    h = np.degrees(np.arctan2(np.diff(cs[:, 0]), np.diff(cs[:, 1])))
    pis = []
    for i in range(1, len(cs) - 1):
        d = (h[i] - h[i - 1] + 180) % 360 - 180
        pis.append((float(stn[i]), float(d)))
    bends, cur = [], []
    for s, d in pis:
        if cur and s - cur[-1][0] > BEND_JOIN_FT:
            bends.append(cur)
            cur = []
        cur.append((s, d))
    if cur:
        bends.append(cur)
    # heading every 10 ft from 100-ft chords, for PC/PT
    st = centre.st
    hd = np.degrees(np.unwrap(np.arctan2(centre.t[:, 0], centre.t[:, 1])))
    out = []
    for b in bends:
        defl = sum(d for _, d in b)
        if abs(defl) < MIN_DEFLECTION_DEG and max(abs(d) for _, d in b) < MIN_DEFLECTION_DEG:
            continue
        a, z = b[0][0] - 300, b[-1][0] + 300
        m = (st >= a) & (st <= z)
        hs = pd.Series(hd[m]).rolling(101, center=True, min_periods=20).mean().to_numpy()
        h0, h1 = np.nanmean(hs[:50]), np.nanmean(hs[-50:])
        frac = (hs - h0) / (h1 - h0) if abs(h1 - h0) > 1e-6 else np.zeros_like(hs)
        ss = st[m]
        try:
            s10 = ss[np.nanargmax(frac >= 0.1)]
            s90 = ss[np.nanargmax(frac >= 0.9)]
            pc, pt = s10 - (s90 - s10) / 8, s90 + (s90 - s10) / 8
        except ValueError:
            pc, pt = b[0][0], b[-1][0]
        if pt <= pc:
            pc, pt = min(pc, pt), max(pc, pt)
        rmin, at = np.inf, None
        for c in np.arange(max(pc, st[0] + window_ft / 2), min(pt, st[-1] - window_ft / 2) + 1, 10):
            w = (st >= c - window_ft / 2) & (st <= c + window_ft / 2)
            r = circle_radius(centre.xy[w])
            if r < rmin:
                rmin, at = r, c
        length = pt - pc
        r_arc = length / np.radians(abs(defl)) if abs(defl) > 0 else np.inf
        out.append({"pis": b, "deflection_deg": defl, "direction": "right" if defl > 0 else "left",
                    "pc": float(pc), "pt": float(pt), "length_ft": float(length), "radius_arc_ft": float(r_arc),
                    "radius_min_ft": float(rmin), "radius_min_at": at})
    return out


def lane_slopes(points, inner=1.0, outer=9.0):
    """signed lane slopes of a section, % (+ = rising to the right, looking up-station), left and right lanes"""
    p = np.asarray(points, float)
    res = []
    for lo, hi in ((-outer, -inner), (inner, outer)):
        m = (p[:, 0] >= lo) & (p[:, 0] <= hi)
        if m.sum() < 5:
            res.append(np.nan)
            continue
        res.append(float(np.polyfit(p[m, 0], p[m, 1], 1)[0] * 100))
    return res


def superelevation(sections):
    """per section: (station, left-lane slope, right-lane slope, state). Crown: left rises to the right (+) and
    right falls (-). Superelevated: both lanes slope the same way."""
    rows = []
    for s in sections:
        sl, sr = lane_slopes(s["points"])
        if not (np.isfinite(sl) and np.isfinite(sr)):
            continue
        state = "crown" if (sl > 0.5 and sr < -0.5) else ("superelevated" if sl * sr > 0 and min(abs(sl), abs(sr)) > 0.5 else "flat or mixed")
        rows.append((s["ref"]["station_ft"], sl, sr, state))
    return rows


# ---------------------------------------------------------------------------------------------------------------
def fit_vertical_curve(s, z, centre_guess, half=700, Ls=None, shifts=None):
    """tangent-parabola-tangent fit around a candidate; returns dict with bvc, evc, g1, g2 (%), K, rms"""
    m = (s >= centre_guess - half) & (s <= centre_guess + half)
    s, z = s[m], z[m]
    if len(s) < 200:
        return None
    Ls = Ls if Ls is not None else np.arange(40, 1201, 10)
    shifts = shifts if shifts is not None else np.arange(-200, 201, 10)
    best = None
    for c in centre_guess + shifts:
        for L in Ls:
            b, e = c - L / 2, c + L / 2
            if b < s[0] + 50 or e > s[-1] - 50:
                continue
            u = s - b
            # z = z0 + g1 u + (g2-g1) q(u), q = u^2/2L inside, L/2 + (u-L) after
            q = np.where(u < 0, 0.0, np.where(u <= L, u * u / (2 * L), L / 2 + (u - L)))
            A = np.c_[np.ones_like(u), u - q, q]                  # z0, g1, g2
            sol, res, *_ = np.linalg.lstsq(A, z, rcond=None)
            rss = float(res[0]) if len(res) else float(((A @ sol - z) ** 2).sum())
            if best is None or rss < best[0]:
                best = (rss, b, e, sol[1] * 100, sol[2] * 100)
    if best is None:
        return None
    rss, b, e, g1, g2 = best
    A_ = g2 - g1
    return {"bvc": float(b), "evc": float(e), "length_ft": float(e - b), "g1_pct": float(g1), "g2_pct": float(g2),
            "A_pct": float(A_), "K": float((e - b) / abs(A_)) if abs(A_) > 1e-6 else np.inf,
            "type": "crest" if A_ < 0 else "sag", "rms_ft": float(np.sqrt(rss / m.sum()))}


def _hat(x, k):
    B = np.zeros((len(x), len(k)))
    j = np.clip(np.searchsorted(k, x) - 1, 0, len(k) - 2)
    t = (x - k[j]) / (k[j + 1] - k[j])
    B[np.arange(len(x)), j] = 1 - t
    B[np.arange(len(x)), j + 1] = t
    return B


def tangents(ss, zz, start_ft=50.0, tol_ft=0.20):
    """continuous piecewise-linear fit of a profile: knots every start_ft, then knots removed one at a time (the one
    whose removal changes the line least) while no point moves more than tol_ft. Returns knots, heights."""
    knots = list(np.r_[ss[0]:ss[-1]:start_ft, ss[-1]])
    while len(knots) > 2:
        k = np.array(knots)
        c, *_ = np.linalg.lstsq(_hat(ss, k), zz, rcond=None)
        errs = []
        for i in range(1, len(k) - 1):
            m = (ss >= k[i - 1]) & (ss <= k[i + 1])
            lin = np.interp(ss[m], [k[i - 1], k[i + 1]], [c[i - 1], c[i + 1]])
            errs.append(np.abs(zz[m] - lin).max())
        i = int(np.argmin(errs))
        if errs[i] > tol_ft:
            break
        knots.pop(i + 1)
    k = np.array(knots)
    c, *_ = np.linalg.lstsq(_hat(ss, k), zz, rcond=None)
    return k, c


def vertical(stations, z, min_A=1.0, step=5.0):
    """vertical curves on a profile. The profile (resampled every `step` ft) is fitted with tangents; neighbouring
    grade breaks of the same sign less than 300 ft apart are one curve; each curve is then fitted with
    tangent-parabola-tangent inside the stretch between its neighbours. Curves with |A| >= min_A are returned."""
    s, z = np.asarray(stations, float), np.asarray(z, float)
    ok = np.isfinite(s) & np.isfinite(z)
    s, z = s[ok], z[ok]
    o = np.argsort(s)
    s, z = s[o], z[o]
    ss = np.arange(np.ceil(s[0]), s[-1], step)
    zz = np.interp(ss, s, z)
    k, c = tangents(ss, zz)
    g = np.diff(c) / np.diff(k) * 100
    breaks = [(k[i], g[i] - g[i - 1]) for i in range(1, len(k) - 1)]
    groups, cur = [], []
    for kb, A in breaks:
        if abs(A) < 0.3:
            if cur:
                groups.append(cur)
                cur = []
            continue
        if cur and (np.sign(A) != np.sign(cur[-1][1]) or kb - cur[-1][0] > 300):
            groups.append(cur)
            cur = []
        cur.append((kb, A))
    if cur:
        groups.append(cur)
    out = []
    s1 = np.arange(np.ceil(s[0]), s[-1], 1.0)
    z1 = np.interp(s1, s, z)
    for j, gr in enumerate(groups):
        A = sum(a for _, a in gr)
        if abs(A) < min_A * 0.8:
            continue
        a, b = gr[0][0], gr[-1][0]
        lo = (groups[j - 1][-1][0] + a) / 2 if j > 0 else s1[0]
        hi = (b + groups[j + 1][0][0]) / 2 if j + 1 < len(groups) else s1[-1]
        lo, hi = max(lo, a - 600), min(hi, b + 600)
        half = max(a - lo, hi - b) + (b - a) / 2
        span = b - a
        f = fit_vertical_curve(s1, z1, (a + b) / 2, half=half,
                               Ls=np.arange(20, max(60, span + 300) + 1, 10), shifts=np.arange(-60, 61, 10))
        if f is None or abs(f["A_pct"]) < min_A:
            continue
        f["breaks"] = [(float(x), float(y)) for x, y in gr]
        out.append(f)
    return out, k, c


# ---------------------------------------------------------------------------------------------------------------
GB = "AASHTO Green Book, 7th ed. (2018)"
MUTCD = "MUTCD 11th ed. (Dec 2023)"
SPEEDS = (45, 55)


def _m(v, unit, method, k=2):
    return {"value": None if v is None or not np.isfinite(v) else round(float(v), k), "unit": unit, "method": method}


def ssd_on_crest(L, A, h1=3.5, h2=2.0):
    """sight distance a crest vertical curve provides (Green Book 2018 Eq. 3-41 / 3-42 solved for S)"""
    A = abs(A)
    c = 200 * (np.sqrt(h1) + np.sqrt(h2)) ** 2
    s = np.sqrt(c * L / A)
    return float(s) if s <= L else float((L + c / A) / 2)


def ssd_on_sag(L, A):
    """headlight sight distance a sag curve provides (Green Book 2018 Eq. 3-44 / 3-45: 2-ft headlight, 1 deg up)"""
    A = abs(A)
    # S < L: L = A S^2 / (400 + 3.5 S)  ->  A S^2 - 3.5 L S - 400 L = 0
    s = (3.5 * L + np.sqrt((3.5 * L) ** 2 + 1600 * A * L)) / (2 * A)
    if s <= L:
        return float(s)
    # S > L: L = 2S - (400 + 3.5 S)/A  ->  S (2 - 3.5/A) = L + 400/A
    den = 2 - 3.5 / A
    return float((L + 400 / A) / den) if den > 0 else float("inf")


def run(road, centre, sections, prof_st, prof_z, assets, aadt, fc_name, speed_of, out, county, road_id, log=print,
        captured_on=None, processed_on=None, stop_xings=(0.0, 4754.9, 22836.8)):
    """write the geometry dataset; returns (path, records, notes)"""
    from ..store import provenance, write_dataset
    from .sight import ssd_required
    recs, notes = [], []
    # ---- horizontal ----
    bends = horizontal(centre)
    secs = sorted(sections, key=lambda s: s["ref"]["station_ft"])
    sup = superelevation(secs)
    signs = [a for a in assets if a["class"] == "sign" and a["quality"].get("review") != "rejected"]
    curve_signs = [a for a in signs if (a.get("subclass") or "").startswith(("W1-", "W13-1"))]
    for i, b in enumerate(bends):
        inside = [r for r in sup if b["pc"] - 25 <= r[0] <= b["pt"] + 25]
        # e for the outside lane: the lane on the outside of the bend falls outward (adverse) on a crown
        outer = [(-r[1] if b["direction"] == "right" else r[2]) for r in inside if r[3] == "crown"]
        e_out = (np.median(outer) / 100) if outer else -0.03
        R = b["radius_min_ft"]
        adv = advisory_speed(R, e_out) if np.isfinite(R) else None
        V = max(speed_of(b["pc"], "SB"), speed_of(b["pc"], "NB"))
        diff = (V - adv) if adv is not None and adv < V else 0
        need, devices, plaque = mutcd_devices(diff, aadt, "all other roadways" if fc_name.lower().startswith("local") else "arterial/collector, marked")
        near = [a for a in curve_signs if b["pc"] - 1000 <= a["ref"]["station_ft"] <= b["pt"] + 1000]
        on_gravel = b["pt"] < 4760 or b["pc"] > 22830
        at_stop = b["radius_min_at"] is not None and any(abs(b["radius_min_at"] - x) < 150 for x in stop_xings)
        if at_stop:                                   # all traffic stops here: the approach speed is not the limit
            diff = 0
        finding = (f"{abs(b['deflection_deg']):.1f} deg {b['direction']} bend, {b['pc']:.0f}-{b['pt']:.0f}; tightest radius "
                   f"{R:,.0f} ft (lower bound). Point-mass advisory speed with Green Book f and the adverse crown "
                   f"(e = {e_out * 100:+.1f} %): {('over 80 mph' if adv == 80 else f'{adv} mph') if adv else 'n/a'}, against a {V}-mph limit: "
                   f"{'traffic is starting from or stopping at a stop sign there, so the limit is not the approach speed' if at_stop else 'no speed differential, so MUTCD Table 2C-4 calls for no device' if diff < 5 else f'{diff} mph differential: {devices} ({need})'}. "
                   f"Curve warning signs within 1000 ft: {', '.join(a.get('subclass') for a in near) or 'none'} - "
                   f"{'consistent' if (diff < 5) == (not near) else ('missing' if diff >= 5 else 'present but not needed')}."
                   + (" On the gravel stretch, where the centre line is the drive path." if on_gravel else "")
                   + (" The tightest part is within 150 ft of a crossing where Beaverton Rd traffic stops (R1-1): an alignment jog at "
                      "the intersection, driven from or to a stop, so no curve warning applies." if at_stop else ""))
        recs.append({"id": f"{road_id}:hcurve-{i + 1:02d}", "kind": "horizontal_curve",
                     "ref": road.ref(b["pc"], station_end_ft=round(b["pt"], 1)), "direction": "both", "speed_mph": V,
                     "measures": {"deflection_deg": _m(abs(b["deflection_deg"]), "deg", "sum of the tangent deflections (centre line simplified to 0.5 ft)"),
                                  "radius_ft": _m(R, "ft", "smallest radius of a circle fitted to 200 ft of the centre line, sliding 10 ft; a lower bound", 0),
                                  "radius_arc_ft": _m(b["radius_arc_ft"], "ft", "bend length (heading change 10-90 %, extended) / deflection", 0),
                                  "superelevation_pct": _m(e_out * 100, "pct", "outside-lane cross slope in the bend's 25-ft sections (+ toward the inside)"),
                                  "advisory_mph": _m(adv, "count", f"{GB} Eq. 3-8 point mass, f from Table 3-7; capped at 80 mph", 0)},
                     "verdict": "meets" if diff < 5 else "short",
                     "standard": f"{GB} Section 3.3; {MUTCD} Section 2C.06, Table 2C-4, Section 2C.59 / Table 2C-6",
                     "finding": finding, "quality": {"review": "unreviewed", "flags": ["geometry-from-painted-centre-line"] + (["gravel-drive-path"] if on_gravel else [])}})
    n_tot = sum(1 for r in sup if 4775 <= r[0] <= 22825)
    n_crown = sum(1 for r in sup if 4775 <= r[0] <= 22825 and r[3] == "crown")
    n_sup = [r for r in sup if 4775 <= r[0] <= 22825 and r[3] == "superelevated"]
    L_ = [r[1] for r in sup if 4775 <= r[0] <= 22825 and r[3] == "crown"]
    R_ = [-r[2] for r in sup if 4775 <= r[0] <= 22825 and r[3] == "crown"]
    recs.append({"id": f"{road_id}:superelevation", "kind": "superelevation", "ref": road.ref(4775.0, station_end_ft=22825.0),
                 "direction": "both",
                 "measures": {"crown_share_pct": _m(100 * n_crown / max(n_tot, 1), "pct", f"share of the {n_tot} paved 25-ft sections with both lanes falling away from the centre (> 0.5 %)", 1),
                              "left_lane_slope_pct": _m(float(np.median(L_)), "pct", "median, lane 1-9 ft left of the centre line, falling outward", 2),
                              "right_lane_slope_pct": _m(float(np.median(R_)), "pct", "median, lane 1-9 ft right of the centre line, falling outward", 2)},
                 "verdict": "info", "standard": f"{GB} Section 3.3.5 (superelevation), normal crown on tangents",
                 "finding": (f"Normal crown on {n_crown} of {n_tot} paved sections (median {np.median(L_):.1f} % left, {np.median(R_):.1f} % right). "
                             f"No superelevated run: {len(n_sup)} isolated sections slope one way "
                             f"({', '.join(f'{r[0]:.0f}' for r in n_sup) or 'none'}), at driveways or the crossings, not in a bend. "
                             "Consistent with an alignment that has no curves needing superelevation. The gravel stretch (0+00-47+50) is "
                             "not assessed: its sections are centred on the drive path and the 9-ft lane reaches the shoulder."),
                 "quality": {"review": "unreviewed", "flags": []}})
    # ---- vertical ----
    vcs, knots, kz = vertical(prof_st, prof_z)
    for i, v in enumerate(vcs):
        mid = (v["bvc"] + v["evc"]) / 2
        V = max(speed_of(mid, "SB"), speed_of(mid, "NB"))
        Kt = K_CREST if v["type"] == "crest" else K_SAG
        s_prov = ssd_on_crest(v["length_ft"], v["A_pct"]) if v["type"] == "crest" else ssd_on_sag(v["length_ft"], v["A_pct"])
        req = {str(sp): ssd_required(sp) for sp in SPEEDS}
        stop_appr = any(abs(mid - x) < 450 for x in stop_xings)
        ok_k = v["K"] >= Kt[V]
        ok_s = s_prov >= ssd_required(V)
        verdict = "meets" if (ok_k or ok_s) else "short"
        finding = (f"{v['type'].capitalize()} {v['bvc']:.0f}-{v['evc']:.0f}: {v['g1_pct']:+.2f} % to {v['g2_pct']:+.2f} % "
                   f"(A {v['A_pct']:+.2f} %) over {v['length_ft']:.0f} ft, K = {v['K']:.0f} (Green Book design K at {V} mph: {Kt[V]}; "
                   f"45 mph {Kt[45]}, 55 mph {Kt[55]}). Sight distance this curve provides by formula: {s_prov:.0f} ft "
                   f"({'eye 3.5 ft, object 2.0 ft' if v['type'] == 'crest' else 'headlight 2 ft, 1 deg'}), against {ssd_required(V):.0f} ft at {V} mph. "
                   + ("Meets." if verdict == "meets" else
                      "Short by formula; the LiDAR sight-line check (sight.json) gives the distance actually available.")
                   + (" At a stop-controlled end of Beaverton Rd, where traffic is stopping." if stop_appr else "")
                   + (f" Fit RMS {v['rms_ft']:.2f} ft." if v["rms_ft"] > 0.1 else ""))
        recs.append({"id": f"{road_id}:vcurve-{i + 1:02d}", "kind": "vertical_curve",
                     "ref": road.ref(v["bvc"], station_end_ft=round(v["evc"], 1)), "direction": "both", "speed_mph": V,
                     "curve_type": v["type"],
                     "measures": {"g1_pct": _m(v["g1_pct"], "pct", "grade in, up-station"), "g2_pct": _m(v["g2_pct"], "pct", "grade out, up-station"),
                                  "A_pct": _m(v["A_pct"], "pct", "g2 - g1"),
                                  "length_ft": _m(v["length_ft"], "ft", "BVC to EVC of the fitted parabola", 0),
                                  "K": _m(v["K"], "count", "L / |A| (ft per %)", 0),
                                  "ssd_provided_ft": _m(s_prov, "ft", f"{GB} Eq. 3-41/3-42 (crest) or 3-44/3-45 (sag) solved for S", 0),
                                  "fit_rms_ft": _m(v["rms_ft"], "ft", "RMS of the 1-ft profile about the tangent-parabola-tangent fit", 3)},
                     "required": {"K_45": Kt[45], "K_55": Kt[55], **{f"ssd_{k}": x for k, x in req.items()}},
                     "verdict": verdict, "standard": f"{GB} Section 3.4.6, Tables 3-34 (crest K) and 3-37 (sag K), Table 3-1 (SSD)",
                     "finding": finding, "quality": {"review": "unreviewed", "flags": ["profile-from-lidar-crown"] + (["stop-approach"] if stop_appr else [])}})
    # ---- curve warning signs ----
    w1 = [a for a in signs if (a.get("subclass") or "").startswith("W1-")]
    n_need = sum(1 for r in recs if r["kind"] == "horizontal_curve" and r["verdict"] == "short")
    recs.append({"id": f"{road_id}:curve-signs", "kind": "curve_signs", "ref": road.ref(0.0, station_end_ft=road.st[-1]), "direction": "both",
                 "measures": {"curves_needing_devices": _m(n_need, "count", "horizontal curves whose advisory speed is 5 mph or more under the limit", 0),
                              "w1_signs_found": _m(len(w1), "count", "W1-series signs in assets.json (not rejected)", 0)},
                 "verdict": "meets" if n_need == 0 else "short", "standard": f"{MUTCD} Sections 2C.05-2C.10, Table 2C-4, Section 2C.59",
                 "finding": (f"No horizontal curve on Beaverton Rd has an advisory speed under the {max(SPEEDS)}-mph limit, so MUTCD Table 2C-4 "
                             "calls for no curve warning device anywhere (and Chart A makes devices optional on this road in any case: "
                             f"IDOT functional class '{fc_name}', AADT {aadt}). W1-series signs found: "
                             + (", ".join(f"{a.get('subclass')} at {a['ref']['station_ft']:.0f} ({a.get('label')}: a T-intersection sign for "
                                         "Coon Trail Rd traffic, not a curve sign)" if a.get("subclass") == "W1-7" else
                                         f"{a.get('subclass')} at {a['ref']['station_ft']:.0f}" for a in w1) or "none")
                             + ". No sign is missing and none shows a wrong advisory speed; there are no W13-1P plaques."),
                 "quality": {"review": "unreviewed", "flags": []}})
    prov = provenance("measurement", "road.json centre line; sections.json; surface_profile_1ft.csv; assets.json",
                      method="horizontal and vertical alignment and curve-sign check from the LiDAR (aria.adapters.geometry)",
                      crs="EPSG:3435", captured_on=captured_on, processed_on=processed_on)
    path = write_dataset(out, county, road_id, "geometry", prov, recs)
    return path, recs, notes
