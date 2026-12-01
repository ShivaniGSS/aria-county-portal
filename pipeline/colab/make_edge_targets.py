"""Writes aria_lidar/edge_targets_beaverton.csv for edge_material.py: one row per 25-ft section and side with LiDAR
edge-line paint (verify/roadside_fix_check.csv), the paint centre in EPSG:3435 and the outward / along unit vectors.

usage (from pipeline/): .venv/bin/python colab/make_edge_targets.py
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters.lidar_surface import Frame  # noqa: E402
from aria.lrs import Road  # noqa: E402

RUN = Path.home() / "aria-data/runs/beaverton_out"
D = HERE.parent / "data/boone-il/roads/beaverton-rd"
road = Road("beaverton-rd", json.loads((D / "road.json").read_text())["records"][0]["stations"])
fr = Frame(road, RUN / "beaverton_T4.csv", 4)
sec = np.load(RUN / "surface_sections_25ft.npz")
CH, CEN = sec["chain_ft"].astype(float), sec["centre_offset_ft"].astype(float)
B = pd.read_csv(HERE / "verify/roadside_fix_check.csv").dropna(subset=["paint"])
rows = []
for r in B.itertuples():
    j = int(np.argmin(np.abs(CH - r.chain)))
    sg = -1 if r.side == "L" else 1
    i = int(round(r.chain))
    x, y = fr.P[i] + (CEN[j] + sg * r.paint) * fr.N[i]
    t = fr.P[min(i + 1, len(fr.P) - 1)] - fr.P[max(i - 1, 0)]
    t /= np.linalg.norm(t)
    n = sg * fr.N[i] / np.linalg.norm(fr.N[i])
    rows.append(dict(edge_id=f"{int(r.chain):05d}{r.side}", chain=r.chain, side=r.side, station=r.station, x=round(x, 3), y=round(y, 3),
                     nx=round(n[0], 6), ny=round(n[1], 6), ax=round(t[0], 6), ay=round(t[1], 6), paint_from_centre_ft=round(r.paint, 3)))
out = Path(__file__).resolve().parent / "aria_lidar/edge_targets_beaverton.csv"
pd.DataFrame(rows).to_csv(out, index=False)
print(out, len(rows), "edges")
