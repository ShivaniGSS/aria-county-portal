"""Adapter: PASER ratings -> forecast.json (condition by year if no work is done, and what three work plans cost).

Why a borrowed curve run at the road's own pace: one survey gives one rating per segment, so the road cannot yet supply
its own ageing curve. The curve is the one measured on Indiana county asphalt roads left untreated (Indiana University
Public Policy Institute 2024, Table 4: rated 10 when new, 8 at 2 years, 7 at 4, 6 at 6, 5 at 8, 4 at 12). The study
has no roads rated below 5, so the rate it measured at 5 (0.25 points a year) is carried on below 4; a second case
doubles it.

Method: each segment's surveyed rating is an age on that curve. That age over the years since paving is the pace the
road has kept against Indiana, taken per group: segments with alligator (fatigue) cracking at a quarter or more of
their photo stops, and the rest. From the survey on, each segment ages along the curve at its group's pace. A rating
is read as a whole number (rounded half up), and that number decides the work the segment needs (Asphalt PASER Manual,
Wisconsin TIC 2002: 6 seal coat, 5 thin overlay, 4 overlay, 3 reclamation, 1-2 reconstruction). Prices and the rating
gained by each treatment are the Indiana county averages of 2023-24 (same study), in 2024 dollars; inflation and the
discount rate are left to the portal, which gets the rates.

What is known only for the one road (when it was paved, what was built) sits in pavement_reviews/<road>/forecast_basis.json
with its source; the file lists every input under measured, borrowed, assumed or not used.
"""
import json
from pathlib import Path

import numpy as np

from ..store import provenance, write_dataset
from .distresses import REVIEWS
from .ratings import ALLI_SHARE

CURVE = ((0, 10), (2, 8), (4, 7), (6, 6), (8, 5), (12, 4))          # age in years, PASER; untreated county asphalt
BELOW_4 = {"slow": 0.25, "fast": 0.5}                             # points a year below 4, where the study has no roads
MAX_SEALS = 2                                                     # seal coats on one surface before it must be overlaid
PRICE_YEAR = 2024
RATES = {"inflation": 0.03, "inflation_high": 0.05, "discount": 0.041}
# key, label, ratings it answers, $ per mile in PRICE_YEAR, rating points gained
TREATMENTS = (("seal", "seal coat", 6, 6, 19_000, 1),
              ("overlay_1p5", "1.5 in overlay", 5, 5, 150_000, 5),
              ("overlay_2", "2 in overlay", 4, 4, 160_000, 6),
              ("fdr", "full-depth reclamation", 3, 3, 240_000, 10),
              ("rebuild", "reconstruction", 1, 2, 1_110_000, 10))
COST = {t[0]: t[4] for t in TREATMENTS}
GAIN = {t[0]: t[5] for t in TREATMENTS}
PLANS = (("overlay", "Overlay at 4", "every stretch stays at 5 or better"),
         ("preserve", "Seal at 6, overlay at 5", "every stretch stays at 6 or better"),
         ("rebuild", "Reconstruct at failure", "each stretch is left to reach 2 first"))
CASES = (("own", "slow"), ("own", "fast"), ("indiana", "slow"), ("indiana", "fast"))     # the first is the one shown
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


class Curve:
    def __init__(self, below4="slow"):
        age, rating = [a for a, _ in CURVE], [r for _, r in CURVE]
        for r in (3, 2, 1):
            age.append(age[-1] + 1 / BELOW_4[below4])
            rating.append(r)
        self.age, self.rating = np.array(age, float), np.array(rating, float)

    def rating_at(self, a):
        return float(np.interp(a, self.age, self.rating))

    def age_of(self, r):
        return float(np.interp(-r, -self.rating, self.age))


def segments(ratings_doc):
    out = []
    for r in ratings_doc["records"]:
        if r.get("value") is None:
            continue
        a, b, bd = r["ref"]["station_ft"], r["ref"]["station_end_ft"], r.get("breakdown", {})
        alli = bd.get("stops_with_alligator", 0) / max(bd.get("judged", 0), 1)
        out.append({"a": a, "b": b, "rating": r["value"], "mi": (b - a) / 5280, "cracked": alli >= ALLI_SHARE})
    return out


def paces(curve, segs, built, survey, mode="own"):
    """Pace of each group against the curve: its length-weighted age on the curve over the years since paving."""
    k = {}
    for g in (True, False):
        w = [(curve.age_of(s["rating"]), s["mi"]) for s in segs if s["cracked"] is g]
        if w:
            k[g] = 1.0 if mode == "indiana" else sum(a * mi for a, mi in w) / sum(mi for _, mi in w) / (survey - built)
    return k


def klass(r):
    return int(min(10, max(1, np.floor(r + 0.5))))


def need(c):
    return next((t[0] for t in TREATMENTS if t[2] <= c <= t[3]), None)


