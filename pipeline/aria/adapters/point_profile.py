"""Wheel-path profiles rebuilt from the web point tiles, finer than the Colab 1-ft grid, and what they show.

Why: the portal's IRI (profile_metrics.py in the Colab run) reads each wheel path as the mean height of the cloth-simulation
ground points in 1-ft x 0.5-ft cells, then reports 528-ft and 100-ft averages. That can hide short bumps two ways: the
1-ft cell is a 0.305-m boxcar (ASTM E1926 uses 0.25 m), and a tenth-mile average dilutes a single bad joint. The
point tiles (roads/<id>/web/points/*.bin, ARIAPT1) keep individual LiDAR points (one per 0.35-ft voxel, the highest),
so the profile can be rebuilt independently at 0.25-ft spacing with the standard 250-mm moving average.

Noise: each wheel path is split into two half-bands 0.5 ft wide (inner half A, outer half B). They share the road but
not the points, so the quarter-car response to A and to B shares the road's part and not the per-point noise. Signal
power = mean(rA * rB); the IRI of the full band is scaled by sqrt(signal power / its own power). This removes
point-to-point noise only; error common to a whole scan line (the van's own vertical motion) stays in, as it does
in the portal's floor (docs/iri.md 7.3-7.4).

Everything here reads the tiles; nothing is written outside the caller's --out / scratch folder.
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.linalg import expm
from scipy.spatial import cKDTree

from .lidar_surface import smooth_path

FT_M = 0.3048006
IN_MI = 63.36                       # in/mi per m/km
WP = {"L_outer": -7.65, "L_inner": -2.05, "R_inner": 2.05, "R_outer": 7.65}   # offsets from the centre line, as the run
HALF = 0.5                          # wheel-path band half-width, ft (the run's 1-ft band)
K1, K2, C, MU, V = 653.0, 63.3, 6.0, 0.15, 80 / 3.6


def read_tile(path):
    """ARIAPT1 tile -> (xyz absolute ft in the export's own datum, class). The header origin is the untied one."""
    b = Path(path).read_bytes()
    assert b[:7] == b"ARIAPT1", path
    n = int(np.frombuffer(b, np.uint32, 1, 8)[0])
    org = np.frombuffer(b, np.float64, 3, 16)
    xyz = np.frombuffer(b, np.int16, 3 * n, 40).reshape(n, 3).astype(np.float64) / 100 + org
    cls = np.frombuffer(b, np.uint8, n, 40 + 9 * n)
    return xyz, cls


def build_profiles(web_dir, traj_csv, track, centre_offset, dx=0.25):
    """Per wheel path: full band, half-band A (toward the centre line) and B (away), binned every `dx` ft of chain
    (mean of the ground points in the bin), plus the 1-ft version of the full band (the run's sampling).

    centre_offset: per 1-ft chain row, the centre line's offset from the drive path (surface_profile_1ft.csv)."""
    web = Path(web_dir)
    idx = json.loads((web / "points_index.json").read_text())
    P, N = smooth_path(traj_csv, track)
    T = np.c_[-N[:, 1], N[:, 0]]
    NC = len(P)
    tree = cKDTree(P)
    nb = int(NC / dx)
    acc = {f"{n}_{part}": (np.zeros(nb), np.zeros(nb)) for n in WP for part in ("full", "A", "B")}
    acc1 = {n: (np.zeros(NC), np.zeros(NC)) for n in WP}
    cnt_pts = 0
    for t in idx["tiles"]:
        xyz, cls = read_tile(web / t["file"])
        g = cls == 0
        xyz = xyz[g]
        d, i = tree.query(xyz[:, :2], distance_upper_bound=20)
        ok = np.isfinite(d)
        xyz, i = xyz[ok], i[ok]
        rel = xyz[:, :2] - P[i]
        along = i + np.einsum("ij,ij->i", rel, T[i])
        off = np.einsum("ij,ij->i", rel, N[i])
        ok = (along >= 0) & (along < NC - 1)
        along, off, z = along[ok], off[ok], xyz[ok, 2]
        oc = off - centre_offset[np.clip(np.round(along).astype(int), 0, NC - 1)]
        cnt_pts += len(z)
        for n, w in WP.items():
            m = np.abs(oc - w) <= HALF
            k = (along[m] / dx).astype(np.int64)
            inner = (np.abs(oc[m]) < abs(w))
            for part, mm in (("full", np.ones(len(k), bool)), ("A", inner), ("B", ~inner)):
                sm, ct = acc[f"{n}_{part}"]
                sm += np.bincount(k[mm], z[m][mm], nb)
                ct += np.bincount(k[mm], minlength=nb)
            k1 = np.floor(along[m]).astype(np.int64)        # the run's 1-ft rows: row i covers chain i..i+1
            sm, ct = acc1[n]
            sm += np.bincount(k1, z[m], NC)
            ct += np.bincount(k1, minlength=NC)
    out = {"dx": dx, "points": cnt_pts}
    for key, (sm, ct) in acc.items():
        out[key] = np.where(ct > 0, sm / np.maximum(ct, 1), np.nan)
        out[key + "_n"] = ct.astype(np.int32)
    for n, (sm, ct) in acc1.items():
        out[n + "_1ft"] = np.where(ct > 0, sm / np.maximum(ct, 1), np.nan)
    return out


def fill(y, limit):
    """Linear fill of gaps up to `limit` samples; longer gaps stay NaN."""
    s = pd.Series(y)
    return s.interpolate(limit=limit, limit_area="inside").to_numpy()


def _matrices(dx_m):
    A = np.array([[0, 1, 0, 0], [-K2, -C, K2, C], [0, 0, 0, 1], [K2 / MU, C / MU, -(K1 + K2) / MU, -C / MU]])
    B = np.array([0, 0, 0, K1 / MU])
    ST = expm(A * dx_m / V)
    PR = np.linalg.solve(A, (ST - np.eye(4)) @ B)
    return ST, PR


def response(y_ft, dx_ft, ma=True):
    """Quarter-car relative slope (sprung - unsprung, m/m) at every step of a profile (ft), ASTM E1926: the 250-mm
    moving average when samples are finer than it, the state started at the mean slope of the first 11 m.
    Same equations as profile_metrics.iri_m_per_km; returns the series so any window can be averaged."""
    dx = dx_ft * FT_M
    y = np.asarray(y_ft, float) * FT_M
    k = max(1, int(round(0.25 / dx))) if ma else 1
    if k > 1:
        y = np.convolve(y, np.ones(k) / k, "valid")
    ST, PR = _matrices(dx)
    n11 = min(len(y) - 1, int(round(11 / dx)))
    s0 = (y[n11] - y[0]) / (n11 * dx)
    s = np.array([s0, 0, s0, 0])
    sl = np.diff(y) / dx
    r = np.empty(len(sl))
    for j, v in enumerate(sl):
        s = ST @ s + PR * v
        r[j] = s[0] - s[2]
    return r


def iri_in_mi(r):
    return float(np.mean(np.abs(r)) * 1000 * IN_MI)


def running(x, n):
    """Centred running mean over n samples (NaN where the window is incomplete)."""
    c = np.cumsum(np.r_[0, x])
    out = np.full(len(x), np.nan)
    h = n // 2
    out[h:len(x) - n + h + 1] = (c[n:] - c[:-n]) / n
    return out


def runs(mask):
    """Start and end index (exclusive) of each run of True."""
    d = np.diff(np.r_[0, mask.astype(np.int8), 0])
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))


