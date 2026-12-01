"""Adapter: the lidar inventory (aria-data/lidar final_assets.csv or v7_objects.csv) -> assets with measured dimensions.

Positions and dimensions come from the LiDAR points behind each photo mask. Repeatability between drives is about
0.1 ft (v7_repeat.py, poles on Caledonia Rd; the same sensor and method, not re-measured per road). That is precision
on another road, not this record's accuracy, so no record carries a position uncertainty; it stays in the validation
block with its scope, and every record is flagged absolute-accuracy-unverified.
Road lines in the same file belong to the markings dataset and are skipped here.
"""
import json
import math
import re
from pathlib import Path

import pandas as pd

from ..store import provenance, write_dataset

CLASS = {"utility pole": "utility_pole", "light pole": "light_pole", "mailbox": "mailbox", "driveway": "driveway",
         "field entrance": "driveway", "turnout": "turnout", "guardrail run": "guardrail", "culvert": "culvert",
         "delineator": "delineator"}


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) else f


def _m(v, unit, scale=1.0, unc=None, method="lidar"):
    """unc only where it has been measured; otherwise none is claimed."""
    x = _num(v)
    m = {"value": None if x is None else round(x * scale, 2), "unit": unit, "method": method}
    if x is not None and unc is not None:
        m["uncertainty"] = {"value": unc, "level": "1-sigma"}
    return m


def records(df, road, views=None):
    out = []
    for r in df.itertuples(index=False):
        t = str(getattr(r, "asset_type", getattr(r, "cls", "")))
        status = str(getattr(r, "status", ""))
        if status == "rejected" or t.startswith("road line"):
            continue
        sub = None
        if t.startswith("sign"):
            cls = "sign"
            m = re.match(r"sign: ([A-Z]+\d*-?\d*[A-Z]?)\b", t)
            sub = m.group(1) if m and m.group(1) != "other" else None
        else:
            cls = CLASS.get(t)
        if cls is None:
            continue
        lon, lat = _num(r.lon), _num(r.lat)
        if lon is None or lat is None:
            continue
        st, off = road.locate(lon, lat)
        photo_only = status.startswith("photo_only")
        g = getattr
        if cls in ("utility_pole", "light_pole"):
            dims = {"height_ft": _m(g(r, "height_ft", None), "ft"), "diameter_in": _m(g(r, "diameter_ft", None), "in", 12),
                    "lean_deg": _m(g(r, "lean_deg", None), "deg")}
        elif cls == "sign":
            dims = {"mount_height_ft": _m(g(r, "mount_height_ft", None), "ft"), "sign_size_in": _m(g(r, "standard_size_in", None), "in"),
                    "width_ft": _m(g(r, "panel_width_ft", None), "ft")}
        elif cls == "mailbox":
            dims = {"height_ft": _m(g(r, "height_ft", None), "ft")}
        elif cls in ("driveway", "turnout"):
            dims = {"throat_width_ft": _m(g(r, "throat_width_ft", None), "ft"), "length_ft": _m(g(r, "length_ft", None), "ft"),
                    "width_ft": _m(g(r, "width_ft", None), "ft")}
        else:
            dims = {"length_ft": _m(g(r, "length_ft", None), "ft")}
        e = _num(g(r, "offset_from_edge_ft", None))
        dims["offset_from_edge_ft"] = ({"value": round(e, 1), "unit": "ft", "method": "to the pavement edge drawn from the photo masks"}
                                       if e is not None else {"value": None, "unit": "ft", "method": "pavement edge (pending)"})
        flags = ["position-from-photos"] if photo_only else ["position-from-lidar", "absolute-accuracy-unverified"]
        if status == "check":
            flags.append("needs-check")
        for f in str(g(r, "flags", "") or "").split(";"):
            if f and f != "nan":
                flags.append(f.replace("_", "-"))
        ed = _num(g(r, "edge_lidar_diff_ft", None))
        if ed is not None and abs(ed) > 1.0:
            flags.append("edge-disagrees-with-lidar")
        pr = g(r, "photo_review", None)
        if isinstance(pr, str) and pr:
            flags.append(f"photo-review:{pr}")
        rec = {"id": f"{road.id}:{g(r, 'asset_id', g(r, 'object_id', len(out)))}", "class": cls,
               "ref": road.ref(st, off), "geometry": {"type": "Point", "coordinates": [round(lon, 7), round(lat, 7)]},
               "label": t, "dims": dims,
               "quality": {"review": "unreviewed", "confidence": _num(g(r, "max_conf", None)),
                           "flags": flags}}
        if sub:
            rec["subclass"] = sub
        seen = views.get(str(g(r, "asset_id", ""))) if views else None
        if seen:
            rec["seen_in"] = seen
        out.append(rec)
    return out