def choose(plan, c, seals):
    if plan == "rebuild":
        return "rebuild" if c <= 2 else None
    if plan == "reclaim":                       # the rebuild plan, with a failed stretch reclaimed in place instead
        return "fdr" if c <= 2 else None
    if plan == "overlay":
        return need(c) if c <= 4 else None
    if plan == "preserve":
        if c == 6:
            return "seal" if seals < MAX_SEALS else None
        return need(c) if c <= 5 else None
    return None


def no_work(curve, segs, k, survey, years):
    """Rating of every segment on 1 January of each year, with no work: rows = years, columns = segments."""
    return np.array([[curve.rating_at(curve.age_of(s["rating"]) + k[s["cracked"]] * (y - survey)) for s in segs] for y in years])


def restore(ratings, segs):
    """Cost of giving every segment the work it needs in that one year (a seal coat is upkeep, not a repair)."""
    bill = np.zeros(len(ratings))
    for t, row in enumerate(ratings):
        for r, s in zip(row, segs):
            nd = need(klass(r))
            if nd and nd != "seal":
                bill[t] += COST[nd] * s["mi"]
    return bill


def run_plan(curve, segs, k, plan, survey, years):
    """Follow a plan year by year: each year a segment gets the plan's treatment for its rating, then ages a year.
    Returns the jobs, the lowest rating any segment is left at, and the years an average mile spends rated 3 or lower."""
    st = [{"age": curve.age_of(s["rating"]) + k[s["cracked"]] * (years[0] - survey), "seals": 0} for s in segs]
    jobs, floor, low = {}, 10, 0.0
    for y in years:
        for i, s in enumerate(segs):
            r = curve.rating_at(st[i]["age"])
            tr = choose(plan, klass(r), st[i]["seals"])
            if tr:
                r = min(10.0, r + GAIN[tr])
                st[i]["age"] = curve.age_of(r)
                st[i]["seals"] = st[i]["seals"] + 1 if tr == "seal" else 0
                j = jobs.setdefault((y, tr), {"miles": 0.0, "cost": 0.0})
                j["miles"] += s["mi"]
                j["cost"] += COST[tr] * s["mi"]
            floor = min(floor, klass(r))
            low += s["mi"] if klass(r) <= 3 else 0
            st[i]["age"] += k[s["cracked"]]
    order = [t[0] for t in TREATMENTS]
    out = [{"year": y, "treatment": tr, "miles": round(j["miles"], 3), "cost": round(j["cost"])}
           for (y, tr), j in sorted(jobs.items(), key=lambda kv: (kv[0][0], order.index(kv[0][1])))]
    return out, floor, low / sum(s["mi"] for s in segs)


def _sta(x):
    f = int(round(float(x)))
    return f"{f // 100}+{f % 100:02d}"


def _runs(segs):
    """Consecutive cracked segments joined: [(from_ft, to_ft)]"""
    out = []
    for s in segs:
        if not s["cracked"]:
            continue
        if out and abs(out[-1][1] - s["a"]) < 1:
            out[-1][1] = s["b"]
        else:
            out.append([s["a"], s["b"]])
    return out


def _words(d):
    y, m = (d or "").split("-")[:2] if d and "-" in d else (d, None)
    return f"{MONTHS[int(m) - 1]} {y}" if m else (y or "the survey")


def _money(v):
    return f"${v:,.0f}"


