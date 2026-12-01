"""Pavement rules: the off-pavement outer-wheel-path exclusion, the PASER segment rule, the point-profile IRI."""
import numpy as np
import pandas as pd

from aria.adapters import lidar_surface as ls
from aria.adapters import point_profile as pp
from aria.adapters.ratings import segment_rating


def test_misplaced_paths_follow_the_run_centre_line_and_the_lidar_edge():
    n = 100
    shift = np.zeros(n); shift[20:60] = -4.5                    # the run's centre line jumps 4.5 ft left for 40 ft
    place = {"shift": shift, "edge": {"L": np.full(n, -10.2), "R": np.full(n, 10.6)}}
    txt = ls._misplaced(place, "L_outer", 0, 100)
    assert txt and "past the LiDAR pavement edge" in txt         # -7.65 - 4.5 = -12.15 ft: on the shoulder
    assert ls._misplaced(place, "R_inner", 0, 100)                # moved 4.5 ft: into the other lane
    assert ls._misplaced(place, "L_outer", 60, 100) is None       # correctly placed rows only
    assert ls._misplaced(None, "L_outer", 0, 100) is None


def test_misplaced_record_is_withheld_with_its_flag():
    rec = ls._rec({"road_id": "x", "station_ft": 0}, "L", "outer", 100, 1078.0, 40.0, "how", "moved", "excluded:wheel-path-misplaced")
    assert rec["iri_in_mi"]["value"] is None and "excluded:wheel-path-misplaced" in rec["quality"]["flags"]


def test_segment_rating_median_and_alligator_cap():
    s = pd.DataFrame({"paser": [6, 6, 7, 5, np.nan], "A": [np.nan] * 5})
    assert segment_rating(s)[0] == 6
    s = pd.DataFrame({"paser": [6, 6, 6, 5], "A": [1, np.nan, np.nan, np.nan]})
    assert segment_rating(s)[0] == 4                    # 25% of stops with interconnected cracking
    assert segment_rating(pd.DataFrame({"paser": [6, np.nan], "A": [np.nan] * 2}))[0] is None


def test_fine_profile_iri_matches_a_sinusoid_and_the_cross_product_removes_noise():
    dx, lam, amp = 0.25, 3.0 / 0.3048, 0.001 / 0.3048           # 3-m wave, 1 mm, in ft
    x = np.arange(0, 2000, dx)
    y = amp * np.sin(2 * np.pi * x / lam)
    clean = pp.iri_in_mi(pp.response(y, dx))
    rng = np.random.default_rng(1)
    a, b = y + rng.normal(0, 0.015, len(x)), y + rng.normal(0, 0.015, len(x))
    ra, rb, rf = pp.response(a, dx), pp.response(b, dx), pp.response((a + b) / 2, dx)
    noisy = pp.iri_in_mi(rf)
    sig = noisy * np.sqrt(np.mean(ra * rb) / np.mean(rf ** 2))
    assert noisy > 1.3 * clean and abs(sig / clean - 1) < 0.1
