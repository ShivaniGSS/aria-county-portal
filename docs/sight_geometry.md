# Beaverton Rd: road geometry and sight distance (2026-11-27)

Code: `pipeline/aria/adapters/geometry.py`, `sight.py`, `corridor.py`. Commands: `aria geometry`, `aria sight`.
Datasets: `geometry.json`, `sight.json` (schemas `contract/schemas/geometry.schema.json`, `sight.schema.json`).
Checks: `pipeline/verify/sight_check.py`, saved output `sight_check.out`; tests `pipeline/tests/test_sight.py`.

Stations increase southbound. SB = up-station, in the lane right of the centre line (West, RT). NB = down-station (East, LT).

## The short version

| Check | Result | How sure |
|---|---|---|
| Horizontal curves | **None that matter.** The road is a section-line road: the largest bend is 1.8°, and its radius is over 8,700 ft. Normal crown throughout, with no superelevation. | High: three independent lines agree within 0.3° |
| Curve warning signs | **None needed, none present, none wrong.** The only W1 sign is the W1-7 arrow at Coon Trail, which is a T-intersection sign | High |
| Vertical curves | 24 crest and sag curves. **3 short crests fail the 55-mph K**, at 55+02, 62+47 and 120+02; the crossing humps at Manchester (47+77) and Hunter (228+22) are also short but traffic is stopping there | High: the formula and the 3D sight lines agree |
| Stopping sight distance | **9 short stretches at 55 mph** (3 of them approaches to stop signs). 6 of them are also short at 45 mph. The worst are 59+50 to 62+10 SB (320 ft) and 64+70 to 67+10 NB (310 ft), for the crest at 63+30. All are caused by terrain, not vegetation | High |
| Passing zones | **No unsafe passing zone.** (The marginal 50-ft end at 156+90 came from a bug that never split a line where its passing type changes; with the line split, 154+69–158+99 is no passing.) 17 no-passing stretches have enough sight distance; 9 of them are near crossings | High for sight distance; 90% for the paint type |
| Intersection sight triangles | Coon Trail, Randall and Blaine are checked in full. **One fails: Randall Rd west leg looking north, 380 ft against 610 ft**, blocked by a large tree at the NW corner. Manchester and Hunter are **not checkable**: Beaverton stops there, and the triangle runs along the cross street, outside the LiDAR | High / not checkable |
| Overhead clearance | Lowest wire **16.0 ft at 62+86** (one cable). It meets the 15.5-ft NESC value for communication cable, but not 18.5 ft for a primary conductor. Branches **9.3–10.9 ft over the west edge at 44+25–44+66** (gravel) | High (photo-confirmed) |
| Sign lateral offset | 11 of 34 traffic signs and plaques are under the 12-ft guidance (edge + 0.45 ft). 1 is under 6 ft; **none is under the 2-ft minimum** | Medium: the edge is known to about ±0.4 ft |

## Speed used

- **Speed limit.** IDOT's inventory for this road is not blank. `raw_data/idot_beaverton_rd_lrs.geojson` has `SP_LIM` 55 on route 5-0009, and 45 from mile 1.95 to 2.33. That 45 is Blaine (151+55 to 171+87). The R2-1 signs in `assets.json` sit at **152+73** (facing SB) and **171+52** (facing NB, "45"). I use the signs as the ends of the zone.
- **Statutory limit.** Everywhere else I use 55 mph, the statutory limit outside an urban district: 625 ILCS 5/11-601(d-1). I checked the text on FindLaw (current to 2025-01-01); ilga.gov refused the request.
- **Other speeds.** Every result also gives the requirement at 45 and at 55 mph.

## 1. Alignment

### Horizontal

The painted centre line was simplified to straight tangents, with a tolerance of 0.5 ft. Each bend has a deflection and a smallest radius. The radius comes from a circle fitted to 200 ft of line; this is a lower bound, because noise only makes the line look tighter.

| Bend | Deflection | Radius (lower bound) | Point-mass advisory speed | Curve sign needed? |
|---|---|---|---|---|
| 13+10–26+46 (gravel) | 1.7° L | 30,200 ft | over 80 mph | no |
| 120+58–124+87 (at Randall) | 1.8° R | 8,710 ft | over 80 mph | no |
| 225+60–229+52 (at Hunter) | 1.5° L | 1,350 ft | 45 mph | no: the jog is at a stop sign, so traffic is stopping or starting |