def inputs(segs, k, ratings_doc, basis, built, survey, county_name):
    """Everything the forecast rests on, in the order the portal lists it."""
    mi = sum(s["mi"] for s in segs)
    avg = sum(s["rating"] * s["mi"] for s in segs) / mi
    counts = {}
    for s in segs:
        counts[s["rating"]] = counts.get(s["rating"], 0) + 1
    parts = [f"{n} at {v}" for v, n in sorted(counts.items(), reverse=True)]
    val = {v["metric"]: v["value"] for v in ratings_doc.get("validation", [])}
    exact, near = val.get("PASER exact agreement, blind repeat"), val.get("PASER within 1 point, blind repeat")
    repeat = ""
    if exact is not None and near is not None:
        repeat = (f" A blind repeat gave the same rating {round(10 * exact)} times in 10 and was within 1 point "
                  + ("every time." if near >= 0.995 else f"{round(10 * near)} times in 10."))
    when = _words(ratings_doc["provenance"].get("captured_on"))
    cracked_mi = sum(s["mi"] for s in segs if s["cracked"])
    where = ", ".join(f"{_sta(a)} to {_sta(b)}" for a, b in _runs(segs))
    if True in k and False in k:
        pace = (f"{k[False]:.2f} of the Indiana pace on most of the road. {k[True]:.2f} on the {cracked_mi:.1f} mi with "
                f"alligator cracking ({where}).")
    else:
        pace = f"{next(iter(k.values())):.2f} of the Indiana pace."
    of = {g: [i for i in basis.get("inputs", []) if i["group"] == g] for g in ("measured", "borrowed", "assumed", "not_used")}
    curve = ", ".join(f"{r} at {a}" + (" years" if i == 0 else "") for i, (a, r) in enumerate(CURVE[1:]))
    by_key = {t[0]: t for t in TREATMENTS}
    cap = lambda s: s[0].upper() + s[1:]
    rows = [
        {"group": "measured", "label": "Condition today",
         "value": f"A PASER rating for each tenth of a mile, {len(segs)} in all: {', '.join(parts[:-1])} and {parts[-1]}. Average {avg:.1f}."
                  if len(parts) > 1 else f"A PASER rating for each tenth of a mile, {len(segs)} in all, every one {parts[0].split(' at ')[1]}.",
         "source": f"Rated from the 360° photos of {when}.{repeat}", "firmer": "A second survey."},
        *of["measured"],
        {"group": "measured", "label": "Pace on this road", "value": pace,
         "source": f"Where each group stood on the Indiana curve in {when}, {survey - built:.2f} years after paving. "
                   "One survey gives one point, so the pace is an average since paving.",
         "firmer": "A second survey gives the pace now, not the average since paving."},
        {"group": "borrowed", "label": "How asphalt ages", "value": f"From 10 when new: {curve}.",
         "source": "Indiana county asphalt roads with no treatment. Indiana University Public Policy Institute, 2024, Table 4.",
         "firmer": "A second survey replaces the borrowed curve with this road's own."},
        {"group": "borrowed", "label": "Work each rating needs",
         "value": " ".join(f"{t[2]} {t[1]}." if t[2] == t[3] else f"{t[2]} to {t[3]} {t[1]}." for t in TREATMENTS),
         "source": "PASER Asphalt Roads manual, Wisconsin Transportation Information Center, 2002.",
         "firmer": "County practice, where it differs."},
        {"group": "borrowed", "label": "What work gains",
         "value": " ".join(f"{cap(t[1])} +{t[5]}{' point' if t[5] == 1 else ''}." for t in TREATMENTS if t[5] < 10)
                  + " Reclamation and reconstruction give a new surface, rated 10.",
         "source": "Measured gains on Indiana county roads (same study). A new surface after reclamation is ours.",
         "firmer": "Ratings before and after the first job on this road."},
        {"group": "borrowed", "label": "Prices per mile",
         "value": " ".join(f"{cap(t[1])} {_money(t[4])}." for t in TREATMENTS) + f" {PRICE_YEAR} dollars.",
         "source": "Indiana county averages for 2023–24 (same study).",
         "firmer": f"{county_name} bid prices. They change every dollar figure on the page."},
        {"group": "borrowed", "label": "Discount rate",
         "value": f"{100 * RATES['discount']:.1f}% a year. Used only for NPV: the inflated cost of each job is discounted back to the first plan year.",
         "source": "The rate on 30-year Treasury bonds for 2026, from Circular A-94, Appendix C, of the federal Office of Management "
                   "and Budget (6 March 2026).",
         "firmer": "The county's own borrowing rate."},
        *of["borrowed"],
        *of["assumed"],
        {"group": "assumed", "label": f"Ageing below {CURVE[-1][1]}",
         "value": f"{BELOW_4['slow']:g} points a year. A fast case uses {BELOW_4['fast']:g}.",
         "source": "The Indiana study has no measurements below 5. We carry its last measured rate on, and run a second case at twice that rate.",
         "firmer": f"A second survey of the stretches now at {CURVE[-1][1]}."},
        {"group": "assumed", "label": "Seal coats per surface", "value": "Two at most, then an overlay.",
         "source": "Ours, so that sealing cannot be repeated forever on an ageing surface.", "firmer": "County practice."},
        {"group": "assumed", "label": "Inflation",
         "value": f"{100 * RATES['inflation']:g}% a year from {PRICE_YEAR}, applied to every price. A second case uses {100 * RATES['inflation_high']:g}%.",
         "source": "Ours, inside the range of the Federal Highway Administration's National Highway Construction Cost Index: "
                   "about 4% a year from 2003 to 2019, about 5% a quarter in 2021–22, 0.6% in fiscal 2025.",
         "firmer": "The rate the county budgets with."},
        *of["not_used"],
    ]
    return rows


