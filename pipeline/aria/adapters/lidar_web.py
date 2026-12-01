"""Adapter: the Colab web export (roads/<id>/web/, see colab/aria_lidar/web_export.py) -> the pointcloud dataset.

Two records point the portal at the tiles: the top-down intensity image (intensity_index.json) and the point tiles
(points_index.json). The tiles stay where they are; nothing is copied.

Before that, the image's brightness is evened out in place. The export stretches grey per 100 ft of chain (2nd-98th
percentile of each block), so every 400 px along there is a visible step. The stretch is linear within a block, so a
gain and offset per block undo it: for every block boundary, the grey quantiles (10th..90th) of the valid pixels in
the 3 ft either side, over the offsets present on both sides, should agree after the correction. All boundaries are
solved together by least squares, with a weak pull of each block toward no change so the overall level stays put
and blocks with no neighbours are left alone. Clipped pixels (0, 255) are left out of the match. The index records
that this was done (`tone`), so running it again does nothing; the untouched export is the Drive zip.

The point heights are put on NAVD88 (3DEP) point by point: every point carries the road's along-road tie (aria.datum)
at its own road station (tile origin in points_index.json + the rest in the point's int16 height; see tie_points), so
neighbouring tiles meet without a step. The tiles are rewritten in a sibling folder and swapped in atomically.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image

from ..datum import for_road
from ..store import now, provenance, write_dataset

BLOCK_PX = 400                     # 100 ft of chain at 0.25 ft per pixel
BAND_PX = 12                       # 3 ft either side of a boundary
QS = np.arange(10, 91, 10)
PRIOR = 0.05                       # weight of "leave this block alone" against one quantile pair


def boundary_steps(g, a, at, w=8):
    """|median grey left - median grey right| over the 2 ft either side of each row `at` (offsets valid on both)."""
    out = []
    for r in at:
        ok = a[:, r - w:r].all(1) & a[:, r:r + w].all(1)
        if ok.sum() < 50:
            continue
        out.append(abs(float(np.median(g[ok, r - w:r])) - float(np.median(g[ok, r:r + w]))))
    return np.array(out)


def even_tone(g, a):
    """Per-block gain and offset that make each 100-ft block meet its neighbours. g: grey (H x U float), a: valid."""
    nb = int(np.ceil(g.shape[1] / BLOCK_PX))
    rows, rhs = [], []

    def eq(coef, v=0.0):
        r = np.zeros(2 * nb)
        for j, c in coef:
            r[j] += c
        rows.append(r); rhs.append(v)

    for b in range(nb - 1):
        r = (b + 1) * BLOCK_PX
        L, R = slice(r - BAND_PX, r), slice(r, min(g.shape[1], r + BAND_PX))
        ok = a[:, L].all(1) & a[:, R].all(1)
        if ok.sum() < 20:
            continue
        gl, gr = g[ok, L].ravel(), g[ok, R].ravel()
        ql, qr = np.percentile(gl, QS), np.percentile(gr, QS)
        for x, y in zip(ql, qr):
            if 0 < x < 255 and 0 < y < 255:
                # g_b * x + o_b - g_b1 * y - o_b1 = 0, scaled to grey units
                eq([(2 * b, x / 255), (2 * b + 1, 1.0), (2 * b + 2, -y / 255), (2 * b + 3, -1.0)])
    for b in range(nb):
        eq([(2 * b, PRIOR)], PRIOR)
        eq([(2 * b + 1, PRIOR)], 0.0)
    sol = np.linalg.lstsq(np.array(rows), np.array(rhs), rcond=None)[0]
    return sol[0::2], sol[1::2] * 255                  # gain, offset (grey units)


class PathRows:
    """The drive's path as the web export samples it (intensity_index.json rows every 5 ft: chain, x, y, nx, ny, lon,
    lat), resampled to 1 ft: point (x, y) -> chain (nearest row) and offset; chain -> road station."""

    def __init__(self, ii, road=None, chain_station=None, every=25):
        from scipy.spatial import cKDTree
        rows = {}
        for it in ii["tiles"]:
            for r in it["rows"]:
                rows[r[0]] = r
        R = np.array([rows[c] for c in sorted(rows)], float)
        self.ch5, self.rows5 = R[:, 0], R
        ch = np.arange(R[0, 0], R[-1, 0] + 0.5, 1.0)
        self.ch = ch
        self.P = np.c_[np.interp(ch, R[:, 0], R[:, 1]), np.interp(ch, R[:, 0], R[:, 2])]
        n = np.c_[np.interp(ch, R[:, 0], R[:, 3]), np.interp(ch, R[:, 0], R[:, 4])]
        self.N = n / np.hypot(*n.T)[:, None]
        self.tree = cKDTree(self.P)
        if chain_station is None and road is not None:          # located every `every` ft of chain, linear between
            k = np.r_[np.arange(0, len(R), max(1, int(every // 5))), len(R) - 1]
            chain_station = [[float(R[i, 0]), round(float(road.locate(R[i, 5], R[i, 6])[0]), 2)] for i in sorted(set(k))]
        self.chain_station = chain_station
        cs = np.asarray(chain_station, float) if chain_station is not None else None
        self.cs_ch, self.cs_st = (cs[:, 0], cs[:, 1]) if cs is not None else (None, None)

    def chain_off(self, xy):
        _, i = self.tree.query(xy)
        return self.ch[i], ((xy - self.P[i]) * self.N[i]).sum(1)

    def station(self, chain):
        return np.interp(chain, self.cs_ch, self.cs_st)


def _tile_ties(table, rows, chain, base):
    """centi-ft added to each point's int16 height on top of the tile's origin tie `base`: the along-road tie at the
    point's own station minus base, rounded to whole centi-ft (the tiles' resolution). table: [[station, tie], ...]."""
    a = np.asarray(table, float)
    return np.rint((np.interp(rows.station(chain), a[:, 0], a[:, 1]) - base) * 100).astype(np.int32)


def point_tie_cft(pi, tile, xy, rows):
    """rows: PathRows(ii, chain_station=pi["datum"]["chain_station"]) (or None: built here from the index).
    the per-point part of the tie (centi-ft, int) already in this tile's int16 heights, from what the index records;
    0 for tiles tied per tile or not tied. Index height = origin (survey + tile tie_ft) + int16/100, so the survey
    datum height of a point is index height - tie_ft - point_tie_cft/100 (the .bin header origin equals the index's)."""
    d = pi.get("datum") or {}
    if not d.get("method", "").startswith("per point") or "tie_ft" not in tile:
        return np.zeros(len(xy), np.int32)
    ch, _ = rows.chain_off(xy)
    return _tile_ties(d["tie_table"], rows, ch, tile["tie_ft"])


def rows_for(pi, ii):
    """the PathRows that untie this index's points (None when the index is not tied point by point)"""
    d = pi.get("datum") or {}
    return PathRows(ii, chain_station=d["chain_station"]) if d.get("method", "").startswith("per point") else None


def _swap_dirs(a, b):
    """exchange two directories atomically (macOS renamex_np RENAME_SWAP); else two renames."""
    import ctypes
    import os
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        if libc.renamex_np(os.fsencode(str(a)), os.fsencode(str(b)), 0x2) == 0:
            return "atomic swap"
    except (AttributeError, OSError):
        pass
    tmp = Path(str(a) + ".swap")
    os.rename(a, tmp); os.rename(b, a); os.rename(tmp, b)
    return "two renames"


def tie_points(pp, pi, ii, road, backup_dir=None):
    """Put the point tiles on NAVD88 (3DEP), point by point: every point carries the road's along-road tie (aria.datum)
    at its own road station, so there is no step at tile joins.

    Each tile's origin height in points_index.json gets the tie at the tile's mid-chain station (`tie_ft`, as before),
    and each point's int16 height gets the rest: tie at the point's station - tie_ft, in whole centi-ft (the station is
    the drive chain of the nearest path row, mapped to the road's stations). The .bin header origin is set to the
    index origin, so a reader using either gets the same smooth NAVD88 heights (a header left on the survey datum
    would step at every tile join by the change of tie_ft). The tie table used is stored in the index
    (`datum.tie_table`) so the per-point part can be taken off exactly (point_tie_cft); running this again with the same
    table changes nothing, and a new table unties and re-ties cleanly. Older states are handled: one tie in the index
    for all tiles, per-tile ties (bins untouched), or none.

    The tiles are rewritten into a sibling folder (points.new), checked (same counts, same x, y, colour and class bytes,
    heights changed by exactly the intended amount), then swapped with points/ in one rename; the old folder is kept
    (moved to backup_dir if given) and points_index.json is backed up before it is replaced."""
    import os
    import shutil
    from .lidar_contours import untie_of
    T = for_road(road.id)
    table = [[round(float(s), 1), round(float(t), 4)] for s, t in zip(T.station, T.tie)]
    rows = PathRows(ii, road)
    old_rows = rows_for(pi, ii)
    W = pp.parent
    d = pi.get("datum") or {}
    want = [round(float(T.at(rows.station((t["chain_from"] + t["chain_to"]) / 2))), 3) for t in pi["tiles"]]
    def header_z(t):
        return float(np.frombuffer((W / t["file"]).read_bytes()[16:40], "<f8")[2])
    if (d.get("method", "").startswith("per point") and d.get("tie_table") == table and d.get("chain_station") == rows.chain_station
            and all(t.get("tie_ft") == w for t, w in zip(pi["tiles"], want))
            and all(abs(header_z(t) - t["origin"][2]) < 0.0015 for t in pi["tiles"])):
        return f"heights: already tied point by point on {d['done_on']} (+{min(want):.2f} to +{max(want):.2f} ft)"
    new = W / "points.new"
    if new.exists():
        shutil.rmtree(new)
    new.mkdir()
    jumps, moved = [], []
    prev_end = None
    for t, w in zip(pi["tiles"], want):
        buf = (W / t["file"]).read_bytes()
        n = int(np.frombuffer(buf, np.uint32, 1, 8)[0])
        q = np.frombuffer(buf, np.int16, 3 * n, 40).reshape(n, 3).astype(np.int32)
        org = np.array(t["origin"], float)
        xy = q[:, :2] / 100.0 + org[:2]
        old = point_tie_cft(pi, t, xy, old_rows)                     # per-point part already in the int16 heights
        base = t["origin"][2] - untie_of(pi, t)                    # survey-datum origin of the tile
        hdr = float(np.frombuffer(buf, "<f8", 3, 16)[2])           # the export's (= base), or already tied (= index origin)
        assert abs(hdr - base) < 0.0015 or abs(hdr - t["origin"][2]) < 0.0015, (t["file"], hdr, base)
        ch, _ = rows.chain_off(xy)
        add = _tile_ties(table, rows, ch, w)
        z = q[:, 2] - old + add
        assert np.abs(z).max() < 32767, t["file"]
        out = bytearray(buf)
        q[:, 2] = z
        out[40:40 + 6 * n] = q.astype("<i2").tobytes()
        out[32:40] = np.array([round(base + w, 3)], "<f8").tobytes()     # header origin height = the index's (tied)
        (new / Path(t["file"]).name).write_bytes(bytes(out))
        t["origin"][2], t["tie_ft"] = round(base + w, 3), w
        moved.append(int(np.abs(add - old).max()) if n else 0)
        i0, i1 = np.argmin(ch), np.argmax(ch)
        if prev_end is not None:
            jumps.append(abs((w + add[i0] / 100) - prev_end))
        prev_end = w + add[i1] / 100
    # check the new folder before it replaces the old one
    for t in pi["tiles"]:
        a, b = (W / t["file"]).read_bytes(), (new / Path(t["file"]).name).read_bytes()
        n = int(np.frombuffer(a, np.uint32, 1, 8)[0])
        assert len(a) == len(b) == t["bytes"] and a[:16] == b[:16] and a[16:32] == b[16:32], t["file"]
        assert abs(float(np.frombuffer(b[32:40], "<f8")[0]) - t["origin"][2]) < 1e-9, t["file"]
        qa, qb = np.frombuffer(a, np.int16, 3 * n, 40).reshape(n, 3), np.frombuffer(b, np.int16, 3 * n, 40).reshape(n, 3)
        assert (qa[:, :2] == qb[:, :2]).all() and a[40 + 6 * n:] == b[40 + 6 * n:], t["file"]
    names = {Path(t["file"]).name for t in pi["tiles"]}
    for f in (W / "points").iterdir():                             # anything else in the folder comes along unchanged
        if f.name not in names:
            shutil.copy2(f, new / f.name)
    jump = float(max(jumps)) if jumps else 0.0
    pi["datum"] = {"vertical_datum": T.vertical_datum,
                   "method": "per point: the tie at each point's own road station (tile origin = the tie at the tile's mid-chain "
                             "station, tie_ft; the rest in the point's int16 height, whole centi-ft)",
                   "tie_range_ft": [min(want), max(want)], "tie_table": table, "chain_station": rows.chain_station,
                   "max_step_between_tiles_ft": round(jump, 3), "done_on": now()}
    stamp = now().replace(":", "").replace("+0000", "")
    shutil.copy2(pp, W / f"points_index.{stamp}.bak.json")
    how = _swap_dirs(W / "points", new)                            # points/ <- new tiles; points.new <- old tiles
    tmp = pp.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(pi, separators=(",", ":")))
    os.replace(tmp, pp)
    old_dir = W / "points.new"
    if backup_dir is not None:
        Path(backup_dir).mkdir(parents=True, exist_ok=True)
        dst = Path(backup_dir) / f"points.before-{stamp}"
        shutil.move(str(old_dir), dst)
        kept = str(dst)
    else:
        kept = str(old_dir.rename(W / f"points.before-{stamp}"))
    return (f"heights: tied point by point, +{min(want):.2f} to +{max(want):.2f} ft; heights moved by up to {max(moved)} centi-ft "
            f"within a tile; largest step left between neighbouring tiles {jump:.3f} ft ({how}; old tiles kept in {kept}; "
            f"index backed up to points_index.{stamp}.bak.json)")


