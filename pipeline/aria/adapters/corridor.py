"""The LiDAR corridor as rasters for sight-line work: ground height and above-ground occupancy on a 1-ft State Plane grid.

Read from the coloured point tiles (roads/<id>/web/points_index.json, format ARIAPT1: 40-byte header, int16 xyz in
centi-ft from the tile origin, uint8 rgb, uint8 class 0 ground / 1 above-ground). Heights are the index origin plus the
offset, i.e. NAVD88 through the road's along-road tie (the index origins are already tied; see lidar_web.tie_points).
The tiles are read only.

Layers (1 ft x 1 ft cells, EPSG:3435):
  ground   highest ground point in the cell (ft, NAVD88); cells with no ground point are filled from the nearest ground
           cell within FILL_FT, otherwise NaN (= not covered)
  occ      above-ground occupancy, bit k set when an above-ground point lies k..k+1 ft above the cell's ground
           (k = 0..31); only points off the travelled way (|offset| > ROAD_HALF_FT), so traffic caught by the scanner
           does not count as a sight obstruction
  road_occ the same for points over the travelled way (vehicles, overhead wires and branches), kept apart
  low_road lowest above-ground point over the travelled way, ft above the road, per cell (for overhead clearance)

Coverage: the tiles hold points within about 60 ft of the drive path. Beyond that every layer is NaN / empty, and a
sight line that crosses uncovered cells is reported as not fully checked, never as clear.
"""
import json
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from ..lrs import Road

CELL = 1.0
FILL_FT = 3.0
ROAD_HALF_FT = 11.0           # painted edge lines at -9.9 / +10.1 ft (audit 8.1), plus about 1 ft of asphalt
NBITS = 32
FOLIAGE_MIN_TOP_FT = 6
FOLIAGE_MAX_BASE_FT = 8


def read_tile(web_dir, index, t):
    """xyz (absolute, tied heights), rgb, class of one ARIAPT1 tile"""
    buf = (Path(web_dir) / t["file"]).read_bytes()
    n = int(np.frombuffer(buf, np.uint32, 1, 8)[0])
    org = np.array(t["origin"], float)
    xyz = np.frombuffer(buf, np.int16, 3 * n, 40).reshape(n, 3) / 100.0 + org
    rgb = np.frombuffer(buf, np.uint8, 3 * n, 40 + 6 * n).reshape(n, 3)
    cls = np.frombuffer(buf, np.uint8, n, 40 + 9 * n)
    return xyz, rgb, cls


class Centre:
    """the road centre line at 1-ft stations: station/offset of many points at once"""

    def __init__(self, road: Road = None, step=1.0, st=None, xy=None):
        self.road = road
        if road is not None:
            self.st = np.arange(road.st[0], road.st[-1], step)
            self.xy = np.array([road.point_xy(s) for s in self.st])
        else:                                       # a given line (tests, synthetic roads)
            self.st, self.xy = np.asarray(st, float), np.asarray(xy, float)
        t = np.gradient(self.xy, axis=0)
        t /= np.hypot(*t.T)[:, None]
        self.t = t
        self.n = np.c_[t[:, 1], -t[:, 0]]           # right of up-station
        self.tree = cKDTree(self.xy)

    def locate(self, xy):
        _, i = self.tree.query(xy)
        d = xy - self.xy[i]
        along = (d * self.t[i]).sum(1)
        return self.st[i] + along, (d * self.n[i]).sum(1)

    def xy_at(self, station, offset=0.0):
        station = np.asarray(station, float)
        x = np.interp(station, self.st, self.xy[:, 0]) + offset * np.interp(station, self.st, self.n[:, 0])
        y = np.interp(station, self.st, self.xy[:, 1]) + offset * np.interp(station, self.st, self.n[:, 1])
        return np.stack([x, y], -1)


