"""Reproduces every number in docs/iri.md: the IRI code in colab/aria_lidar/profile_metrics.py against references
that share none of its time stepping, the noise-floor rule, and a summary of what the Beaverton run produced.

usage (from pipeline/): python verify/iri_check.py [run_dir] [roughness.json]
"""
import ast
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.integrate import solve_ivp
from scipy.linalg import expm

HERE = Path(__file__).resolve().parents[1]
RUN = Path(sys.argv[1] if len(sys.argv) > 1 else Path.home() / "aria-data/runs/beaverton_out")
ROUGH = Path(sys.argv[2] if len(sys.argv) > 2 else HERE.parent / "data/boone-il/roads/beaverton-rd/roughness.json")

SRC = HERE / "colab/aria_lidar/profile_metrics.py"
_fn = next(n for n in ast.parse(SRC.read_text()).body if isinstance(n, ast.FunctionDef) and n.name == "iri_m_per_km")
_ns = {"np": np, "expm": expm}
exec(compile(ast.Module([_fn], []), str(SRC), "exec"), _ns)
iri = _ns["iri_m_per_km"]

K1, K2, C, MU, V = 653.0, 63.3, 6.0, 0.15, 80 / 3.6
A = np.array([[0, 1, 0, 0], [-K2, -C, K2, C], [0, 0, 0, 1], [K2 / MU, C / MU, -(K1 + K2) / MU, -C / MU]])
B = np.array([0, 0, 0, K1 / MU])
FT = 0.3048006
IN_MI = 63.36


def gain(lam):
    """Exact Golden Car response |relative velocity / profile elevation| at wavelength lam (m)."""
    w = 2 * np.pi * V / lam
    return abs(np.array([0, 1, 0, -1]) @ np.linalg.solve(1j * w * np.eye(4) - A, B))


def exact_sine(amp, lam, ma_m=0.0):
    """Steady-state IRI (m/km) of amp*sin(2 pi x / lam); ma_m = moving-average length applied first."""
    h = gain(lam) * (abs(np.sinc(ma_m / lam)) if ma_m else 1.0)
    return 2 / np.pi * h * amp / V * 1000          # h maps elevation to relative velocity; / V gives slope


def ode_iri(y, dx):
    """Independent reference: elevation-form quarter car, adaptive DOP853, input = profile linearly interpolated."""
    x = np.arange(len(y)) * dx
    n11 = min(len(y) - 1, int(round(11 / dx)))
    s0 = (y[n11] - y[0]) / (n11 * dx)
    ys = np.diff(y) / dx

    def f(t, s):
        xi = t * V
        i = min(int(xi / dx), len(ys) - 1)
        yy = y[i] + ys[i] * (xi - x[i])
        zs, vs, zu, vu, _ = s
        fs = K2 * (zu - zs) + C * (vu - vs)
        return [vs, fs, vu, (-fs + K1 * (yy - zu)) / MU, abs(vs - vu)]

    L = x[-1]
    r = solve_ivp(f, (0, L / V), [y[0], s0 * V, y[0], s0 * V, 0.0], method="DOP853", rtol=1e-9, atol=1e-12,
                  max_step=dx / V)
    return r.y[4, -1] / L * 1000


def cell_mean_sine(amp, lam, n, cell=FT):
    """What the pipeline sees: the mean of a sinusoid over each 1-ft cell (cells of points binned along the road)."""
    k = 2 * np.pi / lam
    a = np.arange(n) * cell
    return amp * (np.cos(k * a) - np.cos(k * (a + cell))) / (k * cell)


out = {}
print("== 1. IRI code vs independent ODE, Beaverton LiDAR crown profile (1-ft rows)")
p = pd.read_csv(RUN / "surface_profile_1ft.csv")
z = p.crown_z_ft.interpolate(limit=3).to_numpy() * FT
rows = []
for seg in (528, 100):
    for a0 in range(0, len(z) - seg + 1, seg):
        part = z[a0:a0 + seg]
        if not np.isfinite(part).all():
            continue
        rows.append(dict(base_ft=seg, from_ft=a0, code=iri(part, FT) * IN_MI, ode=ode_iri(part, FT) * IN_MI))