**Advisory speed.** It uses the AASHTO point-mass formula, V² = 15R(e + f): Green Book 7th ed. (2018), Eq. 3-8, with f from the side-friction table (Table 3-7). The superelevation e is the outside lane's adverse crown, about −3%.

**Threshold.** A 55-mph advisory would only start to be needed below a radius of **2,017 ft**. Nothing on the paved road comes close.

**Signs.** MUTCD 11th edition (2023) Section 2C.06 and **Table 2C-4** replace the 2009 Table 2C-5. Table 2C-5 is now chevron spacing.

- **Chart A** makes curve devices *optional* on this road in any case: IDOT functional class "Local Road or Street", AADT 225–300 (2013).
- **Chart B** would apply only with a speed differential of 5 mph or more, and there is none.
- **Assets.** The only W1-series sign is a W1-7 at 69+91, which faces Coon Trail traffic at the T. There are no W13-1P plaques.
- **Verdict:** nothing is missing and nothing is wrong.

**Superelevation:** normal crown on 715 of 721 paved sections (median 2.9% left, 3.0% right). The 6 exceptions are single sections at driveways and crossings. The gravel stretch is not assessed, because its sections are centred on the drive path.

### Vertical

**Method.**

- **Tangents.** The 1-ft crown profile was fitted with tangents. Grade breaks of the same sign within 300 ft were grouped into one curve.
- **Curve fit.** Each curve was fitted as tangent–parabola–tangent, and K = L / |A|.
- **Requirement.** Green Book Table 3-34 gives the crest K: 61 at 45 mph, 114 at 55 mph. Table 3-37 gives the sag K: 79 and 115.
- **Formula sight distance.** Each record also gives the sight distance the curve provides by formula (Eq. 3-41/3-42). A short-but-sharp crest can still give enough sight distance.

**Crests that fail at 55 mph:**

| Crest | A | L | K | Formula SSD | 3D sight-line minimum SB / NB |
|---|---|---|---|---|---|
| 55+01–55+91 | −3.8% | 90 ft | 24 | 332 ft | 360 / 390 ft |
| 62+46–64+26 | −4.7% | 180 ft | 39 | 322 ft | 320 / 310 ft |
| 120+06–120+56 | −2.4% | 50 ft | 21 | 469 ft | 460 / 450 ft |
| 47+71–48+21 (Manchester crossing) | −5.2% | 50 ft | 10 | 233 ft | 210 / 190 ft, at the stop |

**Also short by formula:** the sag at 0+71–4+41 on the gravel, at the State Line stop, has a headlight sight distance of 327 ft.

## 2. Stopping sight distance (Green Book 2018 Section 3.2)

**How it was computed.**

- **Sight lines.** For every 10 ft in both directions, a straight 3D line runs from a 3.5-ft eye at the lane centre to a 2.0-ft object in the same lane. It is tested over the LiDAR ground and the above-ground points (1-ft cells).
- **Blocking rule.** An above-ground object blocks only if the line passes through it for at least 3 of 5 consecutive feet. A single post does not block; a hedge, a tree mass or a building does.
- **Traffic.** Points over the travelled way (traffic) are ignored.
- **Requirement.** Green Book Eq. 3-2/3-3, with t = 2.5 s, a = 11.2 ft/s², the grade over the stopping distance, rounded up to 5 ft as in Table 3-1. Level road: 495 ft at 55 mph, 360 ft at 45 mph.

| Direction | Stretch | Shortest available | Required at 55 mph (grade-corrected) | At 45 mph | Cause |
|---|---|---|---|---|---|
| SB | 44+10–47+00 | 210 ft | 485 ft | short | crossing hump at Manchester. SB stops at 47+40 |
| SB | 51+50–53+40 | 360 | 495 | short | crest 55+30 |
| SB | 59+50–62+10 | 320 | 505 | short | crest 63+30 |
| SB | 117+10–118+20 | 460 | 490 | meets | crest 120+30 |
| SB | 224+10–225+90 | 350 | 495 | short | Hunter crossing. SB stops at 227+93 |
| NB | 48+80–52+20 | 190 | 520 | short | Manchester. NB stops at 48+14 |
| NB | 57+10–58+70 | 390 | 495 | meets | crest 55+30 |
| NB | 64+70–67+10 | 310 | 490 | short | crest 63+30 |
| NB | 122+40–123+80 | 450 | 495 | meets | crest 120+30, through the Randall crossing |

