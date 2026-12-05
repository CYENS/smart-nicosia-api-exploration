"""The island's towns and villages, for saying where a point of the map is ("over Limassol",
"near Kakopetria", "off Paphos") without asking a geocoding service each time.

`data/cyprus_places.json` is a small static list read once from OpenStreetMap (every node tagged
place=city, town or village between 34.4 and 35.8 N, 32.0 and 34.7 E, its English name where it
has one) and committed. `uv run python -m chatbot.gazetteer build` reads it again: one Overpass
request, by hand, never per request of the app.
"""

from __future__ import annotations

import json
import math
import os
import sys
from functools import lru_cache

from chatbot.settings import ROOT

PATH = ROOT / "data" / "cyprus_places.json"
BOX = (34.4, 32.0, 35.8, 34.7)  # lat_min, lon_min, lat_max, lon_max: the island and its waters
OVERPASS = os.environ.get("OVERPASS_URL", "https://overpass-api.de/api/interpreter")
RANK = {"city": 3, "town": 2, "village": 1}
TOWN_KM = 8.0  # within this of a town or city, the point is "over" it
VILLAGE_KM = 3.0  # within this of a village (and no town nearer), "over" the village
LAND_KM = 6.0  # further than this from any place, the point is taken to be at sea


def _km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distance in km, flat earth: good to a few metres over a box the size of Cyprus."""
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot((lat2 - lat1) * 111.2, (lon2 - lon1) * 111.2 * k)


@lru_cache(maxsize=1)
def places() -> tuple[dict, ...]:
    """[{name, kind, lat, lon}], cities first."""
    try:
        rows = json.loads(PATH.read_text(encoding="utf-8"))["places"]
    except (OSError, ValueError, KeyError):
        return ()
    return tuple(sorted(rows, key=lambda p: -RANK.get(p["kind"], 0)))


def nearest(lat: float, lon: float, kinds: tuple[str, ...] | None = None) -> tuple[dict, float] | None:
    """The nearest place (of `kinds`, if given) and how far it is, in km."""
    best: tuple[dict, float] | None = None
    for p in places():
        if kinds and p["kind"] not in kinds:
            continue
        d = _km(lat, lon, p["lat"], p["lon"])
        if best is None or d < best[1]:
            best = (p, d)
    return best


def named(text: str) -> dict | None:
    """A town or village by its name, ignoring case and accents ("limassol", "Kakopetria")."""
    from chatbot.geo import norm

    q = norm(text)
    if not q:
        return None
    return next((p for p in (*places(), *LANDMARKS) if any(norm(a) == q for a in aliases(p))), None)


# Places people ask the weather of that aren't a town or village: peaks, capes, beaches,
# marinas and harbours, from OpenStreetMap and the Cyprus Tourism Organisation's beach list (by
# hand, to the nearest few hundred metres). `named` finds them; the spot forecast names a point
# at sea after the nearest of them ("off Cape Greco"), never a point on land.
LANDMARKS = (
    {"name": "Mount Olympos", "kind": "mountain", "lat": 34.9364, "lon": 32.8636,
     "aliases": ["Olympos", "Mount Olympus", "Chionistra", "Troodos summit"]},
    {"name": "Pentadaktylos", "kind": "mountain", "lat": 35.2870, "lon": 33.4500, "aliases": ["Kyrenia range"]},
    {"name": "Kykkos", "kind": "mountain", "lat": 35.0115, "lon": 32.7395, "aliases": ["Kykkos monastery"]},
    {"name": "Akamas", "kind": "peninsula", "lat": 35.0560, "lon": 32.3290, "aliases": ["Akamas peninsula"]},
    {"name": "Cape Greco", "kind": "cape", "lat": 34.9625, "lon": 34.0800, "aliases": ["Cavo Greco"]},
    {"name": "Cape Gata", "kind": "cape", "lat": 34.5660, "lon": 33.0400},
    {"name": "Cape Kiti", "kind": "cape", "lat": 34.8170, "lon": 33.6100},
    {"name": "Cape Arnaoutis", "kind": "cape", "lat": 35.1000, "lon": 32.2760},
    {"name": "Cape Kormakitis", "kind": "cape", "lat": 35.4040, "lon": 32.9210},
    {"name": "Cape Apostolos Andreas", "kind": "cape", "lat": 35.6960, "lon": 34.5870, "aliases": ["Zafer Burnu"]},
    {"name": "Lady's Mile", "kind": "beach", "lat": 34.6050, "lon": 33.0080, "aliases": ["Ladys Mile"]},
    {"name": "Mazotos Beach", "kind": "beach", "lat": 34.7865, "lon": 33.4985, "aliases": ["Mazotos beach"]},
    {"name": "Softades Beach", "kind": "beach", "lat": 34.8060, "lon": 33.5760, "aliases": ["Kiti beach", "Softades"]},
    {"name": "Mandria Beach", "kind": "beach", "lat": 34.7020, "lon": 32.5230, "aliases": ["Mandria beach"]},
    {"name": "Governor's Beach", "kind": "beach", "lat": 34.7088, "lon": 33.2612, "aliases": ["Governors Beach"]},
    {"name": "Mackenzie Beach", "kind": "beach", "lat": 34.8885, "lon": 33.6365, "aliases": ["Mackenzie"]},
    {"name": "Finikoudes", "kind": "beach", "lat": 34.9135, "lon": 33.6375},
    {"name": "Nissi Beach", "kind": "beach", "lat": 34.9897, "lon": 33.9628, "aliases": ["Nissi"]},
    {"name": "Makronissos", "kind": "beach", "lat": 34.9850, "lon": 33.9485},
    {"name": "Konnos Bay", "kind": "beach", "lat": 34.9795, "lon": 34.0750, "aliases": ["Konnos"]},
    {"name": "Fig Tree Bay", "kind": "beach", "lat": 35.0115, "lon": 34.0583},
    {"name": "Coral Bay", "kind": "beach", "lat": 34.8548, "lon": 32.3639},
    {"name": "Lara Bay", "kind": "beach", "lat": 34.9570, "lon": 32.3170, "aliases": ["Lara"]},
    {"name": "Pissouri Bay", "kind": "beach", "lat": 34.6578, "lon": 32.7036},
    {"name": "Kourion Beach", "kind": "beach", "lat": 34.6650, "lon": 32.8740, "aliases": ["Curium beach"]},
    {"name": "Aphrodite's Rock", "kind": "beach", "lat": 34.6640, "lon": 32.6270,
     "aliases": ["Petra tou Romiou", "Aphrodites Rock"]},
    {"name": "Limassol Marina", "kind": "marina", "lat": 34.6705, "lon": 33.0410},
    {"name": "Larnaca Marina", "kind": "marina", "lat": 34.9165, "lon": 33.6410},
    {"name": "Ayia Napa Marina", "kind": "marina", "lat": 34.9790, "lon": 33.9950},
    {"name": "Paphos Harbour", "kind": "harbour", "lat": 34.7540, "lon": 32.4060},
    {"name": "Latchi Harbour", "kind": "harbour", "lat": 35.0410, "lon": 32.3960, "aliases": ["Latchi", "Latsi"]},
    {"name": "Zygi Harbour", "kind": "harbour", "lat": 34.7290, "lon": 33.3400},
    {"name": "Kyrenia Harbour", "kind": "harbour", "lat": 35.3400, "lon": 33.3190},
    {"name": "Larnaca Salt Lake", "kind": "lake", "lat": 34.8920, "lon": 33.6100},
)


def aliases(p: dict) -> list[str]:
    return [p["name"], *p.get("aliases", [])]


SPORT_KM = 1.5  # this near a tagged beach, a spot is the beach's for its sport rows


@lru_cache(maxsize=1)
def sport_tags() -> dict[str, dict]:
    """The beaches tagged for kite and windsurf in `data/cyprus_places.json` ("water_sports"), by
    their landmark's name: {"sports", "faces"} (the way the beach looks out to sea, degrees)."""
    try:
        spots = json.loads(PATH.read_text(encoding="utf-8")).get("water_sports", {}).get("spots", [])
    except (OSError, ValueError, AttributeError):
        return {}
    return {s["name"]: {"sports": list(s.get("sports") or []), "faces": s.get("faces")} for s in spots if s.get("name")}


