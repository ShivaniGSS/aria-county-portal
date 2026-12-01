"""Wider terrain from the USGS 3DEP 1-m DEM: the corridor beyond the LiDAR (about +-500 ft), its contours, and the
drainage along the ditches.

The LiDAR covers +-60 ft of the drive. Drainage, intersection sight triangles and context need more, so the public
USGS 3DEP ImageServer (bare earth, NAVD88, metres) is read with exportImage on a 1-m lattice in Illinois East State
Plane ft (EPSG:3435) and cached as .npz. It is the DEM our LiDAR is tied to (aria.datum), so the two meet on the same
datum; how well they meet at the +-60-ft boundary is measured, not assumed (join_check).

  fetch(...)         the DEM over a corridor: a Dem (heights in US survey ft, NAVD88), cached
  contours(...)      whole-foot contours of the DEM outside the LiDAR (|offset from the drive| >= 60 ft) and within
                     500 ft of the drive; every record says source usgs-3dep-1m
  join_check(...)    DEM minus LiDAR ground at the boundary, and how far apart the same contour level crosses it
  drainage(...)      ditch reaches (which way the water runs along each ditch bottom, LiDAR), low points (sags in
                     the ditch bottom), each checked against the DEM along the same ditch line; and from each low point
                     the DEM's steepest-descent path: where the water leaves the corridor or which closed hollow
                     it ends in (the DEM does not see culverts)

Nothing here is LiDAR-measured except the ditch bottoms; every DEM-derived value says so.
"""
import io
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

URL = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
M2FT = 3937 / 1200                  # US survey ft per metre
PX = M2FT                           # one DEM pixel = 1 m
SOURCE = "usgs-3dep-1m"
LIDAR_HALF = 60.0                   # the LiDAR grid's half-width from the drive (lidar_contours.OFF_MAX)
CORRIDOR = 500.0
PIECE = 2400                        # pixels per exportImage request side (the server allows 8000)


class Dem:
    """A north-up raster: Z[r, c] at x = x0 + (c + 0.5) * px, y = y1 - (r + 0.5) * px (EPSG:3435 ft); NaN = no data."""

    def __init__(self, Z, x0, y1, px=PX, meta=None):
        self.Z, self.x0, self.y1, self.px, self.meta = Z, float(x0), float(y1), float(px), meta or {}

    def at(self, x, y):
        """bilinear height (ft) at map points; NaN outside"""
        x, y = np.asarray(x, float), np.asarray(y, float)
        c = (x - self.x0) / self.px - 0.5
        r = (self.y1 - y) / self.px - 0.5
        return ndimage.map_coordinates(self.Z, [r.ravel(), c.ravel()], order=1, mode="constant", cval=np.nan).reshape(x.shape)

    def xs(self):
        return self.x0 + (np.arange(self.Z.shape[1]) + 0.5) * self.px

    def ys(self):
        return self.y1 - (np.arange(self.Z.shape[0]) + 0.5) * self.px


def _get(q):
    last = None
    for attempt in range(6):
        try:
            return urllib.request.urlopen(URL + "?" + urllib.parse.urlencode(q), timeout=180).read()
        except Exception as e:  # network hiccups: the public server drops requests now and then
            last = e
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"USGS 3DEP exportImage failed: {last}")


