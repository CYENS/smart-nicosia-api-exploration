"""The spot forecast: the weather ahead for any place or point of Cyprus and its sea, in the
manner of windy.app's spot table, and the nearest station's measurements beside what was
forecast for them. See docs/spot-forecast.md.

One spot costs Open-Meteo four requests the first time its 0.05 degree cell is opened (the
forecast from four models in one, the sea at a coastal spot, the air, and the model's ground
height for the model on show) and none for an hour after, on disk as well as in memory, all
under one hourly cap (`SPOT_BUDGET`). A station's measured against forecast is one more request,
an hour.

`shared()` is the process's one `Spotcast`: the routes, the `forecast` entity kind and later the
chat tools read through it, so they share its caches.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from chatbot import gazetteer
from chatbot.spotcast import compare, sport, tides
from chatbot.spotcast import places as P
from chatbot.spotcast import sea_air, table, verify
from chatbot.spotcast.cache import Cached
from chatbot.weather_forecast import (
    SPOT_BUDGET, SPOT_DAYS, SPOT_DIR, SPOT_HOURLY, SPOT_MODELS, SPOT_TTL_S, CallBudget, ForecastBusy, WeatherForecastService,
    call_weight, instants, open_meteo_point, spot_cell, wall,
)
from chatbot.web import WebError, get_json

log = logging.getLogger(__name__)
GROUND_TTL_S = 30 * 24 * 3600  # a model's ground doesn't move
INLAND_HEIGHT_M = 400  # higher than this, no sea rows whatever the coast's distance
SOURCES = ("open_meteo", "open_meteo_marine", "open_meteo_air", "terrain_tiles", "cyprus_places")
COMPARED = ("wind", "gust", "dir", "temp", "rain")  # what the page's compare blocks show of each model


class SpotError(Exception):
    """A spot the page can't have, with what to say and the HTTP status."""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


