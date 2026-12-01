"""The strip as a point cloud the portal can stream: LAZ, then COPC when PDAL is available.

usage: make_copc.py <strip.npz> <out.laz> [--pdal /path/to/pdal]

Classification is our own cloth-simulation ground (2) vs everything else (1), not the vendor's codes. Coordinates are
the strip's: EPSG:3435, US survey ft. With PDAL, writes <out>.copc.laz beside the LAZ (COPC = cloud-optimised point
cloud, read in pieces over HTTP range requests); without it, the LAZ alone (convert later with `pdal translate`).
"""
import argparse
import subprocess
import sys

import laspy
import numpy as np

sys.path.insert(0, ".")
from v7_common import raw_memmap  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("strip"); ap.add_argument("out"); ap.add_argument("--pdal", default=None)
a = ap.parse_args()
P = raw_memmap(a.strip)
O = np.load(a.strip)["origin"]
ground = np.load(a.strip.replace(".npz", "_ground.npy"), mmap_mode="r")
h = laspy.LasHeader(point_format=7, version="1.4")
h.scales = np.array([0.01, 0.01, 0.01]); h.offsets = np.round(O, 0)
h.add_crs(__import__("pyproj").CRS.from_epsg(3435))
with laspy.open(a.out, mode="w", header=h) as w:
    for s in range(0, len(P), 10_000_000):
        p = np.asarray(P[s:s + 10_000_000]); g = np.asarray(ground[s:s + 10_000_000])
        r = laspy.ScaleAwarePointRecord.zeros(len(p), header=h)
        r.x, r.y, r.z = p[:, 0] + O[0], p[:, 1] + O[1], p[:, 2] + O[2]
        r.intensity = np.clip(p[:, 3], 0, 65535).astype(np.uint16)
        r.red, r.green, r.blue = (np.clip(p[:, c], 0, 255).astype(np.uint16) << 8 for c in (4, 5, 6))
        r.classification = np.where(g, 2, 1).astype(np.uint8)
        w.write_points(r)
print("wrote", a.out, len(P), "points", flush=True)
if a.pdal:
    copc = a.out.replace(".laz", ".copc.laz")
    subprocess.run([a.pdal, "translate", a.out, copc, "--writer", "writers.copc"], check=True)
    print("wrote", copc, flush=True)
