# Roadside measurements: are they right? (2026-11-26)

> **2026-11-30 update (number audit).** The ditch is now the first low past the edge at least 0.5 ft deep with ground rising beyond it; before, it was the lowest ground anywhere in the section, which on about 150 sides was a field 40-60 ft out (64+95 RT: real ditch at 20 ft). The foreslope runs to the ditch toe, and a 10-ft stretch steeper than 1V:3H between edge and ditch decides the side (59+45 RT: 1:8.7 before, 1:2.6 now). At junctions without paint the edge is interpolated from Beaverton's painted edge line either side. New paved-side counts: 1,368 foreslopes, 14 steeper than 1V:3H, 123 between 1V:3H and 1V:4H; recoverable width median 10.7 ft. Counts below are from before this change.

Script: `pipeline/verify/roadside_check.py` (output `roadside_check.out`, tables `roadside_check.csv`, `roadside_repeat.csv`,
`roadside_3dep.csv`, `roadside_photo_sample.csv`). Beaverton Rd, 723 paved sections with measured edges (1,446 edges).

## Summary

| Measurement | Verdict |
|---|---|
| Edge drop-off as published (`edge_dropoff_in`) | **Wrong definition.** It is the median height 0.25–1 ft inside the edge minus 0.25–1 ft outside, so it includes the slope of the ground beside the pavement. It reads 1.8 in higher than the step itself (median). Repeatable, but it does not measure a drop-off. Not used by the new pages. |
| Vertical step at the edge (two fitted lines) | Median **0.4 in**; 7% of edges at 2 in or more (published: 66%). Repeatable between passes (median difference 0.06 in) but **sensitive to where the edge is**: moving the edge 0.5 ft changes it by 0.6–0.8 in. Use with that caution; needs field confirmation. |
| Ground beside the edge | Falls away at a median **22%** (about 1V:4.5H) in the first 2 ft. This, not a vertical step, is Beaverton's edge condition: a sloped soil wedge left as the pavement was raised. |
| Ditch depth below the edge | **Confirmed.** Against USGS 3DEP 1-m DEM at 29 sections (15 of the deepest ditches): r = 0.99, ours 0.20 ft deeper (median; the DEM smooths ditch bottoms), 91% within 0.5 ft. Ditch position across the road within 3 ft at 82%. |
| Foreslope class, edge to ditch | Agrees with 3DEP at 56 of 56 sides, **but that is weak evidence**: nearly every side is flatter than 1:3 in both. Measured edge to ditch bottom (the Roadside Design Guide's way), only **2 sections on the whole road are steeper than 1:3** (197+70 LT and 195+20 LT, both 1V:3.0H). The 2-ft slope bands on the Roadside page flagged 70 "critical runs" because they catch short steep pieces inside gentle slopes; they overstate, are finer than the DEM, and are not independently checked. Findings should use the edge-to-ditch slope; the bands stay only as a picture of where the slope is steepest. |
| Shoulder width | Not checked. Photos show no paved shoulders on the sampled sections: about 1 ft of asphalt past the edge line, then a 1–2 ft soil or gravel strip, then turf. |
| Overlay simulator | Depends on the step and the ground slope; its drop-off figures follow the step caution above. |

## 1. Published value vs the step alone

| | median | IQR | at or over 2 in |
|---|---|---|---|
| published (window medians) | +2.24 in | +1.85 to +2.60 | 66% |
| same window recomputed from sections.json | +2.22 | +1.80 to +2.58 | (r = 0.87 with published) |
| step alone: pavement line 0.5–3 ft inside, ground line 0.5–2.5 ft outside, gap at the edge | +0.41 | −0.19 to +1.08 | 7% |
| lowest ground within 2 ft outside | +5.32 | +4.40 to +5.97 | 95% (this is the 22% slope over 2 ft, not a step) |

## 2. Edge position
Median change when the edge moves 0.5 ft in / out: window 0.36 / 0.42 in; step 0.61 / 0.78 in. The edge comes from the
photo masks; a 0.5-ft error is plausible. The step is only as good as the edge.

## 3. Repeat passes (method error, not Beaverton)
Caledonia and Garden Prairie, two drives over the same edge (grids from the IRI diagnosis), same edge position, 96
25-ft section-edges: window difference median 0.02 in (90% under 0.20); step 0.06 in (90% under 0.85). The LiDAR
surface repeats well; the problem is the definition and the edge position, not noise.

## 4. Photos (32 edges, stratified; contact sheets in the session scratchpad)
Photos cannot give inches. What they show: no paved shoulders; a soil or gravel strip beside the pavement, often with
tire ruts worn into it (#1, #7, #9, #10, #25, #26); turf sloping down beyond. Where the published value is high and the
step is low (#0, #3, #24, #27) the photos show sloped turf with no visible step.

## 5. USGS 3DEP
See the summary table. LiDAR minus DEM ditch depth: median +0.20 ft, IQR +0.08 to +0.35.

## What would settle it
Ten field measurements with a level and a ruler (step height and slope in the first 2 ft) at sections chosen from
`roadside_photo_sample.csv` (high, low and disagreeing values). Until then the portal shows the step with its caution
and the edge slope as measured, and no longer the published drop-off.

## Fixes applied (2026-11-27)

Script: `pipeline/verify/roadside_fix_check.py` (output `roadside_fix_check.out`, tables `roadside_fix_check.csv`,
`roadside_fix_3dep.csv`). Code: `pipeline/aria/adapters/roadside_edges.py`, called from `lidar_surface.sections()`.
Same 721 paved sections (1,442 edges) before and after.

**Where the pavement edge is.** Every estimate was measured outward from the LiDAR edge-line paint, which comes from
the same point cloud as the ground:

| estimate | asphalt past the paint (median) |
|---|---|
| old photo-mask edge (absolute position) | 1.16 ft |
| photo edge line vs LiDAR paint (photo registration error) | 0.32 ft |
| asphalt past the paint inside each photo (mask edge minus mask edge line, same image) | 0.79 ft |
| LiDAR-traced edge (`edges_lidar.py`: slope, intensity, roughness) | 0.55 ft |
| LiDAR intensity: the asphalt-to-soil brightness change (only 39% of edges show one) | 1.04 ft |
| LiDAR ground: where it starts to fall faster than 8% | 0.5 ft *inside* the paint |

The photos put the edge about 0.3 ft too far out, because they are registered 0.3 ft outward of the LiDAR. The
asphalt past the paint is about 0.8 ft: the three independent estimates give 0.55, 0.79 and 1.04 ft. Edge by edge,
none of them agree with each other (r 0.06 to 0.09), so only the local level can be trusted. **The edge is now the
LiDAR paint plus the photo-measured width past it, taken as a median over about 500 ft** (where there is no paint, the
photo edge moved by the local registration offset). This moved the edges a median 0.37 ft inward. The edges are also
smoother: the change from one section to the next was 0.17 ft median before and is 0.07 ft now. Each edge carries
its measured spread (`pavement_edge_spread_ft`, median 0.43 ft, 90% under 1.4 ft). The asphalt rounds off: the
ground already falls 11–16% just past the paint, so there is no sharp break.
IDOT SURF_WTH (20 ft) matches the painted width (paint to paint 19.97 ft) and not the asphalt (21.5 ft). It
confirms the paint, not the edge.

**Edge step** (`edge_dropoff_in`, same field name, so the old page shows it too) is now the step at the new edge:
median **+0.10 in** (IQR −0.40 to +0.60). **35 edges (2.4%) are at 2 in or more**; before, the published value had
959 (66.6%), and the step at the old photo edge had 169. Each step has a measured uncertainty: how much it changes
when the edge is put at the other estimates found at that edge. The median is 0.7 in and 90% are under 1.8 in. Only
1 edge is still at 2 in or more at the low end of its uncertainty. With the edge at paint + 0.55 / 0.80 / 1.00 ft,
the count at 2 in or more is 5 / 15 / 45. The step is small everywhere. Exactly which edges cross 2 in depends on
where the edge is, and that is not known to better than about 0.4 ft.

**Ground beside the edge** (`edge_fall_pct`, new): median 22% falling (IQR 18–25%), and steeper than 1V:4H at 23%
of edges. This, not a step, is Beaverton's edge condition.

**Foreslope and ditch** (`foreslope_ratio`, `ditch_depth_ft`, `ditch_offset_ft`, new; edge to ditch bottom). No
side is steeper than 1:3. One is exactly 1V:3.0H (197+70 LT). **54 sides at 53 sections are steeper than 1:4**
(68 measured from the old edge). Against 3DEP at the same sections, with the new edges: ditch depth r 0.98, ours 0.31
ft deeper (median). The foreslope is in the same class at 1:3 for all 44 sides and at 1:4 for 89%. Our slopes read
about 0.9H steeper than the DEM, which smooths ditches. The Roadside page now raises its findings from this slope;
the 2-ft bands are only a picture.

**Shoulder: not measured.** The outer line of the unpaved strip, measured past the edge, is 2.1 ft by the photos,
1.3 ft by the LiDAR trace and 1.8 ft by intensity (where turf shows). Edge by edge they do not agree (r 0.0, 0.5–0.9
ft apart). IDOT lists 4–7 ft. The strip falls at the edge-fall rate (~22%), so it is the top of the foreslope, not
a shoulder, and a rollover there would be meaningless. `shoulder_width_ft` is published as null with that reason.
`shoulder_edge_ft` is no longer published, and the page shows no shoulder slope or rollover.

**Frames.** `pavement_edge_ft` and `ditch_offset_ft` are now offsets from the road centre line, the frame the app
already used (points + `ref.offset_ft`). Before, they were from the section's own centre line (a median 0.09 ft off,
up to 40 ft at junctions). Section heights are tied to 3DEP (+3.21 ft). All relative values are computed from
untied heights.

**Rebuild.** Use the trajectory rows the run used, `~/aria-data/runs/beaverton_out/beaverton_T4.csv`. The
Downloads trajectory has more than one road's track 4: it gives a 32,538-ft path and stations off by thousands of
feet. Use `--idot raw_data/idot_beaverton_rd_lrs.geojson`. With `raw_data/survey/beaverton/idot_inventory.geojson`
every section came out flagged as unpaved.

**Still open.** Ten field measurements (level and ruler) would settle two things: the asphalt width past the paint
(0.55–1.0 ft by our estimates) and the step at the edges that are near 2 in.

## Edge = paint + 0.45 ft, terrain, backslope and clear zone (2026-11-27, later)

Script: `pipeline/verify/terrain_sections_check.py` (output `terrain_sections_check.out`, tables
`terrain_sections_3dep.csv`, `terrain_objects_photo.csv`). Code: `roadside_edges.py`, `roadside_objects.py`,
`dem_terrain.py`, `lidar_surface.sections()`, `lidar_web.py`, `lidar_contours.py`.

### Where the pavement edge is (replaces the photo-width edge above)

The painted edge line was used as a ruler in full-size photos (`verify/edge_ruler_check.py`, 44 edges, repeatable to
0.05 ft). The asphalt runs a median 0.46 ft past the paint centre. **The edge is now the LiDAR paint + 0.45 ft at every
edge**: against the ruler it is off by −0.01 ft on average, 0.17 ft typically, and within 0.25 ft at 84% of edges. None
of the edge-by-edge methods (photo masks, LiDAR trace, brightness) followed the ruler, so one constant is used. Where
there is no paint (junctions, the gravel end) the old photo edge is kept and the section is flagged `edge-no-paint`.
The old "spread" field is no longer published; the step's uncertainty is now how far it moves when the edge moves
0.17 ft either way (median 0.4 in, 90% under 1.4 in).

| Paved sections (721) | Before (paint + photo width) | Now (paint + 0.45 ft) |
|---|---|---|
| Edge step, median (IQR) | +0.10 in (−0.40 to +0.60) | −0.10 in (−0.50 to +0.30) |
| Edges with a step of 2 in or more | 35 | **7**: 5 with paint (103+95 L, 181+70 L, 214+94 L, 224+94 R, 226+69 L) and 2 at junctions with no paint (69+70 L, 122+69 R) |
| Ground beside the edge, median fall | 22% | 20% (steeper than 1V:4H at 14% of edges, was 23%) |
| Foreslopes steeper than 1:3 / 1:4 | 0 / 54 | 0 / 48 |
| Edge-to-edge width, median | 21.5 ft | 20.9 ft |

**89+20–90+20 and 212+19–213+19 (left).** The photo-mask edge in the Colab profile pulls in to 6–7 ft from the
centre line there. The LiDAR does not agree: the paint is continuous, the edge sits at 10.1–10.3 ft, the lane surface
from 1.5 to 9.5 ft out is one plane (largest departure 0.2 in), and the steps are −0.8 to +0.7 in. The pull-in is a
photo-mask error, not a broken edge. Wheel-path work should use `pavement_edge_ft`, not the Colab `pave_L_ft`.

### Point tiles: no more seams

The 3D point tiles used to carry one datum tie per 250-ft tile, so neighbouring tiles stepped by up to 0.12 ft. Every
point now carries the tie at its own station (tile origin + the rest in the point's height, to 0.01 ft). The tiles
were rewritten into a new folder, checked byte by byte (same points, colours and classes; only heights changed) and
swapped in with one atomic rename; the index was backed up beside it.

| | Before | After |
|---|---|---|
| Step at tile joins, measured from the ground points (91 joins) | median 0.008 ft, max 0.118 ft | median 0.003 ft, max 0.021 ft |
| Point-tile ground − crown | 0.00 ft | 0.00 ft (IQR ±0.01) |
| Contours | | identical (the contour grid takes the tie back off exactly) |

One join, 47+50, still shows 0.09 ft before and after: it is where the gravel meets the asphalt.

### Wider terrain from USGS 3DEP (new `terrain` dataset)

The LiDAR stops 60 ft from the drive. Beyond it, out to about 500 ft, the portal now has whole-foot contours from the
public USGS 3DEP 1-m DEM (915 lines, 0.8 MB, 940–1005 ft). Every line says `source: usgs-3dep-1m`; they are not our
LiDAR, are coarser and smooth out ditches. Where the two meet at 57–60 ft out, the DEM is 0.10 ft (left) and 0.01 ft
(right) above the LiDAR ground, 90% within 0.26 ft. Because the ground is flat there, the same 1-ft level can cross
the boundary some distance apart: median 9 ft, 71% within 20 ft. The downloaded DEM matches 3DEP's own point queries
(median +0.03 ft).

### Drainage along the ditches (`drainage` dataset)

- **Which way the water runs:** 97 ditch reaches from the LiDAR ditch bottoms (34 down-station, 42 up-station,
  21 flat). Where both are clearly sloped, the 3DEP DEM along the same ditch line agrees on the direction for all
  73 reaches.
- **Low points:** 11 places where the ditch bottom lies at least 0.25 ft below the high points either side. The DEM's
  lowest point is within 25 ft at 7 of them and within 100 ft at 10.
- **Flow paths:** from each low point, the path down the 3DEP DEM. Three cross the road, at 59+95, 224+44 and
  226+69, so a cross culvert is likely there. The DEM does not see pipes, so these are leads, not findings.

### Backslope (new)

Measured from the ditch bottom to the first point where the ground levels off (rises less than 1V:10H over the next
2 ft): height and steepness, 1V:nH. Where the LiDAR ends before the top (52 sides), the DEM continues the section.
956 sides have one: median height 1.2 ft, median steepness 1V:6.7H; 142 sides have none (the ground beyond the ditch rises less than 0.3 ft).

**Check against 3DEP** at the 56 check sides: the DEM finds the backslope at 34 of the 38 where we do. The heights
agree (LiDAR − DEM median +0.13 ft, 79% within 0.5 ft, r 0.51). The steepness cannot be checked this way: 1-m cells
flatten a 5–10 ft slope (DEM median 1V:16H against our 1V:8H). Treat backslope steepness as measured but unchecked.

### Clear zone (new)

- **What it is measured against:** AASHTO Roadside Design Guide (4th ed., 2011), Table 3-1, for 55 mph (the Illinois
  rural statutory limit, a setting: `--design-speed-mph`) and under 750 vehicles a day (volume unknown).
- **Suggested distances, from the edge of the traveled way:**
  - foreslope 1V:6H or flatter: 12–14 ft;
  - 1V:5H to 1V:4H: 14–18 ft;
  - 1V:3H: not recoverable;
  - cut slopes: 8–12 ft.
  - Please confirm these against your copy of the guide.
- **Recoverable width:** from the edge line out to the first of these:
  - the pavement edge, where the foreslope (edge to ditch) is steeper than 1V:4H;
  - the bottom of a ditch 0.5 ft deep or more;
  - any 10 ft falling faster than 1V:4H, where there is no such ditch;
  - a fixed object.
- **Not applied:** the curve adjustment, and the RDG ditch-shape charts.

| Paved sides (1,442) | |
|---|---|
| Recoverable width, median | 11.8 ft (10–90%: 7.6–49 ft) |
| Meets the high end of the range | 521 |
| Within the range | 97 |
| Short of the low end | 776: 696 end at the ditch bottom (typically 8–12 ft from the edge line), 58 at a steep slope with no ditch, 22 at a fixed object |
| Foreslope too steep for the table (1V:3H to 1V:4H) | 48 |
| What ends it | ditch 990, end of the LiDAR 246, fixed object 100, steep slope 106 |

The same rule on the 3DEP section gives a recoverable width 1.7 ft wider (median, 40 sides), because the DEM puts
ditch bottoms further out.

### Fixed objects inside the clear zone (new)

- **What is listed:** 103 objects, each with its station, side, offset from the centre line and distance from the
  edge line: 36 signs, 29 utility poles, 24 trees, 13 mailboxes and 1 unlisted pole. 46 are inside the low end of the
  range.
- **Where they come from:**
  - Poles, signs and mailboxes come from `assets.json`; rejected ones are left out.
  - Trees are narrow, upright columns of above-ground LiDAR points that rise 10 ft or more and have a crown.
- **Photo check:** each object was marked in the nearest photo and looked at.
  - Poles: 5 of 5 present.
  - Signs: 5 of 5 present, but 2 of them are mailboxes that `assets.json` lists twice.
  - Trees: 9 of 18 were trees, 1 was a utility pole missing from `assets.json`, 2 unclear, and 6 were not fixed
    objects (shrubs, a marker post, empty grass). Two guy wires that first came out as trees were removed by an
    upright rule.
  - The LiDAR trees are therefore **candidates**: about half are real. Each one says so in its source.

### Still open

- The tree search needs a better test for trunks against shrubs, or a review pass by eye.
- Backslope steepness has no independent check finer than the 1-m DEM.
- The RDG table values should be confirmed against the guide.
- Traffic volume would narrow the clear-zone range.
