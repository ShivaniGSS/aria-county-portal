# Crashes on Beaverton Rd

Police-reported crashes on Beaverton Rd from State Line Rd (0+00) to Hunter Rd (228+37), 2014 to 2025.
Built by `aria crashes --road beaverton-rd` (pipeline/aria/adapters/crashes.py) and checked by
`pipeline/verify/crash_check.py` (output in `pipeline/verify/crash_check.out`). Data fetched 2026-11-27.

## Short answer

In 12 years of IDOT records, **one crash can be placed on Beaverton Rd with confidence**: 5 November 2024,
property damage only, a vehicle hit a parked vehicle at the Blaine Rd intersection (162+39), wet road, dark.
**Two more** were placed at Beaverton intersections, but the public record does not say whether they happened on
Beaverton or on the cross street. **Three** placed at or near Beaverton were on the cross streets. There were no fatal or
serious-injury (A) crashes on Beaverton. NHTSA's national fatal-crash file (FARS) agrees: the nearest fatal crash
in 2014-2024 was 2.3 miles away.

With one to three crashes in 12 years, the numbers cannot show a trend, a problem spot, or whether the road is
safer or less safe than similar roads. They can show that no part of the road has a cluster of reported crashes.

## Sources

| Source | Years | What it gives | Access |
|---|---|---|---|
| IDOT statewide crash layers, one per year, on IDOT's ArcGIS Online site: `https://services2.arcgis.com/aIrBD8yn1TDTEXoz/ArcGIS/rest/services/<layer>/FeatureServer/0` with layers `Crashes_2014_SDMExtract` to `Crashes_2018_SDMExtract`, `Crashes2019`, `Crashes_2020`, `CRASHES2021`, `CRASHES_2022`, `CRASHES_2023`, `CRASHES__2024`, `CRASHES___2025` | 2014-2025 (2025 frozen; 2026 not yet published) | a point for every reported crash plus date, severity (KABCO), type of first crash, surface, light, weather, IDOT route and mile when IDOT could place it on a route; from 2025 also the street name and the distance from the reference point | free, no account |
| IDOT traffic counts (AADT), the "Getting Around Illinois" counts: layer `ADT_COMP_2020Dissolved` on the same site (updated from ADT_COMP_2024) | counts dated 2023 | AADT 200 (47+38 to 162+13) and 225 (162+13 to 228+38) on county highway 5-0009 | free |
| IDOT roadway inventory 2017 (`D2_Roads_2017`, cached in `raw_data/`) | AADT dated 2013 | AADT 50 on the gravel township road 7-0086 (0+00 to 47+38), which has no count in the newer layer; functional class of each road | free |
| NHTSA FARS national files, `https://static.nhtsa.gov/nhtsa/downloads/FARS/<year>/National/FARS<year>NationalCSV.zip` | 2014-2024 | every fatal crash in the US with a location | free; used only as a check, not stored |
| IDOT fatal-crash layer `FatalCrashMultiYear` | 2012-2015 | none near Beaverton | free; not downloaded (it carries officer fields) |
| IDOT deer-crash layers `IllinoisDeerCrashes_2009` to `_2013` | 2009-2013 | none near Beaverton | free |

No Boone County crash data source was found online.

The records include only crashes that meet Illinois' reporting threshold: any injury, or property damage over
$1,500 ($500 if a driver was uninsured). Smaller crashes, and crashes never reported, are not in any of these sources.

## What was kept, and privacy

Only these fields are ever requested from IDOT: date, severity, crash type, surface, light, weather,
intersection-related, route and mile, functional class, the point, and (2025) the street name and the distance
from the reference point. Report numbers, house numbers, agency and officer fields, and anything about people are
never downloaded. The cached download is `raw_data/idot_crashes_beaverton_rd.json`. The check script
confirms that no other field is stored.

## How each crash was placed

Each crash point is projected onto the road's centre line to get a station and a signed offset (positive = right
looking up-station, that is, west, since stations increase southbound). Crashes farther than 250 ft from the centre line are on
other roads; there were 8 such crashes in the search box (2,000 ft around the road). They are counted but not kept.

Each kept crash is then given to a road:

1. **The street named on the report** (2025 only; earlier public layers have no street name).
2. **IDOT's key route**, when IDOT placed the crash by route and mile. Route 9 = Beaverton (county highway 5-0009);
   route 39 = Hunter Rd.
3. **The geometry otherwise.** More than 75 ft off the centre line = on the cross street the point lies on.
   Within 75 ft and within 250 ft of a cross street = **undecided**: the public fields cannot say which road.

IDOT's functional class for each crash looked like a way to settle the undecided ones (for example, a "minor
collector" crash at Manchester would be on Manchester, because Beaverton is a local road). We tested this on the
2025 Boone County crashes, where the street is named. Where the two roads differ in class, the clue picked the
right road 96 times and the wrong road 49 times (66%). That is too weak to decide, so it is shown only as a clue.

## How accurate the locations are

IDOT's points are placed in three ways, and the dataset records which one (`located_by`):

- **By route and mile** (`route_milestation`): IDOT placed the crash on its route network. The mile is given to
  0.01 mi, so the position along the road is good to about ±26 ft. The 2024 Blaine Rd crash is one of these:
  mile 2.15 on 5-0009, which our key-route ties put at 162+36, and the point projects to 162+39.
