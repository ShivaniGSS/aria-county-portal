"""Pavement edge, edge step, ground beside the edge, ditch and foreslope from the 25-ft LiDAR cross-sections.

Used by lidar_surface.sections(). Checked in pipeline/verify/roadside_fix_check.py (docs/roadside_check.md, "Fixes
applied"). Offsets here are from the section's centre line (photo-mask centre), positive outward on each side.

Pavement edge = the LiDAR edge-line paint + 0.45 ft, the same at every edge.
  - The paint (lidar_lane_paint.geojson, kind "edge line") comes from the same point cloud as the ground, so it puts
    the edge in the ground's own frame.
  - 0.45 ft is the asphalt past the paint centre measured with the painted line as a ruler in 2048-px photos
    (verify/edge_ruler_check.py, 44 edges, repeatability 0.05 ft; median 0.46 ft). Against that ruler, paint + 0.45 ft
    has bias -0.01 ft and median absolute error 0.17 ft (0.18 leave-one-out), 84% within 0.25 ft. No per-edge method
    (photo masks, LiDAR trace, brightness) followed the ruler edge by edge, so one constant is used.
  - Where there is no LiDAR paint: the photo-mask edge moved by the local photo-to-LiDAR offset (flagged
    edge-no-paint).
The step's uncertainty is how far it moves when the edge moves 0.17 ft (the ruler error) either way.

Backslope, recoverable width, the RDG clear zone and the fixed objects inside it: see backslope_at, recoverable_at,
clear_zone and roadside_fields below.

Edge step = a line fitted to the pavement 0.5-3 ft inside the edge and one to the ground 0.5-2.5 ft outside; their
vertical gap at the edge. Edge fall = the slope of that outside line, % falling away from the road.
Ditch = the lowest ground more than 2 ft beyond the edge in the section, unless the ground is still falling where the
LiDAR ends (lowest point within 1.5 ft of the section's end); depth = ground height at the edge minus that low point
(the definition checked against USGS 3DEP, r 0.99). Foreslope = run over rise from the edge to the ditch bottom
(Roadside Design Guide), only where the ditch is at least 0.3 ft deep.
"""
import json

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from ..lrs import to_spcs

PAST_PAINT = 0.45           # asphalt past the edge-line paint centre: photo ruler check, 44 edges (verify/edge_ruler_check.out)
CHECKS = [                  # independent checks of the new section fields (verify/terrain_sections_check.out)
    {"metric": "backslope height, LiDAR minus USGS 3DEP 1-m DEM, median ft", "value": 0.13, "scope": "backslope_height_ft",
     "reference": "34 sides at the 3DEP check sections (verify/roadside_3dep.csv), the DEM's own ditch and back slope: IQR -0.07 to "
                  "+0.34 ft, 79% within 0.5 ft, r 0.51. Steepness cannot be checked this way: the DEM's 1-m cells flatten a 5-10 ft "
                  "slope (median 1V:16H in the DEM against 1V:8H in the LiDAR; same class at 68%)"},
    {"metric": "recoverable width, LiDAR minus the same rule on the 3DEP section, median ft", "value": -1.7, "scope": "recoverable_width_ft",
     "reference": "40 sides where it ends at a ditch or a steep foreslope; IQR -5.0 to +2.3 ft (the DEM puts ditch bottoms further out)"},
    {"metric": "LiDAR trunk candidates that are real fixed objects in the photos, share", "value": 0.56, "scope": "fixed_objects (source LiDAR)",
     "reference": "18 trees inside clear zones, each marked in the nearest photo: 9 trees, 1 utility pole missing from assets.json, "
                  "2 unclear, 6 not fixed objects (shrubs, a marker post). Poles 5 of 5 and signs 5 of 5 present (2 'signs' are "
                  "mailboxes). verify/terrain_objects_photo.csv"},
]
EDGE_MAE = 0.17             # ... paint + 0.45 ft against the ruler: bias -0.01 ft, median abs error 0.17 ft, 84% within 0.25 ft
WIN = 21                    # sections in the running median of the photo asphalt width and registration offset
PAINT_HALF = 2.0            # ft of chain either side of the section for the paint offset
IN0, IN1, OUT0, OUT1 = 0.5, 3.0, 0.5, 2.5
DITCH_FROM, DITCH_END, FORE_MIN = 2.0, 1.5, 0.3
DITCH_LOCAL_HALF, DITCH_LOCAL_MIN, DITCH_RISE, DITCH_BACK, DITCH_TOE = 2.0, 0.5, 0.3, 12.0, 0.10
PAINT_OUTLIER = 1.0         # edge-line paint more than this from the running median of its neighbours is another line
PAINT_INTERP_FT = 150.0     # no paint here (a junction): Beaverton's edge line interpolated from painted sections this close


