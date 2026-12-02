"""aria: build portal data.  python -m aria.cli <command> ...

  ingest-portal-road ROAD_JSON           road, photo stations, profile from the current portal's road.json
  ingest-coco EXPORT_DIR --road ID       photo-placed assets from an engine COCO export
  ingest-lidar CSV --road ID [--export DIR]  LiDAR-measured assets (final_assets.csv / v7_objects.csv)
  ingest-surface RUN_DIR --road ID --trajectory CSV --track N   contours, profile, sections, roughness (IRI); terrain + drainage (USGS 3DEP)
  ingest-markings RUN_DIR --road ID --trajectory CSV --track N  pavement markings from the LiDAR paint, drawn on the photos
  idot-mileage --road ID [--name N]      IDOT key-route mileage tied to our stations (road.json agency segments)
  crashes --road ID [--refresh]          IDOT public crash records on the road (stations, attribution, AADT for rates)
  web-ingest --road ID                   LiDAR intensity image + point tiles in roads/<id>/web: even out the image, register them
  photo-elevations --road ID --trajectory CSV   photo-stop elevations = trajectory - camera height + the road's tie (aria.datum)
  geometry --road ID --run RUN_DIR --trajectory CSV   horizontal/vertical alignment, superelevation, curve-sign check
  sight --road ID [--cache NPZ]          SSD, PSD vs painted zones, intersection triangles, overhead clearance, sign offsets
  forecast --road ID [--start-year Y]    PASER by year with no work, and what three work plans cost (run after ingest-pavement)
  validate                               check every dataset on disk against the contract
  manifest                               rebuild manifest.json from what is on disk
"""
import argparse
import json
import sys
from pathlib import Path

from .contract import errors
from .store import build_manifest

OUT = Path(__file__).resolve().parents[2] / "data"
COUNTY = ("boone-il", "Boone County")
RAW = Path(__file__).resolve().parents[2] / "raw_data"
TRAJ = Path.home() / "Downloads/Trajectory_Spreadsheet/Data_Beaverton+Manchester+StateLine.csv"


def _road(out, county, rid):
    from .lrs import Road
    doc = json.loads((Path(out) / county / "roads" / rid / "road.json").read_text())
    return Road(rid, doc["records"][0]["stations"])


