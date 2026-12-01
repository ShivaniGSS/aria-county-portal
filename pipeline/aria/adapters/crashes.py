"""Police-reported crashes on the road, from IDOT's public crash layers: `aria crashes --road ID`.

Source: IDOT publishes one statewide crash layer per year on its ArcGIS Online site (services2.arcgis.com, org
aIrBD8yn1TDTEXoz): Crashes_2014_SDMExtract ... CRASHES___2025. They are free and need no account. Each crash
has a point (IDOT's TSCrashLatitude/Longitude) and coded fields; from 2025 the layer also carries the street
name and the distance from the reference point written on the report.

Privacy: only an allowlist of location-level fields is ever requested (date, severity, crash type, road
conditions, location fields). Report numbers, house numbers, agency and officer fields are never downloaded.

Placement: each crash point is projected onto our centre line (station, signed offset). Crashes farther than
KEEP_FT from it are on other roads and only counted. The rest are attributed to this road or a cross street:
  1. the street named on the report (2025 on);
  2. else IDOT's key route, when IDOT located the crash by route and mile;
  3. else the geometry: more than ON_FT off our line = on the nearer cross street; at an intersection, the
     functional class IDOT gave the crash is matched against ours and the cross street's (IDOT inventory 2017).
Points rounded to 0.0001 deg are reported coordinates; in 2025, where the report's distance is public, such
points sit at the reference intersection while the crash was up to 0.25 mi away along the named street, so
they are flagged as possibly a reference point.

Traffic (AADT) for rates: IDOT's ADT_COMP_2020Dissolved layer (the "Getting Around Illinois" counts, updated
from ADT_COMP_2024), with the 2017 roadway inventory filling stretches it does not cover.
"""
import datetime as dt
import json
import re
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, Point

from ..lrs import to_lonlat, to_spcs
from ..store import now, provenance, write_dataset

ORG = "https://services2.arcgis.com/aIrBD8yn1TDTEXoz/ArcGIS/rest/services"
LAYERS = {2014: "Crashes_2014_SDMExtract", 2015: "Crashes_2015_SDMExtract", 2016: "Crashes_2016_SDMExtract",
          2017: "Crashes_2017_SDMExtract", 2018: "Crashes_2018_SDMExtract", 2019: "Crashes2019", 2020: "Crashes_2020",
          2021: "CRASHES2021", 2022: "CRASHES_2022", 2023: "CRASHES_2023", 2024: "CRASHES__2024", 2025: "CRASHES___2025"}
AADT_LAYER = "ADT_COMP_2020Dissolved"
# location-level fields only; anything not listed is never requested
ALLOW = ["CrashID", "CountyCode", "CrashYr", "CrashYear", "CrashMonth", "CrashDay", "CrashDate", "CrashInjurySeverity",
         "TypeOfFirstCrash", "RoadSurfaceCond", "LightingCond", "WeatherCond", "IntersectionRelated", "RouteNumber",
         "Milestation", "MileStation", "RoadwayFunctionalClass", "TSCrashLatitude", "TSCrashLongitude",
         "HighwayorStreetName", "AtIntersectionWith", "NonIntersectionDistance", "NonIntersectionDirection",
         "NonIntersectionUnits"]
BOX_FT, KEEP_FT, ON_FT, INTERSECTION_FT, STEP_FT, NEAR_FT = 2000.0, 250.0, 75.0, 250.0, 25.0, 40.0
SEVERITY = {"Fatal Crash": "K", "A Injury Crash": "A", "B Injury Crash": "B", "C Injury Crash": "C", "No Injuries": "O"}
CATEGORY = {"Animal": "animal", "Fixed Object": "single_vehicle_object", "Other Object": "single_vehicle_object",
            "Overturned": "single_vehicle_object", "Other Non-Collision": "single_vehicle_object",
            "Angle": "angle_turning", "Turning": "angle_turning", "Rear End": "rear_end", "Front to Rear": "rear_end",
            "Rear to Front": "rear_end", "Rear to Rear": "rear_end", "Rear to Side": "rear_end",
            "Head On": "head_on_sideswipe", "Front to Front": "head_on_sideswipe",
            "Sideswipe Opposite Direction": "head_on_sideswipe", "Sideswipe Same Direction": "head_on_sideswipe",
            "Parked Motor Vehicle": "parked_vehicle", "Pedestrian": "pedestrian_cyclist", "Pedalcyclist": "pedestrian_cyclist"}