def _views(path, export=None, keep=8):
    """object id -> the photo views it was measured from (v7_views.csv beside the inventory), best score first;
    with the engine export, each view also gets its mask's box so the photo can outline the object."""
    if not path.exists():
        return {}
    boxes = {}
    if export:
        for f in Path(export, "annotations").glob("*.json"):
            for a in json.loads(f.read_text())["annotations"]:
                boxes[f"{f.stem}:{a['id']}"] = [round(float(x), 1) for x in a["bbox"]]
    v = pd.read_csv(path, low_memory=False).dropna(subset=["object_id"]).sort_values("conf", ascending=False)
    out = {}
    for oid, g in v.groupby("object_id"):
        out[oid] = []
        for r in g.head(keep).itertuples():
            s = {"photo_station": str(r.station).lower(), "face": int(r.face), "score": round(float(r.conf), 3),
                 "mask": f"{r.family}.json#ann={str(r.det_id).split(':')[-1]}"}
            if r.det_id in boxes:
                s["bbox"] = boxes[r.det_id]
            out[oid].append(s)
    return out


MUTCD = re.compile(r"^([A-Z]\d+-\d+[A-Z]?P?)\b")


def apply_review(recs, path):
    """A review file (asset_id, verdict, new_class, new_label, note, reviewed_by, reviewed_on) -> quality.review etc.
    "unsure" keeps the record unreviewed and only adds the note; a class change keeps the old class in the flags."""
    rv = pd.read_csv(path, dtype=str, keep_default_na=False).set_index("asset_id")
    n = 0
    for r in recs:
        if r["id"] not in rv.index:
            continue
        v = rv.loc[r["id"]]
        q = r["quality"]
        if v.note:
            q["note"] = v.note if v.verdict != "unsure" else f"Could not be decided from the photos: {v.note}"
        if v.verdict == "unsure":
            continue
        q["review"], q["reviewed_by"], q["reviewed_on"] = v.verdict, v.reviewed_by, v.reviewed_on
        if v.verdict == "corrected":
            if v.new_class and v.new_class != r["class"]:
                q["flags"].append(f"reclassified-from:{r['class']}")
                r["class"] = v.new_class
            if v.new_label:
                r["label"] = v.new_label
                m = MUTCD.match(v.new_label)
                if m:
                    r["subclass"] = m.group(1)
                else:
                    r.pop("subclass", None)
        n += 1
    return n


EDGE_WIN, EDGE_REJECT, EDGE_GAP, NEAR_FT = 9, 2.0, 50.0, 30.0
EDGE_HOW = ("to the pavement edge on its side: the photo masks' edge on this road's centre line, running median over "
            "+-100 ft (readings over 2 ft off it dropped: driveway aprons, cross roads), LiDAR edge where the masks have none")


