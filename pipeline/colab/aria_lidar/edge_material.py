"""Pavement edge from MATERIAL, not shape, on the full-density LiDAR (Beaverton Rd). Runs in Colab from the notebook's
section E; runs locally too (tested on a synthetic LAS and on a LAS rebuilt from the portal's point tiles).

usage: edge_material.py <las> <edge_targets.csv> <out_dir> [--max-chunks N] [--chunk 10000000] [--tmp DIR]

Why: the published edge is the LiDAR edge-line paint + a photo width; the LiDAR trace (edges_lidar.py) finds the edge
from slope, which makes the edge step partly circular. Here the boundary between the asphalt and the unpaved strip is
found from what the surface IS: laser intensity and point-height roughness at ~0.1-ft scale, never from its slope.

Reads the LAS once, every point (no voxel thinning), and keeps only the points in a small box at each target edge
(edge_targets.csv: one row per 25-ft section and side, the LiDAR edge-line paint centre and the outward direction):
along the road |s| <= 1.5 ft, across t = -3.0 .. +3.5 ft from the paint centre (t > 0 outward). Kept points go to a
binary file on disk as they are read (peak memory = one chunk), then each edge is measured on its own points:

  paint     re-measured from intensity (0.02-ft bins, half-maximum crossings): centre, inner/outer edge, width
  material  per 0.05-ft bin of t: median intensity, and roughness = robust sd (1.4826 MAD) of the residuals from a
            plane fitted in each 0.1 x 0.25 ft cell (so a 22% slope or a lip contributes nothing; only texture does).
            Each feature is scaled 0 = lane asphalt (t from paint inner -0.9 to -0.2 ft) .. 1 = strip (paint outer
            +1.6 to +2.4 ft), and used only where those two differ by >= 3x the bin-to-bin noise.
  edge      first t past the paint's outer edge where the mean of the usable features passes 0.5 and stays there for
            0.15 ft; also each feature's own crossing. No feature usable -> no edge (quality 'no material contrast').
  fine      a 0.1-ft cross-section, t = -3.0 .. +3.5: median height (along-road grade removed), intensity, roughness,
            point count; so a lip narrower than 0.5 ft can be read (verify/edge_material_ingest.py).

Writes <out_dir>/edge_material.csv (one row per edge, ft from the supplied paint centre, + outward) and
<out_dir>/edge_material_fine.npz. Both small (well under 5 MB).
"""
import argparse
import os
import shutil
import tempfile
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

warnings.filterwarnings("ignore", category=RuntimeWarning)          # empty bins are expected (NaN)

S_HALF, T0, T1 = 1.5, -3.0, 3.5
REC = np.dtype([("s", "f4"), ("t", "f4"), ("z", "f4"), ("i", "f4"), ("e", "i4")])
FINE = np.round(np.arange(T0, T1 + 1e-9, 0.1), 2)            # bin edges of the fine cross-section
MAX_PER_EDGE = 400_000


def bins_median(t, v, edges, min_n=3):
    k = np.digitize(t, edges) - 1
    out = np.full(len(edges) - 1, np.nan)
    n = np.bincount(k[(k >= 0) & (k < len(out))], minlength=len(out))
    o = np.argsort(k, kind="stable")
    ks, vs = k[o], v[o]
    starts = np.searchsorted(ks, np.arange(len(out)))
    ends = np.searchsorted(ks, np.arange(len(out)), side="right")
    for j in range(len(out)):
        if ends[j] - starts[j] >= min_n:
            out[j] = np.median(vs[starts[j]:ends[j]])
    return out, n