def main(argv=None):
    ap = argparse.ArgumentParser(prog="aria")
    ap.add_argument("--out", default=str(OUT))
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("ingest-portal-road"); a.add_argument("road_json")
    a.add_argument("--photo-url", default="photos/{road}/{station}/{{face}}.jpg")
    a.add_argument("--idot", help="IDOT roadway inventory geojson: surface, route segments, cross streets")
    a.add_argument("--paint", nargs=3, metavar=("RUN_DIR", "TRAJECTORY", "TRACK"),
                   help="measure from the painted centre line (LiDAR run folder, its trajectory csv, track number)")
    a.add_argument("--origin-road", help="0+00 where this road's centre line crosses (e.g. 'STATE LINE RD')")
    b = sub.add_parser("ingest-coco"); b.add_argument("export_dir"); b.add_argument("--road", required=True)
    b.add_argument("--trajectory", default=str(TRAJ)); b.add_argument("--prefix", default="Blue_T4_")
    b.add_argument("--captured-on")
    b.add_argument("--reference", help="eye-checked assets (portal assets.json) to score this run against")
    b.add_argument("--reviewed-on")
    l = sub.add_parser("ingest-lidar"); l.add_argument("csv"); l.add_argument("--road", required=True)
    l.add_argument("--run-id"); l.add_argument("--captured-on")
    pv = sub.add_parser("ingest-pavement", help="distresses (photo rating + LiDAR bumps) and PASER ratings; run after ingest-surface")
    pv.add_argument("run_dir"); pv.add_argument("--road", required=True)
    pv.add_argument("--trajectory", required=True); pv.add_argument("--track", type=int, required=True)
    pv.add_argument("--captured-on"); pv.add_argument("--bump-threshold", type=float, default=250.0, help="25-ft lane IRI, in/mi")
    u = sub.add_parser("ingest-surface"); u.add_argument("run_dir"); u.add_argument("--road", required=True)
    u.add_argument("--trajectory", required=True, help="the trajectory rows the run used (bundle traj/*.csv)")
    u.add_argument("--track", type=int, required=True); u.add_argument("--run-id"); u.add_argument("--captured-on", help="survey (drive) date: YYYY-MM-DD, or YYYY-MM when only the month is known; never the processing date")
    u.add_argument("--processed-on", help="date the raw survey was processed (the Colab run), YYYY-MM-DD")
    u.add_argument("--idot", help="IDOT roadway inventory geojson: flags unpaved stretches by SURF_TYP"); u.add_argument("--road-name")
    u.add_argument("--dem-cache", help="folder for the cached USGS 3DEP DEM of the corridor (default pipeline/.cache/3dep)")
    u.add_argument("--design-speed-mph", type=float, default=55, help="design speed for the clear zone (default 55: Illinois rural statutory limit)")
    l.add_argument("--export", help="the engine export the inventory was built from (adds each view's box)")
    l.add_argument("--review", help="review file keyed by asset_id (verdict, new_class, new_label, note, reviewed_by, reviewed_on)")
    k = sub.add_parser("ingest-markings"); k.add_argument("run_dir"); k.add_argument("--road", required=True)
    k.add_argument("--trajectory", required=True); k.add_argument("--track", type=int, required=True)
    k.add_argument("--run-id"); k.add_argument("--captured-on", help="survey (drive) date: YYYY-MM-DD, or YYYY-MM when only the month is known; never the processing date"); k.add_argument("--processed-on")
    k.add_argument("--check", help="verify/markings/markings_check.csv: adds the photo agreement to the validation block")
    k.add_argument("--type-check", help="by-eye check of the photo passing-zone labels (step, photo_label, truth, reviewed_by)")
    wi = sub.add_parser("web-ingest", help="the Colab web export already in roads/<id>/web: even out the image tone, register it")
    wi.add_argument("--road", required=True); wi.add_argument("--run-id"); wi.add_argument("--captured-on", help="survey (drive) date: YYYY-MM-DD, or YYYY-MM when only the month is known; never the processing date"); wi.add_argument("--processed-on")
    wi.add_argument("--backup-dir", help="where the old point tiles go after the per-point tie swaps them out (default: beside them)")
    mi = sub.add_parser("idot-mileage", help="IDOT key-route mileage alongside our stations")
    mi.add_argument("--road", required=True); mi.add_argument("--name", help="IDOT road name (default: from road.json)")
    cr = sub.add_parser("crashes", help="IDOT public crash records tied to our stations")
    cr.add_argument("--road", required=True); cr.add_argument("--name", help="IDOT road name without suffix (default: from road.json)")
    cr.add_argument("--cache", help="cached download (default raw_data/idot_crashes_<road>.json)")
    cr.add_argument("--refresh", action="store_true", help="download again even if the cache exists")
    cr.add_argument("--years", help="first-last, e.g. 2014-2025 (default: every public year)")
    im = sub.add_parser("imagery"); im.add_argument("--road", required=True)
    bp = sub.add_parser("blur-photos"); bp.add_argument("--road", required=True)
    bp.add_argument("--src", required=True, help="survey folder with <Station>/Img_<k>_2048.jpg originals (never modified)")
    bp.add_argument("--workers", type=int, default=8)
    ex = sub.add_parser("export", help="engineer-ready CSV, GeoJSON, GeoPackage and a zip in roads/<id>/exports/")
    ex.add_argument("--road", required=True); ex.add_argument("--survey-date", default="", help="survey date (YYYY-MM-DD or YYYY-MM); default: the captured_on the datasets carry")
    cm = sub.add_parser("county-map"); cm.add_argument("idot"); cm.add_argument("--roads", nargs="*", default=[])
    pe = sub.add_parser("photo-elevations", help="photo-stop elevation_ft from the trajectory and the road's along-road tie")
    pe.add_argument("--road", required=True); pe.add_argument("--trajectory", required=True)
    ge = sub.add_parser("geometry", help="horizontal and vertical alignment, superelevation and the curve warning-sign check")
    ge.add_argument("--road", required=True); ge.add_argument("--run", required=True, help="LiDAR run folder with surface_profile_1ft.csv")
    ge.add_argument("--trajectory", required=True, help="the trajectory rows the run used"); ge.add_argument("--track", type=int, default=4)
    ge.add_argument("--lrs", default=str(RAW / "idot_beaverton_rd_lrs.geojson"), help="IDOT roadway inventory along the road (SP_LIM, AADT, FC)")
    si = sub.add_parser("sight", help="sight distance, passing zones, intersection sight triangles, overhead clearance, sign offsets")
    si.add_argument("--road", required=True)
    si.add_argument("--cache", help="corridor raster cache (.npz): read if it exists, written if not; never inside data/")
    si.add_argument("--lrs", default=str(RAW / "idot_beaverton_rd_lrs.geojson"))
    si.add_argument("--idot", default=str(RAW / "idot_boone_roads.geojson"), help="IDOT roads: cross-street geometry")
    fc = sub.add_parser("forecast", help="pavement condition by year with no work, and the cost of three work plans")
    fc.add_argument("--road", required=True); fc.add_argument("--start-year", type=int, default=2027, help="first year of the work plans")
    fc.add_argument("--years", type=int, default=25, help="plan years, counted from the start year")
    sub.add_parser("validate"); sub.add_parser("manifest")
    args = ap.parse_args(argv)
    county = COUNTY[0]

    if args.cmd == "ingest-portal-road":
        from .adapters import portal_road
        _, paths = portal_road.run(args.road_json, args.out, county, args.photo_url, args.idot, args.origin_road,
                                  (args.paint[0], args.paint[1], int(args.paint[2])) if args.paint else None)
        for p in paths:
            print("wrote", p)
    elif args.cmd == "ingest-coco":
        from .adapters import coco_photo
        road = _road(args.out, county, args.road)
        recs, rays, path = coco_photo.run(args.export_dir, args.trajectory, args.prefix, road, args.out, county, args.captured_on,
                                            args.reference, args.reviewed_on)
        by = {}
        for r in recs:
            by[r["class"]] = by.get(r["class"], 0) + 1
        multi = sum("single-station" not in r["quality"]["flags"] for r in recs)
        print(f"wrote {path}: {len(recs)} assets from {len(rays)} detections {by}; {multi} seen from 2+ stations")
    elif args.cmd == "ingest-lidar":
        from .adapters import lidar_inventory
        rd = json.loads((Path(args.out) / county / "roads" / args.road / "road.json").read_text())["records"][0]
        recs, path = lidar_inventory.run(args.csv, _road(args.out, county, args.road), args.out, county, args.run_id, args.captured_on,
                                         args.export, args.review, [c["station_ft"] for c in rd.get("cross_streets", [])])
        print(f"wrote {path}: {len(recs)} measured assets")
    elif args.cmd == "ingest-pavement":
        from .adapters import distresses, ratings
        from .adapters.lidar_surface import Frame
        rd = json.loads((Path(args.out) / county / "roads" / args.road / "road.json").read_text())["records"][0]
        road = _road(args.out, county, args.road)
        fr = Frame(road, args.trajectory, args.track)
        web = Path(args.out) / county / "roads" / args.road / "web"
        p1, recs, bdf, share, ag, rdd = distresses.run(road, args.out, county, fr, args.run_dir, web, args.trajectory, args.track,
                                                      rd.get("surface", []), rd.get("cross_streets", []), args.captured_on, args.bump_threshold)
        print(f"wrote {p1}: {len(recs)} distress records ({len(bdf)} LiDAR bumps)")
        p2, rrecs, *_ = ratings.run(road, args.out, county, rd.get("surface", []), args.captured_on)
        print(f"wrote {p2}: {len(rrecs)} PASER segments")
    elif args.cmd == "ingest-surface":
        from .adapters import lidar_surface
        for p in lidar_surface.run(args.run_dir, args.trajectory, args.track, _road(args.out, county, args.road), args.out, county,
                                   args.run_id, args.captured_on, args.idot, args.road_name, args.processed_on,
                                   args.dem_cache, args.design_speed_mph):
            print("wrote", p)
    elif args.cmd == "ingest-markings":
        from .adapters import lidar_markings
        recs, n_photo, path = lidar_markings.run(args.run_dir, args.trajectory, args.track, _road(args.out, county, args.road), args.out, county,
                                                 args.run_id, args.captured_on, args.check, args.type_check, args.processed_on)
        print(f"wrote {path}: {len(recs)} lines ({n_photo} centre-line stretches with no LiDAR paint)")
    elif args.cmd == "export":
        from .adapters import export
        d, files = export.run(args.out, county, args.road, args.survey_date)
        print(f"wrote {d}: {', '.join(files)}")
    elif args.cmd == "photo-elevations":
        from .adapters import portal_road
        print("wrote", portal_road.photo_elevations(args.out, county, args.road, args.trajectory))
    elif args.cmd == "blur-photos":
        from .adapters import blur
        ps_path = Path(args.out) / county / "roads" / args.road / "photo_stations.json"
        doc = json.loads(ps_path.read_text())
        src = Path(args.src).expanduser()
        folders = {p.name.lower(): p.name for p in src.iterdir() if p.is_dir()}
        names = [folders[r["id"]] for r in doc["records"] if r["id"] in folders]
        clear = {}                                  # known roadside assets stay legible
        ap = Path(args.out) / county / "roads" / args.road / "assets.json"
        for asset in (json.loads(ap.read_text())["records"] if ap.exists() else []):
            if asset["class"] in ("sign", "mailbox", "utility_pole", "light_pole", "other", "delineator"):
                for v in asset.get("seen_in", []):
                    if v.get("bbox"):
                        x, y, w, h = v["bbox"]
                        clear.setdefault((v["photo_station"], v["face"]), []).append([x, y, x + w, y + h])
        summary, rev = blur.run(args.road, src, args.out, county, names, args.workers, clear)
        for r in doc["records"]:
            r["images"]["blurred"] = r["id"] in folders
        ps_path.write_text(json.dumps(doc, separators=(",", ":")))
        print(json.dumps(summary), "\nlog:", rev)
    elif args.cmd == "web-ingest":
        from .adapters import lidar_web
        path, notes = lidar_web.run(_road(args.out, county, args.road), args.out, county, args.run_id, args.captured_on, args.processed_on,
                                    args.backup_dir)
        print(f"wrote {path}")
        for n in notes:
            print(" ", n)
    elif args.cmd == "idot-mileage":
        from .adapters import idot_mileage
        rd = json.loads((Path(args.out) / county / "roads" / args.road / "road.json").read_text())["records"][0]
        path, notes = idot_mileage.run(_road(args.out, county, args.road), args.out, county, args.road,
                                       args.name or rd["name"].replace(" Rd", "").replace(" Road", ""), COUNTY[1].replace(" County", ""))
        print(f"wrote {path}")
        for n in notes:
            print(" ", n)
    elif args.cmd == "crashes":
        from .adapters import crashes
        rd = json.loads((Path(args.out) / county / "roads" / args.road / "road.json").read_text())["records"][0]
        yrs = None
        if args.years:
            a_, b_ = (int(v) for v in args.years.split("-"))
            yrs = list(range(a_, b_ + 1))
        recs, cov, expo, notes, path = crashes.run(_road(args.out, county, args.road), args.out, county, args.road,
                                                   args.name or rd["name"].replace(" Rd", "").replace(" Road", ""),
                                                   COUNTY[1].replace(" County", ""), years=yrs, cache=args.cache, refresh=args.refresh)
        print(f"wrote {path}: {len(recs)} crashes within {cov['search_ft']:.0f} ft")
        for line in crashes.summary(recs, cov, expo, rd.get("cross_streets", []), rd["length_ft"]) + notes:
            print(" ", line)
    elif args.cmd == "imagery":
        from .adapters import imagery
        d, n = imagery.run(_road(args.out, county, args.road), args.out, county)
        print(f"wrote {d}: {n} tiles")
    elif args.cmd == "county-map":
        from .adapters import county_map
        path, n = county_map.run(args.idot, args.out, county, args.roads)
        print(f"wrote {path}: {n} road segments")
    elif args.cmd in ("geometry", "sight"):
        from .adapters import geometry, sight
        from .adapters.corridor import Centre, Corridor
        rd_dir = Path(args.out) / county / "roads" / args.road
        rd = json.loads((rd_dir / "road.json").read_text())["records"][0]
        road = _road(args.out, county, args.road)
        load = lambda n: json.loads((rd_dir / f"{n}.json").read_text())
        assets = load("assets")["records"]
        lrs = json.loads(Path(args.lrs).read_text()) if args.lrs and Path(args.lrs).exists() else None
        signs = [a for a in assets if a["class"] == "sign" and a["quality"].get("review") != "rejected"]
        zone, znote = sight.speed_zone(lrs, rd, signs)
        cap = load("profile")["provenance"].get("captured_on")
        if args.cmd == "geometry":
            import numpy as np
            import pandas as pd
            from .adapters.lidar_surface import Frame, crown_1ft, row_stations
            fr = Frame(road, args.trajectory, args.track)
            p = pd.read_csv(Path(args.run) / "surface_profile_1ft.csv")
            p["crown_z_ft"] = crown_1ft(p)
            rs = row_stations(fr)
            n = min(len(rs), len(p))
            keys = {sg["key"] for sg in rd.get("agency_segments", []) if sg["to_ft"] - sg["from_ft"] > 1000}
            feats = [f for f in (lrs["features"] if lrs else []) if f"{f['properties']['KEY_RT_TYP']}-{f['properties']['KEY_RT_NBR']}" in keys]
            aadt = max([int(f["properties"].get("AADT") or 0) for f in feats] or [0])
            fc = next((f["properties"].get("FC_NAME") for f in feats if f["properties"].get("FC_NAME")), "unknown")
            speed_of = lambda s, d: 45 if zone and zone[0] <= s <= zone[1] else 55
            stops = [x["station_ft"] for x in rd.get("cross_streets", [])
                     if any(a.get("subclass") == "R1-1" and abs(a["ref"]["station_ft"] - x["station_ft"]) < 120 for a in signs)]
            path, recs, notes = geometry.run(road, Centre(road), load("sections")["records"], rs[:n], p.crown_z_ft.to_numpy()[:n],
                                             assets, aadt, fc, speed_of, args.out, county, args.road, captured_on=cap, stop_xings=stops)
            notes.append(f"AADT {aadt} and class '{fc}' from IDOT routes {sorted(keys)}; Beaverton Rd stops at {stops}")
        else:
            cache = Path(args.cache) if args.cache else None
            if cache and cache.exists():
                cor = Corridor.load(cache, road)
            else:
                cor = Corridor.from_tiles(rd_dir / "web", road)
                if cache:
                    cor.save(cache)
            path, recs, notes, _ = sight.run(cor, road, rd, load("profile")["records"], load("markings")["records"], assets,
                                             json.loads(Path(args.idot).read_text()), lrs, args.out, county, args.road, captured_on=cap)
        from collections import Counter
        print(f"wrote {path}: {len(recs)} records {dict(Counter((r['kind'], r['verdict']) for r in recs))}")
        for n_ in notes:
            print(" ", n_)
    elif args.cmd == "forecast":
        from .adapters import forecast
        path, recs, floors, cases = forecast.run(args.road, args.out, county, COUNTY[1], args.start_year, args.years)
        print(f"wrote {path}: {len(recs)} segments; lowest rating under each plan {floors}")
        for c in cases:
            print(" ", c["label"], "| every segment at 1-2 from", c["failed_from"], "| totals", c["totals"])
    elif args.cmd == "validate":
        bad = 0
        for f in sorted(Path(args.out).glob("*/roads/*/*.json")):
            doc = json.loads(f.read_text())
            errs = errors(doc.get("dataset", "?"), doc)
            print(("FAIL " if errs else "ok   ") + str(f.relative_to(args.out)))
            for e in errs:
                print("     ", e)
            bad += bool(errs)
        sys.exit(1 if bad else 0)
    if args.cmd in ("manifest", "ingest-portal-road", "ingest-coco", "ingest-lidar", "ingest-surface", "ingest-pavement", "ingest-markings", "blur-photos", "web-ingest", "idot-mileage", "photo-elevations", "crashes", "geometry", "sight", "forecast"):
        m = build_manifest(args.out, county, COUNTY[1])
        print("manifest:", ", ".join(f"{r['id']} ({len(r['datasets'])} datasets)" for r in m["roads"]))


if __name__ == "__main__":
    main()
