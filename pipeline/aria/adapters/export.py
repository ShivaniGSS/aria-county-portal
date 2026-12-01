"""Exports an engineer can open in ArcGIS, QGIS or Civil 3D: the published assets, markings, roughness and profile of a
road, in engineer language only (no model scores, flags, reviewer names or pipeline wording), plus a README and a zip.

Written to roads/<id>/exports/. Measurements a check has not cleared are left blank, never shown with a caveat:
dimensions outside the plausibility ranges the portal uses (app/src/data/decisions.ts RANGES), IRI under 1.5x its
noise floor or on gravel ("Not rated").
"""
import csv
import json
import math
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString, Point

# mirrors app/src/data/decisions.ts RANGES: class, dimension, low, high
RANGES = [("utility_pole", "lean_deg", 0, 8), ("utility_pole", "diameter_in", 6, 18),
          ("driveway", "throat_width_ft", 8, 60), ("driveway", "width_ft", 8, 80),
          ("turnout", "throat_width_ft", 5, 60), ("turnout", "width_ft", 5, 60), ("sign", "width_ft", 0.5, 6)]
LABEL = {"sign": "Sign", "utility_pole": "Utility pole", "light_pole": "Light pole", "mailbox": "Mailbox", "driveway": "Driveway",
         "turnout": "Turnout", "culvert": "Culvert", "guardrail": "Guardrail", "delineator": "Delineator", "tree": "Tree", "fence": "Fence", "other": "Other"}
DIMS = ["height_ft", "diameter_in", "lean_deg", "mount_height_ft", "sign_size_in", "panel_width_ft", "throat_width_ft", "width_ft", "length_ft", "offset_from_edge_ft"]
MARK_TYPE = {"centre_no_passing": "Centre line – no passing", "centre_passing": "Centre line – passing",
             "centre_one_way_passing": "Centre line – one-way passing", "centre": "Centre line – type not confirmed",
             "edge": "Edge line", "lane": "Lane line", "stop_bar": "Stop bar", "other": "Marking"}
TO_XY = Transformer.from_crs(4326, 3435, always_xy=True)
CARD = ["N", "E", "S", "W"]
WORD = {"N": "North", "E": "East", "S": "South", "W": "West"}


def sta(ft):
    r = round(ft)
    return f"{'-' if r < 0 else ''}{abs(r) // 100}+{abs(r) % 100:02d}"


ROUTES = []                                      # road.json agency segments of the road being exported


def route(st):
    """IDOT key route and its mileage at a station (mileage interpolated between IDOT's segment boundaries)"""
    for g in ROUTES:
        if g["from_ft"] <= st <= g["to_ft"]:
            t = g.get("ties") or []
            mi = float(np.interp(st, [p[0] for p in t], [p[1] for p in t])) if len(t) > 1 else None
            return g["key"], (None if mi is None else round(mi, 2))
    return "", None


def route_span(a, b):
    (ra, ma), (rb, mb) = route(a), route(b)
    return {"idot_route": ra if ra == rb else f"{ra} / {rb}", "from_idot_mile": ma, "to_idot_mile": mb}


def _load(d, name):
    p = d / f"{name}.json"
    return json.loads(p.read_text()) if p.exists() else None


def side_names(stations):
    """Lanes by direction of travel and ditches by compass side, from the road's up-station direction."""
    (_, x0, y0), (_, x1, y1) = stations[0], stations[-1]
    az = math.degrees(math.atan2((x1 - x0) * math.cos(math.radians(y0)), y1 - y0)) % 360
    card = lambda a: CARD[round((a % 360) / 90) % 4]
    return {"laneR": f"{card(az)}B", "laneL": f"{card(az + 180)}B", "ditchR": WORD[card(az + 90)], "ditchL": WORD[card(az - 90)]}


def _val(m):
    v = (m or {}).get("value")
    return v if isinstance(v, (int, float)) else None