def roughness(s, t, z, t_step=0.05, cell_t=0.1, cell_s=0.25):
    """robust sd of plane residuals in 0.1 x 0.25 ft cells, as a profile on t bins of t_step (cells offset by t_step)"""
    centres = np.round(np.arange(T0 + cell_t / 2, T1 - cell_t / 2 + 1e-9, t_step), 3)
    out = np.full(len(centres), np.nan)
    sk = np.floor((s + S_HALF) / cell_s).astype(int)
    order = np.argsort(t)
    ts = t[order]
    for j, c in enumerate(centres):
        a, b = np.searchsorted(ts, c - cell_t / 2), np.searchsorted(ts, c + cell_t / 2)
        if b - a < 12:
            continue
        idx = order[a:b]
        res = []
        for g in np.unique(sk[idx]):
            m = idx[sk[idx] == g]
            if len(m) < 6:
                continue
            A = np.c_[np.ones(len(m)), t[m] - c, s[m]]
            coef, *_ = np.linalg.lstsq(A, z[m], rcond=None)
            r = z[m] - A @ coef
            res.append(1.4826 * np.median(np.abs(r - np.median(r))))
        if len(res) >= 2:
            out[j] = np.median(res)
    return centres, out


def paint_from_intensity(t, i):
    e = np.round(np.arange(-0.8, 0.8 + 1e-9, 0.02), 3)
    prof, _ = bins_median(t, i, e)
    c = (e[:-1] + e[1:]) / 2
    lane = np.nanmedian(i[(t > -1.6) & (t < -0.6)]) if ((t > -1.6) & (t < -0.6)).sum() > 20 else np.nan
    out_ref = np.nanmedian(i[(t > 0.5) & (t < 0.9)]) if ((t > 0.5) & (t < 0.9)).sum() > 20 else np.nan
    w = (c > -0.45) & (c < 0.45) & np.isfinite(prof)
    if not w.any() or not np.isfinite(lane):
        return np.nan, np.nan, np.nan
    jp = np.where(w)[0][np.nanargmax(prof[w])]
    pk = prof[jp]
    if pk - lane < max(8.0, 0.25 * abs(lane)):              # no clear stripe
        return np.nan, np.nan, np.nan
    hi_in, hi_out = (pk + lane) / 2, (pk + (out_ref if np.isfinite(out_ref) else lane)) / 2
    j0 = jp
    while j0 > 0 and (not np.isfinite(prof[j0 - 1]) or prof[j0 - 1] > hi_in):
        j0 -= 1
    j1 = jp
    while j1 < len(prof) - 1 and (not np.isfinite(prof[j1 + 1]) or prof[j1 + 1] > hi_out):
        j1 += 1
    p_in, p_out = c[j0] - 0.01, c[j1] + 0.01
    return (p_in + p_out) / 2, p_in, p_out


def crossing(tc, m, start, stop, hold=0.15):
    ok = np.isfinite(m) & (tc >= start) & (tc <= stop)
    for j in np.where(ok & (m >= 0.5))[0]:
        seg = m[(tc >= tc[j]) & (tc <= tc[j] + hold)]
        if np.all(seg[np.isfinite(seg)] >= 0.5):
            return float(tc[j])
    return np.nan


