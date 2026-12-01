import math

import numpy as np
import pytest

from aria.adapters.lidar_contours import contour_lines
from aria.contract import errors
from aria.datum import CAMERA_ABOVE_GROUND_FT, NoTie, Tie, photo_elevation, tie


def test_tie_varies_along_the_road_and_interpolates():
    T = Tie("beaverton-rd")
    assert 3.0 < T.tie.min() < T.tie.max() < 3.5 and T.tie.max() - T.tie.min() > 0.1
    a, b = T.station[10], T.station[11]
    assert math.isclose(T.at((a + b) / 2), (T.tie[10] + T.tie[11]) / 2)
    assert T.at(-500) == T.tie[0] and T.at(1e6) == T.tie[-1]                 # clamped at the ends
    assert "+%.2f to +%.2f ft" % (T.meta["tie_min_ft"], T.meta["tie_max_ft"]) in T.method


def test_tie_keeps_differences_at_one_station():
    zs = np.random.default_rng(0).uniform(900, 1000, 2000)
    s = 12345.6
    tied = np.array([tie(z, s, "beaverton-rd") for z in zs])
    d0, d1 = np.round(np.diff(np.round(zs, 2)), 2), np.round(np.diff(tied), 2)
    assert np.array_equal(d0, d1)
    assert tie(None, s, "beaverton-rd") is None and math.isnan(tie(float("nan"), s, "beaverton-rd"))
    assert np.allclose(Tie("beaverton-rd").z(np.array([950.0, 951.0]), s), [tie(950.0, s, "beaverton-rd"), tie(951.0, s, "beaverton-rd")])


def test_no_table_no_tie():
    with pytest.raises(NoTie):
        Tie("caledonia-rd")


def test_photo_elevation_uses_the_same_tie():
    T = Tie("beaverton-rd")
    assert math.isclose(photo_elevation(990.0, 5000.0, "beaverton-rd"), round(990.0 - CAMERA_ABOVE_GROUND_FT + round(float(T.at(5000.0)), 2), 2))


def test_contours_fall_on_whole_feet_with_a_tie_per_row():
    rows, cols = 200, 240                                   # 1-ft rows, 0.5-ft columns, a 2 % grade along
    G = 950 + 0.02 * np.arange(rows)[:, None] + np.zeros((1, cols))
    P = np.c_[np.full(rows, 857000.0), 2120000.0 + np.arange(rows)]
    N = np.tile([1.0, 0.0], (rows, 1))
    recs = contour_lines(G, P, N, np.linspace(3.1, 3.4, rows))
    assert recs and all(r["z_ft"] == round(r["z_ft"]) for r in recs)
    assert {r["z_ft"] for r in recs} == {954.0, 955.0, 956.0, 957.0}     # 953.1-957.4 after the tie
    assert all(r["index"] == (r["z_ft"] % 5 == 0) for r in recs)


def test_survey_date_may_be_a_month():
    prov = {"origin": "measurement", "source": "x", "produced_on": "2026-11-27T00:00:00+00:00"}
    base = {"contract": "aria/1", "dataset": "contours", "road_id": "r", "records": []}
    assert not errors("contours", {**base, "provenance": {**prov, "captured_on": "2023-03", "processed_on": "2026-11-21"}})
    assert not errors("contours", {**base, "provenance": {**prov, "captured_on": "2023-03-14"}})
    assert errors("contours", {**base, "provenance": {**prov, "captured_on": "2023-13"}})
    assert errors("contours", {**base, "provenance": {**prov, "captured_on": "March 2023"}})