def edge_model(run_dir, road):
    """(station, side) -> distance of the through-road pavement edge from the centre line, ft, and its LiDAR check."""
    import json
    import numpy as np
    from pyproj import Transformer
    run_dir = Path(run_dir)
    st = pd.read_csv(run_dir / "road_lines_steps.csv")
    st = st[st.kind == "pavement edge"]
    loc = [road.locate_xy(x, y) for x, y in zip(st.x_ft, st.y_ft)]
    m = pd.DataFrame({"st": [a for a, _ in loc], "off": [b for _, b in loc]})
    lid = []
    to_xy = Transformer.from_crs(4326, 3435, always_xy=True)
    gj = run_dir / "lidar_edges.geojson"
    for f in (json.loads(gj.read_text())["features"] if gj.exists() else []):
        if f["properties"].get("kind") == "pavement edge" and f["geometry"]["coordinates"]:
            ll = np.asarray(f["geometry"]["coordinates"], float)
            for x, y in zip(*to_xy.transform(ll[:, 0], ll[:, 1])):
                lid.append(road.locate_xy(x, y))
    L = pd.DataFrame(lid, columns=["st", "off"]) if lid else pd.DataFrame(columns=["st", "off"])
    sides = {}
    for side, sign in (("L", -1), ("R", 1)):
        q = m[np.sign(m.off) == sign].sort_values("st").assign(v=lambda d: d.off.abs())
        med = q.v.rolling(EDGE_WIN, center=True, min_periods=3).median()
        q = q[(q.v - med).abs() <= EDGE_REJECT]
        q = q.assign(v=q.v.rolling(EDGE_WIN, center=True, min_periods=3).median())
        l = L[np.sign(L.off.astype(float)) == sign].sort_values("st").assign(v=lambda d: d.off.abs())
        sides[side] = (q.st.to_numpy(float), q.v.to_numpy(float), l.st.to_numpy(float), l.v.to_numpy(float))

    def at(station, side):
        ms, mv, ls, lv = sides[side]
        lid_v = float(np.interp(station, ls, lv)) if len(ls) and np.min(np.abs(ls - station)) <= EDGE_GAP else None
        if len(ms) and np.min(np.abs(ms - station)) <= EDGE_GAP:
            return float(np.interp(station, ms, mv)), lid_v
        return lid_v, lid_v
    return at


EDGE_HOW_SECTIONS = ("to the published pavement edge on its side (sections.json: LiDAR edge-line paint + 0.45 ft, the asphalt width "
                     "measured with the paint as a ruler in the photos), interpolated between the 25-ft sections")


def painted(r):
    """A section whose edge was placed from the edge-line paint. At cross streets and on gravel there is no paint and the
    section's edge follows the cross road's flare, so objects there keep the old edge model (which drops aprons)."""
    return not ({"edge-no-paint", "edges-assumed"} & set((r.get("quality") or {}).get("flags") or []))


def section_edges(sections, fallback):
    """(station, side) -> the published pavement edge (the one every roadside number uses), with the old model's LiDAR
    value kept for the disagreement check; the old model only where no section edge lies within EDGE_GAP."""
    import numpy as np
    pts = {k: sorted((r["ref"]["station_ft"], abs(float(r["pavement_edge_ft"][k]))) for r in sections if painted(r)
                     and isinstance((r.get("pavement_edge_ft") or {}).get(k), (int, float))) for k in "LR"}

    def at(station, side):
        old, lid = fallback(station, side)
        p = pts[side]
        if p:
            xs = np.array([a for a, _ in p]); vs = np.array([v for _, v in p])
            if np.min(np.abs(xs - station)) <= EDGE_GAP:
                return float(np.interp(station, xs, vs)), lid, True
        return old, lid, False
    return at