class Spotcast:
    def __init__(self, settings, weather: WeatherForecastService, measured=None, *, fetch=get_json,
                 height: Callable[[float, float], float | None] | None = None,
                 cache_dir: Path | None = SPOT_DIR, budget: CallBudget = SPOT_BUDGET,
                 now: Callable[[], datetime] | None = None):
        self.s = settings
        self.weather = weather
        self.measured = measured
        self._fetch = fetch
        self._height = height
        self.cache_dir = cache_dir
        self.budget = budget
        self._now = now or (lambda: datetime.now(timezone.utc))
        self.cache = Cached(SPOT_TTL_S, cache_dir)

    def now(self) -> datetime:
        return self._now()

    # -- the table -------------------------------------------------------------------------------

    def forecast(self, lat: float, lon: float, model: str = table.DEFAULT_MODEL, step: int = 3,
                 sport_rows: bool | None = None) -> dict:
        """The spot table at a point for one model and step, with its place, heights, sea, air,
        nearest station and notes; the four models on its columns and each day's agreement; the
        kite and sea breeze rows' inputs at a coastal spot (`sport_rows`: None for the beaches
        tagged for them, True for any coastal spot); the tide near a gauge. Raises SpotError."""
        if not P.inside(lat, lon):
            raise SpotError("That point is outside the forecast's box around Cyprus and its sea.", 400)
        if model not in SPOT_MODELS:
            raise SpotError(f"There is no model called {model}; choose one of {', '.join(SPOT_MODELS)}.", 400)
        if step not in (1, 3):
            raise SpotError("The step is 1 or 3 hours.", 400)
        name = P.describe(lat, lon)
        edge = name["at_sea"] or name["shore"]
        spent: list[tuple[str, float]] = []
        try:
            hourly = self.weather.spot(lat, lon, SPOT_MODELS, 1, sea=edge, budget=self.budget, cache_dir=self.cache_dir)
            three = self.weather.spot(lat, lon, SPOT_MODELS, 3, sea=edge, budget=self.budget, cache_dir=self.cache_dir)
        except ForecastBusy as e:
            raise SpotError(f"{e}.", 429) from None
        except WebError:
            label = table.MODELS[model]["label"]
            raise SpotError(f"The forecast could not be loaded from {label}. Try another model or try again.") from None
        if not hourly.get("cached"):
            spent.append(("forecast", call_weight(SPOT_DAYS, len(SPOT_HOURLY), len(SPOT_MODELS))))
        own_height = self._own_height(lat, lon)
        coastal = name["coastal"] and (own_height is None or own_height < INLAND_HEIGHT_M)
        with ThreadPoolExecutor(3, thread_name_prefix="spot") as pool:
            f_sea = pool.submit(self._sea, lat, lon) if coastal else None
            f_air = pool.submit(self._air, lat, lon)
            f_ground = pool.submit(self._ground, lat, lon, model, edge)
            sea, sea_note = f_sea.result() if f_sea else (None, None)
            air, air_note = f_air.result()
            ground, ground_cached = f_ground.result()
        if sea and not sea.pop("_cached"):
            spent.append(("sea", call_weight(SPOT_DAYS, len(sea_air.MARINE_HOURLY))))
        if air and not air.pop("_cached"):
            spent.append(("air", 1.0))
        if ground is not None and not ground_cached:
            spent.append(("ground", 1.0))
        now = self.now()
        body = table.build(name=name, lat=lat, lon=lon, model=model, step=step, hourly=hourly, three=three,
                           sea=sea, air=air, now=now, ground_m=ground, spot_m=own_height)
        notes = body.pop("notes") + [n for n in (sea_note, air_note) if n]
        shift = body.pop("shift", 0.0)
        per_model = compare.model_rows(hourly, three, body["columns"], SPOT_MODELS, shift)
        agree = compare.agreement(body["columns"], per_model)
        for d in body["days"]:
            d["agree"] = agree.get(d["date"])
        tag = gazetteer.sport_spot(lat, lon) if coastal else None
        sport_block = None
        if coastal and (sport_rows if sport_rows is not None else tag is not None):
            sport_block, land_spent = self._sport(lat, lon, name, model, body, per_model, tag)
            if land_spent:
                spent.append(("land", 1.0))
        end_ms = body["columns"][-1]["ms"] if body["columns"] else None
        tide, tide_spent = tides.build(self.s, self._fetch, self.cache, lat=lat, lon=lon, kind=name.get("kind"),
                                       coastal=coastal, sea=sea, now=now, end_ms=end_ms)
        m = table.MODELS[model]
        return {
            "id": P.fc_id(lat, lon), "lat": round(lat, 5), "lon": round(lon, 5), **name,
            "height_m": round(own_height) if own_height is not None else hourly.get("elevation_m"),
            "height_from": "terrain" if own_height is not None else "open_meteo",
            "model": {"id": model, **m, "ground_m": ground, "grid": hourly.get("grid"),
                      "ends": (hourly["models"].get(model) or {}).get("ends")},
            "models": [{"id": k, "label": v["label"], "ends": (hourly["models"].get(k) or {}).get("ends"),
                        "hours": (hourly["models"].get(k) or {}).get("hours", 0)} for k, v in table.MODELS.items()],
            "step": step, "now": wall(int(now.timestamp() * 1000)), "fetched_at": hourly.get("fetched_at"),
            **body, "notes": notes,
            "sea": {"grid": sea["grid"], "km": sea["km"]} if sea else None,
            "air": {"grid": air["grid"]} if air else None,
            "station": self.nearest_station(lat, lon),
            "empty": not body["columns"],
            "compare": {"models": [{"id": k, "label": table.MODELS[k]["label"], "short": table.MODELS[k]["label"].split(" ")[0]}
                                   for k in SPOT_MODELS],
                        "rows": {k: {q: per_model[k][q] for q in COMPARED} for k in SPOT_MODELS}},
            "sport_ok": bool(coastal and body["columns"]),
            "sport": sport_block,
            "tide": tide,
            "upstream": {"requests": len(spent) + int(tide_spent), "calls": round(sum(w for _, w in spent), 1),
                         "read": [k for k, _ in spent] + (["tide"] if tide_spent else []),
                         "budget_used_this_hour": self.budget.used(), "budget_per_hour": self.budget.per_hour},
            "sources": list(SOURCES) + (["ioc_sea_level"] if tide and tide.get("gauge") else []),
        }

    def _sport(self, lat: float, lon: float, name: dict, model: str, body: dict, per_model: dict,
               tag: dict | None) -> tuple[dict, bool]:
        """The sport rows' inputs: which way the shore faces, and the sea breeze hour by hour with
        each day's span (chatbot/spotcast/sport.py). The kite size is the page's, from the wind
        and the rider's weight kept on the device. Returns (block, spent a request)."""
        faces = tag["faces"] if tag and tag.get("faces") is not None else P.facing(lat, lon)
        cols, days, r = body["columns"], body["days"], body["rows"]
        land: list = [None] * len(cols)
        land_from, spent, note = None, False, None
        if not name["at_sea"] and not name["shore"]:
            land, land_from = list(r["temp"]), "spot"  # the model's own land cell
        elif faces is not None and (pt := P.inland(lat, lon, faces)) is not None:
            try:
                series, cached = self._land(pt, model)
                land, land_from, spent = [series.get(c["ms"]) for c in cols], "inland", not cached
            except ForecastBusy:
                note = "The land's temperature waits: too many forecasts were asked of Open-Meteo this hour."
            except (WebError, KeyError, TypeError, ValueError, OSError) as e:
                log.info("spot: the land behind the shore failed: %s", e)
                note = "The land's temperature behind the shore could not be loaded; try again in a minute."
        water = {d["date"]: d.get("water_c") for d in days}
        sea_c = [water.get(c["day"]) for c in cols]
        sun = {d["date"]: (d.get("sunrise"), d.get("sunset")) for d in days}
        levels, aloft, models = [], [], set()
        for i, c in enumerate(cols):
            speed, frm, gave = sport.aloft_of(per_model, i)
            models.update(gave)
            levels.append(sport.breeze(day=sport.daytime(c["t"], *sun.get(c["day"], (None, None))),
                                       land_c=land[i], sea_c=sea_c[i], aloft_ms=speed, aloft_from=frm,
                                       cloud_pct=r["cloud"][i], faces=faces))
            aloft.append(round(speed, 1) if speed is not None else None)
        if not note and all(v is None for v in sea_c):
            note = "There is no sea temperature here, so the sea breeze can't be told."
        elif not note and land_from is None:
            note = "There is no land behind this shore to read, so the sea breeze can't be told."
        return {"tagged": {"name": tag["name"], "sports": tag["sports"]} if tag else None,
                "faces": faces, "faces_from": "tag" if tag and tag.get("faces") is not None else "outline" if faces is not None else None,
                "breeze": {"levels": levels, "days": sport.breeze_days(cols, levels), "land_c": [_r1(v) for v in land],
                           "sea_c": sea_c, "aloft_ms": aloft, "land_from": land_from,
                           "aloft_models": [table.MODELS[m]["label"] for m in SPOT_MODELS if m in models],
                           "note": note}}, spent

    def _land(self, pt: tuple[float, float], model: str) -> tuple[dict[int, float], bool]:
        """The model's 2 m temperature on land behind a shore, hour by hour: one call a cell and
        model an hour, under the same cap."""
        cell, clat, clon = spot_cell(*pt)

        def read():
            raw = open_meteo_point(self.s.open_meteo_url, self.s, self._fetch, clat, clon, models=(model,),
                                   hourly=("temperature_2m",), days=SPOT_DAYS, budget=self.budget, timeformat="unixtime")
            return {"grid": [raw.get("latitude"), raw.get("longitude")], "t": instants(raw),
                    "v": list((raw.get("hourly") or {})["temperature_2m"])}

        value, cached = self.cache.get(f"land_{cell}_{model}", read)
        return {int(t): v for t, v in zip(value["t"], value["v"]) if isinstance(v, (int, float))}, cached

    def _own_height(self, lat: float, lon: float) -> float | None:
        try:
            h = self._height(lat, lon) if self._height else _terrain().elevation(lat, lon)
        except Exception as e:  # noqa: BLE001 - the model's height of the point stands in
            log.info("spot: the terrain tiles couldn't give the height: %s", e)
            return None
        return max(0.0, float(h)) if h is not None else None

    def _sea(self, lat: float, lon: float) -> tuple[dict | None, str | None]:
        try:
            sea, cached = sea_air.sea(self.s, self._fetch, self.cache, lat, lon, self.budget)
        except ForecastBusy:
            return None, "The sea forecast waits: too many forecasts were asked of Open-Meteo this hour."
        except (WebError, KeyError, TypeError, ValueError, OSError) as e:
            log.info("spot: the sea forecast failed: %s", e)
            return None, "The sea forecast could not be loaded; the rest of the table stands."
        return ({**sea, "_cached": cached} if sea else None), None

    def _air(self, lat: float, lon: float) -> tuple[dict | None, str | None]:
        try:
            air, cached = sea_air.air(self.s, self._fetch, self.cache, lat, lon, self.budget)
        except ForecastBusy:
            return None, None
        except (WebError, KeyError, TypeError, ValueError, OSError) as e:
            log.info("spot: the air forecast failed: %s", e)
            return None, "The air forecast could not be loaded."
        return ({**air, "_cached": cached} if air else None), None

    def _ground(self, lat: float, lon: float, model: str, edge: bool) -> tuple[float | None, bool]:
        """The model's own ground height in its cell (Open-Meteo without downscaling), kept a
        month: one request per cell and model, ever."""
        cell, clat, clon = spot_cell(lat, lon)

        def read():
            raw = open_meteo_point(self.s.open_meteo_url, self.s, self._fetch, clat, clon, models=(model,),
                                   hourly=("temperature_2m",), days=1, budget=self.budget, elevation="nan",
                                   cell_selection="nearest" if edge else None)
            return {"m": raw.get("elevation")}

        try:
            value, cached = self.cache.get(f"ground_{cell}_{model}{'_edge' if edge else ''}", read, GROUND_TTL_S)
        except (ForecastBusy, WebError, KeyError, TypeError, ValueError, OSError) as e:
            log.info("spot: the model's ground height is unknown: %s", e)
            return None, False
        v = value.get("m")
        return (round(float(v)) if isinstance(v, (int, float)) else None), cached

    def nearest_station(self, lat: float, lon: float) -> dict | None:
        """The nearest Met station that measures the wind, how far, and how old its last report is."""
        m = self.measured
        if m is None:
            return None
        near = m.nearest_on_island(lat, lon, "wind_ms") or m.nearest_on_island(lat, lon, "temperature_c")
        if near is None:
            return None
        s, dist = near
        newest = m.newest_of(s.id)
        now_ms = int(self.now().timestamp() * 1000)
        age = round((now_ms - newest) / 60000) if newest else None
        return {"id": s.id, "code": s.code, "name": s.name, "lat": s.lat, "lon": s.lon, "km": round(dist / 1000, 1),
                "reported": wall(newest) if newest else None, "age_min": age,
                "stopped": age is None or age > verify.STOPPED_MIN}

    # -- measured against forecast ---------------------------------------------------------------

    def verify(self, station_id: str, model: str = table.DEFAULT_MODEL, at: datetime | None = None) -> dict:
        m = self.measured
        if m is None:
            raise SpotError("The weather stations aren't read on this server.", 503)
        st = m.station(station_id)
        if st is None or st.kind != "weather_station":
            raise SpotError(f"There is no weather station {station_id}.", 404)
        if model not in SPOT_MODELS:
            raise SpotError(f"There is no model called {model}.", 400)
        now = self.now()
        end = min(at or now, now)
        try:
            prev, cached, elevation = verify.previous_runs(self.s, self._fetch, self.cache, st, model, end, self.budget, now)
        except ForecastBusy as e:
            raise SpotError(f"{e}.", 429) from None
        except (WebError, KeyError, TypeError, ValueError, OSError) as e:
            log.info("spot: past runs failed for %s: %s", st.id, e)
            raise SpotError(f"What {table.MODELS[model]['label']} forecast for {st.name} could not be loaded. "
                            "Try again in a minute.") from None
        body = verify.build(m, st, prev, table.MODELS[model]["label"], now, end)
        return {"station": {"id": st.id, "code": st.code, "name": st.name, "detail": st.detail, "lat": st.lat,
                            "lon": st.lon, "height_m": round(elevation) if isinstance(elevation, (int, float)) else None,
                            "operator": "Department of Meteorology, Republic of Cyprus"},
                "model": {"id": model, "label": table.MODELS[model]["label"]}, **body,
                "gusts_note": "The station file gives 10 minute means and no gusts: the marks are each hour's highest 10 minute wind.",
                "upstream": {"requests": 0 if cached else 1, "calls": 0.0 if cached else 1.0},
                "sources": ["met_stations", "twin_memory", "open_meteo_previous_runs"]}

    def places(self, q: str, limit: int = 8) -> list[dict]:
        return P.search(q, limit)


