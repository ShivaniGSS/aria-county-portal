"""What the portal's 3D engineer's view loads: an intensity orthoimage of the corridor and point-cloud tiles.

usage: web_export.py <road> <track> [--voxel-ft 0.35] [--points-near 60] [--tile-ft 250]

Run in the run_road work folder after the strip and ground steps (it reads raw_reduced/<short>_tNN.npz, its
_ground.npy and v7_common.smooth_path / stations exactly as profile_metrics.py does). Writes inventory/<road>/web/:

intensity/NNNN.png + intensity_index.json  (expected ~55 MB for Beaverton: 4.6 MB per 1,937 ft on Caledonia)
  The corridor in the drive's own frame: the smoothed path sampled every 1 ft ("chain"), offsets at right angles
  (positive = right of travel). Each tile covers 250 ft of chain and -80..+80 ft of offset at 0.25 ft per pixel:
  1000 x 640 px, 8-bit grey + alpha ("LA" PNG; alpha 0 = no ground point there).
    pixel (u, v), u = 0..999 along, v = 0..639 across:  chain = chain_from + (u + 0.5) * 0.25,
                                                         offset = -80 + (v + 0.5) * 0.25   (v = 0 is the left edge)
  Grey = mean LiDAR intensity of the ground points in the cell, stretched per 100 ft of chain between that block's
  2nd and 98th percentile, so paint and asphalt read the same everywhere; one-cell holes between scan lines are
  filled from their neighbours (twice), nothing beyond. The index gives, per tile, chain_from/to, the offset range,
  the four corners (lon/lat) and a path row every 5 ft: [chain, x, y, nx, ny, lon, lat] with x, y absolute
  EPSG:3435 ft and (nx, ny) the unit right-normal, so the app can place every pixel exactly (pixel = path point +
  offset * normal; corners alone are only right on straight road).

points/NNNN.bin + points_index.json  (expected ~230 MB for Beaverton; Caledonia drive 1 at 0.3 ft gave 26 MB per 1,937 ft)
  Every point (ground and above ground) within 60 ft of the path, voxel-decimated to 0.35 ft (one point per voxel,
  the highest), cut into the same 250-ft chain tiles. Little-endian binary:
    bytes  0-7   magic b"ARIAPT1\\0"
    bytes  8-11  uint32 count n
    bytes 12-15  uint32 flags: bit 0 = colour is the LAS RGB (else intensity grey)
    bytes 16-39  float64 origin x, y, z   (EPSG:3435 ft; x, y = the tile's path midpoint, z = the tile's lowest point)
    then         int16 [n * 3]  x, y, z offsets from the origin in centi-feet, interleaved (x east, y north, z up)
    then         uint8 [n * 3]  r, g, b
    then         uint8 [n]      class: 0 = ground (cloth simulation), 1 = above ground
  In the browser: new Int16Array(buf, 40, 3 * n), new Uint8Array(buf, 40 + 6 * n, 3 * n), new Uint8Array(buf, 40 + 9 * n, n).
  The index lists per tile: file, chain_from/to, origin, count, bytes, flags, bbox lon/lat.
"""
import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy import ndimage
from scipy.spatial import cKDTree

sys.path.insert(0, ".")
from v7_common import ROADS, raw_memmap, smooth_path, stations  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("road"); ap.add_argument("track", type=int)
ap.add_argument("--voxel-ft", type=float, default=0.35)
ap.add_argument("--points-near", type=float, default=60.0)
ap.add_argument("--tile-ft", type=int, default=250)
ap.add_argument("--chunk", type=int, default=10_000_000)
a = ap.parse_args()

road, t = a.road, a.track
D = Path("inventory") / road / "web"
if D.exists():
    shutil.rmtree(D)
(D / "intensity").mkdir(parents=True); (D / "points").mkdir()
src = f"raw_reduced/{ROADS[road]['short']}_t{t:02d}.npz"
P = raw_memmap(src)
ground = np.load(src.replace(".npz", "_ground.npy"), mmap_mode="r")
O3 = np.load(src)["origin"]
O = stations(road)[["x", "y"]].iloc[0].to_numpy(float)
shift = O3[:2] - O                                   # strip origin vs path origin (both the first station)
PP, TT, NN = smooth_path(road, t)                    # offsets from O, 1-ft rows
NC = len(PP)
tree = cKDTree(PP)
to_ll = Transformer.from_crs(3435, 4326, always_xy=True)

