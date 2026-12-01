"""Run the whole LiDAR chain for one road from a single read of its LAS. Used by the Colab notebook; runs locally too.

usage: run_road.py --las F --traj CSV --export DIR --road ID --short S --track N --lidar-scripts DIR --work DIR
                   [--test-chunks N] [--near 100] [--copc] [--pdal PATH] [--from-step NAME] [--web-export] [--only NAMES]

--from-step resumes at a step (e.g. "lanes") using what earlier steps left in --work, so a failure late in the chain
does not mean reading the LAS again. --only runs just the named steps (comma-separated), e.g. the web export alone:
--only "strip,ground,web export" (the export reads the strip and its cloth-simulation ground, nothing else).

Steps (required ones stop the run when they fail; the others are reported and skipped):
  strip            reduce_strip.py   the LAS read once: every point within --near ft, to disk tile by tile
  ground           ground_csf_lowmem.py cloth-simulation ground per point (same result as ground_csf.py, less memory)
  ground grid      ground_grid.py    2-ft ground grid (class codes if present, else the cloth)
  points           v7_points.py      above-ground point store
  objects          v7_objects.py     every photo detection measured with the LiDAR
  striping*        v7_striping.py    photo line masks on the ground
  lanes*           lanes_lidar.py    painted lines from the LiDAR
  driveways*       driveways_lidar.py widths at the road, lengths
  edges*           edges_lidar.py    pavement and shoulder edges on the LiDAR ground
  road lines*      road_lines.py     the lines as the masks draw them
  photo only       v7_photo_only.py  detections the LiDAR could not measure
  final            final_inventory.py final_assets.csv
  edge offsets*    edge_offsets.py   each object's distance from the pavement edge
  surface*         profile_metrics.py profile, ruts, cross slope, ditches, IRI, contours
  point cloud*     make_copc.py      LAZ / COPC of the strip (--copc)
  web export*      web_export.py     intensity orthoimage + point-cloud tiles for the portal's 3D view (--web-export)
Writes <work>/run_status.json with each step's result and time.
"""
import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ap = argparse.ArgumentParser()
for k in ("las", "traj", "export", "road", "short", "lidar-scripts", "work"):
    ap.add_argument(f"--{k}", required=True)
ap.add_argument("--track", type=int, required=True)
ap.add_argument("--test-chunks", type=int, default=0)
ap.add_argument("--near", type=float, default=100.0)
ap.add_argument("--copc", action="store_true")
ap.add_argument("--pdal", default=None)
ap.add_argument("--from-step", default=None)
ap.add_argument("--web-export", action="store_true")
ap.add_argument("--only", default=None, help="comma-separated step names to run, in chain order")
a = ap.parse_args()

W = Path(a.work).resolve(); W.mkdir(parents=True, exist_ok=True)
for f in Path(a.lidar_scripts).glob("*.py"):
    shutil.copy(f, W)
for f in HERE.glob("*.py"):
    if f.name != "run_road.py":
        shutil.copy(f, W)
exp, traj = Path(a.export).resolve(), Path(a.traj).resolve()
c = (W / "v7_common.py").read_text()
if "# ---- run_road config ----" not in c:
    c += f'''

# ---- run_road config ----
EXPORTS = Path("{exp.parent}")
TRAJ = Path("{traj.parent}")
ROADS["{a.road}"] = dict(short="{a.short}", traj="{traj.name}")
SCOPE["{a.road}"] = {{{a.track}: (0, 10**9)}}
'''
    (W / "v7_common.py").write_text(c)
assert f"{a.road}_dinov3_" in exp.name, f"export folder must be named {a.road}_dinov3_..."
for d in ("raw_reduced", "reduced", "work/v7", f"inventory/{a.road}"):
    (W / d).mkdir(parents=True, exist_ok=True)

strip = f"raw_reduced/{a.short}_t{a.track:02d}.npz"
test = ["--max-chunks", str(a.test_chunks)] if a.test_chunks else []
STEPS = [
    ("strip", True, ["reduce_strip.py", a.las, str(traj), strip, "--near", str(a.near), "--tmp", str(W), *test]),
    ("ground", True, ["ground_csf_lowmem.py", strip]),
    ("ground grid", True, ["ground_grid.py", strip, str(traj), f"reduced/{a.short}_t{a.track:02d}.npz"]),
    ("points", True, ["v7_points.py", a.road]),
    ("objects", True, ["v7_objects.py", a.road]),
    ("striping", False, ["v7_striping.py", a.road]),
    ("lanes", False, ["lanes_lidar.py", a.road]),
    ("driveways", False, ["driveways_lidar.py", a.road]),
    ("edges", False, ["edges_lidar.py", a.road]),
    ("road lines", False, ["road_lines.py", a.road]),
    ("photo only", True, ["v7_photo_only.py", a.road]),
    ("final", True, ["final_inventory.py", a.road]),
    ("edge offsets", False, ["edge_offsets.py", a.road]),
    ("surface", False, ["profile_metrics.py", a.road, str(a.track)]),
]
if a.copc:
    STEPS.append(("point cloud", False, ["make_copc.py", strip, f"inventory/{a.road}/{a.short}_t{a.track:02d}.laz", *(["--pdal", a.pdal] if a.pdal else [])]))

if a.web_export or (a.only and "web export" in a.only):
    STEPS.append(("web export", bool(a.only), ["web_export.py", a.road, str(a.track)]))   # required when it is the point of the run
if a.only:
    want = [x.strip() for x in a.only.split(",") if x.strip()]
    known = [s[0] for s in STEPS]
    assert all(w in known for w in want), f"--only takes step names from {known}"
    STEPS = [s for s in STEPS if s[0] in want]

names = [s[0] for s in STEPS]
assert a.from_step is None or a.from_step in names, f"--from-step must be one of {names}"
status = json.loads((W / "run_status.json").read_text()) if a.from_step and (W / "run_status.json").exists() else []
status = [s for s in status if a.from_step and names.index(s["step"]) < names.index(a.from_step)]
for name, required, cmd in STEPS[names.index(a.from_step) if a.from_step else 0:]:
    t0 = time.time()
    print(f"\n=== {name} ({'required' if required else 'optional'}): {' '.join(cmd)}", flush=True)
    r = subprocess.run([sys.executable, "-W", "ignore", *cmd], cwd=W, capture_output=True, text=True)
    out = (r.stdout + r.stderr).strip()
    print(out[-2500:], flush=True)
    status.append(dict(step=name, ok=r.returncode == 0, required=required, seconds=round(time.time() - t0), tail=out[-600:]))
    (W / "run_status.json").write_text(json.dumps(status, indent=1))
    if r.returncode != 0 and required:
        print(f"\nSTOPPED: required step '{name}' failed. run_status.json has the details.", flush=True)
        sys.exit(1)
print("\n" + "\n".join(f"{'ok  ' if s['ok'] else 'FAIL'} {s['step']:<13} {s['seconds']:>6} s" for s in status), flush=True)
