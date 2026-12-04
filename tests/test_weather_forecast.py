"""Offline tests for pluggable weather forecast providers, admin switcher, and future clock routes."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException

from chatbot import moments, overview, server
from chatbot.context import MAP_KEYS
from chatbot.entities import Entities
from chatbot.environment.service import Environment
from chatbot.environment.weather import ModelGrids
from chatbot.moments import parse_at
from chatbot.routes import clock as clock_routes
from chatbot.routes import environment as env_routes
from chatbot.routes import live as live_routes
from chatbot.routes import sky as sky_routes
from chatbot.routes import weather as weather_routes
from chatbot.settings import TIMEZONE, Settings
from chatbot.tools import run_tool
from chatbot.weather_forecast import (
    PROVIDERS,
    PROVIDERS_BY_ID,
    ForecastConfig,
    ForecastConfigError,
    ForecastConfigStore,
    WeatherForecastService,
)

from test_memory import NOW, TZ, fake_city, make_ctx, memory  # noqa: F401 - fixtures

FIXTURES = Path(__file__).parent / "fixtures" / "weather_forecast"


def load_wx(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def make_fetcher(extra: dict | None = None):
    om = load_wx("open_meteo.json")
    met = load_wx("met_norway.json")
    ow = load_wx("openweather.json")
    wa = load_wx("weatherapi.json")
    tm = load_wx("tomorrow_io.json")
    calls: list[tuple[str, dict]] = []

    def fetch(url: str, **kw):
        params = kw.get("params") or {}
        calls.append((url, dict(params)))
        if "air-quality" in url:
            return {"hourly": {"time": ["2026-11-24T12:00"], "dust": [45.0], "aerosol_optical_depth": [0.42]},
                    "current": {"european_aqi": 22, "pm10": 18, "pm2_5": 9, "dust": 12}}
        if "open-meteo" in url:
            return om
        if "api.met.no" in url:
            return met
        if "openweathermap.org" in url:
            return ow
        if "weatherapi.com" in url:
            return wa
        if "tomorrow.io" in url:
            return tm
        if extra and url in extra:
            return extra[url]
        raise AssertionError(f"unexpected URL {url}")

    return fetch, calls


def test_provider_catalog_has_free_and_paid_tiers_without_em_dashes():
    ids = [p.id for p in PROVIDERS]
    assert len(ids) == len(set(ids))
    free = [p for p in PROVIDERS if not p.requires_key]
    keyed = [p for p in PROVIDERS if p.requires_key]
    assert len(free) >= 6
    assert {p.id for p in keyed} == {"openweather", "weatherapi", "tomorrow_io"}
    for p in PROVIDERS:
        for text in (p.name, p.short, p.commercial, p.resolution, p.update_cycle, p.pricing, p.description):
            assert "—" not in text and "–" not in text and "--" not in text, p.id


@pytest.mark.parametrize(
    "provider_id,env,target,expected_temp,expected_code",
    [
        ("open_meteo_best", {}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 19.0, 61),
        ("open_meteo_icon_eu", {}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 19.0, 61),
        ("open_meteo_ecmwf", {}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 19.0, 61),
        ("open_meteo_arpege", {}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 19.0, 61),
        ("open_meteo_gfs", {}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 19.0, 61),
        ("met_norway", {}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 18.7, 95),
        ("openweather", {"OPENWEATHER_API_KEY": "ow-test"}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 17.8, 63),
        ("weatherapi", {"WEATHERAPI_API_KEY": "wa-test"}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 18.6, 63),
        ("tomorrow_io", {"TOMORROW_IO_API_KEY": "tm-test"}, datetime(2026, 11, 24, 12, 0, tzinfo=TZ), 18.1, 95),
    ],
)
def test_every_provider_normalizes_into_canonical_map_weather(tmp_path, provider_id, env, target, expected_temp, expected_code):
    fetch, calls = make_fetcher()
    svc = WeatherForecastService(
        Settings(),
        store=ForecastConfigStore(ForecastConfig(), path=tmp_path / "weather.json"),
        fetch=fetch,
        env=env,
    )
    svc.change({"provider": provider_id})
    w = svc.at(target, NOW)
    assert w is not None
    assert w["temp_c"] == expected_temp
    assert w["code"] == expected_code
    assert w["provider"] == provider_id
    assert w["forecast"] is True
    for k in MAP_KEYS:
        assert k in w
    if provider_id == "open_meteo_icon_eu":
        assert any(p.get("models") == "icon_eu" for _, p in calls)


def test_met_norway_and_openweather_coarse_tail_steps(tmp_path):
    fetch, _ = make_fetcher()
    svc = WeatherForecastService(
        Settings(),
        store=ForecastConfigStore(ForecastConfig(), path=tmp_path / "weather.json"),
        fetch=fetch,
        env={"OPENWEATHER_API_KEY": "ow-test"},
    )
    svc.change({"provider": "met_norway"})
    # 6-hour step at 12:00 UTC (14:00 Nicosia) covers 13:00 UTC (15:00 Nicosia)
    w = svc.at(datetime(2026, 11, 27, 13, 0, tzinfo=timezone.utc), NOW)
    assert w is not None and w["step_hours"] == 6 and w["temp_c"] == 19.5

    svc.change({"provider": "openweather", "horizon_days": 8})
    # Daily step on 2026-11-27 matches that afternoon
    w2 = svc.at(datetime(2026, 11, 27, 15, 0, tzinfo=TZ), NOW)
    assert w2 is not None and w2["step_hours"] == 24 and w2["temp_c"] == 21.0


def test_config_validation_persistence_and_horizon_clamping(tmp_path):
    path = tmp_path / "weather_settings.json"
    fetch, _ = make_fetcher()
    svc = WeatherForecastService(
        Settings(),
        store=ForecastConfigStore(ForecastConfig(), path=path),
        fetch=fetch,
        env={},
    )
    with pytest.raises(ForecastConfigError, match="OPENWEATHER_API_KEY"):
        svc.change({"provider": "openweather"})
    with pytest.raises(ForecastConfigError, match="whole number"):
        svc.change({"horizon_days": 99})

    # Switching to ARPEGE (max 4 days) clamps default 7 days down to 4
    cfg = svc.change({"provider": "open_meteo_arpege"})
    assert cfg.provider == "open_meteo_arpege" and cfg.horizon_days == 4
    assert json.loads(path.read_text(encoding="utf-8")) == {"provider": "open_meteo_arpege", "horizon_days": 4}

    # Reloaded store keeps the saved choice
    reloaded = WeatherForecastService(
        Settings(),
        store=ForecastConfigStore(ForecastConfig(), path=path),
        fetch=fetch,
        env={},
    )
    assert reloaded.config() == cfg


def test_parse_at_respects_allow_future_and_horizon():
    past_only_future = NOW + timedelta(hours=2)
    with pytest.raises(moments.OutOfRange, match="future"):
        parse_at(past_only_future.isoformat(), NOW, allow_future=False)

    assert parse_at((NOW + timedelta(days=2)).isoformat(), NOW, allow_future=True) is not None
    with pytest.raises(moments.OutOfRange, match="too far in the future"):
        parse_at((NOW + timedelta(days=30)).isoformat(), NOW, allow_future=True)


def test_admin_weather_routes_and_future_endpoints(tmp_path, fake_city, memory, monkeypatch):
    fetch, _ = make_fetcher()
    wf = WeatherForecastService(
        Settings(),
        store=ForecastConfigStore(ForecastConfig(), path=tmp_path / "weather.json"),
        fetch=fetch,
        env={},
        on_change=overview.invalidate_weather_cache,
    )
    monkeypatch.setattr(moments, "FORECAST_REACH", wf.horizon)

    def grid_fetch(url, **kw):
        n = len((kw.get("params") or {}).get("latitude", "").split(","))
        item = {
            "hourly": {
                "time": ["2026-11-24T11:00", "2026-11-24T12:00"],
                "wind_speed_10m": [5.0, 6.0],
                "wind_direction_10m": [270, 280],
                "wind_gusts_10m": [8.0, 9.0],
                "temperature_2m": [19.0, 19.2],
            }
        }
        return [item] * n if n > 1 else item

    models = ModelGrids(Settings(), fetch=grid_fetch, now=lambda: NOW)
    env = Environment(Settings(), fake_city, None, None, memory, models=models, fetch=grid_fetch)
    a = SimpleNamespace(
        settings=Settings(), city=fake_city, places=None, router=None,
        memory=memory, registers=SimpleNamespace(ready=False),
        weather_forecast=wf, environment=env,
        entities=Entities(fake_city, memory=memory),
        sky=SimpleNamespace(aircraft=SimpleNamespace(at=lambda t: {"aircraft": []})),
    )
    monkeypatch.setattr(server.app.state, "agent", a, raising=False)
    monkeypatch.setenv("CHATBOT_ADMIN_PASSWORD", "secret")
    overview._cache.clear()

    def req(pw: str | None = None):
        headers = {"content-type": "application/json"}
        if pw is not None:
            headers["X-Admin-Password"] = pw
        return SimpleNamespace(app=server.app, headers=headers)

    # Admin GET is open, PUT requires admin password
    rep = json.loads(weather_routes.admin_weather(req()).body)
    assert rep["config"]["provider"] == "open_meteo_best"
    assert rep["admin"] == {"configured": True, "unlocked": False}
    with pytest.raises(HTTPException) as exc:
        weather_routes.change_weather(req(), {"provider": "met_norway"})
    assert exc.value.status_code == 403

    # Admin switches to MET Norway and runs test
    updated = json.loads(weather_routes.change_weather(req("secret"), {"provider": "met_norway", "horizon_days": 5}).body)
    assert updated["config"] == {"provider": "met_norway", "horizon_days": 5}
    tested = json.loads(weather_routes.test_weather(req("secret"), {}).body)
    assert tested["ok"] is True and tested["provider"] == "met_norway"

    # /api/clock advertises forecast metadata
    clk = json.loads(clock_routes.clock(req(), days=7).body)
    assert clk["forecast"]["provider"] == "met_norway" and clk["forecast"]["horizon_days"] == 5

    # Future overview, lamps, states, wind, stations, sky
    future_iso = "2026-11-24T12:00"
    strip = live_routes.overview(req(), at=future_iso)
    assert strip["future"] is True and strip["live"] is False
    assert strip["lights"]["unknown"] is True and strip["lights"]["future"] is True
    assert strip["forecast"]["provider"] == "met_norway"
    assert strip["weather"]["temp_c"] == 18.7 and strip["weather"]["code"] == 95

    lamps = json.loads(live_routes.lamps(req(), at=future_iso).body)
    assert lamps["known"] is False and lamps["future"] is True and lamps["features"] == []

    st = json.loads(clock_routes.states(req(), kind="parking_sensor", at=future_iso).body)
    assert st["known"] is False and st["future"] is True and st["devices"] == {}

    stations = env_routes.stations(req(), at=future_iso)
    assert stations["future"] is True and stations["stations"] == []

    wind = env_routes.wind(req(), at=future_iso)
    assert wind["known"] is True and wind["centre"]["speed_ms"] == 6.0

    ac = json.loads(sky_routes.sky_aircraft(req(), at=future_iso).body)
    assert ac["status"] == "future" and ac["aircraft"] == []


def test_set_city_time_and_get_weather_use_forecast_service(tmp_path, fake_city, memory):
    fetch, _ = make_fetcher()
    wf = WeatherForecastService(
        Settings(),
        store=ForecastConfigStore(ForecastConfig(), path=tmp_path / "weather.json"),
        fetch=fetch,
        env={},
    )
    wf.change({"provider": "met_norway"})
    events: list[dict] = []
    ctx = make_ctx(fake_city, memory)
    ctx.weather_forecast = wf
    ctx.emit = events.append

    res, err = run_tool(ctx, "set_city_time", {"at": "2026-11-24T12:00"})
    assert not err, res
    assert res["future"] is True
    assert res["forecast_provider"] == PROVIDERS_BY_ID["met_norway"].name
    assert res["weather"]["temp_c"] == 18.7
    assert events[-1]["at"] == "2026-11-24T12:00"

    wx, err = run_tool(ctx, "get_weather", {})
    assert not err, wx
    assert wx["provider"] == "met_norway"
    assert wx["now"]["temp_c"] == 21.3
