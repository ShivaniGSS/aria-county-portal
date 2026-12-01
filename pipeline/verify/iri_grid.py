"""Ground-height grid of one LiDAR strip in the frame of one drive's path, for the IRI diagnosis (docs/iri.md §7).

Same surface as profile_metrics.py: mean height of the cloth-simulation ground points per cell, 1 ft along the
smoothed path and 0.5 ft across it. The strip and the path may come from different drives, so two passes over the
same pavement land in one frame. Also keeps the point count and the height spread per cell.

usage (in a run_road work folder): iri_grid.py <road> <path track> <strip track> <chain from> <chain to> <out.npz>
          [--off 30] [--road-strip <road>]
"""
import argparse
import sys

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, ".")
from v7_common import ROADS, raw_memmap, smooth_path, stations  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("road"); ap.add_argument("path_track", type=int); ap.add_argument("strip_track", type=int)
ap.add_argument("c0", type=int); ap.add_argument("c1", type=int); ap.add_argument("out")
ap.add_argument("--off", type=float, default=30.0)
a = ap.parse_args()

src = f"raw_reduced/{ROADS[a.road]['short']}_t{a.strip_track:02d}.npz"
P = raw_memmap(src)
ground = np.load(src.replace(".npz", "_ground.npy"), mmap_mode="r")
O3 = np.load(src)["origin"]
O = stations(a.road)[["x", "y"]].iloc[0].to_numpy(float)
PP, TT, NN = smooth_path(a.road, a.path_track)
c0, c1 = max(0, a.c0), min(len(PP), a.c1)
PP, TT, NN = PP[c0:c1], TT[c0:c1], NN[c0:c1]
NC, STEP = len(PP), 0.5
NO = int(2 * a.off / STEP)
tree = cKDTree(PP)
lo, hi = PP.min(0) - a.off - 5, PP.max(0) + a.off + 5

cnt = np.zeros(NC * NO); sz = np.zeros(NC * NO); szz = np.zeros(NC * NO)
for s in range(0, len(P), 10_000_000):
    g = np.asarray(ground[s:s + 10_000_000])
    if not g.any():
        continue
    p = np.asarray(P[s:s + 10_000_000])[g]
    xy = p[:, :2].astype(np.float64) + O3[:2] - O
    m = (xy[:, 0] > lo[0]) & (xy[:, 0] < hi[0]) & (xy[:, 1] > lo[1]) & (xy[:, 1] < hi[1])
    if not m.any():
        continue
    xy, z = xy[m], p[m, 2].astype(np.float64) + O3[2]
    d, i = tree.query(xy, distance_upper_bound=a.off + 2)
    ok = np.isfinite(d); i = np.where(ok, i, 0)
    rel = xy - PP[i]
    along = np.einsum("ij,ij->i", rel, TT[i])
    off = np.einsum("ij,ij->i", rel, NN[i])
    ok &= np.abs(along) <= 0.5                          # nearest path row, so the cell is that 1-ft row
    io = ((off + a.off) / STEP).astype(np.int64)
    ok &= (io >= 0) & (io < NO)
    cell = (i * NO + io)[ok]
    zz = z[ok] - 900.0                                  # keep the sums of squares well conditioned
    cnt += np.bincount(cell, minlength=NC * NO); sz += np.bincount(cell, zz, NC * NO); szz += np.bincount(cell, zz * zz, NC * NO)
    print(f"  {min(s + 10_000_000, len(P)):,} of {len(P):,} points", flush=True)
mean = np.where(cnt > 0, sz / np.maximum(cnt, 1), np.nan)
sd = np.sqrt(np.clip(np.where(cnt > 1, szz / np.maximum(cnt, 1) - mean ** 2, np.nan), 0, None))
np.savez_compressed(a.out, z=(mean + 900.0).reshape(NC, NO).astype(np.float64), n=cnt.reshape(NC, NO).astype(np.int32),
                    sd=sd.reshape(NC, NO).astype(np.float32), chain=np.arange(c0, c1, dtype=float),
                    offs=-a.off + STEP * (np.arange(NO) + 0.5), path_xy=PP + O, normal=NN, tangent=TT)
print("saved", a.out, NC, "x", NO, "coverage", round(float((cnt > 0).mean()), 3))
