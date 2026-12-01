"""Where our LiDAR IRI on Caledonia Rd (124 in/mi against IDOT's 72) comes from (docs/iri.md §7).

A. Bump lengths: the four wheel-path profiles on IDOT's rated section, built exactly as profile_metrics.py builds
   them, split by wavelength (FFT band-pass). For each band: the IRI of that band alone, the IRI the method's own
   white-noise estimate gives in that band, and how alike the two lanes are there (coherence; the lanes are 11 ft
   apart and paved and worn separately, but share every scan line and every moment of the van's motion).
B. Repeat passes: where two drives cover the same pavement, profiles along the same lines from each drive. The road
   is the same, so what differs is measuring error; half the difference's power is one drive's error (if the two
   drives' errors are alike and independent). Per band: signal, error, and the IRI of the error alone.

usage: python verify/iri_diagnose.py <dir with the iri_grid.py npz files> <caledonia surface_profile_1ft.csv>
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.linalg import expm

D = Path(sys.argv[1])
FT_M = 0.3048006
BANDS = [(2, 4), (4, 8), (8, 16), (16, 32), (32, 64), (64, 128), (128, 1e9)]
WP = {"L outer": -7.65, "L inner": -2.05, "R inner": 2.05, "R outer": 7.65}


def iri(y_ft):
    """ASTM E1926 quarter car on a 1-ft profile, in/mi (as profile_metrics.py, which uses no extra averaging at 1 ft)"""
    y, dx = y_ft * FT_M, FT_M
    K1, K2, C, MU, V = 653.0, 63.3, 6.0, 0.15, 80 / 3.6
    A = np.array([[0, 1, 0, 0], [-K2, -C, K2, C], [0, 0, 0, 1], [K2 / MU, C / MU, -(K1 + K2) / MU, -C / MU]])
    B = np.array([0, 0, 0, K1 / MU])
    ST = expm(A * dx / V); PR = np.linalg.solve(A, (ST - np.eye(4)) @ B)
    n11 = min(len(y) - 1, int(round(11 / dx)))
    s0 = (y[n11] - y[0]) / (n11 * dx)
    s = np.array([s0, 0, s0, 0]); acc = 0.0
    for r in np.diff(y) / dx:
        s = ST @ s + PR * r; acc += abs(s[0] - s[2])
    return acc / (len(y) - 1) * 1000 * 63.36


def band(y, lo, hi):
    """y band-passed to wavelengths lo..hi ft (1-ft samples; mirrored at the ends)"""
    n = len(y)
    e = np.r_[y[::-1], y, y[::-1]]
    F = np.fft.rfft(e - e.mean())
    f = np.fft.rfftfreq(len(e), 1.0)
    keep = (f > 1 / hi) & (f <= 1 / lo)
    return np.fft.irfft(F * keep, len(e))[n:2 * n]


def floor_sigma(y):
    d2 = np.diff(y, 2)
    return 1.4826 * np.median(np.abs(d2 - np.median(d2))) / np.sqrt(6)


def line(z, offs, o):
    """the method's profile: median of the 0.5-ft cells within 0.5 ft of offset o, per 1-ft row (o per row allowed)"""
    o = np.broadcast_to(o, (z.shape[0],))
    w = np.abs(offs[None, :] - o[:, None]) <= 0.5
    v = np.where(w, z, np.nan)
    with np.errstate(all="ignore"):
        r = np.nanmedian(v, axis=1)
    return pd.Series(r).interpolate(limit=3, limit_area="inside").to_numpy()


def coh(a, b):
    """1 - power of the difference / (power of a + power of b): 1 = identical, 0 = unrelated"""
    return 1 - np.var(a - b) / (np.var(a) + np.var(b))


# ---------------------------------------------------------------- A. bump lengths on the rated section
g = np.load(D / "cal_rated_s2.npz")
sp = pd.read_csv(sys.argv[2]).set_index("chain_ft")
centre = sp.centre_offset_from_path_ft.reindex(g["chain"]).to_numpy()
prof = {k: line(g["z"], g["offs"], centre + o) for k, o in WP.items()}
SEG = 528
rows = []
for a0 in range(0, len(g["chain"]) - SEG + 1, SEG):
    for k, y in prof.items():
        p = y[a0:a0 + SEG]
        if not np.isfinite(p).all():
            continue
        sig = floor_sigma(p)
        nz = np.random.default_rng(a0).normal(0, sig, SEG)
        r = dict(seg=a0, wp=k, lane=k[0], iri=iri(p), floor=iri(nz), sigma_in=sig * 12)
        for lo, hi in BANDS:
            r[f"b{lo}"] = iri(band(p, lo, hi)); r[f"n{lo}"] = iri(band(nz, lo, hi))
        rows.append(r)
A = pd.DataFrame(rows)
corr = np.sqrt(np.clip(A.iri ** 2 - A.floor ** 2, 0, None))
print(f"A. Caledonia rated section, drive 2: {A.seg.nunique()} segments of 0.1 mi x {A.wp.nunique()} wheel paths")
print(f"   IRI as measured {A.iri.mean():.0f}, white-noise floor {A.floor.mean():.0f}, noise removed {corr.mean():.0f} (lane L {corr[A.lane == 'L'].mean():.0f}, R {corr[A.lane == 'R'].mean():.0f}); "
      f"noise sigma median {A.sigma_in.median():.3f} in")