def measure(s, t, z, i, min_points=500):
    r = dict(n_points=len(s))
    if len(s) < min_points:
        r["quality"] = "too few points"
        return r, None
    if len(s) > MAX_PER_EDGE:
        k = np.random.default_rng(0).choice(len(s), MAX_PER_EDGE, replace=False)
        s, t, z, i = s[k], t[k], z[k], i[k]
    r["density_per_ft2"] = round(len(s) / (2 * S_HALF * (T1 - T0)), 1)
    g = np.polyfit(s, z, 1)[0]                                 # along-road grade
    z = z - g * s
    pc, p_in, p_out = paint_from_intensity(t, i)
    r.update(paint_centre_ft=pc, paint_in_ft=p_in, paint_out_ft=p_out, paint_width_in=(p_out - p_in) * 12 if np.isfinite(pc) else np.nan)
    if not np.isfinite(pc):
        p_in, p_out = -0.155, 0.155                            # supplied centre, nominal 3.7-in stripe
    # material profiles on 0.05-ft bins
    tc, R = roughness(s, t, z)
    e = np.r_[tc - 0.025, tc[-1] + 0.025]
    I, _ = bins_median(t, i, e)
    A = (tc >= p_in - 0.9) & (tc <= p_in - 0.2)
    S = (tc >= p_out + 1.6) & (tc <= p_out + 2.4)
    feats = {}
    for nm, f in (("intensity", I), ("roughness", R)):
        fa, fs = np.nanmedian(f[A]) if np.isfinite(f[A]).sum() >= 4 else np.nan, np.nanmedian(f[S]) if np.isfinite(f[S]).sum() >= 4 else np.nan
        noise = np.nanmedian(np.abs(np.diff(f[A | S]))) * 1.4826 if np.isfinite(f[A | S]).sum() > 6 else np.nan
        r[f"{nm}_asphalt"], r[f"{nm}_strip"] = fa, fs
        sep = abs(fs - fa) / noise if np.isfinite(noise) and noise > 0 else np.nan
        r[f"{nm}_separation"] = round(float(sep), 2) if np.isfinite(sep) else np.nan
        if np.isfinite(sep) and sep >= 3:
            m = np.clip((f - fa) / (fs - fa), -0.5, 1.5)
            m = pd.Series(m).rolling(3, center=True, min_periods=1).median().to_numpy()   # 0.15-ft smoothing
            feats[nm] = m
            r[f"edge_{nm}_ft"] = crossing(tc, m, p_out + 0.03, p_out + 2.5)
        else:
            r[f"edge_{nm}_ft"] = np.nan
    if feats:
        M = np.nanmean(np.vstack(list(feats.values())), axis=0)
        r["edge_material_ft"] = crossing(tc, M, p_out + 0.03, p_out + 2.5)
        r["features_used"] = "+".join(feats)
        r["quality"] = "ok" if np.isfinite(r["edge_material_ft"]) else "contrast but no crossing"
    else:
        r["edge_material_ft"], r["features_used"], r["quality"] = np.nan, "", "no material contrast"
    r["asphalt_past_paint_ft"] = r["edge_material_ft"] - (pc if np.isfinite(pc) else 0.0)
    # fine cross-section, 0.1 ft
    zf, nf = bins_median(t, z, FINE)
    lane = np.nanmedian(zf[(FINE[:-1] >= -2.0) & (FINE[:-1] < -1.0)])
    If, _ = bins_median(t, i, FINE)
    cf = (FINE[:-1] + FINE[1:]) / 2
    Rf = np.interp(cf, tc[np.isfinite(R)], R[np.isfinite(R)]) if np.isfinite(R).sum() > 2 else np.full(len(cf), np.nan)
    return r, dict(z=(zf - lane).astype(np.float32), n=nf.astype(np.int32), i=If.astype(np.float32), rough=Rf.astype(np.float32))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("las"); ap.add_argument("targets"); ap.add_argument("out_dir")
    ap.add_argument("--max-chunks", type=int, default=0, help="test: stop after N chunks that reach the targets")
    ap.add_argument("--chunk", type=int, default=10_000_000)
    ap.add_argument("--tmp", default=None)
    ap.add_argument("--min-points", type=int, default=500, help="fewest points at an edge to measure it (local tests on thinned tiles only)")
    a = ap.parse_args()
    import laspy
    T = pd.read_csv(a.targets)
    XY = T[["x", "y"]].to_numpy(np.float64)
    N = T[["nx", "ny"]].to_numpy(np.float64)
    AL = T[["ax", "ay"]].to_numpy(np.float64)
    tree = cKDTree(XY)
    R = float(np.hypot(S_HALF, max(-T0, T1))) + 0.01
    lo, hi = XY.min(0) - R, XY.max(0) + R
    tmp = Path(tempfile.mkdtemp(prefix="edge_", dir=a.tmp))
    fh = open(tmp / "pts.bin", "wb")
    t_start, read, kept, hit = time.time(), 0, 0, 0
    with laspy.open(a.las) as f:
        print(a.las, f"{f.header.point_count:,} points; {len(T)} target edges", flush=True)
        for c, p in enumerate(f.chunk_iterator(a.chunk)):
            if a.max_chunks and hit >= a.max_chunks:
                print(f"test mode: stopped after {hit} chunks at the targets ({c} read)", flush=True)
                break
            read += len(p)
            x, y = np.asarray(p.x), np.asarray(p.y)
            m = (x >= lo[0]) & (x <= hi[0]) & (y >= lo[1]) & (y <= hi[1])
            if not m.any():
                continue
            w = np.where(m)[0]
            d, k = tree.query(np.c_[x[w], y[w]], distance_upper_bound=R)
            ok = np.isfinite(d)
            w, k = w[ok], k[ok]
            if not len(w):
                continue
            dx, dy = x[w] - XY[k, 0], y[w] - XY[k, 1]
            s = dx * AL[k, 0] + dy * AL[k, 1]
            t = dx * N[k, 0] + dy * N[k, 1]
            ok = (np.abs(s) <= S_HALF) & (t >= T0) & (t <= T1)
            if not ok.any():
                continue
            hit += 1
            w, k, s, t = w[ok], k[ok], s[ok], t[ok]
            rec = np.empty(len(w), REC)
            rec["s"], rec["t"], rec["z"] = s, t, np.asarray(p.z)[w]
            rec["i"], rec["e"] = np.asarray(p.intensity)[w], k
            fh.write(rec.tobytes())
            kept += len(w)
            if hit % 5 == 1:
                print(f"chunk {c}: {read / 1e6:,.0f} M read, {kept / 1e6:,.2f} M kept, {time.time() - t_start:,.0f} s", flush=True)
    fh.close()
    print(f"read {read:,} points, kept {kept:,} at the edges ({time.time() - t_start:,.0f} s)", flush=True)
    os.makedirs(a.out_dir, exist_ok=True)
    rows, fine = [], {k: np.full((len(T), len(FINE) - 1), np.nan, np.float32) for k in ("z", "i", "rough")}
    fine["n"] = np.zeros((len(T), len(FINE) - 1), np.int32)
    if kept:
        P = np.memmap(tmp / "pts.bin", REC, "r")
        order = np.argsort(P["e"], kind="stable")
        ek = P["e"][order]
        starts = np.searchsorted(ek, np.arange(len(T))); ends = np.searchsorted(ek, np.arange(len(T)), side="right")
    for j, tr in enumerate(T.itertuples()):
        base = dict(edge_id=tr.edge_id, chain=tr.chain, side=tr.side, station=tr.station)
        if not kept or ends[j] == starts[j]:
            rows.append({**base, "n_points": 0, "quality": "no points"}); continue
        q = P[np.sort(order[starts[j]:ends[j]])]
        r, fz = measure(q["s"].astype(np.float64), q["t"].astype(np.float64), q["z"].astype(np.float64), q["i"].astype(np.float64), a.min_points)
        rows.append({**base, **r})
        if fz is not None:
            for kk in fine:
                fine[kk][j] = fz[kk]
        if j % 200 == 0:
            print(f"measured {j + 1}/{len(T)} edges", flush=True)
    out = pd.DataFrame(rows)
    out.to_csv(Path(a.out_dir) / "edge_material.csv", index=False, float_format="%.4f")
    np.savez_compressed(Path(a.out_dir) / "edge_material_fine.npz", t_edges=FINE, edge_id=T.edge_id.to_numpy(), **fine)
    shutil.rmtree(tmp)
    ok = out.quality.eq("ok")
    print(f"\nedges {len(out)}: material edge found {ok.sum()}; quality {out.quality.value_counts().to_dict()}")
    if ok.any():
        v = out.asphalt_past_paint_ft[ok]
        print(f"asphalt past the paint (material): median {v.median():+.2f} ft, IQR {v.quantile(.25):+.2f} to {v.quantile(.75):+.2f}")
        if out.paint_width_in.notna().any():
            print(f"paint width re-measured: median {out.paint_width_in.median():.1f} in; paint centre vs supplied: median {out.paint_centre_ft.median():+.2f} ft")
    print("wrote", Path(a.out_dir) / "edge_material.csv", "and edge_material_fine.npz", f"({time.time() - t_start:,.0f} s total)")


if __name__ == "__main__":
    main()