def apply_edges(recs, road, run_dir, cross_streets=(), sections=None):
    """Distance from each object to the through-road edge; none for driveways and turnouts (their point is at the edge)."""
    old = edge_model(run_dir, road)
    at = section_edges(sections, old) if sections else (lambda s, sd: (*old(s, sd), False))
    access = [(r["ref"]["station_ft"], r["ref"].get("side")) for r in recs
              if r["class"] in ("driveway", "turnout") and r["quality"]["review"] != "rejected"]
    for r in recs:
        r["quality"]["flags"] = [f for f in r["quality"]["flags"] if f != "edge-disagrees-with-lidar"]
        if r["class"] in ("driveway", "turnout"):
            r["dims"].pop("offset_from_edge_ft", None)
            continue
        if "position-from-photos" in r["quality"]["flags"]:
            r["dims"]["offset_from_edge_ft"] = {"value": None, "unit": "ft", "method": "not measured: position from the photos only"}
            continue
        st_, off = r["ref"]["station_ft"], r["ref"].get("offset_ft")
        side = "R" if (off or 0) >= 0 else "L"
        e, lid, published = at(st_, side)
        if off is None or e is None:
            r["dims"]["offset_from_edge_ft"] = {"value": None, "unit": "ft", "method": "no pavement edge found within 50 ft"}
            continue
        r["dims"]["offset_from_edge_ft"] = {"value": round(abs(off) - e, 1), "unit": "ft", "method": EDGE_HOW_SECTIONS if published else EDGE_HOW}
        if lid is not None and abs(e - lid) > 1.0:
            r["quality"]["flags"].append("edge-disagrees-with-lidar")
        if any(abs(s - st_) <= NEAR_FT and sd == side for s, sd in access) or any(abs(c - st_) <= NEAR_FT for c in cross_streets):
            r["quality"]["flags"].append("near-driveway-or-crossing")


# ---- dimension checks (docs/audit_2026-11-22.md 6.4 and 9): every value is either accurate as far as a second
# measurement can tell, flagged, or withheld as not measured. Nothing is replaced by an estimate.
F_PX = 1024.0                                         # cube face 2048 px, 90 degrees: focal length in pixels
FACE = {0: ((-1, 0), (0, 1)), 1: ((0, 1), (1, 0)), 2: ((1, 0), (0, -1)), 3: ((0, -1), (-1, 0))}  # forward, right (E, N)
POLE_PHOTO_FT = 3.0      # LiDAR pole top vs photo top: beyond this the LiDAR trace followed branches or wires
SIGN_PHOTO_FT = 1.0      # LiDAR panel bottom vs photo panel bottom
LEAN_MAX, DIA_MAX_IN = 10.0, 18.0
THROAT_MIN, STRIP_MAX, PHOTO_W_MAX = 6.0, 60.0, 80.0
SIGN_DIMS = ("mount_height_ft", "sign_size_in", "width_ft")
MUTCD_HOW = ("bottom of the sign above the near edge of the pavement (MUTCD 11th ed. 2A.15 datum): LiDAR panel bottom "
             "minus the LiDAR ground at the published pavement edge (paint + 0.45 ft) on the sign's side, nearest 25-ft cross-section")


def _withhold(rec, key, why):
    m = rec["dims"].get(key)
    if not m or m.get("value") is None:
        return False
    m["method"] = f"not measured: {why} (the LiDAR read {m['value']:g} {m['unit']})"
    m["value"] = None
    m.pop("uncertainty", None)
    rec["quality"]["flags"].append(f"dim-withheld:{key}")
    return True


def _run_geometry(run_dir):
    """Camera positions (trajectory rows in the run folder), the drive's smoothed path and the 25-ft cross-sections:
    what the photo cross-checks and the MUTCD sign datum need. None for each part the folder does not hold."""
    run_dir = Path(run_dir)
    g = {"cam": None, "sec": None}
    for f in sorted(run_dir.glob("*_T*.csv")):
        t = pd.read_csv(f)
        t.columns = [c.strip() for c in t.columns]
        if {"Title", "Easting", "Northing", "Elevation"} <= set(t.columns):
            g["cam"] = {str(r.Title).lower(): (r.Easting, r.Northing, r.Elevation) for r in t.itertuples()}
            track = t.Title.str.extract(r"_T(\d+)_")[0].dropna().astype(int).mode()
            g["traj"], g["track"] = f, int(track.iloc[0]) if len(track) else None
            break
    secf, proff = run_dir / "surface_sections_25ft.npz", run_dir / "surface_profile_1ft.csv"
    if g["cam"] and g.get("track") and secf.exists() and proff.exists():
        import numpy as np
        from .lidar_surface import smooth_path
        g["P"], g["N"] = smooth_path(g["traj"], g["track"])
        g["sec"] = np.load(secf)
        g["prof"] = pd.read_csv(proff).set_index("chain_ft")
    return g