cmp_ = pd.DataFrame(rows)
cmp_ = cmp_[cmp_.base_ft == 528].iloc[::2].pipe(lambda d: pd.concat([d, cmp_[cmp_.base_ft == 100].iloc[::20]]))
cmp_["diff_pct"] = 100 * (cmp_.code / cmp_.ode - 1)
print(cmp_.round(1).to_string(index=False))
print(f"segments {len(cmp_)}; |diff| median {cmp_.diff_pct.abs().median():.2f}% max {cmp_.diff_pct.abs().max():.2f}%")

print("\n== 2. Sinusoids vs the exact frequency response (amplitude 5 mm, 2,000 m long)")
lams = (1.0, 1.5, 2.0, 3.0, 5.0, 8.0, 12.0, 20.0, 30.0)
sine = []
for lam in lams:
    y05 = 0.005 * np.sin(2 * np.pi * np.arange(0, 1000, 0.05) / lam)
    y1 = 0.005 * np.sin(2 * np.pi * np.arange(0, 2000, FT) / lam)
    yc = cell_mean_sine(0.005, lam, int(2000 / FT))
    std = exact_sine(0.005, lam, 0.25)           # ASTM E1950 / E1926: 250 mm moving average, then the quarter car
    sine.append(dict(lam_m=lam, exact_unfiltered=exact_sine(0.005, lam), exact_standard=std,
                     code_005m_vs_exact=100 * (iri(y05, 0.05) / exact_sine(0.005, lam, 0.25) - 1),
                     code_1ft_point_vs_unfiltered=100 * (iri(y1, FT) / exact_sine(0.005, lam) - 1),
                     pipeline_1ft_cell_vs_standard=100 * (iri(yc, FT) / std - 1)))
sine = pd.DataFrame(sine)
print(sine.round(2).to_string(index=False))

