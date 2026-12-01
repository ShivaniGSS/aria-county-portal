"""Checks behind docs/crashes.md: the crash dataset against IDOT's live public layers, the road, and an outside source.

  1. counts: per year, the county total and the crashes in the search box, live from IDOT, against the cached
     download; kept + nearby-on-other-roads + unlocated = what was downloaded
  2. every kept crash lies within the search distance of the centre line; crashes given to this road within 75 ft
  3. dates: month/day fields agree with the CrashDate field
  4. privacy: no field outside the allowlist in the cache or the dataset
  5. IDOT mileage: route-located crashes sit where road.json's key-route ties put that mile
  6. the functional-class clue, tested on 2025 (the year street names are public): at places where two roads of
     different class meet, how often the crash's class is that of the street its report names
  7. (--fars) NHTSA FARS fatal crashes 2014-2024 in Boone County: distance of the nearest to the road
  8. the analysis lines

usage (from pipeline/): python verify/crash_check.py [--out DATA] [--cache FILE] [--fars] > verify/crash_check.out
"""
import argparse
import csv
import io
import json
import sys
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from shapely.geometry import Point

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters import crashes as C  # noqa: E402
from aria.lrs import Road, to_spcs  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", default=str(HERE.parent / "data"))
ap.add_argument("--road", default="beaverton-rd")
ap.add_argument("--cache", default=None)
ap.add_argument("--fars", action="store_true")
args = ap.parse_args()
rdir = Path(args.out) / "boone-il" / "roads" / args.road
rdoc = json.loads((rdir / "road.json").read_text())["records"][0]
road = Road(args.road, rdoc["stations"])
ds = json.loads((rdir / "crashes.json").read_text())
cache = json.loads(Path(args.cache or C.RAW / f"idot_crashes_{args.road.replace('-', '_')}.json").read_text())
fails = []


def check(ok, msg):
    print(("ok   " if ok else "FAIL ") + msg)
    if not ok:
        fails.append(msg)


print(f"dataset {rdir / 'crashes.json'}; cache fetched {cache['fetched_on']}; {len(ds['records'])} records\n")
print("1. counts against IDOT's live layers")
for e in ds["coverage"]["by_year"]:
    y, svc = e["year"], e["layer"]
    live_total = C._get(svc, {"where": "CountyCode=4", "returnCountOnly": "true", "f": "json"})["count"]
    live_box = C._get(svc, {"geometry": cache["box"], "geometryType": "esriGeometryEnvelope", "inSR": 4326,
                            "spatialRel": "esriSpatialRelIntersects", "returnCountOnly": "true", "f": "json"})["count"]
    feats = cache["years"][str(y)]["features"]
    unloc = sum(C.lonlat(f["attributes"]) is None for f in feats)
    check(live_total == e["county_total"], f"{y} {svc}: Boone County total live {live_total}, cached {e['county_total']}")
    check(live_box == len(feats), f"{y}: crashes in the search box live {live_box}, downloaded {len(feats)}")
    check(e["kept"] + e["nearby_other_roads"] + unloc == len(feats),
          f"{y}: kept {e['kept']} + on other roads {e['nearby_other_roads']} + unlocated {unloc} = downloaded {len(feats)}")

print("\n2. every kept crash on or at the road")
L = rdoc["length_ft"]
for r in ds["records"]:
    lon, lat = r["geometry"]["coordinates"]
    x, y = to_spcs(lon, lat)
    d = road.line.distance(Point(x, y))
    lim = C.ON_FT if r["assigned_to"] == "this_road" else ds["coverage"]["search_ft"]
    check(d <= lim and -1 <= r["ref"]["station_ft"] <= L + 1,
          f"{r['id']}: {d:.0f} ft from the centre line (limit {lim:.0f}), station {r['ref']['station_ft']:.0f}, {r['assigned_to']} ({r['street']})")

print("\n3. dates")
for y, e in cache["years"].items():
    for f in e["features"]:
        a = f["attributes"]
        if C.lonlat(a) is None:
            continue
        mine, theirs = C.crash_date(a, int(y)), C.reported_date(a)
        check(mine == theirs, f"{y} crash {a['CrashID']}: {mine} from month/day, {theirs} from CrashDate")

print("\n4. privacy: only allowlisted fields stored")
keys = {k for e in cache["years"].values() for f in e["features"] for k in f["attributes"]}
keys |= {k for fs in cache.get("named", {}).values() for f in fs for k in f["attributes"]}
check(keys <= set(C.ALLOW), f"cache fields: {sorted(keys)}")
rec_keys = {k for r in ds["records"] for k in r}
check(rec_keys <= set(json.loads((HERE.parent / "contract/schemas/crashes.schema.json").read_text())["properties"]["records"]["items"]["properties"]),
      f"record fields: {sorted(rec_keys)}")

