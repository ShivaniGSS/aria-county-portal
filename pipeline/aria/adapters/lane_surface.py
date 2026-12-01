"""Depressions and swells across the whole lane surface, from the web point tiles (ASTM D6433 definitions).

The wheel-path profiles (point_profile.py) feed the IRI; a depression between the wheel paths, where water ponds, never
reaches them. Here the ground points are binned into a 0.5 ft x 0.5 ft grid over both lanes (offsets from the painted
centre line), smoothed with a 3 x 3 median (1.5 ft), and every cell gets the gap under a straightedge laid along the
road: the chord over 10 ft minus the surface at mid-span (D6433 measures depression depth with a 10-ft straightedge),
and over 20 ft for swells (D6433: an upward bulge, usually 10 ft or longer).

What counts (D6433 asphalt roads):
- depression: a dip of 0.5 in or more (low severity starts at 1/2 in; medium 1-2 in; high over 2 in) covering at
  least 2 sq ft;
- swell: a hump of 0.5 in or more on the 20-ft chord running at least 5 ft along the road.
Left out: 60 ft either side of a cross street (the crossing road's crown is shape, not distress), cells next to gaps in
the scan (a vehicle in the way: the edge of the gap reads as a dip), and the lane columns the scan cannot resolve.

Resolution: a column of the grid (one offset) is resolved at 0.5 in where fewer than 1 cell in 1,000 passes 0.5 in
either way. Real depressions are dips, so where dips and humps of that size are equally common the column is noise:
on Beaverton the outer 2.5 ft of the lane away from the van reads 930 dips against 936 humps.
"""
import json
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, label, median_filter
from scipy.spatial import cKDTree

from .point_profile import read_tile

DX, HALF_W = 0.5, 12.0          # grid cell ft; offsets kept either side of the centre line
LANE = 9.0                      # checked out to this offset; the outer foot to the edge is Pavement > Edge (drop-off)
DEPTH, AREA, SWELL_LEN = 0.5, 2.0, 5.0
RESOLVED_SHARE = 0.001          # a column is resolved when under this share of its cells pass DEPTH either way
NEAR_CROSS = 60.0


def grid(web, fr, centre):
    """Mean ground-point height per cell: rows every DX ft of chain, columns every DX ft of offset from the centre line."""
    P, N = fr.P, fr.N
    T = np.c_[-N[:, 1], N[:, 0]]
    nc = len(P)
    na, no = int(nc / DX), int(2 * HALF_W / DX)
    sm, ct = np.zeros((na, no)), np.zeros((na, no))
    tree = cKDTree(P)
    for t in json.loads((Path(web) / "points_index.json").read_text())["tiles"]:
        xyz, cls = read_tile(Path(web) / t["file"])
        xyz = xyz[cls == 0]
        d, i = tree.query(xyz[:, :2], distance_upper_bound=20)
        ok = np.isfinite(d)
        xyz, i = xyz[ok], i[ok]
        rel = xyz[:, :2] - P[i]
        along = i + np.einsum("ij,ij->i", rel, T[i])
        off = np.einsum("ij,ij->i", rel, N[i])
        ok = (along >= 0) & (along < nc - 1)
        along, off, z = along[ok], off[ok], xyz[ok, 2]
        oc = off - centre[np.clip(np.round(along).astype(int), 0, len(centre) - 1)]
        m = np.abs(oc) < HALF_W
        ka, ko = (along[m] / DX).astype(int), ((oc[m] + HALF_W) / DX).astype(int)
        np.add.at(sm, (ka, ko), z[m])
        np.add.at(ct, (ka, ko), 1)
    Z = np.where(ct > 0, sm / np.maximum(ct, 1), np.nan)
    st = np.array([fr.ref(c)["station_ft"] for c in np.arange(na) * DX])
    offs = -HALF_W + DX * (np.arange(no) + 0.5)
    return Z, st, offs


def chord_gap(Zs, length_ft):
    """Gap (in) between the chord over `length_ft` and the surface at mid-span: + under the chord (dip), - above (hump)."""
    h = int(length_ft / 2 / DX)
    G = np.full_like(Zs, np.nan)
    G[h:-h] = ((Zs[:-2 * h] + Zs[2 * h:]) / 2 - Zs[h:-h]) * 12
    return G