def _r1(v):
    return round(float(v), 1) if isinstance(v, (int, float)) else None


# -- the one Spotcast of the process -----------------------------------------------------------

_SHARED: Spotcast | None = None
_SHARED_LOCK = threading.Lock()
_TERRAIN = None


def _terrain():
    global _TERRAIN
    if _TERRAIN is None:
        from chatbot.settings import load_settings
        from chatbot.terrain import Terrain

        _TERRAIN = Terrain(load_settings())
    return _TERRAIN


def use(sc: Spotcast | None) -> None:
    """Set the process's Spotcast (tests, and the agent's binding)."""
    global _SHARED
    with _SHARED_LOCK:
        _SHARED = sc


def shared(ents=None) -> Spotcast:
    """The process's Spotcast, made on first use from the agent's parts when `of_agent` ran,
    else from the settings and what the entities hold (their measuring stations)."""
    global _SHARED
    with _SHARED_LOCK:
        if _SHARED is None:
            from chatbot.settings import load_settings

            settings = load_settings()
            env = getattr(ents, "environment", None)
            _SHARED = Spotcast(settings, WeatherForecastService(settings), getattr(env, "measured", None))
        elif _SHARED.measured is None and ents is not None:
            _SHARED.measured = getattr(getattr(ents, "environment", None), "measured", None)
        return _SHARED


def of_agent(agent) -> Spotcast:
    """The Spotcast with the agent's own stations and terrain tiles."""
    global _SHARED, _TERRAIN
    with _SHARED_LOCK:
        if _SHARED is None:
            from chatbot.overview import forecast_of

            _SHARED = Spotcast(agent.settings, forecast_of(agent), agent.environment.measured)
        if getattr(agent, "terrain", None) is not None and _TERRAIN is None:
            _TERRAIN = agent.terrain
        if _SHARED.measured is None:
            _SHARED.measured = agent.environment.measured
        return _SHARED


from chatbot.spotcast import kind as _kind  # noqa: E402,F401 - registers the forecast kind