print("\n== 2b. Whole-road bias: random roads with the ISO 8608 spectrum (displacement PSD ~ n^-2), 5 seeds")
# true profile at 0.025 m; the standard = 250 mm moving average then 0.25 m steps; the pipeline = 1-ft cell means
iso = []
for seed in range(5):
    r = np.random.default_rng(100 + seed)
    dx, L = 0.025, 3000.0
    n = int(L / dx)
    f = np.fft.rfftfreq(n, dx)
    amp = np.zeros_like(f); amp[1:] = 1 / f[1:]                # |FFT| ~ n^-1  <=>  PSD ~ n^-2
    amp[(f < 1 / 100) | (f > 1 / 0.1)] = 0                     # 0.1-100 m wavelengths
    y = np.fft.irfft(amp * np.exp(2j * np.pi * r.random(len(f))), n)
    std = iri(np.convolve(y, np.ones(10) / 10, "valid")[::10], 0.25)   # 250 mm average, 0.25-m samples
    k = int(round(FT / dx))
    cells = y[: (len(y) // k) * k].reshape(-1, k).mean(1)       # 1-ft cells (12 x 0.025 m = 0.30 m)
    iso.append(100 * (iri(cells, 0.3) / std - 1))
print(f"pipeline (1-ft cell means) vs standard: mean {np.mean(iso):+.1f}%  (seeds: {', '.join(f'{v:+.1f}' for v in iso)})")

print("\n== 3. White noise alone, 1-ft spacing, 528 ft (20 seeds each)")
rng = np.random.default_rng(0)
noise = []
for sd_ft in (0.001, 0.002, 0.003, 0.005, 0.01):
    v = [iri(rng.normal(0, sd_ft * FT, 528), FT) * IN_MI for _ in range(20)]
    noise.append(dict(sigma_ft=sd_ft, iri_in_mi_mean=np.mean(v), sd=np.std(v)))
noise = pd.DataFrame(noise)
noise["per_0.001ft"] = noise.iri_in_mi_mean / (noise.sigma_ft / 0.001)
print(noise.round({'sigma_ft': 3, 'iri_in_mi_mean': 1, 'sd': 1, 'per_0.001ft': 1}).to_string(index=False))

print("\n== 4. Noise-floor estimator: known road + known noise")
# 'true' road: the measured crown profile smoothed over 5 ft (keeps the long waves a car responds to)
from scipy.ndimage import uniform_filter1d  # noqa: E402
fl = []
zz = pd.Series(z).interpolate().bfill().ffill().to_numpy()
true = uniform_filter1d(zz, 5)
for sd_ft in (0.002, 0.004, 0.008):
    for a0 in range(0, len(true) - 528, 528 * 4):
        t = true[a0:a0 + 528]
        e = np.random.default_rng(a0).normal(0, sd_ft * FT, 528)
        d2 = np.diff(t + e, 2)
        est = 1.4826 * np.median(np.abs(d2 - np.median(d2))) / np.sqrt(6)
        floor = iri(np.random.default_rng(a0 + 1).normal(0, est, 528), FT) * IN_MI
        fl.append(dict(sigma_true_ft=sd_ft, sigma_est_ft=est / FT, iri_true=iri(t, FT) * IN_MI,
                       iri_measured=iri(t + e, FT) * IN_MI, floor=floor))
fl = pd.DataFrame(fl)
fl["sqrt(meas^2-floor^2)"] = np.sqrt(np.clip(fl.iri_measured ** 2 - fl.floor ** 2, 0, None))
g = fl.groupby("sigma_true_ft").agg(sigma_est_ft=("sigma_est_ft", "median"), iri_true=("iri_true", "median"),
                                     iri_measured=("iri_measured", "median"), floor=("floor", "median"),
                                     quad=("sqrt(meas^2-floor^2)", "median"), n=("floor", "size"))
print(g.round(4).to_string())

print("\n== 5. What the Beaverton run produced (roughness.json)")
R = json.loads(ROUGH.read_text())["records"]
df = pd.DataFrame([dict(base=r["base_length_ft"], lane=r["lane"], wp=r["wheel_path"], st=r["ref"]["station_ft"],
                        iri=r["iri_in_mi"]["value"], floor=r["noise_floor_in_mi"],
                        unpaved=any(f.startswith("unpaved") for f in r["quality"]["flags"]),
                        near="near-noise-floor" in r["quality"]["flags"]) for r in R])
print("records", len(df), "| by base", df.base.value_counts().to_dict())
for base in (528, 100):
    m = df[(df.base == base) & (df.wp == "mean") & ~df.unpaved]
    clear = m[~m.near]
    bands = pd.cut(clear.iri, [0, 95, 170, 1e9], labels=["good <95", "fair 95-170", "poor >170"]).value_counts().to_dict()
    print(f"base {base} ft, lane mean, paved: n {len(m)}, clear of floor {len(clear)} ({len(clear)/max(len(m),1):.0%}); "
          f"IRI median {clear.iri.median():.0f} (IQR {clear.iri.quantile(.25):.0f}-{clear.iri.quantile(.75):.0f}); "
          f"floor median {m.floor.median():.0f}; bands {bands}")
    for ln in "LR":
        q = clear[clear.lane == ln]
        print(f"   lane {ln}: n {len(q)} median {q.iri.median():.0f}")
u = df[(df.base == 528) & (df.wp == "mean") & df.unpaved]
print(f"unpaved (gravel), 0.1 mi lane mean: n {len(u)}, IRI median {u.iri.median():.0f}, floor median {u.floor.median():.0f}")

# curvature: the profile is read in 1-ft steps of the drive's path; a wheel path at offset o on a curve of radius R
# is (1 + o/R) times as long, so its true spacing differs from 1 ft by o/R
sys.path.insert(0, str(HERE))
from aria.adapters.lidar_surface import smooth_path  # noqa: E402
P, N = smooth_path(RUN / "beaverton_T4.csv", 4)
T = np.c_[-N[:, 1], N[:, 0]]
ang = np.unwrap(np.arctan2(T[:, 1], T[:, 0]))
kappa = np.abs(np.gradient(ang))                 # per ft
print(f"\npath curvature: 99th pct radius {1/np.quantile(kappa, .99):.0f} ft, minimum radius {1/kappa.max():.0f} ft; "
      f"spacing error at the outer wheel path (7.65 ft): 99th pct {100*7.65*np.quantile(kappa,.99):.2f}%, "
      f"max {100*7.65*kappa.max():.2f}%")