def _project(features, fr):
    """lon/lat line strings -> DataFrame chain (nearest path row), off (from the path, + right)."""
    tree = cKDTree(fr.P)
    out = []
    for f in features:
        c = np.asarray(f["geometry"]["coordinates"])[:, :2]
        xy = np.c_[to_spcs(c[:, 0], c[:, 1])]
        _, k = tree.query(xy)
        out.append(pd.DataFrame(dict(chain=k, off=np.einsum("ij,ij->i", xy - fr.P[k], fr.N[k]))))
    return pd.concat(out) if out else pd.DataFrame(columns=["chain", "off"])


def paint_points(run, fr):
    p = run / "lidar_lane_paint.geojson"
    if not p.exists():
        return pd.DataFrame(columns=["chain", "off"])
    return _project([f for f in json.loads(p.read_text())["features"] if f["properties"].get("kind") == "edge line"], fr)


def traced_edges(run, fr):
    """edges_lidar.py's pavement edges (slope / intensity / roughness on the LiDAR ground), {side: Series chain -> off}"""
    p = run / "lidar_edges.geojson"
    out = {}
    if p.exists():
        for f in json.loads(p.read_text())["features"]:
            q = f["properties"]
            if q.get("kind") == "pavement edge":
                d = _project([f], fr)
                out[q["side"]] = d.groupby("chain").off.median()
    return out


def photo_lines(run):
    """photo-mask pavement edge and edge line per 25-ft step and side (offsets from the path)"""
    p = run / "road_lines_steps.csv"
    out = {}
    if p.exists():
        st = pd.read_csv(p)
        for side in ("left", "right"):
            q = {k: st[(st.kind == k) & (st.side == side)].groupby("chain_ft").pos.median() for k in ("pavement edge", "edge line")}
            out[side] = pd.DataFrame(dict(pave=q["pavement edge"], line=q["edge line"]))
    return out


def _side(oc, z, sg):
    m = np.isfinite(z) & (sg * oc > 0)
    o, zz = sg * oc[m], z[m]
    i = np.argsort(o)
    return o[i], zz[i]


def step_at(o, z, e):
    """edge step (in, + = pavement above the ground) and edge fall (%, + = falling away) at outward distance e"""
    ip = (o >= e - IN1) & (o <= e - IN0)
    op = (o >= e + OUT0) & (o <= e + OUT1)
    if ip.sum() < 3 or op.sum() < 3:
        return np.nan, np.nan
    pi, po = np.polyfit(o[ip], z[ip], 1), np.polyfit(o[op], z[op], 1)
    return (np.polyval(pi, e) - np.polyval(po, e)) * 12, -po[0] * 100


def ditch_at(o, z, e):
    """(distance out, bottom z, depth below the edge ft) or None.
    The roadside ditch is the first low past the edge that is DITCH_LOCAL_MIN deep with the ground rising
    DITCH_RISE beyond it within DITCH_BACK ft (its back slope). The lowest ground anywhere in the section is used only
    when there is no such low: where a field beyond the ditch lies lower than the ditch, the lowest point is the field
    (64+95 RT: ditch at 20 ft, field low at 59 ft; numcheck 2026-11-30)."""
    far = o > e + DITCH_FROM
    if far.sum() < 3:
        return None
    ze = float(np.interp(e, o, z))
    for j in np.flatnonzero(far):
        near = np.abs(o - o[j]) <= DITCH_LOCAL_HALF
        if z[j] > np.min(z[near]) or ze - z[j] < DITCH_LOCAL_MIN:
            continue
        back = (o > o[j]) & (o <= o[j] + DITCH_BACK)
        if back.any() and np.max(z[back]) - z[j] >= DITCH_RISE:
            return float(o[j]), float(z[j]), float(ze - z[j])
    j = np.argmin(np.where(far, z, np.inf))
    if o[-1] - o[j] <= DITCH_END:
        return None                                           # still falling where the LiDAR ends
    return float(o[j]), float(z[j]), float(ze - z[j])


