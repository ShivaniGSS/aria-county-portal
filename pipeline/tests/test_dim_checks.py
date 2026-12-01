"""Regression tests for the dimension, rut and IRI-spike checks (docs/audit_2026-11-22.md section 9)."""
from aria.adapters import lidar_inventory as li
from aria.adapters import lidar_surface as ls


def test_withheld_value_keeps_its_reading_in_the_method_and_flags_it():
    r = {"dims": {"lean_deg": {"value": 16.75, "unit": "deg", "method": "lidar"}}, "quality": {"flags": []}}
    assert li._withhold(r, "lean_deg", "over 10 degrees")
    m = r["dims"]["lean_deg"]
    assert m["value"] is None and "16.75 deg" in m["method"] and m["method"].startswith("not measured")
    assert r["quality"]["flags"] == ["dim-withheld:lean_deg"]
    assert not li._withhold(r, "lean_deg", "again")          # already withheld: no second flag


def test_rut_noise_limit_is_what_white_noise_reads():
    k = ls.rut_noise_p99_per_ft()            # in of straightedge reading per ft of height noise
    assert 45 < k < 65                        # 0.001 ft of noise reads about 0.05-0.06 in at the 99th percentile


def test_single_wheel_path_spike_record_carries_no_value():
    rec = ls._rec({"road_id": "x", "station_ft": 0}, "R", "inner", 100, 14213.0, 45.0, "how", "one wheel path only")
    assert rec["iri_in_mi"]["value"] is None and rec["iri_corrected_in_mi"]["value"] is None
    assert "excluded:single-wheel-path-spike" in rec["quality"]["flags"]
    ok = ls._rec({"road_id": "x", "station_ft": 0}, "R", "outer", 100, 113.0, 45.0, "how")
    assert ok["iri_in_mi"]["value"] == 113.0