RAW = Path(__file__).resolve().parents[3] / "raw_data"


def _get(service, params, layer=0):
    url = f"{ORG}/{service}/FeatureServer/{layer}" + ("/query?" + urllib.parse.urlencode(params) if params else "?f=json")
    doc = json.load(urllib.request.urlopen(url, timeout=120))
    if "error" in doc:
        raise RuntimeError(f"{service}: {doc['error']}")
    return doc


def _query_all(service, params):
    out, off = [], 0
    while True:
        d = _get(service, {**params, "resultOffset": off, "f": "json"})
        out += d.get("features", [])
        if not d.get("exceededTransferLimit"):
            return out
        off = len(out)


def _box(road):
    x0, y0 = road.xy.min(0) - BOX_FT
    x1, y1 = road.xy.max(0) + BOX_FT
    (lo0, lo1), (la0, la1) = to_lonlat(np.array([x0, x1]), np.array([y0, y1]))
    return f"{lo0:.6f},{la0:.6f},{lo1:.6f},{la1:.6f}"


def fetch(road, road_name, county_code, county_name, years, cache):
    """Download the allowlisted fields of every crash in a box around the road, the county totals, the 2025 crashes
    named on this road anywhere in the county, and the road's AADT. Cached as plain JSON."""
    box = _box(road)
    doc = {"fetched_on": now(), "org": ORG, "box_ft": BOX_FT, "box": box, "years": {}, "named": {}}
    like = " OR ".join(f"{f} LIKE '%{road_name.upper()}%' OR {f} LIKE '%{road_name.title()}%'"
                       for f in ("HighwayorStreetName", "AtIntersectionWith"))
    for y in years:
        svc = LAYERS[y]
        have = {f["name"] for f in _get(svc, None)["fields"]}
        fields = ",".join(f for f in ALLOW if f in have)
        feats = _query_all(svc, {"geometry": box, "geometryType": "esriGeometryEnvelope", "inSR": 4326,
                                 "spatialRel": "esriSpatialRelIntersects", "outFields": fields, "outSR": 4326})
        cnt = lambda w: _get(svc, {"where": w, "returnCountOnly": "true", "f": "json"})["count"]
        e = {"layer": svc, "county_total": cnt(f"CountyCode={county_code}"),
             "county_unlocated": cnt(f"CountyCode={county_code} AND (TSCrashLatitude IS NULL OR TSCrashLatitude=0)"),
             "features": [{"attributes": f["attributes"], "geometry": f.get("geometry")} for f in feats]}
        doc["years"][str(y)] = e
        if "HighwayorStreetName" in have:      # street names are public from 2025: crashes coded to this road anywhere
            named = _query_all(svc, {"where": f"CountyCode={county_code} AND ({like})", "outFields": fields, "outSR": 4326})
            doc["named"][str(y)] = [{"attributes": f["attributes"], "geometry": f.get("geometry")} for f in named]
    a = _get(AADT_LAYER, {"where": f"ROAD_NAME LIKE '%{road_name.upper()}%' AND COUNTY_NAM='{county_name.upper()}'",
                          "outFields": "ROAD_NAME,INVENTORY,KEY_RT_NBR,AADT,AADT_YR", "outSR": 4326, "f": "geojson"})
    doc["aadt"] = {"layer": AADT_LAYER, "features": a.get("features", [])}
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(doc, indent=0))
    return doc


def lonlat(a, g=None):
    """The reported point. 2014-2018 layers store longitude without its sign; Illinois is west, so it is negative."""
    la, lo = a.get("TSCrashLatitude"), a.get("TSCrashLongitude")
    if la and lo:
        return -abs(float(lo)), float(la)
    if g and g.get("x") is not None:
        return float(g["x"]), float(g["y"])
    return None


def rounded_4dp(a):
    la, lo = a.get("TSCrashLatitude"), a.get("TSCrashLongitude")
    return bool(la and lo) and all(abs(v * 1e4 - round(v * 1e4)) < 1e-6 for v in (float(la), abs(float(lo))))


def crash_date(a, year):
    m, d = int(a["CrashMonth"]), int(a["CrashDay"])
    return dt.date(year, m, d).isoformat()


