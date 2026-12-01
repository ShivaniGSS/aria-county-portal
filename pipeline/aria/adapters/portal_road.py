"""Adapter: the existing portal's road.json (scripts/survey/build_road.py) -> road, photo_stations, profile."""
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

from ..lrs import Road, to_lonlat, to_spcs
from ..store import provenance, write_dataset


def surface_type(code):
    """IDOT IRIS SURF_TYP -> contract surface type: 010-210 earth/gravel, 300-699 bituminous (6xx over concrete), 700s concrete."""
    if not code:
        return "unknown"
    code = int(code)
    if code < 300:
        return "gravel" if code >= 150 else "unknown"      # 010-110 are earth roads
    return "asphalt" if code < 700 else "concrete"


def _resample(pts, step):
    arc = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]       # true length along the curve
    at = np.r_[np.arange(0, arc[-1], step), arc[-1]]
    return np.c_[np.interp(at, arc, pts[:, 0]), np.interp(at, arc, pts[:, 1])], at


def centre_line(xy, step=5.0):
    """A smooth curve through the photo stops (the same spline as v7_common.smooth_path), every `step` ft (EPSG:3435)."""
    from scipy.interpolate import UnivariateSpline
    xy = xy[np.r_[True, np.hypot(*np.diff(xy, axis=0).T) > 0.5]]
    c = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
    k = min(3, len(c) - 1)
    sx = UnivariateSpline(c, xy[:, 0], k=k, s=len(c) * 0.5)
    sy = UnivariateSpline(c, xy[:, 1], k=k, s=len(c) * 0.5)
    fine = np.arange(0, c[-1], 0.5)
    return _resample(np.c_[sx(fine), sy(fine)], step)


BIN = 25.0


