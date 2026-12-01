# Pavement condition on Beaverton Rd: ride, cracks and PASER (2026-11-27)

> **2026-11-30 update (number audit).** Distresses: 643 records (the 11-30 photo pass turned 12 patch and 2 pothole records into 13 dark spots). Ruts are now measured over the lane only (1 ft off the centre line to 1 ft inside the edge): 13 of 357 paved 100-ft lane segments read a rut above the detection limit, the deepest 0.09 in. Cross slope is measured over the same window; the old photo-edge window put 27 section-sides at up to 12.8 %. Edge steps of 2 in or more on painted edges: 3 (two were a second, spurious edge line). See numcheck report 2026-11-30.

Survey: Leica Pegasus mobile LiDAR and 360° photos, March 2023, driven southbound. Asphalt from 47+75 to 228+25.
Every number below is reproduced by `pipeline/verify/pavement_check.py` (output in `pipeline/verify/pavement_check.out`).

## 1. Is the ride rougher than our IRI says?

**Short answer: the tenth-mile IRI is about right (6–7 % low at most). It still averages away a handful of real bumps.
That fits "a fairly bumpy ride".**

### 1.1 Does the 1-ft method smooth out roughness?

The portal's IRI reads each wheel path from a 1-ft × 0.5-ft grid of cloth-simulation ground. To test it, the wheel
paths were rebuilt separately from the web point tiles. These hold individual LiDAR points, one per 0.35-ft voxel.
The rebuilt profiles are sampled every 0.25 ft and use ASTM E1926's 250-mm moving average.

- **Noise.** Single points are noisier than grid means, so each wheel path was split into two half-bands that share
  the road but not the points. Only what both halves agree on was kept.
- **Result.** With the noise removed, the finer profile reads a median **6.7 % higher** than the same points sampled
  at 1 ft. The middle half of segments fall between 5 % and 8 %, and no segment goes above 11 %. This is more than
  the 2 % the synthetic test in `docs/iri.md` 3.3 predicted, because this road has more short-wave roughness.
- **Best estimate.** The paved lane IRI is **about 114 in/mi**: the noise-corrected 107 × 1.066. That is the same as
  the as-measured median, and in the **fair** band.
- **The poor band.** About 5 % of lane-tenths read over 170 on the map. All of them are wheel-path placement errors or
  the Manchester Rd junction (1.3). With the wheel paths placed from the painted centre line, **no lane-tenth on the
  asphalt is over 170**.

### 1.2 Localized bumps that tenth-mile averages hide

This check uses a 25-ft running IRI: the noise-removed mean of both wheel paths of a lane, placed from the painted
centre line.

- **Over 170 in/mi:** about 8–9 % of each lane's length, in 122 short stretches (on average one every 150 ft). These
  are mostly transverse cracks, about every 20 ft in the photos, and short rough patches. At 55 mph they are a steady
  patter: the "fairly bumpy ride".
- **Over 250 in/mi:** under 1 % of the length, in 10 stretches:

| Station (peak) | Lane | 25-ft IRI | What it is |
|---|---|---|---|
| 47+89 | both | 584 / 847 | Asphalt–gravel joint at the Manchester Rd crossing. Real |
| 50+36 | R | 433 | Dip on the right side, about 1 in over 8 ft, in both right wheel paths. Real |
| 106+15, 131+44, 155+31, 174+92, 211+80 | one lane | 250–278 | Short rough spots (10-ft straightedge 0.2–0.5 in). Real but modest |
| 162+55 | L | 283 | Blaine Rd crossing joint. Real |
| 176+84 | L | 538 | A car was in the left lane during the scan (2,271 above-ground points; a 15-in "step" in one path). **Not a bump** |
| 228+07 | both | 604 / 543 | Hunter Rd crossing and apron. Real |

The 1-ft surface reads these within about 10 % of the finer profile. The grid does not hide bumps; the tenth-mile
average does.

### 1.3 The 100-ft spikes at 89+20 and 212+19: misplaced wheel paths (fixed)

**The cause is not the road.** The pavement edge is not narrow there either: the LiDAR edge is at 10.1–10.3 ft
(sections agent).

