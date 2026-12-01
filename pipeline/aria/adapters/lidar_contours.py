"""Whole-foot contours on NAVD88 (3DEP), re-levelled locally from the LiDAR web point tiles.

The Colab run contours its ground grid at whole feet of the survey datum (profile_metrics.py). After the along-road
tie (aria.datum, about +3.1 to +3.4 ft) those lines would sit at fractional feet: not contours. Shifting the labels is not allowed, so the grid is rebuilt
here and contoured again at whole feet of NAVD88.

The grid is profile_metrics.py's: the drive's smoothed path in 1-ft rows, 0.5-ft columns out to 60 ft either side,
each cell the mean height of the cloth-simulation ground points in it; smoothed with a 1-cell Gaussian, cells within 2
of a gap left blank; contours by matplotlib at every whole foot. The only difference is the input: the web point tiles
(roads/<id>/web/points, ground class, voxel-thinned to 0.35 ft, the highest point per voxel) instead of every ground
point of the strip. How far that moves the surface is measured on every run against the Colab grid's own 25-ft
sections (surface_sections_25ft.npz, 3-row medians of the full-resolution grid) and written into the dataset's
validation block. verify/datum_fix_check.py also compares the contour lines themselves, on the survey datum.
"""
import json
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree


OFF_MAX, OFF_STEP = 60.0, 0.5


def ground_grid(web_dir, P, N):
    """Mean ground height (survey datum) per path cell from the point tiles. P, N: path points (absolute EPSG:3435) and
    right normals, one per 1-ft row. Returns G (rows x columns, NaN where no ground point), the offsets of the columns."""
    web_dir = Path(web_dir)
    NC, NO = len(P), int(2 * OFF_MAX / OFF_STEP)
    tree = cKDTree(P)
    cnt = np.zeros(NC * NO, np.int64)
    sz = np.zeros(NC * NO)
    index = json.loads((web_dir / "points_index.json").read_text())
    from .lidar_web import point_tie_cft, rows_for
    rows = rows_for(index, json.loads((web_dir / "intensity_index.json").read_text())) if (web_dir / "intensity_index.json").exists() else None
    for t in index["tiles"]:
        buf = (web_dir / t["file"]).read_bytes()
        n = int(np.frombuffer(buf, np.uint32, 1, 8)[0])
        org = np.array(t["origin"], float)                             # the index's origin (the file's, plus any tie)
        shift = -untie_of(index, t)                                    # origins already tied: back to the survey datum
        xyz = np.frombuffer(buf, np.int16, 3 * n, 40).reshape(n, 3) / 100.0 + org
        g = xyz[np.frombuffer(buf, np.uint8, n, 40 + 9 * n) == 0]
        g[:, 2] += shift
        if rows is not None:                                           # tied point by point: take each point's own part off
            g[:, 2] -= point_tie_cft(index, t, g[:, :2], rows) / 100.0
        d, i = tree.query(g[:, :2], distance_upper_bound=OFF_MAX + 2)
        ok = np.isfinite(d)
        i = np.where(ok, i, 0)
        off = ((g[:, :2] - P[i]) * N[i]).sum(1)
        io = ((off + OFF_MAX) / OFF_STEP).astype(np.int64)
        ok &= (io >= 0) & (io < NO)
        cell = (i * NO + io)[ok]
        cnt += np.bincount(cell, minlength=NC * NO)
        sz += np.bincount(cell, g[ok, 2], NC * NO)
    G = np.where(cnt > 0, sz / np.maximum(cnt, 1), np.nan).reshape(NC, NO)
    return G, -OFF_MAX + OFF_STEP * (np.arange(NO) + 0.5)


def untie_of(index, tile):
    """the tie already added to this tile's origin in points_index.json (per tile, or one value for all), else 0"""
    if "tie_ft" in tile:
        return float(tile["tie_ft"])
    return float((index.get("datum") or {}).get("tie_ft") or 0.0)


def contour_lines(G, P, N, tie_ft, interval=1.0):
    """profile_metrics.py's contouring of G + tie_ft at whole multiples of `interval`: contour records (lon/lat).
    tie_ft: one number, or one per grid row (the tie at each row's road station)."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from pyproj import Transformer
    NC, NO = G.shape
    offs = -OFF_MAX + OFF_STEP * (np.arange(NO) + 0.5)
    chs = np.arange(NC, dtype=float)
    Z = G + np.reshape(np.broadcast_to(np.asarray(tie_ft, float), (NC,)), (NC, 1))
    Gs = ndimage.gaussian_filter(np.where(np.isfinite(Z), Z, np.nanmean(Z)), 1.0)
    Gs[ndimage.binary_dilation(~np.isfinite(Z), iterations=2)] = np.nan
    out = []
    if not np.isfinite(Gs).any():
        return out
    lv = np.arange(np.floor(np.nanmin(Gs) / interval), np.ceil(np.nanmax(Gs) / interval) + 1) * interval
    fig = plt.figure()
    cs = plt.contour(offs, chs, Gs, levels=lv)
    to_ll = Transformer.from_crs(3435, 4326, always_xy=True)
    for lev, segs in zip(cs.levels, cs.allsegs):
        for sg in segs:
            if len(sg) < 4:
                continue
            o, c = sg[:, 0], np.clip(sg[:, 1].round().astype(int), 0, NC - 1)
            lon, lat = to_ll.transform(P[c, 0] + o * N[c, 0], P[c, 1] + o * N[c, 1])
            z = round(float(lev), 2)
            out.append({"geometry": {"type": "LineString", "coordinates": np.round(np.c_[lon, lat], 7).tolist()},
                        "z_ft": z, "index": bool(round(z) % 5 == 0)})
    plt.close(fig)
    return out


def grid_check(G, run_dir):
    """Local grid against the Colab grid's 25-ft sections (same cells, 3-row median): validation entries."""
    sec = np.load(Path(run_dir) / "surface_sections_25ft.npz")
    rows = sec["chain_ft"].astype(int)
    with np.errstate(all="ignore"):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            mine = np.array([np.nanmedian(G[max(0, i - 1):i + 2], axis=0) for i in rows])
    d = mine - sec["z_ft"]
    offs = sec["offset_from_path_ft"]
    out = []
    for lo, hi, scope in ((-12, 12, "within 12 ft of the drive"), (-60, -12, "12-60 ft left"), (12, 60.1, "12-60 ft right")):
        v = d[:, (offs >= lo) & (offs < hi)].ravel()
        v = v[np.isfinite(v)]
        if not len(v):
            continue
        out.append({"metric": "ground grid rebuilt from the point tiles minus the Colab grid, median ft", "value": round(float(np.median(v)), 3),
                    "scope": scope,
                    "reference": f"{len(v):,} cells of the Colab run's 25-ft sections (surface_sections_25ft.npz, every ground point); "
                                 f"5-95% {np.percentile(v, 5):+.3f} to {np.percentile(v, 95):+.3f} ft"})
    return out