print("\n5. IDOT mileage of route-located crashes vs road.json ties")
for r in ds["records"]:
    if r["located_by"] != "route_milestation" or r["assigned_to"] != "this_road":
        continue
    seg = next(s for s in rdoc["agency_segments"] if s["key"].endswith(f"-{int(r['reported']['route']):04d}"))
    t = np.array(seg["ties"])
    st = float(np.interp(r["reported"]["mile"], t[:, 1], t[:, 0]))
    check(abs(st - r["ref"]["station_ft"]) <= 2 * 26.4,
          f"{r['id']}: mile {r['reported']['mile']} on {seg['key']} = station {st:.0f} by the ties; the point projects to {r['ref']['station_ft']:.0f}")

print("\n6. functional-class clue, tested on 2025 Boone County crashes whose report names the street")
inv = C.Inventory(C.RAW / "idot_boone_roads.geojson")
feats = C._query_all("CRASHES___2025", {"where": "CountyCode=4", "outFields": "CrashID,HighwayorStreetName,RoadwayFunctionalClass,TSCrashLatitude,TSCrashLongitude", "outSR": 4326})
right = wrong = 0
for f in feats:
    a = f["attributes"]
    st, fc, ll = C._street(a), C._fc(a.get("RoadwayFunctionalClass")), C.lonlat(a)
    if not (st and fc and ll):
        continue
    key = st.upper().replace(" ROAD", " RD").replace(" STREET", " ST").replace(" AVENUE", " AVE")
    x, y = to_spcs(*ll)
    hit = inv.nearest(x, y, lambda nm, r: nm.upper() == key)
    oth = inv.nearest(x, y, lambda nm, r: nm.upper() != key)
    if not hit or hit[0] > 300 or not oth or oth[0] > 300 or C._fc(hit[3]) == C._fc(oth[3]):
        continue                     # only where the clue could separate the named road from the other one nearby
    right += fc == C._fc(hit[3])
    wrong += fc == C._fc(oth[3])
acc = right / max(right + wrong, 1)
print(f"     where the named road and the nearest other road differ in class: the crash's class picks the named road "
      f"{right} times, the other road {wrong} times ({acc:.0%})")
used = [r["id"] for r in ds["records"] if "road-from-functional-class" in r["quality"].get("flags", [])]
check(acc >= 0.9 or not used, f"clue {'reliable' if acc >= 0.9 else 'too weak to decide'}; records decided by it: {used or 'none'}")

if args.fars:
    print("\n7. NHTSA FARS fatal crashes, Boone County (state 17, county 7)")
    best = None
    for y in range(2014, 2025):
        url = f"https://static.nhtsa.gov/nhtsa/downloads/FARS/{y}/National/FARS{y}NationalCSV.zip"
        z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(url, timeout=300).read()))
        name = next(n_ for n_ in z.namelist() if n_.lower().endswith("accident.csv"))
        rows = [r for r in csv.DictReader(io.StringIO(z.read(name).decode("latin-1").lstrip("\xef\xbb\xbf")))
                if r["STATE"] == "17" and r["COUNTY"] == "7"]
        ds_ = [road.line.distance(Point(*to_spcs(float(r["LONGITUD"]), float(r["LATITUDE"])))) for r in rows
               if abs(float(r["LATITUDE"])) < 90]
        near = min(ds_) if ds_ else None
        print(f"     {y}: {len(rows)} fatal crashes in Boone County; nearest {near:.0f} ft from the road" if near else f"     {y}: {len(rows)}")
        best = near if best is None or (near is not None and near < best) else best
    k_ours = sum(r["severity"] == "K" for r in ds["records"])
    check(best is not None and (best > C.KEEP_FT) == (k_ours == 0),
          f"FARS nearest fatal crash {best:.0f} ft from the road; IDOT fatal crashes kept: {k_ours}")

print("\n8. analysis")
for line in C.summary(ds["records"], ds["coverage"], ds["exposure"], rdoc.get("cross_streets", []), L):
    print("    ", line)
for e in ds["exposure"]:
    print(f"     AADT {e['aadt']:.0f} ({e['aadt_year']}, {e.get('route', '')}) {e['from_ft']:.0f}-{e['to_ft']:.0f} ft: {e['source']}")
named = sum(len(v) for v in cache.get("named", {}).values())
print(f"     crashes coded to {rdoc['name']} by street name ({', '.join(cache.get('named', {})) or 'no year'}), anywhere in the county: {named}")
print(f"\n{'ALL CHECKS PASSED' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)
