"""Fixed objects beside the road for the clear zone: trunks and poles found in the LiDAR point tiles, joined with the
poles, signs and mailboxes of assets.json.

The point tiles (roads/<id>/web/points) keep the highest point of every 0.35-ft voxel within 60 ft of the drive and
mark each point ground (cloth simulation) or above ground. A trunk or pole is a narrow column of above-ground points:
  - height above the local ground (median of the ground points within the same 1-ft cell, else the nearest cell
    within 3 ft) between 1.5 and 4.5 ft, gathered into 0.5-ft cells and joined 8-connected;
  - a footprint at most 3 ft across (a hedge or brush is wider), occupied in at least 4 of the six 0.5-ft height
    bands between 1.5 and 4.5 ft (grass and low weeds are not), and rising to at least 10 ft above the ground
    within 1.5 ft of its centre (sign posts and mailboxes are shorter; those come from assets.json).
  - upright: its centre moves at most 0.6 ft between the 1.5-2.5-ft and 3.5-4.5-ft bands (a guy wire to its anchor
    leans about 1:1 and is dropped; the photo check found two of them called trees before this rule);
  - a tree when the points 8 ft or more above the ground within 10 ft of it spread at least 4 ft across their main
    direction (5-95%: a crown is wide both ways; the wires on a utility pole are a line); otherwise a pole-like column.
Photo check (verify/terrain_sections_check.py, 18 trees inside clear zones): 9 were trees, 1 a utility pole missing
from assets.json, 2 unclear, 6 not fixed objects (shrubs, a marker post, empty grass). Treat them as candidates.
The trunk width is the footprint, which at 0.35-ft spacing cannot resolve the Roadside Design Guide's 4-in trunk
limit; it is reported, not used to drop anything.
"""
import json
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

BAND = (1.5, 4.5)
CELL = 0.5
MAX_FOOT = 3.0
MAX_LEAN = 0.6            # ft the column's centre may move between 1.5-2.5 ft and 3.5-4.5 ft up (guy wires lean ~1:1)
MIN_BANDS = 4
MIN_TOP = 10.0
CROWN_H, CROWN_R, CROWN_SPREAD = 8.0, 10.0, 4.0


def _minor_spread(xy):
    """5-95% extent of points across their main direction: a crown is wide both ways, wires on a pole are a line"""
    q = xy - xy.mean(0)
    _, _, vt = np.linalg.svd(q, full_matrices=False)
    w = q @ vt[-1]
    return float(np.percentile(w, 95) - np.percentile(w, 5))


def columns(web_dir, near=None):
    """Trunk / pole columns in the point tiles: list of dict(x, y, z_ground, top_ft, foot_ft, kind). near(xy) -> bool
    mask can limit the search (e.g. within 40 ft of the road)."""
    web_dir = Path(web_dir)
    index = json.loads((web_dir / "points_index.json").read_text())
    out = []
    for t in index["tiles"]:
        buf = (web_dir / t["file"]).read_bytes()
        n = int(np.frombuffer(buf, np.uint32, 1, 8)[0])
        xyz = np.frombuffer(buf, np.int16, 3 * n, 40).reshape(n, 3) / 100.0 + np.array(t["origin"], float)
        cls = np.frombuffer(buf, np.uint8, n, 40 + 9 * n)
        g, a = xyz[cls == 0], xyz[cls == 1]
        if len(g) < 100 or len(a) < 10:
            continue
        # ground per 1-ft cell
        lo = np.floor(xyz[:, :2].min(0)) - 1
        gi = np.floor(g[:, :2] - lo).astype(int)
        W = gi.max(0) + 3
        key = gi[:, 0] * W[1] + gi[:, 1]
        o = np.argsort(key)
        k, idx = np.unique(key[o], return_index=True)
        med = np.array([np.median(v) for v in np.split(g[o, 2], idx[1:])])
        cx, cy = k // W[1], k % W[1]
        tree = cKDTree(np.c_[cx, cy] + 0.5)
        d, j = tree.query(a[:, :2] - lo, distance_upper_bound=3.0)
        ok = np.isfinite(d)
        a, h = a[ok], a[ok, 2] - med[j[ok]]
        if near is not None:
            m = near(a[:, :2])
            a, h = a[m], h[m]
        band = (h >= BAND[0]) & (h <= BAND[1])
        if band.sum() < 4:
            continue
        b = a[band]
        bi = np.floor((b[:, :2] - lo) / CELL).astype(int)
        shape = bi.max(0) + 2
        occ = np.zeros(shape, bool)
        occ[bi[:, 0], bi[:, 1]] = True
        lab, nl = ndimage.label(occ, structure=np.ones((3, 3)))
        if not nl:
            continue
        pl = lab[bi[:, 0], bi[:, 1]]
        atree = cKDTree(a[:, :2])
        for comp in range(1, nl + 1):
            m = pl == comp
            pts, hh = b[m], h[band][m]
            ext = np.ptp(pts[:, :2], axis=0).max() + CELL
            if ext > MAX_FOOT or len(pts) < 6:
                continue
            bands = len(np.unique(np.floor((hh - BAND[0]) / 0.5).clip(0, 5)))
            if bands < MIN_BANDS:
                continue
            lo_b, hi_b = hh < BAND[0] + 1.0, hh > BAND[1] - 1.0
            if lo_b.sum() >= 2 and hi_b.sum() >= 2 and np.hypot(*(pts[hi_b, :2].mean(0) - pts[lo_b, :2].mean(0))) > MAX_LEAN:
                continue                                         # leaning: a guy wire to its anchor, not a trunk
            c = pts[:, :2].mean(0)
            near_i = atree.query_ball_point(c, 1.5)
            top = float(np.max(h[near_i])) if near_i else 0.0
            if top < MIN_TOP:
                continue
            ci = atree.query_ball_point(c, CROWN_R)
            hi = [i for i in ci if h[i] >= CROWN_H]
            spread = _minor_spread(a[hi, :2]) if len(hi) > 5 else 0.0
            zg = float(np.median(pts[:, 2] - hh))
            out.append(dict(x=float(c[0]), y=float(c[1]), z_ground=zg, top_ft=round(top, 1), foot_ft=round(float(ext), 1),
                            crown_ft=round(spread, 1), kind="tree" if spread >= CROWN_SPREAD else "pole-like"))
    # one column per object: merge detections within 1.5 ft (an object cut by a tile join)
    if not out:
        return out
    xy = np.array([[o["x"], o["y"]] for o in out])
    groups = cKDTree(xy).query_ball_point(xy, 1.5)
    keep, used = [], set()
    for i, gidx in enumerate(groups):
        if i in used:
            continue
        used.update(gidx)
        keep.append(max((out[j] for j in gidx), key=lambda o: o["top_ft"]))
    return keep