- **What went wrong.** The Colab run places its four wheel paths from its own centre line. That line comes from the
  photo masks with a 51-row median. For about 40 ft at each place it jumps left of the painted centre line:
  - 4.6 ft at 89+73 to 90+18;
  - 3.6 ft at 212+48 to 212+91.
- **What the paths read.** The left outer path then sat about 12 ft from the true centre, 2 ft past the edge line, on
  the shoulder. That is why it read 1,078 and 889 in/mi. All the other paths shifted too.
- **Checks.** On the asphalt the run's centre line agrees with the paint to a median of 0.12 ft. It is off by more than
  1 ft on only 188 ft, which is these two places plus the Manchester and Hunter Rd junctions.
  - Rebuilt from the point tiles with the run's own centre line, the spikes come back (223 and 205 in/mi).
  - With the painted centre line, they are gone.
  - The photos show plain asphalt with a longitudinal crack, no patch and no settlement.

**Rule in `roughness()` (replaces the edge rule of the earlier draft).** All wheel paths and lane means of a segment are
withheld with the flag `excluded:wheel-path-misplaced` when, on 10 ft or more of the segment:

- the run's centre line is more than 1 ft from the painted centre line (the road's stations), or
- a band lies past the published LiDAR pavement edge (edge-line paint + 0.45 ft, from `sections.json`).

On the asphalt it withholds:

- 0.1-mi segments at 47+72, 84+68, 89+96 and 211+39;
- 100-ft segments at 89+20, 212+19, 227+19 and 228+19.

**Corrected values** (point tiles, painted centre, noise removed, 1-ft sampling as on the map):

| 0.1-mi segment | On the map now | Corrected lane L / R | Rough? |
|---|---|---|---|
| 84+68 to 89+96 | L 165 | 113 / 117 | No, fair |
| 89+96 to 95+24 | L 192 | 119 / 108 | No, fair |
| 211+39 to 216+67 | L 213 | 112 / 97 | No, fair (one modest bump at 211+80, 253 over 25 ft) |

## 2. Cracks, potholes and patches

### 2.1 Method

- **Models looked for first.** No crack model sits in `~/aria-data/models`, and the colleague's repo has none either.
  The pavement-evaluation project has an RDD2022 YOLO26s detector (`~/pavement-eval/runs/rdd2022_yolo26s`).
- **How the detector did.** It ran on every forward photo, and against the eye rating it is precise but misses most
  distresses:

| Class | Precision | Recall |
|---|---|---|
| Transverse cracks | 0.69 | 0.37 |
| Longitudinal cracks | 0.86 | 0.43 |
| Alligator cracking | — (no detections) | — |
| Patches | — (no detections) | — |

- **So the eye rating comes first.** Each asphalt photo stop's forward face (2,048-px original) was cropped to the road
  24–78 ft ahead of the camera, so the 336 stops tile the road. Each crop was rated by eye: Claude, an AI model, looked
  at every one. The ratings are in `pipeline/aria/pavement_reviews/beaverton-rd/`.
- **Not judged.** 17 stops in heavy tree shadow.
- **The LiDAR intensity image** (0.25 ft) shows only wide or sealed cracks and marking paint. Hairline transverse
  cracks are below its resolution, so it was not used for counts.

### 2.2 Results (319 judged stops)

| Distress | Count |
|---|---|
| Transverse cracks | 150, at 139 stops, typically full width and 15–25 ft apart |
| Longitudinal crack along the centre joint | 266 stops |
| Longitudinal cracks in a wheel path or lane interior | 182 stops |
| Alligator (interconnected) cracking | 26 stops, concentrated between 180+00 and 201+00 |
| Edge cracking | 7 stops |
| Patches | 7 after the 11-30 second photo pass and the LiDAR check: 4 patches, 3 small patches or filled holes; 6 more dark spots left no trace in the LiDAR (stains, shadow or damp) |
| Potholes | none open (the two first called potholes are among the dark spots above) |

**Severity is not measured.** Crack width cannot be read at 24–78 ft, so cracks carry L with the flag
`severity-not-measured`. Alligator cracking carries M.

**Validation.** 30 stratified stops were shown again, shuffled under new codes. The rater agreed with the first pass
on transverse-crack presence for 80 % of them, and on alligator presence for 83 %.

