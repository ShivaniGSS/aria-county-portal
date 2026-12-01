"""Pavement markings: do the LiDAR paint lines (laser brightness only, lidar_lanes.geojson) land on the markings the
photo model drew (striping masks in the DINOv3 export)? The two share no data, so agreement checks both, and the
camera geometry the portal uses to draw anything on a photo.

For every 10th photo stop: the face looking along the road ahead and the one behind. LiDAR lines 15-100 ft from the
camera are put on the LiDAR ground (25-ft cross-sections) and projected into the face; each projected point's pixel
distance to the nearest striping-mask pixel is converted to feet across the road at that depth. Also the other way:
centre-line mask pixels in the same depth band with no LiDAR line within 1 ft (photo markings the LiDAR did not find).

usage (from pipeline/): python verify/markings_check.py [--sheets N]
"""
import ast
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from PIL import Image, ImageDraw
from pyproj import Transformer
from scipy import ndimage
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(Path.home() / "aria-data/lidar"))
from aria.adapters.lidar_surface import smooth_path  # noqa: E402
from v7_common import rle_decode  # noqa: E402

RUN = Path.home() / "aria-data/runs/beaverton_out"
EXP = Path.home() / "Downloads/beaverton-rd_dinov3_striping-road_objects-signs-access_rle_clean"
IMG = Path.home() / "aria-data/beaverton_raw"
OUT = HERE / "verify/markings"
OUT.mkdir(exist_ok=True)
FV = {0: ((-1, 0), (0, 1)), 1: ((0, 1), (1, 0)), 2: ((1, 0), (0, -1)), 3: ((0, -1), (-1, 0))}
F = 1024.0
CENTRE = {1, 2, 3}
EDGE_LINE = {4, 7, 42}           # LeftLane / RightLane / Lane = the painted edge lines
DZ = float(sys.argv[sys.argv.index("--dz") + 1]) if "--dz" in sys.argv else 0.0
NSHEET = int(sys.argv[sys.argv.index("--sheets") + 1]) if "--sheets" in sys.argv else 6

tr = pd.read_csv(RUN / "beaverton_T4.csv")
tr.columns = [c.strip() for c in tr.columns]
P, N = smooth_path(RUN / "beaverton_T4.csv", 4)
T = np.c_[-N[:, 1], N[:, 0]]
ptree = cKDTree(P)
sec = np.load(RUN / "surface_sections_25ft.npz")
sch, soff, sz = sec["chain_ft"].astype(float), sec["offset_from_path_ft"], sec["z_ft"]

to_xy = Transformer.from_crs(4326, 3435, always_xy=True)
lines = []
for f in json.loads((RUN / "lidar_lanes.geojson").read_text())["features"]:
    ll = np.asarray(f["geometry"]["coordinates"], float)
    xy = np.c_[to_xy.transform(ll[:, 0], ll[:, 1])]
    # densify to 1 ft
    c = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
    s = np.arange(0, c[-1], 1.0)
    xy = np.c_[np.interp(s, c, xy[:, 0]), np.interp(s, c, xy[:, 1])]
    _, i = ptree.query(xy)
    off = np.einsum("ij,ij->i", xy - P[i], N[i])
    j = np.clip(np.searchsorted(sch, i), 0, len(sch) - 1)
    z = np.array([np.interp(o, soff, np.nan_to_num(sz[k], nan=np.nanmedian(sz[k]))) for o, k in zip(off, j)])
    kind = f["properties"].get("kind") or f["properties"].get("name") or "?"
    lines.append(dict(kind=str(kind), xyz=np.c_[xy, z]))
print("LiDAR lines", len(lines), pd.Series([l["kind"] for l in lines]).value_counts().to_dict())
allxy = np.vstack([l["xyz"][:, :2] for l in lines])
ltree = cKDTree(allxy)

coco = json.loads((EXP / "annotations/striping.json").read_text())
img_of = {(im["file_name"].split("/")[0].lower(), int(im["file_name"].split("_")[-2])): im["id"] for im in coco["images"]}
anns = {}
for a in coco["annotations"]:
    anns.setdefault(a["image_id"], []).append(a)


def masks(iid):
    m = {"centre": np.zeros((2048, 2048), bool), "edge line": np.zeros((2048, 2048), bool), "any": np.zeros((2048, 2048), bool)}
    for a in anns.get(iid, []):
        seg = a["segmentation"]
        mk = rle_decode(ast.literal_eval(seg) if isinstance(seg, str) else seg)
        m["any"] |= mk
        if a["category_id"] in CENTRE:
            m["centre"] |= mk
        elif a["category_id"] in EDGE_LINE:
            m["edge line"] |= mk
    return m