PX, OFF = 0.25, 80.0
NU, NV = int(round(1 / PX)), int(round(2 * OFF / PX))          # rows per ft, columns
ROWS = NC * NU
isum = np.zeros(ROWS * NV, np.float32)
icnt = np.zeros(ROWS * NV, np.uint16)
TF = a.tile_ft
NT = int(np.ceil(NC / TF))
tmp = Path(tempfile.mkdtemp(prefix="web_", dir="."))
files = [open(tmp / f"{k:04d}.f32", "wb") for k in range(NT)]
has_rgb = False
print(f"{src}: {len(P):,} points; path {NC} ft; {NT} tiles of {TF} ft", flush=True)

for s in range(0, len(P), a.chunk):
    p = np.asarray(P[s:s + a.chunk])
    g = np.asarray(ground[s:s + a.chunk])
    xy = p[:, :2].astype(np.float64) + shift
    d, i = tree.query(xy, distance_upper_bound=OFF + 2)
    ok = np.isfinite(d)
    i = np.where(ok, i, 0)
    rel = xy - PP[i]
    along = i + np.einsum("ij,ij->i", rel, TT[i])
    off = np.einsum("ij,ij->i", rel, NN[i])
    ok &= (along >= 0) & (along < NC) & (np.abs(off) < OFF)
    # intensity grid: ground points only
    m = ok & g
    if m.any():
        r = (along[m] * NU).astype(np.int64)
        c = ((off[m] + OFF) / PX).astype(np.int64).clip(0, NV - 1)
        k = r * NV + c
        lo, hi = int(k.min()), int(k.max()) + 1
        isum[lo:hi] += np.bincount(k - lo, p[m, 3], hi - lo).astype(np.float32)
        icnt[lo:hi] += np.minimum(np.bincount(k - lo, minlength=hi - lo), 65535 - icnt[lo:hi]).astype(np.uint16)
    # point tiles: everything within points_near ft, kept on disk until each tile is decimated
    m = ok & (np.abs(off) <= a.points_near)
    if m.any():
        has_rgb |= bool((p[m, 4:7] > 0).any())
        tile = (along[m] // TF).astype(np.int64)
        rec = np.c_[xy[m] + O, p[m, 2:3] + O3[2], p[m, 3:7], g[m]].astype(np.float32)
        o = np.argsort(tile, kind="stable")
        tile, rec = tile[o], rec[o]
        for k in np.unique(tile):
            sl = rec[np.searchsorted(tile, k):np.searchsorted(tile, k, "right")]
            files[k].write(sl.tobytes())
    print(f"  {min(s + a.chunk, len(P)):,} points read", flush=True)
for f in files:
    f.close()

# ---- intensity tiles
mean = np.where(icnt > 0, isum / np.maximum(icnt, 1), np.nan).reshape(ROWS, NV)
del isum, icnt
BLK = 100 * NU
grey = np.full((ROWS, NV), np.nan, np.float32)
for b0 in range(0, ROWS, BLK):
    blk = mean[b0:b0 + BLK]
    v = blk[np.isfinite(blk)]
    if v.size < 50:
        continue
    lo, hi = np.percentile(v, [2, 98])
    grey[b0:b0 + BLK] = np.clip((blk - lo) / max(hi - lo, 1e-6), 0, 1) * 255
for _ in range(2):                                   # one-cell holes between scan lines
    have = np.isfinite(grey)
    s3 = ndimage.uniform_filter(np.where(have, grey, 0), 3) * 9
    c3 = ndimage.uniform_filter(have.astype(np.float32), 3) * 9
    fill = ~have & (c3 >= 3)
    grey[fill] = s3[fill] / c3[fill]


def path_row(ch):
    i = int(np.clip(round(ch), 0, NC - 1))
    x, y = PP[i] + O
    lon, lat = to_ll.transform(x, y)
    return [round(float(ch), 1), round(float(x), 3), round(float(y), 3), round(float(NN[i, 0]), 5), round(float(NN[i, 1]), 5), round(lon, 7), round(lat, 7)]


itiles, isize = [], 0
for k in range(NT):
    c0, c1 = k * TF, min(NC, (k + 1) * TF)
    tile = grey[c0 * NU:c1 * NU]
    if not np.isfinite(tile).any():
        continue
    img = np.zeros((NV, TF * NU, 2), np.uint8)                          # rows = across (v), cols = along (u)
    tt = tile.T
    img[:, :tt.shape[1], 0] = np.nan_to_num(tt, nan=0).astype(np.uint8)
    img[:, :tt.shape[1], 1] = np.where(np.isfinite(tt), 255, 0)
    fn = D / "intensity" / f"{k:04d}.png"
    Image.fromarray(img, "LA").save(fn, optimize=True)
    isize += fn.stat().st_size
    corners = []
    for ch, o in ((c0, -OFF), (c1, -OFF), (c1, OFF), (c0, OFF)):
        i = int(np.clip(ch, 0, NC - 1))
        x, y = PP[i] + o * NN[i] + O
        corners.append([round(v, 7) for v in to_ll.transform(x, y)])
    itiles.append(dict(file=f"intensity/{k:04d}.png", chain_from=c0, chain_to=c1, offset_min=-OFF, offset_max=OFF, px_ft=PX,
                       width=TF * NU, height=NV, corners_lonlat=corners, rows=[path_row(ch) for ch in range(c0, c1 + 1, 5)]))
json.dump(dict(road=road, track=t, frame="drive's smoothed path, 1-ft chain; offsets positive right of travel", crs="EPSG:3435",
               px_ft=PX, tile_ft=TF, tiles=itiles), open(D / "intensity_index.json", "w"))
print(f"intensity: {len(itiles)} tiles, {isize / 1e6:.1f} MB", flush=True)
del grey, mean

# ---- point tiles
V = a.voxel_ft
ptiles, psize, ptotal = [], 0, 0
for k in range(NT):
    raw = np.fromfile(tmp / f"{k:04d}.f32", np.float32)
    if raw.size == 0:
        continue
    q = raw.reshape(-1, 8).astype(np.float64)                # x y z intensity r g b ground
    vk = np.floor(q[:, :3] / V).astype(np.int64)
    key = (vk[:, 0] - vk[:, 0].min()) * 10**12 + (vk[:, 1] - vk[:, 1].min()) * 10**6 + (vk[:, 2] - vk[:, 2].min())
    o = np.lexsort((-q[:, 2], key))                          # within a voxel the highest first
    q, key = q[o], key[o]
    q = q[np.r_[True, key[1:] != key[:-1]]]
    c0 = k * TF
    mid = PP[int(np.clip(c0 + TF // 2, 0, NC - 1))] + O
    org = np.array([mid[0], mid[1], np.floor(q[:, 2].min())])
    xyz = np.round((q[:, :3] - org) * 100)
    keep = (np.abs(xyz) < 32767).all(1)
    q, xyz = q[keep], xyz[keep].astype(np.int16)
    if has_rgb:
        rgb = q[:, 4:7].clip(0, 255).astype(np.uint8)
    else:
        lo, hi = np.percentile(q[:, 3], [2, 98])
        gv = (np.clip((q[:, 3] - lo) / max(hi - lo, 1e-6), 0, 1) * 255).astype(np.uint8)
        rgb = np.repeat(gv[:, None], 3, 1)
    cls = np.where(q[:, 7] > 0, 0, 1).astype(np.uint8)
    n = len(q)
    fn = D / "points" / f"{k:04d}.bin"
    with open(fn, "wb") as f:
        f.write(b"ARIAPT1\0")
        f.write(np.array([n, 1 if has_rgb else 0], "<u4").tobytes())
        f.write(org.astype("<f8").tobytes())
        f.write(xyz.astype("<i2").tobytes()); f.write(rgb.tobytes()); f.write(cls.tobytes())
    b = fn.stat().st_size
    lon, lat = to_ll.transform(q[:, 0], q[:, 1])
    ptiles.append(dict(file=f"points/{k:04d}.bin", chain_from=c0, chain_to=min(NC, c0 + TF), origin=[round(v, 3) for v in org.tolist()],
                       count=n, bytes=b, flags=1 if has_rgb else 0,
                       bbox_lonlat=[round(float(lon.min()), 7), round(float(lat.min()), 7), round(float(lon.max()), 7), round(float(lat.max()), 7)]))
    psize += b; ptotal += n
    (tmp / f"{k:04d}.f32").unlink()
shutil.rmtree(tmp)
json.dump(dict(road=road, track=t, crs="EPSG:3435", voxel_ft=V, near_ft=a.points_near, colour="LAS RGB" if has_rgb else "intensity grey",
               format="ARIAPT1: header 40 B; int16 xyz centi-ft from origin; uint8 rgb; uint8 class (0 ground, 1 above)", tiles=ptiles),
          open(D / "points_index.json", "w"))
print(f"points: {len(ptiles)} tiles, {ptotal:,} points, {psize / 1e6:.1f} MB, colour {'LAS RGB' if has_rgb else 'intensity grey'}", flush=True)
print(f"web export total {(isize + psize) / 1e6:.1f} MB in {D}", flush=True)