def foreslope_at(o, z, e, d):
    """Foreslope run over rise (H per 1V) from the edge to the toe of the ditch: the first point within DITCH_TOE ft of
    the bottom (a flat-bottomed ditch is measured to where its bottom starts, not to its noise-lowest point). Where a
    10-ft stretch between the edge and the toe falls faster than 1V:3H, the side is judged by that stretch instead
    (59+45 RT: 1:8.7 edge to a far low, but 3.7 ft down in the first 9.5 ft). -> (ratio, how) or (None, None)"""
    if d is None or d[2] < FORE_MIN:
        return None, None
    k = (o >= e) & (o <= d[0])
    toe = float(o[k][np.argmax(z[k] <= d[1] + DITCH_TOE)]) if k.any() else d[0]
    toe = max(toe, e + 0.5)
    ratio, how = (toe - e) / d[2], "edge to ditch toe"
    steep = [-_win_slope(o, z, a, REC_WIN) for a in o[(o >= e) & (o <= toe - REC_WIN + 0.01)]]
    steep = [v for v in steep if np.isfinite(v) and v > 0]
    if steep and 1 / max(steep) < min(3.0, ratio):
        ratio, how = 1 / max(steep), "steepest 10-ft stretch between the edge and the ditch (steeper than 1V:3H)"
    return round(ratio, 1), how


BACK_WIN, BACK_FLAT, BACK_MIN = 2.0, 0.10, 0.3     # backslope: 2-ft slope windows; top where the rise is under 10%; >= 0.3 ft high
REC_WIN, REC_STEEP, REC_DITCH = 10.0, 0.25, 0.5     # recovery without a ditch: 10-ft slope windows; steeper than 1V:4H ends it; ditches >= 0.5 ft deep


def _win_slope(o, z, a, w):
    m = (o >= a) & (o <= a + w)
    if m.sum() < 3 or np.ptp(o[m]) < 0.6 * w:
        return np.nan
    return np.polyfit(o[m], z[m], 1)[0]


def backslope_at(o, z, d, ext=None, win=BACK_WIN):
    """Backslope from the ditch bottom out to the top of the back slope.
    o, z: outward offsets and heights on this side (LiDAR, sorted); d: (ditch offset, bottom z, depth).
    ext: (o, z) of the USGS 3DEP DEM beyond the LiDAR on the same line, used only when the LiDAR ends before the top
    (shifted to meet the LiDAR's last point).
    Top = the first point at least 1 ft out from the bottom and BACK_MIN above it where the ground rises less than
    BACK_FLAT (1V:10H) over the next BACK_WIN ft. -> dict(top, height, ratio, steepest, source) or a reason string."""
    od, zd = d[0], d[1]
    m = o >= od
    oo, zz, src = o[m], z[m], "lidar"
    reached_end = False
    for attempt in range(2):
        for i in range(len(oo)):
            if oo[i] - od < 1.0 or zz[i] - zd < BACK_MIN:
                continue
            sl = _win_slope(oo, zz, oo[i], win)
            if np.isfinite(sl) and sl < BACK_FLAT:
                w = (oo >= oo[i]) & (oo <= oo[i] + win)       # the levelling-off window: its highest point is the top
                i = int(np.flatnonzero(w)[np.argmax(zz[w])])
                h = float(zz[i] - zd)
                run = float(oo[i] - od)
                k = (oo >= od) & (oo <= oo[i])
                steep = [(_win_slope(oo, zz, a, win)) for a in oo[k] if a + win <= oo[i] + 0.01]
                steep = [v for v in steep if np.isfinite(v) and v > 0]
                return dict(top=float(oo[i]), height=h, ratio=run / h, steepest=(1 / max(steep)) if steep else None, source=src)
        if np.nanmax(zz - zd) < BACK_MIN and oo[-1] - od >= 10:
            return "no backslope: the ground beyond the ditch rises less than 0.3 ft"
        reached_end = True
        if ext is None or attempt == 1:
            break
        eo, ez = ext
        k = eo > oo[-1]
        if k.sum() < 5 or not np.isfinite(ez[k]).all():
            break
        shift = zz[-1] - np.interp(oo[-1], eo, ez)
        oo, zz, src = np.r_[oo, eo[k]], np.r_[zz, ez[k] + shift], "lidar+3dep"
    return "not found: the ground is still rising where the data end" if reached_end else "not found"


