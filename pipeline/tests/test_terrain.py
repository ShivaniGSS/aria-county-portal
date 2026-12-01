"""Clear zone (RDG Table 3-1), recoverable width, backslope and the per-point tile tie."""
import numpy as np

from aria.adapters import roadside_edges as rse
from aria.adapters.lidar_web import PathRows, _tile_ties


def test_rdg_table_55_mph_low_volume():
    assert rse.clear_zone(55, 8.0)[:2] == (12, 14)          # 1V:6H or flatter
    assert rse.clear_zone(55, 4.5)[:2] == (14, 18)          # 1V:5H to 1V:4H
    assert rse.clear_zone(55, 3.5)[3] == "non-recoverable-slope"
    assert rse.clear_zone(55, 2.5)[3] == "critical-slope"
    assert rse.clear_zone(55, None, 3.0)[:2] == (8, 10)     # cut, backslope 1V:3H
    assert rse.clear_zone(40, 8.0)[:2] == (7, 10)


def _section(fore=6.0, depth=1.5, back=3.0, top_h=1.5):
    o = np.arange(0.0, 60.0, 0.5)
    e, d0 = 10.0, 10.0 + fore * depth
    z = np.where(o <= e, -0.02 * o, -0.2 - (o - e) / fore)
    z = np.where(o > d0, -0.2 - depth + np.minimum((o - d0) / back, top_h), z)
    return o, z, e, d0


def test_recoverable_width_ends_at_the_ditch_or_the_steep_foreslope():
    o, z, e, d0 = _section(fore=6.0)
    d = rse.ditch_at(o, z, e)
    w, lim, end = rse.recoverable_at(o, z, 9.5, e, d, round((d[0] - e) / d[2], 1), [])
    assert lim == "ditch" and abs(w - (d0 - 9.5)) < 0.6 and not end
    o, z, e, d0 = _section(fore=3.5)
    d = rse.ditch_at(o, z, e)
    w, lim, _ = rse.recoverable_at(o, z, 9.5, e, d, round((d[0] - e) / d[2], 1), [])
    assert lim == "foreslope steeper than 1V:4H" and abs(w - 0.5) < 1e-6
    w, lim, _ = rse.recoverable_at(o, z, 9.5, e, d, 6.0, [12.0])
    assert lim == "fixed object" and abs(w - 2.5) < 1e-6


def test_backslope_height_and_steepness():
    o, z, e, d0 = _section(fore=6.0, back=3.0, top_h=1.5)
    d = rse.ditch_at(o, z, e)
    b = rse.backslope_at(o, z, d)
    assert abs(b["height"] - 1.5) < 0.1 and abs(b["ratio"] - 3.0) < 0.4 and b["source"] == "lidar"


def test_per_point_tie_is_continuous_and_reversible():
    rows = [[float(c), 1000.0, 2000.0 - c, -1.0, 0.0, 0.0, 0.0] for c in range(0, 505, 5)]
    ii = {"tiles": [{"rows": rows}]}
    pr = PathRows(ii, chain_station=[[0.0, 100.0], [500.0, 600.0]])
    table = [[100.0, 3.10], [600.0, 3.30]]
    ch = np.array([249.0, 250.0, 251.0])
    left = 3.10 + 0.2 * 125 / 500                             # tile mid ties (chain 125, 375)
    right = 3.10 + 0.2 * 375 / 500
    a = left + _tile_ties(table, pr, ch[:2], left) / 100
    b = right + _tile_ties(table, pr, ch[1:], right) / 100
    assert abs(a[-1] - b[0]) <= 0.01                          # no step at the join (whole centi-ft)
    xy = np.c_[np.full(3, 1000.0), 2000.0 - ch]
    c2, _ = pr.chain_off(xy)
    assert np.allclose(c2, ch)