rows, unmatched, sheets = [], [], []
stops = tr[tr.Title.str.contains("_T4_")].iloc[::10]
for st in stops.itertuples():
    cam = np.array([st.Easting, st.Northing, st.Elevation + DZ])
    _, i = ptree.query(cam[:2])
    for sense in (1, -1):
        fwd = sense * T[i]
        k = max(FV, key=lambda q: fwd @ np.array(FV[q][0]))
        iid = img_of.get((st.Title.lower(), k))
        if iid is None:
            continue
        M = masks(iid)
        dist = {n: ndimage.distance_transform_edt(~M[n]) if M[n].any() else None for n in ("centre", "edge line", "any")}
        (fx, fy), (rx, ry) = FV[k]
        drawn = []
        for ln in lines:
            d = ln["xyz"] - cam
            fz = d[:, 0] * fx + d[:, 1] * fy
            rng = np.hypot(d[:, 0], d[:, 1])
            ok = (fz > 5) & (rng >= 15) & (rng <= 100)
            if not ok.any():
                continue
            u = F + F * (d[ok, 0] * rx + d[ok, 1] * ry) / fz[ok]
            v = F - F * d[ok, 2] / fz[ok]
            inside = (u >= 0) & (u < 2048) & (v >= 0) & (v < 2048)
            u, v, depth = u[inside], v[inside], fz[ok][inside]
            drawn.append((ln["kind"], u, v))
            own = dist["centre" if ln["kind"] == "center line" else "edge line" if ln["kind"] == "edge line" else "any"]
            if own is None:
                continue
            px = own[v.astype(int), u.astype(int)]
            for pp, dd in zip(px, depth):
                rows.append(dict(stop=st.Title, face=k, kind=ln["kind"], depth_ft=dd, px=pp, ft=pp * dd / F))
        # photo centre-line pixels with no LiDAR line nearby, in the same depth band: back-project to the ground plane
        if M["centre"].any():
            vv, uu = np.nonzero(M["centre"][::8, ::8]); vv, uu = vv * 8, uu * 8
            a_, b_ = (uu - F) / F, -(vv - F) / F
            h = cam[2] - np.nanmedian(sz[np.clip(np.searchsorted(sch, i), 0, len(sch) - 1)])
            ok = b_ < -0.02
            t_ = h / -b_[ok]
            gx = cam[0] + t_ * (fx + a_[ok] * rx); gy = cam[1] + t_ * (fy + a_[ok] * ry)
            band = (t_ >= 30) & (t_ <= 80)
            dd, _ = ltree.query(np.c_[gx, gy][band])
            unmatched.append(dict(stop=st.Title, face=k, n=int(band.sum()), far=int((dd > 1.0).sum())))
        if len(sheets) < NSHEET and st.Index % 40 == 0 and sense == 1:
            sheets.append((st.Title, k, M, drawn))

R = pd.DataFrame(rows)
R["band"] = pd.cut(R.depth_ft, [15, 30, 50, 100], labels=["15-30 ft", "30-50 ft", "50-100 ft"])
print(f"\nprojected LiDAR line points {len(R)} on {R[['stop','face']].drop_duplicates().shape[0]} faces")
print("distance to the nearest photo mask of the same kind (centre line -> centre-line masks, edge line -> Lane masks; across the road at that depth):")
g = R.groupby(["kind", "band"], observed=True).agg(n=("ft", "size"), median_px=("px", "median"), median_ft=("ft", "median"),
                                                     p90_ft=("ft", lambda s: s.quantile(.9)), on_mask=("px", lambda s: (s == 0).mean()),
                                                     within_half_ft=("ft", lambda s: (s <= 0.5).mean()))
print(g.round(2).to_string())
U = pd.DataFrame(unmatched)
print(f"\nphoto centre-line pixels 30-80 ft away with no LiDAR line within 1 ft: {U.far.sum()} of {U.n.sum()} ({U.far.sum()/max(U.n.sum(),1):.1%})")
R.to_csv(OUT / "markings_check.csv", index=False)

COL = {"center line": (255, 40, 40), "edge line": (40, 160, 255), "pavement edge": (255, 160, 0), "shoulder edge": (0, 220, 120)}
tiles = []
for title, k, M, drawn in sheets:
    im = Image.open(IMG / title / f"Img_{k}_2048.jpg").convert("RGB")
    ov = np.array(im)
    ov[M["any"]] = (0.5 * ov[M["any"]] + [128, 0, 128]).astype(np.uint8)   # photo masks: magenta tint
    im = Image.fromarray(ov)
    dr = ImageDraw.Draw(im)
    for kind, u, v in drawn:
        c = COL.get(kind, (255, 255, 255))
        for a, b in zip(u, v):
            dr.ellipse([a - 3, b - 3, a + 3, b + 3], fill=c)
    dr.text((20, 20), f"{title} face {k}", fill=(255, 255, 0))
    tiles.append(im.crop((0, 900, 2048, 2048)).resize((1024, 574)))
if tiles:
    sheet = Image.new("RGB", (2048, 574 * ((len(tiles) + 1) // 2)))
    for n, t in enumerate(tiles):
        sheet.paste(t, ((n % 2) * 1024, (n // 2) * 574))
    sheet.save(OUT / "markings_sheet.jpg", quality=80)
    print("sheet:", OUT / "markings_sheet.jpg")
