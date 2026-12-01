"""Line-of-sight code against closed-form answers: AASHTO crest-curve sight distance, and obstruction rules."""
import math

import numpy as np
import pytest

from aria.adapters.corridor import Centre, Corridor, sight_lines
from aria.adapters import geometry as G
from aria.adapters import sight as S


def synthetic(L, A_pct, length=3000.0, width=120, obstacle=None):
    """straight road along +y, symmetric crest vertical curve of length L and grade change A centred at y=1500"""
    ny, nx = int(length), width
    y = np.arange(ny) + 0.5
    g1 = A_pct / 200.0
    b = 1500 - L / 2
    u = y - b
    z = np.where(u < 0, g1 * u, np.where(u <= L, g1 * u - (A_pct / 100.0) * u * u / (2 * L), - g1 * (u - L)))
    ground = np.repeat(z[:, None], nx, 1).astype(np.float32) + 900
    occ = np.zeros((ny, nx), np.uint32)
    if obstacle is not None:
        (y0, y1, x0, x1, top) = obstacle
        occ[y0:y1, x0:x1] = np.uint32((1 << top) - 1)
    st = np.arange(0, length, 1.0)
    xy = np.c_[np.full_like(st, nx / 2), st]
    return Corridor(ground, occ, np.zeros_like(occ), np.full(ground.shape, np.nan, np.float32), 0.0, 0.0,
                    Centre(st=st, xy=xy))


def aashto_crest_ssd(L, A, h1=3.5, h2=2.0):
    """Green Book 2018 Eq. 3-41/3-42 solved for S (the shortest sight distance on the curve)"""
    c = 200 * (math.sqrt(h1) + math.sqrt(h2)) ** 2           # 2158 for 3.5 / 2.0
    s_long = math.sqrt(c * L / A)
    if s_long <= L:
        return s_long
    return (L + c / A) / 2


@pytest.mark.parametrize("L,A", [(400, 4.0), (800, 3.0), (100, 4.0), (200, 6.0)])
def test_crest_curve_matches_aashto(L, A):
    cor = synthetic(L, A)
    st = np.arange(900, 2100, 10.0)
    d, kind, _, cov, _ = S.sweep(cor, st, +1, 0.0, 0.0, 2.0, 1400, step=2.0)
    want = aashto_crest_ssd(L, A)
    assert abs(np.nanmin(d) - want) <= 0.02 * want + 3, (np.nanmin(d), want)
    assert "object" not in set(kind) and "ground" in set(kind)
    assert cov.all()


def test_passing_heights_give_longer_sight():
    cor = synthetic(400, 4.0)
    st = np.arange(900, 2100, 10.0)
    d, *_ = S.sweep(cor, st, +1, 0.0, 0.0, 3.5, 1400, step=2.0)
    want = aashto_crest_ssd(400, 4.0, 3.5, 3.5)               # 2800 constant
    assert abs(np.nanmin(d) - want) <= 0.02 * want + 3


def test_object_rules():
    # a single post (1 cell) does not block; a 10-ft hedge across the line does
    flat = synthetic(400, 0.0001)
    eye = np.array([60.5, 100.0, 900 + 3.5])
    tgt = np.array([[60.5, 600.0, 900 + 2.0]])
    post = synthetic(400, 0.0001, obstacle=(300, 301, 60, 61, 8))
    hedge = synthetic(400, 0.0001, obstacle=(300, 310, 55, 66, 8))
    assert not sight_lines(flat, eye, tgt)[0][0]
    assert not sight_lines(post, eye, tgt)[0][0]
    b, k, _, _ = sight_lines(hedge, eye, tgt)
    assert b[0] and k[0] == "object"
    # foliage bound: a canopy whose lowest points are above the line (bits 5-7 only) blocks once filled to the ground
    canopy = synthetic(400, 0.0001)
    canopy.occ[300:310, 55:66] = np.uint32(0b11100000)
    assert not sight_lines(canopy, eye, tgt)[0][0]
    assert sight_lines(canopy, eye, tgt, foliage=True)[0][0]
    assert not sight_lines(post, eye, tgt, foliage=True)[0][0]


def test_uncovered_cells_are_reported():
    cor = synthetic(400, 0.0001)
    cor.ground[1000:1010, :] = np.nan
    eye = np.array([60.5, 900.0, 900 + 3.5])
    b, _, _, cov = sight_lines(cor, eye, np.array([[60.5, 1200.0, 902.0]]))
    assert not b[0] and not cov[0]


def test_required_distances():
    assert S.ssd_required(55) == 495 and S.ssd_required(45) == 360      # Green Book 2018 Table 3-1
    assert S.ssd_required(55, -0.06) > 495 > S.ssd_required(55, 0.06)
    assert S.isd_required(55, "left") == 610 and S.isd_required(55, "right") == 530   # Table 9-7 / 9-9: 610 / 530
    assert S.PSD_MIN[55] == 900 and S.PSD_MIN[45] == 700


def test_vertical_curve_fit_recovers_K():
    s = np.arange(0, 3000, 1.0)
    L, A = 600.0, -3.0
    cor = synthetic(L, -A, length=3000)
    z = cor.ground[:, 60].astype(float) + np.random.default_rng(0).normal(0, 0.02, 3000)
    vc, *_ = G.vertical(s, z)
    big = [v for v in vc if abs(v["A_pct"]) > 2]
    assert len(big) == 1
    assert abs(big[0]["A_pct"] - A) < 0.15 and abs(big[0]["length_ft"] - L) < 40


def test_advisory_speed_and_mutcd_table():
    assert G.advisory_speed(2017, -0.03) == 55                   # V^2 = 15 R (e + f), f(55) = 0.13
    assert G.advisory_speed(500, 0.0) < 40
    need, dev, plaque = G.mutcd_devices(15, 250, "all other roadways")
    assert need == "optional" and dev.startswith("delineators") and plaque == "required"