- **Real findings.** The real sight-distance problems are the crests at **55+30, 63+30 and 120+30**. The other three stretches are approaches to stop signs where traffic is already stopping.
- **Coon Trail.** The crest at 63+30 hides Coon Trail's mouth (69+97) from neither side. The W2-2 side-road sign at 61+98 sits on the crest's north slope.

### Vegetation, leaf-off and crops

- **Leaf-off survey.** The survey was flown in March 2023, leaf-off, with no crops and dormant grass. In leaf, vegetation is under-represented.
- **Full-foliage bound.** Every SSD stretch was rerun with this pessimistic bound: every shrub, hedge and low-branched tree 6 ft or taller is treated as solid down to the ground. Wires, high crowns, grass and catalogued signs and poles are excluded.
- **SSD result.** The bound gives **the same SSD everywhere**. On this straight road the lane-to-lane sight line never leaves the pavement, so vegetation cannot shorten SSD or PSD. Vegetation matters at the intersections (section 4).
- **Crops.** Corn in the fields is not in the data at all. It stands outside the ±60-ft corridor, so it does not affect these sight lines. It would matter for any wider (uncontrolled-approach) triangle.

## 3. Passing sight distance vs painted zones (MUTCD 11th ed. Section 3B.03 P04–P07, Table 3B-1)

**Requirement.** Available PSD is measured from 3.5 ft to 3.5 ft along the centre line. The minimum is **900 ft at 55 mph and 700 ft at 45 mph** (11th-edition values; 25 mph is 450 ft). Zones less than 400 ft apart are joined (P07).

**Painted type and direction.**

- **Type.** The painted type is the photo label, 90% right in the blind check.
- **Direction.** The photo label "passing one way" does not say which way, so I read the direction by eye on the forward photos at 31 stops. Six stretches are one-way: 63+75–71+38 SB, 77+51–85+68 NB, 87+77–97+00 SB, 112+56–117+83 NB, 124+33–130+01 SB, 165+02–173+80 SB.
- **Label errors.** Three stretches labelled "one way" are a single dashed line: 97+00–101+40, 104+91–105+72 and 186+57–187+56.
- **Check.** In all 6 one-way stretches, the direction the paint allows is the one the sight distance supports (sight_check section 5).

**Passing allowed where it should not be:** **nothing of any length.**

- The only hit is a **marginal 60 ft** at 156+90–157+40 SB: 670 ft available against 700 ft.
- The painted no-passing zone starts about 60 ft later than point "a". This is within the 25-ft label bins and the 10-ft steps.

**No-passing where passing would be OK.** These are flagged only when the sight distance clears the minimum by 50 ft and the stretch is at least 100 ft long, after joining.

- **Near a crossing (9).** These are 52+00–55+60 SB (Manchester); 118+60–122+50 SB and 117+40–122+50 NB (Randall); 159+40–161+50 and 161+90–165+00 SB; and 157+50–158+90, 159+40–161+50, 161+90–162+80 and 166+00–173+70 NB (Blaine). MUTCD allows them on an engineering study (3B.03 P03).
- **Short at 55 mph only.** Of those, the two last NB stretches at Blaine have 750–760 ft of sight distance. That is enough at the posted 45 mph but short at 55 mph, so they are right if the limit is not obeyed.
- **Sight distance alone does not require them (8).** These are 61+90–63+70 SB, 77+60–80+10 SB, 83+20–85+60 SB, 61+00–64+80 NB, 87+80–89+60 NB, 92+70–97+00 NB, 128+10–130+00 NB and 154+80–156+80 NB. Most are the far side of a crest, where MUTCD point "b" lets passing resume earlier than the paint does. Driveways or crash history may justify them; sight distance does not.

**Gravel.** 0+00–47+50 has no centre line, so there are no passing zones to check.

## 4. Intersection sight triangles (Green Book 2018 Section 9.5.3.2, Case B)

**Which road stops**, from `assets.json`:

