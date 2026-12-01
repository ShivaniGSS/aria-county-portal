"""Adapter: an engine COCO export (cube-face masks) -> assets placed from the photos alone.

Every detection is a compass bearing from its photo station (faces are compass-fixed: 0 W, 1 N, 2 E, 3 S; 90 deg
FOV, 2048 px). Where the object's base is visible below the horizon the bearing also has a ground range
D = CAM_H * sqrt((u - c)^2 + f^2) / (v_base - c). An object seen from several stations sits where its bearings cross.

Position therefore carries a real uncertainty, and every dimension (height, offset from the pavement edge, sign
mount height, driveway width) is written as pending (value null) until the lidar measurement fills it.
"""
import json
import re
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN

from ..lrs import to_lonlat
from ..store import provenance, write_dataset

F, C = 1024.0, 1024.0
FACE = {0: ((-1, 0), (0, 1)), 1: ((0, 1), (1, 0)), 2: ((1, 0), (0, -1)), 3: ((0, -1), (-1, 0))}  # forward, right (E, N)
CAM_H = 8.25          # ft, panorama above road (geolocate.py: median of 18 mailboxes)
GROUND = {"utility_pole", "light_pole", "mailbox", "driveway", "turnout"}
CLASS = {"UtilityPole": "utility_pole", "UtilityPole_light": "light_pole", "Mail Box": "mailbox",
         "driveway": "driveway", "turnout": "turnout"}
DIMS = {"utility_pole": ["height_ft", "diameter_in", "offset_from_edge_ft"],
        "light_pole": ["height_ft", "offset_from_edge_ft"],
        "mailbox": ["height_ft", "offset_from_edge_ft"],
        "sign": ["mount_height_ft", "sign_size_in", "offset_from_edge_ft"],
        "driveway": ["throat_width_ft", "length_ft"], "turnout": ["length_ft", "width_ft"]}
UNIT = {"diameter_in": "in", "sign_size_in": "in"}
MIN_STATIONS = {"utility_pole": 3}                 # poles are seen from many stations; fewer = ghost crossing
SINGLE_OK = {"mailbox", "driveway", "turnout"}     # close to the road, base visible: one station with a ground range
OFF_ROAD_FT = 9.0                                  # standing objects cannot be in the travelled lanes (half of ~20 ft paved)


def _rays(coco_files, stations):
    rays = []
    for fam, path in coco_files.items():
        d = json.loads(Path(path).read_text())
        cat = {c["id"]: c["name"] for c in d["categories"]}
        img = {i["id"]: i for i in d["images"]}
        for a in d["annotations"]:
            name = cat[a["category_id"]]
            im = img[a["image_id"]]
            st, fname = im["file_name"].split("/")
            k = int(fname.split("_")[1])
            if k not in FACE or st not in stations:
                continue
            if fam == "signs":
                cls, sub = "sign", (re.match(r"^([A-Z]\d+-\d+[A-Z]?)\b", name) or [None])[0]
            else:
                cls, sub = CLASS.get(name), None
            if cls is None:
                continue
            x, y, w, h = a["bbox"]
            u, vb = x + w / 2, y + h
            (fx, fy), (rx, ry) = FACE[k]
            dx, dy = fx * F + rx * (u - C), fy * F + ry * (u - C)
            n = np.hypot(dx, dy)
            rng = CAM_H * np.hypot(u - C, F) / (vb - C) if (cls in GROUND and vb > C + 24) else None
            sx, sy = stations[st]
            rays.append(dict(cls=cls, sub=sub, label=name, st=st, face=k, ox=sx, oy=sy, dx=dx / n, dy=dy / n,
                             rng=rng if rng and 4 <= rng <= 150 else None, score=a.get("score"),
                             bbox=[round(v, 1) for v in a["bbox"]], ann=f"{fam}.json#ann={a['id']}"))
    return rays


