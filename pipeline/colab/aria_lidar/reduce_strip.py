"""Stream a LAS once and keep every point near the survey track, without holding the strip in memory.

usage: reduce_strip.py <las> <trajectory.csv> <out.npz> [--near 100] [--voxel-ft 0.15] [--max-chunks N] [--tmp DIR]

Same output as lidar/reduce_raw.py (an uncompressed npz with pts = float32 dx dy dz intensity r g b, offsets from the
first trajectory station, one point per voxel; class codes aside in <out>_codes_EVAL_ONLY.npy), so every later script
reads it unchanged. The difference is memory: points go to 500-ft tile files on disk as they are read, and duplicates
(repeat passes) are removed one tile at a time, so peak memory is one chunk plus one tile instead of the whole strip.
--max-chunks stops after N chunks of 10 M points that reach the strip (a quick test of everything downstream); chunks
with no points near the track are skipped and not counted, since a LAS can hold several roads.
"""
import argparse
import os
import shutil
import tempfile
import zipfile
from pathlib import Path

import laspy
import numpy as np
import pandas as pd
from numpy.lib import format as npf
from scipy.spatial import cKDTree

ap = argparse.ArgumentParser()
ap.add_argument("las"); ap.add_argument("trajectory"); ap.add_argument("out")
ap.add_argument("--near", type=float, default=100.0)
ap.add_argument("--voxel-ft", type=float, default=0.15)
ap.add_argument("--tile-ft", type=float, default=500.0)
ap.add_argument("--max-chunks", type=int, default=0)
ap.add_argument("--chunk", type=int, default=10_000_000)
ap.add_argument("--tmp", default=None)
a = ap.parse_args()

tr = pd.read_csv(a.trajectory)
tr.columns = [c.strip() for c in tr.columns]
traj = cKDTree(tr[["Easting", "Northing"]].to_numpy())
origin = tr[["Easting", "Northing", "Elevation"]].iloc[0].to_numpy(np.float64)
lo = tr[["Easting", "Northing"]].min().to_numpy() - a.near
hi = tr[["Easting", "Northing"]].max().to_numpy() + a.near
V = a.voxel_ft
TV = int(round(a.tile_ft / V))                     # tile size in voxels
tmp = Path(tempfile.mkdtemp(prefix="strip_", dir=a.tmp))
files = {}


def colour(p, c, m):
    return (np.asarray(getattr(p, c))[m] >> 8) if c in p.point_format.dimension_names else np.zeros(int(m.sum()), np.uint16)


read = kept = hit = 0
with laspy.open(a.las) as f:
    print(a.las, f.header.point_count, "points", flush=True)
    for i, p in enumerate(f.chunk_iterator(a.chunk)):
        if a.max_chunks and hit >= a.max_chunks:
            print(f"test mode: stopped after {hit} chunks on the strip ({i} read)", flush=True)
            break
        read += len(p)
        x, y, z = np.asarray(p.x), np.asarray(p.y), np.asarray(p.z)
        m = (x >= lo[0]) & (x <= hi[0]) & (y >= lo[1]) & (y <= hi[1])        # cheap box test first
        if m.any():
            d, _ = traj.query(np.stack([x[m], y[m]], 1), distance_upper_bound=a.near)
            m[m] = np.isfinite(d)
        if not m.any():
            print(f"chunk {i}: {read / 1e6:,.0f} M read, none near the track", flush=True)
            continue
        hit += 1
        dx, dy, dz = x[m] - origin[0], y[m] - origin[1], z[m] - origin[2]
        k = np.floor(np.stack([dx, dy, dz], 1) / V).astype(np.int64)
        _, new = np.unique(k, axis=0, return_index=True)
        P = np.stack([dx[new], dy[new], dz[new], np.asarray(p.intensity)[m][new],
                      colour(p, "red", m)[new], colour(p, "green", m)[new], colour(p, "blue", m)[new]], 1).astype(np.float32)
        C = np.asarray(p.classification)[m][new].astype(np.uint8)
        tk = (k[new, 0] // TV) * 1_000_000 + (k[new, 1] // TV)
        o = np.argsort(tk, kind="stable")
        tk, P, C = tk[o], P[o], C[o]
        keys, starts = np.unique(tk, return_index=True)
        for key, s, e in zip(keys, starts, np.r_[starts[1:], len(tk)]):
            if key not in files:
                files[key] = (open(tmp / f"{key}.pts", "ab"), open(tmp / f"{key}.cls", "ab"))
            files[key][0].write(P[s:e].tobytes()); files[key][1].write(C[s:e].tobytes())
        kept += len(P)
        if i % 5 == 0:
            print(f"chunk {i}: {read / 1e6:,.0f} M read, {kept / 1e6:,.1f} M kept so far", flush=True)
for fp, fc in files.values():
    fp.close(); fc.close()

# one point per voxel within each tile (tiles are whole voxels, so no voxel spans two tiles)
counts = {}
for key in sorted(files):
    P = np.fromfile(tmp / f"{key}.pts", np.float32).reshape(-1, 7)
    C = np.fromfile(tmp / f"{key}.cls", np.uint8)
    k = np.floor(P[:, :3].astype(np.float64) / V).astype(np.int64)
    _, u = np.unique(k, axis=0, return_index=True)
    u.sort()
    P[u].tofile(tmp / f"{key}.pts"); C[u].tofile(tmp / f"{key}.cls")
    counts[key] = len(u)
n = sum(counts.values())
print("strip:", n, "points in", len(counts), "tiles", flush=True)
if n == 0:
    shutil.rmtree(tmp)
    raise SystemExit(f"no points within {a.near} ft of the trajectory in {read:,} read: wrong LAS or trajectory?")

npy = tmp / "pts.npy"
out = npf.open_memmap(npy, mode="w+", dtype=np.float32, shape=(n, 7))
codes = np.empty(n, np.uint8)
at = 0
for key in sorted(counts):
    c = counts[key]
    out[at:at + c] = np.fromfile(tmp / f"{key}.pts", np.float32).reshape(-1, 7)
    codes[at:at + c] = np.fromfile(tmp / f"{key}.cls", np.uint8)
    os.remove(tmp / f"{key}.pts"); os.remove(tmp / f"{key}.cls")
    at += c
out.flush(); del out
np.save(tmp / "origin.npy", origin)
with zipfile.ZipFile(a.out, "w", zipfile.ZIP_STORED, allowZip64=True) as z:   # stored, so raw_memmap can map it
    z.write(npy, "pts.npy"); z.write(tmp / "origin.npy", "origin.npy")
np.save(a.out.replace(".npz", "") + "_codes_EVAL_ONLY.npy", codes)
shutil.rmtree(tmp)
print("saved", a.out, n, "points; origin", origin.round(2).tolist(), flush=True)