def fetch(xy, half=CORRIDOR + 60, cache_dir=None, tag="corridor"):
    """The 3DEP DEM over the bounding box of the points `xy` (EPSG:3435) padded by `half` ft, on a 1-m lattice."""
    import tifffile
    xy = np.asarray(xy, float)
    x0 = np.floor((xy[:, 0].min() - half) / PX) * PX
    y0 = np.floor((xy[:, 1].min() - half) / PX) * PX
    W = int(np.ceil((xy[:, 0].max() + half - x0) / PX))
    H = int(np.ceil((xy[:, 1].max() + half - y0) / PX))
    y1 = y0 + H * PX
    key = f"3dep_{tag}_{x0:.2f}_{y0:.2f}_{W}x{H}.npz"
    if cache_dir is not None and (Path(cache_dir) / key).exists():
        f = np.load(Path(cache_dir) / key, allow_pickle=False)
        return Dem(f["Z"], float(f["x0"]), float(f["y1"]), meta=json.loads(str(f["meta"])))
    if W * H > 60_000_000:
        raise ValueError(f"corridor box too large for one raster ({W} x {H} px)")
    Z = np.full((H, W), np.nan, np.float32)
    for r0 in range(0, H, PIECE):
        for c0 in range(0, W, PIECE):
            h, w = min(PIECE, H - r0), min(PIECE, W - c0)
            bx0, by1 = x0 + c0 * PX, y1 - r0 * PX
            q = dict(bbox=f"{bx0},{by1 - h * PX},{bx0 + w * PX},{by1}", bboxSR=3435, imageSR=3435, size=f"{w},{h}",
                     format="tiff", pixelType="F32", noData=-9999, interpolation="RSP_BilinearInterpolation", f="image")
            a = tifffile.imread(io.BytesIO(_get(q))).astype(np.float32)
            if a.ndim == 3:
                a = a[..., 0]
            a = np.where((a < -1000) | (a > 9000), np.nan, a) * M2FT
            Z[r0:r0 + h, c0:c0 + w] = a[:h, :w]
    meta = {"service": URL, "fetched_on": time.strftime("%Y-%m-%d"), "pixel_ft": PX, "crs": "EPSG:3435",
            "vertical": "NAVD88 (USGS 3DEP 1-m DEM, metres converted to US survey ft)", "interpolation": "bilinear"}
    if cache_dir is not None:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        np.savez_compressed(Path(cache_dir) / key, Z=Z, x0=x0, y1=y1, meta=json.dumps(meta))
    return Dem(Z, x0, y1, meta=meta)


def _path_frame(P, N):
    tree = cKDTree(P)

    def off_of(xy):
        d, i = tree.query(xy)
        off = ((xy - P[i]) * N[i]).sum(1)
        return d, i, off
    return off_of


