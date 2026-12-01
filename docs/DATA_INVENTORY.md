# Data needed to fully populate the portal: Beaverton Rd, and the template for the next roads

Status 2026-11-23; datum and survey date updated 2026-11-27. "Have" means it is in the portal or the pipeline today.

## What we have and what we don't

| Portal element (wireframe board) | Data needed | Beaverton status | Where and how to get what is missing |
|---|---|---|---|
| County map (01) | County road network, condition where rated | **Have**: IDOT roadway inventory for Boone County (CRS/IRI on IDOT-rated roads) | — |
| Decision queue (01, 02) | Findings from rules on measured data | **Partly**: 31 shown (low signs, faded centre line, rough pavement). Ditch low points held back until validated | Validation needs the culvert inventory and a field check (below) |
| Station track, cross streets, route numbers (02) | Centre line, crossings, routes | **Have**: painted centre line, stations, IDOT crossings, route numbers and IDOT route mileage (`aria idot-mileage`; IDOT segment ends fall on our cross streets, lengths agree within 1%) | Other states: their DOT's route inventory |
| 360° photos (02, 03) | Panoramas and camera positions | **Have**: 426 stops × 6 faces and the trajectory | Faces and plates blurred: in progress (pipeline step) |
| Engineer's view, 3D model (02, 05, 07, 11) | Ground surface, pavement and shoulder edges, markings, assets | **Have** (from the LiDAR run) | — |
| Pavement surface image and point cloud in 3D (04, 05, 09) | LiDAR intensity image, coloured point tiles | **Have** (2026-11-23): 92 image tiles (±80 ft, 0.25 ft), 32.9 M coloured points (±60 ft, 0.35 ft). Checked: paint on the markings (median 0.00 ft), heights equal the profile (±0.01 ft) In the 3D, plan and pavement views, with a point-cloud mode (`aria web-ingest`; 100-ft brightness seams evened out) | Not yet in the strip sheets. |
| Survey date (About, exports) | Date of the LiDAR drive | **Have**: March 2023, from the team on 2026-11-25. Stored as `captured_on: 2023-03`. The processing date is kept apart as `processed_on`. The trajectory shows the drive was on a Tuesday, so the 7th, 14th, 21st or 28th. Leaf-off, no crops, dormant grass: good for ground under vegetation and for sight checks | Exact day: the LAS creation date that cell 1 of the Colab notebook prints, or ask uGRIDD |
| Elevations on NAVD88 (plan, profile, strip, exports) | Vertical datum of the survey | **Have** (2026-11-27): uGRIDD confirmed the survey's vertical error is 3.21–3.41 ft. It varies, so the tie is a quarter-mile running median against USGS 3DEP (`pipeline/aria/datum_ties/beaverton-rd.csv`: +3.12 to +3.40 ft). LiDAR, point cloud, contours and photo stops all use it. Held-out error 0.039 ft | Other roads need their own table (3DEP check every 100 ft, then `verify/datum_tie_build.py`): Caledonia, Garden Prairie |
| Contours (04, 05, 08) | Ground surface | **Have**: 1-ft contours at whole feet of NAVD88, ±60 ft of the road, redrawn from the LiDAR point tiles (rebuilt ground within 0.02 ft of the Colab grid) | Wider contours: USGS 3DEP 1 m DEM (public, free). **Me:** fetch it. |
| Profile, crown and ditches (04, 08) | Ground surface | **Have**: every 25 ft | — |
| Cross-sections (06, 07) | Ground, edges, slopes | **Have**: every 25 ft (cross slope, drop-off, foreslope, ditch, shoulders) | — |
| Pass/fail checks on sections and the queue (06, 07) | County design or maintenance standards | **Don't have** | **You:** ask the Boone County Highway Department for lane width, shoulder, drop-off limit, sign height and ditch criteria (or confirm IDOT BLR manual values). |
| Right-of-way lines (04, 08) | Parcel and ROW boundaries | **Don't have** | **You:** Boone County GIS or Assessor (parcel layer, ROW). Often public, or on request. |
| Buildings (04, 08) | Building footprints | **Don't have** | **Me:** Microsoft US Building Footprints or OpenStreetMap (public, free). |
| Culverts (04, 08b) | Location, size, material, condition | **Don't have** (not detected) | **You:** county culvert inventory, if one exists. **Me:** a detection pass on the photos and LiDAR (ditch-crossing gaps), then field-confirm. |
| Ditch flow and water standing (04, 08b) | Ditch profile, culverts | **Partly**: ditch bottoms measured | Needs the culvert inventory to say where water can't drain |
| Pavement distresses: cracks, patches, potholes (09) | Distress detection per sample unit | **Don't have** | **Me:** run detection on the LiDAR intensity image and the photos once the Colab export is in. We have the RDD2022-based work from the pavement evaluation project. |
| PCI / PASER / CRS ratings (09, strip bands, Rating menu) | Distresses, and IDOT's CRS formula | **Don't have** | Distresses (above). **You:** the IDOT CRS equation (ICT report FHWA-ICT-18-002 or current IDOT document). PASER and PCI are published standards. |
| Ruts (10, strip) | Rut depth per wheel path | **Have**, but at noise level (none measurable) | — |
| Roughness, IRI (10, strip) | IRI per lane | **Have**: per 100 ft and 0.1 mi; not checked against a profiler | **Me:** compare Caledonia Rd with IDOT's IRI 72 (data in hand), and a Garden Prairie repeat-drive check (Colab). |
| Assets: poles, signs, mailboxes, driveways, turnouts, marker posts (11) | Detections plus LiDAR measurements | **Have**: 265 objects with positions and dimensions | — |
| Assets not detected: guardrail, delineators, trees, fences, light poles | Detections | **Don't have** | **Me:** add classes to the detection pass; trees and fences from the LiDAR. |
| Review of assets by a person | Accept or correct each object | **Don't have** (only an AI check) | **Me:** build the QA review console. **You or the county:** review. |
| Sign condition and reflectivity | Retroreflectivity measurement | **Don't have** | Not reliable from this survey; LiDAR intensity is a proxy only. Field measurement (retroreflectometer) or the county's sign inventory. |
| Speed limit, traffic volume (AADT) | Traffic data | **Partly**: IDOT inventory has speed and AADT fields (blank for Beaverton) | **You:** county traffic counts; IDOT Getting Around Illinois (public). |
| Crashes | Crash records | **Don't have** | **You:** IDOT crash data request (Safety Portal), or county sheriff. |
| Pavement age, last treatment | Surface year, work history | **Partly**: IDOT SURF_YR field | **You:** county maintenance records. |
| Unit costs, "Add to program" (08) | Treatment costs | **Don't have** | **You:** county unit prices, or IDOT average awarded unit prices (published). |
| Field-check list, accept, notes | Saved per user | **Don't have** (browser only) | **Me:** the backend in Phase 3. |
| Sign-in, county account | Users and roles | **Don't have** | **You:** who gets access; hosting decision. |

## For each of the next three roads

| Input | Source | Who |
|---|---|---|
| Mobile LiDAR (.las) | uGRIDD Drive | You share. Colab reads it in place; nothing is downloaded. |
| Trajectory spreadsheet | uGRIDD (same delivery as Beaverton) | You |
| 360° photos (6 faces per stop) | uGRIDD panorama export | You |
| Photo detections (striping, objects, signs, access masks) | The DINOv3 export from Vaughn's engine | You request. I don't write to his repo or bucket. |
| IDOT roadway inventory | IDOT (we have Boone County; other counties need their file) | Me, if the roads are outside Boone |
| USGS 3DEP DEM, building footprints | Public | Me |
| County standards, ROW, culverts, costs | The county | You |

Once those arrive, each road runs the same chain:
1. Colab full run plus web export, in one LAS read.
2. Ingest the road, assets, surface, markings and imagery, then exports.
3. Blur the photos.
4. Run the QA checks and audit scripts.
5. Publish.
