"""Writes beaverton_lidar_measure.ipynb. Edit this file, not the notebook."""
import json

cells = []
md = lambda s: cells.append({"cell_type": "markdown", "metadata": {}, "source": s.strip()})
code = lambda s: cells.append({"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [], "source": s.strip()})

md("""
# Beaverton Rd: everything from the mobile LiDAR, in one read (runs in Colab)

Nothing is downloaded to your computer. Colab reads `Blue_Track04.las` (18 GB) **straight from Google Drive, once**,
keeps every point within 100 ft of the Beaverton survey track (written to Colab's disk as it goes, so it fits in a
standard runtime), and runs the full chain used on Garden Prairie and Caledonia, plus two new steps:

| Output (in `My Drive/ARIA/beaverton_out/`) | What |
|---|---|
| `final_assets.csv` | every object: LiDAR position, height, pole diameter and lean, sign panel size and mounting height, driveway width at the road and length, **distance from the pavement edge** |
| `road_lines.csv`, `lidar_lanes.csv`, `lidar_edges.csv` | center line (with passing type), edge lines, pavement and shoulder edges |
| `surface_*.csv` | profile, cross slope, ruts, edge drop-off, ditches, IRI (with its noise floor), contours |
| `blue_t04.copc.laz` | the strip as a streamable point cloud (optional, about 0.5 GB) |
| `run_status.json` | which steps ran, how long, and any errors |

On the Mac afterwards: `aria ingest-lidar final_assets.csv --road beaverton-rd`.

**Before the first run (once):**
1. Open the uGRIDD folder *Beaverton+Manchester+StateLine* in Drive → right-click → **Organize → Add shortcut** → *My Drive*.
2. Upload `aria_beaverton_bundle.zip` to **My Drive/ARIA/**.

**Run order:** cells 1-3, then the **test run** (reads until it reaches 20 M points on Beaverton, then runs every step on
them; the file also holds Manchester and State Line, so this can take 5-20 minutes). If every required step says `ok`, run the full run (reading 18 GB from Drive takes roughly 30-60 minutes).
""")
code("""
!pip -q install "laspy[lazrs]" cloth-simulation-filter pycocotools opencv-python-headless pyproj shapely scikit-learn pyarrow
from google.colab import drive
drive.mount('/content/drive')
import glob, os, zipfile, subprocess, sys, json
W = '/content/w'; os.makedirs(W, exist_ok=True)
hits = glob.glob('/content/drive/MyDrive/**/Blue_Track04.las', recursive=True)
assert hits, 'Blue_Track04.las not found: add the shortcut to My Drive (step 1)'
LAS = hits[0]
# any copy in My Drive (Drive renames re-uploads 'aria_beaverton_bundle (1).zip'); newest wins
BUNDLE = sorted(glob.glob('/content/drive/MyDrive/**/aria_beaverton_bundle*.zip', recursive=True), key=os.path.getmtime)
if not BUNDLE:
    print('Bundle not found in My Drive (a file uploaded after mounting can take a minute to appear).')
    print('Choose ~/Downloads/aria_beaverton_bundle.zip from your computer instead:')
    from google.colab import files
    up = files.upload()
    BUNDLE = [os.path.abspath(n) for n in up if n.startswith('aria_beaverton_bundle')]
    assert BUNDLE, 'no aria_beaverton_bundle*.zip was uploaded'
print('bundle:', BUNDLE[-1])
zipfile.ZipFile(BUNDLE[-1]).extractall(W)
print(LAS, round(os.path.getsize(LAS) / 1e9, 1), 'GB')
ram = os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') / 2**30
print(f'RAM {ram:.0f} GB:', 'fine' if ram >= 20 else 'tight: the heaviest steps may need up to ~11 GB. If a step dies, switch Runtime > Change runtime type > High-RAM if you have it, or rerun from that step (cell 5b).')
""")
md("## 1 · Check the file before spending an hour on it (reads 2 M points)")
code("""
import laspy, numpy as np, pandas as pd
with laspy.open(LAS) as f:
    h = f.header; first = f.read_points(2_000_000)
dims = list(h.point_format.dimension_names)
print('points', f'{h.point_count:,}', '| format', h.point_format.id, '| crs', h.parse_crs(), '| colour', 'red' in dims)
# survey date: the LAS header's creation date, and the GPS time range of the first points (adjusted GPS time when the global-encoding bit is set)
print('LAS creation date (survey or processing date):', h.creation_date, '| system:', h.system_identifier.strip(), '| software:', h.generating_software.strip())
try:
    import datetime
    gt = np.asarray(first.gps_time)
    if h.global_encoding.gps_time_type.value == 1:   # adjusted standard GPS time: seconds since 1980-01-06 minus 1e9
        t0 = datetime.datetime(1980, 1, 6) + datetime.timedelta(seconds=float(gt.min()) + 1e9 - 18)
        print('first point recorded at (UTC, from GPS time):', t0.strftime('%Y-%m-%d %H:%M'))
    else:
        print('GPS time is seconds of the week; the date is not in the points. Use the creation date above.')
except Exception as e:
    print('GPS time not readable:', e)
codes = np.bincount(np.asarray(first.classification), minlength=256)
print('class codes in the first 2 M points:', {i: int(c) for i, c in enumerate(codes) if c})
tr = pd.read_csv(f'{W}/traj/beaverton_T4.csv'); tr.columns = [c.strip() for c in tr.columns]
print('trajectory', len(tr), 'stations')
inside = ((tr.Easting > h.mins[0]) & (tr.Easting < h.maxs[0]) & (tr.Northing > h.mins[1]) & (tr.Northing < h.maxs[1])).mean()
print(f'{inside:.0%} of the survey stations fall inside the LAS extent')
assert inside > 0.5, 'LAS and trajectory are not in the same coordinates (or not the same road): stop and check'
""")
md("## 2 · The runner")
code("""
def run_road(work, test_chunks=0, copc=False, pdal=None, from_step=None, only=None, web=False):
    cmd = [sys.executable, f'{W}/aria_lidar/run_road.py', '--las', LAS, '--traj', f'{W}/traj/beaverton_T4.csv',
           '--export', f'{W}/exports/beaverton-rd_dinov3_v7', '--road', 'beaverton-rd', '--short', 'blue', '--track', '4',
           '--lidar-scripts', f'{W}/lidar', '--work', work]
    if test_chunks: cmd += ['--test-chunks', str(test_chunks)]
    if copc: cmd += ['--copc'] + (['--pdal', pdal] if pdal else [])
    if from_step: cmd += ['--from-step', from_step]
    if only: cmd += ['--only', only]
    if web: cmd += ['--web-export']
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in p.stdout: print(line, end='')
    return p.wait()
""")
md("## 3 · Test run (5-20 minutes): the first 20 M points on Beaverton, every step")
code("""
rc = run_road('/content/test', test_chunks=2)
print('\\nTEST', 'PASSED: run the full run below' if rc == 0 else 'FAILED: send run_status.json and the log above')
""")
md("""
## 4 · Point-cloud tool (optional, 2-3 minutes)
Installs PDAL (from conda-forge, into Colab only) to turn the strip into a streamable COPC file. Skip this cell and
set `COPC = False` below if you do not need the point cloud yet; the LAZ is still written.
""")
code("""
COPC = True
PDAL = None
if COPC:
    !curl -Ls https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xj -C /content bin/micromamba
    !/content/bin/micromamba create -q -y -p /content/pdal -c conda-forge pdal > /dev/null
    PDAL = '/content/pdal/bin/pdal' if os.path.exists('/content/pdal/bin/pdal') else None
    print('PDAL:', PDAL or 'not installed: LAZ only')
""")
md("## 5 · Full run (30-60 minutes, mostly reading the file from Drive)")
code("""
rc = run_road('/content/full', copc=COPC, pdal=PDAL)
print('\\nFULL RUN', 'finished' if rc == 0 else 'stopped at a required step: see the log above')
""")
md("""
## 5b · Only if the full run stopped: resume from the failed step
Uses what the earlier steps left on Colab's disk (same session), so the 18 GB file is not read again. Set the step
name the log printed (e.g. `"lanes"`).
""")
code("""
# rc = run_road('/content/full', copc=COPC, pdal=PDAL, from_step='lanes')
""")
md("## 6 · Save the results to Drive")
code("""
import shutil
OUT = '/content/drive/MyDrive/ARIA/beaverton_out'; os.makedirs(OUT, exist_ok=True)
D = '/content/full/inventory/beaverton-rd'
for f in sorted(glob.glob(f'{D}/*')):
    big = os.path.getsize(f) > 50e6
    if not big or f.endswith('.copc.laz') or (f.endswith('.laz') and not glob.glob(f'{D}/*.copc.laz')):
        shutil.copy(f, OUT)
shutil.copy('/content/full/run_status.json', OUT)
print('\\n'.join(sorted(os.listdir(OUT))))
s = f'{D}/final_summary.md'
print(open(s).read()[:4000] if os.path.exists(s) else '')
""")
md("""
---
# Web export run (alternative to the full run above)
Only what the portal's 3D engineer's view loads: an **intensity orthoimage** of the corridor (0.25 ft pixels,
the paint and patches as the laser sees them) and the **colourised point cloud** in 250-ft tiles. It reads the
LAS once more (strip, then the cloth-simulation ground, then the export); the objects, striping and surface steps
are skipped. Run cells 1-3 above first (install, mount, check), then these. Output goes to
`My Drive/ARIA/beaverton_web/` (about 55 MB of images and 230 MB of points); download that folder afterwards.
""")
md("## W1 · Web export test (5-20 minutes): the first 20 M points on Beaverton")
code("""
rc = run_road('/content/webtest', test_chunks=2, only='strip,ground,web export')
print('\\nWEB TEST', 'PASSED: run W2' if rc == 0 else 'FAILED: send run_status.json and the log above')
""")
md("## W2 · Web export, full (30-60 minutes, mostly reading the file from Drive)")
code("""
rc = run_road('/content/web', only='strip,ground,web export')
print('\\nWEB EXPORT', 'finished: run W3' if rc == 0 else 'stopped: see the log above')
""")
md("## W3 · Save the web export to Drive")
code("""
import shutil
SRC = '/content/web/inventory/beaverton-rd/web'
DST = '/content/drive/MyDrive/ARIA/beaverton_web'
if os.path.exists(DST): shutil.rmtree(DST)
shutil.copytree(SRC, DST)
shutil.copy('/content/web/run_status.json', DST)
def size(p): return sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(p) for f in fs)
for sub in ('intensity', 'points'):
    n = len(os.listdir(os.path.join(DST, sub)))
    print(f'{sub:10s} {n:4d} tiles  {size(os.path.join(DST, sub)) / 1e6:7.1f} MB')
print(f'total      {size(DST) / 1e6:7.1f} MB  ->  {DST}')
""")

md("""
---
# E · Material pavement edge, full density (separate run; about 35-70 minutes)
Finds where the asphalt ends from **what the surface is** (laser intensity + point-height roughness at 0.1 ft), not
from its slope, at every 25-ft section and side (1,405 edges), within 2.5 ft past the LiDAR edge-line paint. Reads
`Blue_Track04.las` once from Drive at **full density** (no thinning), keeps only a 3 x 6.5 ft box at each edge, and
also writes a 0.1-ft cross-section there, so the edge step can be read even with a lip narrower than 0.5 ft.
Output (small, under 5 MB): `My Drive/ARIA/beaverton_edge/edge_material.csv` and `edge_material_fine.npz`.
Download both to `~/aria-data/runs/beaverton_out/` and run `pipeline/verify/edge_material_ingest.py`.

**Run order:** cell 1 (install + mount) only — the check and test cells above are not needed — then **E1**; if it
ends `E1 TEST PASSED`, run **E2**, then **E3**.
""")
md("## E1 · Material edge test (3-10 minutes): stops after 3 chunks of points that reach the edges")
code("""
EDGE = f'{W}/aria_lidar/edge_material.py'; TARGETS = f'{W}/aria_lidar/edge_targets_beaverton.csv'
def run_edge(out, test=False):
    cmd = [sys.executable, '-W', 'ignore', EDGE, LAS, TARGETS, out, '--tmp', '/content'] + (['--max-chunks', '3'] if test else [])
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in p.stdout: print(line, end='')
    return p.wait()
rc = run_edge('/content/edge_test', test=True)
import pandas as pd
ok = rc == 0 and os.path.exists('/content/edge_test/edge_material.csv')
if ok:
    t = pd.read_csv('/content/edge_test/edge_material.csv'); got = t[t.n_points > 0]
    print(got[['edge_id', 'n_points', 'density_per_ft2', 'paint_width_in', 'asphalt_past_paint_ft', 'quality']].head(15).to_string())
    ok = len(got) > 0
print('\\nE1 TEST PASSED: run E2' if ok else '\\nE1 TEST FAILED: send the log above')
""")
md("## E2 · Material edge, full (35-70 minutes, mostly reading 18 GB from Drive)")
code("""
rc = run_edge('/content/edge_full')
print('\\nE2', 'finished: run E3' if rc == 0 else 'FAILED: send the log above')
""")
md("## E3 · Save the material edge to Drive")
code("""
import shutil
OUT = '/content/drive/MyDrive/ARIA/beaverton_edge'; os.makedirs(OUT, exist_ok=True)
for f in ('edge_material.csv', 'edge_material_fine.npz'):
    shutil.copy(f'/content/edge_full/{f}', OUT); print(f, round(os.path.getsize(f'{OUT}/{f}') / 1e6, 2), 'MB')
print('->', OUT)
""")

nb = {"nbformat": 4, "nbformat_minor": 5, "cells": cells,
      "metadata": {"kernelspec": {"name": "python3", "display_name": "Python 3"}, "colab": {"provenance": []}}}
json.dump(nb, open("beaverton_lidar_measure.ipynb", "w"), indent=1)
print("beaverton_lidar_measure.ipynb:", len(cells), "cells")
