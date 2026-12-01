"""Adapter: pavement markings from the LiDAR paint (lanes_lidar.py in a run folder) -> markings, drawn on the photos.

Position comes from the paint itself (retroreflective stripes in the laser returns: lidar_lanes.geojson), not from the
photo masks; verify/markings_check.py found it within 0.5 ft of the photo markings out to 50 ft. What is kept:

- every centre and edge line the LiDAR traced (one copy where two drives overlap);
- the centre-line stretches the photos show but that are not bright to the laser (worn paint or low reflectivity),
  flagged and placed from the photo masks (road_lines_steps.csv);
- not kept: LiDAR "white lines" with no photo support (fields, driveways), and "surface edges" (a change of surface,
  not paint).

Passing-zone type comes from the photo model's label per 25 ft (close-ups showed the LiDAR misreads the pattern:
cracked solid lines read as dashed, curves zigzag, sealed cracks traced as paint); lines are split where the label
changes, and left as a centre line of unconfirmed type where the label flips for under 50 ft or is missing. Each line also carries its polyline in every survey
photo it falls in (25-100 ft from the camera), projected with the camera geometry the check verified.
"""
from pathlib import Path

import numpy as np
import pandas as pd
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely.geometry import LineString

from ..store import provenance, write_dataset
from .lidar_surface import smooth_path

FV = {0: ((-1, 0), (0, 1)), 1: ((0, 1), (1, 0)), 2: ((1, 0), (0, -1)), 3: ((0, -1), (-1, 0))}   # cube faces: west north east south
F = 1024.0
TYPE = {"no passing": "centre_no_passing", "passing both ways": "centre_passing", "passing one way": "centre_one_way_passing"}
VIEW_MIN, VIEW_MAX, VIEW_STEP = 25.0, 100.0, 4.0     # ft from the camera; nearer than 25 ft the van hides the road
TO_XY = Transformer.from_crs(4326, 3435, always_xy=True)
TO_LL = Transformer.from_crs(3435, 4326, always_xy=True)


class Ground:
    """LiDAR ground height under any point near the drive (25-ft cross-sections)."""

    def __init__(self, run, traj_csv, track):
        self.P, self.N = smooth_path(traj_csv, track)
        self.tree = cKDTree(self.P)
        s = np.load(Path(run) / "surface_sections_25ft.npz")
        self.ch, self.off = s["chain_ft"].astype(float), s["offset_from_path_ft"]
        self.z = np.array([np.where(np.isfinite(r), r, np.nanmedian(r)) for r in s["z_ft"]])

    def chain_off(self, xy):
        _, i = self.tree.query(xy)
        return i.astype(float), np.einsum("ij,ij->i", xy - self.P[i], self.N[i])

    def __call__(self, xy):
        c, o = self.chain_off(xy)
        j = np.clip(np.searchsorted(self.ch, c), 0, len(self.ch) - 1)
        return np.array([np.interp(oo, self.off, self.z[k]) for oo, k in zip(o, j)])


def _views(xyz, cams):
    """Polyline pieces of a line (n x 3, ft, 1-ft spacing) in every photo face it falls in."""
    pts = xyz[:: int(VIEW_STEP)]
    out = []
    for sid, cam in cams:
        d = pts - cam
        rng = np.hypot(d[:, 0], d[:, 1])
        near = (rng >= VIEW_MIN) & (rng <= VIEW_MAX)
        if near.sum() < 2:
            continue
        for k, ((fx, fy), (rx, ry)) in FV.items():
            fz = d[:, 0] * fx + d[:, 1] * fy
            with np.errstate(divide="ignore", invalid="ignore"):
                u = F + F * (d[:, 0] * rx + d[:, 1] * ry) / fz
                v = F - F * d[:, 2] / fz
            ok = near & (fz > 1) & (u >= 0) & (u <= 2048) & (v >= 0) & (v <= 2048)
            # split where the line leaves the face
            idx = np.flatnonzero(ok)
            for run in np.split(idx, np.flatnonzero(np.diff(idx) > 1) + 1):
                if len(run) >= 2:
                    out.append({"photo_station": sid, "face": k, "line": [[round(float(a), 1), round(float(b), 1)] for a, b in zip(u[run], v[run])]})
    return out