def assets(recs, survey_date):
    rows, geoms = [], []
    for a in recs:
        if a["quality"].get("review") == "rejected" or a.get("geometry", {}).get("type") != "Point":
            continue
        lon, lat = a["geometry"]["coordinates"]
        x, y = TO_XY.transform(lon, lat)
        off = a["ref"].get("offset_ft")
        dims = {k: _val(a.get("dims", {}).get(k)) for k in DIMS}
        dims["panel_width_ft"] = dims.pop("panel_width_ft") or (dims["width_ft"] if a["class"] == "sign" else None)
        if a["class"] == "sign":
            dims["width_ft"] = None
        for cls, k, lo, hi in RANGES:
            kk = "panel_width_ft" if (cls == "sign" and k == "width_ft") else k
            if a["class"] == cls and dims.get(kk) is not None and not lo <= dims[kk] <= hi:
                dims[kk] = None                                    # withheld until checked
        label = a.get("label") if a["class"] == "other" and a.get("label") else LABEL.get(a["class"], a["class"])
        rows.append({"id": a["id"].split(":")[-1], "type": label[:1].upper() + label[1:], "mutcd_code": a.get("subclass") or "",
                     "station": sta(a["ref"]["station_ft"]), "station_ft": round(a["ref"]["station_ft"], 1),
                     **dict(zip(("idot_route", "idot_mile"), route(a["ref"]["station_ft"]))),
                     "offset_ft": None if off is None else round(off, 1), "side": "" if off is None else ("Right" if off >= 0 else "Left"),
                     "lon": round(lon, 7), "lat": round(lat, 7), "x_ft": round(x, 2), "y_ft": round(y, 2),
                     **{k: (None if v is None else round(v, 2)) for k, v in dims.items()},
                     "photos_seen_in": len({v["photo_station"] for v in a.get("seen_in", [])}), "survey_date": survey_date})
        geoms.append(Point(lon, lat))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


def markings(recs):
    rows, geoms = [], []
    for m in recs:
        if m.get("geometry", {}).get("type") != "LineString":
            continue
        a, b = m["ref"]["station_ft"], m["ref"].get("station_end_ft", m["ref"]["station_ft"])
        faded = "no-lidar-paint" in (m["quality"].get("flags") or [])
        rows.append({"id": m["id"].split(":")[-1], "type": MARK_TYPE.get(m["type"], "Marking"), "colour": (m.get("colour") or "").title(),
                     "pattern": (m.get("pattern") or "").title(), "from_station": sta(a), "to_station": sta(b),
                     "from_ft": round(a, 1), "to_ft": round(b, 1), **route_span(a, b), "length_ft": round(b - a, 1), "width_in": _val(m.get("width_in")),
                     "paint_remaining_pct": _val(m.get("paint_remaining_pct")), "condition": "Faded" if faded else "Good"})
        geoms.append(LineString(m["geometry"]["coordinates"]))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


def roughness(recs, names):
    out = []
    for r in recs:
        if r.get("wheel_path") != "mean":
            continue
        flags = r["quality"].get("flags") or []
        v = _val(r.get("iri_corrected_in_mi"))
        rated = v is not None and not any(f.startswith("unpaved") or f == "near-noise-floor" for f in flags)
        a, b = r["ref"]["station_ft"], r["ref"].get("station_end_ft", r["ref"]["station_ft"] + r["base_length_ft"])
        out.append({"segment": "100 ft" if r["base_length_ft"] == 100 else "0.1 mi", "lane": names["laneR"] if r["lane"] == "R" else names["laneL"],
                    "from_station": sta(a), "to_station": sta(b), "from_ft": round(a, 1), "to_ft": round(b, 1), **route_span(a, b),
                    "iri_in_mi": round(v) if rated else None,
                    "fhwa_band": ("Good" if v < 95 else "Fair" if v <= 170 else "Poor") if rated else "Not rated"})
    return sorted(out, key=lambda r: (r["segment"] != "100 ft", r["lane"], r["from_ft"]))


def profile(recs, sections, names):
    sec = {round(s["ref"]["station_ft"]): s for s in sections}
    keys = sorted(sec)
    near = lambda st: sec[min(keys, key=lambda k: abs(k - st))] if keys else None
    E, W = names["ditchL"], names["ditchR"]
    out = []
    for p in recs:
        s = near(p["station_ft"])
        cs, dr = (s or {}).get("cross_slope_pct") or {}, (s or {}).get("edge_dropoff_in") or {}
        ok = s is not None and abs(s["ref"]["station_ft"] - p["station_ft"]) <= 13
        out.append({"station": sta(p["station_ft"]), "station_ft": p["station_ft"],
                    **dict(zip(("idot_route", "idot_mile"), route(p["station_ft"]))), "crown_elev_ft": p.get("crown_z_ft"), "grade_pct": p.get("grade_pct"),
                    f"{E.lower()}_ditch_offset_ft": p.get("ditch_left_offset_ft"), f"{E.lower()}_ditch_elev_ft": p.get("ditch_left_z_ft"),
                    f"{W.lower()}_ditch_offset_ft": p.get("ditch_right_offset_ft"), f"{W.lower()}_ditch_elev_ft": p.get("ditch_right_z_ft"),
                    "cross_slope_left_pct": _val(cs.get("L")) if ok else None, "cross_slope_right_pct": _val(cs.get("R")) if ok else None,
                    "edge_dropoff_left_in": _val(dr.get("L")) if ok else None, "edge_dropoff_right_in": _val(dr.get("R")) if ok else None})
    return out


