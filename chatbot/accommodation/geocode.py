"""Destination resolution for accommodation search: Nicosia-first, worldwide-capable.

Keeps `Places.geocode()` strictly Nicosia-bounded while letting accommodation search resolve
Nicosia landmarks/neighbourhoods first and fall back to global Photon/Nominatim for any
destination worldwide (e.g. Limassol, Athens, Paris, Tokyo).
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any

from chatbot.geo import Places, in_bbox, norm
from chatbot.settings import CACHE_DIR, NICOSIA_CENTER, Settings
from chatbot.tool_error import ToolError
from chatbot.tools.base import ME
from chatbot.web import Throttle, WebError, get_json

log = logging.getLogger(__name__)

NICOSIA_NAMES = {norm(w) for w in ("nicosia", "lefkosia", "lefkoşa", "lefkosa", "λευκωσία",
                                   "λευκωσια", "nicosia, cyprus", "lefkosia, cyprus", "nicosia centre",
                                   "nicosia center", "central nicosia", "old town nicosia")}
BROAD_HINTS = ("cyprus", "greece", "italy", "france", "spain", "uk", "england", "germany",
               "japan", "usa", "turkey", "london", "paris", "athens", "limassol", "larnaca",
               "paphos", "pafos", "ayia napa", "protaras", "troodos", "rome", "berlin", "tokyo",
               "new york", "dubai", "barcelona", "amsterdam", "thessaloniki", "rhodes", "crete")
GEO_CACHE_TTL_S = 30 * 86400
GEO_CACHE_MAX = 400
_NOMINATIM_THROTTLE = Throttle(1.05)


class GlobalGeocoder:
    """Worldwide geocoder with disk cache (Photon first, Nominatim fallback)."""

    def __init__(self, settings: Settings, cache_path: Path | None = None) -> None:
        self.s = settings
        self.path = cache_path or CACHE_DIR / "accommodation_geo.json"
        self._lock = threading.Lock()
        self._cache: dict[str, dict[str, Any]] = {}
        self._load()

    def _load(self) -> None:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                self._cache = data.get("entries", {})
        except (OSError, ValueError, TypeError):
            pass

    def _save(self) -> None:
        items = sorted(self._cache.items(), key=lambda kv: kv[1].get("at", 0.0), reverse=True)[:GEO_CACHE_MAX]
        self._cache = dict(items)
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"entries": self._cache}, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.path)
        except OSError as e:
            log.debug("could not save accommodation geo cache: %s", e)

    def lookup(self, query: str) -> dict[str, Any] | None:
        key = norm(query)
        if not key:
            return None
        with self._lock:
            cached = self._cache.get(key)
            if cached and time.time() - cached.get("at", 0.0) < GEO_CACHE_TTL_S:
                return dict(cached["value"]) if cached.get("value") else None

        hit = self._photon(query) or self._nominatim(query)
        if hit is not None:
            with self._lock:
                self._cache[key] = {"at": time.time(), "value": hit}
                self._save()
        return hit

    def _photon(self, query: str) -> dict[str, Any] | None:
        try:
            data = get_json(
                f"{self.s.photon_url}/api/",
                user_agent=self.s.user_agent,
                params={"q": query, "limit": 3, "lang": "en"},
                timeout=15.0,
            )
        except WebError as e:
            log.debug("global photon failed for %r: %s", query, e)
            return None
        features = data.get("features") or []
        if not features:
            return None
        f = features[0]
        coords = (f.get("geometry") or {}).get("coordinates") or []
        if len(coords) < 2:
            return None
        lon, lat = float(coords[0]), float(coords[1])
        pr = f.get("properties") or {}
        parts = [pr.get(k) for k in ("name", "city", "state", "country") if pr.get(k)]
        label = ", ".join(dict.fromkeys(str(p) for p in parts)) or query
        cc = str(pr.get("countrycode") or "").upper() or None
        return {
            "name": label,
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "country": cc,
            "in_nicosia": in_bbox(lat, lon),
            "source": "photon",
        }

    def _nominatim(self, query: str) -> dict[str, Any] | None:
        _NOMINATIM_THROTTLE.wait()
        try:
            data = get_json(
                f"{self.s.nominatim_url}/search",
                user_agent=self.s.user_agent,
                params={"q": query, "format": "jsonv2", "limit": 1, "addressdetails": 1, "accept-language": "en"},
                timeout=15.0,
            )
        except WebError as e:
            log.debug("global nominatim failed for %r: %s", query, e)
            return None
        if not isinstance(data, list) or not data:
            return None
        d = data[0]
        lat, lon = float(d["lat"]), float(d["lon"])
        addr = d.get("address") or {}
        cc = str(addr.get("country_code") or "").upper() or None
        short = ", ".join(
            dict.fromkeys(
                str(x)
                for x in (
                    d.get("name") or addr.get("city") or addr.get("town") or addr.get("village"),
                    addr.get("country"),
                )
                if x
            )
        )
        return {
            "name": short or str(d.get("display_name") or query).split(",")[0],
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "country": cc,
            "in_nicosia": in_bbox(lat, lon),
            "source": "nominatim",
        }


def _nicosia_default() -> dict[str, Any]:
    return {
        "name": "Nicosia, Cyprus",
        "lat": NICOSIA_CENTER[0],
        "lon": NICOSIA_CENTER[1],
        "country": "CY",
        "in_nicosia": True,
        "source": "nicosia_default",
    }


def _looks_external(text: str) -> bool:
    low = norm(text)
    if "," in text:
        # e.g. "Shibuya, Tokyo" or "Limassol, Cyprus" unless it explicitly says Nicosia/Lefkosia
        return not any(n in low for n in ("nicosia", "lefkosia", "strovolos", "engomi", "egkomi",
                                          "aglantzia", "lakatamia", "latsia", "cyprus"))
    words = set(re.split(r"[^a-z0-9]+", low))
    return any(h in low or h in words for h in BROAD_HINTS)


def resolve_destination(
    location: str | None,
    *,
    places: Places | None,
    user_location: dict[str, Any] | None,
    geocoder: GlobalGeocoder,
    web_places: Any = None,
    lat: float | None = None,
    lon: float | None = None,
) -> dict[str, Any]:
    """Resolve a destination string or coordinates to {name, lat, lon, country, in_nicosia, source}."""
    if lat is not None and lon is not None:
        return {
            "name": location or f"{lat:.4f}, {lon:.4f}",
            "lat": float(lat),
            "lon": float(lon),
            "country": "CY" if in_bbox(lat, lon) else None,
            "in_nicosia": in_bbox(lat, lon),
            "source": "coordinates",
        }

    raw = (location or "").strip()
    if not raw or norm(raw) in NICOSIA_NAMES:
        return _nicosia_default()

    if norm(raw) in ME:
        if not user_location:
            from chatbot.tools.base import LocationNotShared
            raise LocationNotShared("your location isn't shared yet")
        ulat, ulon = float(user_location["lat"]), float(user_location["lon"])
        return {
            "name": "your location",
            "lat": ulat,
            "lon": ulon,
            "country": "CY" if in_bbox(ulat, ulon) else None,
            "in_nicosia": in_bbox(ulat, ulon),
            "source": "user_location",
        }

    if web_places is not None:
        web = web_places.named(raw)
        if web:
            return {
                "name": web["name"],
                "lat": float(web["lat"]),
                "lon": float(web["lon"]),
                "country": "CY",
                "in_nicosia": in_bbox(float(web["lat"]), float(web["lon"])),
                "source": "web_places",
            }

    # Exact Nicosia landmark/place match first (handles e.g. "Paphos Gate", "Famagusta Gate").
    if places is not None and places.ready:
        exact = places.named(raw)
        if exact:
            p = exact[0]
            return {
                "name": f"{p.get('name') or raw}, Nicosia",
                "lat": float(p["lat"]),
                "lon": float(p["lon"]),
                "country": "CY",
                "in_nicosia": True,
                "source": "osm_nicosia",
            }

    # Try Nicosia local indexes/streets unless the query clearly names another city/country.
    if places is not None and not _looks_external(raw):
        ov = getattr(places, "overture", None)
        if ov is not None and ov.ready:
            same = ov.named(raw)
            if same:
                p = same[0]
                return {
                    "name": f"{p.get('name') or raw}, Nicosia",
                    "lat": float(p["lat"]),
                    "lon": float(p["lon"]),
                    "country": "CY",
                    "in_nicosia": True,
                    "source": "overture_nicosia",
                }
        # Also try Nicosia-bounded geocoding for local streets/squares/areas (e.g. "Ledras", "Engomi")
        local_hits = places.geocode(raw, limit=1)
        if local_hits:
            h = local_hits[0]
            return {
                "name": h.get("name") or raw,
                "lat": float(h["lat"]),
                "lon": float(h["lon"]),
                "country": "CY",
                "in_nicosia": in_bbox(float(h["lat"]), float(h["lon"])),
                "source": "nicosia_geocode",
            }

    # Global geocoding for anywhere in the world
    hit = geocoder.lookup(raw)
    if hit is not None:
        return hit

    raise ToolError(f"could not locate destination {raw!r}; try a city or landmark name like 'Nicosia', 'Limassol' or 'Athens'")