def recoverable_at(o, z, tw, e, d, fore, objects):
    """Recoverable width from the traveled-way edge tw (outward offset on this side) to the first of:
      - the pavement edge e, when the foreslope (edge to ditch bottom, the Roadside Design Guide's measure) is
        steeper than 1V:4H;
      - the bottom of a ditch REC_DITCH ft deep or more;
      - where there is no such ditch, the start of any REC_WIN-ft stretch falling faster than 1V:4H;
      - a fixed object (outward offsets).
    Short steep pieces inside a flatter foreslope (the rounding at the edge, the last foot into the ditch) are not
    counted: the foreslope is judged edge to ditch, as the 3DEP check of the foreslope classes was.
    -> (width ft, what ends it, reached the end of the LiDAR?)"""
    ends = []
    if fore is not None and fore < 4:
        ends.append((float(e), "foreslope steeper than 1V:4H"))
    elif d is not None and d[2] >= REC_DITCH:
        ends.append((float(d[0]), "ditch"))
    else:
        for a in o[(o >= tw) & (o <= o[-1] - REC_WIN)]:
            sl = _win_slope(o, z, a, REC_WIN)
            if np.isfinite(sl) and -sl > REC_STEEP:
                ends.append((float(a), "slope steeper than 1V:4H"))
                break
    for ob in objects:
        if ob >= tw:
            ends.append((float(ob), "fixed object"))
    if not ends:
        return float(o[-1] - tw), "end of the LiDAR", True
    w, lim = min(ends)
    return max(0.0, w - tw), lim, False


# AASHTO Roadside Design Guide, 4th ed. (2011), Table 3-1 Suggested clear-zone distances in feet from the edge of the
# through traveled way, design ADT under 750 vpd: foreslopes (1V:6H or flatter, 1V:5H to 1V:4H, 1V:3H) and
# backslopes (1V:3H, 1V:5H to 1V:4H, 1V:6H or flatter). None = a 1V:3H foreslope: not recoverable, the table gives no
# distance; a clear runout area is needed at the toe.
RDG_UNDER_750 = {40: ((7, 10), (7, 10), None, (7, 10), (7, 10), (7, 10)),
                 50: ((10, 12), (12, 14), None, (8, 10), (8, 10), (10, 12)),
                 55: ((12, 14), (14, 18), None, (8, 10), (10, 12), (10, 12)),
                 60: ((16, 18), (20, 24), None, (10, 12), (12, 14), (14, 16)),
                 70: ((18, 20), (20, 26), None, (10, 12), (14, 16), (14, 16))}


def rdg_row(speed_mph):
    for k in sorted(RDG_UNDER_750):
        if speed_mph <= k:
            return RDG_UNDER_750[k]
    return RDG_UNDER_750[70]


def clear_zone(speed_mph, fore_ratio, cut_ratio=None):
    """RDG clear-zone range for this side: (low, high, slope class, status) by the foreslope (edge to ditch, H per 1V);
    no foreslope -> the slope beside the road read as a backslope (cut) when it rises, or a flat foreslope."""
    row = rdg_row(speed_mph)
    if fore_ratio is not None:
        if fore_ratio >= 6:
            return row[0] + ("foreslope 1V:6H or flatter", None)
        if fore_ratio >= 4:
            return row[1] + ("foreslope 1V:5H to 1V:4H", None)
        if fore_ratio >= 3:
            return row[1] + ("foreslope 1V:3H (steeper than 1V:4H): not recoverable", "non-recoverable-slope")
        return row[1] + ("foreslope steeper than 1V:3H: critical", "critical-slope")
    if cut_ratio is not None:
        if cut_ratio >= 6:
            return row[5] + ("backslope 1V:6H or flatter (cut)", None)
        if cut_ratio >= 4:
            return row[4] + ("backslope 1V:5H to 1V:4H (cut)", None)
        return row[3] + ("backslope 1V:3H or steeper (cut)", None)
    return row[0] + ("flat: no foreslope or ditch 0.3 ft deep", None)


def _running(s, n=WIN):
    return s.rolling(n, center=True, min_periods=3).median()