SIDE = {"L": "Left", "R": "Right", "C": "Centre"}
SEV = {"L": "Low", "M": "Medium", "H": "High"}
def _spot(r):
    """dark spots from the photos, as the portal names them after the LiDAR check (patch / small patch / stain)"""
    fl = r["quality"].get("flags", [])
    if "unconfirmed-patch-or-stain" not in fl:
        return None
    return ("Patch" if "patch-seen-in-lidar" in fl else "Small patch or filled hole" if "small-patch-seen-in-lidar" in fl
            else "Stain or shadow (not a patch)" if "not-in-lidar" in fl else "Patch or stain (unchecked)")


DISTRESS = {"longitudinal": "Longitudinal crack", "transverse": "Transverse crack", "alligator": "Alligator cracking", "patching": "Patch",
            "edge": "Edge crack", "pothole": "Pothole", "other": "Localized roughness (bump or dip)"}
CHECK = {"ssd_short": "Stopping sight distance", "intersection": "Intersection sight distance", "overhead": "Overhead clearance",
         "sign_offset": "Sign offset from the travelled way", "passing_zone": "Passing zone sight distance"}
RESULT = {"short": "Under the standard", "meets": "Meets", "not-checked": "Not checked", "info": "Information", "disagrees": "Paint and sight disagree"}
SEVERITY = {"K": "Fatal", "A": "Serious injury", "B": "Minor injury", "C": "Possible injury", "O": "Property damage only"}
ON_ROAD = {"this_road": "This road", "unknown": "Undecided: this road or the cross street", "cross_street": "Cross street"}


def centre_line(stations):
    """station -> (lon, lat) on the centre line, and a LineString between two stations, from road.json's station table"""
    st = np.array([p[0] for p in stations]); lon = np.array([p[1] for p in stations]); lat = np.array([p[2] for p in stations])
    at = lambda s: (float(np.interp(s, st, lon)), float(np.interp(s, st, lat)))

    def line(a, b):
        inner = [(float(lo), float(la)) for s, lo, la in zip(st, lon, lat) if a < s < b]
        return LineString([at(a), *inner, at(b)])
    return at, line


def _span_geom(at, line, a, b):
    return line(a, b) if b is not None and b - a > 1 else Point(at(a))


def _span(a, b):
    b = a if b is None else b
    return {"from_station": sta(a), "to_station": sta(b), "from_ft": round(a, 1), "to_ft": round(b, 1), **route_span(a, b)}


def distresses(recs, model, at, line):
    rows, geoms = [], []
    for r in recs:
        q, fl = r.get("quantity") or {}, (r.get("quality") or {}).get("flags") or []
        a, b = r["ref"]["station_ft"], r["ref"].get("station_end_ft")
        lidar = q.get("unit") == "in/mi"
        rows.append({"id": r["id"].split(":", 1)[-1], "distress": _spot(r) or DISTRESS.get(r["type"], r["type"].title()),
                     "severity": "Not measured" if "severity-not-measured" in fl else SEV.get(r.get("severity"), ""),
                     **_span(a, b), "lane": {"both": "Both lanes", "L": "Left lane", "R": "Right lane"}.get(r["ref"].get("lane"), r["ref"].get("lane") or ""),
                     "quantity": _val(q), "unit": q.get("unit", ""), "seen_in": r.get("sample_unit", ""),
                     "method": q.get("method", ""),
                     "rated_by": "LiDAR surface profile" if lidar else f"{model}; not field-checked",
                     "review": (r.get("quality") or {}).get("review", "")})
        geoms.append(_span_geom(at, line, a, b))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