def reported_date(a):
    """CrashDate as the layer stores it (m/d/yyyy text or epoch ms at local midnight) -> ISO date, for checking."""
    v = a.get("CrashDate")
    if v is None:
        return None
    if isinstance(v, (int, float)):
        t = dt.datetime.fromtimestamp(v / 1000, dt.timezone.utc)
        if t.hour == 0 and t.minute == 0:          # some rows store the date at UTC midnight
            return t.date().isoformat()
        # most store local midnight: 05:00Z (CDT) or 06:00Z (CST); minus 5 h lands on the local day either way
        return (t - dt.timedelta(hours=5)).date().isoformat()
    s = str(v).split(" ")[0].split("T")[0]
    if "/" in s:
        mm, dd, yy = s.split("/")
        return dt.date(int(yy), int(mm), int(dd)).isoformat()
    return s


def _fc(s):
    s = (s or "").strip()
    if not s or "UNK" in s.upper():
        return None
    return re.sub(r"^(Rural|Urban)\s+", "", s).lower()


def _route(a):
    r = a.get("RouteNumber")
    m = a.get("Milestation", a.get("MileStation"))
    try:
        r = int(str(r).strip()) if r not in (None, "", " ") else 0
    except ValueError:
        r = 0
    return (r, round(float(m), 2)) if r and m not in (None, "") else (None, None)


def _street(a):
    s = (a.get("HighwayorStreetName") or "").strip()
    return s if s and s.upper() != "(N/A)" else None


def _from_ref(a):
    d = (a.get("NonIntersectionDistance") or "").strip()
    try:
        dist = float(d)
    except ValueError:
        return None
    if dist <= 0:
        return None
    u = {"M": "mi", "F": "ft"}.get((a.get("NonIntersectionUnits") or "").strip().upper(), (a.get("NonIntersectionUnits") or "").strip())
    return f"{dist:.2f} {u} {(a.get('NonIntersectionDirection') or '').strip()}".strip()


class Inventory:
    """IDOT 2017 roadway inventory segments (name, key route number, functional class) for naming nearby roads."""

    def __init__(self, path):
        self.segs = []
        for f in json.loads(Path(path).read_text())["features"]:
            g, p = f["geometry"], f["properties"]
            if not g:
                continue
            for c in (g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]):
                c = np.asarray(c)[:, :2]
                x, y = to_spcs(c[:, 0], c[:, 1])
                self.segs.append((p.get("ROAD_NAME", "").strip(), str(p.get("KEY_RT_NBR", "")), p.get("FC_NAME"), LineString(np.c_[x, y])))

    def nearest(self, x, y, keep=lambda n, r: True):
        pt = Point(x, y)
        best = min(((ln.distance(pt), n, r, fc) for n, r, fc, ln in self.segs if keep(n, r)), default=None)
        return best          # (distance_ft, name, route, fc)


def nice(name):
    return name.title() if name.isupper() else name


def inventory_route(inv):
    """'004  50009 000000' -> '5-0009' (key route type and number)"""
    parts = str(inv or "").split()
    return f"{parts[1][0]}-{parts[1][1:]}" if len(parts) > 1 and len(parts[1]) == 5 else None


