"""Pavement check (docs/pavement.md): is the IRI biased low, where are the bumps, how good are the distress and PASER
ratings. Re-runs everything from the Colab run folder, the web point tiles (read only) and pavement_reviews/.

usage: pipeline/.venv/bin/python pipeline/verify/pavement_check.py [RUN_DIR] > pipeline/verify/pavement_check.out
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline"))
from aria.adapters import distresses as ds  # noqa: E402
from aria.adapters import point_profile as pp  # noqa: E402
from aria.adapters import ratings as rt  # noqa: E402
from aria.adapters.lidar_surface import Frame  # noqa: E402
from aria.lrs import Road  # noqa: E402

RUN = Path(sys.argv[1] if len(sys.argv) > 1 else Path.home() / "aria-data/runs/beaverton_out")
TRAJ = RUN / "beaverton_T4.csv"
RD = ROOT / "data/boone-il/roads/beaverton-rd"
doc = json.loads((RD / "road.json").read_text())["records"][0]
road = Road("beaverton-rd", doc["stations"])
fr = Frame(road, TRAJ, 4)
prof = pd.read_csv(RUN / "surface_profile_1ft.csv")
o_run = pp.build_profiles(RD / "web", TRAJ, 4, prof.centre_offset_from_path_ft.to_numpy())   # wheel paths as the run placed them
true_c = ds.painted_centre(fr, len(prof))
o = pp.build_profiles(RD / "web", TRAJ, 4, true_c)                                         # ... and from the painted centre line
a, b = ds.paved_chain(fr, doc["surface"])
st = lambda c: fr.ref(c)["station_ft"]  # noqa: E731
print(f"asphalt chain {a:.0f}-{b:.0f} (stations {st(a):.0f}-{st(b):.0f}); {o['points']:,} ground points from the point tiles")

print("\n== A. Does the 1-ft method smooth out roughness? (0.1-mi segments, per wheel path)")
q = pd.read_csv(RUN / "surface_iri_0.1mi.csv")
rows = []
for r in q.itertuples():
    if r.from_ft < a or r.to_ft > b:
        continue
    fine = pp.signal_iri(o, r.from_ft, r.to_ft, 0.25)
    one = pp.signal_iri(o, r.from_ft, r.to_ft, 1.0)
    for n in pp.WP:
        v, f = getattr(r, f"iri_{n}_in_mi"), getattr(r, f"floor_{n}_in_mi")
        rows.append(dict(a0=r.from_ft, wp=n, run=v, run_corr=np.sqrt(max(v * v - f * f, 0)) if np.isfinite(v) else np.nan,
                         fine_raw=fine[n][0], fine_sig=fine[n][1], one_raw=one[n][0], one_sig=one[n][1]))
d = pd.DataFrame(rows).dropna()
print(f"{len(d)} segment x wheel paths. Medians (in/mi):")
print(d.drop(columns=["a0", "wp"]).median().round(1).to_string())
ratio = d.fine_sig / d.one_sig
print(f"noise-removed IRI, 0.25-ft ASTM profile / 1-ft profile: median {ratio.median():.3f} (IQR {ratio.quantile(.25):.3f}-"
      f"{ratio.quantile(.75):.3f}, range {ratio.min():.3f}-{ratio.max():.3f})")
lane = d.assign(lane=d.wp.str[0]).groupby(["a0", "lane"]).mean(numeric_only=True)
print("lane MRI medians:", lane.median().round(1).to_dict())
print("share of lane segments over 170 in/mi:", (lane > 170).mean().round(3).to_dict())
best = lane.run_corr.median() * ratio.median()
print(f"best estimate of the paved lane MRI: run's noise-corrected median {lane.run_corr.median():.0f} x {ratio.median():.3f} = {best:.0f} in/mi")

print("\n== B. Localized roughness: 25-ft running lane IRI (noise removed), asphalt only")
bdf, share = pp.bumps(o, a, b, 250.0)
for k, v in share.items():
    print(f"  share of length {k}: {v:.3f}")
bdf["station_peak"] = [st(c) for c in bdf.chain_peak]
pd.set_option("display.width", 220)
print(bdf.round(2).to_string(index=False))
b170, _ = pp.bumps(o, a, b, 170.0)
print(f"stretches over 170 in/mi: {len(b170)} (one every {(b - a) / max(len(b170), 1):.0f} ft on average)")

print("\n== C. The 100-ft spikes at 89+20 and 212+19: where the run put its wheel paths")
shift = prof.centre_offset_from_path_ft.to_numpy() - true_c
moved = np.abs(shift) > 1.0
print(f"run centre line vs painted centre line, asphalt: median |diff| {np.median(np.abs(shift[int(a):int(b)])):.2f} ft; "
      f"{int(moved[int(a):int(b)].sum())} ft of {int(b - a)} more than 1 ft off")
for k0, k1 in pp.runs(moved[int(a):int(b)]):
    c0, c1 = int(a) + k0, int(a) + k1
    print(f"  chain {c0}-{c1} (stations {st(c0):.0f}-{st(c1):.0f}): run centre up to {shift[c0:c1][np.argmax(np.abs(shift[c0:c1]))]:+.1f} ft from the paint")
for a0 in (7920, 8448, 8976, 9504, 20592, 21120, 21648):
    r = q[q.from_ft == a0].iloc[0]
    cor = {ln: np.sqrt(max(((getattr(r, f"iri_{ln}_outer_in_mi") + getattr(r, f"iri_{ln}_inner_in_mi")) / 2) ** 2 -
                           ((getattr(r, f"floor_{ln}_outer_in_mi") + getattr(r, f"floor_{ln}_inner_in_mi")) / 2) ** 2, 0)) for ln in "LR"}
    v1, v2 = pp.signal_iri(o_run, a0, a0 + 528, 1.0), pp.signal_iri(o, a0, a0 + 528, 1.0)
    lm = lambda s, ln: np.mean([s[f"{ln}_inner"][1], s[f"{ln}_outer"][1]])  # noqa: E731
    print(f"  0.1 mi {st(a0):.0f}-{st(a0 + 528):.0f}: run (noise-corrected) L {cor['L']:.0f} R {cor['R']:.0f} | point tiles, "
          f"run's centre L {lm(v1, 'L'):.0f} R {lm(v1, 'R'):.0f} | point tiles, painted centre L {lm(v2, 'L'):.0f} R {lm(v2, 'R'):.0f}")

print("\n== D. Distresses from the photos")
vis = ds.load_visual("beaverton-rd")
j = vis[vis.paser.notna()]
print(f"{len(vis)} asphalt photo stops, {len(j)} judged ({len(vis) - len(j)} in heavy tree shadow)")
print(f"  transverse cracks: {int(j['T'].fillna(0).sum())} at {int((j['T'].fillna(0) > 0).sum())} stops")
print(f"  longitudinal: centre joint at {int(j.L.fillna('').str.contains('c').sum())} stops, wheel path / lane at "
      f"{int(j.L.fillna('').str.contains('w').sum())} stops")
print(f"  alligator (interconnected) at {int((j.A.fillna(0) > 0).sum())} stops; edge cracking {int((j.E.fillna(0) > 0).sum())}; "
      f"patches {int(j.P.fillna(0).sum())}; potholes {int(j.H.fillna(0).sum())}")
for cls, s in ds.rdd_scores("beaverton-rd", vis).items():
    print(f"  RDD2022 YOLO26s (conf>=0.15) {cls}: by eye {s['eye']}, detector {s['detector']}, precision {s['precision']:.2f}, recall {s['recall']:.2f}")
ag, m = ds.blind_agreement("beaverton-rd")
print(f"  blind repeat ({ag['n']} stops): transverse presence agrees {ag['agree_T']:.2f}, alligator {ag['agree_A']:.2f}")

print("\n== E. PASER")
print(f"stop ratings: {j.paser.value_counts().sort_index().to_dict()}")
print(f"blind repeat: exact {ag['exact']:.2f}, within 1 {ag['within_1']:.2f}, mean change {ag['mean_diff']:+.2f}, "
      f"weighted kappa {ag['kappa_quadratic']:.2f}")
print(pd.crosstab(m.paser_1, m.paser_2).to_string())
rough = json.loads((RD / "roughness.json").read_text())
segs = rt.segments(rough, doc["surface"])
recs = rt.records("beaverton-rd", vis, segs)
_, nt, changed = rt.blind_segment_change("beaverton-rd", vis, segs)
print(f"segments: {len(recs)}; values {pd.Series([r['value'] for r in recs]).value_counts().sort_index().to_dict()}; "
      f"{nt} hold a re-rated stop, {len(changed)} change with the blind ratings {changed}")
for r in recs:
    bd = r["breakdown"]
    print(f"  {r['ref']['station_ft']:8.0f}-{r['ref']['station_end_ft']:6.0f}  PASER {r['value']}  stops {bd['judged']:2d} "
          f"T {bd['transverse_cracks']:2d} wp {bd['stops_with_wheel_path_longitudinal']:2d} A {bd['stops_with_alligator']} "
          f"P {bd['patches']}  IRI {bd['iri_lane_mri_corrected_in_mi']}  ({bd['how']})")
cal = rt.caledonia_check()
print(f"Caledonia Rd sample: {cal['n']} stops, PASER median {cal['median']:g} (mean {cal['mean']:.1f}); IDOT CRS {cal['idot_crs']} "
      f"({cal['idot_crs_year']}), IDOT IRI {cal['idot_iri']}")
