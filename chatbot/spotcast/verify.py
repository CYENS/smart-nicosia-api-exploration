"""A station's measured wind and temperature beside what a model forecast for them.

Measured: the Department of Meteorology's 10 minute readings the twin already holds (its memory's
`station_readings`, and the newest here); the file has no gusts, so the marks above the wind are
the highest 10 minute wind of each hour, and said so. Forecast: Open-Meteo's Previous Runs API at
the station, one request for the day behind and two ahead: for the hours already measured, the
value the model gave a day before them (`_previous_day1`), so the forecast one read yesterday is
what is judged; ahead, the latest run. The verdict is one line from the last six hours, with the
numbers worked out here.
"""

from __future__ import annotations

import statistics
from datetime import datetime, timedelta, timezone

from chatbot.spotcast.cache import Cached
from chatbot.weather_forecast import TZ, CallBudget, SPOT_BUDGET, instants, open_meteo_point, wall

PREVIOUS_RUNS_URL = "https://previous-runs-api.open-meteo.com/v1/forecast"
FORECAST = ("wind_speed_10m", "wind_gusts_10m", "wind_direction_10m", "temperature_2m")
HOURLY = (*FORECAST, *(f"{v}_previous_day1" for v in FORECAST))
HOUR_MS = 3_600_000
BEHIND_H = 24
AHEAD_H = 36
VERDICT_H = 6
STOPPED_MIN = 60  # a station silent this long has stopped reporting
LATE_TTL_S = 3600  # a window reaching now: the latest run changes
PAST_TTL_S = 24 * 3600  # a window wholly in the past: what was forecast doesn't


def _ms(t: datetime) -> int:
    return int(t.timestamp() * 1000)


def previous_runs(settings, fetch, cache: Cached, station, model: str, end: datetime,
                  budget: CallBudget | None = None, now: datetime | None = None) -> tuple[dict, bool, float | None]:
    """({wall hour: {variable: value}}, cached, the station's height from the terrain model)."""
    live = end >= (now or datetime.now(timezone.utc)) - timedelta(hours=2)
    first = (end - timedelta(hours=BEHIND_H)).astimezone(TZ).date()
    last = (end + timedelta(hours=AHEAD_H)).astimezone(TZ).date()
    key = f"prev_{station.code}_{model}_{'live' if live else first.isoformat()}"

    def read():
        params = ({"past_days": 1} if live else {"start_date": first.isoformat(), "end_date": last.isoformat()})
        raw = open_meteo_point(PREVIOUS_RUNS_URL, settings, fetch, station.lat, station.lon, models=(model,),
                               hourly=HOURLY, days=(last - first).days + 1 if not live else 2,
                               budget=budget or SPOT_BUDGET, wind_speed_unit="ms", timeformat="unixtime", **params)
        h = raw.get("hourly") or {}
        by = {}
        for i, t in enumerate(instants(raw)):
            by[wall(t)] = {v: (h.get(v) or h.get(f"{v}_{model}") or [None] * (i + 1))[i] for v in HOURLY}
        return {"by": by, "elevation_m": raw.get("elevation")}

    value, cached = cache.get(key, read, LATE_TTL_S if live else PAST_TTL_S)
    return value["by"], cached, value.get("elevation_m")


def measured_hours(measured, sid: str, start: datetime, end: datetime) -> tuple[list[dict], list[dict]]:
    """(10 minute readings [{t, wind, dir, temp}], hours [{t, wind, peak, temp, n}]); an hour is
    the hour up to its time, as the model's values are."""
    rows = measured.stored([sid], ["wind_ms", "wind_from_deg", "temperature_c"], start - timedelta(hours=1), end)
    ten: dict[int, dict] = {}
    for _, key, ts, v in rows:
        ten.setdefault(ts, {})[key] = v
    readings = [{"t": wall(ts), "ms": ts, "wind": r.get("wind_ms"), "dir": r.get("wind_from_deg"),
                 "temp": r.get("temperature_c")} for ts, r in sorted(ten.items()) if ts >= _ms(start)]
    hours = []
    t = _ms(start) - _ms(start) % HOUR_MS + HOUR_MS
    while t <= _ms(end):
        inside = [r for ts, r in ten.items() if t - HOUR_MS < ts <= t]
        wind = [r["wind_ms"] for r in inside if r.get("wind_ms") is not None]
        temp = [r["temperature_c"] for r in inside if r.get("temperature_c") is not None]
        hours.append({"t": wall(t), "ms": t, "wind": round(statistics.fmean(wind), 1) if wind else None,
                      "peak": round(max(wind), 1) if wind else None,
                      "temp": round(statistics.fmean(temp), 1) if temp else None, "n": len(inside)})
        t += HOUR_MS
    return readings, hours


