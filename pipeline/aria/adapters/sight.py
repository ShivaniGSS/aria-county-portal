"""Sight distance, passing zones, intersection sight triangles, overhead clearance and sign offsets from the LiDAR.

All sight lines are straight 3D lines over the LiDAR corridor rasters (corridor.py): the ground and the above-ground
points, from the March 2023 leaf-off survey. Standards (the edition is part of every result's method):

  SSD   AASHTO Green Book, 7th ed. (2018), Section 3.2.2: d = 1.47 V t + 1.075 V^2 / a, t = 2.5 s, a = 11.2 ft/s^2
        (Eq. 3-2); on grades d = 1.47 V t + V^2 / (30 (a/32.2 + G)) (Eq. 3-3). Sight distance measured from a 3.50-ft
        eye to a 2.00-ft object in the same lane (Section 3.2.6). Results are rounded up to 5 ft as Table 3-1 does.
  PSD   MUTCD 11th ed. (2023) Section 3B.03 P04-P06 and Table 3B-1: no-passing zone where the passing sight distance
        between two points 3.5 ft above the pavement, measured along the centre line, is under the minimum for the
        speed limit (25 mph 450 ft ... 45 mph 700 ft, 55 mph 900 ft).
  ISD   Green Book 2018 Section 9.5.3.2, Case B (stop control on the minor road): ISD = 1.47 V t_g; t_g 7.5 s left
        turn (B1, Table 9-6), 6.5 s right turn and crossing (B2/B3, Tables 9-8/9-10), passenger car, level approach;
        driver's eye 14.5 ft from the edge of the major road's travelled way, 3.50 ft eye, 3.50 ft object (9.5.2).
  Clear NESC (ANSI C2-2023) Rule 232, Table 232-1: over roads subject to truck traffic, 15.5 ft for communication
        cables, neutrals and guys, 16.0 ft for open supply conductors 0-750 V, 18.5 ft for 750 V-22 kV. Green Book 2018
        Section 5.2.2/6.2.2: 14 ft minimum vertical clearance over local and collector roads (+ allowance for resurfacing).
  Signs MUTCD 11th ed. Section 2A.16: post-mounted signs 12 ft from the edge of the travelled way (Guidance P03);
        at least 2 ft on conventional, low-volume rural roads where impractical (Option P09). Mounting height is
        Section 2A.15 (2A.18 in the 2009 edition); lateral offset was 2A.19 in the 2009 edition.
"""
import json
import math
from pathlib import Path

import numpy as np

from .corridor import ROAD_HALF_FT, Corridor, sight_lines

EYE_FT, OBJ_SSD_FT, OBJ_PSD_FT, OBJ_ISD_FT = 3.5, 2.0, 3.5, 3.5
LANE_FT = 5.0                 # lane centre: lanes are about 10 ft (edge lines at -9.9 / +10.1 ft, centre at 0)
PSD_MIN = {25: 450, 30: 500, 35: 550, 40: 600, 45: 700, 50: 800, 55: 900, 60: 1000, 65: 1100, 70: 1200}
T_GAP = {"left": 7.5, "right": 6.5, "crossing": 6.5}
NESC = {"communication cable, neutral or guy": 15.5, "open supply conductor 0-750 V": 16.0,
        "open supply conductor 750 V-22 kV": 18.5}
GB_VERT_FT = 14.0

# Passing direction of the "passing one way" stretches, read by eye on the forward photos (face 3, looking south =
# up-station) on 2026-11-27: the line nearest a driver's lane is dashed for the direction that may pass. SB = up-station
# (lane right of the centre line, West); NB = down-station. 'both' = the photo shows a single dashed line, so the
# model's "one way" label was wrong there. Photo stations read: 6432 6540 6594 6702 6811 6973 7080 | 7998 8304 |
# 8790 9006 9168 9276 9546 | 9708 9816 10032 | 10517 10571 | 11435 11651 | 12623 12839 | 16528 16743 16797 17013 17121
# 17229 | 18686 18740.
ONE_WAY = [(6375.0, 7138.0, "SB"), (7750.9, 8567.8, "NB"), (8776.8, 9700.0, "SB"), (9700.0, 10139.7, "both"),
           (10490.6, 10571.6, "both"), (11255.5, 11782.5, "NB"), (12432.5, 13000.5, "SB"), (16501.6, 17379.6, "SB"),
           (18656.5, 18755.5, "both")]


# ---- required distances --------------------------------------------------------------------------------------
def ssd_required(v_mph, grade=0.0, t=2.5, a=11.2):
    """Green Book 2018 Eq. 3-2 / 3-3 (grade as a decimal, + upgrade in the direction of travel), rounded up to 5 ft"""
    d = 1.47 * v_mph * t + v_mph ** 2 / (30 * (a / 32.2 + grade))
    return float(math.ceil(d / 5.0) * 5)


def isd_required(v_mph, move):
    return float(math.ceil(1.47 * v_mph * T_GAP[move] / 5.0) * 5)


def posted_speed(station, direction, zone=(15273.0, 17151.5)):
    """speed setting: 45 mph inside the posted Blaine zone, else the 55-mph statutory limit (625 ILCS 5/11-601(d-1)).
    Zone ends are the R2-1 signs in assets.json (152+73 facing SB, 171+52 facing NB); IDOT's SP_LIM agrees (45 mph
    from mile 1.95 to 2.33 of route 5-0009 = 151+55 to 171+87)."""
    a, b = zone
    return 45 if a <= station <= b else 55


