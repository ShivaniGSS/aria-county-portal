"""The 2-ft ground grid that lidar/reduce.py would write, built from the strip instead of a second pass over the LAS.

usage: ground_grid.py <strip.npz> <trajectory.csv> <out reduced npz>

Ground = the file's own ground/road class codes (2, 11) where the file has them (the same choice as reduce.py), else
the cloth-simulation ground of ground_csf.py (<strip>_ground.npy). Road flag = class 11; without codes, cells within
11 ft of the survey track (about half a two-lane road). No asset or candidate points are written: the strip already
holds every point near the road, and v7_points.py would otherwise add them twice.
"""
import sys

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

sys.path.insert(0, ".")
from v7_common import raw_memmap  # noqa: E402

strip, trajectory, out = sys.argv[1:4]
CELL = 2.0
base = strip.replace(".npz", "")
P = raw_memmap(strip)
origin = np.load(strip)["origin"]
codes = np.load(base + "_codes_EVAL_ONLY.npy", mmap_mode="r")
coded = np.isin(np.asarray(codes[: min(len(codes), 5_000_000)]), [2, 11]).mean() > 0.05
csf = None if coded else np.load(base + "_ground.npy", mmap_mode="r")
print("ground from", "class codes 2/11" if coded else "cloth simulation", flush=True)

parts = []
for s in range(0, len(P), 20_000_000):
    p = np.asarray(P[s:s + 20_000_000])
    c = np.asarray(codes[s:s + 20_000_000])
    g = np.isin(c, [2, 11]) if coded else np.asarray(csf[s:s + 20_000_000])
    if not g.any():
        continue
    x, y, z = p[g, 0] + origin[0], p[g, 1] + origin[1], p[g, 2] + origin[2]
    df = pd.DataFrame({"ix": np.floor(x / CELL).astype(np.int64), "iy": np.floor(y / CELL).astype(np.int64), "z": z,
                       "road": (c[g] == 11).astype(np.int32)})
    parts.append(df.groupby(["ix", "iy"]).agg(z=("z", "min"), road=("road", "sum"), n=("z", "size")).reset_index())
G = pd.concat(parts).groupby(["ix", "iy"]).agg(z=("z", "min"), road=("road", "sum"), n=("n", "sum")).reset_index()
if not coded:
    tr = pd.read_csv(trajectory); tr.columns = [c.strip() for c in tr.columns]
    d, _ = cKDTree(tr[["Easting", "Northing"]].to_numpy()).query(np.c_[(G.ix + 0.5) * CELL, (G.iy + 0.5) * CELL])
    G["road"] = (d <= 11).astype(int)
np.savez_compressed(out, asset=np.zeros((0, 8)), ground=G[["ix", "iy", "z", "road", "n"]].to_numpy(np.float64),
                    cand=np.zeros((0, 4)), cell=CELL)
print("saved", out, len(G), "ground cells,", int((G.road > 0).sum()), "road", flush=True)
