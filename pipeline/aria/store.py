"""Write contract datasets to disk and keep the manifest in step with what is there.

Layout: <out>/<county>/manifest.json, <out>/<county>/settings.json, <out>/<county>/roads/<road>/<dataset>.json
"""
import datetime as dt
import hashlib
import json
from pathlib import Path

from . import CONTRACT
from .contract import DATASETS, check


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def provenance(origin, source, **kw):
    """captured_on is the survey (drive) date, YYYY-MM-DD or YYYY-MM; the processing date goes in processed_on."""
    p = {"origin": origin, "source": source, "produced_on": now()}
    p.update({k: v for k, v in kw.items() if v is not None})
    return p


def _dumps(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def pending_fields(records):
    """Dimension fields present but not yet measured (value null) on any record."""
    out = set()
    for r in records:
        for k, m in (r.get("dims") or {}).items():
            if isinstance(m, dict) and m.get("value") is None:
                out.add(f"dims.{k}")
    return sorted(out)


def write_dataset(out, county, road_id, dataset, prov, records, validation=None, **extra):
    assert dataset in DATASETS, dataset
    doc = {"contract": CONTRACT, "dataset": dataset, "road_id": road_id, "provenance": prov}
    if validation:
        doc["validation"] = validation
    doc.update(extra)
    doc["records"] = records
    check(dataset, doc)
    path = Path(out) / county / "roads" / road_id / f"{dataset}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    text = _dumps(doc)
    path.write_text(text)
    return path


def build_manifest(out, county_id, county_name, state="IL"):
    """Scan what is on disk and write manifest.json. The manifest is derived, never edited by hand."""
    root = Path(out) / county_id
    roads = []
    for rd in sorted((root / "roads").glob("*")):
        datasets, name, length = {}, rd.name, None
        for f in sorted(rd.glob("*.json")):
            text = f.read_text()
            doc = json.loads(text)
            if doc.get("contract") != CONTRACT or doc.get("dataset") not in DATASETS:
                continue
            recs = doc["records"]
            p = doc["provenance"]
            e = {"path": str(f.relative_to(root)), "records": len(recs),
                 "sha256": hashlib.sha256(text.encode()).hexdigest(), "origin": p["origin"],
                 "reviewed": sum(1 for r in recs if (r.get("quality") or {}).get("review", "unreviewed") != "unreviewed")}
            if p.get("run_id"):
                e["run_id"] = p["run_id"]
            if p.get("captured_on"):
                e["captured_on"] = p["captured_on"]
            pend = pending_fields(recs)
            if pend:
                e["pending"] = pend
            datasets[doc["dataset"]] = e
            if doc["dataset"] == "road" and recs:
                name, length = recs[0]["name"], recs[0]["length_ft"]
        if datasets:
            r = {"id": rd.name, "name": name, "datasets": datasets}
            if length:
                r["length_ft"] = length
            roads.append(r)
    man = {"contract": CONTRACT, "generated_at": now(),
           "county": {"id": county_id, "name": county_name, "state": state, "settings": "settings.json"},
           "roads": roads}
    check("manifest", man)
    (root / "manifest.json").write_text(json.dumps(man, indent=1))
    return man