def measure(run, fr, sec, prof, measured_rows, dem_side=None, objects_side=None):
    """Per section row j (index into sec['chain_ft']): {side: dict(edge, painted, step, step_unc, fall, ditch, fore, how,
    tw, back, rec)}. measured_rows: set of chains whose photo-mask edges were measured (not assumed).
    dem_side(j, sg) -> (outward offsets, DEM heights) beyond the LiDAR, for the backslope; objects_side(j, sg) ->
    outward offsets of fixed objects at this section and side, for the recoverable width."""
    chains = sec["chain_ft"].astype(float)
    OFFS, cen = sec["offset_from_path_ft"], sec["centre_offset_ft"].astype(float)
    paint = paint_points(run, fr)
    traced = traced_edges(run, fr)
    lines = photo_lines(run)
    rows = []
    for j, c in enumerate(chains):
        for sd, sg, nm in (("L", -1, "left"), ("R", 1, "right")):
            pp = paint[(paint.chain >= c - PAINT_HALF) & (paint.chain <= c + PAINT_HALF) & (np.sign(paint.off - cen[j]) == sg)]
            po = sg * (pp.off.to_numpy() - cen[j])
            r = dict(j=j, chain=c, side=sd, paint=float(np.median(po)) if len(pp) >= 3 else np.nan, pts=po)
            lp = lines.get(nm)
            have = lp is not None and c in lp.index
            r["m_pave"] = sg * (lp.at[c, "pave"] - cen[j]) if have and np.isfinite(lp.at[c, "pave"]) else np.nan
            r["m_line"] = sg * (lp.at[c, "line"] - cen[j]) if have and np.isfinite(lp.at[c, "line"]) else np.nan
            t = traced.get(nm)
            near = t[(t.index >= c - 3) & (t.index <= c + 3)] if t is not None else []
            r["traced"] = sg * (float(np.median(near)) - cen[j]) if len(near) else np.nan
            mk = prof.at[c, f"pave_{sd}_ft"] if c in prof.index and c in measured_rows else np.nan
            r["mask"] = sg * mk if np.isfinite(mk) else np.nan
            rows.append(r)
    T = pd.DataFrame(rows)
    # a second line (another edge line 3-4 ft out, 103+95 L) pulls the median between the two: keep the points within
    # PAINT_OUTLIER of the neighbours' running median
    T["paint_interp"] = False
    for sd in "LR":
        k = T.side == sd
        rm = _running(T.loc[k, "paint"], 9)
        for i in T.index[k]:
            if np.isfinite(T.at[i, "paint"]) and np.isfinite(rm[i]) and abs(T.at[i, "paint"] - rm[i]) > PAINT_OUTLIER / 2:
                keep = T.at[i, "pts"][np.abs(T.at[i, "pts"] - rm[i]) <= PAINT_OUTLIER]
                T.at[i, "paint"] = float(np.median(keep)) if len(keep) >= 3 else np.nan
        # no paint (a junction): Beaverton's own edge line from the painted sections either side, not the photo mask,
        # which follows the cross street's flare (162+08 RT)
        ch, pv = T.loc[k, "chain"].to_numpy(), T.loc[k, "paint"].to_numpy()
        ok = np.isfinite(pv)
        for i, c in zip(T.index[k][~ok], ch[~ok]):
            lo, hi = ch[ok & (ch < c)], ch[ok & (ch > c)]
            if len(lo) and len(hi) and c - lo[-1] <= PAINT_INTERP_FT and hi[0] - c <= PAINT_INTERP_FT:
                T.at[i, "paint"] = float(np.interp(c, ch[ok], pv[ok]))
                T.at[i, "paint_interp"] = True
    T["width"] = T.m_pave - T.m_line                          # asphalt past the paint, inside one photo
    T["reg"] = T.m_line - T.paint                             # photo registration vs the LiDAR paint
    for sd in "LR":
        k = T.side == sd
        for col in ("width", "reg"):
            T.loc[k, col + "_local"] = _running(T.loc[k, col]).fillna(T.loc[k, col].median()).to_numpy()
    out = {}
    for r in T.itertuples():
        if np.isfinite(r.paint) and r.paint_interp:
            e, how = r.paint + PAST_PAINT, f"edge line interpolated from the painted sections either side + {PAST_PAINT} ft (no paint here)"
        elif np.isfinite(r.paint):
            e, how = r.paint + PAST_PAINT, f"LiDAR edge-line paint + {PAST_PAINT} ft (photo ruler check)"
        elif np.isfinite(r.mask):
            e, how = r.mask - r.reg_local, "photo-mask edge moved by the local photo-to-LiDAR offset (no LiDAR paint here)"
        else:
            continue
        o, z = _side(sec["offset_from_path_ft"] - cen[r.j], sec["z_ft"][r.j], -1 if r.side == "L" else 1)
        if len(o) < 20 or o[0] > e - IN1 or o[-1] < e + OUT1:
            continue
        step, fall = step_at(o, z, e)
        # step uncertainty: how far the step moves when the edge moves by the ruler check's median error either way
        unc = [abs(step_at(o, z, e + v)[0] - step) for v in (-EDGE_MAE, EDGE_MAE)]
        unc = [u for u in unc if np.isfinite(u)]
        d = ditch_at(o, z, e)
        fore, fore_how = foreslope_at(o, z, e, d)                                  # as published (1 decimal)
        sgn = -1 if r.side == "L" else 1
        # the edge of the traveled way (the lanes): the edge-line paint; without paint, the edge less the asphalt past it
        tw = r.paint if np.isfinite(r.paint) else e - r.width_local
        back = None
        if d is not None and d[2] >= FORE_MIN:
            back = backslope_at(o, z, d, dem_side(r.j, sgn) if dem_side is not None else None)
        cut = None
        if fore is None:                                      # no ditch: is the ground beside the road rising (a cut)?
            sl = _win_slope(o, z, e, 10.0)
            cut = (1 / sl) if np.isfinite(sl) and sl > 1 / 50 else None
        rec = recoverable_at(o, z, tw, e, d, fore, objects_side(r.j, sgn) if objects_side is not None else [])
        out.setdefault(r.j, {})[r.side] = dict(
            edge=e, painted=bool(np.isfinite(r.paint)) and not r.paint_interp, fore_how=fore_how, step=step, step_unc=max(unc) if unc else None,
            fall=fall, ditch=d, fore=fore, how=how, tw=float(tw), back=back, cut=cut, rec=rec)
    return out, T