## 3. PASER (chosen over PCI)

**Why PASER.** PCI needs crack widths and distress areas by severity, and these photos cannot measure them. PASER rates
the visible pattern, which is what they show.

**How each segment is rated.** Each stop got a PASER rating from the asphalt PASER table. A 0.1-mi segment takes the
median of its stops, rounded down. If a quarter or more of its stops show interconnected cracking, the segment is capped at 4.
The cap is our rule, not PASER's: the Wisconsin PASER manual rates some alligator cracking (under 25 % of the surface) 3
and more than that 2, and its 4 is wheel-path longitudinal cracking; a share of photo stops is also not a share of surface.

**Results (34 segments):**

| PASER | Segments |
|---|---|
| 7 | 2 |
| 6 | 23 |
| 5 | 6 |
| 4 | 3 (179+72 to 190+28, and 195+56 to 200+84) |

- **The typical pavement** has full-width transverse cracks about every 20 ft, an open centre joint and some wheel-path
  cracking. That is PASER 5–6, where the manual's treatment is a seal coat (crack sealing is the PASER 7 treatment).
- **The worst stretch** is 179+72 to 200+84, PASER 4 to 5, with beginning alligator cracking in the wheel paths.
- **Ride and cracks disagree on location.** The IRI is fair (80–130) on almost every segment, including the PASER 4
  ones. Here the cracking, not the ride, drives the rating.

**Validation:**

- **Blind repeat** of 30 stops: exact agreement 60 %, within one point 100 %, weighted kappa 0.79, mean change −0.13.
  Putting the second ratings in changes **no** segment value.
- **IDOT check.** IDOT has no CRS on Beaverton Rd, State Line Rd or Hunter Rd at our ends. Caledonia Rd (route 5030,
  CRS 7.2 in 2015) was sampled at 14 stops in 2023 and rated the same way: PASER median 6, mean 5.4. That points the same
  way as our Caledonia IRI (124 against IDOT's 72): eight years of ageing. It is a consistency check, not a calibration,
  because the scales differ.

## 4. Files and rebuild

- **Code.**
  - `pipeline/aria/adapters/point_profile.py`: wheel paths from the point tiles, noise-removed IRI, bump finder.
  - `pipeline/aria/adapters/distresses.py`, `pipeline/aria/adapters/ratings.py`.
  - `roughness()` in `lidar_surface.py`: the misplaced-wheel-path rule (it takes the section records for the LiDAR edge).
  - The `aria ingest-pavement` command.
  - `pipeline/tests/test_pavement.py`.
- **Contract.**
  - `distresses.schema.json` gains the types `longitudinal` and `transverse`.
  - `roughness.schema.json` documents the new flag.
- **Rebuild** (roughness first, then pavement). This is the same `ingest-surface` call as before, with `--out` left out
  to write `data/`:

```
cd pipeline
.venv/bin/python -m aria.cli ingest-surface ~/aria-data/runs/beaverton_out --road beaverton-rd \
  --trajectory ~/aria-data/runs/beaverton_out/beaverton_T4.csv --track 4 --run-id colab-beaverton-2026-11-21 \
  --captured-on 2023-03 --processed-on 2026-11-21 --idot ../raw_data/idot_boone_roads.geojson --road-name "Beaverton Rd"
.venv/bin/python -m aria.cli ingest-pavement ~/aria-data/runs/beaverton_out --road beaverton-rd \
  --trajectory ~/aria-data/runs/beaverton_out/beaverton_T4.csv --track 4 --captured-on 2023-03
.venv/bin/python verify/pavement_check.py > verify/pavement_check.out
```

## 5. Open questions

1. **No human review yet.** A county engineer should check a sample of the photo ratings and the 8 bumps. The 50+35
   dip and the 148+81 hump deserve a field look.
2. **Crack severity and PCI** need closer, near-vertical imagery, such as the Butterfly rear cameras, which do not
   exist for this road.
3. **The Colab centre line (photo masks)** jumps 3.6–4.6 ft in two places. The rule now catches it, but the next Colab run should place its wheel paths from the painted centre line.
4. **The verify script reads the live `roughness.json`** for the IRI beside each rating. After the rebuild it shows the
   withheld segments.
