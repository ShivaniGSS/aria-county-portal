"""Adapter: pavement distresses (cracks, patches, potholes) and localized LiDAR bumps -> distresses.json.

Sources, kept apart by provenance:

1. Photos, rated by eye (pavement_reviews/<road>/visual_pass1.csv). Every asphalt photo stop's forward cube face
   (2048 px originals) was cropped to the road 24-78 ft ahead of the camera, which tiles the road between stops
   (stops ~54 ft apart), and rated for: transverse cracks (count), longitudinal cracks (c = centre joint, w = wheel
   path or lane interior), alligator / interconnected cracking, edge cracking, patches, potholes. The rater is an AI
   model (Claude) looking at the photos; nobody has reviewed it yet. Stops in heavy tree shadow were not judged.
   Validation: a blind second rating of a stratified sample (visual_blind.csv) and the RDD2022 detector
   (rdd_detections.csv) as an independent, lower-recall check.
2. LiDAR (point tiles, see point_profile.py): stretches where the 25-ft running, noise-removed lane IRI is over
   250 in/mi, with the 10-ft straightedge deviation of each wheel path, and the likely cause where one is evident
   (cross street, pavement edge, a vehicle on the road during the scan).

Severity (L/M/H) needs crack width, which a photo 24-78 ft away cannot measure: cracks carry L with the flag
severity-not-measured (alligator M, since interconnected cracking visible at that distance is at least moderate).
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

from ..store import provenance, write_dataset

REVIEWS = Path(__file__).resolve().parents[1] / "pavement_reviews"
AHEAD = (24.0, 78.0)          # ft ahead of the camera covered by the rated crop (camera 7.8 ft up, f = 1024 px)
RATER = {"name": "visual rating by Claude (claude-opus-5-5) of the forward photo", "version": "2026-11-27"}
TYPES = {"T": "transverse", "A": "alligator", "E": "edge"}
SPOT_FLAG = "unconfirmed-patch-or-stain"   # a dark spot the two photo ratings disagree on: patch, filled pothole, sealant or stain
# after the spot was looked at in the LiDAR intensity picture (spot_lidar_check.csv): a patch-like darker area there means
# a different surface material, most likely a patch; no trace means a stain, shadow or damp patch in the photo only
LIDAR_FLAG = {"darker_area": "patch-seen-in-lidar", "small_mark": "small-patch-seen-in-lidar", "not_in_lidar": "not-in-lidar"}


def load_visual(road_id, name="visual_pass1.csv"):
    return pd.read_csv(REVIEWS / road_id / name)


def load_pass2(road_id):
    """The second, stricter photo rating (verify/photo_pass2.py), by stop; empty if it has not been run."""
    f = REVIEWS / road_id / "visual_pass2.jsonl"
    return {r["stop"]: r for r in map(json.loads, f.read_text().splitlines())} if f.exists() else {}


def spot_check(road_id):
    """The LiDAR check of each dark spot, by stop: verdict and what was seen (empty until it is done)."""
    f = REVIEWS / road_id / "spot_lidar_check.csv"
    return {r.stop: (r.verdict, r.note) for r in pd.read_csv(f).itertuples(index=False)} if f.exists() else {}


def spot_records(road_id, vis, p2):
    """Dark spots the first rating called patches or potholes. The second rating, with definitions that separate an
    open pothole from a filled one and a patch from sealant or a stain, found no open pothole and no edged patch, and
    called 11 of these spots stains or sealant (one a tree shadow). Two by-eye ratings disagree and soft-edged spray
    patches look like stains, so each spot is kept as one record, flagged unconfirmed, placed where the second rating
    saw it, until it is checked in the LiDAR picture."""
    out, lid = [], spot_check(road_id)
    for r in vis.itertuples(index=False):
        if pd.isna(r.paser) or not ((pd.notna(r.P) and r.P > 0) or (pd.notna(r.H) and r.H > 0)):
            continue
        items = p2.get(r.stop, {}).get("patch_like", [])
        lo, hi = (min(i["from_ft"] for i in items), max(i["to_ft"] for i in items)) if items else AHEAD
        lo, hi = max(lo, AHEAD[0]), min(max(hi, lo + 3), AHEAD[1])
        first = " and ".join(x for x in ((f"{int(r.P)} patch" + ("es" if r.P > 1 else "")) if pd.notna(r.P) and r.P > 0 else "",
                                         "a pothole" if pd.notna(r.H) and r.H > 0 else "") if x)
        second = "; ".join(f"{i['kind']} {i['from_ft']:.0f}-{i['to_ft']:.0f} ft ahead, {i['across']}" for i in items) or "nothing patch-like"
        out.append({"id": f"{road_id}:dst:{r.stop.lower()}:spot", "type": "patching", "severity": "L",
                    "ref": _ref(road_id, r.station_ft + lo, r.station_ft + hi, lane="both"),
                    "quantity": {"value": 1.0, "unit": "count", "method": f"dark spot: the first photo rating called it {first}; "
                                 f"the second called it {second}"},
                    "sample_unit": f"photo {r.stop}, forward face, {lo:.0f}-{hi:.0f} ft ahead",
                    "quality": {"review": "unreviewed", "flags": [SPOT_FLAG] + ([LIDAR_FLAG[lid[r.stop][0]]] if r.stop in lid else []),
                                "note": (f"LiDAR: {lid[r.stop][1]}. " if r.stop in lid else "")
                                        + f"First rating: {r.note}. Second rating: {p2.get(r.stop, {}).get('note', 'not run')}"}})
    return out


def _ref(road_id, a, b, **kw):
    r = {"road_id": road_id, "station_ft": round(float(a), 1), "station_end_ft": round(float(b), 1)}
    r.update(kw)
    return r


def photo_records(road_id, vis):
    out = []
    for r in vis.itertuples(index=False):
        if pd.isna(r.paser):
            continue
        a, b = r.station_ft + AHEAD[0], r.station_ft + AHEAD[1]
        unit = f"photo {r.stop}, forward face, {AHEAD[0]:.0f}-{AHEAD[1]:.0f} ft ahead"
        found = []
        for col, typ in TYPES.items():
            v = getattr(r, col)
            if pd.notna(v) and float(v) > 0:
                found.append((typ, float(v) if col == "T" else 1.0))
        lt = str(r.L) if pd.notna(r.L) else ""
        if "c" in lt:
            found.append(("longitudinal:centre", 1.0))
        if "w" in lt:
            found.append(("longitudinal:lane", 1.0))
        for typ, n in found:
            base = typ.split(":")[0]
            sev = "M" if base == "alligator" else "L"
            flags = ["severity-not-measured"] if base in ("transverse", "longitudinal", "edge") else []
            how = {"transverse": "transverse cracks crossing the lane(s) in the window, counted",
                   "alligator": "interconnected (map) cracking present in the window; area not measured",
                   "edge": "cracking along the pavement edge present in the window",
                   }.get(base, "present in the window")
            kw = {"offset_ft": 0.0, "side": "C"} if typ == "longitudinal:centre" else {"lane": "both"}
            if typ == "longitudinal:centre":
                how = "longitudinal crack along the centre joint, present in the window"
            elif typ == "longitudinal:lane":
                how = "longitudinal crack in a wheel path or lane interior, present in the window"
            out.append({"id": f"{road_id}:dst:{r.stop.lower()}:{typ.replace(':', '-')}", "type": base, "severity": sev,
                        "ref": _ref(road_id, a, b, **kw),
                        "quantity": {"value": n, "unit": "count", "method": how},
                        "sample_unit": unit,
                        "quality": {"review": "unreviewed", "flags": flags, "note": str(r.note)}})
    return out


def _above_ground(web, fr, centre, chain, half=20.0):
    """Above-ground LiDAR points on the road (|offset| < 11 ft) within `half` ft of a chain: a vehicle in the scan."""
    from scipy.spatial import cKDTree
    from .point_profile import read_tile
    idx = json.loads((Path(web) / "points_index.json").read_text())
    T = np.c_[-fr.N[:, 1], fr.N[:, 0]]
    tree = cKDTree(fr.P)
    n = 0
    for t in idx["tiles"]:
        if t["chain_from"] > chain + half or t["chain_to"] < chain - half:
            continue
        xyz, cls = read_tile(Path(web) / t["file"])
        d, i = tree.query(xyz[:, :2])
        rel = xyz[:, :2] - fr.P[i]
        al = i + np.einsum("ij,ij->i", rel, T[i])
        oc = np.einsum("ij,ij->i", rel, fr.N[i]) - centre[np.clip(i, 0, len(centre) - 1)]
        n += int(((np.abs(al - chain) < half) & (cls == 1) & (np.abs(oc) < 11)).sum())
    return n


def bump_records(road_id, fr, bumps_df, web, centre, edges, cross, threshold):
    out = []
    for k, b in enumerate(bumps_df.itertuples(index=False)):
        a_st, b_st = sorted((fr.ref(b.chain_from)["station_ft"], fr.ref(b.chain_to)["station_ft"]))
        pk = fr.ref(b.chain_peak)["station_ft"]
        flags, cause = ["localized-roughness"], []
        near = min(cross, key=lambda c: abs(c["station_ft"] - pk)) if cross else None
        if near and abs(near["station_ft"] - pk) < 60:
            cause.append(f"at the {near['name']} crossing ({abs(near['station_ft'] - pk):.0f} ft)")
            flags.append("at-cross-street")
        lanes = [ln for ln in "LR" if getattr(b, f"{ln}_fine") > threshold]
        veh = _above_ground(web, fr, centre, b.chain_peak)
        if veh > 500:
            cause.append(f"{veh} above-ground LiDAR points on the road here: a vehicle was in the scan, so the ground under "
                         "it is interpolated; probably not a bump in the pavement")
            flags.append("vehicle-in-scan")
        se = {n: getattr(b, f"se10_{n}_in") for n in ("L_outer", "L_inner", "R_inner", "R_outer")}
        peak = max(b.L_fine, b.R_fine)
        how = (f"25-ft running IRI, noise removed, lane mean of both wheel paths, from the LiDAR point tiles at 0.25 ft "
               f"(peak L {b.L_fine:.0f}, R {b.R_fine:.0f} in/mi; the portal's 1-ft sampling gives L {b.L_1ft:.0f}, R {b.R_1ft:.0f}); "
               "largest 10-ft straightedge deviation per wheel path: " + ", ".join(f"{n} {v:.2f} in" for n, v in se.items()))
        out.append({"id": f"{road_id}:bump:{k:03d}", "type": "other", "severity": "H" if peak > 500 else "M",
                    "ref": _ref(road_id, a_st, b_st, lane="both" if len(lanes) == 2 else (lanes[0] if lanes else "both")),
                    "quantity": {"value": round(peak), "unit": "in/mi", "method": how},
                    "sample_unit": f"LiDAR, peak at station {pk:.0f}",
                    "quality": {"review": "unreviewed", "flags": flags,
                                "note": "; ".join(cause) if cause else "cause not identified from the photos or the LiDAR"}})
    return out


def rdd_scores(road_id, vis, conf=0.15):
    """Stop-level precision/recall of the RDD2022 YOLO detector against the visual rating (same 24-78 ft window)."""
    r = pd.read_csv(REVIEWS / road_id / "rdd_detections.csv")
    r = r[(r.dist_ft >= AHEAD[0]) & (r.dist_ft <= AHEAD[1]) & (r.lat_ft.abs() <= 14) & (r.conf >= conf)]
    v = vis[vis.paser.notna()]
    res = {}
    for cls, eye in (("D10_transverse", v["T"].fillna(0) > 0), ("D00_longitudinal", v["L"].fillna("").str.contains("w")),
                     ("D20_alligator", v["A"].fillna(0) > 0), ("Repair_patch", v["P"].fillna(0) > 0)):
        det = v.stop.isin(r[r.cls == cls].stop)
        tp, fp, fn = int((det & eye).sum()), int((det & ~eye).sum()), int((~det & eye).sum())
        res[cls] = {"eye": int(eye.sum()), "detector": int(det.sum()), "precision": tp / max(tp + fp, 1), "recall": tp / max(tp + fn, 1)}
    return res


def blind_agreement(road_id):
    a, b = load_visual(road_id), load_visual(road_id, "visual_blind.csv")
    m = a.merge(b, on="stop", suffixes=("_1", "_2"))
    m = m[m.paser_1.notna() & m.paser_2.notna()]
    d = m.paser_2 - m.paser_1
    p1, p2 = m.paser_1.astype(int).to_numpy(), m.paser_2.astype(int).to_numpy()
    cats = np.arange(1, 11)
    O = np.array([[np.sum((p1 == i) & (p2 == j)) for j in cats] for i in cats], float)
    W = (cats[:, None] - cats[None, :]) ** 2
    E = np.outer(O.sum(1), O.sum(0)) / O.sum()
    kappa = 1 - (W * O).sum() / (W * E).sum()
    out = {"n": int(len(m)), "exact": float((d == 0).mean()), "within_1": float((d.abs() <= 1).mean()),
           "mean_diff": float(d.mean()), "kappa_quadratic": float(kappa)}
    for col in ("T", "A"):
        out[f"agree_{col}"] = float(((m[f"{col}_1"].fillna(0) > 0) == (m[f"{col}_2"].fillna(0) > 0)).mean())
    return out, m


def run(road, out, county, fr, run_dir, web, traj_csv, track, surface, cross, captured_on=None, threshold=250.0, profiles=None):
    from . import point_profile as pp
    vis = load_visual(road.id)
    recs = photo_records(road.id, vis) + spot_records(road.id, vis, load_pass2(road.id))
    prof = pd.read_csv(Path(run_dir) / "surface_profile_1ft.csv")
    centre = painted_centre(fr, len(prof))     # not the run's photo-mask centre, which jumps 4-5 ft in places
    meas = (prof.edge_source == "measured").to_numpy()
    edges = {"L": np.where(meas, prof.pave_L_ft, np.nan), "R": np.where(meas, prof.pave_R_ft, np.nan)}
    o = profiles if profiles is not None else pp.build_profiles(web, traj_csv, track, centre)
    a, b = paved_chain(fr, surface)
    bdf, share = pp.bumps(o, a, b, threshold)
    recs += bump_records(road.id, fr, bdf, web, centre, edges, cross, threshold)
    from . import lane_surface as ls
    Z, st, offs = ls.grid(web, fr, centre)
    lrecs, lval, _ = ls.check(road.id, Z, st, offs, surface_range(surface), [c["station_ft"] for c in cross or []])
    recs += lrecs
    ag, _ = blind_agreement(road.id)
    rdd = rdd_scores(road.id, vis)
    val = [{"metric": "presence agreement, blind repeat (transverse cracks)", "value": round(ag["agree_T"], 2),
            "reference": f"the same rater on {ag['n']} stops shown again shuffled under new codes", "scope": "transverse"},
           {"metric": "presence agreement, blind repeat (alligator)", "value": round(ag["agree_A"], 2),
            "reference": f"the same rater on {ag['n']} stops shown again shuffled under new codes", "scope": "alligator"}]
    for cls, s in rdd.items():
        if s["detector"]:
            val.append({"metric": "RDD2022 detector precision vs the visual rating", "value": round(s["precision"], 2),
                        "reference": f"stop-level, {s['eye']} stops with this distress by eye; detector recall {s['recall']:.2f}", "scope": cls})
    val += lval
    prov = provenance("model", str(REVIEWS / road.id), method="photo stops rated by eye for cracks, patches and potholes, "
                      "the patches and potholes re-rated by a second, stricter pass (visual_pass2) and kept as unconfirmed dark spots; "
                      "depressions and swells over the whole lane from the LiDAR point tiles (lane_surface.py); "
                      "localized roughness from the LiDAR point tiles (25-ft noise-removed IRI over "
                      f"{threshold:.0f} in/mi)", model=RATER, captured_on=captured_on)
    path = write_dataset(out, county, road.id, "distresses", prov, recs, validation=val)
    return path, recs, bdf, share, ag, rdd


def surface_range(surface):
    """Station range of the asphalt (road.json `surface`)."""
    st = [x for x in (surface or []) if x["type"] == "asphalt"]
    return (st[0]["from_ft"], st[-1]["to_ft"]) if st else (0.0, 1e9)


def paved_chain(fr, surface):
    """Chain range of the asphalt (road.json `surface`), found through the road's stations."""
    st = [x for x in (surface or []) if x["type"] == "asphalt"]
    a_st, b_st = (st[0]["from_ft"], st[-1]["to_ft"]) if st else (0.0, 1e9)
    ch = np.arange(0, len(fr.P), 5.0)
    sts = np.array([fr.ref(c)["station_ft"] for c in ch])
    return float(ch[min(np.searchsorted(sts, a_st), len(ch) - 1)]), float(ch[max(np.searchsorted(sts, b_st) - 1, 0)])


def painted_centre(fr, n):
    """Offset of the road's painted centre line from the drive path (ft, + = right), per 1-ft chain row."""
    ch = np.arange(0, n, 2.0)
    return np.interp(np.arange(n), ch, [-fr.ref(min(c, len(fr.P) - 1)).get("offset_ft", 0.0) for c in ch])
