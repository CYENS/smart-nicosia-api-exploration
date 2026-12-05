"""Where a spot is: on the island or off it, how far from the coast, what to call it, and the
places a reader can ask the forecast of by name.

The coast is the island's outline in `data/cyprus_areas.json` (geoBoundaries, simplified from
OpenStreetMap), good to a few hundred metres, which is finer than any model's cell. Names come
from the gazetteer (`chatbot/gazetteer.py`): the towns and villages from OpenStreetMap and the
peaks, capes, beaches and harbours weather readers ask for.
"""

from __future__ import annotations

import json
import math
import re
from functools import lru_cache

from chatbot import gazetteer
from chatbot.geo import norm
from chatbot.settings import ROOT

AREAS = ROOT / "data" / "cyprus_areas.json"
# The box a forecast spot may stand in: the island and its sea (the brief's `cyprus` domain).
BOX = (33.8, 31.5, 36.3, 35.2)  # lat_min, lon_min, lat_max, lon_max
COASTAL_KM = 6.0  # this near the sea (or at sea), a spot gets the sea rows
NAMED_KM = 0.6  # this near a place, the spot takes its name
VILLAGE_LAND_KM = 2.5
SHORE_KINDS = ("beach", "cape", "marina", "harbour")  # on the water's edge: the model's nearest cell
FC_ID = re.compile(r"^fc-(-?\d{1,2}\.\d{1,6})-(-?\d{1,3}\.\d{1,6})$", re.IGNORECASE)
KIND_WORDS = {"city": "City", "town": "Town", "village": "Village", "mountain": "Peak", "peninsula": "Peninsula",
              "cape": "Cape", "beach": "Beach", "marina": "Marina", "harbour": "Harbour", "lake": "Salt lake"}


def fc_id(lat: float, lon: float) -> str:
    return f"fc-{lat:.5f}-{lon:.5f}"


def parse(eid: str) -> tuple[float, float] | None:
    """fc-34.93500-32.86300 -> (34.935, 32.863), inside the box; None otherwise."""
    m = FC_ID.match((eid or "").strip())
    if not m:
        return None
    lat, lon = float(m.group(1)), float(m.group(2))
    return (lat, lon) if inside(lat, lon) else None


def inside(lat: float, lon: float) -> bool:
    return BOX[0] <= lat <= BOX[2] and BOX[1] <= lon <= BOX[3]


def _km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot((lat2 - lat1) * 111.2, (lon2 - lon1) * 111.2 * k)


@lru_cache(maxsize=1)
def _rings() -> tuple[tuple[tuple[float, float], ...], ...]:
    """The island's outline as rings of (lon, lat)."""
    try:
        fc = json.loads(AREAS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ()
    feat = next((f for f in fc.get("features", []) if f.get("properties", {}).get("id") == "cyprus"), None)
    if feat is None:
        return ()
    g = feat["geometry"]
    polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    return tuple(tuple((float(x), float(y)) for x, y in ring) for poly in polys for ring in poly)


def on_land(lat: float, lon: float) -> bool:
    """Inside the island's outline (even-odd over every ring)."""
    hit = False
    for ring in _rings():
        n = len(ring)
        for i in range(n):
            x1, y1 = ring[i]
            x2, y2 = ring[(i + 1) % n]
            if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
                hit = not hit
    return hit


def coast_km(lat: float, lon: float) -> float | None:
    """How far the point is from the coast, in km (None without the outline)."""
    rings = _rings()
    if not rings:
        return None
    k = math.cos(math.radians(lat)) * 111.2
    best = math.inf
    for ring in rings:
        for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
            ax, ay = (x1 - lon) * k, (y1 - lat) * 111.2
            bx, by = (x2 - lon) * k, (y2 - lat) * 111.2
            dx, dy = bx - ax, by - ay
            L = dx * dx + dy * dy
            t = 0.0 if L == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / L))
            best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return round(best, 2)


def _landish(lat: float, lon: float) -> bool:
    """On land by the outline, or by a village (the outline leaves out the Sovereign Base Areas)."""
    if on_land(lat, lon):
        return True
    v = _nearest(lat, lon, gazetteer.places())
    return bool(v and v[1] <= VILLAGE_LAND_KM)


def _ahead(lat: float, lon: float, bearing: float, km: float) -> tuple[float, float]:
    b = math.radians(bearing)
    return lat + km * math.cos(b) / 111.2, lon + km * math.sin(b) / (111.2 * math.cos(math.radians(lat)))