def ratings(recs, method, model, names, at, line):
    rows, geoms = [], []
    for r in recs:
        a, b = r["ref"]["station_ft"], r["ref"].get("station_end_ft")
        bd = r.get("breakdown") or {}
        iri = bd.get("iri_lane_mri_corrected_in_mi") or {}
        rows.append({"id": r["id"].split(":")[-1], **_span(a, b), "paser": r.get("value"), "condition": (r.get("category") or "").title(),
                     "photo_stops_rated": bd.get("judged"), "how_rated": bd.get("how", ""),
                     f"iri_{names['laneL'].lower()}_in_mi": iri.get("L"), f"iri_{names['laneR'].lower()}_in_mi": iri.get("R"),
                     "standard": "Asphalt PASER, Wisconsin Transportation Information Center (2002)", "method": method,
                     "rated_by": f"{model}; not field-checked", "review": (r.get("quality") or {}).get("review", "")})
        geoms.append(_span_geom(at, line, a, b))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


# the measure each sight check is judged on, and the required value it is judged against
SIGHT_MEASURE = {"ssd_short": ("available_ft", "ssd_setting"), "intersection": ("available_ft", "isd_setting"),
                 "overhead": ("clearance_ft", "clearance_ft"), "sign_offset": ("offset_from_travelled_way_ft", "offset_guidance_ft"),
                 "passing_zone": ("psd_min_ft", "psd_setting")}


def sight(recs, at, line):
    rows, geoms = [], []
    for r in recs:
        if r["kind"] not in CHECK:
            continue                                   # the continuous series are in the portal, not a findings table
        mk, rk = SIGHT_MEASURE[r["kind"]]
        m = (r.get("measures") or {}).get(mk) or {}
        if r["kind"] == "intersection" and not m:
            m = (r.get("measures") or {}).get("covered_reach_ft") or {}
        a, b = r["ref"]["station_ft"], r["ref"].get("station_end_ft")
        off = r["ref"].get("offset_ft")
        bl = r.get("blocker") or {}
        rows.append({"id": r["id"].split(":")[-1], "check": CHECK[r["kind"]], "result": RESULT.get(r["verdict"], r["verdict"]),
                     **_span(a, b), "offset_ft": None if off is None else round(off, 1), "side": SIDE.get(r["ref"].get("side"), ""),
                     "direction": {"both": "Both"}.get(r.get("direction"), r.get("direction") or ""), "speed_mph": r.get("speed_mph"),
                     "measured": _val(m), "measured_unit": m.get("unit", ""), "required": (r.get("required") or {}).get(rk),
                     "required_minimum": (r.get("required") or {}).get("offset_minimum_ft"),
                     "blocked_by": bl.get("what", ""), "blocked_at_station": sta(bl["ref"]["station_ft"]) if bl.get("ref") else "",
                     "setting": r.get("setting", ""), "standard": r.get("standard", ""), "method": m.get("method", ""), "finding": r.get("finding", "")})
        geoms.append(_span_geom(at, line, a, b))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


def crashes(recs):
    rows, geoms = [], []
    for c in recs:
        cd, rep = c.get("conditions") or {}, c.get("reported") or {}
        pos = ((c.get("quality") or {}).get("position") or {}).get("value")
        rows.append({"idot_crash_id": c.get("source_id", ""), "date": c["date"], "severity": c.get("severity", ""),
                     "severity_words": SEVERITY.get(c.get("severity"), ""), "crash_type": c.get("type", ""),
                     "station": sta(c["ref"]["station_ft"]), "station_ft": round(c["ref"]["station_ft"], 1),
                     "offset_ft": None if c["ref"].get("offset_ft") is None else round(c["ref"]["offset_ft"], 1),
                     "at": c.get("at", ""), "on_this_road": ON_ROAD.get(c.get("assigned_to"), c.get("assigned_to") or ""),
                     "road": c.get("street", ""), "why": c.get("basis", ""), "located_by": (c.get("located_by") or "").replace("_", " "),
                     "position_within_ft": pos, "surface": cd.get("surface", ""), "light": cd.get("light", ""), "weather": cd.get("weather", ""),
                     "intersection_related": "Yes" if c.get("intersection_related") else "No",
                     "idot_route": rep.get("route", ""), "idot_mile": rep.get("mile"), "source": "IDOT statewide crash layers (public)"})
        geoms.append(Point(*c["geometry"]["coordinates"][:2]))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


