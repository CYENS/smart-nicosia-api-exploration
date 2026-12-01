"""The weather the twin keeps: Open-Meteo's hours in the memory (collector/weather.py), the
weather job, the backfill a month at a time with its resume, cap and limit, the admin page's
weather section and routes, the clock reading the memory (chatbot/weather_memory.py), and the
clock reaching as far back as the memory holds the weather."""

import json
import time
import urllib.error
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from chatbot import moments
from chatbot.moments import OutOfRange, parse_at
from chatbot.overview import past_weather
from chatbot.weather_memory import WeatherMemory
from collector import db, scheduler
from collector import weather as wx
from conftest import load, utc
from test_collectors import ADMIN, admin, make, request  # noqa: F401 - the admin fixture
from chatbot.memory import Memory
from chatbot.routes import collectors as routes

NOW = utc(2026, 10, 19, 9, 30)
FORECAST = "weather/open_meteo_forecast_2026-10-18.json"
AIR = "weather/open_meteo_air_2026-10-18.json"
ERA5 = "weather/open_meteo_era5_1999-07-01.json"
RAINY = "weather/open_meteo_history_2025-02-05.json"


@pytest.fixture
def wcfg(cfg):
    """Each Open-Meteo address ends differently, so the fake API tells them apart."""
    return replace(cfg, open_meteo_history_url="https://history.test/v1/history",
                   open_meteo_archive_url="https://archive.test/v1/archive")


@pytest.fixture
def meteo(api):
    api.on("forecast", load(FORECAST))
    api.on("history", load(FORECAST))
    api.on("archive", load(ERA5))
    api.on("air-quality", load(AIR))
    return api


def rows(cfg, sql, params=None):
    with db.session(cfg.db_path, read_only=True) as con:
        return con.execute(sql, params or []).fetchall()


def opts(first, last, **kw):
    return wx.WeatherBackfillOptions(first=first, last=last, pace_s_per_call=0, **kw)


# -- planning --------------------------------------------------------------------------------------


def test_months_run_newest_first_and_each_reads_one_source():
    chunks = wx.plan(date(2021, 2, 15), date(2021, 5, 10))
    assert [(c.first, c.last) for c in chunks] == [
        (date(2021, 5, 1), date(2021, 5, 10)), (date(2021, 4, 1), date(2021, 4, 30)),
        (date(2021, 3, 1), date(2021, 3, 31)), (date(2021, 2, 15), date(2021, 2, 28))]
    assert [c.source for c in chunks] == ["history", "history", "era5", "era5"]
    assert wx.plan(date(1900, 1, 1), date(1940, 1, 5))[-1].first == wx.ERA5_FROM
    assert [c.air for c in wx.plan(date(2018, 12, 1), date(2019, 1, 31))] == [True, False]


def test_a_request_weighs_what_open_meteo_counts():
    assert wx.call_weight(1, 2) == 1.0
    assert wx.call_weight(28, 10) == 2.0
    assert wx.call_weight(31, 16) == pytest.approx(31 / 14 * 1.6)
    # A year with dust is about 70 calls; the free allowance is 10,000 a day.
    assert 60 < wx.estimate(date(2023, 1, 1), date(2023, 12, 31)) < 80
    assert wx.estimate(date(1999, 1, 1), date(1999, 12, 31), air=True) == wx.estimate(
        date(1999, 1, 1), date(1999, 12, 31), air=False)  # no dust before 2019


def test_parse_keeps_past_hours_with_a_temperature():
    payload = load(FORECAST)
    every = wx.parse(payload, wx.HOURLY, need="temperature_2m")
    assert len(every) == 48 and len(every[0]) == 1 + len(wx.HOURLY)
    until = int(utc(2026, 10, 18, 12).timestamp() * 1000)
    past = wx.parse(payload, wx.HOURLY, until, need="temperature_2m")
    assert len(past) == 13 and past[-1][0] == until * 1000
    gap = {"hourly": {"time": [1, 2], "temperature_2m": [None, 20.0], "dust": [None, None]}}
    assert [r[0] for r in wx.parse(gap, wx.HOURLY, need="temperature_2m")] == [2_000_000]
    assert wx.parse(gap, wx.AIR_HOURLY) == []


