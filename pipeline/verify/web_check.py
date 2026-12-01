"""Checks on the Colab web export (intensity image and point tiles) before the portal uses it.

1. Placement of the intensity image: at every painted-marking vertex the portal already has, find the brightest
   cross-offset within +-3 ft in the image. The median of that shift is how far the image sits from the markings
   (should be about 0), and the share of vertices brighter than the asphalt 3 ft either side says paint shows.
2. Heights of the point tiles: median ground-point height within 1.5 ft of the centre line, every 100 ft, against
   the portal profile's crown height there (same LiDAR, so the difference should be about 0).
usage: python verify/web_check.py <road dir with web/, road.json, markings.json, profile.json>
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy.spatial import cKDTree

R = Path(sys.argv[1])
W = R / "web"
fwd = Transformer.from_crs(4326, 3435, always_xy=True)
ii = json.loads((W / "intensity_index.json").read_text())

# the drive's path every 5 ft, from the index: chain, x, y, nx, ny
rows = np.array([r[:5] for t in ii["tiles"] for r in t["rows"]])
rows = rows[np.unique(rows[:, 0], return_index=True)[1]]
tree = cKDTree(rows[:, 1:3])
imgs = {}


def grey(chain, off):
    """grey value (nan where no ground) at chain/offset in the image"""
    k = int(chain // ii["tile_ft"])
    t = next((t for t in ii["tiles"] if t["chain_from"] <= chain < t["chain_to"]), None)
    if t is None:
        return np.nan
    if k not in imgs:
        imgs[k] = np.asarray(Image.open(W / t["file"]))
    a = imgs[k]
    u, v = int((chain - t["chain_from"]) / ii["px_ft"]), int((off - t["offset_min"]) / ii["px_ft"])
    if not (0 <= u < a.shape[1] and 0 <= v < a.shape[0]) or a[v, u, 1] == 0:
        return np.nan
    return float(a[v, u, 0])


def to_chain(x, y):
    """chain and offset of a point, from the nearest path row (tangent from its neighbours)"""
    _, i = tree.query([x, y])
    i = int(np.clip(i, 1, len(rows) - 2))
    nx, ny = rows[i, 3], rows[i, 4]
    tx, ty = ny, -nx                                     # right normal rotated back to the tangent
    dx, dy = x - rows[i, 1], y - rows[i, 2]
    return rows[i, 0] + dx * tx + dy * ty, dx * nx + dy * ny


# ---- 1. markings
m = json.loads((R / "markings.json").read_text())["records"]
shift, bright, n = [], 0, 0
by_kind = {}
for rec in m:
    c = np.asarray(rec["geometry"]["coordinates"])
    # resample the polyline every 10 ft so long straight runs count by length, not by vertex
    x, y = fwd.transform(c[:, 0], c[:, 1])
    d = np.r_[0, np.cumsum(np.hypot(np.diff(x), np.diff(y)))]
    for s in np.arange(0, d[-1], 10):
        ch, off = to_chain(np.interp(s, d, x), np.interp(s, d, y))
        prof = np.array([grey(ch, off + o) for o in np.arange(-3, 3.01, 0.25)])
        if np.isnan(prof).sum() > 4:
            continue
        n += 1
        j = np.nanargmax(prof)
        shift.append(-3 + j * 0.25)
        on = np.nanmax(prof[10:15])                      # within +-0.5 ft of the marking
        side = np.nanmedian(np.r_[prof[:3], prof[-3:]])  # 2.5-3 ft either side
        hit = on > side + 20
        bright += hit
        k = rec["type"].split("_")[0]
        by_kind.setdefault(k, [0, 0]); by_kind[k][0] += 1; by_kind[k][1] += hit
shift = np.array(shift)
print(f"markings: {n} points every 10 ft on {len(m)} markings")
print(f"  brightest cross-offset vs the marking: median {np.median(shift):+.2f} ft, middle 80% {np.percentile(shift, 10):+.2f} to {np.percentile(shift, 90):+.2f} ft")
print(f"  paint brighter than the asphalt 2.5-3 ft away: {bright / n:.0%}  " + ", ".join(f"{k} {h / t:.0%} of {t}" for k, (t, h) in by_kind.items()))

# ---- 2. heights
pi = json.loads((W / "points_index.json").read_text())
road = json.loads((R / "road.json").read_text())["records"][0]
c = np.asarray(road["geometry"]["coordinates"])
cx, cy = fwd.transform(c[:, 0], c[:, 1])
cd = np.r_[0, np.cumsum(np.hypot(np.diff(cx), np.diff(cy)))]
prof = json.loads((R / "profile.json").read_text())["records"]
G = []
for t in pi["tiles"]:
    b = (W / t["file"]).read_bytes()
    n = int(np.frombuffer(b, np.uint32, 1, 8)[0]); org = np.array(t["origin"], float)   # the index origin carries the datum tie; the .bin header does not
    xyz = np.frombuffer(b, np.int16, 3 * n, 40).reshape(-1, 3) / 100 + org
    cls = np.frombuffer(b, np.uint8, n, 40 + 9 * n)
    G.append(xyz[cls == 0])
G = np.concatenate(G)
gt = cKDTree(G[:, :2])
diff = []
for p in prof:
    if p["station_ft"] % 100 > 25 or p.get("crown_z_ft") is None:
        continue
    s = p["station_ft"] * cd[-1] / road["length_ft"]
    i = gt.query_ball_point([np.interp(s, cd, cx), np.interp(s, cd, cy)], 1.5)
    if len(i) >= 5:
        diff.append(np.median(G[i, 2]) - p["crown_z_ft"])
diff = np.array(diff)
print(f"heights: {len(diff)} stations; point tiles minus portal crown: median {np.median(diff):+.2f} ft, "
      f"middle 80% {np.percentile(diff, 10):+.2f} to {np.percentile(diff, 90):+.2f} ft")
