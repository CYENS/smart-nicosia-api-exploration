"""Live data the page shows without being asked, cached briefly: the strip of city-wide readouts
across the top (lamps, parking, bins, air, weather, registers, buses running and the slowest
road), and the street lamps that light the map at night."""

from __future__ import annotations

import logging
import statistics
import threading
import time
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from collector.interpret import caqi_band

from chatbot.context import MAP_KEYS, WEATHER_PAST_DAYS, dust_history, weather, weather_history
from chatbot.moments import Moments, frame_of, is_future, label, local_iso
from chatbot.weather_forecast import WeatherForecastService
from chatbot.weather_memory import WeatherMemory, weather_of
from chatbot.settings import TIMEZONE
from chatbot.store import point

TZ = ZoneInfo(TIMEZONE)

if TYPE_CHECKING:
    from chatbot.agent import Agent

log = logging.getLogger("chatbot")

CITY_TTL_S = 60
WEATHER_TTL_S = 15 * 60
# A source that failed is asked again after this, however long its good answers are kept, so a
# moment's outage (a DNS blip, a timeout) doesn't leave the strip without the weather for 15 min.
FAILED_RETRY_S = 60

_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}  # key -> (read at, value; None when the read failed)


def cached(key: str, ttl_s: float, fn: Callable[[], Any],
           keep: Callable[[Any], bool] | None = None) -> Any:
    """fn()'s value, reused for ttl_s. A failure is logged and kept as None for FAILED_RETRY_S
    (or ttl_s if shorter), so a broken source isn't asked on every request, and one that was
    down for a moment is read again a minute later."""
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < (ttl_s if hit[1] is not None else min(ttl_s, FAILED_RETRY_S)):
            return hit[1]
    try:
        value = fn()
    except Exception as e:  # noqa: BLE001 - one failing source leaves the other readouts
        log.warning("%s failed: %s", key, e)
        value = None
    with _lock:
        if keep is None or keep(value):
            _cache[key] = (time.time(), value)
    return value


def invalidate_weather_cache() -> None:
    """Drop cached live/history weather after an admin provider switch."""
    with _lock:
        for k in ("weather", "weather_history", "dust_history"):
            _cache.pop(k, None)


def forecast_of(agent) -> WeatherForecastService:
    """The agent's weather forecast service (created on first use)."""
    wf = getattr(agent, "weather_forecast", None)
    if wf is None:
        wf = WeatherForecastService(agent.settings, on_change=invalidate_weather_cache)
        agent.weather_forecast = wf
    elif wf.on_change is None:
        wf.on_change = invalidate_weather_cache
    return wf


def last_read(key: str) -> tuple[float, bool] | None:
    """When `cached(key, ...)` last read its source and whether that worked; None if never.
    Never reads the source itself (for the data sources panel)."""
    with _lock:
        hit = _cache.get(key)
    return (hit[0], hit[1] is not None) if hit else None


def fresh(agent: Agent, device_type: str) -> Counter | None:
    """The type's states now, counting only devices whose reading can be trusted (cached)."""
    return cached(f"fresh:{device_type}", CITY_TTL_S, lambda: Counter(
        s.interp.state for s in agent.city.states(device_type) if not s.interp.stale))


def live_strip(agent: Agent) -> dict:
    """Lamps lit, free parking, full bins, air quality, the weather and the registers. A source
    that fails is left out, so the page shows what it can."""
    city = cached("city", CITY_TTL_S, agent.city.overview) or {}
    out: dict[str, Any] = {}

    def by_state(kind: str) -> tuple[dict, int] | None:
        entry = city.get(kind) or {}
        return (entry["by_state"], entry["devices"]) if "by_state" in entry else None

    if lights := by_state("street_light"):
        out["lights"] = {"on": lights[0].get("on", 0), "total": lights[1],
                         "as_of": city["street_light"].get("newest_reading")}
    # Bays and bins that stopped reporting are left out, as find_devices and every replay of
    # the twin's memory do, so the strip now and the strip at another moment compare.
    if by_state("parking_sensor") and (parking := fresh(agent, "Parking")) is not None:
        known = parking.get("free", 0) + parking.get("occupied", 0)
        out["parking"] = {"free": parking.get("free", 0), "total": known}
    if by_state("waste_bin") and (bins := fresh(agent, "Wastebin")) is not None:
        out["bins"] = {"full": bins.get("full", 0), "total": sum(bins.values())}
    stations = [s["caqi"] for s in (city.get("air_station") or {}).get("stations", [])
                if isinstance(s.get("caqi"), (int, float))]
    if stations:
        median = statistics.median(stations)
        out["air"] = {"caqi": round(median), "band": caqi_band(median), "stations": len(stations)}

    wf = forecast_of(agent)
    spec = wf.active_spec()
    if spec.id != "open_meteo_best":
        now_dt = agent.city.now()
        fnow = wf.at(now_dt, now_dt)
        if fnow is not None:
            out["weather"] = {
                "temp_c": fnow["temp_c"], "sky": fnow["sky"], "daylight": fnow["daylight"],
                **{k: fnow.get(k) for k in MAP_KEYS},
                "provider": spec.id, "provider_name": spec.name,
            }
    if "weather" not in out:
        sky = cached("weather", WEATHER_TTL_S, lambda: weather(agent.settings))
        if sky:
            now = sky["now"]
            out["weather"] = {"temp_c": now["temp_c"], "sky": now["sky"], "daylight": now["daylight"],
                              **{k: now.get(k) for k in MAP_KEYS},
                              "provider": "open_meteo_best", "provider_name": spec.name if spec.id == "open_meteo_best" else "Open-Meteo (Best match)"}

    if agent.registers.ready:
        out["registers"] = {"buildings": len(agent.registers.records())}

    mob = getattr(agent, "mobility", None)
    moving = mob.summary_nowait() if mob is not None else None  # never waits for a feed
    buses = (moving or {}).get("buses") or {}
    if buses.get("status") in ("live", "stale"):
        out["buses"] = {"running": buses["running"], "lines": buses.get("lines"), "late": buses.get("late")}
    worst = ((moving or {}).get("roads") or {}).get("slowest") or []
    if worst and worst[0]["share_of_free_flow"] is not None:
        r = worst[0]
        out["slowest_road"] = {"id": r["id"], "name": r["short"], "segment": r["name"],
                               "speed_kmh": r["speed_kmh"], "free_flow_kmh": r["free_flow_kmh"],
                               "state": r["state"]}
    return out