# -- the weather job -------------------------------------------------------------------------------


def test_the_job_keeps_the_hours_just_gone_and_catches_up_after_a_gap(wcfg, client, meteo):
    ran = scheduler.run_pass(wcfg, client=client, now_fn=lambda: NOW, only=["weather"],
                             force=True)
    assert [s.status for s in ran] == ["ok"]
    (endpoint, p), (air_endpoint, _) = meteo.calls
    assert (endpoint, air_endpoint) == ("forecast", "air-quality")
    assert (p["start_date"], p["end_date"], p["timezone"]) == ("2026-10-18", "2026-10-19", "GMT")
    n, source, newest, dust = rows(wcfg, """SELECT count(*), any_value(source), max(ts),
                                                   count(dust_ugm3) FROM weather_hours""")[0]
    assert source == "forecast" and newest <= NOW and n == 34 and dust == n
    # A week later it catches up from the day before the newest hour it kept.
    meteo.calls.clear()
    scheduler.run_pass(wcfg, client=client, now_fn=lambda: NOW + timedelta(days=7),
                       only=["weather"], force=True)
    assert meteo.calls[0][1]["start_date"] == "2026-10-18"
    assert meteo.calls[0][1]["end_date"] == "2026-10-26"


def test_the_job_keeps_the_weather_when_the_air_model_fails(wcfg, client, meteo):
    meteo.on("air-quality", lambda p: urllib.error.HTTPError("u", 500, "down", {}, None))
    ran = scheduler.run_pass(wcfg, client=client, now_fn=lambda: NOW, only=["weather"],
                             force=True)
    assert [s.status for s in ran] == ["partial"]
    assert rows(wcfg, "SELECT count(*), count(air_source) FROM weather_hours")[0] == (34, 0)


# -- the backfill ----------------------------------------------------------------------------------


def test_a_backfill_fills_month_by_month_and_continues_where_it_stopped(wcfg, client, meteo):
    seen = []
    r = wx.run_weather_backfill(wcfg, opts(date(2026, 9, 20), date(2026, 10, 19)),
                                client=client, now=lambda: NOW,
                                on_progress=lambda rep, msg: seen.append(msg))
    assert (r.months_total, r.months_done, r.months_held) == (2, 2, 0)
    assert [e for e, _ in meteo.calls] == ["history", "air-quality", "history", "air-quality"]
    assert r.calls == pytest.approx(sum(c.weight(True) for c in wx.plan(date(2026, 9, 20),
                                                                          date(2026, 10, 19))))
    assert r.reached == date(2026, 9, 20) and any("Oct 2026" in m for m in seen)
    run = rows(wcfg, "SELECT job, status FROM job_runs")
    assert run == [("weather_backfill", "ok")]
    # The fixture holds two days, so the months aren't whole: a second run asks again.
    meteo.calls.clear()
    wx.run_weather_backfill(wcfg, opts(date(2026, 10, 18), date(2026, 10, 18)), client=client,
                            now=lambda: NOW)
    assert meteo.calls == []  # 18 October is held whole, weather and dust


def test_old_years_come_from_era5_without_dust(wcfg, client, meteo):
    r = wx.run_weather_backfill(wcfg, opts(date(1999, 7, 1), date(1999, 7, 2)), client=client,
                                now=lambda: NOW)
    assert [e for e, _ in meteo.calls] == ["archive"] and r.air_hours == 0
    source, vis, hours = rows(wcfg, """SELECT any_value(source), count(visibility_m), count(*)
                                       FROM weather_hours""")[0]
    assert (source, vis, hours) == ("era5", 0, 48)


def test_a_backfill_stops_at_its_cap_at_open_meteos_limit_and_when_asked(wcfg, client, meteo):
    r = wx.run_weather_backfill(wcfg, opts(date(2026, 1, 1), date(2026, 10, 19), max_calls=8),
                                client=client, now=lambda: NOW)
    assert r.stopped_by_cap and 0 < r.months_done < r.months_total and r.calls <= 8

    meteo.on("history", lambda p: urllib.error.HTTPError("u", 429, "Too Many Requests", {}, None))
    r = wx.run_weather_backfill(wcfg, opts(date(2025, 1, 1), date(2025, 3, 1), redo=True),
                                client=client, now=lambda: NOW)
    assert r.stopped_by_limit and r.errors and r.months_done == 0

    import threading
    stop = threading.Event()
    stop.set()
    r = wx.run_weather_backfill(wcfg, opts(date(2024, 1, 1), date(2024, 3, 1)), client=client,
                                now=lambda: NOW, stop=stop)
    assert r.stopped and r.months_done == 0