def contours(dem, P, N, interval=1.0, index_every=5, smooth_px=1.0, simplify_ft=1.0):
    """Whole-foot contours of the DEM between 60 ft (the LiDAR's edge) and 500 ft of the drive path P (1-ft rows, right
    normals N). Lines are cut where they enter the LiDAR band or leave the corridor. -> records (lon/lat)."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from pyproj import Transformer
    from shapely.geometry import LineString
    off_of = _path_frame(P, N)
    Z = dem.Z.astype(float)
    ok = np.isfinite(Z)
    Zs = ndimage.gaussian_filter(np.where(ok, Z, np.nanmean(Z)), smooth_px)
    Zs[~ndimage.binary_erosion(ok, iterations=2)] = np.nan
    # only the corridor: blank the raster outside 500 ft (+ a margin, cut exactly below)
    X, Y = np.meshgrid(dem.xs(), dem.ys())
    d, _, _ = off_of(np.c_[X.ravel(), Y.ravel()])
    Zs[(d.reshape(X.shape) > CORRIDOR + 3 * PX)] = np.nan
    lv = np.arange(np.ceil(np.nanmin(Zs) / interval), np.floor(np.nanmax(Zs) / interval) + 1) * interval
    fig = plt.figure()
    cs = plt.contour(dem.xs(), dem.ys(), Zs, levels=lv)
    to_ll = Transformer.from_crs(3435, 4326, always_xy=True)
    out = []
    for lev, segs in zip(cs.levels, cs.allsegs):
        for sg in segs:
            if len(sg) < 3:
                continue
            dd, ii, oo = off_of(sg)
            # inside the corridor: within 500 ft of the drive; outside the LiDAR: |offset| >= 60 or beyond the drive's ends
            inside_lidar = (np.abs(oo) < LIDAR_HALF) & (ii > 0) & (ii < len(P) - 1)
            keep = (dd <= CORRIDOR) & ~inside_lidar
            # split into runs of kept vertices
            idx = np.flatnonzero(keep)
            if not len(idx):
                continue
            runs = np.split(idx, np.flatnonzero(np.diff(idx) > 1) + 1)
            for rn in runs:
                if len(rn) < 2:
                    continue
                ln = LineString(sg[rn]).simplify(simplify_ft)
                c = np.asarray(ln.coords)
                if len(c) < 2 or ln.length < 5:
                    continue
                lon, lat = to_ll.transform(c[:, 0], c[:, 1])
                z = round(float(lev), 2)
                out.append({"geometry": {"type": "LineString", "coordinates": np.round(np.c_[lon, lat], 7).tolist()},
                            "z_ft": z, "index": bool(round(z) % index_every == 0), "source": SOURCE})
    plt.close(fig)
    return out


def join_check(dem, P, N, G, offs_grid, lidar_records=None, dem_records=None, tie_rows=None):
    """How well the DEM meets the LiDAR at the +-60-ft boundary.

    1. Heights: DEM minus the LiDAR ground grid (tied, survey + tie_rows) in the outermost LiDAR cells (57-60 ft
       out each side), every 5 ft of chain.
    2. Lines: where a LiDAR contour reaches the boundary (a vertex 58-60 ft out), the distance to the nearest DEM
       contour vertex of the same level within 15 ft of the boundary.
    -> validation entries (list) and a dict of numbers for the check script."""
    from pyproj import Transformer
    out, num = [], {}
    rows = np.arange(0, len(P), 5)
    for side, sg in (("left", -1), ("right", 1)):
        cols = np.flatnonzero((sg * offs_grid >= LIDAR_HALF - 3) & (sg * offs_grid < LIDAR_HALF))
        zl = np.nanmedian(G[np.ix_(rows, cols)], axis=1) + (tie_rows[rows] if tie_rows is not None else 0.0)
        o = float(np.mean(offs_grid[cols]))
        xy = P[rows] + o * N[rows]
        zd = dem.at(xy[:, 0], xy[:, 1])
        dz = zd - zl
        dz = dz[np.isfinite(dz)]
        num[f"dz_{side}"] = dz
        out.append({"metric": "USGS 3DEP DEM minus LiDAR ground at the edge of the LiDAR, median ft", "value": round(float(np.median(dz)), 2),
                    "scope": f"{side} side, 57-60 ft from the drive",
                    "reference": f"{len(dz)} points every 5 ft; IQR {np.percentile(dz, 25):+.2f} to {np.percentile(dz, 75):+.2f} ft, "
                                 f"90% within {np.percentile(np.abs(dz), 90):.2f} ft"})
    if lidar_records and dem_records:
        fwd = Transformer.from_crs(4326, 3435, always_xy=True)
        off_of = _path_frame(P, N)
        by = {}
        for r in dem_records:
            c = np.c_[fwd.transform(*np.asarray(r["geometry"]["coordinates"]).T)]
            _, ii, oo = off_of(c)
            m = (np.abs(np.abs(oo) - LIDAR_HALF) < 15) & (ii > 0) & (ii < len(P) - 1)
            if m.any():
                by.setdefault(r["z_ft"], []).append(c[m])
        trees = {z: cKDTree(np.concatenate(v)) for z, v in by.items()}
        gaps = []
        for r in lidar_records:
            c = np.c_[fwd.transform(*np.asarray(r["geometry"]["coordinates"]).T)]
            for e in (c[0], c[-1]):
                _, ii, oo = off_of(e[None])
                if abs(oo[0]) >= LIDAR_HALF - 2 and 0 < ii[0] < len(P) - 1:
                    t = trees.get(r["z_ft"])
                    gaps.append(t.query(e)[0] if t is not None else np.inf)
        gaps = np.array(gaps)
        num["line_gap"] = gaps
        fin = gaps[np.isfinite(gaps)]
        if len(gaps):
            out.append({"metric": "LiDAR contour end at the +-60-ft boundary to the nearest USGS 3DEP contour of the same level, median ft",
                        "value": round(float(np.median(fin)), 1) if len(fin) else None, "scope": "contour join at the edge of the LiDAR",
                        "reference": f"{len(gaps)} LiDAR contour ends; {np.mean(gaps <= 5) * 100:.0f}% within 5 ft, "
                                     f"{np.mean(gaps <= 20) * 100:.0f}% within 20 ft, {np.mean(~np.isfinite(gaps)) * 100:.0f}% with no "
                                     "3DEP line of that level near the boundary (flat ground: a 1-ft level can wander far)"})
    return out, num


# ---------------------------------------------------------------- drainage along the ditches

def _runmed(v, n):
    from pandas import Series
    return Series(v).rolling(n, center=True, min_periods=max(2, n // 2)).median().to_numpy()


def ditch_lines(sections, road):
    """Per side, the ditch bottom along the road from the section records (LiDAR): station, offset from the road
    centre line, tied bottom height. Picks that jump more than 8 ft across from the 5-section running median of
    the ditch offset (the low point jumped to a field furrow or a driveway pipe end) are dropped."""
    out = {}
    for s in "LR":
        st, of, z = [], [], []
        for r in sections:
            dd = (r.get("ditch_offset_ft") or {}).get(s)
            dep = ((r.get("ditch_depth_ft") or {}).get(s) or {}).get("value")
            if dd is None or dep is None:
                continue
            p = np.asarray(r["points"], float)
            k0 = r["ref"].get("offset_ft") or 0.0
            zz = np.interp(dd - k0, p[:, 0], p[:, 1])
            st.append(r["ref"]["station_ft"]); of.append(dd); z.append(zz)
        st, of, z = map(np.asarray, (st, of, z))
        o = np.argsort(st)
        st, of, z = st[o], of[o], z[o]
        good = np.abs(of - _runmed(of, 5)) <= 8.0
        out[s] = (st[good], of[good], z[good])
    return out


def _grade(st, z, half=50.0):
    """ditch-bottom grade (%, + = rising up-station) by a line fitted within +-half ft of each station"""
    g = np.full(len(st), np.nan)
    for i, s in enumerate(st):
        m = np.abs(st - s) <= half
        if m.sum() >= 3 and np.ptp(st[m]) >= half:
            g[i] = np.polyfit(st[m], z[m], 1)[0] * 100
    return g


FLAT_PCT = 0.10          # under 0.1 % the ditch is called flat (the LiDAR ditch bottom is good to ~0.05 ft per 25 ft)
SAG_MIN_FT = 0.25        # a low point holds at least this much water before it spills either way
LOW_MERGE_FT = 150.0     # low points closer than this along one ditch are one sag
GAP_FT = 60.0            # ditch picks further apart than this break a reach


def drainage(sections, road, dem, road_id, P=None, N=None):
    """Ditch reaches (flow direction), low points and DEM flow paths from the low points: (records, numbers)."""
    from pyproj import Transformer
    to_ll = Transformer.from_crs(3435, 4326, always_xy=True)
    lines = ditch_lines(sections, road)
    recs, num = [], {"agree": [], "n_reach": 0}
    for s, (st, of, z) in lines.items():
        side = s
        if len(st) < 5:
            continue
        zs = _runmed(z, 3)                                    # 75-ft running median: one-section dips are not sags
        g = _grade(st, zs)
        xy = np.array([road.point_xy(a, b) for a, b in zip(st, of)])
        zd = dem.at(xy[:, 0], xy[:, 1])
        gd = _grade(st, ndimage.gaussian_filter1d(zd, 1.0))
        # split at gaps, then into runs of one direction
        brk = np.r_[0, np.flatnonzero(np.diff(st) > GAP_FT) + 1, len(st)]
        for a, b in zip(brk[:-1], brk[1:]):
            if b - a < 3:
                continue
            dirn = np.where(np.isnan(g[a:b]), 0, np.where(g[a:b] > FLAT_PCT, 1, np.where(g[a:b] < -FLAT_PCT, -1, 0)))
            cut = np.r_[0, np.flatnonzero(np.diff(dirn) != 0) + 1, b - a]
            for u, v in zip(cut[:-1], cut[1:]):
                if v - u < 2:
                    continue
                i0, i1 = a + u, a + v - 1
                d = int(dirn[u])
                grade = float(np.polyfit(st[i0:i1 + 1], zs[i0:i1 + 1], 1)[0] * 100)
                if d == 0 and abs(grade) >= FLAT_PCT:     # the local grade was blank on a short run: the reach's own fit decides
                    d = 1 if grade > 0 else -1
                gdem = float(np.polyfit(st[i0:i1 + 1], zd[i0:i1 + 1], 1)[0] * 100) if np.isfinite(zd[i0:i1 + 1]).all() else np.nan
                ln = np.c_[to_ll.transform(xy[i0:i1 + 1, 0], xy[i0:i1 + 1, 1])]
                flow = {1: "down-station", -1: "up-station", 0: "flat"}[d]      # water runs downhill: rising up-station -> flows down-station
                agree = None
                if d != 0 and np.isfinite(gdem) and abs(gdem) >= FLAT_PCT:
                    agree = bool(np.sign(gdem) == np.sign(grade))
                    num["agree"].append((agree, st[i1] - st[i0], abs(grade)))
                flags = ["unreviewed-drainage"]
                if agree is False:
                    flags.append("3dep-disagrees")
                if agree is None and d != 0:
                    flags.append("3dep-flat")
                recs.append({
                    "id": f"{road_id}:ditch-{s.lower()}-{int(st[i0]):05d}", "kind": "ditch_reach",
                    "ref": road.ref(st[i0], float(np.median(of[i0:i1 + 1])), station_end_ft=round(float(st[i1]), 1)),
                    "geometry": {"type": "LineString", "coordinates": np.round(ln, 7).tolist()},
                    "flow_direction": flow, "source": "lidar",
                    "grade_pct": {"value": round(grade, 2), "unit": "pct",
                                  "method": "ditch-bottom grade along the reach (LiDAR ditch bottoms every 25 ft, 75-ft running median, "
                                            f"line fit); flat under {FLAT_PCT}%; USGS 3DEP DEM along the same line: "
                                            + (f"{gdem:+.2f}%" if np.isfinite(gdem) else "no data")},
                    "quality": {"review": "unreviewed", "flags": flags}})
                num["n_reach"] += 1
        # low points: a local minimum of the smoothed ditch bottom holding >= SAG_MIN_FT of water before it spills. Each
        # side spills at the highest ditch bottom between here and the first lower point that way (or the reach's end);
        # the shallower spill is the depth. Minima within LOW_MERGE_FT of each other are one sag (lowest kept).
        def spill(seq, z0):
            low = np.flatnonzero(seq < z0)
            seq = seq[:low[0]] if len(low) else seq
            return np.nanmax(seq) if len(seq) else np.nan
        cand = []
        for i in range(1, len(st) - 1):
            if not (zs[i] <= zs[i - 1] and zs[i] < zs[i + 1]) or not np.isfinite(zs[i]):
                continue
            seg = np.searchsorted(brk, i, side="right") - 1
            a, b = brk[seg], brk[seg + 1]
            left, right = zs[a:i][::-1], zs[i + 1:b]
            if not len(left) or not len(right):
                continue
            depth = min(spill(left, zs[i]), spill(right, zs[i])) - zs[i]
            if not np.isfinite(depth):
                continue
            if depth >= SAG_MIN_FT:
                cand.append((i, depth, a, b))
        kept = []
        for c in sorted(cand, key=lambda c: zs[c[0]]):
            if all(abs(st[c[0]] - st[k[0]]) > LOW_MERGE_FT for k in kept):
                kept.append(c)
        for i, depth, a, b in sorted(kept):
            j = int(np.nanargmin(zd[max(a, i - 4):min(b, i + 5)])) + max(a, i - 4)
            dem_near = abs(st[j] - st[i])
            lon, lat = to_ll.transform(*xy[i])
            path, ends = flow_path(dem, xy[i], P, N)
            flags = ["unreviewed-drainage", f"3dep-low-within-{int(round(dem_near))}ft"]
            recs.append({"id": f"{road_id}:low-{s.lower()}-{int(st[i]):05d}", "kind": "low_point",
                         "ref": road.ref(st[i], float(of[i])),
                         "geometry": {"type": "Point", "coordinates": [round(lon, 7), round(lat, 7)]},
                         "depth_ft": {"value": round(float(depth), 2), "unit": "ft",
                                      "method": "how much water the ditch holds here before it spills: the lower of the two spill points, "
                                                "each the highest ditch bottom between here and the next lower point along the ditch "
                                                "(LiDAR, 75-ft running median of the 25-ft ditch bottoms): water collects "
                                                "here unless a pipe takes it; the USGS 3DEP ditch line has its lowest point "
                                                f"{dem_near:.0f} ft away"},
                         "source": "lidar", "quality": {"review": "unreviewed", "flags": flags}})
            num.setdefault("low", []).append((s, float(st[i]), float(depth), float(dem_near), ends))
            if path is not None and len(path) >= 3:
                c = np.c_[to_ll.transform(path[:, 0], path[:, 1])]
                recs.append({"id": f"{road_id}:flow-{s.lower()}-{int(st[i]):05d}", "kind": "flow_path",
                             "ref": road.ref(st[i], float(of[i])),
                             "geometry": {"type": "LineString", "coordinates": np.round(c, 7).tolist()},
                             "source": SOURCE, "flow_end": ends,
                             "quality": {"review": "unreviewed", "flags": ["dem-flow-path", "culverts-not-in-dem"]}})
    return recs, num


def _filled(dem, step=2):
    """The DEM at 2-m cells with every closed hollow filled to its spill level plus a tiny slope (priority flood with
    epsilon, Barnes et al. 2014), so steepest descent always reaches the raster's edge. Cached on the Dem."""
    import heapq
    key = ("_filled", step)
    if key in dem.meta.get("_cache", {}):
        return dem.meta["_cache"][key]
    Z = dem.Z[::step, ::step].astype(float)
    Z = np.where(np.isfinite(Z), Z, np.nanmax(Z) + 100)
    H, W = Z.shape
    F = np.full_like(Z, np.nan)
    done = np.zeros(Z.shape, bool)
    pq = []
    for r in range(H):
        for c in (0, W - 1):
            heapq.heappush(pq, (Z[r, c], r, c)); done[r, c] = True
    for c in range(1, W - 1):
        for r in (0, H - 1):
            heapq.heappush(pq, (Z[r, c], r, c)); done[r, c] = True
    eps = 1e-4
    nb = ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
    while pq:
        v, r, c = heapq.heappop(pq)
        F[r, c] = v
        for dr, dc in nb:
            rr, cc = r + dr, c + dc
            if 0 <= rr < H and 0 <= cc < W and not done[rr, cc]:
                done[rr, cc] = True
                heapq.heappush(pq, (max(Z[rr, cc], v + eps), rr, cc))
    out = (F, Z, step)
    dem.meta.setdefault("_cache", {})[key] = out
    return out


