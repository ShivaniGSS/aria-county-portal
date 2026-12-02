# Data contract (`aria/1`)

The one format between models and the portal. Schemas in `schemas/` are the source of truth: the pipeline validates
against them, and the app's TypeScript types are generated from them (`cd app && npm run gen:types`).

## Shape of every dataset file

```json
{ "contract": "aria/1", "dataset": "assets", "road_id": "beaverton-rd",
  "provenance": { "origin": "model", "source": "...", "model": {...}, "run_id": "...", "captured_on": "2026-03-14", "produced_on": "..." },
  "validation": [ { "metric": "...", "value": 0.86, "reference": "what it was scored against" } ],
  "records": [ ... ] }
```

| Dataset | One record is | Schema |
|---|---|---|
| road | the road: centre line, stations, agency segments | road |
| photo_stations | a 360° capture point | photo_stations |
| pointcloud | a streamable cloud (COPC) for the corridor | pointcloud |
| profile, sections, contours | ground along / across the road | profile, sections, contours |
| assets | one roadside object, with dimensions | assets |
| markings | one painted line piece | markings |
| distresses | one traced distress | distresses |
| ratings | condition of one interval in **one** system (PCI, PASER or CRS) | ratings |
| roughness | IRI / rut for one interval and wheel path | roughness |
| drainage | a low point, ponding, culvert or outlet; a ditch reach (which way the water runs); a USGS 3DEP flow path | drainage |
| terrain | a whole-foot contour beyond the LiDAR, from the USGS 3DEP 1-m DEM (not our LiDAR) | terrain |
| work | a recommended treatment with its cost | work |
| forecast | one rated interval's rating by year if no work is done; the file also carries the work plans' jobs and every input the forecast rests on | forecast |
| crashes | a reported crash | crashes |

## Accurate vs inaccurate

What the portal shows about trust comes from three places, never from `origin`:

- `quality.review` per record: unreviewed / confirmed / corrected / rejected (by an engineer).
- `quality.confidence`, `quality.position` (± ft) and `Measure.uncertainty`: only where they have been measured.
  A dimension not measured yet is `{"value": null}`; the portal says "Not measured yet".
- `validation` per dataset: how the producing model or method scored against an independent reference.

## Conventions

- Stations: US survey ft along the road from its origin. Offset: signed ft, positive = right looking up-station.
- Geometry: GeoJSON, WGS84 lon/lat. Source coordinates (EPSG:3435 for Boone) are recorded in `provenance.crs`.
- Rating systems are never converted into each other. Each value comes from its own method.
- A new field goes into the schema first; files with undeclared fields are rejected.