DRAIN = {"ditch_reach": "Ditch reach", "low_point": "Ditch low point", "flow_path": "Flow path (from a low point)"}


def drainage(recs, names, at):
    rows, geoms = [], []
    for r in recs:
        a, b = r["ref"]["station_ft"], r["ref"].get("station_end_ft")
        g, d = r.get("grade_pct") or {}, r.get("depth_ft") or {}
        s = r["ref"].get("side")
        rows.append({"id": r["id"].split(":")[-1], "feature": DRAIN.get(r["kind"], r["kind"]), **_span(a, b),
                     "side": {"L": f"Left ({names['ditchL']})", "R": f"Right ({names['ditchR']})"}.get(s, ""),
                     "offset_ft": None if r["ref"].get("offset_ft") is None else round(r["ref"]["offset_ft"], 1),
                     "ditch_grade_pct": _val(g), "flows": (r.get("flow_direction") or "").replace("-", " "), "low_point_depth_ft": _val(d),
                     "flow_ends": r.get("flow_end", ""), "source": {"lidar": "survey LiDAR", "usgs-3dep-1m": "USGS 3DEP 1-m DEM"}.get(r.get("source"), r.get("source") or ""),
                     "method": g.get("method") or d.get("method") or "traced down the USGS 3DEP 1-m DEM from the low point (culverts are not in the DEM)",
                     "review": (r.get("quality") or {}).get("review", "")})
        geom = r.get("geometry")
        geoms.append(LineString(geom["coordinates"]) if geom and geom["type"] == "LineString" else
                     Point(*geom["coordinates"][:2]) if geom and geom["type"] == "Point" else Point(at(a)))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


def terrain(recs):
    rows = [{"elevation_ft": r["z_ft"], "index_contour": "Yes" if r.get("index") else "No", "source": "USGS 3DEP 1-m DEM (bare earth, NAVD88)"}
            for r in recs if (r.get("geometry") or {}).get("type") == "LineString"]
    geoms = [LineString(r["geometry"]["coordinates"]) for r in recs if (r.get("geometry") or {}).get("type") == "LineString"]
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=4326)


def sections(recs, names, cz_guide):
    out = []
    for s in recs:
        fl = (s.get("quality") or {}).get("flags") or []
        gravel = any(f.startswith("unpaved") for f in fl)
        edge = "assumed (no edge found)" if "edges-assumed" in fl else "photo pavement edge (no edge line)" if "edge-no-paint" in fl else "edge-line paint + 0.45 ft"
        row = {"station": sta(s["ref"]["station_ft"]), "station_ft": round(s["ref"]["station_ft"], 1),
               **dict(zip(("idot_route", "idot_mile"), route(s["ref"]["station_ft"]))),
               "surface": "Gravel" if gravel else "Paved", "pavement_edge_from": edge}
        for k, nm in (("L", f"left_{names['ditchL'].lower()}"), ("R", f"right_{names['ditchR'].lower()}")):
            g = lambda f: (s.get(f) or {}).get(k)
            dr = g("edge_dropoff_in") or {}
            cz = g("clear_zone_ft") or {}
            row.update({f"{nm}_pavement_edge_offset_ft": g("pavement_edge_ft"), f"{nm}_cross_slope_pct": _val(g("cross_slope_pct")),
                        f"{nm}_edge_dropoff_in": _val(dr), f"{nm}_edge_dropoff_within_in": (dr.get("uncertainty") or {}).get("value"),
                        f"{nm}_ground_fall_past_edge_pct": _val(g("edge_fall_pct")), f"{nm}_ditch_offset_ft": g("ditch_offset_ft"),
                        f"{nm}_ditch_depth_ft": _val(g("ditch_depth_ft")), f"{nm}_foreslope_1v_to_h": _val(g("foreslope_ratio")),
                        f"{nm}_backslope_1v_to_h": _val(g("backslope_ratio")), f"{nm}_backslope_height_ft": _val(g("backslope_height_ft")),
                        f"{nm}_recoverable_width_ft": _val(g("recoverable_width_ft")),
                        f"{nm}_clear_zone_ft": f"{cz['from_ft']}-{cz['to_ft']}" if cz.get("from_ft") is not None else "",
                        # every ditch ends the recoverable width (gentle ditches not counted through: the cautious reading)
                        f"{nm}_clear_zone_result": {"short": "Under the clear zone", "meets": "Meets", "within-range": "Within the range",
                                                    "non-recoverable-slope": "Foreslope not recoverable", "critical-slope": "Critical foreslope"}.get(cz.get("status"), cz.get("status") or ""),
                        f"{nm}_clear_zone_limited_by": cz.get("limit", ""),
                        f"{nm}_fixed_objects": "; ".join(f"{o.get('type', 'object')} at {sta(o['station_ft'])}, {o.get('from_traveled_way_ft')} ft from the travelled way"
                                                         for o in (s.get("fixed_objects") or {}).get(k) or [])})
        row.update({"method": "LiDAR ground cross-section every 25 ft", "clear_zone_standard": cz_guide})
        out.append(row)
    return out