def straightedge(y_ft, dx_ft, length_ft=10.0):
    """Largest deviation (in) under a rolling straightedge of `length_ft`, centred on each sample: the gap between
    the chord and the profile at mid-span (positive = dip under the chord, negative = hump above it)."""
    h = int(round(length_ft / 2 / dx_ft))
    y = np.asarray(y_ft, float)
    out = np.full(len(y), np.nan)
    out[h:-h] = ((y[:-2 * h] + y[2 * h:]) / 2 - y[h:-h]) * 12
    return out


def _prep(y, a, b, dx=0.25):
    f = fill(y, 40)[int(a / dx):int(b / dx)]
    return pd.Series(f).interpolate(limit_direction="both").to_numpy()


def signal_iri(o, a, b, step=0.25, window_ft=None):
    """Noise-removed IRI per wheel path over chain [a, b): the full band's IRI scaled by sqrt(mean(rA*rB)/mean(r^2)),
    either for the whole stretch (window_ft None) or as a centred running value over window_ft.
    step 0.25 = fine profile with the 250-mm moving average; step 1.0 = the run's 1-ft sampling (no average)."""
    out = {}
    q = int(round(1 / 0.25))
    for n in WP:
        F, A, B = (_prep(o[f"{n}_{p}"], a, b) for p in ("full", "A", "B"))
        if step == 1.0:
            F, A, B = (np.nanmean(x[:len(x) // q * q].reshape(-1, q), 1) for x in (F, A, B))
        rf, ra, rb = (response(x, step, ma=step < 1) for x in (F, A, B))
        if window_ft is None:
            raw = iri_in_mi(rf)
            out[n] = (raw, raw * np.sqrt(max(np.mean(ra * rb), 0) / np.mean(rf ** 2)))
        else:
            w = int(round(window_ft / step))
            raw = running(np.abs(rf), w) * 1000 * IN_MI
            out[n] = (raw, raw * np.sqrt(np.clip(running(ra * rb, w) / running(rf ** 2, w), 0, 1)))
    return out


def bumps(o, a, b, threshold=250.0, window_ft=25.0, merge_ft=25.0):
    """Localized roughness: stretches where the 25-ft running, noise-removed lane IRI (mean of both wheel paths,
    fine profile) exceeds `threshold` in either lane. Returns rows with chain range, peak chain, lane peaks at both
    resolutions and the largest 10-ft straightedge deviation (in) per wheel path."""
    fine = signal_iri(o, a, b, 0.25, window_ft)
    one = signal_iri(o, a, b, 1.0, window_ft)
    lane = {}
    for res, d in (("fine", fine), ("1ft", one)):
        for ln in "LR":
            x, y = d[f"{ln}_inner"][1], d[f"{ln}_outer"][1]
            m = min(len(x), len(y))
            lane[(res, ln)] = (x[:m] + y[:m]) / 2
    chf = a + (np.arange(len(lane[("fine", "L")])) + 1.5) * 0.25
    ch1 = a + np.arange(len(lane[("1ft", "L")])) + 0.5
    mx = np.fmax(lane[("fine", "L")], lane[("fine", "R")])
    rs = []
    for s0, s1 in runs(np.nan_to_num(mx) > threshold):
        if rs and s0 - rs[-1][1] < merge_ft / 0.25:
            rs[-1] = (rs[-1][0], s1)
        else:
            rs.append((s0, s1))
    se = {}
    for n in WP:
        f = _prep(o[f"{n}_full"], a, b)
        se[n] = straightedge(np.convolve(f, np.ones(4) / 4, "same"), 0.25, 10.0)
    rows = []
    for s0, s1 in rs:
        c0, c1 = chf[s0], chf[s1 - 1]
        j = s0 + int(np.nanargmax(mx[s0:s1]))
        w1 = (ch1 >= c0 - 12) & (ch1 <= c1 + 12)
        i0, i1 = int((c0 - 5 - a) / 0.25), int((c1 + 5 - a) / 0.25)
        rows.append(dict(chain_from=round(c0 - window_ft / 2, 1), chain_to=round(c1 + window_ft / 2, 1), chain_peak=round(chf[j], 1),
                         L_fine=float(np.nanmax(lane[("fine", "L")][s0:s1])), R_fine=float(np.nanmax(lane[("fine", "R")][s0:s1])),
                         L_1ft=float(np.nanmax(lane[("1ft", "L")][w1])), R_1ft=float(np.nanmax(lane[("1ft", "R")][w1])),
                         **{f"se10_{n}_in": float(np.nanmax(np.abs(se[n][max(i0, 0):i1]))) for n in WP}))
    share = {f"{res}_{ln}_over_{t}": float(np.nanmean(lane[(res, ln)] > t)) for res in ("fine", "1ft") for ln in "LR" for t in (170, 250)}
    return pd.DataFrame(rows), share
