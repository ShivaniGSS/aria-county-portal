"""Photo ruler for the pavement edge (Beaverton Rd): every edge method scored against the painted edge line used as a ruler.

The ruler (verify/edge_ruler.csv, built from blind reads of ground-rectified crops of the 2048-px cube faces in
~/aria-data/beaverton_raw): in each crop the reader marked the stripe's inner and outer edge and the asphalt's outer
edge. Asphalt past the paint centre = (edge - stripe outer) / (stripe width as read) x LiDAR stripe width + half the
LiDAR stripe width (paint_width_in from road_lines_steps.csv, 3.7 in where missing). Reads at 60+ px/ft only (pass 1, at
15-110 px/ft, showed that blur hides the narrow asphalt band: verify/edge_ruler_pass1.csv, section 1 below). Read 1 and
read 2 come from two independent 2.4-ft windows of the edge (non-overlapping, 2.6 ft apart, same photo: no second
stop sees these edges at 45+ px/ft). Reads with the edge not visible (no boundary, shadow, surface continuing past the
window) are left empty, never forced.

Scored, all as ft outward from the LiDAR edge-line paint centre: photo masks per edge (asphalt past the paint inside
one photo), photo local median (= the current published edge where there is paint), LiDAR trace (edges_lidar.py),
LiDAR brightness change (intensity orthoimage, where it shows), and constant offsets from the paint.
Then the edge step and the count at or over 2 in at each method, on all paved edges (verify/roadside_fix_check.csv).

usage (from pipeline/): .venv/bin/python verify/edge_ruler_check.py > verify/edge_ruler_check.out
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters import roadside_edges as rse  # noqa: E402

RUN = Path.home() / "aria-data/runs/beaverton_out"
V = HERE / "verify"
R = pd.read_csv(V / "edge_ruler.csv")
P1 = pd.read_csv(V / "edge_ruler_pass1.csv")
B = pd.read_csv(V / "roadside_fix_check.csv")
sec = np.load(RUN / "surface_sections_25ft.npz")
OFFS, CEN, CH = sec["offset_from_path_ft"], sec["centre_offset_ft"].astype(float), sec["chain_ft"].astype(float)
SG = {"L": -1, "R": 1}
q = lambda x: f"median {np.nanmedian(x):+.2f}, IQR {np.nanpercentile(x, 25):+.2f} to {np.nanpercentile(x, 75):+.2f}"  # noqa: E731

B["photo_mask"] = B.photo_width
B["photo_local"] = B.new_edge - B.paint
B["lidar_trace"] = B.traced - B.paint
B["lidar_bright"] = B.int_edge - B.paint
B["published"] = B.new_edge - B.paint
M = R.merge(B[["chain", "side", "paint", "photo_mask", "photo_local", "lidar_trace", "lidar_bright", "published", "step_new"]],
            on=["chain", "side"], how="left")
G = M[M.visible == "yes"].copy()

print(f"Beaverton Rd photo ruler: {len(R)} edges ({(R.side == 'L').sum()} LT, {(R.side == 'R').sum()} RT), "
      f"strata {R.stratum.value_counts().to_dict()}")
print(f"   measured {len(G)}, edge not visible {len(R) - len(G)}; read twice {int((R.n_reads == 2).sum())}, once {int((R.n_reads == 1).sum())}")
print(f"   views {q(R.view_px_per_ft)} px/ft (60+ only); stripe width as read {q(pd.concat([G.stripe_in1, G.stripe_in2]))} in, "
      f"LiDAR {q(R.paint_width_in)} in (read wider by the blur of the photo)")

print("\n1. PASS 1 (all resolutions, second read from another stop at 15-40 px/ft) - why only 60+ px/ft is used")
rows = []
for k in (1, 2):
    rows.append(pd.DataFrame(dict(v=P1[f"read{k}_ft"], stripe=P1[f"stripe_in{k}"], k=k)))
p1 = pd.concat(rows).dropna()
print(f"   pass 1 reads {len(p1)}: asphalt past the paint {q(p1.v)} ft")
b1 = P1.dropna(subset=["read1_ft", "read2_ft"])
print(f"   same edge, best view minus the second stop's blurrier view: {q(b1.read1_ft - b1.read2_ft)} ft (n {len(b1)});"
      " the narrow band merges into the stripe's blur, so low-resolution reads run short")
pp = P1.merge(R[["chain", "side", "ft"]], on=["chain", "side"], suffixes=("", "_r2"))
print(f"   pass-1 edges also in pass 2: {pp.ft_r2.notna().sum()}")

print("\n2. RULER REPEATABILITY (read 1 vs read 2, independent windows 2.6 ft apart)")
b = G.dropna(subset=["read1_ft", "read2_ft"])
d = b.read1_ft - b.read2_ft
print(f"   n {len(b)}: difference {q(d)} ft; |difference| median {d.abs().median():.2f}, 75% under {d.abs().quantile(.75):.2f},"
      f" 90% under {d.abs().quantile(.9):.2f} ft; within 0.15 ft: {np.mean(d.abs() <= 0.15):.0%}")
big = b[d.abs() > 0.4]
for r in big.itertuples():
    print(f"   |diff| > 0.4: {int(r.station // 100)}+{r.station % 100:05.2f} {'LT' if r.side == 'L' else 'RT'}  {r.read1_ft:.2f} vs {r.read2_ft:.2f}  "
          f"({r.note1} | {r.note2})")
small = d.abs() <= 0.4
print(f"   excluding those {len(big)} (one a paved apron in one window only; one an ambiguous read): r = {np.corrcoef(b.read1_ft[small], b.read2_ft[small])[0, 1]:.2f}, "
      f"|difference| median {d.abs()[small].median():.2f} ft; single-read precision about {d[small].std() / np.sqrt(2):.2f} ft (sd/sqrt 2)")
print(f"   by stripe-width ruler {q(G.ft)} ft; same reads in rectified ground ft (no stripe scaling) {q(G.ft_metric)} ft")

print("\n3. METHODS AGAINST THE RULER (ft past the paint centre; bias = method - ruler; MAE = median |method - ruler|)")
cands = [("photo masks, per edge", "photo_mask"), ("photo local median (500 ft)", "photo_local"), ("current published edge", "published"),
         ("LiDAR trace (edges_lidar.py)", "lidar_trace"), ("LiDAR brightness change", "lidar_bright")]
res = {}
for lab, col in cands:
    v = G[col]
    m = v.notna()
    e = (v - G.ft)[m]
    r = np.corrcoef(v[m], G.ft[m])[0, 1] if m.sum() > 3 else np.nan
    res[col] = (np.median(e), np.median(np.abs(e)), m.sum())
    print(f"   {lab:32s} n {m.sum():2d}  method median {np.median(v[m]):+.2f}  bias {np.median(e):+.2f}  MAE {np.median(np.abs(e)):.2f}  "
          f"within 0.25 ft {np.mean(np.abs(e) <= 0.25):.0%}  r {r:+.2f}")
    if col == "lidar_bright":
        mm = m
        print(f"      same {mm.sum()} edges, ruler median {G.ft[mm].median():+.2f}")
print("   (the current published edge IS the photo local median wherever there is LiDAR paint, which is every edge here)")
for c in (0.30, 0.40, 0.45, 0.50, 0.55, 0.80, 1.00):
    e = c - G.ft
    print(f"   paint + {c:.2f} ft (constant)              n {len(G):2d}  bias {np.median(e):+.2f}  MAE {np.median(np.abs(e)):.2f}  within 0.25 ft {np.mean(np.abs(e) <= 0.25):.0%}")
# leave-one-out calibrated constant: the honest score of 'paint + the ruler median'
loo = np.array([np.median(np.delete(G.ft.values, i)) for i in range(len(G))])
e = loo - G.ft.values
print(f"   paint + ruler median, leave-one-out (const {np.median(loo):.2f})  bias {np.median(e):+.2f}  MAE {np.median(np.abs(e)):.2f}  within 0.25 ft {np.mean(np.abs(e) <= 0.25):.0%}")
print("   by stratum (ruler median | trace bias | photo-local bias):")
for s, g in G.groupby("stratum"):
    print(f"     {s:9s} n {len(g):2d}  ruler {g.ft.median():+.2f}  trace {np.median(g.lidar_trace - g.ft):+.2f}  photo local {np.median(g.photo_local - g.ft):+.2f}"
          f"  photo mask {np.median(g.photo_mask - g.ft):+.2f}")
for s, g in G.groupby("side"):
    print(f"     side {s}    n {len(g):2d}  ruler {g.ft.median():+.2f}  trace {np.median(g.lidar_trace - g.ft):+.2f}  photo local {np.median(g.photo_local - g.ft):+.2f}")
print("   the ruler varies edge to edge (" + q(G.ft) + "); does any method follow it? r above. Edge-by-edge correlation:")
print(f"     ruler vs photo mask r = {G[['ft', 'photo_mask']].corr().iloc[0, 1]:+.2f}, vs trace r = {G[['ft', 'lidar_trace']].corr().iloc[0, 1]:+.2f}, "
      f"vs photo local r = {G[['ft', 'photo_local']].corr().iloc[0, 1]:+.2f}")


# ---------------------------------------------------------------------------------------------------- the edge step
def side_prof(chain, s):
    j = int(np.argmin(np.abs(CH - chain)))
    o = SG[s] * (OFFS - CEN[j])
    z = sec["z_ft"][j]
    m = np.isfinite(z) & (o > 0)
    i = np.argsort(o[m])
    return o[m][i], z[m][i]


def step(chain, s, e):
    o, z = side_prof(chain, s)
    return rse.step_at(o, z, e)[0] if np.isfinite(e) and len(o) > 20 else np.nan


print("\n4. EDGE STEP AT THE RULER EDGES (in; + = pavement above the ground)")
G["step_ruler"] = [step(r.chain, r.side, r.paint + r.ft) for r in G.itertuples()]
G["step_trace"] = [step(r.chain, r.side, r.paint + r.lidar_trace) for r in G.itertuples()]
G["step_c"] = [step(r.chain, r.side, r.paint + 0.45) for r in G.itertuples()]
for lab, col in [("current published (photo local median)", "step_new"), ("at the ruler edge", "step_ruler"), ("at the LiDAR trace", "step_trace"),
                 ("at paint + 0.45 ft", "step_c")]:
    v = G[col].astype(float)
    print(f"   {lab:40s} n {v.notna().sum():2d}  {q(v)};  at or over 2 in: {int((v >= 2).sum())}")
dd = (G.step_new - G.step_ruler).abs()
print(f"   |published step - step at the ruler edge|: {q(dd)} in; over 0.5 in at {np.mean(dd > 0.5):.0%}")
nr = G[G.stratum == "near2in"]
print(f"   near-2-in stratum (n {len(nr)}): published {q(nr.step_new)} -> at the ruler edge {q(nr.step_ruler)}; "
      f"at or over 2 in {int((nr.step_new >= 2).sum())} -> {int((nr.step_ruler >= 2).sum())}")

print("\n5. WHOLE ROAD, step at or over 2 in under each edge method (paved edges with LiDAR paint, roadside_fix_check.csv)")
P = B.dropna(subset=["paint"]).copy()
for lab, col in [("current published (photo local median)", None), ("LiDAR trace", "lidar_trace"), ("paint + 0.40 ft", 0.40),
                 ("paint + 0.45 ft", 0.45), ("paint + 0.50 ft", 0.50), ("paint + 0.55 ft", 0.55), ("paint + 0.80 ft", 0.80)]:
    if col is None:
        v = P.step_new.astype(float)
    else:
        off = P[col] if isinstance(col, str) else col
        v = pd.Series([step(r.chain, r.side, r.paint + (getattr(r, col) if isinstance(col, str) else col)) for r in P.itertuples()], index=P.index)
    print(f"   {lab:40s} n {v.notna().sum():4d}  {q(v)};  at or over 2 in: {int((v >= 2).sum()):3d} ({np.mean(v.dropna() >= 2):.1%})")