- **Manchester and Hunter.** Beaverton stops (R1-1 on both approaches, plus W4-4P CROSS TRAFFIC DOES NOT STOP).
- **Coon Trail (T from the east), Randall and Blaine.** Beaverton is the through road: W2-1 and W2-2 warn of the crossing, and there is no R1-1 for Beaverton.
- **Uncertain.** The cross streets' own stop signs face away from the survey camera and were not detected, so stop control on them is **assumed**.

**Requirement.** Case B1 left turn: 7.5 s (Table 9-6/9-7), 610 ft at 55 mph and 500 ft at 45 mph (Blaine). Right turn and crossing: 6.5 s, 530 / 430 ft. The eye is 14.5 ft back from the edge of the travelled way; eye and object are both 3.5 ft. The driver's own car (8 ft) is not tested.

| Approach | Look | Leaf-off | Full-foliage bound | Required |
|---|---|---|---|---|
| Coon Trail E | left / right | ≥ 790 / ≥ 790 ft | 730 / ≥ 790 | 610 |
| Randall E | left / right | ≥ 790 / 670 (the crest at 120+30) | same | 610 |
| **Randall W** | **left (north)** | **380 ft: tree at the NW corner, 122+57, 23 ft RT** | 260 | 610 |
| Randall W | right | ≥ 790 | 360 | 610 |
| Blaine E | left / right | 550 / ≥ 650 | 480 / ≥ 650 | 500 |
| Blaine W | left / right | ≥ 650 / ≥ 650 | 380 / ≥ 650 | 500 |

**Randall NW tree.** It is a large, partly dead tree beside the fence. The photo at 121+91 (face 3) shows it. Removing or trimming it is the one intersection action on this road.

**Vegetation-sensitive triangles.** In leaf, Randall W (both ways) and the Blaine left looks could fall short. They should be field-checked in summer.

**Coverage.** These triangles lie between the cross street and Beaverton, within about 25 ft of Beaverton's centre line, so the ±60-ft corridor covers them completely.

**Manchester and Hunter: not checkable.** The 610-ft legs run along Manchester and Hunter. The corridor covers only the first 50–70 ft of them.

**What is missing.**

- the cross streets' ground and roadside out to 610 ft;
- their speed: both are unposted, so 55 mph statutory;
- Manchester's 25° skew, which also lengthens the triangle.

**What would settle it:** a field check or a survey of the cross streets. USGS 3DEP would answer terrain only.

## 5. Overhead clearance

**Method.** Above-ground points over the travelled way were clustered.

- **Vehicles.** A cluster whose points reach down to the road is a vehicle: 7 were dropped.
- **Stray returns.** Clusters of fewer than 30 points were dropped: 8 objects.
- **Wires.** A thin straight run is a wire.

| Object | Lowest | Standard | Verdict |
|---|---|---|---|
| Wire, 62+86 (single cable in the photo) | **16.0 ft** | NESC (ANSI C2-2023) Rule 232, Table 232-1, roads subject to truck traffic: 15.5 ft communication, neutral or guy; 16.0 ft open supply 0–750 V; 18.5 ft 750 V–22 kV | meets 15.5 / 16.0; ask the utility what it carries |
| Wire, 198+08 | 17.0 ft | same | the same question |
| Wire, 48+71 (Manchester) | 18.5 ft | same | meets |
| 21 other wire crossings | 20.5–29.9 ft | same | meet |
| Shrub row over the W edge, 44+25–44+66 (gravel) | **9.3–10.9 ft** | Green Book 2018 Sections 5.2.2/6.2.2: 14 ft (structures, used as the reference) | trim |
| Branches 179+75–180+08 LT, 161+20 RT, 199+99 RT | 13.8–13.9 ft | same | marginal |

- **Leaf-off.** In leaf, branches hang lower.
- **NESC.** I could not open the NESC table itself. The values are as I know them and should be confirmed against the 2023 code.

## 6. Signs close to the edge (MUTCD 11th ed. Section 2A.16; 2A.19 in the 2009 edition)

**Standard.**

- **P03 (Guidance):** post-mounted signs at least 12 ft from the edge of the travelled way. Where there is a shoulder wider than 6 ft, 6 ft from the edge of the shoulder.
- **P09 (Option):** at least 2 ft on conventional, low-volume rural roads where terrain or vegetation make 12 ft impractical.
- **Shoulders.** Beaverton has no paved shoulder (`docs/roadside_check.md`), so the reference is the edge of the travelled way. That is the edge line, about 0.8 ft inside the pavement edge, so offset = `offset_from_edge_ft` + 0.8 ft.

