"""lidar/ground_csf.py with the same result in a fraction of the memory (for a standard Colab runtime).

usage: ground_csf_lowmem.py <strip.npz> [--cloth-ft 1.5] [--threshold-ft 0.4]

Same method and outputs as ground_csf.py: a cloth simulation per 1000-ft tile with a 60-ft buffer, each tile deciding
ground only for its own core; <strip>_ground.npy (bool per point) and <strip>_hag.npy (height above the lowest ground
point of the nearest filled 1-ft cell). What changes is how: the strip is memory-mapped, tiles are found through one
sort of a 4-byte key, and the ground grid and heights are built chunk by chunk, so no full-strip copies are made.
"""
import argparse
import sys

import CSF
import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

sys.path.insert(0, ".")
from v7_common import raw_memmap  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("reduced")
ap.add_argument("--cloth-ft", type=float, default=1.5)
ap.add_argument("--threshold-ft", type=float, default=0.4)
a = ap.parse_args()
P = raw_memmap(a.reduced)
N, CH = len(P), 10_000_000
TILE, BUF = 1000.0, 60.0

# tile of every point as one int32 key, then one sort gives each tile's points
key = np.empty(N, np.int32)
for s in range(0, N, CH):
    p = np.asarray(P[s:s + CH, :2])
    key[s:s + CH] = (np.floor(p[:, 0] / TILE).astype(np.int32) + 20_000) * 40_000 + (np.floor(p[:, 1] / TILE).astype(np.int32) + 20_000)
order = np.argsort(key, kind="stable")
keys, starts = np.unique(key[order], return_index=True)
ends = np.r_[starts[1:], N]
span = dict(zip(keys.tolist(), zip(starts.tolist(), ends.tolist())))

ground = np.zeros(N, bool)
for k in keys.tolist():
    kx, ky = k // 40_000 - 20_000, k % 40_000 - 20_000
    x0, y0 = kx * TILE, ky * TILE
    idx = [order[slice(*span[(kx + dx + 20_000) * 40_000 + (ky + dy + 20_000)])]
           for dx in (-1, 0, 1) for dy in (-1, 0, 1) if (kx + dx + 20_000) * 40_000 + (ky + dy + 20_000) in span]
    sel = np.sort(np.concatenate(idx))
    q = np.asarray(P[sel, :3], np.float64)
    m = (q[:, 0] >= x0 - BUF) & (q[:, 0] < x0 + TILE + BUF) & (q[:, 1] >= y0 - BUF) & (q[:, 1] < y0 + TILE + BUF)
    sel, q = sel[m], q[m]
    if len(sel) < 100:
        continue
    csf = CSF.CSF()
    csf.params.bSloopSmooth = True
    csf.params.cloth_resolution = a.cloth_ft
    csf.params.class_threshold = a.threshold_ft
    csf.params.rigidness = 2
    csf.setPointCloud(q)
    g, ng = CSF.VecInt(), CSF.VecInt()
    csf.do_filtering(g, ng, exportCloth=False)
    gi = sel[np.array(g, dtype=np.int64)]
    ground[gi[key[gi] == k]] = True
del order, key

# lowest ground point per 1-ft cell, chunk by chunk
parts = []
for s in range(0, N, CH):
    g = ground[s:s + CH]
    if g.any():
        p = np.asarray(P[s:s + CH])[g]
        parts.append(pd.DataFrame({"ix": np.floor(p[:, 0]).astype(np.int64), "iy": np.floor(p[:, 1]).astype(np.int64), "z": p[:, 2]})
                     .groupby(["ix", "iy"]).z.min())
cells = pd.concat(parts).groupby(level=[0, 1]).min()
gxy = np.c_[cells.index.get_level_values(0), cells.index.get_level_values(1)] + 0.5
gz = cells.to_numpy(np.float32)
tree = cKDTree(gxy)
hag = np.empty(N, np.float32)
for s in range(0, N, CH):
    p = np.asarray(P[s:s + CH])
    _, j = tree.query(p[:, :2].astype(np.float64))
    hag[s:s + CH] = p[:, 2] - gz[j]
base = a.reduced.replace(".npz", "")
np.save(base + "_ground.npy", ground)
np.save(base + "_hag.npy", hag)
print(a.reduced, "ground", int(ground.sum()), "of", N, flush=True)