# ---------------------------------------------------------------- fixed objects, lookups and the section fields

ASSET_TYPES = {"utility_pole": "utility pole", "light_pole": "light pole", "sign": "sign", "mailbox": "mailbox"}
SAME_OBJECT_FT = 4.0


def fixed_objects(asset_records, cols, road):
    """Fixed objects for the clear zone: poles, signs and mailboxes from assets.json (not those rejected in review)
    and the trunks / pole-like columns found in the point tiles (roadside_objects.columns) that are not one of
    those assets (within 4 ft). -> list of dict(station_ft, offset_ft (from the road centre line), type, source, id,
    height_ft, x, y)."""
    out = []
    for a in asset_records or []:
        t = ASSET_TYPES.get(a.get("class"))
        if t is None or (a.get("quality") or {}).get("review") == "rejected" or "offset_ft" not in a["ref"]:
            continue
        x, y = to_spcs(*a["geometry"]["coordinates"][:2])
        out.append(dict(station_ft=a["ref"]["station_ft"], offset_ft=a["ref"]["offset_ft"], type=t, id=a["id"],
                        source=f"assets.json ({(a.get('quality') or {}).get('review', 'unreviewed')})", x=x, y=y))
    known = cKDTree(np.array([[o["x"], o["y"]] for o in out])) if out else None
    for c in cols or []:
        if known is not None and known.query([c["x"], c["y"]])[0] <= SAME_OBJECT_FT:
            continue
        st, off = road.locate_xy(c["x"], c["y"])
        out.append(dict(station_ft=round(st, 1), offset_ft=round(off, 2),
                        type="tree" if c["kind"] == "tree" else "pole-like column (not in assets)",
                        source="LiDAR point tiles (trunk/column search; a candidate: photo check 10 of 18 real fixed objects)", id=None, height_ft=c["top_ft"],
                        trunk_ft=c["foot_ft"], x=c["x"], y=c["y"]))
    return out


class _Objects:
    """fixed objects by section row: each object goes to the section nearest its station (within 12.5 ft)"""

    def __init__(self, refs, objects):
        st = np.array([r["station_ft"] for r in refs])
        o = np.argsort(st)
        self.by = {}
        self.k0 = [r.get("offset_ft") or 0.0 for r in refs]
        for ob in objects or []:
            i = int(np.searchsorted(st[o], ob["station_ft"]))
            cand = [o[k] for k in (i - 1, i) if 0 <= k < len(o)]
            j = min(cand, key=lambda k: abs(st[k] - ob["station_ft"]))
            if abs(st[j] - ob["station_ft"]) <= 12.5:
                self.by.setdefault(int(j), []).append(ob)

    def __call__(self, j, sg):
        return [sg * (ob["offset_ft"] - self.k0[j]) for ob in self.by.get(j, []) if sg * (ob["offset_ft"] - self.k0[j]) > 0]

    def found(self, j):
        return {s: [dict(ob, out=sg * (ob["offset_ft"] - self.k0[j])) for ob in self.by.get(j, []) if sg * (ob["offset_ft"] - self.k0[j]) > 0]
                for s, sg in (("L", -1), ("R", 1))}


