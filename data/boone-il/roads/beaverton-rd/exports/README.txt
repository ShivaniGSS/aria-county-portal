Beaverton Rd, boone-il: survey data exports

Stations are in feet along the road's painted centre line; 0+00 is at the State Line Rd centre line, increasing Southward. Offsets are feet from the centre line, positive to the right looking up-station. Coordinates are given as WGS84 longitude/latitude and as Illinois State Plane East, NAD83, US survey feet (EPSG:3435); the GeoPackages are in EPSG:3435. Survey date: March 2023.

IDOT route and mileage: the idot_route columns give IDOT's key route (e.g. 5-0009 = county highway 9, 7-0086 = township road 86) and the idot_mile columns the mileage along it, from IDOT's roadway inventory. IDOT gives mileage at its segment ends to 0.01 mi; between them it is interpolated along our measured centre line, which agrees with IDOT's segment lengths to within 1%.

assets.csv / assets.geojson / assets.gpkg
One row per roadside asset: type, MUTCD code for signs, station, offset and side, position, and its measured dimensions (feet unless the column says inches or degrees), with the number of survey photos it appears in. A blank dimension was not measured, or did not pass checking and is withheld.
Accuracy: positions checked against USGS 3DEP; horizontal agreement within 0.5 ft.

markings.geojson / markings.gpkg
Pavement markings as lines: type (centre line by passing-zone type, or edge line), colour, pattern, stations, length, width in inches, the share of the line's length with intact paint, and condition (Good, or Faded where the line is visible but its paint has worn away).
Accuracy: line positions agree with the survey photos to within 0.5 ft within 50 ft of the camera.

roughness.csv
International Roughness Index (IRI, in/mi) for each lane (NB and SB), per 100 ft and per 0.1 mi, with the FHWA band (Good under 95, Fair 95 to 170, Poor over 170). "Not rated" means the segment is gravel, too smooth to rate reliably from this survey, or withheld because a wheel path was not where the survey placed it (or read off the IRI scale in one path only).
Accuracy: IRI is computed with the ASTM E1926 quarter-car simulation of the measured surface profile; not yet compared with an inertial profiler on this road.

profile.csv
Every 25 ft: crown elevation, grade, the East and West ditch bottoms (offset and elevation), and the cross slope and edge drop-off of each side.
Accuracy: elevations are NAVD88 as realised by USGS 3DEP. The survey's own heights sit below it by an amount that varies along the road; the survey provider confirmed a 3.21 to 3.41 ft vertical error. Each elevation has had the difference at its own station added: +3.12 to +3.40 ft, a quarter-mile running median of the difference from the USGS 3DEP 1-m elevation model at 230 points. Checked on stretches left out of that median, the result is within 0.04 ft of 3DEP (median). Relative values (grade, cross slope, drop-off, ditch depth) are unaffected.

distresses.csv / distresses.geojson
One row per pavement distress seen in a survey photo window, or per spot of localized roughness: distress, severity (Low, Medium, High, or Not measured), stations and IDOT route mile, lane, quantity and unit, the photo it was seen in, and how it was rated.
Accuracy: cracks, patches and potholes: visual rating by Claude (claude-opus-5-5) of the forward photo, not field-checked; localized roughness is a 25-ft IRI over 250 in/mi from the LiDAR surface profile.

ratings.csv / ratings.geojson
Asphalt PASER rating (1 to 10, Wisconsin Transportation Information Center 2002) for each 0.1-mile segment: the median of its photo stops, with the number of stops rated, how the value was reached and the lane IRI where it is reliable.
Accuracy: visual rating by Claude (claude-opus-5-5) of the forward photo, not field-checked. Rated again blind by the same rater, 100% of photo stops came within 1 point.

sight.csv / sight.geojson
Every sight and clearance check: stopping sight distance, intersection sight distance, overhead clearance, sign offset from the travelled way and passing-zone sight distance. Each row gives the result, stations and IDOT route mile, direction, the measured value and the required value, what blocks the view, the standard and edition, and the method. Lines and points are on the centre line at the row's stations.
Accuracy: 3D sight lines over the leaf-off survey LiDAR (March 2023); in leaf, vegetation may block more. The sight-line code matches the AASHTO crest-curve formula within 2% + 3 ft on synthetic crests.

crashes.csv / crashes.geojson
Police-reported crashes within 250 ft of the road, 2014 to 2025, from IDOT's public statewide crash layers: IDOT crash ID, date, severity (KABCO), crash type, station, the intersection, whether the crash was on this road, on the cross street, or undecided (the public record does not say which road), why, surface, light and weather.
Accuracy: positions placed by IDOT route and mile are good to about 26 ft along the road; reported coordinates are often the reference intersection, not the crash spot. Only crashes over Illinois' reporting threshold are included. Exact locations can be requested from IDOT's Crash Information Section.

drainage.csv / drainage.geojson
Ditch reaches with their grade and flow direction, ditch low points with their depth (where water collects unless a pipe takes it), and flow paths traced from each low point, for the East and West ditches.
Accuracy: ditch bottoms from the survey LiDAR every 25 ft, each checked against the USGS 3DEP 1-m DEM on the same line; flow paths are traced on the DEM, which does not see culverts. Not field-checked.

terrain_contours.geojson
1-ft contours of the wider terrain from 60 to 500 ft either side of the road, with index contours every 5 ft.
Accuracy: USGS 3DEP 1-m bare-earth DEM, NAVD88, smoothed 1 m before contouring; this is not the survey LiDAR.

sections.csv
Every 25 ft, for each side (East = left, West = right looking up-station): pavement edge offset, cross slope, edge drop-off with its largest likely error, ground fall past the edge, ditch offset and depth, foreslope and backslope (1V:nH), recoverable width, the clear zone and whether it is met (every ditch ends the recoverable width; a gentle ditch a car could cross is not counted through), and the fixed objects inside it.
Accuracy: LiDAR ground cross-sections. Edge drop-off is measured where the edge line marks the pavement edge (paint + 0.45 ft, checked in photos: median error 0.17 ft); the pavement_edge_from column says where it was not. Clear zone from AASHTO Roadside Design Guide, 4th ed. (2011), Table 3-1, clear-zone distances from the edge of the through traveled way at 55 mph. Not field-checked.