def _photo_z(rec, x, y, g, edge="top"):
    """Elevation of the top (or bottom) of the object's photo box, from each view: camera elevation + the ray's rise
    over the horizontal distance to the LiDAR position. Views whose box does not contain that position, or whose box
    is cut by the face border, are skipped. Median over the views, or None."""
    import numpy as np
    zs = []
    for v in rec.get("seen_in", []):
        b, k, c = v.get("bbox"), int(v["face"]), (g["cam"] or {}).get(v["photo_station"])
        if not b or k > 3 or c is None:
            continue
        (fx, fy), (rx, ry) = FACE[k]
        d = np.array([x - c[0], y - c[1]])
        fz = d @ (fx, fy)
        if fz <= 1:
            continue
        u = F_PX + F_PX * (d @ (rx, ry)) / fz
        x0, y0, w, h = b
        if not (x0 - 30 <= u <= x0 + w + 30):
            continue
        row = y0 if edge == "top" else y0 + h
        if row <= 1 or row >= 2047:
            continue
        a, bb = (u - F_PX) / F_PX, -(row - F_PX) / F_PX
        zs.append(c[2] + float(np.hypot(*d)) * bb / np.sqrt(1 + a * a))
    return float(np.median(zs)) if zs else None


def _edge_z(x, y, g):
    """(elevation of the near pavement edge, elevation of the crown) at the 25-ft cross-section nearest the point."""
    import numpy as np
    P, N, sec, prof = g["P"], g["N"], g["sec"], g["prof"]
    i = int(np.argmin(np.hypot(P[:, 0] - x, P[:, 1] - y)))
    off = float((np.array([x, y]) - P[i]) @ N[i])
    j = int(np.argmin(np.abs(sec["chain_ft"] - i)))
    c = float(sec["chain_ft"][j])
    if c not in prof.index:
        return None, None
    pub = (g.get("edges") or {}).get(int(c), {}).get("R" if off > 0 else "L")
    e = pub if isinstance(pub, (int, float)) else (prof.at[c, "pave_R_ft"] if off > 0 else prof.at[c, "pave_L_ft"])
    o = float(sec["centre_offset_ft"][j]) + float(e)
    z, offs = sec["z_ft"][j], sec["offset_from_path_ft"]
    k = np.abs(offs - o) <= 0.75
    ze = float(np.nanmedian(z[k])) if np.isfinite(z[k]).any() else None
    cr = float(prof.at[c, "crown_z_ft"])
    return ze, (cr if np.isfinite(cr) else None)