# ---- sweeps ----------------------------------------------------------------------------------------------------
def sweep(cor: Corridor, stations, direction, eye_off, obj_off, obj_h, dmax, step=10.0, foliage=False, batch=20):
    """available sight distance at each observer station looking in `direction` (+1 up-station, -1 down-station).
    Returns arrays: available (ft, capped at dmax, NaN if the eye is not covered), kind, blocker xy, covered."""
    c = cor.centre
    s_lo, s_hi = c.st[0], c.st[-1]
    out_d = np.full(len(stations), np.nan)
    out_k = np.array([""] * len(stations), dtype=object)
    out_xy = np.full((len(stations), 2), np.nan)
    out_cov = np.ones(len(stations), bool)
    out_cap = np.zeros(len(stations), bool)
    D = np.arange(step, dmax + step / 2, step)
    for j, s in enumerate(stations):
        e_xy = c.xy_at([s], eye_off)[0]
        ez = cor.ground_at(e_xy[None], r=1)[0]
        if not np.isfinite(ez):
            continue
        ts = s + direction * D
        keep = (ts >= s_lo) & (ts <= s_hi)
        if not keep.any():
            continue
        ts = ts[keep]
        t_xy = c.xy_at(ts, obj_off)
        tz = cor.ground_at(t_xy, r=1)
        ok = np.isfinite(tz)
        if not ok.any():
            continue
        tgt = np.c_[t_xy[ok], tz[ok] + obj_h]
        dd = D[keep][ok]
        eye = np.r_[e_xy, ez + EYE_FT]
        cov_all, hit = True, None
        for b0 in range(0, len(tgt), batch):                 # nearest targets first; stop at the first hidden one
            blocked, kind, where, covered = sight_lines(cor, eye, tgt[b0:b0 + batch], foliage=foliage)
            if blocked.any():
                i = int(np.argmax(blocked))
                cov_all &= bool(covered[:i + 1].all())
                hit = (b0 + i, kind[i], where[i, :2])
                break
            cov_all &= bool(covered.all())
        if hit is not None:
            i, k, w = hit
            out_d[j] = dd[i - 1] if i > 0 else 0.0
            out_k[j], out_xy[j] = k, w
        else:
            out_d[j] = dd[-1]
            out_cap[j] = dd[-1] >= dmax - 1e-6
        out_cov[j] = cov_all
    return out_d, out_k, out_xy, out_cov, out_cap


def runs(mask, stations, min_len=1):
    """[(i0, i1)] index runs where mask is True"""
    out, i, n = [], 0, len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j + 1 < n and mask[j + 1]:
                j += 1
            if j - i + 1 >= min_len:
                out.append((i, j))
            i = j + 1
        else:
            i += 1
    return out


def grade_over(profile_st, profile_z, s, direction, dist):
    """average grade (decimal, + = upgrade for the direction of travel) from s over `dist` ft"""
    z0 = np.interp(s, profile_st, profile_z)
    z1 = np.interp(s + direction * dist, profile_st, profile_z)
    return (z1 - z0) / dist


# ---- passing zones from the paint --------------------------------------------------------------------------------
def painted_passing(markings, stations):
    """per station: allowed SB, allowed NB, label ('' = no centre line or type not confirmed)"""
    sb = np.full(len(stations), False)
    nb = np.full(len(stations), False)
    lab = np.array([""] * len(stations), dtype=object)
    cent = sorted([m for m in markings if m["type"].startswith("centre")], key=lambda m: m["ref"]["station_ft"])
    for m in cent:
        a, b = m["ref"]["station_ft"], m["ref"].get("station_end_ft", m["ref"]["station_ft"])
        w = (stations >= a) & (stations <= b)
        t = m["type"]
        if t == "centre_passing":
            sb[w], nb[w], lab[w] = True, True, "passing both ways"
        elif t == "centre_no_passing":
            sb[w], nb[w], lab[w] = False, False, "no passing"
        elif t == "centre_one_way_passing":
            lab[w] = "one way (direction not read)"
        elif t == "centre":
            lab[w] = np.where(lab[w] == "", "centre line, type not confirmed", lab[w])
    for a, b, d in ONE_WAY:
        w = (stations >= a) & (stations <= b) & np.isin(lab, ["one way (direction not read)", "passing both ways"])
        if d == "both":
            sb[w], nb[w], lab[w] = True, True, "passing both ways (photo: single dashed line)"
        else:
            sb[w], nb[w], lab[w] = d == "SB", d == "NB", f"passing {d} only (photo read)"
    return sb, nb, lab


# ---- overhead clearance ----------------------------------------------------------------------------------------
def overhead(cor: Corridor, min_h=6.0, half=10.0):
    """lowest above-ground points over the travelled way: per 1-ft cell, the lowest point (ft above the road) where
    nothing lies below it in the cell (so vehicles caught by the scanner, which reach down to the road, drop out).
    Returns rows (station, offset, height) of cells with lowest point >= min_h within |offset| <= half."""
    c = cor.centre
    iy, ix = np.nonzero(np.isfinite(cor.low_road) & (cor.low_road >= min_h))
    xy = np.c_[cor.x0 + ix + 0.5, cor.y0 + iy + 0.5]
    st, off = c.locate(xy)
    keep = np.abs(off) <= half
    return np.c_[st[keep], off[keep], cor.low_road[iy, ix][keep]]


def vehicles(cor: Corridor, half=10.0):
    """cells over the travelled way whose lowest above-ground point is under 2 ft: traffic or debris"""
    iy, ix = np.nonzero(np.isfinite(cor.low_road) & (cor.low_road < 2.0))
    xy = np.c_[cor.x0 + ix + 0.5, cor.y0 + iy + 0.5]
    st, off = cor.centre.locate(xy)
    keep = np.abs(off) <= half
    return np.c_[st[keep], off[keep]]


def load_json(p):
    return json.loads(Path(p).read_text())


