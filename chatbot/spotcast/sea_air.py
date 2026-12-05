"""The sea and the air at a spot, each one Open-Meteo request per 0.05 degree cell, cached an
hour under the spot forecast's one hourly cap.

- The sea: Open-Meteo's marine API with `cell_selection=sea`, its default. Asked for the nearest
  model cell (`nearest`), most of the coast gets nothing back, since the wave models' cells next
  to land are land; `sea` moves to the nearest sea cell, which can be well offshore (7 km off
  Larnaca, 13 km off Kyrenia), so the table says how far.
- The air: Open-Meteo's air quality API in its default `auto` domains: CAMS Europe (0.1 degree,
  four days) where it has the variable, CAMS global (0.4 degree, five days) for the UV index.
"""

from __future__ import annotations

import math

from chatbot.settings import Settings
from chatbot.spotcast.cache import Cached
from chatbot.weather_forecast import SPOT_BUDGET, SPOT_DAYS, CallBudget, instants, open_meteo_point, spot_cell, wall

MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"
MARINE_HOURLY = ("wave_height", "wave_direction", "wave_period", "wind_wave_height", "wind_wave_direction",
                 "wind_wave_period", "swell_wave_height", "swell_wave_direction", "swell_wave_period",
                 "sea_surface_temperature", "sea_level_height_msl")  # the last: the tide and the air's push, ahead
AIR_HOURLY = ("pm2_5", "pm10", "dust", "uv_index")
AIR_DAYS = 5


def rows(raw: dict) -> dict[str, dict]:
    """Open-Meteo's hourly columns as {Nicosia wall hour: {variable: value}}."""
    hourly = raw.get("hourly") or {}
    keys = [k for k in hourly if k != "time"]
    return {wall(t): {k: hourly[k][i] for k in keys} for i, t in enumerate(instants(raw))}


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot((lat2 - lat1) * 111.2, (lon2 - lon1) * 111.2 * k)


def sea(settings: Settings, fetch, cache: Cached, lat: float, lon: float,
        budget: CallBudget | None = None) -> tuple[dict | None, bool]:
    """({"grid": [lat, lon] of the sea cell, "km": from the spot, "by": {hour: row}}, cached);
    None when the marine models have nothing near."""
    cell, clat, clon = spot_cell(lat, lon)

    def read():
        raw = open_meteo_point(MARINE_URL, settings, fetch, clat, clon, hourly=MARINE_HOURLY, days=SPOT_DAYS,
                               budget=budget or SPOT_BUDGET, cell_selection="sea", timeformat="unixtime")
        by = rows(raw)
        if not any(r.get("wave_height") is not None for r in by.values()):
            return {"grid": None, "by": {}}
        return {"grid": [raw.get("latitude"), raw.get("longitude")], "by": by}

    value, cached = cache.get(f"sea_{cell}", read)
    if not value or not value.get("grid"):
        return None, cached
    g = value["grid"]
    return {**value, "km": round(km(lat, lon, g[0], g[1]), 1)}, cached


def air(settings: Settings, fetch, cache: Cached, lat: float, lon: float,
        budget: CallBudget | None = None) -> tuple[dict | None, bool]:
    """({"grid": [lat, lon], "by": {hour: row}}, cached) of PM2.5, PM10, dust and the UV index."""
    cell, clat, clon = spot_cell(lat, lon)

    def read():
        raw = open_meteo_point(settings.air_quality_url, settings, fetch, clat, clon, hourly=AIR_HOURLY,
                               days=AIR_DAYS, budget=budget or SPOT_BUDGET, timeformat="unixtime")
        return {"grid": [raw.get("latitude"), raw.get("longitude")], "by": rows(raw)}

    value, cached = cache.get(f"air_{cell}", read)
    return value, cached
