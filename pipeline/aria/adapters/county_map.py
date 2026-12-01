"""The county map for the road picker: IDOT's Boone County roads (not local streets) with IDOT's own CRS where it rated
them, plus every road the portal has data for. Written beside the datasets as county_roads.geojson (not a contract
dataset: it is IDOT's inventory as published, for orientation only)."""
import json
from pathlib import Path

from shapely.geometry import LineString, mapping


def run(idot_geojson, out, county, portal_roads=()):
    keep = {n.upper() for n in portal_roads}
    feats = []
    for f in json.loads(Path(idot_geojson).read_text())["features"]:
        p = f["properties"]
        name = str(p.get("ROAD_NAME") or "").strip()
        if p.get("FC_NAME") == "Local Road or Street" and name.upper() not in keep:
            continue
        g = LineString(f["geometry"]["coordinates"]).simplify(0.00003)
        crs = float(p.get("CRS_WITH") or 0)
        feats.append({"type": "Feature", "geometry": mapping(g),
                      "properties": {"name": name.title(), "class": p.get("FC_NAME"), "crs": crs or None,
                                     "iri": float(p.get("IRI_WITH") or 0) or None, "portal": name.upper() in keep}})
    path = Path(out) / county / "county_roads.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")))
    return path, len(feats)