def moments_of(agent) -> Moments:
    """The agent's view of past moments (made on first use, for agents built without one)."""
    m = getattr(agent, "moments", None)
    if m is None:
        m = Moments(agent.city, agent.memory)
        agent.moments = m
    return m


def past_weather(memory: WeatherMemory | None, settings, now: datetime,
                 at: datetime) -> dict | None:
    """The modelled weather of the hour holding a past moment: from the twin's memory
    (chatbot/weather_memory.py), or, for an hour it doesn't hold within the last 62 days, from
    Open-Meteo's own past days (fetched once an hour for every moment). None: nobody knows."""
    sky = memory.at(at) if memory is not None else None
    if sky is not None:
        return sky
    if at < now - timedelta(days=WEATHER_PAST_DAYS):
        return None
    past = cached("weather_history", 3600, lambda: weather_history(settings)) or {}
    hour = at.astimezone(TZ).replace(minute=0).strftime("%Y-%m-%dT%H:%M")
    sky = past.get(hour)
    if sky:  # the dust of that hour joins the weather the map draws (none if its source failed)
        dust = cached("dust_history", 3600, lambda: dust_history(settings)) or {}
        sky = {**sky, "dust_ugm3": None, "aod": None, **dust.get(hour, {}), "source": "forecast"}
    return sky


def future_weather(agent: Agent, at: datetime, now: datetime) -> dict | None:
    """The forecasted weather at a future moment from the active forecast provider."""
    return forecast_of(agent).at(at, now)


def strip_at(agent: Agent, at: datetime) -> dict:
    """The strip as it was at a past moment (from memory), or at a future moment (forecast
    weather; sensors are marked not predicted yet)."""
    now = agent.city.now()
    if is_future(at, now):
        frame = frame_of(at)
        wf = forecast_of(agent)
        spec = wf.active_spec()
        cfg = wf.config()
        unknown = {"unknown": True, "future": True, "reason": "not predicted yet"}
        out: dict = {
            "at": local_iso(frame),
            "label": label(frame),
            "live": False,
            "future": True,
            "lights": dict(unknown),
            "parking": dict(unknown),
            "bins": dict(unknown),
            "air": dict(unknown),
            "forecast": {
                "provider": spec.id,
                "provider_name": spec.name,
                "short": spec.short,
                "tier": spec.tier,
                "horizon_days": cfg.horizon_days,
                "predicted": ["weather"],
            },
        }
        w = future_weather(agent, at, now)
        if w:
            out["weather"] = {
                "temp_c": w["temp_c"], "sky": w["sky"], "daylight": w["daylight"],
                **{k: w.get(k) for k in MAP_KEYS},
                "provider": w.get("provider"), "provider_name": w.get("provider_name"),
                "forecast": True, "step_hours": w.get("step_hours", 1),
            }
        if agent.registers and agent.registers.ready:
            out["registers"] = {"buildings": len(agent.registers.records())}
        return out
    out = moments_of(agent).strip_at(
        at, past_weather(weather_of(agent), agent.settings, now, at))
    if agent.registers and agent.registers.ready:
        out["registers"] = {"buildings": len(agent.registers.records())}
    return out


def live_lamps(agent: Agent) -> dict:
    """Every smart street lamp and whether it is lit, for the map's night lighting."""
    states = cached("lamps", CITY_TTL_S, lambda: agent.city.states("Lighting")) or []
    return {"type": "FeatureCollection", "features": [
        point(s.device.lon, s.device.lat, {"id": s.device.name, "label": s.label,
                                           "state": s.interp.state,
                                           "power_w": s.interp.detail.get("power_w")})
        for s in states if s.device.lat is not None and s.device.lon is not None]}