def painted_centre(run_dir, traj_csv, track, step=5.0):
    """The road's painted centre line, every `step` ft: offsets across the drive's smoothed path, per 25 ft taken from
    the LiDAR paint (the middle of a double line), else the photo masks' centre line, else the drive's own path (gravel:
    the van keeps to the middle of an unmarked road; the LiDAR crown was checked on the photos and wanders to the edges);
    readings over 1.5 ft off their 225-ft running median are dropped (cross roads, stray lines), the rest smoothed
    (Gaussian, sigma 50 ft). Returns points, stations along them, and the share of 25-ft bins from each source."""
    import pandas as pd
    from pyproj import Transformer
    from scipy.ndimage import gaussian_filter1d
    from scipy.spatial import cKDTree
    from .lidar_surface import smooth_path
    run_dir = Path(run_dir)
    P, N = smooth_path(traj_csv, track)
    tree = cKDTree(P)
    nb = int(len(P) // BIN) + 1
    centre = (np.arange(nb) + 0.5) * BIN

    def chain_off(xy):
        _, i = tree.query(xy)
        return i.astype(float), np.einsum("ij,ij->i", xy - P[i], N[i])

    lid = np.full(nb, np.nan)
    lanes = pd.read_csv(run_dir / "lidar_lanes.csv").set_index("line_id")
    keep = lanes[(lanes.kind == "center line") & ~(lanes.duplicate_of.fillna("").astype(str).str.len() > 0)].index
    to_xy = Transformer.from_crs(4326, 3435, always_xy=True)
    per_line = []
    for f in json.loads((run_dir / "lidar_lanes.geojson").read_text())["features"]:
        if f["properties"]["line_id"] not in keep:
            continue
        ll = np.asarray(f["geometry"]["coordinates"], float)
        c, o = chain_off(np.c_[to_xy.transform(ll[:, 0], ll[:, 1])])
        b = (c // BIN).astype(int)
        per_line.append(pd.Series(o).groupby(b).median())
    if per_line:
        m = pd.concat(per_line, axis=1).mean(axis=1)            # lines in the same bin: the middle of a double line
        lid[m.index.to_numpy()] = m.to_numpy()
    st = pd.read_csv(run_dir / "road_lines_steps.csv")
    st = st[(st.track == track) & (st.kind == "center line")].sort_values("chain_ft")
    st = st[(st.pos - st.pos.rolling(9, center=True, min_periods=3).median()).abs() < 3.0]
    pho = np.full(nb, np.nan)
    g = st.groupby((st.chain_ft // BIN).astype(int)).pos.median()
    g = g[g.index < nb]
    pho[g.index.to_numpy()] = g.to_numpy()
    cr = np.zeros(nb)                                          # no paint: the drive path itself

    off = np.where(np.isfinite(lid), lid, np.where(np.isfinite(pho), pho, cr))
    src = np.where(np.isfinite(lid), "lidar", np.where(np.isfinite(pho), "photo", "path"))
    med = pd.Series(off).rolling(9, center=True, min_periods=3).median().to_numpy()
    bad = np.abs(off - med) > 1.5
    off[bad] = np.nan
    src[bad | ~np.isfinite(off)] = "none"
    ok = np.isfinite(off)
    off = np.interp(np.arange(nb), np.flatnonzero(ok), off[ok])
    off = gaussian_filter1d(off, 2.0, mode="nearest")
    o1 = np.interp(np.arange(len(P)), centre, off)
    pts, at = _resample(P + o1[:, None] * N, step)
    share = {k: round(float(np.mean(src == k)), 3) for k in ("lidar", "photo", "path", "none")}
    return pts, at, share


def idot_lines(idot_geojson):
    out = []
    for f in json.loads(Path(idot_geojson).read_text())["features"]:
        if f["geometry"]["type"] != "LineString":
            continue
        a = np.asarray(f["geometry"]["coordinates"])[:, :2]
        out.append((f["properties"], LineString(np.c_[to_spcs(a[:, 0], a[:, 1])])))
    return out


def trajectory_z(traj_csv):
    """photo-stop id (lower case) -> camera elevation from the trajectory (survey datum)"""
    tr = pd.read_csv(traj_csv)
    tr.columns = [c.strip() for c in tr.columns]
    return dict(zip(tr.Title.str.lower(), tr.Elevation.astype(float)))


def set_photo_elevations(records, cams, road_id):
    """elevation_ft = trajectory - camera height + the road's along-road tie at the stop's station (aria.datum), so
    photos and LiDAR share one tie. Stops not in the trajectory get none. Returns the method text."""
    from ..datum import CAMERA_ABOVE_GROUND_FT, for_road, photo_elevation
    for r in records:
        r.pop("elevation_ft", None)
        if r["id"] in cams:
            r["elevation_ft"] = photo_elevation(cams[r["id"]], r["ref"]["station_ft"], road_id)
    return (f"Leica Pegasus panorama stations; elevation_ft = ground under the camera: trajectory - {CAMERA_ABOVE_GROUND_FT} ft "
            f"camera height (camera above the LiDAR crown, median) + {for_road(road_id).method}")


def photo_elevations(out, county, road_id, traj_csv):
    """Re-derive photo_stations elevation_ft in place from the trajectory and the road's tie (no other field changes)."""
    path = Path(out) / county / "roads" / road_id / "photo_stations.json"
    doc = json.loads(path.read_text())
    doc["provenance"]["method"] = set_photo_elevations(doc["records"], trajectory_z(traj_csv), road_id)
    extra = {k: v for k, v in doc.items() if k not in ("contract", "dataset", "road_id", "provenance", "validation", "records")}
    return write_dataset(out, county, road_id, "photo_stations", doc["provenance"], doc["records"], doc.get("validation"), **extra)


def run(road_json, out, county, photo_url, idot=None, origin_road=None, paint=None):
    d = json.loads(Path(road_json).read_text())
    rid = d["slug"]
    src = str(road_json)
    prof = d["profile"]
    name_up = d["name"].strip().upper()
    lines = idot_lines(idot) if idot else []
    mine = [(p, ln) for p, ln in lines if str(p.get("ROAD_NAME", "")).strip().upper() == name_up]

    # stations = true distance along a smooth centre line through the photo stops; 0+00 where the origin road's
    # centre line crosses (the line is extended back along its first tangent), else the first photo stop
    share = None
    if paint:                              # (run_dir, trajectory csv, track): the painted centre line
        cxy, along, share = painted_centre(*paint)
    else:
        cxy, along = centre_line(np.array([[p["x"], p["y"]] for p in d["panos"]], float))
    origin_note, off = f"first photo stop {d['panos'][0]['title']}", 0.0
    if origin_road:
        t0 = (cxy[1] - cxy[0]) / np.hypot(*(cxy[1] - cxy[0]))
        ray = LineString([cxy[0], cxy[0] - 500 * t0])
        hits = [ray.intersection(ln) for p, ln in lines if str(p.get("ROAD_NAME", "")).strip().upper() == origin_road.upper()]
        dist = [Point(cxy[0]).distance(h if h.geom_type == "Point" else h.centroid) for h in hits if not h.is_empty]
        if dist:
            off = min(dist)
            cxy = np.vstack([cxy[0] - off * t0, cxy]); along = np.r_[-off, along]
            origin_note = f"{origin_road.title()} centre line ({off:.1f} ft before photo stop {d['panos'][0]['title']})"
    st_ft = along + off
    lon, lat = to_lonlat(cxy[:, 0], cxy[:, 1])
    stations = [[round(float(s), 1), round(float(a), 7), round(float(b), 7)] for s, a, b in zip(st_ft, lon, lat)]
    road = Road(rid, stations)
    length = float(st_ft[-1])
    crs = "EPSG:3435"
    cl = LineString(cxy)

    def runs(values):
        out_, cur = [], None
        for s_, t in values:
            if cur and cur["type"] == t:
                cur["to_ft"] = s_
            else:
                cur = {"from_ft": s_, "to_ft": s_, "type": t}
                out_.append(cur)
        return out_

    if mine:                               # surface, route segments and cross streets straight from IDOT geometry
        tree = STRtree([ln for _, ln in mine])
        samp = np.arange(0, length, 25.0)
        codes = [mine[int(tree.nearest(Point(*road.point_xy(s_))))][0].get("SURF_TYP") for s_ in samp]
        surf = runs([(round(float(s_), 1), surface_type(c)) for s_, c in zip(samp, codes)])
        keys = {r["key"].split("-")[-1]: r for r in d.get("routes", [])}
        segs = {}
        for p, ln in mine:
            nb = str(p.get("KEY_RT_NBR", ""))
            ends = [road.locate_xy(*ln.coords[i])[0] for i in (0, -1)]
            lo, hi = max(min(ends), 0.0), min(max(ends), length)
            if hi - lo < 1:
                continue
            g = segs.setdefault(nb, [lo, hi])
            g[0], g[1] = min(g[0], lo), max(g[1], hi)
        segs = [{"key": keys[nb]["key"] if nb in keys else nb, "label": keys[nb]["label"] if nb in keys else f"IDOT route {nb}",
                 "from_ft": round(a, 1), "to_ft": round(b, 1)} for nb, (a, b) in sorted(segs.items(), key=lambda kv: kv[1][0])]
        near = cl.buffer(30)
        xs = {}
        for p, ln in lines:
            nm = str(p.get("ROAD_NAME", "")).strip()
            if not nm or nm.upper() == name_up or not ln.intersects(near):
                continue
            q = ln.intersection(cl)
            q = q if not q.is_empty else ln.intersection(near).centroid
            xs.setdefault(nm.title(), []).append(road.locate_xy(q.centroid.x, q.centroid.y)[0])
        cross = sorted(({"name": n, "station_ft": round(float(np.mean(v)), 1)} for n, v in xs.items()), key=lambda c: c["station_ft"])
    else:
        surf = runs([(p["chainage_ft"], surface_type(p.get("surface_type_code"))) for p in prof])
        segs = [{"key": r["key"], "label": r["label"], "from_ft": max(r["ch_start"], 0.0), "to_ft": min(r["ch_end"], length)}
                for r in d.get("routes", [])]
        cross = [{"name": c["name"], "station_ft": c["chainage_ft"]} for c in d.get("cross_streets", [])]
    rec = {"id": rid, "name": d["name"], "county": "Boone", "length_ft": round(length, 1),
           "station_origin": origin_note,
           "geometry": {"type": "LineString", "coordinates": [[s_[1], s_[2]] for s_ in stations]},
           "stations": stations,
           "surface": surf, "agency_segments": segs,
           "cross_streets": cross,
           "quality": {"review": "unreviewed"}}
    line_how = (f"painted centre line (25-ft bins: LiDAR paint {share['lidar']:.0%}, photo masks {share['photo']:.0%}, "
                f"drive path where there is no paint {share['path']:.0%}, interpolated {share['none']:.0%}), smoothed over about 200 ft"
                if share else "smooth centre line through the photo stops")
    p_road = provenance("measurement" if share else "survey", src, method=f"{line_how}; stations are true distance along it; "
                        "surface, route segments and cross streets from IDOT geometry", crs=crs)
    paths = [write_dataset(out, county, rid, "road", p_road, [rec])]

    # photos are marked blurred only when `aria blur-photos` has rewritten them (it leaves this marker)
    blurred = (Path(out) / county / "photos" / rid / ".blurred.json").exists()
    ps = []
    cams = trajectory_z(paint[1]) if paint else {}
    for p in d["panos"]:
        st, off = road.locate(p["lon"], p["lat"])
        (x0, y0), (x1, y1) = road.point_xy(max(st - 5, 0)), road.point_xy(min(st + 5, length))
        ps.append({"id": p["title"].lower(), "ref": road.ref(st, off),
                   "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
                   "heading_deg": round(math.degrees(math.atan2(x1 - x0, y1 - y0)) % 360, 1),   # up-station, along the centre line
                   "images": {"kind": "cube", "url": photo_url.format(road=rid, station=p["title"]), "blurred": blurred}})
    method = "Leica Pegasus panorama stations"
    if cams:                               # ground under the camera on NAVD88 with the LiDAR's own tie; never the old portal's z
        method = set_photo_elevations(ps, cams, rid)
    p_ps = provenance("survey", src, method=method, crs=crs)
    paths.append(write_dataset(out, county, rid, "photo_stations", p_ps, ps))

    # a profile measured from the LiDAR (ingest-surface) is better than the trajectory's; never overwrite it
    have = Path(out) / county / "roads" / rid / "profile.json"
    if not (have.exists() and json.loads(have.read_text())["provenance"]["origin"] == "measurement"):
        pr = [{"station_ft": p["chainage_ft"], "crown_z_ft": p["z_ft"], "grade_pct": p["grade_pct"]} for p in prof]
        p_pr = provenance("survey", src, method="survey trajectory elevation tied to USGS 3DEP (NAVD88 ft)", crs=crs)
        paths.append(write_dataset(out, county, rid, "profile", p_pr, pr, interval_ft=25))
    return road, paths
