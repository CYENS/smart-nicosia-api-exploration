"""The spot table the page draws: its columns (hourly for the first two days at a 1 hour step,
then every third hour on the models' own UTC steps), one model's rows, the sea and the air
beside them, and a header for each day with its sun and moon.

Every value is the model's or the service's own: a model past its last hour ends the table, a
missing value stays missing (the page shows a dash), and nothing is smoothed or invented.
"""

from __future__ import annotations

import statistics
from datetime import date, datetime, timedelta, timezone

from collector.sun import is_night

from chatbot.spotcast.astro import day_sky
from chatbot.weather_forecast import TZ, wall

HOUR_MS = 3_600_000
HOURLY_FIRST_H = 48  # at the 1 hour step, hour by hour this far ahead, then every third hour
MODELS = {
    "ecmwf_ifs": {"label": "ECMWF 9 km", "name": "ECMWF IFS", "grid_km": 9, "publisher": "ECMWF",
                  "steps": "hourly to 90 hours, then every 3 hours, and every 6 hours after 144 hours", "six_from_h": 144},
    "icon_eu": {"label": "ICON-EU 6 km", "name": "DWD ICON-EU", "grid_km": 6.5, "publisher": "Deutscher Wetterdienst",
                "steps": "hourly to 78 hours, then every 3 hours to 120 hours", "six_from_h": None},
    "arpege_europe": {"label": "ARPEGE 10 km", "name": "Météo-France ARPEGE Europe", "grid_km": 10,
                      "publisher": "Météo-France", "steps": "hourly to 102 hours", "six_from_h": None},
    "gfs_seamless": {"label": "GFS 13 km", "name": "NOAA GFS", "grid_km": 13, "publisher": "NOAA",
                     "steps": "hourly to 120 hours, then every 3 hours", "six_from_h": None},
}
DEFAULT_MODEL = "ecmwf_ifs"
# The table's rows from the model: page key -> Open-Meteo column.
FORECAST_ROWS = {"wind": "wind_speed_10m", "gust": "wind_gusts_10m", "wind_dir": "wind_direction_10m",
                 "temp": "temperature_2m", "feels": "apparent_temperature", "dew": "dew_point_2m",
                 "humidity": "relative_humidity_2m", "pressure": "pressure_msl", "cloud": "cloud_cover",
                 "cloud_low": "cloud_cover_low", "cloud_mid": "cloud_cover_mid", "cloud_high": "cloud_cover_high",
                 "rain": "precipitation", "rain_chance": "precipitation_probability", "snow": "snowfall",
                 "code": "weather_code", "visibility": "visibility"}
SEA_ROWS = {"wave_h": "wave_height", "wave_dir": "wave_direction", "wave_t": "wave_period",
            "wind_wave_h": "wind_wave_height", "swell_h": "swell_wave_height", "swell_dir": "swell_wave_direction",
            "swell_t": "swell_wave_period", "sst": "sea_surface_temperature"}
AIR_ROWS = {"uv": "uv_index", "dust": "dust", "pm10": "pm10", "pm2_5": "pm2_5"}
LAPSE_C_PER_M = 0.0065  # the standard atmosphere's, as Open-Meteo's own downscaling uses
ADJUST_FROM_M = 30  # the spot this much above or below the height Open-Meteo answered for


def column_times(hourly_ms: list[int], three_ms: list[int], step: int, now_ms: int) -> list[tuple[int, int]]:
    """[(instant ms, hours it covers)]: from the column holding now, hour by hour for the first
    HOURLY_FIRST_H hours at `step` 1 (up to a 3 hour step boundary) and every third hour after;
    every third hour throughout at `step` 3."""
    out: list[tuple[int, int]] = []
    if step == 1:
        start = now_ms - now_ms % HOUR_MS
        edge = now_ms + HOURLY_FIRST_H * HOUR_MS
        edge += (-edge) % (3 * HOUR_MS)  # the next 3 hourly step
        out += [(t, 1) for t in hourly_ms if start <= t <= edge]
        out += [(t, 3) for t in three_ms if t > edge]
    else:
        first = max((t for t in three_ms if t <= now_ms), default=None)
        out += [(t, 3) for t in three_ms if first is None or t >= first]
    return out


def _round(v, digits: int = 1):
    return round(float(v), digits) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def day_label(d: date) -> str:
    return f"{d:%a} {d.day} {d:%b}"