def _csv(path, rows):
    if not rows:
        path.write_text("")
        return
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows([{k: ("" if v is None or (isinstance(v, float) and math.isnan(v)) else v) for k, v in r.items()} for r in rows])


MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def survey_words(date):
    """'2023-03' -> 'March 2023'; '2023-03-14' -> '14 March 2023'."""
    p = date.split("-")
    if len(p) == 2:
        return f"{MONTHS[int(p[1]) - 1]} {p[0]}"
    if len(p) == 3:
        return f"{int(p[2])} {MONTHS[int(p[1]) - 1]} {p[0]}"
    return date


def captured_on(d):
    """The survey date the road's LiDAR and photo datasets carry (the most common one), or ''."""
    seen = {}
    for f in d.glob("*.json"):
        v = (json.loads(f.read_text()).get("provenance") or {}).get("captured_on")
        if v:
            seen[v] = seen.get(v, 0) + 1
    return max(seen, key=seen.get) if seen else ""


def run(out, county, road_id, survey_date=""):
    d = Path(out) / county / "roads" / road_id
    ex = d / "exports"
    ex.mkdir(parents=True, exist_ok=True)
    survey_date = survey_date or captured_on(d)
    road = _load(d, "road")["records"][0]
    names = side_names(road["stations"])
    ROUTES[:] = road.get("agency_segments") or []
    files = []
    a = assets(_load(d, "assets")["records"], survey_date)
    _csv(ex / "assets.csv", a.drop(columns="geometry").to_dict("records"))
    a.to_file(ex / "assets.geojson", driver="GeoJSON")
    a.to_crs(3435).to_file(ex / "assets.gpkg", layer="assets", driver="GPKG")
    files += ["assets.csv", "assets.geojson", "assets.gpkg"]
    mk = _load(d, "markings")
    if mk:
        m = markings(mk["records"])
        m.to_file(ex / "markings.geojson", driver="GeoJSON")
        m.to_crs(3435).to_file(ex / "markings.gpkg", layer="markings", driver="GPKG")
        files += ["markings.geojson", "markings.gpkg"]
    rg = _load(d, "roughness")
    if rg:
        _csv(ex / "roughness.csv", roughness(rg["records"], names))
        files.append("roughness.csv")
    pf, sc = _load(d, "profile"), _load(d, "sections")
    if pf:
        _csv(ex / "profile.csv", profile(pf["records"], sc["records"] if sc else [], names))
        files.append("profile.csv")
    at, line = centre_line(road["stations"])
    extra = []                                    # README sections for the datasets below, in order

    def both(name, gdf):
        _csv(ex / f"{name}.csv", gdf.drop(columns="geometry").to_dict("records"))
        if (ex / f"{name}.geojson").exists():
            (ex / f"{name}.geojson").unlink()
        gdf.to_file(ex / f"{name}.geojson", driver="GeoJSON")
        files.extend([f"{name}.csv", f"{name}.geojson"])

    model = lambda ds: ((ds.get("provenance") or {}).get("model") or {}).get("name", "an AI model")
    ds = _load(d, "distresses")
    if ds:
        both("distresses", distresses(ds["records"], model(ds), at, line))
        extra.append(("distresses.csv / distresses.geojson",
                      "One row per pavement distress seen in a survey photo window, or per spot of localized roughness: distress, severity (Low, Medium, High, or Not measured), stations and IDOT route mile, lane, quantity and unit, the photo it was seen in, and how it was rated.",
                      f"cracks, patches and potholes: {model(ds)}, not field-checked; localized roughness is a 25-ft IRI over 250 in/mi from the LiDAR surface profile."))
    rt = _load(d, "ratings")
    if rt:
        both("ratings", ratings(rt["records"], (rt.get("provenance") or {}).get("method", ""), model(rt), names, at, line))
        v = {x["metric"]: x["value"] for x in rt.get("validation") or []}
        rep = v.get("PASER within 1 point, blind repeat")
        extra.append(("ratings.csv / ratings.geojson",
                      "Asphalt PASER rating (1 to 10, Wisconsin Transportation Information Center 2002) for each 0.1-mile segment: the median of its photo stops, with the number of stops rated, how the value was reached and the lane IRI where it is reliable.",
                      f"{model(rt)}, not field-checked." + (f" Rated again blind by the same rater, {rep:.0%} of photo stops came within 1 point." if rep is not None else "")))
    sg = _load(d, "sight")
    if sg:
        both("sight", sight(sg["records"], at, line))
        extra.append(("sight.csv / sight.geojson",
                      "Every sight and clearance check: stopping sight distance, intersection sight distance, overhead clearance, sign offset from the travelled way and passing-zone sight distance. Each row gives the result, stations and IDOT route mile, direction, the measured value and the required value, what blocks the view, the standard and edition, and the method. Lines and points are on the centre line at the row's stations.",
                      "3D sight lines over the leaf-off survey LiDAR (March 2023); in leaf, vegetation may block more. The sight-line code matches the AASHTO crest-curve formula within 2% + 3 ft on synthetic crests."))
    cr = _load(d, "crashes")
    if cr:
        both("crashes", crashes(cr["records"]))
        yrs = (cr.get("coverage") or {}).get("years") or []
        span = f"{yrs[0]} to {yrs[-1]}" if yrs else ""
        extra.append(("crashes.csv / crashes.geojson",
                      f"Police-reported crashes within 250 ft of the road, {span}, from IDOT's public statewide crash layers: IDOT crash ID, date, severity (KABCO), crash type, station, the intersection, whether the crash was on this road, on the cross street, or undecided (the public record does not say which road), why, surface, light and weather.",
                      "positions placed by IDOT route and mile are good to about 26 ft along the road; reported coordinates are often the reference intersection, not the crash spot. Only crashes over Illinois' reporting threshold are included. Exact locations can be requested from IDOT's Crash Information Section."))
    dn = _load(d, "drainage")
    if dn:
        both("drainage", drainage(dn["records"], names, at))
        extra.append(("drainage.csv / drainage.geojson",
                      f"Ditch reaches with their grade and flow direction, ditch low points with their depth (where water collects unless a pipe takes it), and flow paths traced from each low point, for the {names['ditchL']} and {names['ditchR']} ditches.",
                      "ditch bottoms from the survey LiDAR every 25 ft, each checked against the USGS 3DEP 1-m DEM on the same line; flow paths are traced on the DEM, which does not see culverts. Not field-checked."))
    tr = _load(d, "terrain")
    if tr:
        g = terrain(tr["records"])
        if (ex / "terrain_contours.geojson").exists():
            (ex / "terrain_contours.geojson").unlink()
        g.to_file(ex / "terrain_contours.geojson", driver="GeoJSON")
        files.append("terrain_contours.geojson")
        extra.append(("terrain_contours.geojson",
                      f"1-ft contours of the wider terrain from {tr.get('corridor_ft', [60, 500])[0]:.0f} to {tr.get('corridor_ft', [60, 500])[1]:.0f} ft either side of the road, with index contours every {tr.get('index_every_ft', 5)} ft.",
                      "USGS 3DEP 1-m bare-earth DEM, NAVD88, smoothed 1 m before contouring; this is not the survey LiDAR."))
    if sc:
        _csv(ex / "sections.csv", sections(sc["records"], names, (sc.get("clear_zone_basis") or {}).get("guide", "")))
        files.append("sections.csv")
        extra.append(("sections.csv",
                      f"Every 25 ft, for each side ({names['ditchL']} = left, {names['ditchR']} = right looking up-station): pavement edge offset, cross slope, edge drop-off with its largest likely error, ground fall past the edge, ditch offset and depth, foreslope and backslope (1V:nH), recoverable width, the clear zone and whether it is met (every ditch ends the recoverable width; a gentle ditch a car could cross is not counted through), and the fixed objects inside it.",
                      f"LiDAR ground cross-sections. Edge drop-off is measured where the edge line marks the pavement edge (paint + 0.45 ft, checked in photos: median error 0.17 ft); the pavement_edge_from column says where it was not. Clear zone from {(sc.get('clear_zone_basis') or {}).get('guide', 'the Roadside Design Guide')} at 55 mph. Not field-checked."))
    origin = road.get("station_origin", "the start of the survey").split(" (")[0]
    when = survey_words(survey_date) if survey_date else "not supplied with the survey data"
    tied = bool(pf and pf.get("vertical_datum"))
    if tied:
        from ..datum import for_road
        T = for_road(road_id)
    elev = ("elevations are NAVD88 as realised by USGS 3DEP. The survey's own heights sit below it by an amount that varies "
            f"along the road; the survey provider confirmed a 3.21 to 3.41 ft vertical error. Each elevation has had the "
            f"difference at its own station added: +{T.meta['tie_min_ft']:.2f} to +{T.meta['tie_max_ft']:.2f} ft, a quarter-mile running median of "
            f"the difference from the USGS 3DEP 1-m elevation model at {T.meta['points']} points. Checked on stretches left out of that "
            f"median, the result is within {T.validation[1]['value']:.2f} ft of 3DEP (median)."
            if tied else
            "elevations are on the survey's own vertical datum, which is 3.2 ft below NAVD88 as measured against USGS 3DEP; add 3.2 ft for NAVD88.")
    readme = f"""{road.get('name', road_id)}, {county}: survey data exports

Stations are in feet along the road's painted centre line; 0+00 is at the {origin}, increasing {names['laneR'][0]}{'outh' if names['laneR'][0] == 'S' else 'orth' if names['laneR'][0] == 'N' else 'ast' if names['laneR'][0] == 'E' else 'est'}ward. Offsets are feet from the centre line, positive to the right looking up-station. Coordinates are given as WGS84 longitude/latitude and as Illinois State Plane East, NAD83, US survey feet (EPSG:3435); the GeoPackages are in EPSG:3435. Survey date: {when}.

IDOT route and mileage: the idot_route columns give IDOT's key route (e.g. 5-0009 = county highway 9, 7-0086 = township road 86) and the idot_mile columns the mileage along it, from IDOT's roadway inventory. IDOT gives mileage at its segment ends to 0.01 mi; between them it is interpolated along our measured centre line, which agrees with IDOT's segment lengths to within 1%.

assets.csv / assets.geojson / assets.gpkg
One row per roadside asset: type, MUTCD code for signs, station, offset and side, position, and its measured dimensions (feet unless the column says inches or degrees), with the number of survey photos it appears in. A blank dimension was not measured, or did not pass checking and is withheld.
Accuracy: positions checked against USGS 3DEP; horizontal agreement within 0.5 ft.

markings.geojson / markings.gpkg
Pavement markings as lines: type (centre line by passing-zone type, or edge line), colour, pattern, stations, length, width in inches, the share of the line's length with intact paint, and condition (Good, or Faded where the line is visible but its paint has worn away).
Accuracy: line positions agree with the survey photos to within 0.5 ft within 50 ft of the camera.

roughness.csv
International Roughness Index (IRI, in/mi) for each lane ({names['laneL']} and {names['laneR']}), per 100 ft and per 0.1 mi, with the FHWA band (Good under 95, Fair 95 to 170, Poor over 170). "Not rated" means the segment is gravel, too smooth to rate reliably from this survey, or withheld because a wheel path was not where the survey placed it (or read off the IRI scale in one path only).
Accuracy: IRI is computed with the ASTM E1926 quarter-car simulation of the measured surface profile; not yet compared with an inertial profiler on this road.

profile.csv
Every 25 ft: crown elevation, grade, the {names['ditchL']} and {names['ditchR']} ditch bottoms (offset and elevation), and the cross slope and edge drop-off of each side.
Accuracy: {elev} Relative values (grade, cross slope, drop-off, ditch depth) are unaffected.
""" + "".join(f"\n{name}\n{what}\nAccuracy: {acc}\n" for name, what, acc in extra)
    (ex / "README.txt").write_text(readme)
    files.append("README.txt")
    zp = ex / f"{road_id}_data.zip"
    with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            z.write(ex / f, f"{road_id}/{f}")
    return ex, files + [zp.name]
