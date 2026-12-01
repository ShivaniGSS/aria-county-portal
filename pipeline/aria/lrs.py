"""Linear referencing: lon/lat <-> station and offset along a road centre line.

Stations are US survey ft along the centre line from the road's origin; offset is signed ft from the centre line,
positive to the right looking up-station. Work is done in Illinois East State Plane (EPSG:3435, NAD83 ftUS).
"""
import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString, Point

SPCS = "EPSG:3435"
_fwd = Transformer.from_crs("EPSG:4326", SPCS, always_xy=True)
_inv = Transformer.from_crs(SPCS, "EPSG:4326", always_xy=True)


def to_spcs(lon, lat):
    return _fwd.transform(lon, lat)


def to_lonlat(x, y):
    return _inv.transform(x, y)


class Road:
    def __init__(self, road_id, stations):
        """stations: [[station_ft, lon, lat], ...] in increasing station order."""
        a = np.asarray(stations, float)
        keep = np.r_[True, np.diff(a[:, 0]) > 1e-6]
        a = a[keep]
        self.id = road_id
        self.st = a[:, 0]
        x, y = to_spcs(a[:, 1], a[:, 2])
        self.xy = np.c_[x, y]
        self.line = LineString(self.xy)
        # chainage along the polyline, mapped onto the given stations (they need not equal polyline length)
        seg = np.r_[0, np.cumsum(np.hypot(*np.diff(self.xy, axis=0).T))]
        self._chain = seg

    def _station_of_chain(self, c):
        return float(np.interp(c, self._chain, self.st))

    def _chain_of_station(self, s):
        return float(np.interp(s, self.st, self._chain))

    def locate_xy(self, x, y):
        """(station_ft, offset_ft) of a State Plane point."""
        p = Point(x, y)
        c = self.line.project(p)
        q = self.line.interpolate(c)
        q2 = self.line.interpolate(min(c + 1.0, self.line.length))
        q1 = self.line.interpolate(max(c - 1.0, 0.0))
        tx, ty = q2.x - q1.x, q2.y - q1.y
        n = np.hypot(tx, ty) or 1.0
        # right of travel = (ty, -tx)
        off = ((x - q.x) * ty - (y - q.y) * tx) / n
        return self._station_of_chain(c), float(off)

    def locate(self, lon, lat):
        return self.locate_xy(*to_spcs(lon, lat))

    def point_xy(self, station_ft, offset_ft=0.0):
        c = self._chain_of_station(station_ft)
        q = self.line.interpolate(c)
        q2 = self.line.interpolate(min(c + 1.0, self.line.length))
        q1 = self.line.interpolate(max(c - 1.0, 0.0))
        tx, ty = q2.x - q1.x, q2.y - q1.y
        n = np.hypot(tx, ty) or 1.0
        return q.x + offset_ft * ty / n, q.y - offset_ft * tx / n

    def point(self, station_ft, offset_ft=0.0):
        return to_lonlat(*self.point_xy(station_ft, offset_ft))

    def ref(self, station_ft, offset_ft=None, **kw):
        r = {"road_id": self.id, "station_ft": round(float(station_ft), 1)}
        if offset_ft is not None:
            r["offset_ft"] = round(float(offset_ft), 2)
            r["side"] = "C" if abs(offset_ft) < 1.0 else ("R" if offset_ft > 0 else "L")
        r.update(kw)
        return r