def place(a, year, road, key, road_name, cross, inv, our_routes):
    """One crash -> record (or None when it is on another road), plus whether it was kept."""
    ll = lonlat(a)
    if ll is None:
        return None, "unlocated"
    x, y = to_spcs(*ll)
    d = road.line.distance(Point(x, y))
    if d > KEEP_FT:
        return None, "far"
    s, o = road.locate_xy(x, y)
    rn = key.upper()
    is_ours = lambda n: rn in (n or "").upper()
    other = inv.nearest(x, y, lambda n, r: not is_ours(n))
    ours = inv.nearest(x, y, lambda n, r: is_ours(n))
    route, mile = _route(a)
    street, from_ref = _street(a), _from_ref(a)
    flags, note, pos = [], None, None

    if route:
        located = "route_milestation"
        pos = {"value": 26.4, "level": "max"}       # IDOT mileage is to 0.01 mi
        flags.append("position-along-route-to-0.01-mi")
    elif rounded_4dp(a):
        located = "reported_coordinates"
        flags += ["coordinates-rounded-0.0001-deg", "may-be-reference-point"]
    else:
        located = "geocoded"
        flags.append("geocoding-method-not-published")

    near_cs = min(cross, key=lambda c: abs(c["station_ft"] - s))
    at_int = abs(near_cs["station_ft"] - s) <= INTERSECTION_FT
    if at_int:
        at = f"{near_cs['name']} intersection"
    else:
        before = max((c for c in cross if c["station_ft"] <= s), key=lambda c: c["station_ft"], default=None)
        after = min((c for c in cross if c["station_ft"] > s), key=lambda c: c["station_ft"], default=None)
        at = f"{before['name'] if before else 'start'} to {after['name'] if after else 'end'}"

    if street:
        if is_ours(street):
            assigned, on, basis = "this_road", nice(road_name), f"the report names {street}"
        else:
            assigned, on = "cross_street", street
            basis = f"the report names {street}" + (f", {from_ref} of the reference point" if from_ref else "")
            if from_ref:
                flags.append("true-position-off-this-road")
                note = (f"Placed at {'the ' + near_cs['name'] + ' intersection' if at_int else 'this road'}, but the report puts the crash {from_ref} "
                        f"along {street}; the point is the reference intersection, not the crash spot.")
    elif route:
        if route in our_routes and d <= ON_FT:
            assigned, on = "this_road", nice(road_name)
            basis = f"IDOT located it on key route {our_routes[route]} (this road) at mile {mile:.2f}"
        else:
            hit = inv.nearest(x, y, lambda n, r: r.lstrip("0") == str(route))
            on = nice(hit[1]) if hit else f"route {route}"
            assigned, basis = "cross_street", f"IDOT located it on route {route} ({on}) at mile {mile:.2f}"
    elif d > ON_FT and other and other[0] < d:
        assigned, on = "cross_street", nice(other[1])
        basis = f"the point is on {on}, {d:.0f} ft from the {road_name} centre line"
    elif at_int and other and other[0] <= ON_FT:
        # The public record does not say which of the two roads. IDOT's functional class for the crash is a clue only:
        # on 2025 crashes (street named) it picked the right road 96 times in 145 (verify/crash_check.py), too weak to decide.
        fc_crash, fc_ours, fc_other = _fc(a.get("RoadwayFunctionalClass")), _fc(ours[3] if ours else None), _fc(other[3])
        assigned, on = "unknown", f"{road_name} or {nice(other[1])}"
        basis = f"at the {near_cs['name']} intersection; the public record does not say which road"
        if fc_crash and fc_ours != fc_other and fc_crash in (fc_ours, fc_other):
            basis += (f" (IDOT's functional class for it, '{fc_crash}', is "
                      f"{nice(other[1]) if fc_crash == fc_other else road_name}'s, a clue that is right about two times in three)")
    else:
        assigned, on, basis = "this_road", nice(road_name), f"the point is {d:.0f} ft from the centre line"

    rec = {"id": f"idot-{year}-{a['CrashID']}".lower(), "ref": road.ref(s, o), "geometry": {"type": "Point", "coordinates": [round(ll[0], 7), round(ll[1], 7)]},
           "date": crash_date(a, year), "severity": SEVERITY[a["CrashInjurySeverity"]],
           "type": (a.get("TypeOfFirstCrash") or "").strip(), "category": CATEGORY.get((a.get("TypeOfFirstCrash") or "").strip(), "other"),
           "source_id": str(a["CrashID"]),
           "conditions": {k: v.strip() for k, v in (("surface", a.get("RoadSurfaceCond")), ("light", a.get("LightingCond")),
                                                     ("weather", a.get("WeatherCond"))) if v and v.strip()},
           "intersection_related": {"Y": True, "N": False}.get((a.get("IntersectionRelated") or "").strip()),
           "assigned_to": assigned, "street": on, "basis": basis, "at": at, "located_by": located,
           "reported": {k: v for k, v in (("route", str(route) if route else None), ("mile", mile), ("street", street),
                                          ("from_reference", from_ref), ("functional_class", (a.get("RoadwayFunctionalClass") or "").strip() or None)) if v is not None},
           "quality": {"review": "unreviewed", "flags": flags}}
    if pos:
        rec["quality"]["position"] = pos
    if note:
        rec["quality"]["note"] = note
    return rec, "kept"