# ---- intersections -----------------------------------------------------------------------------------------------
def cross_legs(idot_roads, centre, name, station, reach=300.0):
    """unit vectors (State Plane) from the crossing out along each leg of a cross street, from IDOT geometry within
    `reach` ft of Beaverton's centre line: [(side 'E'|'W', unit vector, skew deg from square)]"""
    from shapely.geometry import shape
    from ..lrs import to_spcs
    p0 = centre.xy_at([station])[0]
    legs = []
    for f in idot_roads["features"]:
        if name.upper() not in str(f["properties"].get("ROAD_NAME", "")).upper():
            continue
        g = shape(f["geometry"])
        lines = [g] if g.geom_type == "LineString" else list(g.geoms)
        for ln in lines:
            xy = np.array([to_spcs(x, y) for x, y, *_ in ln.coords])
            d = np.hypot(*(xy - p0).T)
            if d.min() > 30:
                continue
            far = xy[np.argmax(d)]
            # direction from the crossing to a point `reach` ft out along the leg
            dense = np.vstack([np.linspace(xy[i], xy[i + 1], max(2, int(np.hypot(*(xy[i + 1] - xy[i])) / 5)))
                               for i in range(len(xy) - 1)])
            dd = np.hypot(*(dense - p0).T)
            k = np.argmin(np.abs(dd - min(reach, dd.max())))
            u = dense[k] - p0
            u /= np.hypot(*u)
            _, off = centre.locate(dense[k][None])
            n = centre.n[np.argmin(np.abs(centre.st - station))]
            skew = float(np.degrees(np.arccos(min(1.0, abs(float(u @ n))))))
            legs.append(("W" if off[0] > 0 else "E", u, skew, float(np.hypot(*(far - p0)))))
    out = {}
    for side, u, skew, L in legs:                         # one leg per side (the longest piece)
        if side not in out or L > out[side][2]:
            out[side] = (u, skew, L)
    return [(s, v[0], v[1]) for s, v in sorted(out.items())]


def isd_case_b(cor: Corridor, station, side, u, v_major, edge_ft=10.0, setback=14.5, minor_lane=5.0, dmax=None,
               step=10.0, foliage=False):
    """Green Book Case B from a stop on the cross street: available sight distance along Beaverton to the left and
    right of a driver stopped `setback` ft back from Beaverton's travelled-way edge, 3.5-ft eye, 3.5-ft object at the
    centre of the lane the approaching vehicle uses. Returns dict per look direction."""
    c = cor.centre
    p0 = c.xy_at([station])[0]
    n = c.n[np.argmin(np.abs(c.st - station))]
    cosang = abs(float(u @ n))                           # distance along the leg to reach a given offset
    along = (edge_ft + setback) / max(cosang, 0.2)
    h = -u                                               # the stopped driver's heading, toward Beaverton
    right = np.array([h[1], -h[0]])
    e_xy = p0 + u * along + right * minor_lane
    ez = cor.ground_at(e_xy[None], r=1)[0]
    res = {"eye_xy": e_xy, "eye_station_offset": tuple(float(x[0]) for x in c.locate(e_xy[None]))}
    if not np.isfinite(ez):
        return res
    eye = np.r_[e_xy, ez + EYE_FT]
    # looking along Beaverton: for the driver on the E leg (heading W) left = up-station (south), approaching in the
    # NB lane (offset -5); right = down-station, SB lane (+5). Mirror for the W leg.
    dmax = dmax or 1.3 * isd_required(v_major, "left")
    looks = {"E": {"left": (+1, -LANE_FT), "right": (-1, +LANE_FT)}, "W": {"left": (-1, +LANE_FT), "right": (+1, -LANE_FT)}}[side]
    D = np.arange(step, dmax + step / 2, step)
    for look, (sgn, lane) in looks.items():
        ts = station + sgn * D
        t_xy = c.xy_at(ts, lane)
        tz = cor.ground_at(t_xy, r=1)
        ok = np.isfinite(tz)
        blocked, kind, where, covered = sight_lines(cor, eye, np.c_[t_xy[ok], tz[ok] + OBJ_ISD_FT], foliage=foliage, eye_skip=CAR_FT)
        dd = D[ok]
        if blocked.any():
            i = int(np.argmax(blocked))
            avail = float(dd[i - 1]) if i > 0 else 0.0
            bst, boff = c.locate(where[i, :2][None])
            blk = {"kind": str(kind[i]), "station": float(bst[0]), "offset": float(boff[0]), "z_line": float(where[i, 2])}
            # every blocking cell along the lines to the targets up to the requirement: the obstructions in the triangle
        else:
            avail, blk = float(dd[-1]) if len(dd) else 0.0, None
        res[look] = {"available": avail, "capped": blk is None, "blocker": blk, "covered": bool(covered.all()),
                     "lane_offset": lane, "direction": sgn}
    return res


def triangle_obstructions(cor: Corridor, eye_xy, station, sgn, lane, dist, h_lo=2.0, h_hi=6.0, foliage=False):
    """occupied cells inside the sight triangle (eye, the crossing at the target lane, the target at `dist`) whose
    above-ground points reach the band h_lo..h_hi ft above their ground (the band a 3.5-ft line crosses on level
    ground). Returns (station, offset, top height) of each occupied cell."""
    from matplotlib.path import Path as MPath
    c = cor.centre
    a = c.xy_at([station], lane)[0]
    b = c.xy_at([station + sgn * dist], lane)[0]
    tri = MPath([eye_xy, a, b])
    lo, hi = np.minimum.reduce([eye_xy, a, b]), np.maximum.reduce([eye_xy, a, b])
    xs = np.arange(np.floor(lo[0]), np.ceil(hi[0]) + 1) + 0.5
    ys = np.arange(np.floor(lo[1]), np.ceil(hi[1]) + 1) + 0.5
    X, Y = np.meshgrid(xs, ys)
    P = np.c_[X.ravel(), Y.ravel()]
    P = P[tri.contains_points(P)]
    iy, ix, inside = cor.idx(P)
    occ = cor.occ[iy, ix]
    band = np.uint32(sum(1 << k for k in range(int(h_lo), int(h_hi))))
    hit = inside & ((occ & band) > 0) if not foliage else inside & (occ > 0)
    P, occ = P[hit], occ[hit]
    st, off = c.locate(P) if len(P) else (np.zeros(0), np.zeros(0))
    top = np.array([int(np.floor(np.log2(float(o)))) + 1 for o in occ]) if len(occ) else np.zeros(0)
    return np.c_[st, off, top]


# ---- the dataset ---------------------------------------------------------------------------------------------------
GB = "AASHTO Green Book, 7th ed. (2018)"
MUTCD = "MUTCD 11th ed. (Dec 2023)"
SPEEDS = (45, 55)
STEP = 10.0
PAVE_PAST_PAINT_FT = 0.45     # asphalt past the edge line, measured with the paint as a ruler (verify/edge_ruler_check.out)
PSD_MARGIN_FT = 50.0
CAR_FT = 8.0                  # a stopped driver's eye to the front corner of their own car: not tested for obstruction
MIN_OVERHANG_PTS = 30         # fewer points: a bird or a stray return (209+83, 25 points, nothing in the photo)
LEAF_OFF = "leaf-off (as surveyed, March 2023)"
FOLIAGE = "full-foliage bound"


