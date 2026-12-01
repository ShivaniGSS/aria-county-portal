"""Adapter: PASER condition rating per 0.1-mi segment -> ratings.json.

Why PASER and not PCI: PCI (ASTM D6433) needs every distress measured by severity and extent (crack widths, areas in
sq ft) in inspected sample units. From photos taken 24-78 ft ahead of a moving van, crack width and alligator area
cannot be measured, so PCI deducts would be guesses. PASER (Wisconsin TIC, Asphalt PASER Manual 2002) was designed for
a visual windshield rating: it rates the dominant distress pattern, which the photos show well.

Method: each asphalt photo stop's forward window (24-78 ft ahead; the stops tile the road) was rated 1-10 by eye with
the PASER asphalt table (pavement_reviews/<road>/visual_pass1.csv). A segment takes the median of its judged stops,
rounded down; if a quarter or more of its stops show interconnected (alligator) cracking, PASER's "longitudinal cracking
in the wheel path / beginning alligator" ceiling of 4 applies. Segments are the portal's 0.1-mi IRI segments, so
the IRI sits beside each rating as evidence. Ratings are kept in PASER only; nothing is converted to PCI or CRS.
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

from ..store import provenance, write_dataset
from .distresses import AHEAD, RATER, REVIEWS, blind_agreement, load_visual, spot_check

ALLI_SHARE = 0.25
CATEGORY = {10: "good", 9: "good", 8: "good", 7: "good", 6: "good", 5: "fair", 4: "fair", 3: "poor", 2: "very poor", 1: "failed"}
PASER_WORD = {10: "excellent", 9: "excellent", 8: "very good", 7: "good", 6: "good", 5: "fair", 4: "fair", 3: "poor", 2: "very poor", 1: "failed"}


def segment_rating(stops):
    j = stops[stops.paser.notna()]
    if len(j) < 3:
        return None, "fewer than 3 judged photo stops (tree shadow or no photos)"
    med = float(np.median(j.paser))
    v = int(np.floor(med))
    alli = float((j.A.fillna(0) > 0).mean())
    why = f"median of {len(j)} photo stops {med:g}"
    if alli >= ALLI_SHARE and v > 4:
        v, why = 4, why + f"; interconnected cracking at {alli:.0%} of stops caps it at 4"
    return v, why


def segments(rough_doc, surface):
    asphalt = [s for s in surface if s["type"] == "asphalt"]
    a0, a1 = asphalt[0]["from_ft"], asphalt[-1]["to_ft"]
    segs = {}
    for r in rough_doc["records"]:
        if r["base_length_ft"] != 528:
            continue
        s, e = r["ref"]["station_ft"], r["ref"]["station_end_ft"]
        if min(e, a1) - max(s, a0) < 0.75 * (e - s):
            continue
        lanes = segs.setdefault((s, e), {})        # every 0.1-mi segment, even where no lane mean could be measured
        if r["wheel_path"] == "mean":
            lanes[r["lane"]] = r
    return segs


def _iri_text(lanes):
    parts = []
    for ln in "LR":
        r = lanes.get(ln)
        if r is None:
            continue
        v = r["iri_corrected_in_mi"]["value"]
        parts.append(f"lane {ln} {v:.0f}" if v is not None else f"lane {ln} withheld")
    return ", ".join(parts)


def records(road_id, vis, segs):
    vis = vis.assign(mid=vis.station_ft + sum(AHEAD) / 2)
    out, lid = [], spot_check(road_id)
    for (s, e), lanes in sorted(segs.items()):
        st = vis[(vis.mid >= s) & (vis.mid < e)]
        v, why = segment_rating(st)
        j = st[st.paser.notna()]
        bd = {"photo_stops": list(st.stop), "judged": int(len(j)),
              "stop_ratings": [int(x) for x in j.paser],
              "transverse_cracks": int(j["T"].fillna(0).sum()),
              "stops_with_wheel_path_longitudinal": int(j.L.fillna("").str.contains("w").sum()),
              "stops_with_centre_joint_crack": int(j.L.fillna("").str.contains("c").sum()),
              "stops_with_alligator": int((j.A.fillna(0) > 0).sum()),
              # dark spots the LiDAR shows as a different surface (spot_lidar_check.csv); no open pothole was found
              "patches": int(sum(lid.get(x, ("",))[0] in ("darker_area", "small_mark") for x in j.stop)), "potholes": 0,
              "iri_lane_mri_corrected_in_mi": {ln: r["iri_corrected_in_mi"]["value"] for ln, r in lanes.items()},
              "how": why, "word": PASER_WORD.get(v) if v else None}
        flags = ["ai-visual-rating"]
        if v is None:
            flags.append("not-rated")
        rec = {"id": f"{road_id}:paser:{int(s)}", "ref": {"road_id": road_id, "station_ft": s, "station_end_ft": e, "lane": "both"},
               "system": "PASER", "value": v, "breakdown": bd,
               "quality": {"review": "unreviewed", "flags": flags,
                           "note": (f"{why}; IRI (noise removed) {_iri_text(lanes)} in/mi" if lanes else
                                    f"{why}; no lane IRI here (gap in the LiDAR profile)") if v else why}}
        if v:
            rec["category"] = CATEGORY[v]
        out.append(rec)
    return out


def blind_segment_change(road_id, vis, segs):
    """Segments whose rating changes when the blind second ratings replace the first ones."""
    ag, m = blind_agreement(road_id)
    v2 = vis.copy()
    rep = dict(zip(m.stop, m.paser_2))
    v2["paser"] = [rep.get(s, p) for s, p in zip(v2.stop, v2.paser)]
    r1, r2 = records(road_id, vis, segs), records(road_id, v2, segs)
    touched = [a for a, b in zip(r1, r2) if set(a["breakdown"]["photo_stops"]) & set(rep)]
    changed = [(a["ref"]["station_ft"], a["value"], b["value"]) for a, b in zip(r1, r2) if a["value"] != b["value"]]
    return ag, len(touched), changed


def caledonia_check():
    c = pd.read_csv(REVIEWS / "beaverton-rd" / "caledonia_sample.csv")
    return {"n": int(len(c)), "median": float(c.paser.median()), "mean": float(c.paser.mean()),
            "idot_crs": 7.2, "idot_crs_year": 2015, "idot_iri": 72}


def run(road, out, county, surface, captured_on=None):
    vis = load_visual(road.id)
    rough = json.loads((Path(out) / county / "roads" / road.id / "roughness.json").read_text())
    segs = segments(rough, surface)
    recs = records(road.id, vis, segs)
    ag, n_touched, changed = blind_segment_change(road.id, vis, segs)
    cal = caledonia_check()
    val = [{"metric": "PASER exact agreement, blind repeat", "value": round(ag["exact"], 2), "scope": "photo stop",
            "reference": f"the same rater on {ag['n']} stratified stops shown again shuffled under new codes"},
           {"metric": "PASER within 1 point, blind repeat", "value": round(ag["within_1"], 2), "scope": "photo stop",
            "reference": f"same {ag['n']} stops"},
           {"metric": "PASER weighted kappa (quadratic), blind repeat", "value": round(ag["kappa_quadratic"], 2), "scope": "photo stop",
            "reference": f"same {ag['n']} stops"},
           {"metric": "segments changed by the blind ratings", "value": len(changed), "scope": "0.1-mi segment",
            "reference": f"{n_touched} segments hold a re-rated stop; their value recomputed with the second ratings"},
           {"metric": "PASER median, Caledonia Rd sample", "value": cal["median"], "scope": "IDOT route 5030",
            "reference": f"{cal['n']} photo stops (2023) rated the same way; IDOT CRS {cal['idot_crs']} in {cal['idot_crs_year']} "
                         "(a different scale and eight years earlier: a consistency check, not a calibration)"}]
    prov = provenance("model", str(REVIEWS / road.id), method="Asphalt PASER (Wisconsin TIC 2002) from the photo stops rated by eye; "
                      "segment = median of its stops, alligator cap 4", model=RATER, captured_on=captured_on)
    path = write_dataset(out, county, road.id, "ratings", prov, recs, validation=val)
    return path, recs, ag, n_touched, changed, cal