class Corridor:
    def __init__(self, ground, occ, road_occ, low_road, x0, y0, centre=None, road_pts=None):
        self.ground, self.occ, self.road_occ, self.low_road = ground, occ, road_occ, low_road
        self.nofill = None                          # cells never filled by the foliage bound (catalogued assets)
        self.road_pts = road_pts if road_pts is not None else np.zeros((0, 4), np.float32)   # station, offset, height above road, rgb grey
        self.x0, self.y0 = x0, y0
        self.ny, self.nx = ground.shape
        self.centre = centre

    # ---- building -------------------------------------------------------------------------------------------
    @classmethod
    def from_tiles(cls, web_dir, road: Road, log=print):
        web_dir = Path(web_dir)
        index = json.loads((web_dir / "points_index.json").read_text())
        centre = Centre(road)
        lo = centre.xy.min(0) - 80
        hi = centre.xy.max(0) + 80
        x0, y0 = np.floor(lo)
        nx, ny = int(hi[0] - x0) + 1, int(hi[1] - y0) + 1
        ground = np.full(ny * nx, -np.inf, np.float32)
        npts = 0
        for t in index["tiles"]:                                   # pass 1: ground
            xyz, _, c = read_tile(web_dir, index, t)
            g = xyz[c == 0]
            k = cls._cells(g[:, 0], g[:, 1], x0, y0, nx, ny)
            np.maximum.at(ground, k, g[:, 2].astype(np.float32))
            npts += len(c)
        ground[~np.isfinite(ground)] = np.nan
        ground = ground.reshape(ny, nx)
        miss = np.isnan(ground)
        d, (iy, ix) = ndimage.distance_transform_edt(miss, return_indices=True)
        filled = ground[iy, ix]
        filled[d > FILL_FT] = np.nan
        ground = filled.astype(np.float32)
        occ = np.zeros(ny * nx, np.uint32)
        road_occ = np.zeros(ny * nx, np.uint32)
        low = np.full(ny * nx, np.inf, np.float32)
        gflat = ground.ravel()
        n_road = 0
        road_pts = []
        for t in index["tiles"]:                                   # pass 2: above ground
            xyz, rgb, c = read_tile(web_dir, index, t)
            a = xyz[c == 1]
            grey = rgb[c == 1].mean(1)
            k = cls._cells(a[:, 0], a[:, 1], x0, y0, nx, ny)
            h = a[:, 2] - gflat[k]
            ok = np.isfinite(h) & (h >= 0) & (h < NBITS)
            a, k, h, grey = a[ok], k[ok], h[ok], grey[ok]
            sta, off = centre.locate(a[:, :2])
            bit = (np.uint32(1) << np.floor(h).astype(np.uint32)).astype(np.uint32)
            on = np.abs(off) <= ROAD_HALF_FT
            np.bitwise_or.at(occ, k[~on], bit[~on])
            np.bitwise_or.at(road_occ, k[on], bit[on])
            np.minimum.at(low, k[on], h[on].astype(np.float32))
            n_road += int(on.sum())
            near = np.abs(off) <= ROAD_HALF_FT + 4
            road_pts.append(np.c_[sta[near], off[near], h[near], grey[near]].astype(np.float32))
        low[~np.isfinite(low)] = np.nan
        log(f"corridor: {npts:,} points in {len(index['tiles'])} tiles; grid {nx} x {ny} ft; "
            f"{np.isfinite(ground).mean() * 100:.1f}% of the box covered; {n_road:,} above-ground points over the travelled way")
        return cls(ground, occ.reshape(ny, nx), road_occ.reshape(ny, nx), low.reshape(ny, nx), x0, y0, centre,
                   np.concatenate(road_pts))

    @staticmethod
    def _cells(x, y, x0, y0, nx, ny):
        ix = np.clip(((x - x0) / CELL).astype(np.int64), 0, nx - 1)
        iy = np.clip(((y - y0) / CELL).astype(np.int64), 0, ny - 1)
        return iy * nx + ix

    def mark_nofill(self, xy, radius=2.5):
        """cells within `radius` ft of the given points (catalogued signs, poles, mailboxes) are not foliage"""
        m = np.zeros(self.ground.shape, bool)
        r = int(np.ceil(radius))
        iy, ix, inside = self.idx(np.asarray(xy, float))
        for y, x in zip(iy[inside], ix[inside]):
            m[max(0, y - r):y + r + 1, max(0, x - r):x + r + 1] = True
        self.nofill = m

    def save(self, path):
        np.savez_compressed(path, ground=self.ground, occ=self.occ, road_occ=self.road_occ, low_road=self.low_road,
                            x0=self.x0, y0=self.y0, road_pts=self.road_pts)

    @classmethod
    def load(cls, path, road=None):
        z = np.load(path)
        return cls(z["ground"], z["occ"], z["road_occ"], z["low_road"], float(z["x0"]), float(z["y0"]),
                   Centre(road) if road is not None else None, z["road_pts"] if "road_pts" in z else None)

    # ---- lookups --------------------------------------------------------------------------------------------
    def idx(self, xy):
        ix = ((xy[..., 0] - self.x0) / CELL).astype(np.int64)
        iy = ((xy[..., 1] - self.y0) / CELL).astype(np.int64)
        inside = (ix >= 0) & (ix < self.nx) & (iy >= 0) & (iy < self.ny)
        return np.clip(iy, 0, self.ny - 1), np.clip(ix, 0, self.nx - 1), inside

    def ground_at(self, xy, r=0):
        """ground height; r > 0: median over a (2r+1)^2 window (for eye and object points on the pavement)"""
        iy, ix, inside = self.idx(np.asarray(xy, float))
        if r == 0:
            z = self.ground[iy, ix]
        else:
            stack = [self.ground[np.clip(iy + dy, 0, self.ny - 1), np.clip(ix + dx, 0, self.nx - 1)]
                     for dy in range(-r, r + 1) for dx in range(-r, r + 1)]
            z = np.nanmedian(np.stack(stack, -1), -1)
        return np.where(inside, z, np.nan)


