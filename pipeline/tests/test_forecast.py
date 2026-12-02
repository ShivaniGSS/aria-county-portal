"""Pavement forecast: the ageing curve, the pace a road has kept, the work each rating needs, and the three plans."""
import pytest

from aria.adapters import forecast as fc


def seg(rating, cracked=False, a=0.0):
    return {"a": a, "b": a + 528.0, "rating": rating, "mi": 0.1, "cracked": cracked}


def test_curve_follows_the_indiana_table_and_carries_its_last_rate_on():
    c = fc.Curve("slow")
    assert [c.rating_at(a) for a in (0, 2, 4, 6, 8, 12)] == [10, 8, 7, 6, 5, 4]
    assert c.rating_at(16) == 3 and c.rating_at(24) == 1 and c.rating_at(40) == 1       # 0.25 a year, never below 1
    assert fc.Curve("fast").rating_at(14) == 3                                          # 0.5 a year
    assert c.age_of(6) == 6 and c.age_of(4.5) == 10


def test_pace_is_the_age_on_the_curve_over_the_years_since_paving():
    c = fc.Curve()
    k = fc.paces(c, [seg(6), seg(4, cracked=True)], built=2013.0, survey=2023.0)
    assert k[False] == pytest.approx(0.6) and k[True] == pytest.approx(1.2)             # rated 6 = 6 yr, rated 4 = 12 yr, in 10 years
    assert fc.paces(c, [seg(6)], 2013.0, 2023.0, "indiana") == {False: 1.0}             # no cracked group: no pace for it


def test_a_rating_is_read_as_a_whole_number_and_decides_the_work():
    assert [fc.klass(r) for r in (5.5, 5.49, 0.2, 11)] == [6, 5, 1, 10]
    assert [fc.need(c) for c in (10, 7, 6, 5, 4, 3, 2, 1)] == [None, None, "seal", "overlay_1p5", "overlay_2", "fdr", "rebuild", "rebuild"]


def test_each_plan_treats_at_its_own_rating():
    assert fc.choose("overlay", 5, 0) is None and fc.choose("overlay", 4, 0) == "overlay_2" and fc.choose("overlay", 2, 0) == "rebuild"
    assert fc.choose("preserve", 6, 0) == "seal" and fc.choose("preserve", 6, fc.MAX_SEALS) is None
    assert fc.choose("preserve", 5, fc.MAX_SEALS) == "overlay_1p5"
    assert fc.choose("rebuild", 3, 0) is None and fc.choose("rebuild", 2, 0) == "rebuild"


def test_no_work_ages_from_the_survey_and_the_restore_bill_leaves_seal_coats_out():
    c, segs = fc.Curve(), [seg(6), seg(4, cracked=True)]
    k = {False: 0.5, True: 1.0}
    nw = fc.no_work(c, segs, k, 2023.0, [2023, 2027, 2031])
    assert nw[0].tolist() == [6, 4]
    assert nw[1].tolist() == [5, 3]                         # 4 years: 2 curve-years from 6 -> 5; 4 curve-years from 4 -> 3
    assert nw[2].tolist() == [4.5, 2]                       # 4.5 reads as 5: thin overlay; 2: reconstruction
    assert fc.restore(nw, segs).tolist() == pytest.approx([16_000, 15_000 + 24_000, 15_000 + 111_000])


def test_plans_keep_their_floor_and_reconstruction_waits_for_failure():
    c, segs = fc.Curve(), [seg(6), seg(5, a=528.0), seg(4, cracked=True, a=1056.0)]
    k, years = {False: 0.6, True: 1.15}, list(range(2027, 2052))
    jobs, floor, _ = fc.run_plan(c, segs, k, "overlay", 2023.2, years)
    assert floor == 5 and {j["treatment"] for j in jobs} <= {"overlay_2", "fdr", "rebuild"}
    jobs, floor, _ = fc.run_plan(c, segs, k, "preserve", 2023.2, years)
    assert floor == 6
    jobs, *_ = fc.run_plan(c, segs, k, "rebuild", 2023.2, years)
    assert {j["treatment"] for j in jobs} == {"rebuild"}
    assert all(j["cost"] == round(1_110_000 * j["miles"]) for j in jobs)