def _m(v, unit, method, k=0):
    return {"value": None if v is None or not np.isfinite(v) else round(float(v), k), "unit": unit, "method": method}


def _sta(x):
    """station as engineers write it: 15690 -> 156+90"""
    f = int(round(float(x)))
    return f"{f // 100}+{f % 100:02d}"


def speed_zone(lrs_geojson, road_rec, signs):
    """posted 45-mph zone in stations: IDOT SP_LIM (route mileage -> stations through road.json agency ties),
    snapped to the R2-1 signs within 300 ft. Returns (from, to, note)."""
    zone, note = None, ""
    if lrs_geojson:
        segs = {s["key"]: s for s in road_rec.get("agency_segments", [])}
        for f in lrs_geojson["features"]:
            p = f["properties"]
            if str(p.get("SP_LIM", "0")).strip() not in ("45",):
                continue
            key = f"{p['KEY_RT_TYP']}-{p['KEY_RT_NBR']}"
            if key not in segs:
                continue
            t = np.array(segs[key]["ties"], float)
            a, b = np.interp([p["BEG_STA"], p["END_STA"]], t[:, 1], t[:, 0])
            zone = (min(a, b), max(a, b)) if zone is None else (min(zone[0], a, b), max(zone[1], a, b))
        if zone:
            note = f"IDOT SP_LIM 45 from {zone[0]:.0f} to {zone[1]:.0f}"
    r2 = sorted(s["ref"]["station_ft"] for s in signs if (s.get("subclass") or "") == "R2-1")
    if zone and r2:
        a = min(r2, key=lambda x: abs(x - zone[0]))
        b = min(r2, key=lambda x: abs(x - zone[1]))
        if abs(a - zone[0]) < 300 and abs(b - zone[1]) < 300:
            note += f"; R2-1 signs at {a:.0f} (facing SB) and {b:.0f} (facing NB) used as the ends"
            zone = (a, b)
    return zone, note


def _what(assets_xy, where_st, where_off, kind):
    if kind == "ground":
        return "the ground (crest or bank)"
    best, dmin = None, 6.0
    for st, off, label in assets_xy:
        d = math.hypot(st - where_st, off - where_off)
        if d < dmin:
            best, dmin = label, d
    return best or "unidentified above-ground object (vegetation likely)"


def _linear(q, ratio=30.0):
    """a thin straight run in plan (a wire, also crossing at a skew): first principal axis dominates"""
    xy = q[:, :2] - q[:, :2].mean(0)
    ev = np.sort(np.linalg.eigvalsh(np.cov(xy.T)))
    return ev[1] > ratio * max(ev[0], 1e-6)


def overhead_clusters(road_pts, half=10.0, h_lo=6.0, h_hi=31.0):
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    P = road_pts[(np.abs(road_pts[:, 1]) <= half) & (road_pts[:, 2] >= h_lo) & (road_pts[:, 2] < h_hi)]
    low = road_pts[(np.abs(road_pts[:, 1]) <= half + 1) & (road_pts[:, 2] >= 1.0) & (road_pts[:, 2] < h_lo)]
    if len(P) == 0:
        return []
    tree = cKDTree(P[:, :3])
    pairs = tree.query_pairs(1.5, output_type="ndarray")
    from scipy.sparse import coo_matrix
    g = coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(P), len(P)))
    n, lab = connected_components(g, directed=False)
    ltree = cKDTree(low[:, :2]) if len(low) else None
    out = []
    for k in range(n):
        q = P[lab == k]
        if len(q) < 5:
            continue
        hs = np.sort(q[:, 2])
        h_min = float(hs[min(2, len(hs) - 1)])                 # third-lowest point: one stray return does not set it
        lo_q = q[q[:, 2] <= h_min + 1.0]
        below = 0
        if ltree is not None:
            below = sum(len(x) for x in ltree.query_ball_point(lo_q[:, :2], 2.0))
        s_span, o_span = np.ptp(q[:, 0]), np.ptp(q[:, 1])
        h_sd = float(np.std(q[:, 2]))
        if below >= 20 and h_min < 14:
            cls = "vehicle (points reach down to the road)"
        elif _linear(q) and h_sd <= 1.0 and np.hypot(s_span, o_span) >= 12:
            cls = "wire"
        else:
            cls = "vegetation or other overhang"
        i = int(np.argmin(q[:, 2]))
        out.append({"station": float(np.median(lo_q[:, 0])), "station_from": float(q[:, 0].min()), "station_to": float(q[:, 0].max()),
                    "offset": float(np.median(lo_q[:, 1])), "offset_span": float(o_span), "h_min": h_min, "n": int(len(q)), "cls": cls})
    return out