def flow_path(dem, start, P=None, N=None, max_ft=CORRIDOR):
    """Where water at a map point goes on the USGS 3DEP DEM: steepest descent (D8) over the hollow-filled 2-m DEM until
    it is 500 ft from the drive. -> (path xy, how it ends: leaves the corridor; whether it crossed the road; the
    deepest DEM hollow it passed through, where water ponds or a pipe the DEM does not see takes it)."""
    if P is None:
        return None, "no path frame"
    F, Z, k = _filled(dem)
    px = dem.px * k
    c = int((start[0] - dem.x0) / px)
    r = int((dem.y1 - start[1]) / px)
    tree = cKDTree(P)
    pts = []
    nb = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
    crossed, s0, hollow = False, None, 0.0
    for _ in range(5000):
        x, y = dem.x0 + (c + 0.5) * px, dem.y1 - (r + 0.5) * px
        pts.append((x, y))
        hollow = max(hollow, F[r, c] - Z[r, c])
        d, i = tree.query([x, y])
        off = float(np.dot(np.array([x, y]) - P[i], N[i]))
        if s0 is None:
            s0 = np.sign(off)
        elif np.sign(off) != s0 and abs(off) > 3:
            crossed = True
        best, bs = None, 0.0
        for dr, dc in nb:
            rr, cc = r + dr, c + dc
            if 0 <= rr < F.shape[0] and 0 <= cc < F.shape[1]:
                dz = (F[rr, cc] - F[r, c]) / np.hypot(dr, dc)
                if dz < bs:
                    best, bs = (rr, cc), dz
        if d > max_ft or best is None:
            break
        r, c = best
    end = "leaves the corridor" if d > max_ft else "reaches the edge of the DEM window"
    if crossed:
        end += "; crosses the road (a cross culvert is likely)"
    if hollow >= 0.5:
        end += f"; passes a closed hollow {hollow:.1f} ft deep in the DEM (ponding, or a pipe the DEM does not show)"
    return np.array(pts), end


def samples(lonlat):
    """3DEP getSamples at lon/lat points (bilinear), US survey ft: the point query verify/elevation_check.py uses.
    For checks: an independent read of the same DEM."""
    url = URL.replace("exportImage", "getSamples")
    out = []
    for s in range(0, len(lonlat), 200):
        g = {"points": [[round(a, 7), round(b, 7)] for a, b in lonlat[s:s + 200]], "spatialReference": {"wkid": 4326}}
        body = urllib.parse.urlencode(dict(geometry=json.dumps(g), geometryType="esriGeometryMultipoint", returnFirstValueOnly="true",
                                           interpolation="RSP_BilinearInterpolation", f="json")).encode()
        r = None
        for attempt in range(6):
            try:
                r = json.load(urllib.request.urlopen(url, body, timeout=120))
                break
            except Exception:
                time.sleep(5 * (attempt + 1))
        v = {x["locationId"]: float(x["value"]) * M2FT if x["value"] not in ("NoData", None) else np.nan for x in r["samples"]}
        out += [v.get(i, np.nan) for i in range(len(g["points"]))]
    return np.array(out)