def _cross(a, b):
    det = a["dx"] * (-b["dy"]) - a["dy"] * (-b["dx"])
    if abs(det) < np.sin(np.radians(5)):
        return None
    ex, ey = b["ox"] - a["ox"], b["oy"] - a["oy"]
    t = (ex * (-b["dy"]) - ey * (-b["dx"])) / det
    s = (a["dx"] * ey - a["dy"] * ex) / det
    if not (5 <= t <= 150 and 5 <= s <= 150):
        return None
    for r, d in ((a, t), (b, s)):
        if r["rng"] and abs(r["rng"] - d) > max(6, 0.35 * d):
            return None
    return a["ox"] + t * a["dx"], a["oy"] + t * a["dy"]


def _ray_dist(r, x, y):
    ex, ey = x - r["ox"], y - r["oy"]
    t = ex * r["dx"] + ey * r["dy"]
    return abs(ex * r["dy"] - ey * r["dx"]), t


def _lsq(rs):
    A, b = np.zeros((2, 2)), np.zeros(2)
    for r in rs:
        n = np.array([r["dy"], -r["dx"]])
        A += np.outer(n, n)
        b += n * (n @ [r["ox"], r["oy"]])
    return np.linalg.solve(A, b)


def place(rays):
    groups = defaultdict(list)
    for r in rays:
        groups[(r["cls"], r["sub"] if r["cls"] == "sign" else None)].append(r)
    assets = []
    for (cls, sub), rs in groups.items():
        cand, owners = [], []
        for i, r in enumerate(rs):
            if r["rng"]:
                cand.append((r["ox"] + r["rng"] * r["dx"], r["oy"] + r["rng"] * r["dy"])); owners.append((i,))
        for i in range(len(rs)):
            for j in range(i + 1, len(rs)):
                a, b = rs[i], rs[j]
                if a["st"] == b["st"] or not (15 <= np.hypot(a["ox"] - b["ox"], a["oy"] - b["oy"]) <= 80):
                    continue
                p = _cross(a, b)
                if p:
                    cand.append(p); owners.append((i, j))
        if not cand:
            continue
        P = np.array(cand)
        lab = DBSCAN(eps=6.0, min_samples=1).fit_predict(P)
        clusters = sorted(set(lab), key=lambda l: -(lab == l).sum())
        used = set()
        for l in clusters:
            cx, cy = np.median(P[lab == l], axis=0)
            mine = [i for i, r in enumerate(rs) if i not in used and _ray_dist(r, cx, cy)[0] <= 5 and 4 <= _ray_dist(r, cx, cy)[1] <= 150]
            if not mine:
                continue
            sts = {rs[i]["st"] for i in mine}
            if len(sts) >= max(2, MIN_STATIONS.get(cls, 2)):
                x, y = _lsq([rs[i] for i in mine])
                spread = float(np.sqrt(np.mean([_ray_dist(rs[i], x, y)[0] ** 2 for i in mine])))
                unc = max(1.0, spread)
                flags = ["position-from-photos"]
            else:
                rr = [rs[i] for i in mine if rs[i]["rng"]]
                if not rr or cls not in SINGLE_OK or len(sts) > 1:
                    continue
                x, y = cx, cy
                unc = max(2.0, 0.15 * float(np.mean([r["rng"] for r in rr])))
                flags = ["position-from-photos", "single-station"]
            used.update(mine)
            assets.append(dict(cls=cls, sub=sub, x=float(x), y=float(y), unc=round(unc, 1), flags=flags,
                               rays=[rs[i] for i in mine]))
    return assets


