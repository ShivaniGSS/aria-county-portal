#!/bin/sh
# Builds aria_beaverton_bundle.zip (a few MB) for the Colab notebook: the lidar chain scripts, the single-read driver
# (aria_lidar/), the Beaverton engine export, and the trajectory rows of the stations that export covers.
# Upload the zip to My Drive/ARIA/.
set -e
OUT=${1:-$PWD/aria_beaverton_bundle.zip}
HERE=$(cd "$(dirname "$0")" && pwd)
LIDAR=$HOME/aria-data/lidar
EXPORT=$HOME/Downloads/beaverton-rd_dinov3_striping-road_objects-signs-access_rle_clean
TRAJ="$HOME/Downloads/Trajectory_Spreadsheet/Data_Beaverton+Manchester+StateLine.csv"
T=$(mktemp -d)
mkdir -p "$T/lidar" "$T/exports/beaverton-rd_dinov3_v7" "$T/traj"
for f in ground_csf v7_common v7_points v7_objects v7_striping lanes_lidar driveways_lidar edges_lidar road_lines \
         v7_photo_only final_inventory; do cp "$LIDAR/$f.py" "$T/lidar/"; done
cp -R "$HERE/aria_lidar" "$T/aria_lidar"
rm -rf "$T/aria_lidar/__pycache__"
cp -R "$EXPORT/annotations" "$EXPORT/export.json" "$EXPORT/faces.csv" "$T/exports/beaverton-rd_dinov3_v7/"
# only the stations the export covers (drive 4 also runs along Stateline Rd)
cut -d, -f3 "$EXPORT/faces.csv" | tail -n +2 | sort -u > "$T/stations.txt"
head -1 "$TRAJ" > "$T/traj/beaverton_T4.csv"
awk -F, 'NR==FNR {keep[$1]=1; next} keep[$1]' "$T/stations.txt" "$TRAJ" >> "$T/traj/beaverton_T4.csv"
rm "$T/stations.txt"
rm -f "$OUT"
(cd "$T" && zip -qr "$OUT" lidar aria_lidar exports traj)
rm -rf "$T"
echo "$OUT: $(du -h "$OUT" | cut -f1)"