def apply_dim_checks(recs, df, run_dir, sections=None):
    """Physical, MUTCD and photo checks on the LiDAR dimensions. Returns the photo-agreement samples for the
    validation block: {"pole_top": [...], "sign_bottom": [...]} (photo minus LiDAR, ft)."""
    from ..lrs import to_spcs
    g = _run_geometry(run_dir)
    # the published pavement edge per 25-ft section (chain from the section id), so sign heights use the same edge
    g["edges"] = {int(r["id"].rsplit("-", 1)[1]): r["pavement_edge_ft"] for r in (sections or []) if r.get("pavement_edge_ft") and painted(r)}
    objs = Path(run_dir, "v7_objects.csv")
    obj = pd.read_csv(objs).set_index("object_id") if objs.exists() else pd.DataFrame()
    rows = df.set_index("asset_id") if "asset_id" in df.columns else pd.DataFrame()
    agree = {"pole_top": [], "sign_bottom": []}
    for r in recs:
        aid = r["id"].split(":", 1)[1]
        q, d, cls = r["quality"], r["dims"], r["class"]
        fl = q["flags"]
        row = rows.loc[aid] if aid in rows.index else None
        o = obj.loc[aid] if aid in obj.index else None
        reclass = next((f.split(":", 1)[1] for f in fl if f.startswith("reclassified-from:")), None)
        if reclass == "sign" and cls != "sign":
            for k in SIGN_DIMS:
                _withhold(r, k, f"measured as a sign panel, which does not apply to a {r.get('label') or cls}")
        x, y = to_spcs(*r["geometry"]["coordinates"])
        gz = _num(o.ground_z_ft) if o is not None else None
        if cls in ("utility_pole", "light_pole"):
            h = d.get("height_ft", {}).get("value")
            pz = _photo_z(r, x, y, g, "top") if (g["cam"] and gz is not None and h is not None) else None
            if pz is not None:
                diff = pz - gz - h
                agree["pole_top"].append(diff)
                if abs(diff) > POLE_PHOTO_FT:
                    why = (f"the LiDAR pole trace and the photo disagree on the top by {abs(diff):.0f} ft (photo {pz - gz:.0f} ft): "
                           "the trace was pulled off the pole by branches, wires or attachments")
                    for k in ("height_ft", "lean_deg", "diameter_in"):
                        _withhold(r, k, why)
            lean = d.get("lean_deg", {}).get("value")
            if lean is not None and lean > LEAN_MAX:
                _withhold(r, "lean_deg", f"over {LEAN_MAX:g} degrees; the axis fit follows a guy wire, crossarm or branch "
                                         "(no such lean is visible in the photos)")
            dia = d.get("diameter_in", {}).get("value")
            if dia is not None and dia > DIA_MAX_IN:
                _withhold(r, "diameter_in", f"over {DIA_MAX_IN:g} in; the circle fit took in an attachment or a post beside the pole")
        elif cls == "sign" and d.get("mount_height_ft", {}).get("value") is not None and o is not None:
            mh = d["mount_height_ft"]["value"]
            bottom = gz + _num(o.mount_height_ft) if gz is not None and _num(o.mount_height_ft) is not None else None
            if bottom is not None and g["cam"]:
                pz = _photo_z(r, x, y, g, "bottom")
                if pz is not None:
                    agree["sign_bottom"].append(pz - bottom)
                    if abs(pz - bottom) > SIGN_PHOTO_FT:
                        fl.append("photo-disagrees:mount_height_ft")
            ze, cr = _edge_z(x, y, g) if (bottom is not None and g["sec"] is not None) else (None, None)
            if ze is not None:
                d["mount_height_ft"] = {"value": round(bottom - ze, 2), "unit": "ft",
                                        "method": f"{MUTCD_HOW} ({mh:g} ft above the ground at the post)"}
                if cr is not None and not (0.0 < cr - ze <= 1.0):
                    fl.append("mount-height-datum-check")       # junction or apron: the edge here may not be the through road's
            else:
                d["mount_height_ft"]["method"] = "panel bottom above the ground at the post (not the MUTCD datum: no pavement edge elevation here)"
        elif cls == "mailbox":
            hgt = d.get("height_ft", {}).get("value")
            if hgt is not None and not (2.5 <= hgt <= 6.5):
                _withhold(r, "height_ft", "outside 2.5-6.5 ft; a mailbox box sits 41-45 in up (USPS), so this is not its top")
        elif cls in ("driveway", "turnout") and row is not None:
            lf = str(row.get("lidar_flags", "") or "")
            war = _num(row.get("width_at_road_ft"))
            merged = "wide_smooth_area_check" in lf or (war is not None and war > STRIP_MAX)
            if merged:
                why = (f"the smooth LiDAR strip runs {war:.0f} ft along the road, more than one entrance: it joins a neighbouring "
                       "entrance, lawn or field edge")
                _withhold(r, "throat_width_ft", why)
                _withhold(r, "length_ft", why)
            tw = d.get("throat_width_ft", {}).get("value")
            if tw is not None and tw < THROAT_MIN:
                _withhold(r, "throat_width_ft", f"under {THROAT_MIN:g} ft, narrower than a car; the mouth of the strip was not found")
            if "continues_beyond_lidar_strip" in lf and d.get("length_ft", {}).get("value") is not None:
                _withhold(r, "length_ft", "it runs on beyond the edge of the LiDAR strip, so this is only a lower bound")
            if "outline-too-small" in fl:
                _withhold(r, "width_ft", "the photo outline is too small (under 50 sq ft) to be the entrance")
            w = d.get("width_ft", {}).get("value")
            if w is not None and w > PHOTO_W_MAX:
                _withhold(r, "width_ft", f"over {PHOTO_W_MAX:g} ft; the photo outline takes in the road shoulder or the next entrance")
    return agree


