"""Snow on Troodos (chatbot/snow, docs/snow.md), offline: the wet bulb rule on a table, an hour of
snow as forecast frames in the pack format (tests/snow_fake.py), the stations' readings in the Met
file's shape for a cold wet hour and a cold dry one, the three states, both routes, the run's
index and the chat's tool. Every moment comes from the fixtures, never the machine's clock."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import snow_fake
from chatbot.environment import stations as S
from chatbot.fields.read import iso
from chatbot.fields.service import Fields
from chatbot.memory import Memory
from chatbot.settings import Settings
from chatbot.snow import rule
from chatbot.snow.service import PLACES, Snow

FIX = Path(__file__).parent / "fixtures" / "snow"
TZ = ZoneInfo("Asia/Nicosia")
HOUR = snow_fake.FRAMES[0]  # 6 Dec 2026, 12:00 UTC: the hour of snow
NOW = HOUR + 5 * 60
OLYMPOS = (34.9364, 32.8636)
NICOSIA = (35.1700, 33.3600)
PLATRES = (34.88862, 32.86486)


# -- the rule ------------------------------------------------------------------------------------


# (air °C, dew point °C, height m, wet bulb °C within 0.15): the psychrometric wet bulb
# (WMO-No. 8, Annex 4.B), which sits a little above Stull's sea level fit in moist air.
WET_BULB_TABLE = [
    (20.0, 9.27, 0, 13.84),  # 20 °C at 50 %: 13.7 by Stull (2011), 13.8 psychrometric
    (0.0, 0.0, 0, 0.0),  # saturated: the wet bulb is the air
    (5.0, 5.0, 1500, 5.0),
    (2.0, -2.0, 0, 0.44),
    (2.0, -2.0, 1700, 0.25),  # lower pressure on the mountain: a little colder
    (3.0, -5.0, 1700, -0.28),  # dry air: snow reaches the ground at 3 °C
    (1.5, 1.0, 1700, 1.27),
]


@pytest.mark.parametrize("t, td, z, tw", WET_BULB_TABLE)
def test_the_wet_bulb_table(t, td, z, tw):
    assert rule.wet_bulb(t, td, rule.pressure_hpa(z)) == pytest.approx(tw, abs=0.15)
    assert td - 1e-6 <= rule.wet_bulb(t, td, rule.pressure_hpa(z)) <= t + 1e-6


# (air, dew point, height, precipitation mm/h) -> snow?
RULE_TABLE = [
    (0.5, -1.0, 1700, 1.0, True),
    (3.0, -5.0, 1700, 1.0, True),  # dry air
    (3.0, 2.0, 1700, 1.0, False),  # wet air at 3 °C: rain
    (1.3, 0.3, 1700, 1.0, True),  # the wet bulb is just under 1 °C
    (1.8, 1.4, 1700, 1.0, False),  # just over
    (-3.0, -4.0, 1900, 0.05, False),  # cold, but nothing falls
    (9.0, 7.0, 150, 5.0, False),  # Nicosia in a winter storm: rain
]


@pytest.mark.parametrize("t, td, z, p, snow", RULE_TABLE)
def test_the_snow_rule_table(t, td, z, p, snow):
    assert rule.snows(rule.wet_bulb(t, td, rule.pressure_hpa(z)), p) is snow
    assert (rule.rate_cm_h(p, snow) > 0) is snow


def test_the_snow_line_is_where_the_wet_bulb_is_one_degree():
    line = rule.snow_line(10.55 - 0.0065 * 150, 9.55 - 0.0065 * 150, 150)
    assert 1300 < line < 1500
    assert rule.wet_bulb_at(9.575, 8.575, 150, line) == pytest.approx(1.0, abs=0.01)
    assert rule.snow_line(-2, -3, 0) == 0  # snow to the sea
    assert np.isnan(rule.snow_line(38, 30, 0))  # no snow within any mountain's reach (above 4,500 m)


def test_a_station_says_snow_only_with_a_wet_gauge_in_cold_air():
    assert rule.measured_snow(-1.2, 0.8) is True
    assert rule.measured_snow(1.5, 0.1) is True
    assert rule.measured_snow(2.5, 0.8) is False  # rain
    assert rule.measured_snow(-1.0, 0.0) is None  # never "not snowing" from a dry gauge alone
    assert rule.measured_snow(None, 0.4) is None


def test_the_rate_is_open_meteos_ratio():
    assert rule.rate_cm_h(10.0, True) == pytest.approx(7.0)  # 7 cm of snow for 10 mm of water
    assert rule.rate_cm_h(10.0, False) == 0


# -- an hour of snow -------------------------------------------------------------------------------


def met_from(name: str):
    class Http:
        def __call__(self, url, *, user_agent, headers=None, data=None, timeout=30.0):
            return S.Response(200, (FIX / name).read_bytes(), {})
    return Http()


def measured_with(tmp_path, name: str | None, now: int = NOW):
    if name is None:
        return None
    when = datetime.fromtimestamp(now, tz=timezone.utc)
    m = S.Measured(Settings(), Memory(tmp_path / f"{name}.duckdb"), http_get=met_from(name),
                   cache_dir=tmp_path / f"cache-{name}", now=lambda: when)
    assert m.refresh_met() > 0
    # The hour's readings must be in the memory (a busy memory keeps them for its next try).
    for _ in range(50):
        if m._flush():
            break
        time.sleep(0.1)
    return m


def snow_for(tmp_path, met: str | None = None, now: int = NOW, run: bool = True) -> Snow:
    if run:
        snow_fake.write_run()
    f = Fields(Settings(), background=False, now=lambda: now)
    return Snow(f, measured_with(tmp_path, met, now), now=lambda: now)


def test_the_hour_of_snow_falls_above_the_snow_line_and_rains_below(tmp_path):
    a = snow_for(tmp_path).answer(HOUR)
    assert a["state"] == "snowing" and a["basis"] == "modelled" and a["forecast"] is False
    assert 1300 <= a["snow_line_m"] <= 1500
    assert a["summary"].startswith("Snowing on Troodos above 1,")
    places = {p["id"]: p for p in a["places"]}
    assert places["olympos"]["snowing"] and places["olympos"]["elevation_m"] == 1952
    assert places["troodos_square"]["snowing"] and places["troodos_square"]["rate_cm_h"] > 1
    assert not places["pano_platres"]["snowing"] and not places["kakopetria"]["snowing"]  # rain in Platres
    assert {e["kind"] for e in a["evidence"]} >= {"model"}
    assert "open_meteo_bucket" in a["sources"] and "model_ecmwf_ifs" in a["sources"]


def test_the_mask_holds_snow_only_above_the_line_and_nothing_over_nicosia(tmp_path):
    m = snow_for(tmp_path).answer(HOUR)["mask"]
    w, s, e, n = m["bbox"]
    assert len(m["rate_cm_h_x100"]) == m["nx"] * m["ny"] == len(m["above_m"]) == len(m["ground_m"])
    assert w < OLYMPOS[1] < e and s < OLYMPOS[0] < n
    assert not (w <= NICOSIA[1] <= e and s <= NICOSIA[0] <= n)  # the city is outside the snow's box
    rate = np.array(m["rate_cm_h_x100"]).reshape(m["ny"], m["nx"])
    above = np.array(m["above_m"]).reshape(m["ny"], m["nx"])
    ground = np.array(m["ground_m"]).reshape(m["ny"], m["nx"])
    snow = (rate > 0) & (above >= 0)
    assert snow.any() and ground[snow].min() >= 1250  # nothing below the snow line
    assert (ground[(rate > 0) & (above < 0)] < 1500).all()
    # The edge is the terrain's: above is the ground less the snow line, to within its quantum.
    line = (ground - above)[snow]
    assert line.std() < 60


def test_the_point_route_agrees_with_the_mask(tmp_path):
    sn = snow_for(tmp_path)
    m = sn.answer(HOUR)["mask"]
    rate = np.array(m["rate_cm_h_x100"]).reshape(m["ny"], m["nx"])
    above = np.array(m["above_m"]).reshape(m["ny"], m["nx"])
    w, s, e, n = m["bbox"]
    agree = total = 0
    for r in range(0, m["ny"], 3):
        for c in range(0, m["nx"], 3):
            lat, lon = n - r * m["step"], w + c * m["step"]
            p = sn.at_point(lat, lon, HOUR)
            if p["snowing"] is None:
                continue
            total += 1
            agree += p["snowing"] == bool(rate[r, c] > 0 and above[r, c] >= 0)
    assert total > 20 and agree / total >= 0.95  # the odd cell right on the line may differ


def test_a_cold_wet_hour_at_the_square_is_measured(tmp_path):
    a = snow_for(tmp_path, "met_cold_wet.xml").answer(None)
    assert a["now"] and a["state"] == "snowing" and a["basis"] == "measured"
    assert a["basis_words"] == "measured at Troodos square: -1.2 °C, 0.8 mm in the last hour"
    sq = next(p for p in a["places"] if p["id"] == "troodos_square")
    assert sq["basis"] == "measured" and sq["temperature_c"] == -1.2 and sq["snowing"]
    st = {e["id"]: e for e in a["evidence"] if e["kind"] == "station"}
    assert st["met-TROODOS"]["says"] is True and st["met-PRODROMOS"]["says"] is True
    assert "met-LEFKOSIA" not in st  # only the mountain stations
    assert "met_stations" in a["sources"]


def test_a_cold_dry_hour_is_the_models_snow_with_a_word_on_the_gauge(tmp_path):
    a = snow_for(tmp_path, "met_cold_dry.xml").answer(None)
    assert a["state"] == "snowing" and a["basis"] == "modelled"
    assert "dry gauge, which may not catch snow" in a["basis_words"]
    st = {e["id"]: e for e in a["evidence"] if e["kind"] == "station"}
    assert st["met-TROODOS"]["says"] is None  # never "not snowing" from the gauge


def test_a_warm_station_overrules_the_models_snow(tmp_path):
    # The real Met file of 27 Nov 2026: the square at 8.5 °C. Laid over the hour of snow.
    xml = (Path(__file__).parent / "fixtures" / "stations" / "met_cydom.xml").read_text("utf-8")
    xml = xml.replace("2026-11-27 22:00", "2026-12-06 14:00")
    (tmp_path / "warm.xml").write_text(xml, encoding="utf-8")
    snow_fake.write_run()
    f = Fields(Settings(), background=False, now=lambda: NOW)
    m = S.Measured(Settings(), Memory(tmp_path / "w.duckdb"), http_get=lambda url, **k: S.Response(200, xml.encode(), {}),
                   cache_dir=tmp_path / "cw", now=lambda: datetime.fromtimestamp(NOW, tz=timezone.utc))
    m.refresh_met()
    a = Snow(f, m, now=lambda: NOW).answer(None)
    assert a["state"] == "not_snowing" and a["basis"] == "measured"
    assert "too warm for snow" in a["basis_words"] and a["mask"] is None


def test_a_forecast_moment_is_labelled_and_a_moment_without_data_is_unknown(tmp_path):
    sn = snow_for(tmp_path, now=HOUR - 2 * 86400)
    a = sn.answer(HOUR)
    assert a["forecast"] and a["state"] == "snowing" and a["summary"].startswith("Snow forecast on Troodos")
    assert a["basis_words"].startswith("forecast by ECMWF")
    gone = sn.answer(HOUR + 10 * 86400)
    assert gone["state"] == "unknown" and gone["basis"] is None and gone["mask"] is None


def test_nothing_held_is_unknown_never_a_guess(tmp_path):
    a = snow_for(tmp_path, run=False).answer(None)
    assert a["state"] == "unknown" and a["places"][0]["snowing"] is None
    assert "holds no station readings" in a["basis_words"]


def test_the_trial_is_marked_and_shaped_as_an_answer(tmp_path):
    a = snow_for(tmp_path, run=False).answer(None, trial="troodos")
    assert a["trial"] and a["state"] == "snowing" and a["basis"] == "trial" and a["snow_line_m"] == 1400
    assert a["mask"]["nx"] > 10 and a["summary"] == "Trying snow on Troodos above 1,400 m"


def test_the_runs_index_says_which_frames_snow(tmp_path):
    sn = snow_for(tmp_path)
    idx = sn.run_index()
    assert idx["snows"] and idx["frames_snowing"] == 2 and idx["frames"][0]["valid"] == iso(HOUR)
    assert idx["frames"][0]["max_rate_cm_h"] == pytest.approx(1.4, abs=0.05)
    assert sn.run_index() == idx  # kept beside the run


# -- the routes ------------------------------------------------------------------------------------


def app_for(sn: Snow) -> TestClient:
    from chatbot.routes import snow as route

    app = FastAPI()
    app.include_router(route.router)
    sn.f.snow_service = sn
    app.state.agent = SimpleNamespace(settings=Settings(), fields=sn.f,
                                      environment=SimpleNamespace(measured=sn.measured))
    return TestClient(app)


def test_the_routes_answer_in_their_shapes(tmp_path):
    client = app_for(snow_for(tmp_path, "met_cold_wet.xml"))
    r = client.get("/api/snow")
    assert r.status_code == 200 and r.headers["cache-control"] == "public, max-age=60"
    body = r.json()
    assert {"at", "state", "basis", "snow_line_m", "places", "evidence", "sources", "mask"} <= set(body)
    assert set(body["places"][0]) >= {"id", "name", "lat", "lon", "elevation_m", "snowing", "rate_cm_h", "basis",
                                      "temperature_c"}
    p = client.get("/api/snow/at", params={"lat": 34.9245, "lon": 32.8815}).json()
    assert set(p) >= {"snowing", "rate_cm_h", "basis", "snow_line_m"}
    assert p["snowing"] is True and p["basis"] == "measured"
    nic = client.get("/api/snow/at", params={"lat": NICOSIA[0], "lon": NICOSIA[1], "at": iso(HOUR)}).json()
    assert nic["snowing"] is False and nic["basis"] == "modelled"
    past = client.get("/api/snow", params={"at": iso(HOUR - 3 * 86400)}).json()
    assert past["state"] == "unknown"
    assert client.get("/api/snow", params={"at": "soon"}).status_code == 400
    assert client.get("/api/snow", params={"trial": "everywhere"}).status_code == 400
    assert client.get("/api/snow/at", params={"lat": 40, "lon": 20}).status_code == 400
    run = client.get("/api/snow/run").json()
    assert run["snows"] is True


def test_the_routes_wait_for_the_first_run(tmp_path):
    client = app_for(snow_for(tmp_path, run=False))
    assert client.get("/api/snow/run").status_code == 503


# -- the shared fixture: what the page's flakes rest on ------------------------------------------------


def shared_fixture(sn: Snow) -> dict:
    """The answer for the hour of snow and the point route at a few places, which the page's
    tests read (chatbot/web/tests/snow.test.ts) to prove its sampler agrees with the server."""
    a = sn.answer(HOUR)
    pts = [(OLYMPOS[0], OLYMPOS[1]), (34.9245, 32.8815), (PLATRES[0], PLATRES[1]), (34.95, 32.83),
           (34.985, 32.90), (34.93, 32.95), (NICOSIA[0], NICOSIA[1])]
    return {"answer": {k: a[k] for k in ("at", "state", "basis", "snow_line_m", "mask")},
            "points": [{"lat": la, "lon": lo, **{k: v for k, v in sn.at_point(la, lo, HOUR).items() if k != "at"}}
                       for la, lo in pts]}


def test_the_shared_fixture_is_what_the_server_says(tmp_path):
    got = shared_fixture(snow_for(tmp_path))
    path = FIX / "answer_hour.json"
    if not path.exists():  # written once; a change to the rule shows here
        path.write_text(json.dumps(got, separators=(",", ":")), encoding="utf-8")
    assert json.loads(path.read_text("utf-8")) == json.loads(json.dumps(got))


def test_places_are_the_gazetteers():
    from chatbot import gazetteer

    named = {p["name"]: p for p in gazetteer.places()}
    for pid, name, lat, lon in PLACES:
        if name in ("Mount Olympos", "Troodos square"):
            continue
        assert abs(named[name]["lat"] - lat) < 1e-4 and abs(named[name]["lon"] - lon) < 1e-4





# -- the chat's tool -------------------------------------------------------------------------------


def tool_ctx(sn: Snow, events: list, now: int):
    from chatbot.store import SessionStore
    from chatbot.tools.base import ToolContext

    sn.f.snow_service = sn
    clock = SimpleNamespace(now=lambda: datetime.fromtimestamp(now, tz=timezone.utc))
    env = SimpleNamespace(measured=sn.measured)
    return ToolContext(Settings(), clock, None, None, SessionStore(), events.append, "c1", fields=sn.f,
                       environment=env)


def run(ctx, args):
    from chatbot.tools.registry import run_tool

    res, err = run_tool(ctx, "get_snow", args)
    assert not err, res
    return res


def test_get_snow_answers_yes_with_its_basis_a_layer_a_chart_and_a_flight(tmp_path):
    events: list = []
    sn = snow_for(tmp_path, "met_cold_wet.xml")
    res = run(tool_ctx(sn, events, NOW), {})
    assert res["state"] == "snowing" and res["basis"] == "measured"
    assert res["basis_words"].startswith("measured at Troodos square: -1.2 °C")
    assert res["troodos_square"]["temperature_c"] == -1.2 and res["troodos_square"]["measured"]
    assert res["spoken"].startswith("Yes, snow on Troodos above")
    shows = [e for e in events if e.get("action") == "show_layer"]
    assert shows and shows[0]["layer"]["style"] == "area" and shows[0]["layer"]["ref"] == res["layer_ref"]
    views = [e for e in events if e.get("action") == "view"]
    assert views and views[0]["view"]["name"] == "above Troodos" and views[0]["view"]["toward"]["name"]
    assert res["data_ref"] and res["hours_ahead"]["rows"] == 4  # two frames, two places


def test_get_snow_says_no_with_the_squares_temperature(tmp_path):
    # The real Met file: the square at 8.5 °C on 27 Nov 2026, a run with nothing falling.
    xml = (Path(__file__).parent / "fixtures" / "stations" / "met_cydom.xml").read_bytes()
    t = int(datetime(2026, 11, 27, 22, 5, tzinfo=TZ).timestamp())
    f = Fields(Settings(), background=False, now=lambda: t)
    m = S.Measured(Settings(), Memory(tmp_path / "n.duckdb"), http_get=lambda url, **k: S.Response(200, xml, {}),
                   cache_dir=tmp_path / "cn", now=lambda: datetime.fromtimestamp(t, tz=timezone.utc))
    m.refresh_met()
    events: list = []
    res = run(tool_ctx(Snow(f, m, now=lambda: t), events, t), {"fly": False})
    assert res["state"] == "not_snowing" and res["basis"] == "measured"
    assert res["troodos_square"]["temperature_c"] == 8.5 and res["troodos_square"]["measured"]
    assert "too warm for snow even at the summit" in res["basis_words"]
    assert res["spoken"] == "No snow on Troodos; Troodos square measures 8.5 degrees."
    assert not [e for e in events if e.get("action") == "view"]


def test_get_snow_over_a_range_finds_the_first_snowy_hour_and_moves_the_clock(tmp_path):
    events: list = []
    sn = snow_for(tmp_path, now=HOUR - 86400)
    a = datetime.fromtimestamp(HOUR - 6 * 3600, tz=timezone.utc).astimezone(TZ).strftime("%Y-%m-%dT%H:%M")
    b = datetime.fromtimestamp(HOUR + 6 * 3600, tz=timezone.utc).astimezone(TZ).strftime("%Y-%m-%dT%H:%M")
    res = run(tool_ctx(sn, events, HOUR - 86400), {"from": a, "to": b, "fly": False})
    assert res["range"]["snowy_hours"] == 2 and res["range"]["first_snow"].endswith("14:00")
    assert res["forecast"] and res["state"] == "snowing"
    clock = [e for e in events if e.get("action") == "clock"]
    assert clock and clock[0]["at"].endswith("T14:00")


def test_forecast_tools_follow_the_same_rule():
    from chatbot.tools import forecast as F

    f, extra = F.field_of("snow")
    assert f.id == "temperature" and "snowfall" in extra["overlays"]
    row = {"temp_c": 0.5, "dew_c": -1.0, "rain_mm": 3.0, "span_h": 3}
    assert F.snow_of_row(row, 1700) == pytest.approx(2.1)  # 1 mm an hour of water, 0.7 cm an hour
    assert F.snow_of_row({**row, "temp_c": 6.0, "dew_c": 4.0}, 1700) == 0
    assert F.snow_of_row({**row, "dew_c": None}, 1700) is None