def _densify(xy, step=1.0):
    c = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
    s = np.arange(0, c[-1] + 1e-9, step)
    return np.c_[np.interp(s, c, xy[:, 0]), np.interp(s, c, xy[:, 1])]


def _geom(xy):
    g = LineString(xy).simplify(0.05)
    lon, lat = TO_LL.transform(*np.asarray(g.coords).T)
    return {"type": "LineString", "coordinates": [[round(a, 7), round(b, 7)] for a, b in zip(lon, lat)]}


def _ref(road, xy):
    a, b = road.locate_xy(*xy[0]), road.locate_xy(*xy[-1])
    off = float(np.median([road.locate_xy(x, y)[1] for x, y in xy[:: max(1, len(xy) // 20)]]))
    r = road.ref(min(a[0], b[0]), off)
    r["station_end_ft"] = round(max(a[0], b[0]), 1)
    return r


BIN = 25.0
FLIP_BINS = 2          # a photo label that holds for under 50 ft between two others is a flip, not a type
MIN_PIECE = 10         # ft; shorter pieces join their neighbour


def photo_types(cl_steps, n):
    """Passing-zone type per 25-ft bin of chain from the photo labels: (label or None, reason) per bin."""
    lab = np.full(n, None, object)
    g = cl_steps.dropna(subset=["center_type"]).groupby((cl_steps.chain_ft // BIN).astype(int)).center_type.agg(lambda v: v.value_counts().idxmax())
    g = g[g.index < n]
    lab[g.index.to_numpy()] = g.to_numpy()
    why = np.where(pd.isna(lab), "none", "")
    runs, i = [], 0
    while i < n:
        j = i
        while j + 1 < n and lab[j + 1] == lab[i]:
            j += 1
        runs.append((i, j))
        i = j + 1
    for k, (a, b) in enumerate(runs):
        if lab[a] is not None and b - a + 1 < FLIP_BINS and 0 < k < len(runs) - 1 \
                and lab[runs[k - 1][0]] is not None and lab[runs[k + 1][0]] is not None:
            lab[a:b + 1] = None
            why[a:b + 1] = "flip"
    return lab, why


def pieces(chain, lab, why):
    """Split a line (chain per 1-ft point) where the photo type changes: [(i0, i1, label, reason)]."""
    b = np.clip((chain // BIN).astype(int), 0, len(lab) - 1)
    key = [(lab[k], why[k]) for k in b]
    out = []
    for i, k in enumerate(key):
        if out and tuple(out[-1][2:]) == k:                 # out rows are lists: a list never equals the key tuple
            out[-1][1] = i
        else:
            out.append([i, i, *k])
    merged = []
    for pc in out:
        if merged and pc[1] - pc[0] + 1 < MIN_PIECE:
            merged[-1][1] = pc[1]
        else:
            merged.append(pc)
    if len(merged) > 1 and merged[0][1] - merged[0][0] + 1 < MIN_PIECE:
        merged[1][0] = 0
        merged.pop(0)
    return [tuple(m) for m in merged]


class Intensity:
    """The LiDAR brightness image (web/intensity: 0.25-ft pixels in the drive's chain / offset frame) read along a
    line. The line tracer misses dashed centre lines in places where the paint is plainly there (numcheck 2026-11-30:
    76 of 85 windows on the 'no LiDAR paint' stretches showed intact dashes, and 15 photos agreed), so each such stretch
    is read here before it is called faded."""
    WIN, PROM_X = 40, 1.5          # ft per window; paint threshold = 1.5 x the 95th percentile of the background reading
    ALIGN_FT = 2.0                 # how far the photo-placed line may be moved sideways onto the paint

    def __init__(self, web):
        import json
        from PIL import Image
        self.web, self.Image = Path(web), Image
        idx = json.loads((self.web / "intensity_index.json").read_text())
        rows = np.array([r for t in idx["tiles"] for r in t["rows"]])
        _, u = np.unique(rows[:, 0], return_index=True)
        self.rows, self.tree, self.px, self.tile_ft = rows[u], cKDTree(rows[u][:, 1:3]), idx["px_ft"], idx["tile_ft"]
        self.half, self.cache, self.T = float(idx["tiles"][0]["offset_max"]), {}, None

    def chain_off(self, xy):
        _, k = self.tree.query(xy)
        r = self.rows[k]
        n = r[:, 3:5]
        d = xy - r[:, 1:3]
        return r[:, 0] + np.einsum("ij,ij->i", d, np.c_[-n[:, 1], n[:, 0]]), np.einsum("ij,ij->i", d, n)

    def column(self, c):
        """brightness across the road at chain c (1-ft column mean), rows = offset from -half, px_ft apart"""
        i = int(c // self.tile_ft)
        if i not in self.cache:
            p = self.web / f"intensity/{i:04d}.png"
            if not p.exists():
                return None
            a = np.asarray(self.Image.open(p).convert("LA"), float)
            self.cache[i] = np.where(a[..., 1] > 0, a[..., 0], np.nan)
        g, k = self.cache[i], int((c - i * self.tile_ft) / self.px)
        return np.nanmean(g[:, k:k + int(1 / self.px)], 1) if k < g.shape[1] else None

    def prominence(self, c, off):
        """brightest pixel within 0.6 ft of the line, above the brighter of the road surface 0.5-1.5 ft either side"""
        col = self.column(c)
        if col is None:
            return np.nan
        rc, n, best = (off + self.half) / self.px, len(col), np.nan
        for i in range(int(rc - 2.4), int(rc + 2.4) + 1):
            if 8 <= i < n - 8:
                p = col[i] - max(np.nanmedian(col[i - 6:i - 2]), np.nanmedian(col[i + 3:i + 7]))
                if np.isfinite(p):
                    best = p if not np.isfinite(best) else max(best, p)
        return best

    def calibrate(self, lines):
        """threshold from the background: the same reading 4 ft either side of each line, where there is no paint"""
        bg = [self.prominence(c, o + s) for xy in lines for c, o in zip(*self._steps(xy)) for s in (-4.0, 4.0)]
        bg = np.array([b for b in bg if np.isfinite(b)])
        self.T = self.PROM_X * float(np.percentile(bg, 95)) if len(bg) > 100 else None
        return self.T

    def _steps(self, xy):
        c, o = self.chain_off(xy)
        k = np.argsort(c)
        c, o = c[k], o[k]
        cc = np.arange(np.ceil(c[0]), np.floor(c[-1]) + 1)
        return cc, np.interp(cc, c, o)

    def _aligned(self, xy):
        """the photo-placed line moved sideways (up to ALIGN_FT) to where the paint reads brightest along its length:
        the photo masks place it within about 1-2 ft (161+81: paint 1-3 ft from the photo line)"""
        cc, oo = self._steps(xy)
        sub = slice(None, None, max(1, len(cc) // 60))
        shifts = np.arange(-self.ALIGN_FT, self.ALIGN_FT + 0.01, 0.25)
        score = [np.nanmean([self.prominence(c, o + s) for c, o in zip(cc[sub], oo[sub])]) for s in shifts]
        return cc, oo + (shifts[int(np.nanargmax(score))] if np.isfinite(score).any() else 0.0)

    def windows(self, xy):
        """per 40-ft window: solid (paint over 70 %), dashed (12-55 % in runs of 4-18 ft), worn, or none (under 12 %)"""
        cc, oo = self._aligned(xy)
        b = np.array([self.prominence(c, o) > self.T for c, o in zip(cc, oo)])
        out = []
        for w in range(0, len(b), self.WIN):
            s = b[w:w + self.WIN]
            if len(s) < self.WIN // 2:
                continue
            cov, runs, start = s.mean(), [], None
            for i, x in enumerate(list(s) + [False]):
                if x and start is None:
                    start = i
                if not x and start is not None:
                    runs.append(i - start)
                    start = None
            dash = any(4 <= r <= 18 for r in runs)
            out.append("solid" if cov >= 0.7 else "dashed" if 0.12 <= cov < 0.55 and dash else "none" if cov < 0.12 else "worn")
        return out


def _typed(label, reason):
    if label in TYPE:
        return TYPE[label], ["type-from-photo-label"], None
    if reason == "flip":
        return "centre", ["type-unconfirmed"], "Passing-zone type not confirmed: the photo label changes back and forth here."
    return "centre", ["type-unconfirmed"], "Passing-zone type not confirmed: no photo label here."


def run(run_dir, traj_csv, track, road, out, county, run_id=None, captured_on=None, check_csv=None, type_check=None, processed_on=None):
    run_dir = Path(run_dir)
    lanes = pd.read_csv(run_dir / "lidar_lanes.csv").set_index("line_id")
    import json
    feats = {f["properties"]["line_id"]: f for f in json.loads((run_dir / "lidar_lanes.geojson").read_text())["features"]}
    steps = pd.read_csv(run_dir / "road_lines_steps.csv")
    steps = steps[steps.track == track]
    cl_steps = steps[steps.kind == "center line"].sort_values("chain_ft")
    cl_steps = cl_steps[(cl_steps.pos - cl_steps.pos.rolling(9, center=True, min_periods=3).median()).abs() < 3.0]
    gr = Ground(run_dir, traj_csv, track)
    lab, why = photo_types(cl_steps, int(len(gr.P) // BIN) + 1)
    tr = pd.read_csv(traj_csv)
    tr.columns = [c.strip() for c in tr.columns]
    tr = tr[tr.Title.str.contains(f"_T{track}_")]
    # camera and LiDAR ground both on the survey datum: no datum tie here (aria.datum), or the photo overlay would shift
    cams = [(t.lower(), np.array([e, n, z])) for t, e, n, z in zip(tr.Title, tr.Easting, tr.Northing, tr.Elevation)]

    recs, covered = [], []
    for lid, L in lanes.iterrows():
        if isinstance(L.duplicate_of, str) and L.duplicate_of or L.kind not in ("center line", "edge line"):
            continue
        ll = np.asarray(feats[lid]["geometry"]["coordinates"], float)
        xy = _densify(np.c_[TO_XY.transform(ll[:, 0], ll[:, 1])])
        base = {"colour": L.colour if L.colour in ("yellow", "white") else None,
                "pattern": L.pattern if L.pattern in ("solid", "dashed", "mixed") else None}
        if np.isfinite(L.width_in):
            base["width_in"] = {"value": round(float(L.width_in), 1), "unit": "in", "method": "width at half height of the paint's laser brightness"}
        tot = L.solid_ft + L.dashed_ft + L.worn_ft
        if tot > 0:
            base["paint_remaining_pct"] = {"value": round(100 * (L.solid_ft + L.dashed_ft) / tot), "unit": "pct",
                                           "method": "share of the traced line's length where the LiDAR sees intact paint; the rest reads as worn"}
        base = {k: v for k, v in base.items() if v is not None}
        if L.kind == "edge line":
            parts = [(0, len(xy) - 1, "edge", ["position-from-lidar"], None)]
        else:
            covered.append((L.start_chain_ft, L.end_chain_ft))
            ch, _ = gr.chain_off(xy)
            parts = [(a, b, *_typed(lb, rs)) for a, b, lb, rs in pieces(ch, lab, why)]
            parts = [(a, b, t, ["position-from-lidar"] + f, n) for a, b, t, f, n in parts]
        for k, (a, b, typ, flags, note) in enumerate(parts):
            seg = xy[a:b + 1]
            if len(seg) < 2:
                continue
            rec = {"id": f"{road.id}:{lid}" + (f"-{k + 1}" if len(parts) > 1 else ""), "type": typ, "ref": _ref(road, seg),
                   "geometry": _geom(seg), **base, "quality": {"review": "unreviewed", "flags": flags}}
            if note:
                rec["quality"]["note"] = note
            rec["seen_in"] = _views(np.c_[seg, gr(seg)], cams)
            recs.append(rec)

    # centre line the photos show where the LiDAR finds no paint: faint or worn
    cov = np.zeros(int(cl_steps.chain_ft.max()) + 50, bool) if len(cl_steps) else np.zeros(1, bool)
    for a, b in covered:
        cov[int(max(0, a - 12)):int(b + 13)] = True
    q = cl_steps.copy()
    med = q.pos.rolling(9, center=True, min_periods=3).median()
    q = q[(q.pos - med).abs() < 3.0]                         # drop steps that jumped to a cross road
    q = q[~cov[np.clip(q.chain_ft.astype(int), 0, len(cov) - 1)]]
    n_photo = 0
    stretches = []
    if len(q):
        grp = (q.chain_ft.diff() > 25).cumsum()
        stretches = [(int(g.chain_ft.iloc[0]), _densify(g[["x_ft", "y_ft"]].to_numpy(float))) for _, g in q.groupby(grp) if len(g) >= 3]   # 50 ft or more
    web = Path(out) / county / "roads" / road.id / "web"
    inten = Intensity(web) if (web / "intensity_index.json").exists() else None
    if inten is not None and stretches:
        inten.calibrate([xy for _, xy in stretches])
    for c0, xy in stretches:
        n_photo += 1
        ch, _ = gr.chain_off(xy)
        parts = pieces(ch, lab, why)
        for k, (a, b, lb, rs) in enumerate(parts):
            seg = xy[a:b + 1]
            if len(seg) < 2:
                continue
            typ, tflags, tnote = _typed(lb, rs)
            win = inten.windows(seg) if inten is not None and inten.T else []
            painted = [w for w in win if w in ("solid", "dashed")]
            rec = {"id": f"{road.id}:photo-cl-{c0:05d}" + (f"-{k + 1}" if len(parts) > 1 else ""), "type": typ,
                   "ref": _ref(road, seg), "geometry": _geom(seg), "colour": "yellow"}
            if win and len(painted) * 2 > len(win):
                # the paint is there: the tracer missed it
                pat = max(("dashed", "solid"), key=painted.count)
                note = (f"The LiDAR brightness image shows intact paint here ({len(painted)} of {len(win)} 40-ft windows, mostly "
                        f"{pat}); the line tracer missed it, so the line is placed from the photos.")
                rec.update(pattern=pat, quality={"review": "unreviewed", "flags": ["position-from-photos", "paint-from-intensity"] + tflags,
                                                 "note": note + (f" {tnote}" if tnote else "")},
                           paint_remaining_pct={"value": round(100 * len(painted) / len(win)), "unit": "pct",
                                                "method": "share of 40-ft windows where the LiDAR brightness image shows solid or dashed paint "
                                                          f"(threshold {inten.T:.1f} grey levels: {Intensity.PROM_X} x the 95th percentile "
                                                          "of the same reading 4 ft beside the line)"})
            else:
                note = "The photos show a centre line here, but it is not bright to the LiDAR: worn paint or low reflectivity. Check on site."
                rec.update(quality={"review": "unreviewed", "flags": ["position-from-photos", "no-lidar-paint"] + tflags,
                                    "note": note + (f" {tnote}" if tnote else "")},
                           paint_remaining_pct={"value": round(100 * len(painted) / len(win)) if win else None, "unit": "pct",
                                                "method": "share of 40-ft windows where the LiDAR brightness image shows solid or dashed paint"
                                                          if win else "not bright to the LiDAR anywhere along it (the photos show a line)"})
            rec["seen_in"] = _views(np.c_[seg, gr(seg)], cams)
            recs.append(rec)

    validation = []
    if check_csv and Path(check_csv).exists():
        c = pd.read_csv(check_csv)
        c = c[c.depth_ft <= 50]
        for kind, scope in (("center line", "centre"), ("edge line", "edge")):
            s = c[c.kind == kind]
            if len(s):
                validation.append({"metric": "within 0.5 ft of the photo's marking, share of points 15-50 ft from the camera",
                                   "value": round(float((s.ft <= 0.5).mean()), 3), "scope": scope,
                                   "reference": f"{len(s)} projected points on {s[['stop', 'face']].drop_duplicates().shape[0]} photo faces "
                                                "(verify/markings_check.py); LiDAR paint and photo masks share no data"})
    if type_check and Path(type_check).exists():
        t = pd.read_csv(type_check)
        t = t[t.truth.isin(list(TYPE))]
        if len(t):
            validation.append({"metric": "photo passing-zone label matches the paint, share of randomly drawn 25-ft steps",
                               "value": round(float((t.photo_label == t.truth).mean()), 3), "scope": "centre_type",
                               "reference": f"{len(t)} steps judged on close-up photos by {t.reviewed_by.iloc[0]} "
                                            f"({Path(type_check).name}); the LiDAR's own pattern reading is not used for type"})
    prov = provenance("measurement", str(run_dir), run_id=run_id, captured_on=captured_on, processed_on=processed_on, crs="EPSG:3435",
                      method="paint traced in the LiDAR laser brightness (position); passing-zone type from the photo model's label "
                             "per 25 ft; centre-line stretches with no LiDAR paint placed from the photo masks")
    return recs, n_photo, write_dataset(out, county, road.id, "markings", prov, recs, validation=validation)
