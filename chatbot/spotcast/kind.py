"""The spot forecast as one of the twin's entities: kind `forecast`, ids such as
fc-34.93500-32.86300 (latitude, longitude, five decimals) anywhere in the box around Cyprus and
its sea. The record names the spot and says the weather now and the next day in brief, for the
inspector's header and the assistant (get_entity); the page's own sections read the whole table
from /api/forecast/spot.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from chatbot import entities as E
from chatbot.spotcast import places as P
from chatbot.spotcast.table import DEFAULT_MODEL, MODELS
from chatbot.weather_forecast import TZ

log = logging.getLogger(__name__)
E.KIND_LABELS["forecast"] = "Spot forecast"
TTL_S = 300
COLOR = "#8fb8e8"
COMPASS = ("north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west")


def compass(deg: float) -> str:
    return COMPASS[int(((deg % 360) + 22.5) // 45) % 8]


def _sc(ents):
    from chatbot.spotcast import shared

    return shared(ents)


def _now_column(fc: dict) -> int | None:
    cols = fc["columns"]
    return 0 if cols else None


def build_forecast(ents, eid: str, near) -> dict | None:
    where = P.parse(eid)
    if where is None:
        return None
    lat, lon = where
    sc = _sc(ents)
    name = P.describe(lat, lon)
    fc, error = None, None
    try:
        fc = sc.forecast(lat, lon, DEFAULT_MODEL, 3)
    except Exception as e:  # noqa: BLE001 - the spot stands without its forecast, saying so
        error = str(e)
        log.info("forecast entity %s: %s", eid, e)
    station = (fc or {}).get("station") or sc.nearest_station(lat, lon)
    i = _now_column(fc) if fc else None
    if fc and i is not None:
        r = fc["rows"]
        bits = [f"{r['temp'][i]:g} °C" if r["temp"][i] is not None else None,
                f"wind {r['wind'][i]:g} m/s from the {compass(r['wind_dir'][i])}"
                if r["wind"][i] is not None and r["wind_dir"][i] is not None else None,
                f"gusts {r['gust'][i]:g}" if r["gust"][i] is not None else None]
        label = ", ".join(b for b in bits if b) or "Forecast"
        state = {"value": "forecast", "label": label[0].upper() + label[1:], "color": COLOR, "tone": "muted",
                 "stale": False, "reason": f"{MODELS[DEFAULT_MODEL]['label']}, for {fc['columns'][i]['t'][11:16]}",
                 "local": None, "as_of": None, "age_s": None}  # a forecast, not a report: no "last report" age
    else:
        state = {"value": "unknown", "label": "Forecast unavailable" if error else "No forecast yet", "color": COLOR,
                 "tone": "muted", "stale": True, "reason": error, "local": None, "as_of": None, "age_s": None}
    height = (fc or {}).get("height_m")
    attributes = [
        E.attr("Height", f"{height:,.0f} m above the sea" if isinstance(height, (int, float)) and height > 2 else
               "At sea level" if height is not None else None),
        E.attr(f"Ground in {MODELS[DEFAULT_MODEL]['label']}", f"{fc['model']['ground_m']:,.0f} m"
               if fc and fc["model"].get("ground_m") is not None else None),
        E.attr("The sea", "At sea" if name["at_sea"] else f"{name['coast_km']:.1f} km to the coast"
               if name.get("coast_km") is not None else None),
        E.attr("Waves", f"Modelled {fc['sea']['km']:g} km away, in the open sea" if fc and fc.get("sea") else None),
    ]
    relations = []
    if station:
        relations.append({"relation": "nearest", "label": "Nearest weather station", "id": station["id"],
                          "kind": "weather_station", "name": station["name"], "lon": station["lon"],
                          "lat": station["lat"], "distance_m": round(station["km"] * 1000),
                          "detail": (f"No reports since {station['reported'][11:16]}" if station.get("stopped")
                                     and station.get("reported") else
                                     f"reported {station['age_min']} minutes ago" if station.get("age_min") is not None
                                     else None)})
    sources = [{"source": "open_meteo", "name": "Open-Meteo forecast",
                "detail": "ECMWF IFS 9 km, DWD ICON-EU, Météo-France ARPEGE and NOAA GFS; CC BY 4.0",
                "url": "https://open-meteo.com/en/docs", "as_of": (fc or {}).get("fetched_at")}]
    if fc and fc.get("sea"):
        sources.append({"source": "open_meteo_marine", "name": "Open-Meteo marine forecast",
                        "detail": "waves, swell and the sea's temperature", "url": "https://open-meteo.com/en/docs/marine-weather-api"})
    if fc and fc.get("air"):
        sources.append({"source": "open_meteo_air", "name": "Open-Meteo air quality (CAMS)",
                        "detail": "PM2.5, PM10, dust and the UV index", "url": "https://open-meteo.com/en/docs/air-quality-api"})
    sources.append({"source": "cyprus_places", "name": "OpenStreetMap places",
                    "detail": "the towns, villages and landmarks the spot is named after; ODbL",
                    "url": "https://www.openstreetmap.org/copyright"})
    entity = E.new_entity(
        P.fc_id(lat, lon), "forecast", name["name"],
        subtitle="The forecast here: wind, air, sky and sea" if name["coastal"] else "The forecast here: wind, air and sky",
        geometry=E.point_geom(lon, lat), center=[lon, lat], state=state, readings=[], attributes=attributes,
        relations=relations, sources=sources, as_of=(fc or {}).get("fetched_at"), has_series=False)
    entity["spot"] = {"at_sea": name["at_sea"], "coastal": name["coastal"], "place": name.get("place"),
                      "station": station}
    entity["_for_model"] = {"forecast": _for_model(fc) if fc else {"error": error}}
    entity["_source_ids"] = [s["source"] for s in sources]
    return entity


def _for_model(fc: dict) -> dict:
    """The next day every third hour and the week in brief, numbers only from the table."""
    r, cols = fc["rows"], fc["columns"]
    nxt = [{"time": c["t"], "temp_c": r["temp"][i], "wind_ms": r["wind"][i], "gust_ms": r["gust"][i],
            "wind_from": compass(r["wind_dir"][i]) if r["wind_dir"][i] is not None else None,
            "rain_mm": r["rain"][i], "cloud_pct": r["cloud"][i]}
           for i, c in enumerate(cols[:9])]
    days = []
    for d in fc["days"]:
        idx = [i for i, c in enumerate(cols) if c["day"] == d["date"]]
        temps = [r["temp"][i] for i in idx if r["temp"][i] is not None]
        gusts = [r["gust"][i] for i in idx if r["gust"][i] is not None]
        rain = [r["rain"][i] for i in idx if r["rain"][i] is not None]
        days.append({"date": d["date"], "min_c": min(temps, default=None), "max_c": max(temps, default=None),
                     "max_gust_ms": max(gusts, default=None), "rain_mm": round(sum(rain), 1) if rain else None,
                     "sunrise": d["sunrise"], "sunset": d["sunset"], "moon": d["moon"]["name"],
                     "water_c": d.get("water_c")})
    return {"model": fc["model"]["label"], "height_m": fc.get("height_m"), "model_ground_m": fc["model"].get("ground_m"),
            "next_hours": nxt, "days": days, "notes": fc.get("notes"), "nearest_station": fc.get("station")}


def forecast_series(ents, entity: dict, end: datetime | None = None) -> dict | None:
    """The wind over the next 24 hours, hour by hour, in ECMWF 9 km."""
    where = P.parse(entity["id"])
    if where is None:
        return None
    try:
        fc = _sc(ents).forecast(where[0], where[1], DEFAULT_MODEL, 1)
    except Exception:  # noqa: BLE001
        return None
    cols, wind = fc["columns"], fc["rows"]["wind"]
    start = datetime.fromisoformat(fc["now"])
    pts = [{"t": c["t"], "v": wind[i]} for i, c in enumerate(cols)
           if c["span_h"] == 1 and datetime.fromisoformat(c["t"]) <= start + timedelta(hours=24)]
    vals = [p["v"] for p in pts if p["v"] is not None]
    if len(vals) < 2:
        return None
    return {"metric": "wind_ms", "label": "Forecast wind at 10 m", "unit": "m/s", "draw": "line", "step_min": 60,
            "points": pts, "from": pts[0]["t"], "to": pts[-1]["t"], "summary": E.summary(vals), "source": "forecast"}


def clock_label(at: datetime, now: datetime) -> str:
    """A moment as the city clock writes it ("Sat 5 Dec, 15:00"), the year only when it isn't
    this one (lib/clock.ts, fmtMoment)."""
    t, n = at.astimezone(TZ), now.astimezone(TZ)
    year = f" {t.year}" if t.year != n.year else ""
    return f"{t:%a} {t.day} {t:%b}{year}, {t:%H:%M}"


def forecast_at(ents, entity: dict, at: datetime) -> dict:
    """The spot at a moment of the city clock: the same forecast, saying where the moment falls."""
    e = dict(entity)
    now = _sc(ents).now()
    if at < now - timedelta(minutes=30):
        note = "This is the forecast from now on; the clock is behind it."
    elif at > now + timedelta(days=7):
        note = "That is past the end of this forecast."
    else:
        note = "The table marks it with an outline."
    e["moment"] = {"at": at.isoformat(timespec="minutes"), "label": clock_label(at, now), "known": True,
                   "applies": True, "note": note}
    return e


E.register_kind(E.Kind("forecast", lambda i: i.lower().startswith("fc-"), build_forecast, ttl_s=TTL_S), first=True)
E.register_series("forecast", forecast_series)
E.register_at("forecast", forecast_at)