def _runs(mask, need=3, window=5):
    """True where at least `need` of `window` consecutive samples are set (along the last axis)"""
    k = np.ones(window)
    c = ndimage.convolve1d(mask.astype(np.int16), k.astype(np.int16), axis=-1, mode="constant")
    return c >= need


def sight_lines(cor: Corridor, eye, targets, step=1.0, end_skip=2.0, solid=(3, 5), foliage=False, eye_skip=None):
    """Test straight 3D sight lines from one eye point to many target points.

    eye: (3,) x, y, z; targets: (T, 3). A line is blocked by the ground where the ground rises above it, or by an
    above-ground object where the line passes through occupied 1-ft cells (at its own height) for at least
    solid[0] of solid[1] consecutive 1-ft samples, so a single sign post or pole does not count as a wall but a hedge,
    a tree trunk mass, a building or a parked vehicle does. The `end_skip` ft at each end are not tested (the eye and
    object stand on the pavement); eye_skip overrides it at the eye end (a stopped driver's own car: 8 ft).

    foliage=True is the full-foliage bound: every occupied cell off the travelled way whose points reach at least
    FOLIAGE_MIN_TOP_FT and come down below FOLIAGE_MAX_BASE_FT (shrubs, hedges, low-branched trees; not weeds, grass,
    wires or high crowns) is treated as solid from the ground up to its highest point
    (leaves fill crowns and brush down to the ground); the same 3-of-5 rule applies, so posts and trunks still do not
    count as walls. It is a pessimistic bound, not a prediction.

    Returns per target: blocked (bool), kind ('ground' | 'object' | ''), the first blocking sample (x, y, z_line),
    and covered (False when the line crosses a cell with no LiDAR ground)."""
    eye = np.asarray(eye, float)
    tg = np.asarray(targets, float)
    d = tg[:, :2] - eye[:2]
    L = np.hypot(*d.T)
    n = np.maximum(np.ceil(L / step).astype(int), 1)
    N = int(n.max()) + 1
    f = np.arange(N)[None, :] * step / np.maximum(L, 1e-9)[:, None]
    valid = (f <= 1.0) & (f * L[:, None] >= (end_skip if eye_skip is None else eye_skip)) & ((1 - f) * L[:, None] >= end_skip)
    f = np.minimum(f, 1.0)
    xy = eye[:2] + f[..., None] * d[:, None, :]
    zl = eye[2] + f * (tg[:, 2] - eye[2])[:, None]
    iy, ix, inside = cor.idx(xy)
    g = cor.ground[iy, ix]
    covered_s = inside & np.isfinite(g)
    gb = valid & covered_s & (g > zl)
    h = zl - g
    hb = np.clip(np.floor(np.nan_to_num(h, nan=-1.0)), 0, NBITS - 1).astype(np.uint32)
    occ = cor.occ[iy, ix]
    hit = ((occ >> hb) & 1).astype(bool) & valid & covered_s & (h >= 0) & (h < NBITS)
    if foliage:
        top = np.where(occ > 0, 32 - _clz32(occ), 0)                 # highest occupied bit + 1
        low = (occ & np.uint32((1 << FOLIAGE_MAX_BASE_FT) - 1)) > 0     # reaches down below 8 ft: not a wire or a high crown
        woody = (top >= FOLIAGE_MIN_TOP_FT) & low                    # shrubs, hedges, low-branched trees; not weeds or grass
        if getattr(cor, "nofill", None) is not None:                 # catalogued signs, poles, mailboxes: no leaves
            woody &= ~cor.nofill[iy, ix]
        hit |= valid & covered_s & woody & (h >= 0) & (h < top)
    ob = _runs(hit, *solid) & valid
    anyb = gb | ob
    blocked = anyb.any(1)
    first = np.where(blocked, anyb.argmax(1), 0)
    r = np.arange(len(tg))
    kind = np.where(~blocked, "", np.where(gb[r, first], "ground", "object"))
    covered = ~(valid & ~covered_s).any(1)
    where = np.c_[xy[r, first], zl[r, first]]
    return blocked, kind, where, covered


def _clz32(v):
    v = v.astype(np.uint64)
    out = np.full(v.shape, 32, np.int64)
    nz = v > 0
    out[nz] = 31 - np.floor(np.log2(v[nz].astype(np.float64))).astype(np.int64)
    return out
