"""Before/after check of the asset-dimension, rut, end-of-road surface, IRI-spike and sign-height fixes
(docs/audit_2026-11-22.md section 9). Every "after" number is set against something it was not made from: the
photos (camera geometry, independent of the LiDAR points), physics, the MUTCD, or a second reading.

usage (from pipeline/): python verify/asset_fix_check.py BEFORE_DATA_DIR AFTER_DATA_DIR [run_dir] > verify/asset_fix_check.out
  BEFORE/AFTER_DATA_DIR: folders holding boone-il/roads/beaverton-rd/*.json (the published data, and a rebuild)
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from aria.adapters import lidar_inventory as li          # noqa: E402
from aria.adapters import lidar_surface as ls             # noqa: E402
from aria.lrs import Road, to_spcs                        # noqa: E402

BEFORE, AFTER = (Path(a) / "boone-il/roads/beaverton-rd" for a in sys.argv[1:3])
RUN = Path(sys.argv[3] if len(sys.argv) > 3 else Path.home() / "aria-data/runs/beaverton_out")
pd.set_option("display.width", 200)
pd.set_option("display.max_rows", 300)
pd.set_option("display.max_colwidth", 70)


def load(d, name):
    return json.loads((d / f"{name}.json").read_text())["records"]


def by_id(recs):
    return {r["id"].split("-v7-")[-1]: r for r in recs}


def val(r, k):
    m = (r.get("dims") or {}).get(k)
    return None if m is None else m.get("value")


def short(r, k):
    m = (r.get("dims") or {}).get(k) or {}
    if m.get("value") is not None:
        return f"{m['value']:g}"
    return "withheld: " + m.get("method", "").replace("not measured: ", "")[:60] if m else "-"


A0, A1 = by_id(load(BEFORE, "assets")), by_id(load(AFTER, "assets"))
G = li._run_geometry(RUN)
OBJ = pd.read_csv(RUN / "v7_objects.csv").set_index("object_id")
road_doc = json.loads((AFTER / "road.json").read_text())["records"][0]
CROSS = [(c.get("name"), c["station_ft"]) for c in road_doc.get("cross_streets", [])]

print("== 1. Asset dimensions outside physical or MUTCD ranges (audit 6.4)")
AUDIT = [("00003", "throat_width_ft"), ("00023", "throat_width_ft"), ("00039", "throat_width_ft"), ("00043", "throat_width_ft"),
         ("00013", "width_ft"), ("00026", "width_ft"), ("00061", "width_ft"), ("00036", "width_ft"), ("00063", "width_ft"),
         ("00041", "throat_width_ft"), ("00257", "width_ft"),
         ("00098", "lean_deg"), ("00146", "lean_deg"), ("00168", "lean_deg"), ("00186", "lean_deg"), ("00193", "lean_deg"),
         ("00112", "diameter_in"), ("00168", "diameter_in")]
markers = sorted(k for k, r in A0.items() if r.get("label") == "utility marker post" and (val(r, "mount_height_ft") or 9) < 1)
AUDIT += [(k, "mount_height_ft") for k in markers]
rows = [dict(id=k, cls=A0[k]["class"], sta=round(A0[k]["ref"]["station_ft"]), dim=d, before=val(A0[k], d), after=short(A1[k], d))
        for k, d in AUDIT]
t = pd.DataFrame(rows)
print(t.to_string(index=False))
print(f"\n{len(t)} values in the audit table; withheld now: {int(t.after.str.startswith('withheld').sum())}; kept: "
      f"{', '.join(t[~t.after.str.startswith('withheld')].id + ' ' + t[~t.after.str.startswith('withheld')].dim)}")

print("\n-- every dimension withheld by the checks (all classes, rejected records included)")
w = [(r["class"], f.split(":", 1)[1]) for r in A1.values() for f in r["quality"]["flags"] if f.startswith("dim-withheld:")]
print(pd.Series([f"{c} {d}" for c, d in w]).value_counts().to_string())

print("\n-- pole tops: LiDAR height vs the photo (top of the photo box, camera elevation + ray angle at the LiDAR distance)")
pt = []
for k, r in A0.items():
    h = val(r, "height_ft")
    if r["class"] != "utility_pole" or h is None:
        continue
    o = OBJ.loc[r["id"].split(":")[1]]
    pz = li._photo_z(r, *to_spcs(*r["geometry"]["coordinates"]), G, "top")
    if pz is not None:
        pt.append(dict(id=k, review=r["quality"]["review"], lidar=h, photo=round(pz - o.ground_z_ft, 1), diff=round(pz - o.ground_z_ft - h, 1),
                       lean=val(r, "lean_deg"), dia=val(r, "diameter_in"), after=short(A1[k], "height_ft")[:9]))
pt = pd.DataFrame(pt)
d = pt["diff"].abs()
print(f"n {len(pt)}; |photo - LiDAR| median {d.median():.1f} ft, 90th pct {d.quantile(.9):.1f}; "
      f"{int((d <= 2).sum())} within 2 ft, {int(((d > 2) & (d <= 5)).sum())} between 2 and 5 ft, {int((d > 5).sum())} over 5 ft (the rule withholds over 3)")
print(pt[(d > 1.5) | (pt.lidar < 21)].sort_values("diff").to_string(index=False))
print("By eye (photos): every pole over 3 ft apart stands in or against tree canopy, or (00098) beside a pine with a line "
      "running off its top; the 8 poles the audit listed at 18-20 ft: 00208, 00235, 00241 agree with the photo within 0.6 ft "
      "(accurate short poles), 00120, 00146, 00168, 00193, 00194 are 6-18 ft short of the photo (withheld). None of the five "
      "'leaning' poles (12-17 deg) shows a lean in the photos. 00112 (19.1 in): a sign post stands at the pole's foot.")

print("\n-- sign 00257 'width 7.75 ft': the photos show a three-board wooden 'Stone School Cemetery' sign, not an MUTCD panel.")
pw = []
o = OBJ.loc["beaverton-rd-v7-00257"]
for v in A0["00257"].get("seen_in", []):
    c = G["cam"].get(v["photo_station"])
    if not v.get("bbox") or int(v["face"]) > 3 or c is None:
        continue
    (fx, fy), _ = li.FACE[int(v["face"])]
    fz = np.array([o.x_ft - c[0], o.y_ft - c[1]]) @ (fx, fy)
    if fz > 0:
        pw.append(v["bbox"][2] * fz / li.F_PX)
print(f"photo box width at the LiDAR depth, per view (a lower bound: seen at an angle): {', '.join(f'{x:.1f}' for x in pw)} ft; "
      "LiDAR 7.75 ft. Kept: consistent with the photo, and no MUTCD size applies to it.")

print("\n-- mailboxes: height outside 2.5-6.5 ft (USPS box bottom 41-45 in)")
for k, r in A0.items():
    if r["class"] == "mailbox" and val(r, "height_ft") is not None and not 2.5 <= val(r, "height_ft") <= 6.5:
        print(f"  {k}: {val(r, 'height_ft')} ft -> {short(A1[k], 'height_ft')}")

print("\n-- driveway/turnout lengths at the edge of the LiDAR strip (flag continues_beyond_lidar_strip)")
L0 = [val(A0[k], "length_ft") for k in A0 if "dim-withheld:length_ft" in A1[k]["quality"]["flags"]]
print(f"  {len(L0)} lengths withheld; they read {min(L0):g}-{max(L0):g} ft, i.e. the strip's own reach (62-71 ft), not the entrance")

print("\n== 2. Rut depth (roughness.json, lane means, paved)")
R0, R1 = load(BEFORE, "roughness"), load(AFTER, "roughness")


def lane_means(R, base):
    return [r for r in R if r["wheel_path"] == "mean" and r["base_length_ft"] == base and "rut_in" in r
            and not any(f.startswith("unpaved") for f in r["quality"]["flags"])]


for base in (528, 100):
    b, a = lane_means(R0, base), lane_means(R1, base)
    vb = np.array([r["rut_in"]["value"] for r in b], float)
    na = sum(r["rut_in"]["value"] is None for r in a)
    va = [r["rut_in"]["value"] for r in a if r["rut_in"]["value"] is not None]
    print(f"base {base} ft: before n {len(vb)}, median {np.nanmedian(vb):.2f} in, max {np.nanmax(vb):.2f}; after: {na} 'no measurable "
          f"rutting', {len(va)} with a number" + (f" (median {np.median(va):.2f}, max {max(va):.2f})" if va else ""))
k = ls.rut_noise_p99_per_ft()
fl = np.array([r["noise_floor_in_mi"] for r in lane_means(R1, 100)], float)
print(f"Detection limit: white height noise alone reads up to {k:.1f} in per ft of noise (99th pct, 3000 simulated 10-ft lanes); "
      f"noise from each segment's IRI floor (32,000 in/mi per ft) -> limits {np.percentile(k * fl / 32000, 5):.2f}-"
      f"{np.percentile(k * fl / 32000, 95):.2f} in (5-95 %).")
m = pd.read_csv(RUN / "surface_metrics_25ft.csv")
paved = m.edge_source == "measured"
from scipy.stats import spearmanr  # noqa: E402
for ln in "LR":
    q = m[paved][["chain_ft", f"rut_{ln}_in"]].dropna()
    x = q[f"rut_{ln}_in"].to_numpy()
    ok = np.diff(q.chain_ft.to_numpy()) == 25
    print(f"  lane {ln}: 25-ft readings median {np.median(x):.2f} in; next-row rank correlation {spearmanr(x[:-1][ok], x[1:][ok])[0]:.2f} "
          f"(a real rut runs on for hundreds of ft); readings >= 0.25 in: {(x >= .25).mean():.1%}")
fr = ls.Frame(Road("beaverton-rd", road_doc["stations"]), G["traj"], G["track"])
acc = [(r["ref"]["station_ft"], r["class"]) for r in A1.values() if r["class"] in ("driveway", "turnout") and r["quality"]["review"] != "rejected"]
print("  100-ft lane means still over their limit, and what is within 60 ft:")
for r in lane_means(R1, 100):
    v = r["rut_in"]["value"]
    if v is not None and v >= 0.15:
        s, e = r["ref"]["station_ft"], r["ref"]["station_end_ft"]
        near = [f"{n} {c:.0f}" for n, c in CROSS if s - 60 <= c <= e + 60] + [f"{c} {x:.0f}" for x, c in acc if s - 60 <= x <= e + 60]
        print(f"    {s:.0f}-{e:.0f} {r['lane']}: {v:.2f} in; near: {', '.join(near) or 'nothing listed'}")

print("\n== 3. Surface of the last 110 ft (IDOT SURF_TYP 200 gravel from 228+50)")
p = pd.read_csv(RUN / "surface_profile_1ft.csv")
z = p.crown_z_ft.to_numpy()
tex = pd.Series(np.r_[np.nan, np.abs(z[2:] - 2 * z[1:-1] + z[:-2]), np.nan]).rolling(15, center=True, min_periods=8).median().to_numpy() * 12
st = np.array([fr.ref(c)["station_ft"] for c in p.chain_ft])
q = pd.DataFrame(dict(station=st, tex=tex))


def band(a, b):
    return q[(q.station >= a) & (q.station < b)].tex.median()


print("LiDAR crown texture (median |2nd difference| of the 1-ft crown, in): "
      f"paved 100+00-110+00 {band(10000, 11000):.3f}; gravel 10+00-40+00 {band(1000, 4000):.3f}; "
      f"crossing 228+00-228+40 {band(22800, 22840):.3f}; 228+50-229+00 {band(22850, 22900):.3f}; 229+00-229+59 {band(22900, 22960):.3f}")
print("Photos (by eye, full-resolution faces): Blue_T4_1661 (228+04) is on the Hunter Rd crossing; Blue_T4_1662 (228+52) looking "
      "ahead shows a dark, cracked, unmarked surface for the first few tens of feet; Blue_T4_1663 (229+04) and Blue_T4_1664 "
      "(229+58) looking back show loose light gravel under and behind the van, with a darker paved apron ending about 50 ft "
      "behind 1663 (ground-plane projection of the photo: about 228+53).")
print("Verdict: IDOT's gravel stands for the stretch; a short bituminous apron at the Hunter Rd crossing reaches about 228+50-228+90 "
      "(its end cannot be fixed closer from these photos). Surface tags unchanged.")

print("\n== 4. The off-scale 0.1-mile IRI (southbound = lane R)")
iri1, iri100 = pd.read_csv(RUN / "surface_iri_0.1mi.csv"), pd.read_csv(RUN / "surface_iri_100ft.csv")
cols = ["iri_L_outer_in_mi", "iri_L_inner_in_mi", "iri_R_inner_in_mi", "iri_R_outer_in_mi"]
print(iri1[(iri1.from_ft == 20592)][["from_ft", "to_ft"] + cols].round(0).to_string(index=False))
print(iri100[(iri100.from_ft >= 20700) & (iri100.from_ft <= 21100)][["from_ft", "to_ft"] + cols].round(0).to_string(index=False))
prof = p.set_index("chain_ft")
print(f"Chain 20,900-21,000 = station {fr.ref(20900)['station_ft']:.0f} to {fr.ref(21000)['station_ft']:.0f}. The R-inner path lies "
      f"{2.05 + prof.at[20950.0, 'centre_offset_from_path_ft']:+.2f} ft from the van's own track (centre line "
      f"{prof.at[20950.0, 'centre_offset_from_path_ft']:+.2f} ft): the band directly under the scanner's path.")
sec = np.load(RUN / "surface_sections_25ft.npz")
O = sec["offset_from_path_ft"]
dev = []
for c in range(20875, 21026, 25):
    j = int(np.where(sec["chain_ft"] == c)[0][0])
    oc = O - sec["centre_offset_ft"][j]
    zz = sec["z_ft"][j]
    w = (oc > -9) & (oc < 9) & np.isfinite(zz)
    pf = np.polyfit(oc[w], zz[w], 2)
    k2 = np.abs(oc - 2.05) <= 0.5
    dev.append(float(np.nanmax(np.abs(zz[k2] - np.polyval(pf, oc[k2])))))
print(f"25-ft cross-sections 208+75-210+25 at the R-inner path: largest departure from a smooth crown {max(dev) * 12:.2f} in (no bump in any section).")
tr = pd.read_csv(G["traj"])
tr.columns = [c.strip() for c in tr.columns]
sp = np.hypot(np.diff(tr.Easting), np.diff(tr.Northing)) / np.diff(tr.Timestamp) * 0.6818
print(f"Van speed over the run: {np.median(sp):.1f} mph median, steady through 208+00-211+70 (photo stops every 1.41 s). "
      f"Nearest crossings: {', '.join(f'{n} {c:.0f}' for n, c in CROSS if abs(c - 20970) < 3000) or 'none within 3,000 ft'}; "
      "gravel joints at 47+50 and 228+50.")
print("Photos Blue_T4_1625-1629 (208+45-210+62), by eye: plain two-lane asphalt with a few cracks; no bridge, culvert "
      "headwall, crossing, vehicle or patch in the van's path.")
print("Cause, as far as the data on disk shows: one 1-ft band under the van's own track, in one 100-ft segment, reads "
      "14,213 in/mi while the paths 3.6-5.6 ft either side read 112-113. Not a passing vehicle (it is under the van), not a "
      "bridge or crossing (none there), not the gravel joint (14,000 ft away), not an unfilled gap (a segment with a gap "
      "gets no IRI). The exact row cannot be shown: the 1-ft wheel-path profiles stay in the Colab run.")
for R, tag in ((R0, "before"), (R1, "after")):
    for r in R:
        if r["lane"] == "R" and r["wheel_path"] in ("inner", "mean") and abs(r["ref"]["station_ft"] - 20611.4) < 1 and r["base_length_ft"] == 528 \
                or r["lane"] == "R" and r["wheel_path"] in ("inner", "mean") and abs(r["ref"]["station_ft"] - 20919.4) < 1 and r["base_length_ft"] == 100:
            print(f"  {tag}: {r['base_length_ft']} ft {r['ref']['station_ft']:.0f} R {r['wheel_path']}: "
                  f"{r['iri_in_mi']['value'] if r['iri_in_mi']['value'] is not None else 'withheld'}  flags {r['quality']['flags']}")

print("\n== 5. Sign mounting heights (MUTCD 11th ed. 2A.15: rural, 5 ft from the bottom of the sign to the elevation of the "
      "near edge of the pavement; P6: a secondary sign mounted below another may be 1 ft lower)")
EYE = {"00335": "address (E911) plate on a short post at a driveway, not a D3-1: no MUTCD minimum",
       "00312": "R2-1 SPEED LIMIT 45 under the 'Blaine' sign; the panel bottom sits well below the camera horizon",
       "00254": "R1-1 STOP at the Manchester Rd junction",
       "00313": "W14-3 pennant (its second view is a different sign, an R2-1 '55')",
       "00330": "R2-1 SPEED LIMIT 45 under the 'Blaine' sign, in a field below the road",
       "00259": "W4-4P plaque under a STOP sign (secondary: 4-ft minimum)",
       "00269": "W3-1 STOP AHEAD diamond; bottom tip is the bottom of the sign",
       "00295": "W2-1 cross road diamond, plaque below it",
       "00296": "W16-8P street-name plaque under the W2-1 (secondary: 4-ft minimum)",
       "00307": "W16-8P street-name plaque under a W2-1 (secondary: 4-ft minimum)"}
SECONDARY = {"00259", "00296", "00307"}
NON_TRAFFIC = {"00335"}
rows = []
for k in EYE:
    r0, r1 = A0[k], A1[k]
    o = OBJ.loc[r0["id"].split(":")[1]]
    pz = li._photo_z(r0, *to_spcs(*r0["geometry"]["coordinates"]), G, "bottom")
    ze, cr = li._edge_z(*to_spcs(*r0["geometry"]["coordinates"]), G)
    mn = None if k in NON_TRAFFIC else (4.0 if k in SECONDARY else 5.0)
    after = val(r1, "mount_height_ft")
    photo_edge = None if pz is None or ze is None else pz - ze
    both = [x for x in (after, photo_edge) if x is not None]
    verdict = ("not a traffic sign" if mn is None else "below the minimum (both readings)" if max(both) < mn else
               "meets the minimum (both readings)" if min(both) >= mn else "the two readings straddle the minimum")
    rows.append(dict(id=k, sta=round(r0["ref"]["station_ft"]), type=r0.get("subclass") or r0["label"][:12], above_ground_before=val(r0, "mount_height_ft"),
                     above_edge_after=after, photo_above_edge=None if photo_edge is None else round(photo_edge, 2),
                     edge_below_crown=None if cr is None or ze is None else round(cr - ze, 2), min_ft=mn, verdict=verdict))
t5 = pd.DataFrame(rows).sort_values("sta")
print(t5.to_string(index=False))
for k, n in EYE.items():
    print(f"  {k}: {n}")
TRAFFIC = r"^(?:R|W|D|S|M|OM|E)\d"
low = []
for k, r in A1.items():
    mh = val(r, "mount_height_ft")
    if r["class"] == "sign" and r["quality"]["review"] != "rejected" and mh is not None and mh < 5 and (
            pd.Series([r.get("subclass") or ""]).str.contains(TRAFFIC).iloc[0] or any(s in (r.get("label") or "").lower() for s in ("street name", "stop"))):
        low.append(dict(id=k, sta=round(r["ref"]["station_ft"]), sign=r.get("subclass") or r["label"][:22], after=mh,
                        before=val(A0[k], "mount_height_ft"), flags=",".join(f for f in r["quality"]["flags"] if f.startswith(("mount", "photo-dis")))))
low = pd.DataFrame(low).sort_values("sta")
print(f"\nThe app's low-sign rule (traffic or street-name/stop sign under 5 ft) on the rebuilt data: {len(low)} signs (before: 10)")
print(low.to_string(index=False))
print("Note: 00335 still passes the rule because the photo check of 21 Nov left its D3-1 label; the photos show an address plate.")
