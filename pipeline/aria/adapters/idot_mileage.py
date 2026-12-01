"""IDOT key-route mileage alongside our stations: `aria idot-mileage --road ID`.

IDOT locates everything by key route (type-number, e.g. 5-0009 = county highway 9) and mileage along it. Each
inventory segment carries its begin and end mileage (BEG_STA, END_STA, 0.01 mi). We sample every segment's line
every 25 ft, give each sample its mileage in proportion along the segment (as IDOT's linear referencing does), and
project the samples within 40 ft of our centre line onto our stations. Each agency segment of road.json then gets
`ties`: [station_ft, mile] at every IDOT segment boundary (and where the route enters or leaves the road), so the
app interpolates mileage at any station. Between ties, IDOT's segment length and our measured length are compared:
the stretch is reported if they disagree by more than IDOT's own rounding allows.

Source: IDOT District 2 roadway inventory (D2_Roads_2017 FeatureServer); cached in raw_data/idot_<road>_lrs.geojson.
"""
import json
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from shapely.geometry import LineString

from ..lrs import to_spcs
from ..store import _dumps

SERVICE = "https://services2.arcgis.com/aIrBD8yn1TDTEXoz/arcgis/rest/services/D2_Roads_2017/FeatureServer/0/query"
FIELDS = "ROAD_NAME,COUNTY_NAM,INVENTORY,KEY_RT_TYP,KEY_RT_NBR,KEY_RT_APP,KEY_RT_SEG,KEY_RT_SUF,BEG_STA,END_STA,SEG_LENGTH"
NEAR_FT, STEP_FT = 40.0, 25.0
ROUTE_TYPE = {"1": "Interstate", "2": "US route", "3": "Illinois route", "4": "Toll road", "5": "County highway",
              "7": "Township road", "8": "Municipal street", "9": "Other"}


def fetch(road_name, county, cache):
    """IDOT inventory segments of one road in one county, with their mileage (cached; public data)."""
    if cache.exists():
        return json.loads(cache.read_text())["features"]
    q = urllib.parse.urlencode({"where": f"ROAD_NAME LIKE '%{road_name.upper()}%' AND COUNTY_NAM LIKE '%{county.upper()}%'",
                                "outFields": FIELDS, "outSR": 4326, "f": "geojson"})
    doc = json.load(urllib.request.urlopen(f"{SERVICE}?{q}", timeout=120))
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(doc))
    return doc["features"]


def route_key(p):
    return f"{p['KEY_RT_TYP']}-{p['KEY_RT_NBR']}"


def ties_for(features, road, length):
    """route key -> sorted [station, mile] samples on our road, and the IDOT segments behind them"""
    out = {}
    for f in features:
        p, g = f["properties"], f["geometry"]
        if not g or p.get("BEG_STA") is None or p.get("END_STA") is None:
            continue
        parts = g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]
        xy = np.concatenate([np.c_[to_spcs(*np.asarray(c)[:, :2].T)] for c in parts])
        ln = LineString(xy)
        n = max(2, int(ln.length // STEP_FT) + 1)
        b, e = float(p["BEG_STA"]), float(p["END_STA"])
        for k in range(n):
            fr = k / (n - 1)
            q = ln.interpolate(fr * ln.length)
            if road.line.distance(q) > NEAR_FT:          # true distance: past our road's ends the offset alone reads ~0
                continue
            s, o = road.locate_xy(q.x, q.y)
            if 0 <= s <= length:
                out.setdefault(route_key(p), []).append((s, b + fr * (e - b), b, e))
    return out


def run(road, out, county, road_id, road_name, county_name):
    raw = Path(out).parent / "raw_data" / f"idot_{road_id.replace('-', '_')}_lrs.geojson"
    feats = fetch(road_name, county_name, raw)
    path = Path(out) / county / "roads" / road_id / "road.json"
    doc = json.loads(path.read_text())
    rec = doc["records"][0]
    length = rec["length_ft"]
    samples = ties_for(feats, road, length)
    notes = []
    for seg in rec.get("agency_segments", []):
        pts = sorted(p for p in samples.get(seg["key"], []) if seg["from_ft"] - 30 <= p[0] <= seg["to_ft"] + 30)
        if len(pts) < 2:
            notes.append(f"{seg['key']}: no IDOT mileage on this road")
            continue
        s = np.array([p[0] for p in pts]); m = np.array([p[1] for p in pts])
        # mileage must rise with station (it does when the route runs our way); flip check
        sign = np.sign(np.polyfit(s, m, 1)[0])
        # ties: at the segment's ends on our road, and at every IDOT segment boundary inside it
        bounds = sorted({round(p[2], 2) for p in pts} | {round(p[3], 2) for p in pts})
        knots = [(float(np.interp(seg["from_ft"], s, m)), seg["from_ft"])]
        for bm in bounds:
            if (m.min() < bm < m.max()):
                o = np.argsort(m * sign)
                knots.append((bm, float(np.interp(bm * sign, (m * sign)[o], s[o]))))
        knots.append((float(np.interp(seg["to_ft"], s, m)), seg["to_ft"]))
        knots = sorted({(round(st, 1), round(mi, 3)) for mi, st in knots})
        seg["route_type"] = ROUTE_TYPE.get(seg["key"].split("-")[0], "IDOT route")
        seg["from_mile"], seg["to_mile"] = knots[0][1], knots[-1][1]
        seg["ties"] = [list(k) for k in knots]
        # our length vs IDOT's between consecutive ties (IDOT rounds mileage to 0.01 mi = 52.8 ft at each end)
        worst = None
        for (s0, m0), (s1, m1) in zip(knots, knots[1:]):
            d = (s1 - s0) - abs(m1 - m0) * 5280
            if abs(d) > 2 * 26.4 + 0.01 * (s1 - s0) and (worst is None or abs(d) > abs(worst[2])):
                worst = (s0, s1, d)
        total = (knots[-1][0] - knots[0][0]) / max(abs(knots[-1][1] - knots[0][1]) * 5280, 1)
        notes.append(f"{seg['key']} ({seg['route_type']}): mile {seg['from_mile']:.2f} at {seg['from_ft']:.0f} ft to {seg['to_mile']:.2f} at "
                     f"{seg['to_ft']:.0f} ft; {len(knots)} ties; our length / IDOT's {total:.3f}"
                     + (f"; largest mismatch {worst[2]:+.0f} ft between {worst[0]:.0f} and {worst[1]:.0f} ft" if worst else ""))
    doc["provenance"]["method"] = doc["provenance"]["method"].split("; IDOT key-route mileage")[0] + (
        "; IDOT key-route mileage from the IDOT District 2 roadway inventory (2017), tied at its segment boundaries")
    path.write_text(_dumps(doc))
    return path, notes