# lane coherence per band on whole 0.1-mi segments (outer wheel paths, inner wheel paths)
cl = {f"b{lo}": [] for lo, _ in BANDS}
for a0 in A.seg.unique():
    for x, y in (("L outer", "R outer"), ("L inner", "R inner")):
        p, q = prof[x][a0:a0 + SEG], prof[y][a0:a0 + SEG]
        if np.isfinite(p).all() and np.isfinite(q).all():
            for lo, hi in BANDS:
                cl[f"b{lo}"].append(coh(band(p, lo, hi), band(q, lo, hi)))
print("   wavelength ft | IRI of this band alone | of white noise alone | lane-to-lane coherence")
for lo, hi in BANDS:
    print(f"   {lo:>4}-{hi if hi < 1e6 else '':<4}      | {A[f'b{lo}'].mean():6.0f}               | {A[f'n{lo}'].mean():6.0f}              | {np.median(cl[f'b{lo}']):5.2f}")
A.to_csv(D / "A_bands.csv", index=False)

# ---------------------------------------------------------------- B. repeat passes
PAIRS = [("Caledonia, drives 2 and 1 (opposite directions)", "cal_o1_s2", "cal_o1_s1"),
         ("Caledonia, drives 2 and 3 (opposite directions)", "cal_o3_s2", "cal_o3_s3"),
         ("Garden Prairie, drives 3 and 2 (same direction)", "garp_o2_s3", "garp_o2_s2"),
         ("Garden Prairie, drives 3 and 4 (opposite directions)", "garp_o4_s3", "garp_o4_s4")]
print("\nB. Repeat passes over the same pavement: per band, RMS height (in) of the road as both drives see it, one drive's error, and their ratio")
out = []
for name, fa, fb in PAIRS:
    ga, gb = np.load(D / f"{fa}.npz"), np.load(D / f"{fb}.npz")
    offs = ga["offs"]
    both = (ga["n"] > 0) & (gb["n"] > 0)
    rows_ok = both.mean(1) > 0.5
    r0, r1 = np.where(rows_ok)[0][[0, -1]]
    za, zb = ga["z"][r0:r1 + 1], gb["z"][r0:r1 + 1]
    # road centre = crown of drive A's surface, median over the overlap; lines every 1 ft within 9 ft of it
    zm = np.nanmedian(za, axis=0)
    cand = np.abs(offs) <= 14
    crown = offs[cand][np.nanargmax(np.convolve(np.nan_to_num(zm[cand], nan=-1e9), np.ones(5) / 5, "same"))]
    res = []
    for o in np.arange(-9, 9.01, 1.0):
        pa, pb = line(za, offs, crown + o), line(zb, offs, crown + o)
        ok = np.isfinite(pa) & np.isfinite(pb)
        if ok.mean() < 0.95:
            continue
        i = np.where(ok)[0]; pa, pb = pa[i[0]:i[-1] + 1], pb[i[0]:i[-1] + 1]
        pa = pd.Series(pa).interpolate().to_numpy(); pb = pd.Series(pb).interpolate().to_numpy()
        # along-track alignment: integer shift (+-3 ft) that best matches the 4-64 ft content
        best = max(range(-3, 4), key=lambda s: np.corrcoef(band(pa, 4, 64)[10:-10], np.roll(band(pb, 4, 64), s)[10:-10])[0, 1])
        pb = np.roll(pb, best)[5:-5]; pa = pa[5:-5]
        d = pa - pb
        d = d - np.polyval(np.polyfit(np.arange(len(d)), d, 1), np.arange(len(d)))
        r = dict(offset=o, n=len(pa), shift=best, iri_a=iri(pa), iri_b=iri(pb), iri_err=iri(d / np.sqrt(2)))
        for lo, hi in BANDS[:-1]:
            ba, bb = band(pa, lo, hi), band(pb, lo, hi)
            r[f"sig{lo}"] = np.sqrt(np.mean(ba * bb).clip(0)) * 12          # shared part (what both drives see)
            r[f"err{lo}"] = np.std(ba - bb) / np.sqrt(2) * 12
            r[f"ierr{lo}"] = iri(band(d / np.sqrt(2), lo, hi))
            r[f"isig{lo}"] = iri(ba)
        res.append(r)
    R = pd.DataFrame(res)
    R["pair"] = name
    out.append(R)
    true = np.sqrt(np.clip(((R.iri_a + R.iri_b) / 2) ** 2 - R.iri_err ** 2, 0, None))
    print(f"\n   {name}: {R.n.median():.0f} ft x {len(R)} lines (every 1 ft across the road); along-track shift {R['shift'].median():+.0f} ft")
    print(f"   IRI drive A {R.iri_a.mean():.0f}, drive B {R.iri_b.mean():.0f}; IRI of one drive's error alone {R.iri_err.mean():.0f}; "
          f"road IRI after removing that error {true.mean():.0f}")
    print("     wavelength ft | road RMS in | error RMS in | error/road | IRI of band | IRI of error in band")
    for lo, hi in BANDS[:-1]:
        s, e = R[f"sig{lo}"].mean(), R[f"err{lo}"].mean()
        print(f"     {lo:>4}-{hi:<4}      | {s:8.3f}    | {e:8.3f}     | {e / max(s, 1e-9):6.2f}     | {R[f'isig{lo}'].mean():6.0f}      | {R[f'ierr{lo}'].mean():6.0f}")
pd.concat(out).to_csv(D / "B_repeat.csv", index=False)
