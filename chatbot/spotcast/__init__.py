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

from chatbot.spotcast import places as P
from chatbot.spotcast import sea_air, table, verify
from chatbot.spotcast.cache import Cached
from chatbot.weather_forecast import (
    SPOT_BUDGET, SPOT_DAYS, SPOT_DIR, SPOT_HOURLY, SPOT_MODELS, SPOT_TTL_S, CallBudget, ForecastBusy, WeatherForecastService,
    call_weight, open_meteo_point, spot_cell, wall,
)
from chatbot.web import WebError, get_json

log = logging.getLogger(__name__)
GROUND_TTL_S = 30 * 24 * 3600  # a model's ground doesn't move
INLAND_HEIGHT_M = 400  # higher than this, no sea rows whatever the coast's distance
SOURCES = ("open_meteo", "open_meteo_marine", "open_meteo_air", "terrain_tiles", "cyprus_places")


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

    def forecast(self, lat: float, lon: float, model: str = table.DEFAULT_MODEL, step: int = 3) -> dict:
        """The spot table at a point for one model and step, with its place, heights, sea, air,
        nearest station and notes. Raises SpotError."""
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
            spent.append(("sea", 1.0))
        if air and not air.pop("_cached"):
            spent.append(("air", 1.0))
        if ground is not None and not ground_cached:
            spent.append(("ground", 1.0))
        now = self.now()
        body = table.build(name=name, lat=lat, lon=lon, model=model, step=step, hourly=hourly, three=three,
                           sea=sea, air=air, now=now, ground_m=ground, spot_m=own_height)
        notes = body.pop("notes") + [n for n in (sea_note, air_note) if n]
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
            "upstream": {"requests": len(spent), "calls": round(sum(w for _, w in spent), 1),
                         "read": [k for k, _ in spent], "budget_used_this_hour": self.budget.used(),
                         "budget_per_hour": self.budget.per_hour},
            "sources": list(SOURCES),
        }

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
