"""Ingest the Colab material-edge run (colab/aria_lidar/edge_material.py, notebook section E) and score it against the
photo ruler (verify/edge_ruler.csv) and the other edge methods; then the edge step at the material edge, from the
25-ft sections and from the 0.1-ft cross-sections (which resolve a lip narrower than 0.5 ft).

usage (from pipeline/): .venv/bin/python verify/edge_material_ingest.py [<dir with edge_material.csv + edge_material_fine.npz>]
  default dir ~/aria-data/runs/beaverton_out. Prints a report (save it as verify/edge_material_ingest.out) and writes
  verify/edge_material_scored.csv (one row per edge). Reads only; changes no published data.

All edge positions are ft outward from the LiDAR edge-line paint centre (the ruler's frame). Steps in inches, + =
pavement above the ground. Fine-section step: a line through the pavement 0.2-2.5 ft inside the edge and one through
the ground 0.2-1.5 ft outside, their gap at the edge. Lip: the largest drop between 0.1-ft bins 0.2 ft apart within
0.25 ft of the edge, less what the measured ground fall alone would give over 0.2 ft.
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters import roadside_edges as rse  # noqa: E402

RUN = Path.home() / "aria-data/runs/beaverton_out"
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else RUN
V = HERE / "verify"
if not (SRC / "edge_material.csv").exists():
    sys.exit(f"{SRC}/edge_material.csv not found: run notebook section E (E1-E3) and download My Drive/ARIA/beaverton_edge/ here")
E = pd.read_csv(SRC / "edge_material.csv")
F = np.load(SRC / "edge_material_fine.npz", allow_pickle=True)
TC = (F["t_edges"][:-1] + F["t_edges"][1:]) / 2
row = {e: k for k, e in enumerate(F["edge_id"])}
B = pd.read_csv(V / "roadside_fix_check.csv").dropna(subset=["paint"])
R = pd.read_csv(V / "edge_ruler.csv")
sec = np.load(RUN / "surface_sections_25ft.npz")
OFFS, CEN, CH = sec["offset_from_path_ft"], sec["centre_offset_ft"].astype(float), sec["chain_ft"].astype(float)
SG = {"L": -1, "R": 1}
q = lambda x: f"median {np.nanmedian(x):+.2f}, IQR {np.nanpercentile(x, 25):+.2f} to {np.nanpercentile(x, 75):+.2f}" if np.isfinite(x).any() else "n/a"  # noqa: E731


def section_step(chain, s, e):
    j = int(np.argmin(np.abs(CH - chain)))
    o, z = SG[s] * (OFFS - CEN[j]), sec["z_ft"][j]
    m = np.isfinite(z) & (o > 0)
    i = np.argsort(o[m])
    return rse.step_at(o[m][i], z[m][i], e)[0] if np.isfinite(e) and m.sum() > 20 else np.nan


def fine_step(eid, e):
    """(step in, lip in, ground fall %) at e ft from the paint centre, from the 0.1-ft cross-section"""
    if eid not in row or not np.isfinite(e):
        return np.nan, np.nan, np.nan
    z = F["z"][row[eid]].astype(float)
    ok = np.isfinite(z)
    ip, op = ok & (TC >= e - 2.5) & (TC <= e - 0.2), ok & (TC >= e + 0.2) & (TC <= e + 1.5)
    if ip.sum() < 5 or op.sum() < 5:
        return np.nan, np.nan, np.nan
    pi, po = np.polyfit(TC[ip], z[ip], 1), np.polyfit(TC[op], z[op], 1)
    stp = (np.polyval(pi, e) - np.polyval(po, e)) * 12
    w = np.where(ok & (TC >= e - 0.25) & (TC <= e + 0.05))[0]
    drops = [z[j] - z[j + 2] for j in w if j + 2 < len(z) and np.isfinite(z[j + 2])]
    lip = (max(drops) + po[0] * 0.2) * 12 if drops else np.nan          # po[0] < 0 on a falling ground
    return stp, lip, -po[0] * 100


E["chain"] = E.chain.astype(float)
M = E.merge(B[["chain", "side", "paint", "photo_width", "new_edge", "traced", "int_edge", "step_new"]], on=["chain", "side"], how="left")
M["photo_local"] = M.new_edge - M.paint
M["lidar_trace"] = M.traced - M.paint
M["lidar_bright"] = M.int_edge - M.paint
ok = M.quality.eq("ok")
print(f"material edge run: {len(M)} edges; {ok.sum()} with a material edge ({ok.mean():.0%}); quality {M.quality.value_counts().to_dict()}")
print(f"   points per edge {q(M.n_points)}; density {q(M.density_per_ft2)} per ft2; features used {M.features_used.value_counts().to_dict()}")
print(f"   paint re-measured: width {q(M.paint_width_in)} in (road_lines_steps 3.6-3.9); centre vs supplied {q(M.paint_centre_ft)} ft")
print(f"   separation asphalt vs strip (x noise): intensity {q(M.intensity_separation)}, roughness {q(M.roughness_separation)}")
print(f"   asphalt past the paint, material edge: {q(M.edge_material_ft[ok])} ft (from the supplied paint centre); "
      f"intensity alone {q(M.edge_intensity_ft)}, roughness alone {q(M.edge_roughness_ft)}")
for lab, col in (("photo masks per edge", "photo_width"), ("photo local / published", "photo_local"), ("LiDAR trace", "lidar_trace"), ("LiDAR brightness", "lidar_bright")):
    m = ok & M[col].notna()
    if m.sum() > 3:
        print(f"   vs {lab:24s} n {m.sum():4d}  r = {np.corrcoef(M.edge_material_ft[m], M[col][m])[0, 1]:+.2f}  material - it: {q((M.edge_material_ft - M[col])[m])}")

print("\nAGAINST THE PHOTO RULER (verify/edge_ruler.csv; bias = method - ruler, MAE = median |method - ruler|)")
G = R[R.visible == "yes"].merge(M, on=["chain", "side"], how="left")
for lab, col in (("material edge (this run)", "edge_material_ft"), ("material, intensity only", "edge_intensity_ft"),
                 ("material, roughness only", "edge_roughness_ft"), ("material, re-measured paint centre", "asphalt_past_paint_ft"),
                 ("photo local / published", "photo_local"), ("LiDAR trace", "lidar_trace"), ("paint + 0.45 ft", None)):
    v = pd.Series(0.45, index=G.index) if col is None else G[col]
    m = v.notna() & G.ft.notna()
    if m.sum() == 0:
        print(f"   {lab:36s} n  0"); continue
    e = (v - G.ft)[m]
    r = np.corrcoef(v[m], G.ft[m])[0, 1] if col and m.sum() > 3 else np.nan
    print(f"   {lab:36s} n {m.sum():2d}  bias {np.median(e):+.2f}  MAE {np.median(np.abs(e)):.2f}  within 0.25 ft {np.mean(np.abs(e) <= 0.25):.0%}  r {r:+.2f}")
print("   the material edge should replace paint + 0.45 only if its MAE is lower AND r > ~0.4 (it follows the edge-to-edge variation)")

print("\nEDGE STEP (in)")
M["e_mat"] = M.edge_material_ft
M["step_sec_mat"] = [section_step(r.chain, r.side, r.paint + r.e_mat) if np.isfinite(r.paint) else np.nan for r in M.itertuples()]
M["step_sec_045"] = [section_step(r.chain, r.side, r.paint + 0.45) if np.isfinite(r.paint) else np.nan for r in M.itertuples()]
fs = [fine_step(r.edge_id, r.e_mat) for r in M.itertuples()]
M["step_fine_mat"], M["lip_fine_mat"], M["fall_fine_mat"] = zip(*fs) if fs else ([], [], [])
fs = [fine_step(r.edge_id, 0.45) for r in M.itertuples()]
M["step_fine_045"], M["lip_fine_045"], _ = zip(*fs) if fs else ([], [], [])
for lab, col in (("published (photo local median, 25-ft sections)", "step_new"), ("paint + 0.45 ft, 25-ft sections", "step_sec_045"),
                 ("material edge, 25-ft sections", "step_sec_mat"), ("paint + 0.45 ft, 0.1-ft section", "step_fine_045"),
                 ("material edge, 0.1-ft section", "step_fine_mat"), ("lip at the material edge (0.2 ft)", "lip_fine_mat"),
                 ("lip at paint + 0.45 ft (0.2 ft)", "lip_fine_045")):
    v = M[col].astype(float)
    print(f"   {lab:48s} n {v.notna().sum():4d}  {q(v)};  at or over 2 in: {int((v >= 2).sum()):3d}")
d = (M.step_fine_mat - M.step_sec_mat).astype(float)
print(f"   0.1-ft minus 25-ft-section step at the same edge: {q(d)} in (the 25-ft sections are 0.5-ft resolution)")
M.to_csv(V / "edge_material_scored.csv", index=False, float_format="%.4f")
print("\nwrote verify/edge_material_scored.csv")