def build(*, name: dict, lat: float, lon: float, model: str, step: int, hourly: dict, three: dict,
          sea: dict | None, air: dict | None, now: datetime, ground_m: float | None = None,
          spot_m: float | None = None) -> dict:
    """The table for one model: {"columns", "days", "rows", "ends", "notes"}. Open-Meteo gives the
    temperatures for the height of its cell's centre (it moves the model's own ground there);
    where the spot itself (`spot_m`) stands higher or lower, they are moved on the same way."""
    now_ms = int(now.timestamp() * 1000)
    cols_hourly = hourly["models"].get(model, {}).get("cols") or {}
    cols_three = three["models"].get(model, {}).get("cols") or {}
    index_h = {t: i for i, t in enumerate(hourly["t_ms"])}
    index_3 = {t: i for i, t in enumerate(three["t_ms"])}
    wind_h, wind_3 = cols_hourly.get("wind_speed_10m") or [], cols_three.get("wind_speed_10m") or []
    has_h = {t for t, i in index_h.items() if i < len(wind_h) and wind_h[i] is not None}
    has_3 = {t for t, i in index_3.items() if i < len(wind_3) and wind_3[i] is not None}
    times = column_times(sorted(has_h), sorted(has_3), step, now_ms)

    answered_m = hourly.get("elevation_m")
    shift = 0.0
    if isinstance(spot_m, (int, float)) and isinstance(answered_m, (int, float)) and abs(spot_m - answered_m) >= ADJUST_FROM_M:
        shift = -(spot_m - answered_m) * LAPSE_C_PER_M
    columns, rows = [], {k: [] for k in (*FORECAST_ROWS, *SEA_ROWS, *AIR_ROWS)}
    sea_by = (sea or {}).get("by") or {}
    air_by = (air or {}).get("by") or {}
    for t, span in times:
        w = wall(t)
        cols, i = (cols_hourly, index_h[t]) if span == 1 else (cols_three, index_3[t])
        for key, var in FORECAST_ROWS.items():
            v = (cols.get(var) or [None] * (i + 1))[i]
            if shift and v is not None and key in ("temp", "feels"):
                v += shift
            if shift and v is not None and key == "dew" and rows["temp"][-1] is not None:
                v = min(v, rows["temp"][-1])  # moved up a hill, the air can't be wetter than saturated
            rows[key].append(round(v) if key in ("wind_dir", "code", "cloud", "cloud_low", "cloud_mid", "cloud_high",
                                                 "humidity", "rain_chance", "visibility")
                             and v is not None else _round(v, 2 if key in ("rain", "snow") else 1))
        srow, arow = sea_by.get(w) or {}, air_by.get(w) or {}
        for key, var in SEA_ROWS.items():
            v = srow.get(var)
            rows[key].append(round(v) if key.endswith("_dir") and v is not None else _round(v, 2 if key.endswith("_h") else 1))
        for key, var in AIR_ROWS.items():
            rows[key].append(_round(arow.get(var), 1 if key == "uv" else 0))
        when = datetime.fromtimestamp(t / 1000, tz=timezone.utc)
        columns.append({"t": w, "ms": t, "span_h": span, "night": is_night(when, lat, lon), "day": w[:10]})

    days = []
    for d in dict.fromkeys(c["day"] for c in columns):
        day = date.fromisoformat(d)
        sst = [r["sea_surface_temperature"] for h, r in sea_by.items()  # it changes slowly: one a day
               if h.startswith(d) and r.get("sea_surface_temperature") is not None]
        days.append({"date": d, "label": day_label(day), "columns": sum(c["day"] == d for c in columns),
                     "water_c": round(statistics.fmean(sst), 1) if sst else None, **day_sky(day, lat, lon)})

    m = MODELS.get(model, {"label": model, "name": model, "grid_km": None, "steps": "", "six_from_h": None})
    data = hourly["models"].get(model) or {}
    ends = data.get("ends")
    notes = []
    short = m["label"].split(" ")[0]
    height = spot_m if isinstance(spot_m, (int, float)) else answered_m
    if isinstance(height, (int, float)) and isinstance(ground_m, (int, float)) and abs(height - ground_m) >= 50:
        notes.append(f"Temperatures are for the spot's height, {height:,.0f} m; {short}'s own ground here is "
                     f"{ground_m:,.0f} m, and its wind is for that ground.")
    if columns and ends and columns[-1]["t"] >= ends[:16] and days:
        end_t = datetime.fromisoformat(ends).replace(tzinfo=TZ)
        if end_t < now + timedelta(days=6):
            notes.append(f"{short} runs to {end_t:%a} {end_t.day} {end_t:%b} {end_t:%H:%M}; the table ends there.")
    six = m.get("six_from_h")
    if six and columns and columns[-1]["ms"] - now_ms > six * HOUR_MS:
        notes.append(f"After {six} hours {short} gives every sixth hour; Open-Meteo fills the hours between.")
    if sea:
        place = name.get("place")
        where = f" off {place}" if place and not name.get("at_sea") else " away" if name.get("at_sea") else ""
        notes.append(f"Waves are modelled {sea['km']:g} km{where}, in the open sea; bays and harbours are calmer.")
    return {"columns": columns, "days": days, "rows": rows, "ends": ends, "notes": notes, "shift": shift,
            "has": {"sea": bool(sea and any(v is not None for v in rows["wave_h"])),
                    "air": bool(air and any(v is not None for v in rows["uv"] + rows["dust"]))}}