def sport_spot(lat: float, lon: float) -> dict | None:
    """The tagged beach within SPORT_KM of a point: {"name", "sports", "faces", "km"}, or None."""
    tags = sport_tags()
    best = None
    for p in LANDMARKS:
        tag = tags.get(p["name"])
        if tag is None:
            continue
        d = _km(lat, lon, p["lat"], p["lon"])
        if d <= SPORT_KM and (best is None or d < best["km"]):
            best = {"name": p["name"], **tag, "km": round(d, 2)}
    return best


def where(lat: float, lon: float) -> dict | None:
    """{"name", "kind", "phrase"} for a point of the island: "over Limassol" within TOWN_KM of a
    town, "over Kakopetria" within VILLAGE_KM of a village, "near <nearest place>" on land
    otherwise, and "off <nearest town>" at sea. None without the gazetteer."""
    town = nearest(lat, lon, ("city", "town"))
    any_ = nearest(lat, lon)
    if town is None or any_ is None:
        return None
    if town[1] <= TOWN_KM:
        p, word = town[0], "over"
    elif any_[1] <= VILLAGE_KM:
        p, word = any_[0], "over"
    elif any_[1] <= LAND_KM:
        p, word = any_[0], "near"
    else:
        p, word = town[0], "off"
    return {"name": p["name"], "kind": p["kind"], "phrase": f"{word} {p['name']}",
            "km": round(_km(lat, lon, p["lat"], p["lon"]), 1)}


# -- building the list (by hand) -----------------------------------------------------------------


def build(user_agent: str) -> int:
    import urllib.parse

    from chatbot.web import request

    lat0, lon0, lat1, lon1 = BOX
    q = (f'[out:json][timeout:90];node["place"~"^(city|town|village)$"]'
         f'({lat0},{lon0},{lat1},{lon1});out;')
    raw = json.loads(request(OVERPASS, user_agent=user_agent, data=urllib.parse.urlencode({"data": q}).encode(), timeout=120))
    out = []
    for el in raw.get("elements", []):
        t = el.get("tags", {})
        name = t.get("name:en") or t.get("int_name") or t.get("name")
        if not name:
            continue
        out.append({"name": name, "kind": t["place"], "lat": round(el["lat"], 5),
                    "lon": round(el["lon"], 5)})
    out.sort(key=lambda p: (-RANK[p["kind"]], p["name"]))
    try:  # the water sports tags are kept by hand: a rebuild keeps them
        sports = json.loads(PATH.read_text(encoding="utf-8")).get("water_sports")
    except (OSError, ValueError):
        sports = None
    body = {"source": "OpenStreetMap contributors, ODbL 1.0: nodes tagged place=city, town or village",
            "box": BOX, "places": out}
    if sports:
        body["water_sports"] = sports
    PATH.write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return len(out)


if __name__ == "__main__":
    if sys.argv[1:] == ["build"]:
        from chatbot.settings import Settings

        print(build(Settings().user_agent), "places written to", PATH)
    else:
        print("usage: python -m chatbot.gazetteer build")