def side_lookups(sec, fr, refs, dem, objects):
    """(dem_side, objects_side) for measure(): the DEM along each section line beyond the LiDAR, and fixed objects."""
    cen = sec["centre_offset_ft"].astype(float)
    ch = sec["chain_ft"].astype(float)

    def dem_side(j, sg, o=np.arange(30.0, 260.0, 1.0)):
        i = int(np.clip(round(ch[j]), 0, len(fr.P) - 1))
        xy = fr.P[i] + (cen[j] + sg * o)[:, None] * fr.N[i]
        return o, dem.at(xy[:, 0], xy[:, 1])
    return (dem_side if dem is not None else None), _Objects(refs, objects)


def roadside_fields(mj, k0, station, found, speed_mph):
    """The section's backslope, traveled-way edge, recoverable width, RDG clear zone and fixed objects inside it."""
    sg = {"L": -1, "R": 1}
    back_how = ("backslope, ditch bottom to the top of the back slope (the first point 0.3 ft or more above the bottom where "
                f"the ground rises less than 1V:10H over the next {BACK_WIN:.0f} ft): run over rise, 1V:nH")
    rec_how = ("recoverable width from the edge of the traveled way (the edge-line paint) out to the first of: the pavement "
               f"edge where the foreslope (edge to ditch) is steeper than 1V:4H, the bottom of a ditch {REC_DITCH} ft deep or "
               f"more, without such a ditch any {REC_WIN:.0f} ft falling faster than 1V:4H, or a fixed object (LiDAR ground "
               "section; fixed objects from assets.json and the point tiles)")
    out = {}
    for s in "LR":
        m = mj.get(s)
        if m is None:
            continue
        tw = m["tw"]
        out.setdefault("traveled_way_edge_ft", {})[s] = round(sg[s] * tw + k0, 2)
        b = m.get("back")
        if isinstance(b, dict):
            src = " (LiDAR to its edge, then USGS 3DEP 1-m DEM)" if b["source"] != "lidar" else " (LiDAR)"
            out.setdefault("backslope_ratio", {})[s] = {"value": round(b["ratio"], 1), "unit": "H:1V", "method": back_how + src}
            out.setdefault("backslope_height_ft", {})[s] = {"value": round(b["height"], 2), "unit": "ft",
                                                            "method": "top of the back slope minus the ditch bottom" + src}
            out.setdefault("backslope_top_ft", {})[s] = round(sg[s] * b["top"] + k0, 1)
        elif isinstance(b, str):
            out.setdefault("backslope_ratio", {})[s] = {"value": None, "unit": "H:1V", "method": b}
        width, limit, at_end = m["rec"]
        low, high, cls, status = clear_zone(speed_mph, m["fore"], m.get("cut"))
        if status is None:
            status = "meets" if width >= high else ("within-range" if width >= low else "short")
        out.setdefault("recoverable_width_ft", {})[s] = {
            "value": round(width, 1), "unit": "ft",
            "method": rec_how + ("; reaches the end of the LiDAR, so this is a lower bound" if at_end else f"; ends at: {limit}")}
        out.setdefault("clear_zone_ft", {})[s] = {"from_ft": low, "to_ft": high, "slope_class": cls, "status": status, "limit": limit}
        objs = []
        for ob in found.get(s, []):
            d = ob["out"] - tw
            if 0 <= d <= high:
                e = {"station_ft": round(float(ob["station_ft"]), 1), "offset_ft": round(float(ob["offset_ft"]), 1),
                     "from_traveled_way_ft": round(float(d), 1), "type": ob["type"], "source": ob["source"],
                     "inside_low_end": bool(d <= low)}
                if ob.get("id"):
                    e["asset_id"] = ob["id"]
                if ob.get("height_ft") is not None:
                    e["height_ft"] = ob["height_ft"]
                objs.append(e)
        if objs:
            out.setdefault("fixed_objects", {})[s] = sorted(objs, key=lambda e: e["from_traveled_way_ft"])
    return out
