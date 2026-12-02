"""Validate datasets against the JSON Schemas in contract/schemas (the single source of truth)."""
import json
from functools import lru_cache
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

SCHEMAS = Path(__file__).resolve().parents[2] / "contract" / "schemas"
DATASETS = ("road", "photo_stations", "pointcloud", "profile", "sections", "contours", "assets", "markings",
            "distresses", "ratings", "roughness", "drainage", "work", "crashes", "terrain", "geometry", "sight", "forecast")


@lru_cache(maxsize=None)
def _registry():
    reg = Registry()
    for p in SCHEMAS.glob("*.schema.json"):
        s = json.loads(p.read_text())
        res = Resource.from_contents(s)
        reg = reg.with_resource(s["$id"], res).with_resource(p.name, res)
    return reg


@lru_cache(maxsize=None)
def validator(name):
    s = json.loads((SCHEMAS / f"{name}.schema.json").read_text())
    return Draft202012Validator(s, registry=_registry(), format_checker=FormatChecker())


def errors(name, obj, limit=20):
    """List of readable errors, empty when obj conforms to schema `name`."""
    out = []
    for e in validator(name).iter_errors(obj):
        where = "/".join(str(p) for p in e.absolute_path) or "(top)"
        out.append(f"{where}: {e.message[:200]}")
        if len(out) >= limit:
            break
    return out


def check(name, obj):
    errs = errors(name, obj)
    if errs:
        raise ValueError(f"{name} does not match the contract:\n  " + "\n  ".join(errs))