def test_the_summary_says_what_the_memory_holds(wcfg, client, meteo):
    assert wx.summary(None)["hours"] == 0
    wx.run_weather_backfill(wcfg, opts(date(1999, 7, 1), date(1999, 7, 2)), client=client,
                            now=lambda: NOW)
    wx.run_weather_backfill(wcfg, opts(date(2026, 10, 18), date(2026, 10, 19)), client=client,
                            now=lambda: NOW)
    with db.session(wcfg.db_path, read_only=True) as con:
        s = wx.summary(con)
    assert s["by_source"] == {"era5": 48, "history": 34} and s["hours"] == 82
    assert s["from"].startswith("1999-07-01") and s["air_from"].startswith("2026-10-18")
    assert [y["year"] for y in s["years"]] == [1999, 2026] and s["years"][0]["of"] == 8760
    assert s["missing_hours"] > 200_000


# -- the admin page ------------------------------------------------------------------------------


def test_weather_routes_need_the_password_and_check_the_days(wcfg, client, admin):  # noqa: F811
    c = make(wcfg, client)
    with pytest.raises(HTTPException) as e:
        routes.start_weather_backfill(request(c), {"first": "2026-01-01"})
    assert e.value.status_code == 403
    req = request(c, ADMIN)
    today = datetime.now(timezone.utc).date()
    for bad in ({}, {"first": "1939-12-31"}, {"first": "2026-02-01", "last": "2026-01-01"},
                {"first": "2026-01-01", "last": (today + timedelta(days=2)).isoformat()},
                {"first": "2026-01-01", "max_calls": 10}, {"first": "2026-01-01", "air": "yes"},
                {"first": "January"}):
        with pytest.raises(HTTPException) as e:
            routes.start_weather_backfill(req, bad)
        assert e.value.status_code == 400, bad
    body = json.loads(routes.weather_estimate(request(c), first="2025-01-01",
                                              last="2025-12-31").body)
    assert body["months"] == 12 and body["months_held"] == 0 and 60 < body["calls"] < 80
    with pytest.raises(HTTPException):
        routes.weather_estimate(request(c), first="soon")


def test_a_weather_backfill_runs_from_the_page_and_the_report_shows_it(wcfg, client, meteo,
                                                                     admin):  # noqa: F811
    c = make(wcfg, client)
    c.weather_pace_s = 0
    told = []
    c.on_weather_change = lambda: told.append(True)
    idle = c.report()["weather"]
    assert idle["backfill"]["status"] == "idle" and idle["held"]["hours"] == 0
    assert idle["limits"]["earliest"] == "1940-01-01"
    res = routes.start_weather_backfill(request(c, ADMIN), {
        "first": "2026-10-18", "last": "2026-10-19", "max_calls": 100})
    assert res.status_code == 202
    deadline = time.monotonic() + 5
    while c.report()["weather"]["backfill"]["status"] in ("running", "stopping"):
        assert time.monotonic() < deadline
        time.sleep(0.05)
    c._wx_thread.join(5)
    w = c.report()["weather"]
    assert w["backfill"]["status"] == "done" and w["backfill"]["months_done"] == 1
    assert w["held"]["hours"] == 48 and w["held"]["by_source"] == {"history": 48}
    assert w["backfill"]["last_run"]["status"] == "ok" and told == [True]
    # The page's own backfill isn't "another collector at work".
    assert c.report()["other_collector_last_run"] is None
    with scheduler.FileLock(scheduler.lock_path(wcfg, "weather-backfill")):
        assert c.report()["weather"]["backfill"]["elsewhere_now"] is True
        with pytest.raises(HTTPException) as e:
            routes.start_weather_backfill(request(c, ADMIN), {"first": "2026-10-18"})
        assert e.value.status_code == 409


