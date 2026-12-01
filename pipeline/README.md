# ARIA pipeline

Turns model outputs and survey files into contract datasets (`../contract`) under `../data/<county>/`, and keeps
`manifest.json` in step. The portal reads only what is listed there.

```sh
python -m venv --system-site-packages .venv && .venv/bin/pip install -e '.[test]'
.venv/bin/aria ingest-portal-road ../public/data/roads/beaverton-rd/road.json      # road, photo stations, profile
.venv/bin/aria ingest-coco ~/Downloads/beaverton-rd_dinov3_..._clean --road beaverton-rd \
    --reference ../public/data/roads/beaverton-rd/assets.json --reviewed-on 2026-10-30   # photo-placed assets
.venv/bin/aria ingest-lidar final_assets.csv --road beaverton-rd                   # LiDAR-measured assets (replaces the above)
.venv/bin/aria validate
.venv/bin/pytest
```

## Adding a new kind of result

1. Add or extend the schema in `contract/schemas/` (then `npm run gen:types` in `app/`).
2. Write an adapter in `aria/adapters/` that reads your file and calls `store.write_dataset(...)`.
3. Add a command in `aria/cli.py`. Validation and the manifest come for free.

## LiDAR without downloading it

`colab/beaverton_lidar_measure.ipynb` runs in Google Colab, reads the LAS straight from Drive once, and runs
`colab/aria_lidar/run_road.py`: the lidar v7 chain (objects, lines, driveways, edges, final table) plus
`edge_offsets.py` (distance from the pavement edge), `profile_metrics.py` (profile, ruts, IRI, contours) and
`make_copc.py` (point cloud). `colab/make_bundle.sh` builds the small zip it needs. The driver runs locally too;
it was checked on 3,200 and 6,400 ft slices of Garden Prairie, where it reproduced the existing inventory
(poles within 0.01 ft, heights within 0.03 ft).
