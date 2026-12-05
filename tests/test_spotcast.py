"""The spot forecast (chatbot/spotcast), offline: Open-Meteo's answers for Paphos and Larnaca
airport as recorded on 4 December 2026 (tests/fixtures/spotcast), the Met Department's file as
read on 27 November."""

import json
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from chatbot import entities as E
from chatbot import gazetteer, spotcast
from chatbot.environment import stations as S
from chatbot.routes import spotcast as routes
from chatbot.settings import Settings
from chatbot.spotcast import astro, places as P, table, verify
from chatbot.spotcast.cache import Cached
from chatbot.weather_forecast import (
    SPOT_MODELS, CallBudget, ForecastBusy, WeatherForecastService, _thin, call_weight, instants, spot_cell, wall,
)
from chatbot.web import WebError

FIX = Path(__file__).parent / "fixtures" / "spotcast"
MET = Path(__file__).parent / "fixtures" / "stations" / "met_cydom.xml"
TZ = ZoneInfo("Asia/Nicosia")
NOW = datetime(2026, 12, 4, 13, 0, tzinfo=TZ)  # an hour after the answers were recorded
PAPHOS = (34.7569, 32.4148)


def load(name: str) -> dict:
    return json.loads((FIX / name).read_text(encoding="utf-8"))


class FakeFetch:
    """Open-Meteo's five services, from the recorded answers, counting what is asked."""

    def __init__(self, fail: set[str] | None = None):
        self.calls: list[tuple[str, dict]] = []
        self.fail = fail or set()
        self.lock = threading.Lock()

    def __call__(self, url, *, user_agent, params=None, timeout=20):
        host = url.split("//")[1].split(".")[0]
        with self.lock:
            self.calls.append((host, dict(params or {})))
        if host in self.fail:
            raise WebError(f"{host} answered HTTP 503")
        if host == "api":
            return load("paphos_ground.json" if (params or {}).get("elevation") == "nan" else "paphos_forecast.json")
        return load({"marine-api": "paphos_marine.json", "air-quality-api": "paphos_air.json",
                     "previous-runs-api": "lclk_previous_runs.json", "www": "ioc_leme.json"}[host])

    def hosts(self) -> list[str]:
        return [h for h, _ in self.calls]


class FakeMeasured:
    """The island's stations from the Met file, and readings the test gives."""

    def __init__(self, readings: list[tuple] | None = None, newest: int | None = None):
        stations, _ = S.parse_met(MET.read_bytes(), float("inf"))
        self.infos = {s.id: s for s in stations.values()}
        self.readings = readings or []
        self._newest = newest

    def station(self, sid):
        return self.infos.get(sid)

    def nearest_on_island(self, lat, lon, key="wind_ms"):
        s = min(self.infos.values(), key=lambda s: S.haversine_m(lat, lon, s.lat, s.lon))
        return s, S.haversine_m(lat, lon, s.lat, s.lon)

    def newest_of(self, sid):
        return self._newest

    def stored(self, ids, keys, start, end):
        lo, hi = start.timestamp() * 1000, end.timestamp() * 1000
        return [r for r in self.readings if r[0] in ids and r[1] in keys and lo <= r[2] <= hi]


def service(tmp_path, fetch=None, measured=None, budget=None, height=5.0):
    fetch = fetch or FakeFetch()
    weather = WeatherForecastService(Settings(), fetch=fetch, env={})
    sc = spotcast.Spotcast(Settings(), weather, measured or FakeMeasured(newest=ms(NOW - timedelta(minutes=12))),
                           fetch=fetch, height=lambda lat, lon: height, cache_dir=tmp_path,
                           budget=budget or CallBudget(300), now=lambda: NOW.astimezone(timezone.utc))
    return sc, fetch


def ms(t: datetime) -> int:
    return int(t.timestamp() * 1000)


# -- the budget and the calls ----------------------------------------------------------------------


def test_calls_are_weighed_as_open_meteo_weighs_them():
    assert call_weight(7, 24, 4) == pytest.approx(9.6)  # the research's probe 37: four models, 24 variables
    assert call_weight(7, 17, 4) == pytest.approx(6.8)  # the spot's forecast request
    assert call_weight(2, 11, 6) == pytest.approx(6.6)  # probe 28: six towns' sea
    assert call_weight(1, 1) == 1.0


