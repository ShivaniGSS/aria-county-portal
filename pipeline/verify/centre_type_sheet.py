"""Close-ups of the centre line where the paint reading and the photo label disagree: raw crop beside the same crop
with the LiDAR lines (markings.json seen_in, cyan) and the photo model's centre-line masks (red = no passing,
orange = passing one way, green = passing both ways). usage: python verify/centre_type_sheet.py station:label ..."""
import ast
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path.home() / "aria-data/lidar"))
from v7_common import rle_decode  # noqa: E402

HERE = Path(__file__).resolve().parents[1]
D = HERE.parent / "data/boone-il/roads/beaverton-rd"
EXP = Path.home() / "Downloads/beaverton-rd_dinov3_striping-road_objects-signs-access_rle_clean"
IMG = Path.home() / "aria-data/beaverton_raw"
CAT = {1: (230, 30, 30), 2: (255, 150, 0), 3: (30, 200, 60)}
U0, U1, V0, V1 = 784, 1364, 1040, 1420

ps = sorted(json.loads((D / "photo_stations.json").read_text())["records"], key=lambda p: p["ref"]["station_ft"])
marks = json.loads((D / "markings.json").read_text())["records"]
coco = json.loads((EXP / "annotations/striping.json").read_text())
img_id = {im["file_name"]: im["id"] for im in coco["images"]}
anns = {}
for a in coco["annotations"]:
    anns.setdefault(a["image_id"], []).append(a)

tiles = []
for arg in sys.argv[1:]:
    st, label = arg.split(":", 1)
    p = min(ps, key=lambda q: abs(q["ref"]["station_ft"] - float(st)))
    title = p["id"].replace("blue_t4_", "Blue_T4_")
    face = 3                                                   # looking south, up-station
    im = Image.open(IMG / title / f"Img_{face}_2048.jpg").convert("RGB")
    raw = im.crop((U0, V0, U1, V1))
    ov = np.array(im).astype(float)
    for a in anns.get(img_id.get(f"{title}/Img_{face}_2048.jpg"), []):
        if a["category_id"] in CAT:
            mk = rle_decode(ast.literal_eval(a["segmentation"]) if isinstance(a["segmentation"], str) else a["segmentation"])
            ov[mk] = 0.55 * ov[mk] + 0.45 * np.array(CAT[a["category_id"]])
    ann = Image.fromarray(ov.astype(np.uint8))
    dr = ImageDraw.Draw(ann)
    for m in marks:
        if not m["type"].startswith("centre"):
            continue
        for v in m.get("seen_in", []):
            if v["photo_station"] == p["id"] and v["face"] == face:
                dr.line([tuple(x) for x in v["line"]], fill=(0, 230, 255), width=2)
    ann = ann.crop((U0, V0, U1, V1))
    w, h = raw.size
    t = Image.new("RGB", (2 * w * 2 + 8, h * 2 + 40), (20, 20, 20))
    t.paste(raw.resize((w * 2, h * 2)), (0, 40)); t.paste(ann.resize((w * 2, h * 2)), (w * 2 + 8, 40))
    ImageDraw.Draw(t).text((10, 12), f"{label}   photo at {int(p['ref']['station_ft'])//100}+{int(p['ref']['station_ft'])%100:02d}, looking ahead", fill=(255, 255, 0))
    tiles.append(t)
sheet = Image.new("RGB", (tiles[0].width, sum(t.height for t in tiles)))
y = 0
for t in tiles:
    sheet.paste(t, (0, y)); y += t.height
out = HERE / "verify/markings/centre_types.jpg"
sheet.save(out, quality=85)
print(out)