def check(road_id, Z, st, offs, paved, cross):
    """-> (records, validation, coverage) for one road."""
    a0, b0 = paved
    rows = (st >= a0) & (st <= b0) & (np.abs(np.gradient(st)) > 0.2)          # paved, and the drive moving along this road
    if cross:
        rows &= np.min(np.abs(st[:, None] - np.array(cross)[None]), axis=1) > NEAR_CROSS
    hole = ~np.isfinite(Z)
    Zs = median_filter(np.where(hole, np.nanmedian(Z), Z), size=(3, 3))
    Zs[hole] = np.nan
    near_hole = binary_dilation(hole, iterations=4)                            # 2 ft round a gap in the scan
    G10, G20 = chord_gap(Zs, 10.0), chord_gap(Zs, 20.0)
    lane = np.abs(offs) <= LANE
    share = np.array([np.mean(np.abs(np.nan_to_num(G10[rows, j])) >= DEPTH) for j in range(len(offs))])
    resolved = lane & (share < RESOLVED_SHARE)
    mask = np.zeros_like(G10, bool)
    mask[np.ix_(rows, resolved)] = True
    mask &= ~near_hole
    mid = rows[:, None] & (np.abs(offs) <= 6.5)[None]
    noise = float(1.4826 * np.nanmedian(np.abs(G10[mid] - np.nanmedian(G10[mid]))))
    recs = []
    for kind, G, sign in (("depression", G10, 1), ("swell", G20, -1)):
        lab, n = label((sign * np.nan_to_num(G) >= DEPTH) & mask)
        for k in range(1, n + 1):
            ii, jj = np.nonzero(lab == k)
            area = len(ii) * DX * DX
            s0, s1 = float(st[ii.min()]), float(st[ii.max()] + DX)
            if (kind == "depression" and area < AREA) or (kind == "swell" and s1 - s0 < SWELL_LEN):
                continue
            depth = float(np.nanmax(sign * G[ii, jj]))
            o = float(offs[jj].mean())
            sev = "L" if depth < 1 else "M" if depth <= 2 else "H"
            recs.append({"id": f"{road_id}:{kind}:{int(s0)}:{int(round(o))}", "type": "depression" if kind == "depression" else "other",
                         "severity": sev if kind == "depression" else "L",
                         "ref": {"road_id": road_id, "station_ft": round(s0, 1), "station_end_ft": round(s1, 1), "offset_ft": round(o, 1),
                                 "lane": "L" if o < 0 else "R"},
                         "quantity": {"value": round(area, 1), "unit": "sq ft",
                                      "method": f"LiDAR ground grid 0.5 ft; {'10' if kind == 'depression' else '20'}-ft straightedge along the road, "
                                                f"{'deepest' if kind == 'depression' else 'highest'} {depth:.2f} in"},
                         "sample_unit": "LiDAR point tiles, whole lane",
                         "quality": {"review": "unreviewed", "flags": [kind] + ([] if kind == "depression" else ["swell"]),
                                     "note": f"{kind} {depth:.2f} in over {area:.1f} sq ft, {abs(o):.1f} ft {'left' if o < 0 else 'right'} of the centre line"}})
    cols = offs[resolved]
    gaps = [float(offs[j]) for j in range(len(offs)) if lane[j] and not resolved[j]]
    cov = {"resolved_from_ft": float(cols.min() - DX / 2) if len(cols) else None, "resolved_to_ft": float(cols.max() + DX / 2) if len(cols) else None,
           "unresolved_offsets_ft": gaps, "noise_in": round(noise, 3)}
    val = [{"metric": "depression check: straightedge noise, middle of the lane (in)", "value": round(noise, 3), "scope": "depression-check",
            "reference": "robust spread of the 10-ft mid-span gap over every paved cell within 6.5 ft of the centre line"},
           {"metric": "depression check: resolved from offset (ft)", "value": cov["resolved_from_ft"] or 0.0, "scope": "depression-check",
            "reference": f"columns where under 1 cell in 1,000 passes {DEPTH} in either way; left of the centre line is negative"},
           {"metric": "depression check: resolved to offset (ft)", "value": cov["resolved_to_ft"] or 0.0, "scope": "depression-check",
            "reference": f"same rule; the check stops {LANE:.0f} ft out, the outer foot being Pavement > Edge"},
           {"metric": "depressions found", "value": float(sum(r["type"] == "depression" for r in recs)), "scope": "depression-check",
            "reference": f"dip of {DEPTH} in or more under a 10-ft straightedge over {AREA:.0f} sq ft or more (ASTM D6433 low severity and up)"},
           {"metric": "swells found", "value": float(sum("swell" in r["quality"]["flags"] for r in recs)), "scope": "depression-check",
            "reference": f"hump of {DEPTH} in or more on a 20-ft chord, {SWELL_LEN:.0f} ft or longer (ASTM D6433)"}]
    return recs, val, cov