def facing(lat: float, lon: float, *, km: float = 3.0, bearings: int = 24) -> float | None:
    """The way a coastal point looks out to sea, degrees from north: the mean of the bearings
    whose point `km` ahead is at sea, from the island's outline. None when every way (or none)
    is sea. Good to a few tens of degrees on a straight coast; a tagged beach says its own."""
    sea = [k * 360 / bearings for k in range(bearings) if not _landish(*_ahead(lat, lon, k * 360 / bearings, km))]
    if not sea or len(sea) == bearings:
        return None
    x = sum(math.sin(math.radians(b)) for b in sea)
    y = sum(math.cos(math.radians(b)) for b in sea)
    if math.hypot(x, y) < 1e-6:
        return None
    return round(math.degrees(math.atan2(x, y)) % 360)


def inland(lat: float, lon: float, faces: float, km: tuple[float, ...] = (8.0, 12.0, 16.0)) -> tuple[float, float] | None:
    """A point on land behind the shore, the first of `km` away from the sea that is on land."""
    back = (faces + 180) % 360
    for d in km:
        p = _ahead(lat, lon, back, d)
        if _landish(*p):
            return round(p[0], 4), round(p[1], 4)
    return None


def describe(lat: float, lon: float) -> dict:
    """{"name", "phrase", "place", "kind", "at_sea", "coast_km", "coastal"}: "Troodos" at a
    named place, "Over Limassol" or "Near Kakopetria" on land, "Off Cape Greco" at sea."""
    near_named = _nearest(lat, lon, (*gazetteer.places(), *gazetteer.LANDMARKS))
    near_village = _nearest(lat, lon, gazetteer.places())
    # The outline leaves out the Sovereign Base Areas (Akrotiri, Dhekelia): a point by a village
    # is on land whatever the outline says.
    land = (on_land(lat, lon) if _rings() else True) or bool(near_village and near_village[1] <= VILLAGE_LAND_KM)
    coast = coast_km(lat, lon)
    if near_named and near_named[1] <= NAMED_KM:
        p = near_named[0]
        name, kind, place = p["name"], p["kind"], p["name"]
    elif not land:
        # At sea: after the nearest town, cape, beach or harbour.
        p = _nearest(lat, lon, (*(x for x in gazetteer.places() if x["kind"] in ("city", "town")),
                                *gazetteer.LANDMARKS))
        name, kind, place = (f"Off {p[0]['name']}", "sea", p[0]["name"]) if p else ("At sea", "sea", None)
    else:
        w = gazetteer.where(lat, lon)
        name = w["phrase"][0].upper() + w["phrase"][1:] if w else f"{lat:.3f}, {lon:.3f}"
        kind, place = "point", (w or {}).get("name")
    shore = kind in SHORE_KINDS
    return {"name": name, "place": place, "kind": kind, "at_sea": not land, "coast_km": coast, "shore": shore,
            "coastal": (not land) or shore or (coast is not None and coast <= COASTAL_KM)}


def _nearest(lat: float, lon: float, items) -> tuple[dict, float] | None:
    best = None
    for p in items:
        d = _km(lat, lon, p["lat"], p["lon"])
        if best is None or d < best[1]:
            best = (p, d)
    return best


def search(q: str, limit: int = 8) -> list[dict]:
    """Places whose name (or another name for it) starts with the query or holds it as a word:
    cities, towns, then the landmarks, then villages, each with its spot's id."""
    qn = norm(q)
    if not qn:
        return []
    rank = {"city": 0, "town": 1, "mountain": 2, "beach": 2, "cape": 2, "marina": 2, "harbour": 2,
            "peninsula": 2, "lake": 2, "village": 3}
    hits = []
    for p in (*gazetteer.LANDMARKS, *gazetteer.places()):
        names = [norm(a) for a in gazetteer.aliases(p)]
        # The place's own name before another name for it, a whole name before its start.
        scores = [s + (0.5 if i else 0) for i, n in enumerate(names)
                  for s in ((0,) if n == qn else (1,) if n.startswith(qn) else (2,) if f" {qn}" in f" {n}" else ())]
        if not scores:
            continue
        score = min(scores)
        hits.append((score, rank.get(p["kind"], 4), p["name"], p))
    hits.sort(key=lambda h: h[:3])
    out, seen = [], set()
    for _, _, _, p in hits:
        if p["name"] in seen:
            continue
        seen.add(p["name"])
        out.append({"id": fc_id(p["lat"], p["lon"]), "name": p["name"], "kind": p["kind"],
                    "kind_label": KIND_WORDS.get(p["kind"], p["kind"].capitalize()),
                    "lat": p["lat"], "lon": p["lon"]})
        if len(out) >= limit:
            break
    return out
