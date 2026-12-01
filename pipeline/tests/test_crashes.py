import datetime as dt
import json

from aria.adapters import crashes
from aria.lrs import Road
from aria.store import provenance, write_dataset

# a straight north-south road, stations increasing southward, with one east-west cross street at 500 ft
STATIONS = [[0.0, -88.8041, 42.4920], [500.0, -88.8041, 42.49063], [1000.0, -88.8041, 42.48926]]
CROSS = [{"name": "Start Rd", "station_ft": 0.0}, {"name": "Cross Rd", "station_ft": 500.0}]
ROUTES = {9: "5-0009"}


def _inventory(tmp_path):
    feats = [{"type": "Feature", "properties": {"ROAD_NAME": "TEST RD", "KEY_RT_NBR": "0009", "FC_NAME": "Local Road or Street"},
              "geometry": {"type": "LineString", "coordinates": [s[1:] for s in STATIONS]}},
             {"type": "Feature", "properties": {"ROAD_NAME": "CROSS RD", "KEY_RT_NBR": "0039", "FC_NAME": "Major Collector"},
              "geometry": {"type": "LineString", "coordinates": [[-88.815, 42.49063], [-88.795, 42.49063]]}}]
    p = tmp_path / "inv.geojson"
    p.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    return crashes.Inventory(p)


def _attrs(road, st, off, **over):
    lon, lat = road.point(st, off)
    a = {"CrashID": "123", "CrashMonth": 7, "CrashDay": 4, "CrashInjurySeverity": "No Injuries", "TypeOfFirstCrash": "Fixed Object",
         "RoadSurfaceCond": "Wet", "LightingCond": "Darkness", "WeatherCond": "Rain", "IntersectionRelated": "N",
         "RouteNumber": None, "Milestation": 0, "RoadwayFunctionalClass": "Rural Local Road or Street",
         "TSCrashLatitude": round(lat, 8), "TSCrashLongitude": round(lon, 8)}
    a.update(over)
    return a


def test_source_quirks():
    assert crashes.lonlat({"TSCrashLatitude": 42.4, "TSCrashLongitude": 88.8}) == (-88.8, 42.4)   # 2014-18 drop the sign
    assert crashes.rounded_4dp({"TSCrashLatitude": 42.4294, "TSCrashLongitude": -88.8036})
    assert not crashes.rounded_4dp({"TSCrashLatitude": 42.42938751, "TSCrashLongitude": -88.79876946})
    assert crashes.reported_date({"CrashDate": "11/4/2019"}) == "2019-11-04"
    cdt = int(dt.datetime(2021, 7, 14, 5, tzinfo=dt.timezone.utc).timestamp() * 1000)    # local midnight, summer
    cst = int(dt.datetime(2022, 12, 13, 6, tzinfo=dt.timezone.utc).timestamp() * 1000)   # local midnight, winter
    assert crashes.reported_date({"CrashDate": cdt}) == "2021-07-14"
    assert crashes.reported_date({"CrashDate": cst}) == "2022-12-13"


def test_attribution(tmp_path):
    road, inv = Road("test-rd", STATIONS), _inventory(tmp_path)
    args = (road, "Test", "Test Rd", CROSS, inv, ROUTES)
    mid, why = crashes.place(_attrs(road, 800, 12), 2019, *args)
    assert why == "kept" and mid["assigned_to"] == "this_road" and mid["at"] == "Cross Rd to end"
    assert mid["located_by"] == "geocoded" and mid["category"] == "single_vehicle_object" and mid["severity"] == "O"
    assert mid["ref"]["station_ft"] == 800.0 or abs(mid["ref"]["station_ft"] - 800) < 1
    # on the cross street, 200 ft from our line
    side, _ = crashes.place(_attrs(road, 500, -200), 2019, *args)
    assert side["assigned_to"] == "cross_street" and side["street"] == "Cross Rd"
    # IDOT route-located on our key route
    rt, _ = crashes.place(_attrs(road, 300, 0, RouteNumber=9, Milestation=0.06), 2024, *args)
    assert rt["assigned_to"] == "this_road" and rt["located_by"] == "route_milestation" and rt["quality"]["position"]["value"] == 26.4
    # 2025: the report names the cross street and a distance from the reference point
    lon, lat = road.point(500, 0)
    named, _ = crashes.place(_attrs(road, 500, 0, TSCrashLatitude=round(lat, 4), TSCrashLongitude=round(lon, 4),
                                    HighwayorStreetName="Cross Rd", NonIntersectionDistance="0.10      ",
                                    NonIntersectionDirection="E", NonIntersectionUnits="M"), 2025, *args)
    assert named["assigned_to"] == "cross_street" and named["reported"]["from_reference"] == "0.10 mi E"
    assert "may-be-reference-point" in named["quality"]["flags"] and "true-position-off-this-road" in named["quality"]["flags"]
    # at the intersection: the public fields cannot say which road, even when the functional class hints
    fc, _ = crashes.place(_attrs(road, 500, 5, RoadwayFunctionalClass="Rural Major Collector"), 2021, *args)
    assert fc["assigned_to"] == "unknown" and "Cross Rd's" in fc["basis"]
    # far away: on another road, not kept
    assert crashes.place(_attrs(road, 500, 900), 2019, *args) == (None, "far")


def test_contract_accepts_crashes(tmp_path):
    road, inv = Road("test-rd", STATIONS), _inventory(tmp_path)
    rec, _ = crashes.place(_attrs(road, 800, 12), 2019, road, "Test", "Test Rd", CROSS, inv, ROUTES)
    cov = {"years": [2019], "search_ft": 250.0, "by_year": [{"year": 2019, "county_total": 10, "county_unlocated": 0, "kept": 1}]}
    expo = [{"from_ft": 0.0, "to_ft": 1000.0, "aadt": 200, "aadt_year": 2023, "source": "test"}]
    write_dataset(tmp_path, "c", "test-rd", "crashes", provenance("agency", "test"), [rec], coverage=cov, exposure=expo)
    lo, hi = crashes.poisson_ci(1)
    assert round(lo, 4) == 0.0253 and round(hi, 3) == 5.572