def run(road, out, county, run_id=None, captured_on=None, processed_on=None, backup_dir=None):
    root = Path(out) / county
    W = root / "roads" / road.id / "web"
    ip, pp = W / "intensity_index.json", W / "points_index.json"
    ii, pi = json.loads(ip.read_text()), json.loads(pp.read_text())
    notes = [tie_points(pp, pi, ii, road, backup_dir)]

    if not ii.get("tone"):
        A = np.concatenate([np.asarray(Image.open(W / t["file"])) for t in ii["tiles"]], axis=1)
        g, a = A[..., 0].astype(np.float32), A[..., 1] > 0
        cuts = range(BLOCK_PX, g.shape[1] - 8, BLOCK_PX)
        before = boundary_steps(g, a, cuts)
        gain, off = even_tone(g, a)
        for b, (k, c) in enumerate(zip(gain, off)):
            s = slice(b * BLOCK_PX, (b + 1) * BLOCK_PX)
            g[:, s] = g[:, s] * k + c
        g = np.where(a, np.clip(np.rint(g), 0, 255), 0)
        after = boundary_steps(g, a, cuts)
        A[..., 0] = g.astype(np.uint8)
        u = 0
        for t in ii["tiles"]:
            Image.fromarray(np.ascontiguousarray(A[:, u:u + t["width"]]), "LA").save(W / t["file"])
            u += t["width"]
        ii["tone"] = {"method": "gain and offset per 100 ft block, matched on the grey quantiles 3 ft either side of each boundary (least squares over all boundaries)",
                      "step_before": round(float(np.median(before)), 2), "step_after": round(float(np.median(after)), 2),
                      "step_before_p90": round(float(np.percentile(before, 90)), 2), "step_after_p90": round(float(np.percentile(after, 90)), 2),
                      "gain_range": [round(float(gain.min()), 3), round(float(gain.max()), 3)], "done_on": now()}
        ip.write_text(json.dumps(ii, separators=(",", ":")))
        notes.append(f"seams: median step {ii['tone']['step_before']} -> {ii['tone']['step_after']} grey levels "
                     f"(p90 {ii['tone']['step_before_p90']} -> {ii['tone']['step_after_p90']}) at {len(before)} boundaries")
    else:
        notes.append("seams: already evened out on " + ii["tone"]["done_on"])

    rows = [r for t in ii["tiles"] for r in t["rows"]]
    ends = sorted(road.locate(*r[5:7])[0] for r in (rows[0], rows[-1]))      # the drive's ends, as road stations
    s0, s1 = round(ends[0], 1), round(ends[1], 1)
    tone = {k: ii["tone"][k] for k in ("method", "step_before", "step_after", "done_on")}
    prov = provenance("measurement", f"roads/{road.id}/web (Colab web export, track {ii.get('track')})",
                      method="top-down mean LiDAR intensity of the ground points at 0.25 ft; point tiles voxel-thinned to 0.35 ft within 60 ft of the drive",
                      run_id=run_id, captured_on=captured_on, processed_on=processed_on)
    recs = [
        {"id": f"{road.id}:intensity", "format": "intensity-png-tiles", "url": f"roads/{road.id}/web/intensity_index.json", "crs": ii["crs"],
         "tiles": len(ii["tiles"]), "pixel_ft": ii["px_ft"], "offset_ft": [ii["tiles"][0]["offset_min"], ii["tiles"][0]["offset_max"]],
         "corridor_ft": ii["tiles"][0]["offset_max"] - ii["tiles"][0]["offset_min"], "station_from_ft": s0, "station_to_ft": s1,
         "bytes": sum((W / t["file"]).stat().st_size for t in ii["tiles"]), "tone": tone},
        {"id": f"{road.id}:points", "format": "ariapt1-tiles", "url": f"roads/{road.id}/web/points_index.json", "crs": pi["crs"],
         "vertical_datum": for_road(road.id).vertical_datum, "tiles": len(pi["tiles"]),
         "points": int(sum(t["count"] for t in pi["tiles"])), "spacing_ft": pi["voxel_ft"], "corridor_ft": 2 * pi["near_ft"],
         "station_from_ft": s0, "station_to_ft": s1, "bytes": int(sum(t["bytes"] for t in pi["tiles"]))},
    ]
    path = write_dataset(out, county, road.id, "pointcloud", prov, recs)
    return path, notes