def exposure(road, length, aadt_feats, inventory_path, key):
    """AADT by station: the current IDOT count layer where it covers the road, else the 2017 inventory."""
    grid = np.arange(0, length + STEP_FT, STEP_FT)
    cur, old = [None] * len(grid), [None] * len(grid)

    def paint(feats, tgt, val):
        for f in feats:
            g = f.get("geometry")
            if not g:
                continue
            v = val(f["properties"])
            if v is None:
                continue
            for c in (g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]):
                c = np.asarray(c)[:, :2]
                ln = LineString(np.c_[to_spcs(c[:, 0], c[:, 1])])
                for k in range(max(2, int(ln.length // 10) + 1)):
                    q = ln.interpolate(k * 10.0)
                    if road.line.distance(q) <= NEAR_FT:
                        st, _ = road.locate_xy(q.x, q.y)
                        i = int(round(st / STEP_FT))
                        if 0 <= i < len(grid):
                            tgt[i] = v

    paint(aadt_feats, cur, lambda p: (float(p["AADT"]), int(p["AADT_YR"]), inventory_route(p.get("INVENTORY")), AADT_LAYER) if p.get("AADT") else None)
    inv = json.loads(Path(inventory_path).read_text())["features"]
    inv = [f for f in inv if key.upper() in str(f["properties"].get("ROAD_NAME", "")).upper()]
    paint(inv, old, lambda p: (float(p["AADT"]), int(p["AADT_YR"]), f"{p['KEY_RT_TYP']}-{p['KEY_RT_NBR']}", "IDOT roadway inventory 2017 (D2_Roads_2017)") if p.get("AADT") and str(p.get("AADT_YR", "")).strip() else None)
    # fill single-cell gaps (sampling) inside each source, then prefer the current layer
    for arr in (cur, old):
        for i in range(1, len(arr) - 1):
            if arr[i] is None and arr[i - 1] is not None and arr[i - 1] == arr[i + 1]:
                arr[i] = arr[i - 1]
    val = [c if c is not None else o for c, o in zip(cur, old)]
    out, start = [], 0
    for i in range(1, len(grid) + 1):
        if i == len(grid) or val[i] != val[start]:
            if val[start] is not None:
                aadt, yr, rt, src = val[start]
                out.append({"from_ft": round(float(max(0.0, grid[start] - STEP_FT / 2)), 1),
                            "to_ft": round(float(min(length, grid[i - 1] + STEP_FT / 2)), 1),
                            "aadt": aadt, "aadt_year": yr, "route": rt, "source": src})
            start = i
    return out


def run(road, out, county, road_id, key, county_name, county_code=4, years=None, cache=None, refresh=False,
        inventory=None):
    """key = the road's name as IDOT spells it, without the suffix (e.g. 'Beaverton')"""
    years = sorted(years or LAYERS)
    cache = Path(cache or RAW / f"idot_crashes_{road_id.replace('-', '_')}.json")
    if refresh or not cache.exists():
        doc = fetch(road, key, county_code, county_name, years, cache)
    else:
        doc = json.loads(cache.read_text())
    rdoc = json.loads((Path(out) / county / "roads" / road_id / "road.json").read_text())["records"][0]
    length, cross, road_name = rdoc["length_ft"], rdoc.get("cross_streets", []), rdoc["name"]
    our_routes = {int(s["key"].split("-")[1]): s["key"] for s in rdoc.get("agency_segments", [])
                  if s["to_ft"] - s["from_ft"] > 500}            # skip the 120-ft tail of the next route past Hunter
    inv = Inventory(inventory or RAW / "idot_boone_roads.geojson")
    recs, by_year, notes = [], [], []
    for y in years:
        e = doc["years"][str(y)]
        kept = far = 0
        for f in e["features"]:
            r, why = place(f["attributes"], y, road, key, road_name, cross, inv, our_routes)
            if r:
                recs.append(r); kept += 1
            elif why == "far":
                far += 1
        by_year.append({"year": y, "layer": e["layer"], "county_total": e["county_total"],
                        "county_unlocated": e["county_unlocated"], "kept": kept, "nearby_other_roads": far})
    seen = {r["source_id"] for r in recs}
    for y, feats in doc.get("named", {}).items():
        for f in feats:
            a = f["attributes"]
            if str(a["CrashID"]) in seen:
                continue
            ll = lonlat(a, f.get("geometry"))
            if ll is None:
                notes.append(f"{y} crash {a['CrashID']} is coded to {road_name} but has no location")
                continue
            x, y_ = to_spcs(*ll)
            dd = road.line.distance(Point(x, y_))
            s, _ = road.locate_xy(x, y_)
            notes.append(f"{y} crash {a['CrashID']} is coded to {a.get('HighwayorStreetName')} but lies {dd:.0f} ft from our "
                         f"centre line (nearest station {s:.0f} ft); not kept")
    named_years = sorted(int(y) for y in doc.get("named", {}))
    recs.sort(key=lambda r: (r["date"], r["ref"]["station_ft"]))
    expo = exposure(road, length, doc["aadt"]["features"], RAW / f"idot_{road_id.replace('-', '_')}_lrs.geojson", key)
    cov = {"years": years, "search_ft": KEEP_FT, "by_year": by_year,
           "note": (f"Searched a box {BOX_FT:.0f} ft around the road in each yearly layer; crashes within {KEEP_FT:.0f} ft of the "
                    f"centre line are kept. Street names are public only for {', '.join(map(str, named_years)) or 'no year'}; "
                    f"those years were also searched county-wide for crashes coded to {road_name}. IDOT's reporting threshold: "
                    "any injury, or property damage over $1,500 ($500 if a driver is uninsured).")}
    prov = provenance("agency", f"{ORG} (yearly crash layers {LAYERS[years[0]]} to {LAYERS[years[-1]]}; {AADT_LAYER}); fetched {doc['fetched_on'][:10]}",
                      method="crash points projected onto the centre line; attributed by street name, IDOT key route, "
                             "or geometry and functional class; allowlisted location-level fields only",
                      crs="EPSG:4326 (reported NAD83 lat/lon)")
    path = write_dataset(out, county, road_id, "crashes", prov, recs, coverage=cov, exposure=expo)
    return recs, cov, expo, notes, path


def summary(recs, cov, expo, cross, length):
    """Plain-text analysis lines (also used by verify/crash_check.py)."""
    yrs = cov["years"]
    n_years = len(yrs)
    ours = [r for r in recs if r["assigned_to"] == "this_road"]
    lines = [f"years {yrs[0]}-{yrs[-1]} ({n_years}); kept within {cov['search_ft']:.0f} ft: {len(recs)}; "
             f"attributed to this road: {len(ours)}; to cross streets: {sum(r['assigned_to'] == 'cross_street' for r in recs)}; "
             f"undecided: {sum(r['assigned_to'] == 'unknown' for r in recs)}"]
    lines.append("by year (this road / all kept): " + ", ".join(
        f"{y} {sum(r['date'][:4] == str(y) for r in ours)}/{sum(r['date'][:4] == str(y) for r in recs)}" for y in yrs))
    sev = {k: sum(r["severity"] == k for r in ours) for k in "KABCO"}
    lines.append("severity on this road: " + ", ".join(f"{k} {v}" for k, v in sev.items()))
    cats = {}
    for r in ours:
        cats[r["category"]] = cats.get(r["category"], 0) + 1
    lines.append("types on this road: " + (", ".join(f"{k} {v}" for k, v in sorted(cats.items())) or "none"))
    at = {}
    for r in recs:
        at.setdefault(r["at"], []).append(r["assigned_to"])
    lines.append("by location (this road / cross street / unknown): " + "; ".join(
        f"{k}: {v.count('this_road')}/{v.count('cross_street')}/{v.count('unknown')}" for k, v in sorted(at.items())))
    miles = length / 5280
    lines.append(f"per mile on this road: {len(ours)} in {n_years} yr over {miles:.2f} mi = {len(ours) / n_years / miles:.3f} crashes/mi/yr")
    vmt = sum((e["to_ft"] - e["from_ft"]) / 5280 * e["aadt"] for e in expo) * 365 * n_years / 1e6
    if vmt > 0:
        lo, hi = poisson_ci(len(ours))
        lines.append(f"exposure {vmt:.2f} million vehicle-miles ({n_years} yr at the AADT listed); rate {len(ours) / vmt:.2f} per MVM "
                     f"(95% interval {lo / vmt:.2f}-{hi / vmt:.2f})")
        unk = sum(r["assigned_to"] == "unknown" for r in recs)
        if unk:
            m = len(ours) + unk
            lo2, hi2 = poisson_ci(m)
            lines.append(f"if the {unk} undecided intersection crashes were on this road: {m} crashes, {m / n_years / miles:.3f}/mi/yr, "
                         f"{m / vmt:.2f} per MVM (95% interval {lo2 / vmt:.2f}-{hi2 / vmt:.2f})")
    return lines


def poisson_ci(n):
    """Exact (Garwood) 95% interval for a Poisson count."""
    from scipy.stats import chi2
    lo = 0.0 if n == 0 else chi2.ppf(0.025, 2 * n) / 2
    return lo, chi2.ppf(0.975, 2 * (n + 1)) / 2
