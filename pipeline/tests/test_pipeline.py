import json

import pytest

from aria.contract import errors
from aria.lrs import Road
from aria.store import build_manifest, provenance, write_dataset

# a straight north-south road near Beaverton, stations every 100 ft
STATIONS = [[0.0, -88.8041, 42.4920], [500.0, -88.8041, 42.49063], [1000.0, -88.8041, 42.48926]]


def road():
    return Road("test-rd", STATIONS)


def test_station_offset_round_trip():
    r = road()
    for st, off in [(120.0, 0.0), (450.0, 12.5), (800.0, -30.0)]:
        lon, lat = r.point(st, off)
        s2, o2 = r.locate(lon, lat)
        assert s2 == pytest.approx(st, abs=0.5)
        assert o2 == pytest.approx(off, abs=0.05)


def test_offset_sign_is_right_of_travel():
    # travelling south (stations increase southward): right-hand side is west
    r = road()
    lon_r, _ = r.point(500, 20)
    lon_c, _ = r.point(500, 0)
    assert lon_r < lon_c


def _asset(**over):
    a = {"id": "test-rd:sign:0001", "class": "sign", "ref": {"road_id": "test-rd", "station_ft": 10.0},
         "dims": {"mount_height_ft": {"value": None, "unit": "ft"}},
         "quality": {"review": "unreviewed", "confidence": 0.8}}
    a.update(over)
    return a


def test_contract_accepts_pending_dimension_and_rejects_bad_values(tmp_path):
    prov = provenance("model", "test")
    write_dataset(tmp_path, "c", "test-rd", "assets", prov, [_asset()])
    doc = {"contract": "aria/1", "dataset": "assets", "road_id": "test-rd", "provenance": prov,
           "records": [_asset(quality={"review": "maybe"})]}
    assert errors("assets", doc)
    doc["records"] = [_asset(**{"class": "spaceship"})]
    assert errors("assets", doc)


def test_ratings_keep_each_system_separate():
    prov = provenance("model", "test")
    recs = [{"ref": {"road_id": "test-rd", "station_ft": 0, "station_end_ft": 100}, "system": s, "value": v,
             "quality": {"review": "unreviewed"}} for s, v in [("PCI", 42), ("PASER", 3), ("CRS", 4.4)]]
    assert not errors("ratings", {"contract": "aria/1", "dataset": "ratings", "road_id": "test-rd", "provenance": prov, "records": recs})
    recs[0]["system"] = "IRI"
    assert errors("ratings", {"contract": "aria/1", "dataset": "ratings", "road_id": "test-rd", "provenance": prov, "records": recs})


def test_manifest_lists_pending_fields(tmp_path):
    prov = provenance("model", "test", run_id="r1")
    write_dataset(tmp_path, "c", "test-rd", "assets", prov, [_asset()])
    m = build_manifest(tmp_path, "c", "Test County")
    e = m["roads"][0]["datasets"]["assets"]
    assert e["pending"] == ["dims.mount_height_ft"] and e["records"] == 1 and e["reviewed"] == 0 and e["run_id"] == "r1"
    assert json.loads((tmp_path / "c" / "manifest.json").read_text())["contract"] == "aria/1"