def test_the_hourly_cap_refuses_past_its_limit_and_frees_up_after_an_hour():
    t = [1000.0]
    b = CallBudget(10, clock=lambda: t[0])
    b.spend(6)
    with pytest.raises(ForecastBusy):
        b.spend(5)
    assert b.used() == 6
    t[0] += 3600
    b.spend(9)  # the first hour's calls have aged out
    assert b.used() == 9


# -- the point forecast on the provider seam ---------------------------------------------------------


def test_one_request_brings_four_models_and_the_three_hour_view_costs_nothing_more(tmp_path):
    fetch = FakeFetch()
    wf = WeatherForecastService(Settings(), fetch=fetch, env={})
    hourly = wf.spot(*PAPHOS, SPOT_MODELS, 1, budget=CallBudget(300), cache_dir=tmp_path)
    three = wf.spot(*PAPHOS, SPOT_MODELS, 3, budget=CallBudget(300), cache_dir=tmp_path)
    assert fetch.hosts() == ["api"]
    p = fetch.calls[0][1]
    assert p["models"] == "ecmwf_ifs,icon_eu,arpege_europe,gfs_seamless" and p["timeformat"] == "unixtime"
    assert (p["latitude"], p["longitude"]) == ("34.7750", "32.4250")  # the 0.05 degree cell's centre
    assert p["wind_speed_unit"] == "ms" and "cell_selection" not in p
    assert set(hourly["models"]) == set(SPOT_MODELS) and not hourly["cached"]
    assert hourly["models"]["ecmwf_ifs"]["hours"] == 168 and hourly["models"]["icon_eu"]["hours"] == 129
    assert hourly["models"]["arpege_europe"]["ends"] < hourly["models"]["icon_eu"]["ends"]
    assert len(three["times"]) == 56 and three["cached"]
    assert all(t // 3_600_000 % 3 == 0 for t in three["t_ms"])  # on the models' own UTC steps


def test_a_second_open_and_a_restart_make_no_upstream_call(tmp_path):
    fetch = FakeFetch()
    WeatherForecastService(Settings(), fetch=fetch, env={}).spot(*PAPHOS, cache_dir=tmp_path, budget=CallBudget(300))
    again = WeatherForecastService(Settings(), fetch=fetch, env={})  # a restart: the disk remembers
    assert again.spot(34.76, 32.41, cache_dir=tmp_path, budget=CallBudget(300))["cached"]  # same cell
    assert len(fetch.calls) == 1


def test_many_asking_at_once_make_one_request(tmp_path):
    fetch = FakeFetch()
    wf = WeatherForecastService(Settings(), fetch=fetch, env={})
    threads = [threading.Thread(target=wf.spot, args=PAPHOS, kwargs={"cache_dir": tmp_path, "budget": CallBudget(300)})
               for _ in range(6)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert len(fetch.calls) == 1


def test_a_failure_is_not_asked_again_for_a_minute(tmp_path):
    fetch = FakeFetch(fail={"api"})
    wf = WeatherForecastService(Settings(), fetch=fetch, env={})
    for _ in range(3):
        with pytest.raises(WebError):
            wf.spot(*PAPHOS, cache_dir=tmp_path, budget=CallBudget(300))
    assert len(fetch.calls) == 1


def test_three_hours_sum_the_rain_and_keep_the_strongest_gust():
    t0 = ms(datetime(2026, 12, 4, 0, 0, tzinfo=timezone.utc))
    hourly = {"times": [], "t_ms": [t0 + k * 3_600_000 for k in range(7)],
              "models": {"m": {"cols": {"precipitation": [0, 0.5, 1.0, 0.2, None, None, 0.0],
                                        "wind_gusts_10m": [3, 9, 4, 5, 6, 7, 8],
                                        "temperature_2m": [10, 11, 12, 13, 14, 15, 16]}}}}
    hourly["times"] = [wall(t) for t in hourly["t_ms"]]
    out = _thin(hourly, 3)
    cols = out["models"]["m"]["cols"]
    assert [wall(t)[11:] for t in out["t_ms"]] == ["02:00", "05:00", "08:00"]  # 00, 03, 06 UTC
    assert cols["precipitation"] == [0, 1.7, 0.0]  # 0.5 + 1.0 + 0.2 over the three hours to 03 UTC
    assert cols["wind_gusts_10m"] == [3, 9, 8]
    assert cols["temperature_2m"] == [10, 13, 16]  # as at the column's hour


def test_times_are_read_as_instants_and_told_in_nicosia_time():
    raw = {"utc_offset_seconds": 7200, "hourly": {"time": ["2026-12-04T13:00"]}}
    assert instants(raw) == [ms(datetime(2026, 12, 4, 11, 0, tzinfo=timezone.utc))]
    assert wall(instants({"hourly": {"time": [1796335200]}})[0]) == "2026-12-04T00:00"
    # Summer time ends on 25 October 2026: the hours after still read right.
    assert wall(ms(datetime(2026, 10, 25, 1, 0, tzinfo=timezone.utc))) == "2026-10-25T03:00"


def test_the_cell_holds_the_point():
    key, lat, lon = spot_cell(*PAPHOS)
    assert key == "695_648" and (lat, lon) == (34.775, 32.425)
    assert abs(lat - PAPHOS[0]) <= 0.025 and abs(lon - PAPHOS[1]) <= 0.025


# -- where and what to call it ---------------------------------------------------------------------


@pytest.mark.parametrize(("lat", "lon", "name", "at_sea", "coastal"), [
    (34.9364, 32.8636, "Mount Olympos", False, False),
    (34.685, 33.033, "Limassol", False, True),
    (34.95, 34.12, "Off Cape Greco", True, True),
    (35.17, 33.36, "Over Nicosia", False, False),
    (34.99, 32.92, "Over Kakopetria", False, False),
    (34.605, 33.008, "Lady's Mile", True, True),
])
def test_a_spot_is_named_from_the_gazetteer(lat, lon, name, at_sea, coastal):
    d = P.describe(lat, lon)
    assert (d["name"], d["at_sea"], d["coastal"]) == (name, at_sea, coastal)


def test_the_base_areas_are_land_though_the_outline_leaves_them_out():
    d = P.describe(34.59, 32.98)  # the Akrotiri peninsula
    assert not d["at_sea"] and d["name"].startswith("Over ")


def test_ids_say_where_the_spot_is_inside_the_box():
    assert P.fc_id(34.935, 32.863) == "fc-34.93500-32.86300"
    assert P.parse("fc-34.93500-32.86300") == (34.935, 32.863)
    assert P.parse("fc-40.00000-32.86300") is None  # Turkey's mainland: outside the box
    assert P.parse("spot-35.17000-33.36000") is None


def test_places_are_found_by_name_and_other_names():
    assert [p["name"] for p in P.search("troo")][:2] == ["Troodos", "Mount Olympos"]
    assert P.search("olympus")[0]["name"] == "Mount Olympos"  # another name for it
    assert P.search("lady")[0] == {"id": "fc-34.60500-33.00800", "name": "Lady's Mile", "kind": "beach",
                                   "kind_label": "Beach", "lat": 34.605, "lon": 33.008}
    assert P.search("ayia")[0]["name"] == "Ayia Napa"  # the town before its marina
    assert P.search("") == [] and P.search("zzzz") == []
    assert gazetteer.named("Petra tou Romiou")["name"] == "Aphrodite's Rock"


def test_the_gazetteer_covers_the_coast_and_troodos():
    names = {p["name"] for p in gazetteer.places()}
    assert {"Paphos", "Limassol", "Larnaca", "Ayia Napa", "Protaras", "Polis", "Pissouri", "Kyrenia",
            "Troodos", "Platres" if "Platres" in names else "Pano Platres", "Kakopetria", "Prodromos"} <= names
    assert len(gazetteer.places()) == 510


# -- the sun and the moon ---------------------------------------------------------------------------


def test_the_moon_is_full_and_new_when_the_almanac_says():
    full = astro.moon_phase(datetime(2024, 1, 25, 17, 54, tzinfo=timezone.utc))
    new = astro.moon_phase(datetime(2024, 1, 11, 11, 57, tzinfo=timezone.utc))
    assert full["name"] == "Full moon" and full["lit"] > 0.99
    assert new["name"] == "New moon" and new["lit"] < 0.01
    assert astro.moon_phase(datetime(2024, 1, 18, 3, 53, tzinfo=timezone.utc))["name"] == "First quarter"


def test_a_day_has_its_sunrise_sunset_and_moon():
    d = astro.day_sky(date(2026, 12, 4), 35.17, 33.36)
    assert d["sunrise"] == "06:39" and d["sunset"] == "16:35"
    assert d["moon"]["name"] == "Waning crescent" and d["moon"]["moonrise"] < d["moon"]["moonset"]


# -- the table ----------------------------------------------------------------------------------------


def test_columns_go_hour_by_hour_for_two_days_then_every_third_hour():
    now = ms(datetime(2026, 12, 4, 13, 20, tzinfo=TZ))
    hourly = [now - now % 3_600_000 + k * 3_600_000 - 5 * 3_600_000 for k in range(120)]
    three = [t for t in hourly if t // 3_600_000 % 3 == 0]
    cols = table.column_times(hourly, three, 1, now)
    assert cols[0] == (now - now % 3_600_000, 1)  # the hour holding now
    ones = [t for t, span in cols if span == 1]
    assert (ones[-1] - ones[0]) / 3_600_000 >= 48 and ones[-1] // 3_600_000 % 3 == 0
    assert all(span == 3 for t, span in cols if t > ones[-1])
    threes = table.column_times(hourly, three, 3, now)
    assert threes[0][0] <= now < threes[1][0]  # the column holding now comes first


def test_the_table_for_paphos(tmp_path):
    sc, fetch = service(tmp_path)
    fc = sc.forecast(*PAPHOS, "ecmwf_ifs", 3)
    assert fc["id"] == "fc-34.75690-32.41480" and fc["name"] == "Over Paphos" and fc["coastal"]
    assert fc["height_m"] == 5 and fc["model"]["ground_m"] == 110 and fc["model"]["label"] == "ECMWF 9 km"
    # The forecast, the ground, the sea, the air, and the Paphos tide gauge (not Open-Meteo's).
    assert sorted(fetch.hosts()) == ["air-quality-api", "api", "api", "marine-api", "www"]
    assert fc["upstream"]["requests"] == 5 and fc["upstream"]["calls"] == pytest.approx(10.7)
    cols, rows = fc["columns"], fc["rows"]
    assert cols[0]["t"] == "2026-12-04T11:00" and all(c["span_h"] == 3 for c in cols)
    assert len(cols) == len(rows["wind"]) == len(rows["wave_h"]) == len(rows["uv"])
    assert cols[-1]["t"] <= fc["model"]["ends"]  # never past the model's last hour
    assert [c["night"] for c in cols[:3]] == [False, False, True]  # 11:00, 14:00, 17:00 (sunset 16:3x)
    assert all(v is not None for v in rows["wind"]) and all(0 <= d < 360 for d in rows["wind_dir"])
    assert rows["wave_h"][0] is not None and fc["sea"]["km"] == pytest.approx(4.9, abs=0.6)
    assert fc["has"] == {"sea": True, "air": True}
    assert any("off Paphos" in n for n in fc["notes"])
    assert fc["days"][0]["label"] == "Fri 4 Dec" and fc["days"][0]["water_c"] is not None
    assert fc["station"]["id"] == "met-PAPHOS" and fc["station"]["age_min"] == 12 and not fc["station"]["stopped"]
    assert {m["id"] for m in fc["models"]} == set(SPOT_MODELS)
    # Opened again, and with another model or step: nothing more upstream.
    for model, step in (("ecmwf_ifs", 3), ("icon_eu", 1), ("gfs_seamless", 3)):
        again = sc.forecast(*PAPHOS, model, step)
        assert again["upstream"]["requests"] == (1 if model != "ecmwf_ifs" and again["upstream"]["read"] == ["ground"] else 0)
    assert len([h for h in fetch.hosts() if h != "api"]) == 3


def test_the_hourly_table_ends_where_the_shorter_model_ends(tmp_path):
    sc, _ = service(tmp_path)
    fc = sc.forecast(*PAPHOS, "arpege_europe", 1)
    ones = [c for c in fc["columns"] if c["span_h"] == 1]
    assert 48 <= len(ones) <= 52
    assert fc["columns"][-1]["t"] <= fc["model"]["ends"]
    assert any(n.startswith("ARPEGE runs to") for n in fc["notes"])


def test_temperatures_move_to_the_spots_own_height(tmp_path):
    low, _ = service(tmp_path / "a", height=76.0)  # the height Open-Meteo answered for
    high, _ = service(tmp_path / "b", height=1076.0)  # a kilometre higher
    a, b = low.forecast(*PAPHOS, "ecmwf_ifs", 3), high.forecast(*PAPHOS, "ecmwf_ifs", 3)
    assert b["rows"]["temp"][0] == pytest.approx(a["rows"]["temp"][0] - 6.5, abs=0.11)
    assert all(d <= t for d, t in zip(b["rows"]["dew"], b["rows"]["temp"]) if d is not None and t is not None)
    assert any("own ground here is 110 m" in n for n in b["notes"])


def test_an_inland_spot_asks_nothing_of_the_sea(tmp_path):
    sc, fetch = service(tmp_path, height=1700.0)
    fc = sc.forecast(34.9364, 32.8636, "ecmwf_ifs", 3)
    assert "marine-api" not in fetch.hosts() and fc["sea"] is None and not fc["has"]["sea"]
    assert fc["name"] == "Mount Olympos"


def test_a_failed_forecast_says_what_to_try(tmp_path):
    sc, _ = service(tmp_path, fetch=FakeFetch(fail={"api"}))
    with pytest.raises(spotcast.SpotError, match="could not be loaded from ICON-EU 6 km. Try another model"):
        sc.forecast(*PAPHOS, "icon_eu", 3)


def test_a_failed_sea_leaves_the_rest_standing(tmp_path):
    sc, _ = service(tmp_path, fetch=FakeFetch(fail={"marine-api"}))
    fc = sc.forecast(*PAPHOS, "ecmwf_ifs", 3)
    assert fc["sea"] is None and fc["columns"] and any("sea forecast could not be loaded" in n for n in fc["notes"])


def test_over_the_hourly_cap_the_spot_waits(tmp_path):
    sc, _ = service(tmp_path, budget=CallBudget(5))
    with pytest.raises(spotcast.SpotError) as e:
        sc.forecast(*PAPHOS, "ecmwf_ifs", 3)
    assert e.value.status == 429


def test_outside_the_box_is_refused(tmp_path):
    sc, fetch = service(tmp_path)
    with pytest.raises(spotcast.SpotError) as e:
        sc.forecast(40.0, 32.0)
    assert e.value.status == 400 and not fetch.calls


# -- measured against forecast ----------------------------------------------------------------------


def _readings(sid, start, hours, wind, temp=12.0):
    out = []
    t = start
    while t < start + timedelta(hours=hours):
        out += [(sid, "wind_ms", ms(t), wind), (sid, "temperature_c", ms(t), temp), (sid, "wind_from_deg", ms(t), 300.0)]
        t += timedelta(minutes=10)
    return out


def test_the_verdict_says_how_far_off_the_forecast_runs():
    low = verify.verdict([(4.0, 6.0)] * 6, [], "Larnaca airport")
    assert low["text"] == "The forecast is running 2 m/s low today against Larnaca airport over the last six hours."
    high = verify.verdict([(7.5, 6.0)] * 4, [(15.0, 12.0)] * 4, "Paphos")
    assert high["text"].startswith("The forecast is running 1.5 m/s high today against Paphos, and 3 °C too warm")
    close = verify.verdict([(6.2, 6.0)] * 5, [], "Paphos")
    assert close["text"].startswith("The forecast is close today: within 0.2 m/s")
    assert verify.verdict([(1, 2)], [], "Troodos")["bias_ms"] is None


def test_measured_against_forecast_for_larnaca_airport(tmp_path):
    end = datetime(2026, 12, 4, 13, 0, tzinfo=TZ)
    readings = _readings("met-LCLK", end - timedelta(hours=20), 20, 3.0)
    measured = FakeMeasured(readings, newest=readings[-1][2])
    sc, fetch = service(tmp_path, measured=measured)
    v = sc.verify("met-LCLK", "ecmwf_ifs")
    assert fetch.hosts() == ["previous-runs-api"] and v["upstream"]["requests"] == 1
    p = fetch.calls[0][1]
    assert p["past_days"] == 1 and p["forecast_days"] == 2 and "temperature_2m_previous_day1" in p["hourly"]
    assert v["station"]["name"] == "Larnaca airport" and v["station"]["height_m"] == 3
    past = [f for f in v["forecast"] if f["past"]]
    ahead = [f for f in v["forecast"] if not f["past"]]
    assert past and ahead and all(f["ms"] <= ms(end) for f in past)
    assert all(h["peak"] == 3.0 for h in v["hours"] if h["wind"] is not None)
    assert v["hours"][0]["wind"] is None  # before the readings began: a gap, not a guess
    assert v["verdict"]["hours"] == 6 and v["verdict"]["bias_ms"] is not None
    assert v["stopped"] is None
    assert sc.verify("met-LCLK", "ecmwf_ifs")["upstream"]["requests"] == 0


def test_a_station_that_stopped_says_since_when(tmp_path):
    measured = FakeMeasured([], newest=ms(datetime(2026, 12, 4, 9, 40, tzinfo=TZ)))
    sc, _ = service(tmp_path, measured=measured)
    v = sc.verify("met-TROODOS")
    assert v["stopped"]["text"] == "No reports since 09:40"
    assert v["verdict"]["text"].startswith("Too few hours measured at Troodos")


def test_verify_knows_only_weather_stations(tmp_path):
    sc, _ = service(tmp_path)
    with pytest.raises(spotcast.SpotError) as e:
        sc.verify("met-NOWHERE")
    assert e.value.status == 404


# -- the island's stations ------------------------------------------------------------------------------


def test_the_met_file_holds_the_whole_island():
    stations, readings = S.parse_met(MET.read_bytes(), float("inf"))
    assert len(stations) == 55 and stations["LCLK"].name == "Larnaca airport"  # 54 on 4 December
    assert stations["CAVO_GRECO"].name == "Cape Greco" and stations["AKAMAS"].name == "Akamas"
    by = {(sid, k): v for sid, k, _, v in readings}
    assert by[("met-LCLK", "wind_ms")] == pytest.approx(4.7 * 0.514444, abs=0.01)  # at runway 22
    assert by[("met-LCLK", "wind_from_deg")] == 306
    assert ("met-LEFKOSIA", "wind_ms") not in by  # no mast, no runway: no wind
    near, _ = S.parse_met(MET.read_bytes())
    assert sorted(near) == ["ATHALASSA", "KEPNIC", "LEFKOSIA", "MAMMARI", "VISITOR"]


class _Http:
    def __init__(self):
        self.body = MET.read_bytes()

    def __call__(self, url, *, user_agent, headers=None, data=None, timeout=30):
        if "dom.org.cy" in url:
            return S.Response(200, self.body, {"etag": "x"})
        raise RuntimeError("not here")


def test_the_island_is_kept_and_nicosia_reads_its_five(tmp_path):
    m = S.Measured(Settings(), None, http_get=_Http(), cache_dir=tmp_path,
                   now=lambda: datetime(2026, 11, 27, 22, 5, tzinfo=TZ))
    assert m.refresh_met() > 400
    assert len(m.island_stations()) == 55
    assert {s.code for s in m.stations("weather_station")} == {"ATHALASSA", "KEPNIC", "LEFKOSIA", "MAMMARI", "VISITOR"}
    assert len(m.readings_at(None, "weather_station")) == 5
    assert m.station("met-TROODOS").name == "Troodos"
    s, d = m.nearest_on_island(34.9239, 32.8817)  # Troodos square
    assert s.code == "TROODOS" and d < 2000
    s, _ = m.nearest_on_island(35.17, 33.36)  # Lefkosia has no wind: the nearest with one
    assert s.code != "LEFKOSIA"
    assert m.newest_of("met-TROODOS") == ms(datetime(2026, 11, 27, 22, 0, tzinfo=TZ))
    row = m.readings_at(None, only=[m.station("met-TROODOS")])[0]
    assert row["known"] and "wind_ms" in row["readings"]


# -- the entity kind and the routes -----------------------------------------------------------------------


@pytest.fixture
def shared(tmp_path):
    sc, fetch = service(tmp_path)
    spotcast.use(sc)
    yield sc, fetch
    spotcast.use(None)


def test_the_forecast_kind_names_the_spot_and_says_its_weather(shared):
    ents = E.Entities(None)
    e = ents.get("fc-34.75690-32.41480")
    assert e["kind"] == "forecast" and e["kind_label"] == "Spot forecast" and e["name"] == "Over Paphos"
    assert e["state"]["label"].endswith("m/s") or "gusts" in e["state"]["label"]
    assert e["center"] == [32.4148, 34.7569]
    assert any(r["id"] == "met-PAPHOS" for r in e["relations"])
    assert {a["label"] for a in e["attributes"]} >= {"Height", "Ground in ECMWF 9 km", "Waves"}
    model = E.for_model(e)
    assert model["forecast"]["model"] == "ECMWF 9 km" and len(model["forecast"]["next_hours"]) == 9
    s = ents.series("fc-34.75690-32.41480")
    assert s["metric"] == "wind_ms" and len(s["points"]) >= 24
    with pytest.raises(E.EntityNotFound):
        ents.get("fc-45.00000-32.00000")


def test_the_routes(shared):
    sc, fetch = shared
    app = FastAPI()
    app.include_router(routes.router)
    app.state.agent = SimpleNamespace(settings=Settings(), weather_forecast=sc.weather,
                                      environment=SimpleNamespace(measured=sc.measured), city=None, terrain=None)
    c = TestClient(app)
    r = c.get("/api/forecast/spot", params={"id": "fc-34.75690-32.41480", "model": "ecmwf_ifs", "step": 3})
    assert r.status_code == 200 and r.json()["columns"]
    assert c.get("/api/forecast/spot", params={"lat": 34.7569, "lon": 32.4148, "step": 2}).status_code == 400
    assert c.get("/api/forecast/spot", params={"id": "fc-50.00000-32.00000"}).status_code == 400
    assert c.get("/api/forecast/spot").status_code == 400
    places = c.get("/api/forecast/places", params={"q": "lady"}).json()["places"]
    assert places[0]["name"] == "Lady's Mile"
    v = c.get("/api/forecast/verify", params={"station": "met-LCLK"})
    assert v.status_code == 200 and v.json()["verdict"]["text"]
    assert c.get("/api/forecast/verify", params={"station": "met-NOPE"}).status_code == 404


def test_the_cache_keeps_a_failure_a_minute_then_asks_again(tmp_path):
    t = [0.0]
    c = Cached(3600, tmp_path, clock=lambda: t[0])
    calls = []

    def bad():
        calls.append(1)
        raise WebError("down")

    for _ in range(2):
        with pytest.raises(WebError):
            c.get("k", bad)
    t[0] = 61
    assert c.get("k", lambda: {"ok": 1}) == ({"ok": 1}, False)
    assert c.get("k", bad) == ({"ok": 1}, True) and len(calls) == 1


def test_the_research_shapes_read_too():
    """The research's recorded answers: ISO times at a fixed offset, the wind in knots, other
    models; the marine answer for six towns at once; past runs for two models."""
    raw = load("spot_paphos_4models.json")
    from chatbot.weather_forecast import _spot_payload

    p = _spot_payload(raw, ("ecmwf_ifs", "icon_seamless"), PAPHOS, "x")
    assert p["times"][0] == "2026-12-04T00:00" and p["t_ms"][1] - p["t_ms"][0] == 3 * 3_600_000
    kn = raw["hourly"]["wind_speed_10m_ecmwf_ifs"][0]
    assert p["models"]["ecmwf_ifs"]["cols"]["wind_speed_10m"][0] == pytest.approx(kn * 0.514444, abs=0.01)
    from chatbot.spotcast.sea_air import rows

    towns = load("marine_6towns_best.json")
    assert rows(towns[0])["2026-12-04T00:00"]["wave_height"] == towns[0]["hourly"]["wave_height"][0]
    air = rows(load("air_nicosia_cams_global.json"))
    assert len(air) == 168 and "uv_index" in next(iter(air.values()))
    prev = load("prevruns_lclk.json")
    assert "temperature_2m_previous_day1_ecmwf_ifs" in prev["hourly"]


def test_the_clock_moment_says_where_it_falls(shared):
    from chatbot.spotcast.kind import forecast_at

    ents = E.Entities(None)
    e = ents.get("fc-34.75690-32.41480")
    now = NOW  # the spot's own clock, never the machine's
    ahead = forecast_at(ents, e, now + timedelta(days=1, hours=2))["moment"]
    assert ahead["applies"] and ahead["known"] and ahead["note"] == "The table marks it with an outline."
    assert ahead["label"] == "Sat 5 Dec, 15:00"  # as the clock writes it, not "Sat 05 Dec 2026 15:00"
    assert forecast_at(ents, e, datetime(2027, 1, 2, 9, 30, tzinfo=TZ))["moment"]["label"] == "Sat 2 Jan 2027, 09:30"
    assert forecast_at(ents, e, now - timedelta(days=1))["moment"]["note"].startswith("This is the forecast from now on")
    assert forecast_at(ents, e, now + timedelta(days=9))["moment"]["note"] == "That is past the end of this forecast."
    assert E.AT_RESOLVERS["forecast"] is forecast_at