def verdict(pairs: list[tuple[float, float]], temps: list[tuple[float, float]], station: str) -> dict:
    """One line on how the forecast does over the last six hours: (forecast, measured) pairs."""
    if len(pairs) < 3:
        return {"text": f"Too few hours measured at {station} in the last six to say how the forecast is doing.",
                "bias_ms": None, "hours": len(pairs)}
    bias = statistics.fmean(f - m for f, m in pairs)
    size = f"{abs(bias):.0f}" if abs(bias) >= 2 else f"{abs(bias):.1f}"
    if abs(bias) < 1:
        text = f"The forecast is close today: within {max(abs(bias), 0.1):.1f} m/s of the wind measured at {station}"
    else:
        text = f"The forecast is running {size} m/s {'high' if bias > 0 else 'low'} today against {station}"
    tbias = statistics.fmean(f - m for f, m in temps) if len(temps) >= 3 else None
    if tbias is not None and abs(tbias) >= 1.5:
        text += f", and {abs(tbias):.0f} °C too {'warm' if tbias > 0 else 'cold'}"
    return {"text": text + " over the last six hours.", "bias_ms": round(bias, 1),
            "temp_bias_c": round(tbias, 1) if tbias is not None else None, "hours": len(pairs)}


def build(measured, station, prev: dict, model_label: str, now: datetime, end: datetime) -> dict:
    """The chart's rows and the verdict, for a station up to `end` (the clock's moment or now)."""
    start = end - timedelta(hours=BEHIND_H)
    readings, hours = measured_hours(measured, station.id, start, end)
    end_ms = _ms(end)
    forecast = []
    for w, r in sorted(prev.items()):
        ms = int(datetime.fromisoformat(w).replace(tzinfo=TZ).timestamp() * 1000)
        if ms < _ms(start) or ms > end_ms + AHEAD_H * HOUR_MS:
            continue
        past = ms <= end_ms
        suffix = "_previous_day1" if past else ""
        forecast.append({"t": w, "ms": ms, "past": past, "wind": r.get(f"wind_speed_10m{suffix}"),
                         "gust": r.get(f"wind_gusts_10m{suffix}"), "dir": r.get(f"wind_direction_10m{suffix}"),
                         "temp": r.get(f"temperature_2m{suffix}")})
    by_fc = {f["ms"]: f for f in forecast}
    recent = [h for h in hours if h["ms"] > end_ms - VERDICT_H * HOUR_MS]
    pairs = [(by_fc[h["ms"]]["wind"], h["wind"]) for h in recent
             if h["wind"] is not None and by_fc.get(h["ms"], {}).get("wind") is not None]
    temps = [(by_fc[h["ms"]]["temp"], h["temp"]) for h in recent
             if h["temp"] is not None and by_fc.get(h["ms"], {}).get("temp") is not None]
    newest = measured.newest_of(station.id)
    stopped = None
    if newest is None or end_ms - newest > STOPPED_MIN * 60_000:
        stopped = {"since": wall(newest) if newest else None,
                   "text": (f"No reports since {_when(newest, now)}" if newest else "No reports held from this station yet")}
    return {"readings": readings, "hours": hours, "forecast": forecast, "model_label": model_label,
            "from": wall(_ms(start)), "to": wall(end_ms + AHEAD_H * HOUR_MS), "now": wall(_ms(now)),
            "end": wall(end_ms), "newest": wall(newest) if newest else None, "stopped": stopped,
            "verdict": verdict(pairs, temps, station.name)}


def _when(ms: int, now: datetime) -> str:
    t = datetime.fromtimestamp(ms / 1000, tz=timezone.utc).astimezone(TZ)
    return f"{t:%H:%M}" if t.date() == now.astimezone(TZ).date() else f"{t:%a} {t.day} {t:%b} {t:%H:%M}"