**Results.**

- **Traffic signs and plaques (35 with an offset).**
  - 21 meet 12 ft.
  - 14 are under it, mostly 9–11 ft: the R1-1s at Manchester (9.2 and 7.3 ft) and at Hunter (10.6 ft), the W2-1s at 115+76 and 154+82, the R2-1 and W14-3 at 152+73/152+84, and others.
  - 2 are under 6 ft: a **D3-1 at 123+71, 4.8 ft** (unreviewed, implausible panel) and a **"D3-1" at 197+47, 2.2 ft**. The audit (section 9.2) found the second one is an address plate, not a street-name sign.
  - None is under 2 ft.
  - Plaques share their primary sign's post.
- **Not traffic signs (26: private, cemetery, address).** They are listed for information only. A private sign at 136+60 (3.6 ft) and an address plate at 198+98 (3.2 ft) stand close to the road, which is a clear-zone note.
- **Edge accuracy.** The edge is known to about ±0.4 ft. Against the sections' pavement edge, `offset_from_edge_ft` agrees to a median 0.3 ft (90% within 2.4 ft), so a sign at 11.5 ft may meet 12 ft.

## 7. Independent checks (`pipeline/verify/sight_check.out`)

1. **Curve deflections from three independent lines.** The lines are the painted centre line, the van's path and IDOT's geometry: 120+58 bend 1.86° / 1.53° / 1.77°; 13+10 bend −1.60° / −1.45° / −1.69°. The largest deflection anywhere is 1.8° / 2.2° / 1.8°.
2. **Vertical: formula vs 3D sight lines.** The formula on the 1-ft profile and the 3D sight lines over the point tiles agree: median −8 ft, range −93 to +196 ft, away from the stops. Point-tile ground minus profile crown: median +0.009 ft.
3. **Line-of-sight code on synthetic crests.** Six synthetic crests with the AASHTO closed-form answer, both 2.0- and 3.5-ft objects: all within 2 ft (≤ 0.6%). These are also pytest tests.
4. **Photos.**
   - **Crests.** 4 of 4 places where the camera should lose the pavement behind a crest show it; 2 of 2 clear views are clear.
   - **Overhead.** The 62+86 and 198+08 wires and the 44+25 shrub row are in the photos. The 25-point "branch" at 209+83 is not, so objects that small are now dropped.
   - **Randall.** The Randall NW tree is in the photos.
5. **Passing direction vs sight distance.** The photo-read passing direction agrees with the sight distance in 6 of 6 one-way stretches.
6. **Speed zone.** IDOT SP_LIM (151+55–171+87) matches the R2-1 signs (152+73, 171+52) within 120 ft.

## What this data cannot answer

- **In-leaf and in-crop conditions.** Only a bound is given (section 2).
- **Manchester and Hunter triangles.** The legs run along the cross streets, outside the ±60-ft corridor.
- **Cross-street stop control.** The minor-road stop signs face away from the camera and were not detected, so stop control on Coon Trail, Randall and Blaine is assumed.
- **What the 16–17-ft wires carry.** Only the utility can say.
- **Horizontal sight lines on the inside of curves.** There are no curves, so this is not needed.
- **Advisory speeds by ball-bank.** MUTCD 2C.59 P12 lists the design equation as one accepted method. The margin here (radius 8,700 ft or more against 2,017 ft) makes a field run unnecessary.

## Rebuild

From `pipeline/`. Build into a scratch copy first; the commands write nothing to `data/` unless `--out` is left at its default.

```
OUT=/path/to/scratch/out          # a copy of data/: cp -R ../data/boone-il $OUT/  (or link roads/beaverton-rd/web)
.venv/bin/python -m aria.cli --out $OUT geometry --road beaverton-rd \
    --run ~/aria-data/runs/beaverton_out --trajectory ~/aria-data/runs/beaverton_out/beaverton_T4.csv
.venv/bin/python -m aria.cli --out $OUT sight --road beaverton-rd --cache /path/to/scratch/corridor.npz
.venv/bin/python verify/sight_check.py $OUT --cache /path/to/scratch/corridor.npz > verify/sight_check.out
```

To publish, run the same two `aria` commands with the default `--out` (`data/`). The `--cache` file must stay outside `data/`.
