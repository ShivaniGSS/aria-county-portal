"""Blind check of the photo model's passing-zone labels: 30 random 25-ft centre-line steps (seed 7), each shown as a
close-up from the photo stop about 50 ft before it, looking ahead, with the step marked by two ticks beside the line.
Writes the sheets and verify/markings/type_sample.csv (step, station, photo_label); the judge fills in `truth`
without seeing the labels. usage: python verify/centre_type_sample.py"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parents[1]
RUN = Path.home() / "aria-data/runs/beaverton_out"
IMG = Path.home() / "aria-data/beaverton_raw"
OUT = HERE / "verify/markings"
F = 1024.0

st = pd.read_csv(RUN / "road_lines_steps.csv")
st = st[(st.kind == "center line")].sort_values("chain_ft")
st = st[(st.pos - st.pos.rolling(9, center=True, min_periods=3).median()).abs() < 3.0].dropna(subset=["center_type"])
pick = st.sample(30, random_state=7).sort_values("chain_ft").reset_index(drop=True)
tr = pd.read_csv(RUN / "beaverton_T4.csv")
tr.columns = [c.strip() for c in tr.columns]
sec = np.load(RUN / "surface_sections_25ft.npz")
D = HERE.parent / "data/boone-il/roads/beaverton-rd"
sys_path = __import__("sys").path
sys_path.insert(0, str(HERE))
from aria.lrs import Road  # noqa: E402
road = Road("b", json.loads((D / "road.json").read_text())["records"][0]["stations"])
stop_st = np.array([road.locate_xy(x, y)[0] for x, y in zip(tr.Easting, tr.Northing)])

tiles, rows = [], []
for n, r in pick.iterrows():
    p = np.array([r.x_ft, r.y_ft])
    gap = road.locate_xy(*p)[0] - stop_st                     # ft the step lies ahead of each stop, along the road
    i = int(np.argmin(np.where(gap > 30, np.abs(gap - 50), np.inf)))
    cam = tr[["Easting", "Northing", "Elevation"]].iloc[i].to_numpy(float)
    k = int(np.argmin(np.abs(sec["chain_ft"] - r.chain_ft)))
    z = float(np.nanmedian(sec["z_ft"][k][np.abs(sec["offset_from_path_ft"] - r.pos) < 1.0]))
    dd = np.array([p[0] - cam[0], p[1] - cam[1], z - cam[2]])
    fz = -dd[1]
    u, v = F + F * (-dd[0]) / fz, F - F * dd[2] / fz
    im = Image.open(IMG / tr.Title.iloc[i] / "Img_3_2048.jpg").convert("RGB")
    c = im.crop((int(u) - 200, int(v) - 150, int(u) + 200, int(v) + 110)).resize((600, 390))
    dr = ImageDraw.Draw(c)
    for sx in (-1, 1):
        dr.line([(300 + sx * 45, 225), (300 + sx * 75, 225)], fill=(0, 230, 255), width=4)
    dr.rectangle([0, 0, 600, 26], fill=(20, 20, 20))
    dr.text((8, 7), f"#{n + 1}  station {road.locate_xy(*p)[0]/100:.0f}+.. ({int(road.locate_xy(*p)[0])} ft)", fill=(255, 255, 0))
    tiles.append(c)
    rows.append(dict(n=n + 1, step=int(r.step), chain_ft=int(r.chain_ft), station_ft=round(road.locate_xy(*p)[0], 1),
                     photo_stop=tr.Title.iloc[i], photo_label=r.center_type, truth="", reviewed_by="", note=""))
for s in range(3):
    sheet = Image.new("RGB", (1200, 390 * 5), (0, 0, 0))
    for j, t in enumerate(tiles[s * 10:(s + 1) * 10]):
        sheet.paste(t, ((j % 2) * 600, (j // 2) * 390))
    sheet.save(OUT / f"type_sample_{s + 1}.jpg", quality=88)
pd.DataFrame(rows).to_csv(OUT / "type_sample.csv", index=False)
print("ok", len(rows))