def recall_check(recs, reference_json, reviewed_on):
    """Share of independently eye-checked assets that this run recovers within 6 ft, per class."""
    from scipy.spatial import cKDTree
    from ..lrs import to_spcs
    ref = json.loads(Path(reference_json).read_text())
    plural = {"utility_pole": "utility poles", "mailbox": "mailboxes", "sign": "signs", "light_pole": "light poles"}
    out = []
    for cls in sorted({a["class"] for a in ref}):
        O = np.array([to_spcs(a["lon"], a["lat"]) for a in ref if a["class"] == cls])
        N = np.array([to_spcs(*r["geometry"]["coordinates"]) for r in recs if r["class"] == cls])
        if len(O) < 5 or not len(N):
            continue
        d, _ = cKDTree(N).query(O)
        out.append({"metric": "eye-checked assets found within 6 ft", "value": round(float((d < 6).mean()), 3),
                    "scope": cls, "reference": f"{len(O)} {plural.get(cls, cls)} confirmed by eye in the photos", "measured_on": reviewed_on})
        if (d < 6).any():
            out.append({"metric": "median distance to the eye-checked position, ft", "value": round(float(np.median(d[d < 6])), 2),
                        "scope": cls, "reference": f"same {len(O)} {plural.get(cls, cls)}; their positions are also photo-derived, not surveyed"})
    return out


def run(export_dir, trajectory_csv, station_prefix, road, out, county, captured_on=None, reference=None, reviewed_on=None):
    exp = Path(export_dir)
    meta = json.loads((exp / "export.json").read_text())
    tr = pd.read_csv(trajectory_csv)
    tr.columns = [c.strip() for c in tr.columns]
    tr = tr[tr["Title"].str.startswith(station_prefix)]
    stations = {t: (x, y) for t, x, y in zip(tr["Title"], tr["Easting"], tr["Northing"])}
    fams = {f: exp / "annotations" / f"{f}.json" for f in ("road_objects", "signs", "access")}
    rays = _rays(fams, stations)
    placed = place(rays)

    recs = []
    for a in sorted(placed, key=lambda a: road.locate_xy(a["x"], a["y"])[0]):
        st, off = road.locate_xy(a["x"], a["y"])
        if st < -50 or st > road.st[-1] + 50 or abs(off) > 150:
            continue
        if a["cls"] not in ("driveway", "turnout") and abs(off) < OFF_ROAD_FT:
            continue
        lon, lat = to_lonlat(a["x"], a["y"])
        scores = [r["score"] for r in a["rays"] if r["score"] is not None]
        labels = {r["label"] for r in a["rays"]}
        rec = {"id": f"{road.id}:{a['cls']}:{len(recs) + 1:04d}", "class": a["cls"],
               "ref": road.ref(st, off), "geometry": {"type": "Point", "coordinates": [round(lon, 7), round(lat, 7)]},
               "label": sorted(labels)[0],
               "dims": {k: {"value": None, "unit": UNIT.get(k, "ft"), "method": "lidar (pending)"} for k in DIMS[a["cls"]]},
               "seen_in": [{"photo_station": r["st"].lower(), "face": r["face"], "bbox": r["bbox"], "mask": r["ann"],
                            "score": r["score"]} for r in a["rays"]],
               "quality": {"review": "unreviewed", "confidence": round(float(np.mean(scores)), 3) if scores else None,
                           "position": {"value": a["unc"], "level": "1-sigma"}, "flags": a["flags"]}}
        if a["sub"]:
            rec["subclass"] = a["sub"]
        recs.append(rec)

    fam = meta["families"]["road_objects"]
    ck = fam["checkpoints"]["dinov3"]
    prov = provenance("model", str(exp), method="cube-face masks, placed by bearing intersection; dimensions pending lidar",
                      model={"name": "dinov3-annotator", "version": ck["checkpoint"].split("/")[-2], "checkpoint_sha256": ck["sha256"]},
                      run_id=fam["run"], captured_on=captured_on, crs="EPSG:3435")
    validation = recall_check(recs, reference, reviewed_on) if reference else []
    validation += [{"metric": "Manchester holdout score (engine scorer)", "value": 66.2, "scope": "signs",
                   "reference": "Manchester holdout; gold seeded from prelabels"}]
    path = write_dataset(out, county, road.id, "assets", prov, recs, validation=validation)
    return recs, rays, path
