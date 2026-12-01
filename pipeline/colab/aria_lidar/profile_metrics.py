"""Road surface products from the same strip: profile, cross sections, cross slope, ruts, edge drop-off, ditches,
IRI and contours. Adapted from tools/beaverton_lidar_colab.ipynb, which read the LAS itself; this reads the strip.

usage: profile_metrics.py <road> <track>

Frame: the drive's smoothed path (v7_common.smooth_path), 1-ft rows along it and 0.5-ft columns across it out to 60 ft
(positive = right of travel), the same frame road_lines.py and edges_lidar.py use. Surface = mean height of the
cloth-simulation ground points in each cell. Center line and pavement edges come from road_lines_steps.csv (photo
masks); where a step has none, the LiDAR edges (lidar_edges.csv); otherwise the crown and +/-10 ft.

IRI is experimental: mobile-LiDAR noise inflates it (0.003 ft of white noise adds about 100 in/mi), so every value has
a noise floor beside it, the IRI this segment's estimated noise alone would give. Read IRI only well above its floor
and check one section against an inertial profiler before reporting it.

Writes inventory/<road>/surface_profile_1ft.csv, surface_sections_25ft.npz, surface_metrics_25ft.csv,
surface_iri_0.1mi.csv, surface_iri_100ft.csv, surface_contours.geojson.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from pyproj import Transformer
from scipy import ndimage
from scipy.linalg import expm
from scipy.spatial import cKDTree

sys.path.insert(0, ".")
from v7_common import ROADS, raw_memmap, smooth_path, stations  # noqa: E402

road, t = sys.argv[1], int(sys.argv[2])
D = Path("inventory") / road
D.mkdir(parents=True, exist_ok=True)
src = f"raw_reduced/{ROADS[road]['short']}_t{t:02d}.npz"
P = raw_memmap(src)
ground = np.load(src.replace(".npz", "_ground.npy"), mmap_mode="r")
O3 = np.load(src)["origin"]
O = stations(road)[["x", "y"]].iloc[0].to_numpy(float)
shift = O3[:2] - O                                       # strip origin vs path origin (both the first station: ~0)
PP, TT, NN = smooth_path(road, t)
NC, OFF_MAX, OFF_STEP = len(PP), 60.0, 0.5
NO = int(2 * OFF_MAX / OFF_STEP)
tree = cKDTree(PP)

cnt = np.zeros(NC * NO, np.int32); sz = np.zeros(NC * NO); si = np.zeros(NC * NO)
for s in range(0, len(P), 10_000_000):
    g = np.asarray(ground[s:s + 10_000_000])
    if not g.any():
        continue
    p = np.asarray(P[s:s + 10_000_000])[g]
    xy = p[:, :2].astype(np.float64) + shift
    d, i = tree.query(xy, distance_upper_bound=OFF_MAX + 2)
    ok = np.isfinite(d); i = np.where(ok, i, 0)
    off = ((xy - PP[i]) * NN[i]).sum(1)
    io = ((off + OFF_MAX) / OFF_STEP).astype(np.int64)
    ok &= (io >= 0) & (io < NO)
    cell = (i * NO + io)[ok]
    cnt += np.bincount(cell, minlength=NC * NO).astype(np.int32)
    sz += np.bincount(cell, p[ok, 2] + O3[2], NC * NO); si += np.bincount(cell, p[ok, 3], NC * NO)
G = np.where(cnt > 0, sz / np.maximum(cnt, 1), np.nan).reshape(NC, NO)
INT = np.where(cnt > 0, si / np.maximum(cnt, 1), np.nan).reshape(NC, NO)
OFFS = -OFF_MAX + OFF_STEP * (np.arange(NO) + 0.5)
CHS = np.arange(NC, dtype=float)
print("surface grid", NC, "x", NO, "coverage", np.isfinite(G).mean().round(3), flush=True)

# center line and pavement edges per row (offsets from the path)
steps = pd.read_csv(D / "road_lines_steps.csv") if (D / "road_lines_steps.csv").exists() else pd.DataFrame()
ledge = pd.read_csv(D / "lidar_edges.csv") if (D / "lidar_edges.csv").exists() else pd.DataFrame()


def from_steps(kind, side):
    if steps.empty:
        return np.full(NC, np.nan)
    q = steps[(steps.track == t) & (steps.kind == kind) & (steps.side == side)].sort_values("chain_ft")
    out = np.full(NC, np.nan)
    if len(q):
        ch, pos = q.chain_ft.to_numpy(float), q.pos.to_numpy(float)
        j = np.clip(np.searchsorted(ch, CHS), 1, len(ch) - 1) if len(ch) > 1 else np.zeros(NC, int)
        gap = np.minimum(np.abs(CHS - ch[j]), np.abs(CHS - ch[np.maximum(j - 1, 0)]))
        out = np.where(gap <= 50, np.interp(CHS, ch, pos), np.nan)
    return out


def from_lidar(side):
    out = np.full(NC, np.nan)
    if not ledge.empty:
        for e in ledge[(ledge.track == t) & (ledge.kind == "pavement edge") & (ledge.side == side)].itertuples():
            out[int(max(0, e.start_chain_ft)):int(min(NC, e.end_chain_ft + 1))] = e.offset_ft
    return out


gsm = ndimage.uniform_filter1d(np.nan_to_num(G, nan=-1e9), 21, axis=0)
crown = OFFS[np.argmax(np.where(np.abs(OFFS)[None, :] <= 12, gsm, -1e18), axis=1)]
centre = from_steps("center line", "center")
csrc = np.where(np.isfinite(centre), "photo masks", "crown")
centre = ndimage.median_filter(np.where(np.isfinite(centre), centre, crown), 51)
eL, eR = from_steps("pavement edge", "left"), from_steps("pavement edge", "right")
eL = np.where(np.isfinite(eL), eL, from_lidar("left")); eR = np.where(np.isfinite(eR), eR, from_lidar("right"))
edge_src = np.where(np.isfinite(eL) & np.isfinite(eR), "measured", "assumed 10 ft")
eL = np.where(np.isfinite(eL), eL, centre - 10) - centre      # relative to the center line from here on
eR = np.where(np.isfinite(eR), eR, centre + 10) - centre
eL, eR = ndimage.median_filter(eL, 25), ndimage.median_filter(eR, 25)


def zat(i, o0, o1, half=0):
    rows = slice(max(0, i - half), min(NC, i + half + 1))
    w = (OFFS - centre[i] >= o0) & (OFFS - centre[i] <= o1)
    v = G[rows][:, w]
    return np.nanmedian(v) if np.isfinite(v).any() else np.nan


zc = pd.Series([zat(i, -0.75, 0.75) for i in range(NC)]).interpolate(limit=5).to_numpy()
grade = np.gradient(ndimage.uniform_filter1d(np.nan_to_num(zc, nan=np.nanmean(zc)), 51)) * 100
pd.DataFrame(dict(chain_ft=CHS, crown_z_ft=np.round(zc, 3), grade_pct=grade.round(2), centre_offset_from_path_ft=centre.round(2),
                  centre_source=csrc, pave_L_ft=eL.round(2), pave_R_ft=eR.round(2), edge_source=edge_src)).to_csv(D / "surface_profile_1ft.csv", index=False)
st = np.arange(0, NC, 25)
SEC = np.array([np.nanmedian(G[max(0, i - 1):i + 2], axis=0) for i in st])
np.savez_compressed(D / "surface_sections_25ft.npz", chain_ft=CHS[st], offset_from_path_ft=OFFS, z_ft=SEC.astype(np.float32),
                    centre_offset_ft=centre[st], pave_L=eL[st], pave_R=eR[st])


def secz(i, half=2):
    return np.nanmedian(G[max(0, i - half):i + half + 1], axis=0), OFFS - centre[i]


def fit_slope(z, oc, a, b):
    w = (oc >= a) & (oc <= b) & np.isfinite(z)
    return np.polyfit(oc[w], z[w], 1)[0] if w.sum() >= 6 else np.nan


def rut(z, oc, a, b, se=6.0):
    w = (oc >= a) & (oc <= b) & np.isfinite(z); o = oc[w]; zz = z[w]; best = np.nan
    if len(o) < 10:
        return np.nan
    for j in range(len(o)):
        k = np.searchsorted(o, o[j] + se)
        if k >= len(o):
            break
        ln = zz[j] + (zz[k] - zz[j]) * (o[j:k + 1] - o[j]) / (o[k] - o[j])
        gap = np.max(ln - zz[j:k + 1]); best = gap if not np.isfinite(best) else max(best, gap)
    return best * 12


def r2(v, k=2):
    return round(float(v), k) if np.isfinite(v) else None


rows = []
for i in st:
    z, oc = secz(i)
    L, R = eL[i], eR[i]
    sL, sR = fit_slope(z, oc, L + 1, -1), fit_slope(z, oc, 1, R - 1)
    med = lambda m: np.nanmedian(z[m]) if np.isfinite(z[m]).any() else np.nan  # noqa: E731
    zinL, zoutL = med((oc >= L + 0.25) & (oc <= L + 1.0)), med((oc >= L - 1.0) & (oc <= L - 0.25))
    zinR, zoutR = med((oc <= R - 0.25) & (oc >= R - 1.0)), med((oc <= R + 1.0) & (oc >= R + 0.25))

    def ditch(side):
        w = ((oc <= L - 6) & (oc >= L - 40)) if side < 0 else ((oc >= R + 6) & (oc <= R + 40))
        w &= np.isfinite(z)
        if w.sum() < 5:
            return np.nan, np.nan
        j = np.argmin(np.where(w, z, np.inf))
        return (zinL if side < 0 else zinR) - z[j], oc[j]
    dL, doL = ditch(-1); dR, doR = ditch(1)
    zr, _ = secz(i, 5)
    rows.append(dict(chain_ft=CHS[i], edge_source=edge_src[i], cross_slope_L_pct=r2(sL * 100), cross_slope_R_pct=r2(-sR * 100),
                     rut_L_in=r2(rut(zr, oc, L + 0.5, -0.5)), rut_R_in=r2(rut(zr, oc, 0.5, R - 0.5)),
                     edge_drop_L_in=r2((zinL - zoutL) * 12), edge_drop_R_in=r2((zinR - zoutR) * 12),
                     ditch_L_depth_ft=r2(dL), ditch_L_offset_ft=r2(doL, 1), ditch_R_depth_ft=r2(dR), ditch_R_offset_ft=r2(doR, 1)))
pd.DataFrame(rows).to_csv(D / "surface_metrics_25ft.csv", index=False)


def iri_m_per_km(y_m, dx_m):
    k = max(1, int(round(0.25 / dx_m)))
    y = np.convolve(y_m, np.ones(k) / k, "valid")
    K1, K2, C, MU, V = 653.0, 63.3, 6.0, 0.15, 80 / 3.6
    A = np.array([[0, 1, 0, 0], [-K2, -C, K2, C], [0, 0, 0, 1], [K2 / MU, C / MU, -(K1 + K2) / MU, -C / MU]])
    B = np.array([0, 0, 0, K1 / MU])
    ST = expm(A * dx_m / V); PR = np.linalg.solve(A, (ST - np.eye(4)) @ B)
    n11 = min(len(y) - 1, int(round(11 / dx_m)))
    s0 = (y[n11] - y[0]) / (n11 * dx_m)
    s = np.array([s0, 0, s0, 0]); acc = 0.0
    sl = np.diff(y) / dx_m
    for r in sl:
        s = ST @ s + PR * r; acc += abs(s[0] - s[2])
    return acc / len(sl) * 1000


FT_M = 0.3048006
WP = {"L_outer": -7.65, "L_inner": -2.05, "R_inner": 2.05, "R_outer": 7.65}
prof = {n: pd.Series([zat(i, o - 0.5, o + 0.5) for i in range(NC)]).interpolate(limit=3).to_numpy() for n, o in WP.items()}
for seg, name in ((528, "0.1mi"), (100, "100ft")):
    out = []
    for a0 in range(0, NC - seg + 1, seg):
        row = dict(from_ft=a0, to_ft=a0 + seg)
        for n, v in prof.items():
            part = v[a0:a0 + seg]
            if not np.isfinite(part).all():
                row[f"iri_{n}_in_mi"] = row[f"floor_{n}_in_mi"] = None
                continue
            d2 = np.diff(part, 2)
            sigma = 1.4826 * np.median(np.abs(d2 - np.median(d2))) / np.sqrt(6)
            noise = np.random.default_rng(a0).normal(0, sigma, len(part))
            row[f"iri_{n}_in_mi"] = round(iri_m_per_km(part * FT_M, FT_M) * 63.36)
            row[f"floor_{n}_in_mi"] = round(iri_m_per_km(noise * FT_M, FT_M) * 63.36)
        out.append(row)
    pd.DataFrame(out).to_csv(D / f"surface_iri_{name}.csv", index=False)

import matplotlib  # noqa: E402
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
Gs = ndimage.gaussian_filter(np.where(np.isfinite(G), G, np.nanmean(G)), 1.0)
Gs[ndimage.binary_dilation(~np.isfinite(G), iterations=2)] = np.nan
feats = []
if np.isfinite(Gs).any():
    lv = np.arange(np.floor(np.nanmin(Gs)), np.ceil(np.nanmax(Gs)) + 1, 1.0)
    cs = plt.contour(OFFS, CHS, Gs, levels=lv)
    to_ll = Transformer.from_crs(3435, 4326, always_xy=True)
    for lev, segs in zip(cs.levels, cs.allsegs):
        for sg in segs:
            if len(sg) < 4:
                continue
            o, c = sg[:, 0], np.clip(sg[:, 1].round().astype(int), 0, NC - 1)
            X = PP[c, 0] + o * NN[c, 0] + O[0]; Y = PP[c, 1] + o * NN[c, 1] + O[1]
            lon, lat = to_ll.transform(X, Y)
            feats.append(dict(type="Feature", properties=dict(z_ft=float(lev), index=bool(lev % 5 == 0)),
                              geometry=dict(type="LineString", coordinates=np.round(np.c_[lon, lat], 7).tolist())))
json.dump(dict(type="FeatureCollection", features=feats), open(D / "surface_contours.geojson", "w"))
m = pd.DataFrame(rows)
print(f"profile {NC} ft; edges measured on {np.mean(edge_src == 'measured'):.0%} of rows; ruts median L {m.rut_L_in.median()} / R {m.rut_R_in.median()} in;"
      f" {len(feats)} contour lines", flush=True)
