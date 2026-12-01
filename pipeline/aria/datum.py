"""The vertical tie for uGRIDD LiDAR: survey datum -> NAVD88 as realised by USGS 3DEP, varying along each road.

The Pegasus point clouds and trajectories share one vertical datum about 3.1-3.4 ft below the USGS 3DEP 1-m DEM
(NAVD88). uGRIDD confirmed a 3.21-3.41 ft vertical error (2026-11-27), and repeat drives show GNSS height wander of
about +-0.09 ft, so the tie is not one constant: it is a quarter-mile running median of (3DEP DEM - LiDAR crown) along
the road, stored per road in aria/datum_ties/<road>.csv (rows every 100 ft, interpolated linearly) and built by
verify/datum_tie_build.py from verify/elevation_check.csv. A road with no table raises: there is no default tie.

Every absolute LiDAR elevation the portal shows goes through `Tie(road).z(z, station_ft)` (or `tie(z, station_ft,
road_id)`), at that value's own road station. Relative numbers (grade, cross slope, drop-off, ditch depth, IRI, heights
above ground) are computed before the tie and never need it. Do not tie values that are only compared with the
trajectory (e.g. projecting LiDAR points into the photos): both are on the survey datum and must stay together.

Photo-stop elevations: trajectory - CAMERA_ABOVE_GROUND_FT + tie(station), the same tie as the LiDAR.
"""
import json
import math
from functools import lru_cache
from pathlib import Path

import numpy as np

TABLES = Path(__file__).resolve().parent / "datum_ties"
# the Pegasus camera above the LiDAR crown under it: median 7.78 ft, IQR 7.77-7.79, 426 photo stops on Beaverton Rd
# (verify/elevation_check.py); a roof-mounted camera, the same vehicle on every road
CAMERA_ABOVE_GROUND_FT = 7.78


class NoTie(LookupError):
    pass


class Tie:
    """The along-road tie of one road: at(station) -> ft to add; z(z, station) -> tied elevation."""

    def __init__(self, road_id):
        p = TABLES / f"{road_id}.csv"
        if not p.exists():
            raise NoTie(f"no vertical tie table for {road_id} ({p}): check the road against USGS 3DEP "
                        "(verify/elevation_check.py) and build one with verify/datum_tie_build.py; there is no default tie")
        a = np.loadtxt(p, delimiter=",", skiprows=1, ndmin=2)
        self.road_id, self.station, self.tie, self.n = road_id, a[:, 0], a[:, 1], a[:, 2].astype(int)
        self.meta = json.loads(p.with_suffix(".json").read_text())
        lo, hi, n = self.meta["tie_min_ft"], self.meta["tie_max_ft"], self.meta["points"]
        self.method = (f"tied to USGS 3DEP 1-m DEM along the road: +{lo:.2f} to +{hi:.2f} ft (quarter-mile running median, "
                       f"{n} points); uGRIDD confirmed a 3.21–3.41 ft vertical error (2026-11-27)")
        self.vertical_datum = "NAVD88 (as realised by the USGS 3DEP 1-m DEM): " + self.method
        cvt = {(r["block_ft"], r["tie"]): r["held_out_median_abs_error_ft"] for r in self.meta["cross_validation"]}
        self.validation = [
            {"metric": "vertical tie added to the survey datum, ft (range along the road)", "value": hi, "scope": "absolute elevations",
             "reference": f"{self.method}. Tie = median of (DEM - LiDAR crown) within +-{self.meta['window_ft'] / 2:.0f} ft, "
                          f"from {self.meta['source']}; rows every {self.meta['row_step_ft']:.0f} ft, linear between rows"},
            {"metric": "held-out median abs error of the tie, ft (1000-ft blocks left out)", "value": cvt[(1000, "1320-ft running median")],
             "scope": "absolute elevations",
             "reference": "block cross-validation against the 3DEP DEM, 1000-ft / 2000-ft blocks: this tie "
                          f"{cvt[(1000, '1320-ft running median')]:.3f} / {cvt[(2000, '1320-ft running median')]:.3f} ft; "
                          f"2640-ft window {cvt[(1000, '2640-ft running median')]:.3f} / {cvt[(2000, '2640-ft running median')]:.3f}; "
                          f"5280-ft {cvt[(1000, '5280-ft running median')]:.3f} / {cvt[(2000, '5280-ft running median')]:.3f}; "
                          f"one constant {cvt[(1000, 'constant')]:.3f} / {cvt[(2000, 'constant')]:.3f} (verify/datum_tie_build.out)"},
        ]

    def at(self, station_ft):
        """ft to add at road station(s) (clamped to the table's ends)"""
        return np.interp(station_ft, self.station, self.tie)

    def z(self, z, station_ft, k=2):
        """survey-datum elevation(s) at station(s) -> NAVD88 (3DEP), rounded to k decimals; None / NaN pass through"""
        if z is None:
            return None
        # z and the tie are each rounded to k first, so values at one station keep their differences exactly
        if isinstance(z, np.ndarray):
            return np.round(np.round(z.astype(float), k) + np.round(self.at(station_ft), k), k)
        z = float(z)
        return z if math.isnan(z) else round(round(z, k) + round(float(self.at(station_ft)), k), k)


@lru_cache(maxsize=None)
def for_road(road_id):
    return Tie(road_id)


def tie(z, station_ft, road_id, k=2):
    return for_road(road_id).z(z, station_ft, k)


def photo_elevation(trajectory_z, station_ft, road_id):
    """ground under a photo stop on NAVD88 (3DEP): camera height from the trajectory - camera height + the road's tie"""
    return tie(float(trajectory_z) - CAMERA_ABOVE_GROUND_FT, station_ft, road_id)