def run(cor, road, road_rec, profile, markings, assets, idot_roads, lrs, out, county, road_id, log=print,
        captured_on=None, processed_on=None):
    from ..store import provenance, write_dataset
    recs, notes = [], []
    c = cor.centre
    ps = np.array([p["station_ft"] for p in profile])
    pz = np.array([p["crown_z_ft"] for p in profile])
    signs = [a for a in assets if a["class"] == "sign" and a["quality"].get("review") != "rejected"]
    point_assets = [a for a in assets if a["quality"].get("review") != "rejected" and a["class"] not in ("driveway", "turnout")]
    assets_xy = [(a["ref"]["station_ft"], a["ref"].get("offset_ft", 0.0), f"{a['class'].replace('_', ' ')} {a.get('subclass') or a.get('label') or ''} ({a['id'].split('-')[-1]})".strip())
                 for a in point_assets]
    cor.mark_nofill(np.array([c.xy_at([a["ref"]["station_ft"]], a["ref"].get("offset_ft", 0.0))[0] for a in point_assets]))
    zone, znote = speed_zone(lrs, road_rec, signs)
    notes.append("speed: 55 mph statutory (625 ILCS 5/11-601(d-1)) except the posted 45-mph zone " + (f"{zone[0]:.0f}-{zone[1]:.0f} ({znote})" if zone else "(none found)"))
    spd = (lambda s, d: 45 if zone and zone[0] <= s <= zone[1] else 55)
    st = np.arange(30.0, c.st[-1] - 5, STEP)
    end = c.st[-1]
    stops = {"SB": [s["ref"]["station_ft"] for s in signs if s.get("subclass") == "R1-1" and s["ref"]["offset_ft"] > 0],
             "NB": [s["ref"]["station_ft"] for s in signs if s.get("subclass") == "R1-1" and s["ref"]["offset_ft"] < 0]}
    cross = {x["name"]: x["station_ft"] for x in road_rec.get("cross_streets", [])}

    # ---- stopping sight distance ----
    ssd = {}
    for dname, sgn in (("SB", +1), ("NB", -1)):
        lane = LANE_FT * sgn
        for setting, fol in ((LEAF_OFF, False), (FOLIAGE, True)):
            ssd[(dname, setting)] = sweep(cor, st, sgn, lane, lane, OBJ_SSD_FT, 800.0, STEP, foliage=fol)
        d, k, wxy, cov, cap = ssd[(dname, LEAF_OFF)]
        recs.append({"id": f"{road_id}:ssd-series-{dname.lower()}", "kind": "ssd_series", "ref": road.ref(st[0], station_end_ft=round(st[-1], 1)),
                     "direction": dname, "setting": LEAF_OFF,
                     "series": {"start_ft": float(st[0]), "step_ft": STEP, "values": [None if not np.isfinite(x) else float(x) for x in d], "capped_at_ft": 800.0},
                     "verdict": "info", "standard": f"{GB} Section 3.2.6: eye 3.50 ft, object 2.00 ft, same lane",
                     "finding": f"Available stopping sight distance {dname}, every {STEP:.0f} ft, from 3D sight lines over the LiDAR ground and above-ground points; 800 = at least 800 ft.",
                     "quality": {"review": "unreviewed", "flags": ["leaf-off"]}})
        req = {}
        for V in SPEEDS + ("set",):
            rq = []
            for s in st:
                v = spd(s, dname) if V == "set" else V
                G = grade_over(ps, pz, s, sgn, ssd_required(v))
                rq.append(ssd_required(v, G))
            req[V] = np.array(rq)
        road_end = (k == "") & ~cap                                   # sight runs out because the road ends
        short = np.isfinite(d) & (d < req["set"]) & ~road_end
        for a, b in runs(short, st):
            j = a + int(np.nanargmin(d[a:b + 1]))
            s0, s1 = st[a], st[b]
            wst, woff = c.locate(wxy[j][None])
            what = _what(assets_xy, wst[0], woff[0], k[j])
            v = spd(st[j], dname)
            stop_ahead = [x for x in stops[dname] if 0 < (x - st[j]) * sgn < 700]
            fd, fk, *_ = ssd[(dname, FOLIAGE)]
            short45 = bool((d[a:b + 1] < req[45][a:b + 1]).any())
            G = grade_over(ps, pz, st[j], sgn, ssd_required(v))
            finding = (f"{dname} {_sta(s0)} to {_sta(s1)}: a 2-ft object in the lane is hidden by {what} at {_sta(wst[0])} "
                       f"({woff[0]:+.0f} ft); shortest available {d[j]:.0f} ft against {req['set'][j]:.0f} ft required at {v} mph "
                       f"(grade {G * 100:+.1f} %). At 45 mph ({req[45][j]:.0f} ft required): {'also short' if short45 else 'meets'}. "
                       + (f"A stop sign for {dname} traffic stands at {_sta(stop_ahead[0])}, so traffic here is slowing to stop." if stop_ahead else "")
                       + (" The full-foliage bound gives the same distance: vegetation cannot shorten this one." if abs(np.nanmin(fd[a:b + 1]) - d[j]) < 15 else
                          f" Full-foliage bound: {np.nanmin(fd[a:b + 1]):.0f} ft."))
            recs.append({"id": f"{road_id}:ssd-{dname.lower()}-{int(s0):05d}", "kind": "ssd_short",
                         "ref": road.ref(s0, station_end_ft=round(s1, 1)), "direction": dname, "speed_mph": v, "setting": LEAF_OFF,
                         "measures": {"available_ft": _m(d[j], "ft", "shortest available SSD in the stretch, 3D sight line over the LiDAR"),
                                      "grade_pct": _m(G * 100, "pct", "average grade over the required distance, + = upgrade for this direction", 1),
                                      "length_ft": _m(s1 - s0 + STEP, "ft", "stretch length (10-ft steps)")},
                         "required": {"ssd_45": req[45][j], "ssd_55": req[55][j], "ssd_setting": req["set"][j]},
                         "verdict": "short", "standard": f"{GB} Section 3.2.2 Eq. 3-2/3-3 and Table 3-1/3-2; eye 3.50 ft, object 2.00 ft",
                         "blocker": {"kind": str(k[j]), "ref": road.ref(wst[0], woff[0]), "height_ft": None, "what": what},
                         "finding": finding,
                         "quality": {"review": "unreviewed", "flags": ["leaf-off"] + (["stop-approach"] if stop_ahead else [])}})
    # ---- passing sight distance ----
    sbp, nbp, lab = painted_passing(markings, st)
    psd = {}
    for dname, sgn, allowed in (("SB", +1, sbp), ("NB", -1, nbp)):
        d, k, wxy, cov, cap = psd[dname] = sweep(cor, st, sgn, 0.0, 0.0, OBJ_PSD_FT, 1300.0, STEP)
        recs.append({"id": f"{road_id}:psd-series-{dname.lower()}", "kind": "psd_series", "ref": road.ref(st[0], station_end_ft=round(st[-1], 1)),
                     "direction": dname, "setting": LEAF_OFF,
                     "series": {"start_ft": float(st[0]), "step_ft": STEP, "values": [None if not np.isfinite(x) else float(x) for x in d], "capped_at_ft": 1300.0},
                     "verdict": "info", "standard": f"{MUTCD} Section 3B.03 P05: two points 3.5 ft above the pavement, along the centre line",
                     "finding": f"Available passing sight distance {dname}, every {STEP:.0f} ft; 1300 = at least 1300 ft.",
                     "quality": {"review": "unreviewed", "flags": ["leaf-off"]}})
        need = np.array([PSD_MIN[spd(s, dname)] for s in st])
        road_end = (k == "") & ~cap
        warranted = np.isfinite(d) & (d < need) & ~road_end
        # MUTCD 3B.03 P07 (Guidance): zones less than 400 ft apart should be connected
        w2 = warranted.copy()
        rr = runs(warranted, st)
        for (a0, b0), (a1, b1) in zip(rr, rr[1:]):
            if st[a1] - st[b0] < 400:
                w2[b0:a1] = True
        painted = (lab != "") & (np.char.find(lab.astype(str), "not confirmed") < 0) & (np.char.find(lab.astype(str), "not read") < 0)
        ample = np.isfinite(d) & (d >= need + PSD_MARGIN_FT)
        for kind_, mask, verdict in (("passing painted where the sight distance is short", painted & allowed & warranted, "short"),
                                     ("no-passing painted where the sight distance would allow passing", painted & ~allowed & ~w2 & ample, "disagrees")):
            for a, b in runs(mask, st):
                L = st[b] - st[a] + STEP
                if L < (60 if verdict == "short" else 100):          # zone ends: paint labels are per 25 ft, steps 10 ft
                    continue
                j = a + int(np.nanargmin(d[a:b + 1]))
                near = [n for n, x in cross.items() if abs(x - (st[a] + st[b]) / 2) < 500 + L / 2 and n != "State Line Rd"]
                v = spd(st[j], dname)
                if verdict == "short":
                    wst, woff = c.locate(wxy[j][None])
                    what = _what(assets_xy, wst[0], woff[0], k[j])
                    fnd = (f"{dname} may pass ({lab[j]}) from {_sta(st[a])} to {_sta(st[b])} ({st[b] - st[a]:.0f} ft), but the passing sight distance falls to "
                           f"{d[j]:.0f} ft, under the {need[j]} ft MUTCD minimum for {v} mph: hidden by {what} at {_sta(wst[0])}. "
                           "The no-passing zone should start earlier (MUTCD 3B.03 P04, P06)."
                           + (" Marginal: within the 10-ft step and the 25-ft paint-label bins of meeting it." if need[j] - d[j] <= 50 and L <= 100 else ""))
                    blk = {"kind": str(k[j]), "ref": road.ref(wst[0], woff[0]), "height_ft": None, "what": what}
                else:
                    fnd = (f"No passing for {dname} from {_sta(st[a])} to {_sta(st[b])} ({st[b] - st[a]:.0f} ft) although the passing sight distance is at least "
                           f"{np.nanmin(d[a:b + 1]):.0f} ft (minimum {need[j]} ft at {v} mph, flagged only with {PSD_MARGIN_FT:.0f} ft to spare), "
                           "also after joining zones under 400 ft apart (3B.03 P07). "
                           + (f"At 55 mph ({PSD_MIN[55]} ft) it would be short, so it is right if the 45-mph limit is not obeyed. " if v == 45 and np.nanmin(d[a:b + 1]) < PSD_MIN[55] else "")
                           + (f"Near {', '.join(near)}: an engineering study may keep no passing there for the crossing (3B.03 P03)." if near else
                              "Sight distance alone does not require it; passing could be allowed here if nothing else does (driveways, crash history)."))
                    blk = None
                recs.append({"id": f"{road_id}:pz-{dname.lower()}-{int(st[a]):05d}-{verdict}", "kind": "passing_zone",
                             "ref": road.ref(st[a], station_end_ft=round(st[b], 1)), "direction": dname, "speed_mph": v, "setting": LEAF_OFF,
                             "measures": {"psd_min_ft": _m(np.nanmin(d[a:b + 1]), "ft", "shortest available PSD in the stretch (capped at 1300)"),
                                          "length_ft": _m(L, "ft", "stretch length (10-ft steps)")},
                             "required": {"psd_45": PSD_MIN[45], "psd_55": PSD_MIN[55], "psd_setting": float(need[j])},
                             "verdict": verdict, "standard": f"{MUTCD} Section 3B.03 P04-P07, Table 3B-1", "blocker": blk, "finding": fnd,
                             "quality": {"review": "unreviewed", "flags": ["leaf-off", "zone-type-from-photo-label"] + (["near-intersection"] if near else [])}})
    # ---- intersections ----
    stop_on_beaverton = {n: x for n, x in cross.items() if any(abs(s - x) < 120 for ss in stops.values() for s in ss)}
    for name, x in cross.items():
        if name == "State Line Rd":
            continue
        v = spd(x, "SB")
        legs = cross_legs(idot_roads, c, name.replace(" Rd", ""), x)
        if name in stop_on_beaverton:
            recs.append(_isd_major_cross(cor, road, road_id, name, x, legs, stops, assets_xy))
            continue
        for side, u, skew in legs:
            for setting, fol in ((LEAF_OFF, False), (FOLIAGE, True)):
                res = isd_case_b(cor, x, side, u, v, foliage=fol)
                for look in ("left", "right"):
                    if look not in res:
                        continue
                    r = res[look]
                    req = {f"isd_{V}": isd_required(V, "left") for V in SPEEDS}
                    need = isd_required(v, "left")
                    ok = r["available"] >= need
                    blk = r["blocker"]
                    what = _what(assets_xy, blk["station"], blk["offset"], blk["kind"]) if blk else None
                    obs = triangle_obstructions(cor, res["eye_xy"], x, r["direction"], r["lane_offset"], need, foliage=fol)
                    from_ = "south" if (r["direction"] > 0) else "north"
                    fnd = (("Pessimistic bound, not a prediction: every tree and shrub 6 ft or taller treated as solid down to the ground. " if fol else "")
                           + f"{name} {side} leg, stopped driver looking {look} (traffic from the {from_}, {'NB' if r['direction'] > 0 else 'SB'} lane), {setting}: "
                           f"{'clear to at least' if r['capped'] else 'clear to'} {r['available']:.0f} ft along Beaverton Rd against {need:.0f} ft "
                           f"(Case B1 left turn, 7.5 s at {v} mph; right turn and crossing need {isd_required(v, 'right'):.0f} ft). "
                           + (f"Sight cut by {what} at {_sta(blk['station'])} ({blk['offset']:+.0f} ft). " if blk and not ok else "")
                           + (f"{len(obs)} occupied 1-ft cells reach 2-6 ft high inside the triangle." if len(obs) else "Nothing 2-6 ft high inside the triangle.")
                           + f" Skew {skew:.0f} deg; the whole triangle lies within the LiDAR corridor.")
                    recs.append({"id": f"{road_id}:isd-{name.split()[0].lower()}-{side.lower()}-{look}-{'leafoff' if not fol else 'foliage'}",
                                 "kind": "intersection", "ref": road.ref(x, round(res['eye_station_offset'][1], 2)), "direction": "NB" if r["direction"] > 0 else "SB",
                                 "speed_mph": v, "setting": setting,
                                 "measures": {"available_ft": _m(r["available"], "ft", "farthest target on Beaverton Rd (lane centre, 3.5 ft) visible from the 3.5-ft eye, 10-ft steps; capped at 1.3 x required"),
                                              "obstruction_cells": _m(len(obs), "count", "1-ft cells inside the triangle (to the required distance) with above-ground points 2-6 ft above their ground")},
                                 "required": {**req, "isd_setting": need, f"isd_right_or_crossing_{v}": isd_required(v, "right")},
                                 "verdict": ("meets" if ok else "short") if not fol else ("meets" if ok else "info"),
                                 "standard": f"{GB} Section 9.5.3.2 Case B1 (Table 9-6/9-7: 7.5 s), B2/B3 (6.5 s); decision point 14.5 ft from the edge of the travelled way; eye and object 3.50 ft",
                                 "blocker": ({"kind": blk["kind"], "ref": road.ref(blk["station"], blk["offset"]), "height_ft": None, "what": what} if blk else None),
                                 "finding": fnd,
                                 "quality": {"review": "unreviewed", "flags": (["leaf-off"] if not fol else ["foliage-bound"]) + ["stop-control-assumed-on-cross-street"]}})
    # ---- overhead clearance ----
    cl = overhead_clusters(cor.road_pts)
    real = [q for q in cl if not q["cls"].startswith("vehicle")]
    for q in sorted(real, key=lambda q: q["h_min"]):
        if q["cls"] != "wire" and (q["h_min"] >= GB_VERT_FT + 1.0 or q["n"] < MIN_OVERHANG_PTS):
            continue
        if q["cls"] == "wire":
            std, lim = "NESC (ANSI C2-2023) Rule 232, Table 232-1, roads subject to truck traffic", NESC["communication cable, neutral or guy"]
            ok = q["h_min"] >= NESC["open supply conductor 750 V-22 kV"]
            verdict = "meets" if ok else ("short" if q["h_min"] < lim else "info")
            fnd = (f"Wire over the road at {_sta(q['station'])}, lowest {q['h_min']:.1f} ft above the road (spans {q['offset_span']:.0f} ft across). "
                   + ("Clears every NESC Table 232-1 value for roads (15.5 ft communication / 16.0 ft open supply 0-750 V / 18.5 ft 750 V-22 kV)." if ok else
                      "Under 15.5 ft: below the NESC minimum for any wire over a road." if q["h_min"] < lim else
                      "Meets 15.5 ft (communication, neutral, guy) but not 18.5 ft: depends on what the wire carries; the utility can say."))
        else:
            std, lim = f"{GB} Sections 5.2.2/6.2.2: 14 ft minimum vertical clearance over local and collector roads (structures; used as the reference for overhang)", GB_VERT_FT
            verdict = "meets" if q["h_min"] >= lim else "short"
            fnd = (f"{'Branches or other overhang' if q['offset_span'] < 15 else 'Overhang across the road'} at {_sta(q['station_from'])} to {_sta(q['station_to'])}, "
                   f"{q['offset']:+.0f} ft from the centre line, lowest {q['h_min']:.1f} ft above the road. "
                   + ("Under the 14-ft reference: a trimming item." if verdict == "short" else "Above the 14-ft reference.")
                   + " Leaf-off: in leaf, branches hang lower.")
        recs.append({"id": f"{road_id}:overhead-{int(q['station']):05d}-{int(abs(q['offset']) * 10):03d}", "kind": "overhead",
                     "ref": road.ref(q["station"], q["offset"]), "direction": "both", "setting": LEAF_OFF,
                     "measures": {"clearance_ft": _m(q["h_min"], "ft", "third-lowest LiDAR point of the object above the LiDAR road surface below it", 1),
                                  "points": _m(q["n"], "count", "above-ground points in the object (0.35-ft voxels) over the travelled way")},
                     "required": {"clearance_ft": lim},
                     "verdict": verdict, "standard": std, "finding": fnd, "quality": {"review": "unreviewed", "flags": ["leaf-off", q["cls"].split()[0]]}})
    n_veh = sum(1 for q in cl if q["cls"].startswith("vehicle"))
    n_few = sum(1 for q in real if q["cls"] != "wire" and q["n"] < MIN_OVERHANG_PTS and q["h_min"] < GB_VERT_FT + 1)
    notes.append(f"overhead: {len(cl)} objects over the travelled way 6-31 ft; {n_veh} vehicles (points reach the road) and "
                 f"{n_few} objects of under {MIN_OVERHANG_PTS} points (stray returns) left out")
    # ---- signs: lateral offset ----
    for a in signs:
        sub = a.get("subclass") or ""
        lbl = a.get("label") or ""
        if sub.endswith("P"):
            sc = "plaque"
        elif "E911" in lbl or "address" in lbl:
            sc = "address"
        elif sub[:1] in ("R", "W", "D", "M") or "community name" in lbl:
            sc = "traffic"
        else:
            sc = "private"
        oe = (a.get("dims") or {}).get("offset_from_edge_ft", {}).get("value")
        flags = []
        if oe is None:
            verdict, val, fnd = "not-checked", None, f"{lbl} at {_sta(a['ref']['station_ft'])}: no pavement edge found near it, so no offset."
        else:
            val = oe + PAVE_PAST_PAINT_FT
            if sc in ("traffic", "plaque"):
                verdict = "meets" if val >= 12 else "short"
                fnd = (f"{lbl} at {_sta(a['ref']['station_ft'])} ({'RT' if a['ref']['offset_ft'] > 0 else 'LT'}): {oe:.1f} ft from the pavement edge, about {val:.1f} ft from the "
                       "edge of the travelled way (edge line). "
                       + ("Meets the 12-ft guidance." if val >= 12 else
                          "Under the 12-ft guidance (2A.16 P03); allowed down to 2 ft on a low-volume rural road where terrain or vegetation make 12 ft impractical (P09)." if val >= 2 else
                          "Under even the 2-ft minimum of 2A.16 P09."))
                if sc == "plaque":
                    fnd += " A plaque shares its primary sign's post."
            else:
                verdict = "info"
                fnd = (f"{lbl} at {_sta(a['ref']['station_ft'])}: {oe:.1f} ft from the pavement edge. Not a traffic sign, so MUTCD 2A.16 does not govern it; "
                       + ("it stands close to the road: a roadside obstacle for the county to note (clear zone)." if val < 6 else "noted for completeness."))
        if "near-driveway-or-crossing" in a["quality"].get("flags", []):
            flags.append("near-driveway-or-crossing")
        recs.append({"id": f"{road_id}:sign-offset-{a['id'].split('-')[-1]}", "kind": "sign_offset", "ref": a["ref"], "direction": "both",
                     "sign_class": sc,
                     "measures": {"offset_from_travelled_way_ft": _m(val, "ft", f"assets.json offset_from_edge_ft (from the pavement edge) + {PAVE_PAST_PAINT_FT} ft of asphalt past the edge line (docs/roadside_check.md)", 1)},
                     "required": {"offset_guidance_ft": 12.0, "offset_minimum_ft": 2.0},
                     "verdict": verdict, "standard": f"{MUTCD} Section 2A.16 P03 (12 ft, Guidance), P09 (2 ft, Option); 2A.19 in the 2009 edition",
                     "finding": fnd, "quality": {"review": "unreviewed", "flags": flags}})
    prov = provenance("measurement", "roads/<id>/web point tiles (leaf-off LiDAR, March 2023); profile.json; markings.json; assets.json; IDOT roadway inventory",
                      method="3D sight lines over the LiDAR ground and above-ground points (aria.adapters.sight); heights NAVD88 via the along-road tie",
                      crs="EPSG:3435", captured_on=captured_on, processed_on=processed_on)
    validation = [{"metric": "line-of-sight code vs AASHTO crest-curve formula, worst error on 6 synthetic crests", "value": 0.006,
                   "scope": "sight lines", "reference": "pipeline/verify/sight_check.out section 3: shortest sight distance on synthetic crests "
                                                        "against Green Book Eq. 3-41/3-42, worst 0.6 %; pipeline/tests/test_sight.py holds it within 2 % + 3 ft"}]
    path = write_dataset(out, county, road_id, "sight", prov, recs, validation=validation)
    return path, recs, notes, {"ssd": ssd, "psd": psd, "st": st, "painted": (sbp, nbp, lab), "zone": zone}