def caveat(curve, segs, k, plans, survey, years):
    """What the reconstruct-at-failure total rests on: the same plan with a failed stretch reclaimed in place."""
    jobs, _, low = run_plan(curve, segs, k, "reclaim", survey, years)
    total, on_time = sum(j["cost"] for j in jobs), sum(j["cost"] for j in plans[PLANS[0][0]][0])
    return (f"Assumes a failed stretch is reconstructed at {_money(COST['rebuild'])} a mile, as the PASER manual calls for. "
            f"If the county would reclaim it in place at {_money(COST['fdr'])} a mile instead, waiting costs ${total / 1e6:.2f}M "
            f"over the {len(years)} years in {PRICE_YEAR} dollars, {'less' if total < on_time else 'more'} than {PLANS[0][1]} "
            f"(${on_time / 1e6:.2f}M), and an average mile spends {round(low)} of the {len(years)} years rated 3 or lower.")


def run(road_id, out, county, county_name, start=2027, years=25):
    rd = Path(out) / county / "roads" / road_id
    ratings_doc = json.loads((rd / "ratings.json").read_text())
    basis = json.loads((REVIEWS / road_id / "forecast_basis.json").read_text())
    built, survey = basis["built_year"], basis["survey_year"]
    segs = segments(ratings_doc)
    span = list(range(int(np.floor(survey)) + 1, start + years))       # every 1 January from the survey to the last plan year
    plan_years = list(range(start, start + years))
    cases, shown = [], None
    for pace_mode, below in CASES:
        curve = Curve(below)
        k = paces(curve, segs, built, survey, pace_mode)
        nw = no_work(curve, segs, k, survey, span)
        cls = np.vectorize(klass)(nw)
        bill = restore(nw, segs)
        plans = {key: run_plan(curve, segs, k, key, survey, plan_years) for key, _, _ in PLANS}
        failed = next((y for y, row in zip(span, cls) if row.max() <= 2), None)
        cases.append({"label": f"{'This road’s pace' if pace_mode == 'own' else 'Indiana pace'}, {BELOW_4[below]:g} a year below {CURVE[-1][1]}",
                      "shown": shown is None, "failed_from": failed, "restore_10yr": round(float(bill[span.index(start + 10)])),
                      "totals": {key: round(sum(j["cost"] for j in jobs)) for key, (jobs, *_) in plans.items()}})
        if shown is None:
            shown = {"k": k, "nw": nw, "cls": cls, "bill": bill, "plans": plans,
                     "caveat": {"rebuild": caveat(curve, segs, k, plans, survey, plan_years)}}
    k, nw, cls = shown["k"], shown["nw"], shown["cls"]
    recs = []
    for i, s in enumerate(segs):
        recs.append({"id": f"{road_id}:forecast:{int(s['a'])}",
                     "ref": {"road_id": road_id, "station_ft": s["a"], "station_end_ft": s["b"]},
                     "surveyed": s["rating"], "group": "cracked" if s["cracked"] else "rest", "pace": round(k[s["cracked"]], 3),
                     "no_work": [round(float(v), 3) for v in nw[:, i]], "no_work_class": [int(v) for v in cls[:, i]],
                     "quality": {"review": "unreviewed", "flags": ["forecast"]}})
    extra = {
        "system": "PASER", "built_year": built, "survey_year": survey, "start_year": start, "years": span,
        "price_year": PRICE_YEAR, "rates": RATES,
        "treatments": [{"key": t[0], "label": t[1], "rating_min": t[2], "rating_max": t[3], "cost_per_mi": t[4], "gain": t[5]} for t in TREATMENTS],
        "plans": [{"key": key, "label": label, "detail": detail, "jobs": shown["plans"][key][0],
                   **({"caveat": shown["caveat"][key]} if key in shown["caveat"] else {})} for key, label, detail in PLANS],
        "restore": [{"year": y, "cost": round(float(b))} for y, b in zip(span, shown["bill"]) if y >= start],
        "inputs": inputs(segs, k, ratings_doc, basis, built, survey, county_name),
        "cases": cases,
        "sharpen": [
            {"label": f"{county_name} bid prices", "why": "Replaces the Indiana prices. Every dollar figure moves with them."},
            {"label": "A second survey", "why": "Two ratings of the same stretch give a rate measured on this road, and show whether the cracked stretch is speeding up."},
            {"label": "The paving record", "why": "Says whether the last paving was new pavement or an overlay, and what lies under the cracked stretch."},
            {"label": "A one-week truck count", "why": "Not needed for the forecast. It would say whether trucks explain the cracked stretch."},
        ],
    }
    prov = provenance("model", f"roads/{road_id}/ratings.json; pavement_reviews/{road_id}/forecast_basis.json",
                      method="each segment aged along the Indiana untreated-asphalt curve (IU PPI 2024) at the pace its group has kept since paving; "
                             "work by rating from the Asphalt PASER Manual (Wisconsin TIC 2002); Indiana 2023-24 prices",
                      captured_on=ratings_doc["provenance"].get("captured_on"))
    path = write_dataset(out, county, road_id, "forecast", prov, recs, **extra)
    return path, recs, {p["key"]: shown["plans"][p["key"]][1] for p in extra["plans"]}, cases
