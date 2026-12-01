"""Distance from each object to the pavement edge on its side of the road, added to final_assets.csv.

usage: edge_offsets.py <road> [out.csv]   (default: rewrite inventory/<road>/final_assets.csv)

The pavement edge is the road line drawn from the photo masks (road_lines_steps.csv, kind "pavement edge", every 25 ft
of each drive; the masks are the primary source), and the edge traced on the LiDAR ground (lidar_edges.csv) is kept
as an independent check. Both are offsets across the drive's smoothed path (positive = right of travel), so an
object is placed on the same path, compared with the center line to choose its side, and measured outward:

  offset_from_edge_ft  > 0 outside the pavement, < 0 on it (e.g. a driveway mouth); blank where no edge was drawn
                       within 50 ft along the road
  edge_lidar_diff_ft   (mask edge) - (LiDAR edge) at the same place, where both exist; the LiDAR edge is read from
                       lidar_edges.geojson (one vertex per block), not the per-line median in lidar_edges.csv
"""
import json
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

sys.path.insert(0, ".")
from v7_common import smooth_path, stations  # noqa: E402

road = sys.argv[1]
D = Path("inventory") / road
A = pd.read_csv(D / "final_assets.csv", low_memory=False)
steps = pd.read_csv(D / "road_lines_steps.csv") if (D / "road_lines_steps.csv").exists() else pd.DataFrame()
LEDGE = json.loads((D / "lidar_edges.geojson").read_text())["features"] if (D / "lidar_edges.geojson").exists() else []
O = stations(road)[["x", "y"]].iloc[0].to_numpy(float)
MAX_GAP = 50.0


def line(t, kind, side):
    if steps.empty:
        return None
    q = steps[(steps.track == t) & (steps.kind == kind) & (steps.side == side)].sort_values("chain_ft")
    return (q.chain_ft.to_numpy(float), q.pos.to_numpy(float)) if len(q) else None


def at(ln, c):
    if ln is None:
        return np.nan
    ch, pos = ln
    j = np.searchsorted(ch, c)
    near = min(abs(ch[min(j, len(ch) - 1)] - c), abs(ch[max(j - 1, 0)] - c))
    return float(np.interp(c, ch, pos)) if near <= MAX_GAP else np.nan


def lidar_lines(t, tree, P, N):
    """The LiDAR pavement edges of track t as (chain, offset) on this script's path, from the geojson vertices."""
    from pyproj import Transformer
    to_xy = Transformer.from_crs("EPSG:4326", "EPSG:3435", always_xy=True)
    out = {}
    for f in LEDGE:
        q = f["properties"]
        if q.get("track") != t or q.get("kind") != "pavement edge" or not f["geometry"]["coordinates"]:
            continue
        ll = np.array(f["geometry"]["coordinates"], float)
        xy = np.c_[to_xy.transform(ll[:, 0], ll[:, 1])] - O
        _, i = tree.query(xy)
        pos = np.einsum("ij,ij->i", xy - P[i], N[i])
        o = np.argsort(i)
        ch, ps = out.get(q["side"], (np.empty(0), np.empty(0)))
        out[q["side"]] = (np.r_[ch, i[o].astype(float)], np.r_[ps, pos[o]])
    return {k: (ch[np.argsort(ch)], ps[np.argsort(ch)]) for k, (ch, ps) in out.items()}


frames = {}
off, src, diff = [], [], []
for r in A.itertuples(index=False):
    m = re.search(r"_T(\d+)_", str(getattr(r, "nearest_station", "")))
    kind = str(getattr(r, "asset_type", ""))
    if m is None or kind.startswith("road line") or not np.isfinite(getattr(r, "x_ft", np.nan)):
        off.append(np.nan); src.append(""); diff.append(np.nan); continue
    t = int(m.group(1))
    if t not in frames:
        P, T, N = smooth_path(road, t)
        tree = cKDTree(P)
        frames[t] = (tree, P, N, line(t, "center line", "center"), line(t, "pavement edge", "left"), line(t, "pavement edge", "right"),
                     lidar_lines(t, tree, P, N))
    tree, P, N, cl, el, er, ll_ = frames[t]
    xy = np.array([r.x_ft, r.y_ft]) - O
    _, i = tree.query(xy)
    pos = float((xy - P[i]) @ N[i])
    c = float(i)
    centre = at(cl, c)
    right = pos > (centre if np.isfinite(centre) else 0.0)
    e = at(er if right else el, c)
    if np.isfinite(e):
        off.append(round((pos - e) if right else (e - pos), 2)); src.append("photo masks (road_lines)")
    else:
        off.append(np.nan); src.append("")
    le = at(ll_.get("right" if right else "left"), c)
    diff.append(round(e - le, 2) if np.isfinite(e) and np.isfinite(le) else np.nan)
A["offset_from_edge_ft"], A["edge_source"], A["edge_lidar_diff_ft"] = off, src, diff
A.to_csv(sys.argv[2] if len(sys.argv) > 2 else D / "final_assets.csv", index=False)
k = A.offset_from_edge_ft.notna()
print(f"offset from the pavement edge for {int(k.sum())} of {int((~A.asset_type.astype(str).str.startswith('road line')).sum())} objects;"
      f" median by type:\n{A[k].groupby('asset_type').offset_from_edge_ft.median().round(1).to_string()}", flush=True)