- **Reported coordinates** (`reported_coordinates`): latitude and longitude rounded to 0.0001° (about ±20 ft).
  These are often **not the crash spot**. Both 2025 crashes of this kind sit exactly on a Beaverton intersection,
  but their reports say the crash was 0.10 mi east (on Hunter Rd) and 0.25 mi east (on State Line Rd) of the
  reference point. The point is the reference intersection. Before 2025 the distance is not public, so the two
  undecided crashes (2021 at Manchester, 2022 at Hunter) may also have happened up to some distance away along
  either road. The 2022 crash has exactly the same coordinates as the 2025 Hunter Rd crash that was really 0.10 mi
  east.
- **Geocoded** (`geocoded`): placed on a local road by IDOT; IDOT does not publish the method. None of these were
  kept for Beaverton.

## The crashes

| Date | Station | Severity | Type | Conditions | Road | Why |
|---|---|---|---|---|---|---|
| 2019-07-04 | 228+40, 208 ft east | O | Animal | dry, dark | Hunter Rd | IDOT placed it on route 39, mile 7.07 |
| 2021-07-14 | 47+73 (Manchester) | O | Other object | wet, daylight, rain | undecided | reported coordinates at the intersection; class 'minor collector' (Manchester's) |
| 2022-10-10 | 228+51 (Hunter) | B | Animal | dry, dark | undecided | reported coordinates at the intersection; class 'major collector' (Hunter's) |
| 2024-11-05 | 162+39 (Blaine) | O | Parked motor vehicle | wet, dark | **Beaverton Rd** | IDOT placed it on 5-0009, mile 2.15; intersection-related |
| 2025-01-26 | 228+51 (Hunter) | O | Animal | dry, dark | Hunter Rd | report: Hunter Rd, 0.10 mi east |
| 2025-10-14 | 0+32 (State Line) | O | Front to rear | dry, daylight | State Line Rd | report: State Line Rd, 0.25 mi east |

Severity: K fatal, A serious injury, B minor injury, C possible injury, O property damage only.

**Crashes coded to Beaverton Rd that fall off it:** none. Street names are public only for 2025; a county-wide
search of 2025 found no crash naming Beaverton Rd (or naming it as the cross street), on this stretch or on
Beaverton south of Hunter. For 2014-2024 this check cannot be done from public data.

## Analysis

**By year.** On Beaverton: 2024 one crash, every other year none. Including the undecided ones: 2021 one, 2022 one,
2024 one.

**By severity.** On Beaverton: one O. Including the undecided ones: one B (2022, deer at Hunter), two O. No K or A.

**By place.** No crash anywhere along the segments between cross streets (State Line to Manchester, Manchester to
Coon Trail, Coon Trail to Randall, Randall to Blaine, Blaine to Hunter). Everything kept is at an intersection:
Blaine 1 (Beaverton), Manchester 1 (undecided), Hunter 1 undecided plus 2 on Hunter Rd, State Line 1 on State Line Rd.
Because reported coordinates are often the reference intersection, "at an intersection" partly reflects how
crashes are located, not only where they happen.

**By type.** On Beaverton: one parked-vehicle crash. No run-off-road type crash (fixed object, overturned) was
placed on Beaverton. Animal (deer) crashes are the most common type around the road (3 of 6 kept, all at night),
and the one injury crash was a deer crash, but none of the three is known to be on Beaverton. The public data has no
run-off-road field; fixed object, other object, overturned and other non-collision are grouped as the nearest
proxy (`single_vehicle_object`).

**Rates.** The road is 4.35 mi.

- Per mile: 1 crash in 12 years = 0.02 crashes per mile per year (0.06 if the two undecided ones were on Beaverton).
- Per vehicle-mile: traffic is about 3.3 million vehicle-miles over the 12 years (AADT 50 on the gravel stretch,
  200-225 on the paved county highway, applied to every year). That gives 0.30 crashes per million vehicle-miles,
  with a 95% interval of 0.01 to 1.67. With the undecided ones: 0.90 (0.19 to 2.62).

**What cannot be concluded.** With one to three crashes, the rate's interval is wide enough to include rates
well below and well above typical rural two-lane roads, so no comparison is possible. No segment or intersection can
be called a problem spot, and no trend over time can be read. The AADT figures are single counts (2023, and 2013 for
the gravel stretch) applied to all 12 years, so the vehicle-mile rates are approximate. Crashes below the reporting
threshold, and unreported ones (common for single-vehicle deer and ditch crashes on rural roads), are missing.

## What would need a request

The public layers do not give, before 2025, the street name or the distance from the reference point. To settle the
two undecided crashes (2021-07-14 at Manchester, IDOT crash ID 11368269; 2022-10-10 at Hunter, ID 11916820),
and to check whether any 2014-2024 crash on Beaverton was placed elsewhere:

- **IDOT Crash Information Section**, by email to DOT.DTS.DataRequests@illinois.gov or by mail to 2300 S. Dirksen
  Parkway, Springfield, IL 62764 (phone 217-782-7820). Ask for: Boone County crashes 2014-2024 on Beaverton Rd
  (county highway 5-0009 and township road 7-0086, LeRoy Township), with the location fields: street name, at-
  intersection-with street, distance and direction from the reference point, route and milestation. No personal
  data is needed.
- **IDOT Safety Portal**: gives individual crash reports and GIS mapping, but an account must first be vetted by the
  County Engineer (Boone County Highway Department) and then approved by IDOT. The county engineer's office is the
  right one to request it.
- **The investigating agency** (Boone County Sheriff for these rural crashes) holds the full reports.