def test_how_its_collected_names_open_meteo(wcfg, client):
    h = make(wcfg, client).how("weather")
    assert [x["url"] for x in h["calls"]] == [wcfg.open_meteo_url, wcfg.open_meteo_air_url]
    assert h["source"]["id"] == "open_meteo" and not h["cost"]["counts_against_budget"]


# -- the clock -------------------------------------------------------------------------------------


@pytest.fixture
def held(wcfg, client, meteo):
    """The memory with 1 and 2 July 1999 (ERA5) and a rainy 5 February 2025."""
    wx.run_weather_backfill(wcfg, opts(date(1999, 7, 1), date(1999, 7, 2)), client=client,
                            now=lambda: NOW)
    meteo.on("history", load(RAINY))
    wx.run_weather_backfill(wcfg, opts(date(2025, 2, 5), date(2025, 2, 5), air=False),
                            client=client, now=lambda: NOW)
    return WeatherMemory(Memory(wcfg.db_path))


def test_the_clock_draws_the_weather_the_memory_holds(held):
    noon = held.at(utc(1999, 7, 1, 12, 40))
    assert noon["source"] == "era5" and noon["daylight"] and noon["visibility_m"] is None
    assert noon["temp_c"] > 25 and isinstance(noon["sky"], str) and noon["dust_ugm3"] is None
    rain = held.at(utc(2025, 2, 5, 17, 10))
    assert rain["rain_mm"] == 1.5 and rain["cloud_low_pct"] == 95
    after = held.at(utc(2025, 2, 5, 20, 0))  # 0.1 mm now, the streets wet from the hours before
    assert after["rain_mm"] == 0.1 and after["wet_mm"] == pytest.approx(1.7)
    assert held.at(utc(2025, 2, 6, 3)) is None  # not held: unknown, never a guess
    span = held.span()
    assert span["from"] == utc(1999, 7, 1) and span["to"] == utc(2025, 2, 5, 23)


def test_a_past_moment_prefers_the_memory_and_falls_back_for_recent_days(held, monkeypatch):
    from chatbot import overview
    asked = []
    monkeypatch.setattr(overview, "weather_history", lambda s: asked.append(1) or {
        "2026-10-18T12:00": {"temp_c": 20.0}})
    monkeypatch.setattr(overview, "dust_history", lambda s: {})
    overview._cache.clear()
    assert past_weather(held, None, NOW, utc(1999, 7, 1, 12))["source"] == "era5" and not asked
    assert past_weather(held, None, NOW, utc(1999, 7, 5, 12)) is None and not asked
    recent = past_weather(held, None, NOW, datetime(2026, 10, 18, 12, tzinfo=overview.TZ))
    assert recent["temp_c"] == 20.0 and recent["source"] == "forecast" and asked


def test_the_clock_reaches_as_far_back_as_the_weather(monkeypatch):
    now = utc(2026, 11, 30, 12)
    monkeypatch.setattr(moments, "WEATHER_REACH", None)
    with pytest.raises(OutOfRange, match="62 days"):
        parse_at("1999-07-01T12:00", now)
    monkeypatch.setattr(moments, "WEATHER_REACH", lambda: utc(1999, 7, 1))
    assert parse_at("1999-07-01T12:00", now) == datetime(1999, 7, 1, 12, tzinfo=moments.TZ)
    with pytest.raises(OutOfRange, match="01 Jul 1999"):
        parse_at("1999-06-30T12:00", now)
    # Recent weather never shortens the clock's 62 days.
    monkeypatch.setattr(moments, "WEATHER_REACH", lambda: now - timedelta(days=3))
    assert moments.reach(now) == now - timedelta(days=moments.MAX_DAYS)


def test_the_chat_hears_the_weather_of_a_moment(held):
    from types import SimpleNamespace

    from chatbot.tools.clock import weather_then
    ctx = SimpleNamespace(weather_memory=held, settings=None,
                          city=SimpleNamespace(now=lambda: NOW))
    w = weather_then(ctx, utc(2025, 2, 5, 17, 10))
    assert w["rain_mm"] == 1.5 and w["source"] == "history" and "daylight" not in w
    assert weather_then(ctx, utc(1990, 1, 1)) is None