def _isd_major_cross(cor, road, road_id, name, x, legs, stops, assets_xy):
    """Beaverton Rd stops here: the triangle runs along the cross street, mostly outside the +-60-ft LiDAR corridor.
    Report how far along each leg the view is clear before the lines leave the corridor."""
    c = cor.centre
    parts, best = [], 0.0
    for side, u, skew in legs:
        reach = []
        for dname, sgn in (("SB", +1), ("NB", -1)):
            # Beaverton driver stopped 14.5 ft back from the cross street's edge (cross street ~10 ft half-width)
            s_eye = x - sgn * (10 + 14.5) / max(math.cos(math.radians(skew)), 0.3)
            e_xy = c.xy_at([s_eye], sgn * LANE_FT)[0]
            ez = cor.ground_at(e_xy[None], r=1)[0]
            p0 = c.xy_at([x])[0]
            D = np.arange(10, 650, 10.0)
            tg = p0 + u[None, :] * D[:, None]
            tz = cor.ground_at(tg, r=1)
            ok = np.isfinite(tz)
            if not np.isfinite(ez) or not ok.any():
                reach.append((dname, 0.0))
                continue
            b, k, w, cov = sight_lines(cor, np.r_[e_xy, ez + EYE_FT], np.c_[tg[ok], tz[ok] + OBJ_ISD_FT])
            good = (~b) & cov
            n = int(np.argmin(good)) if not good.all() else len(good)
            reach.append((dname, float(D[ok][n - 1]) if n > 0 else 0.0))
        parts.append(f"{side} leg (skew {skew:.0f} deg): clear and covered to {', '.join(f'{d} driver {r:.0f} ft' for d, r in reach)}")
        best = max([best] + [r for _, r in reach])
    need = isd_required(55, "left")
    return {"id": f"{road_id}:isd-{name.split()[0].lower()}", "kind": "intersection", "ref": road.ref(x), "direction": "both", "speed_mph": 55,
            "setting": LEAF_OFF,
            "measures": {"covered_reach_ft": _m(best, "ft", "farthest target along the cross street seen from either Beaverton approach before the line leaves the LiDAR corridor")},
            "required": {"isd_45": isd_required(45, "left"), "isd_55": need},
            "verdict": "not-checked", "standard": f"{GB} Section 9.5.3.2 Case B, with Beaverton Rd as the stopped (minor) road",
            "blocker": None,
            "finding": (f"Beaverton Rd stops at {name} (R1-1 on both approaches; W4-4P CROSS TRAFFIC DOES NOT STOP), so the triangle legs run "
                        f"{need:.0f} ft (55 mph, unposted) along {name}, which the +-60-ft LiDAR corridor does not cover. "
                        + "; ".join(parts) + ". The rest needs the cross street surveyed, a field check, or bare-earth 3DEP for terrain only."),
            "quality": {"review": "unreviewed", "flags": ["outside-lidar-corridor", "leaf-off"]}}
