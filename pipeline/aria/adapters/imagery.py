"""Aerial imagery under the engineer's view: USDA NAIP (public, via the USGS National Map image service) for the road
corridor, in 500-ft tiles along the stations, softly desaturated so the measured overlays stay the subject.
Written to roads/<id>/imagery/ (tile JPEGs + index.json); orientation context only, nothing is measured from it."""
import io
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageEnhance

URL = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage"
TILE_FT, HALF_W, FT_PER_PX = 500.0, 260.0, 1.0


def run(road, out, county, sat=0.55):
    d = Path(out) / county / "roads" / road.id / "imagery"
    d.mkdir(parents=True, exist_ok=True)
    tiles = []
    for i, s0 in enumerate(np.arange(0, road.st[-1], TILE_FT)):
        ss = np.linspace(max(0, s0 - 20), min(road.st[-1], s0 + TILE_FT + 20), 12)
        pts = [road.point(s, o) for s in ss for o in (-HALF_W, 0, HALF_W)]
        lon, lat = np.array(pts).T
        w, e, s_, n = lon.min(), lon.max(), lat.min(), lat.max()
        wf = (e - w) * 111412.84 * np.cos(np.radians(lat.mean())) * 3.2808
        hf = (n - s_) * 111132.95 * 3.2808
        size = (int(min(2048, wf / FT_PER_PX)), int(min(2048, hf / FT_PER_PX)))
        name = f"{i:03d}.jpg"
        tile = {"file": name, "bbox": [round(w, 7), round(s_, 7), round(e, 7), round(n, 7)], "from_ft": float(s0), "to_ft": float(min(road.st[-1], s0 + TILE_FT))}
        if (d / name).exists():                       # resumable: the service is slow and sometimes stops answering
            tiles.append(tile)
            continue
        q = urllib.parse.urlencode(dict(bbox=f"{w},{s_},{e},{n}", bboxSR=4326, imageSR=4326, size=f"{size[0]},{size[1]}", format="jpg", f="image"))
        for attempt in range(8):
            try:
                img = Image.open(io.BytesIO(urllib.request.urlopen(f"{URL}?{q}", timeout=120).read())).convert("RGB")
                break
            except Exception:
                time.sleep(10 * (attempt + 1))
        else:
            raise RuntimeError(f"tile {i} failed")
        img = ImageEnhance.Brightness(ImageEnhance.Contrast(ImageEnhance.Color(img).enhance(sat)).enhance(0.92)).enhance(1.06)
        img.save(d / name, quality=82)
        tiles.append(tile)
    (d / "index.json").write_text(json.dumps({"source": "USDA NAIP via USGS National Map (public)", "processing": f"saturation x{sat}, contrast x0.92, brightness x1.06",
                                               "use": "orientation only; nothing is measured from it", "tiles": tiles}, indent=1))
    return d, len(tiles)