def run(csv_path, road, out, county, run_id=None, captured_on=None, export=None, review=None, cross_streets=()):
    df = pd.read_csv(csv_path, low_memory=False)
    recs = records(df, road, _views(Path(csv_path).with_name("v7_views.csv"), export))
    if review:
        print(f"review {review}: {apply_review(recs, review)} records decided")
    sp = Path(out) / county / "roads" / road.id / "sections.json"   # the published edge, so assets and sections agree
    secs = json.loads(sp.read_text())["records"] if sp.exists() else None
    if Path(csv_path).with_name("road_lines_steps.csv").exists():
        apply_edges(recs, road, Path(csv_path).parent, cross_streets, secs)
    agree = apply_dim_checks(recs, df, Path(csv_path).parent, secs)
    prov = provenance("measurement", str(csv_path), method="photo masks measured with mobile LiDAR (v7 inventory)",
                      run_id=run_id, captured_on=captured_on, crs="EPSG:3435")
    # measured elsewhere with the same sensor and method, so it says where; never presented as this road's own check
    validation = [{"metric": "between-drive repeatability, ft (median)", "value": 0.085, "scope": "utility_pole",
                   "reference": "Caledonia Rd, not this road: 15 poles seen on two drives (RANSAC circle centres); "
                                "precision only"}]
    edges = Path(csv_path).with_name("lidar_edges.csv")    # this run's own cross-check, when the file came with it
    if edges.exists():
        e = pd.read_csv(edges)
        e = e[(e.kind == "pavement edge") & (e.photo_blocks > 0)]
        if len(e):
            v = float((e.photo_abs_diff_ft * e.photo_blocks).sum() / e.photo_blocks.sum())
            validation.append({"metric": "pavement edge, photo masks vs LiDAR ground, ft (median abs)", "value": round(v, 2),
                               "scope": "offset_from_edge_ft",
                               "reference": f"{int(e.photo_blocks.sum())} road blocks on this road; the two edges are "
                                            "independent (masks drawn on photos, edge traced on the LiDAR ground)"})
    import numpy as np
    for key, scope, ref in (("pole_top", "height_ft", "pole tops: LiDAR trace vs the top of the photo box (camera elevation + ray "
                             f"angle at the LiDAR distance); over {POLE_PHOTO_FT:g} ft apart the height, lean and diameter are withheld"),
                            ("sign_bottom", "mount_height_ft", "sign panel bottoms: LiDAR vs the bottom of the photo box, same "
                             "geometry; the box and the LiDAR panel are not independent of each other (the panel points were "
                             "picked inside the photo mask), so this checks the geometry, not the mask")):
        v = np.abs(agree[key])
        if len(v):
            validation.append({"metric": f"{key.replace('_', ' ')}, photo vs LiDAR, ft (median abs)", "value": round(float(np.median(v)), 2),
                               "scope": scope, "reference": f"{len(v)} objects on this road; {ref}"})
    return recs, write_dataset(out, county, road.id, "assets", prov, recs, validation=validation)
