"""Elevations and horizontal position against an outside reference: the USGS 3DEP 1-m DEM (bare earth, NAVD88 m).

1. Crown elevation every 100 ft (profile.json) against the DEM at the same point.
2. Horizontal: at 24 cross-sections (sections.json, every ~950 ft), slide the DEM's cross-section sideways to the
   shift that best matches our LiDAR section (ditches and crown are strong features); a consistent shift would mean
   our positions are offset across the road.
3. Along the road: slide the DEM's crown profile along the road against ours (grade breaks).

usage (from pipeline/): python verify/elevation_check.py
"""
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.lrs import Road, to_lonlat  # noqa: E402

D = HERE.parent / "data/boone-il/roads/beaverton-rd"
URL = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples"
M2FT = 3937 / 1200          # US survey ft


def dem(lonlat):
    out = []
    for s in range(0, len(lonlat), 200):
        g = {"points": [[round(a, 7), round(b, 7)] for a, b in lonlat[s:s + 200]], "spatialReference": {"wkid": 4326}}
        q = urllib.parse.urlencode(dict(geometry=json.dumps(g), geometryType="esriGeometryMultipoint", returnFirstValueOnly="true",
                                        interpolation="RSP_BilinearInterpolation", f="json"))
        for attempt in range(6):
            try:
                r = json.load(urllib.request.urlopen(URL, q.encode(), timeout=120))
                break
            except Exception:
                time.sleep(10)
        v = {x["locationId"]: float(x["value"]) * M2FT if x["value"] not in ("NoData", None) else np.nan for x in r["samples"]}
        out += [v.get(i, np.nan) for i in range(len(g["points"]))]
    return np.array(out)


road = Road("beaverton-rd", json.loads((D / "road.json").read_text())["records"][0]["stations"])
prof = pd.DataFrame(json.loads((D / "profile.json").read_text())["records"])
pts = prof[prof.station_ft % 100 < 25].copy()
pts["lonlat"] = [road.point(s) for s in pts.station_ft]
pts["dem"] = dem(list(pts.lonlat))
pts["d"] = pts.crown_z_ft - pts.dem
print("1. crown (LiDAR) - DEM, ft, every 100 ft: n %d, median %+.2f, IQR %+.2f to %+.2f, 5-95%% %+.2f to %+.2f"
      % (pts.d.notna().sum(), pts.d.median(), pts.d.quantile(.25), pts.d.quantile(.75), pts.d.quantile(.05), pts.d.quantile(.95)))
pts["stretch"] = pd.cut(pts.station_ft, [0, 4750, 22830, 23000], labels=["gravel N", "asphalt", "gravel S"])
print(pts.groupby("stretch", observed=True).d.describe()[["count", "50%", "std", "min", "max"]].round(2).to_string())
print("   trend along the road (ft per mile): %+.3f" % (np.polyfit(pts.station_ft, pts.d, 1)[0] * 5280))
ps = json.loads((D / "photo_stations.json").read_text())["records"]
tr = pd.read_csv(Path.home() / "aria-data/runs/beaverton_out/beaverton_T4.csv")
tr.columns = [c.strip() for c in tr.columns]
tz = dict(zip(tr.Title.str.lower(), tr.Elevation))
pst = np.array([p["ref"]["station_ft"] for p in ps]); ch = np.interp(pst, prof.station_ft, prof.crown_z_ft)
cam = np.array([tz[p["id"]] for p in ps]); pel = np.array([p["elevation_ft"] for p in ps])
print("   trajectory (camera) above LiDAR crown: median %.2f ft; portal photo_stations elevation_ft is %.2f ft below the trajectory"
      % (np.median(cam - ch), np.median(cam - pel)))

sec = json.loads((D / "sections.json").read_text())["records"]
pick = sec[::max(1, len(sec) // 24)]
shifts = []
for r in pick:
    p = np.array(r["points"])
    o = np.arange(-50, 50.1, 2.0)
    zl = np.interp(o, p[:, 0], p[:, 1], left=np.nan, right=np.nan)
    st, off0 = r["ref"]["station_ft"], r["ref"].get("offset_ft", 0.0)
    oo = np.arange(-62, 62.1, 1.0)
    zd = dem([road.point(st, off0 + v) for v in oo])
    best, bs = None, np.inf
    for sh in np.arange(-10, 10.1, 0.5):
        zz = np.interp(o + sh, oo, zd)
        ok = np.isfinite(zl) & np.isfinite(zz)
        if ok.sum() < 30:
            continue
        e = zl[ok] - zz[ok]
        rms = np.sqrt(np.mean((e - e.mean()) ** 2))
        if rms < bs:
            bs, best = rms, sh
    shifts.append(dict(station=st, shift_ft=best, rms_ft=bs))
S = pd.DataFrame(shifts)
print("\n2. cross-section shift that best matches the DEM (positive = DEM features lie right of ours), ft")
print(S.round(2).to_string(index=False))
print("   median %+.1f ft, IQR %+.1f to %+.1f; median residual RMS %.2f ft" % (S.shift_ft.median(), S.shift_ft.quantile(.25), S.shift_ft.quantile(.75), S.rms_ft.median()))

st = np.arange(prof.station_ft.min() + 200, prof.station_ft.max() - 200, 20.0)
zl = np.interp(st, prof.station_ft, prof.crown_z_ft)
best = []
dz = dem([road.point(s) for s in np.arange(st[0] - 100, st[-1] + 100.1, 10.0)])
sd = np.arange(st[0] - 100, st[-1] + 100.1, 10.0)
for sh in np.arange(-60, 60.1, 2.0):
    zz = np.interp(st + sh, sd, dz)
    e = zl - zz
    best.append((np.sqrt(np.mean((np.diff(e)) ** 2)), sh))
print("\n3. along-road shift that best matches the DEM's crown profile: %+.0f ft (RMS of slope mismatch %.3f ft per 20 ft)" % (min(best)[1], min(best)[0]))
pts.drop(columns="lonlat").to_csv(HERE / "verify/elevation_check.csv", index=False)
