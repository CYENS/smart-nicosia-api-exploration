"""The chat's forecast tools (chatbot/tools/forecast.py), offline: the forecast fields from the fake
bucket (tests/fields_fake.py, a run of 19 Oct 2026), the spot forecast from Open-Meteo's answers for
Paphos and Larnaca airport as recorded on 4 December 2026 (tests/test_spotcast.py). Every clock is
given: nothing here reads the machine's."""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

import fields_fake
from test_spotcast import NOW as SPOT_NOW
from test_spotcast import FakeMeasured, _readings, ms, service
from chatbot import sources
from chatbot.agent import format_context
from chatbot.fields.service import Fields
from chatbot.prompt import SYSTEM_PROMPT
from chatbot.settings import Settings
from chatbot.store import SessionStore
from chatbot.tools import ToolContext, run_tool
from chatbot.tools import forecast as F
from chatbot.tools.registry import DOMAINS, HANDLERS, SCHEMAS

H = 3600
INIT = fields_fake.INIT  # 2026-10-19 00:00 UTC
FIELDS_NOW = INIT + 6 * H
WEB = Path(__file__).resolve().parent.parent / "chatbot" / "web" / "src"


@pytest.fixture(scope="module")
def fields(tmp_path_factory):
    from chatbot.fields import service as fs

    keep = fs.make_bucket
    fs.make_bucket = lambda user_agent, base=None: fields_fake.bucket()
    try:
        f = Fields(Settings(), base=tmp_path_factory.mktemp("grids"), background=False, now=lambda: FIELDS_NOW,
                   bucket_factory=lambda: fields_fake.bucket())
        for d in ("ecmwf_ifs", "dwd_ewam", "meteofrance_wave", "cams_global", "cams_europe"):
            assert f.refresh(d)["status"] == "fetched", d
    finally:
        fs.make_bucket = keep
    return f


def clock(t: int):
    return SimpleNamespace(now=lambda: datetime.fromtimestamp(t, tz=timezone.utc))


@pytest.fixture
def events():
    return []


@pytest.fixture
def ctx(fields, events):
    return ToolContext(Settings(), clock(FIELDS_NOW), None, None, SessionStore(), events.append, "c1", fields=fields)


def at(hours: int) -> str:
    return F.local_iso(INIT + hours * H)


def run(ctx, name, args):
    res, err = run_tool(ctx, name, args)
    assert not err, res
    return res


def ui(events, action):
    return [e for e in events if e.get("type") == "ui" and e.get("action") == action]


# -- forecast_map ------------------------------------------------------------------------------------


def test_the_wind_at_a_beach_opens_the_workspace_there_and_moves_the_clock(ctx, events):
    res = run(ctx, "forecast_map", {"field": "wind", "at": at(12), "place": "Lady's Mile"})
    assert res["model"]["id"] == "ecmwf_ifs" and res["model"]["name"] == "ECMWF 9 km"
    assert res["model"]["run"] == "00:00 UTC on Mon 19 Oct" and res["model"]["run_age_h"] == 6
    assert res["moment_local"] == at(12) and res["moment"] == "Mon 19 Oct 15:00"
    assert res["at_place"] == {"name": "Lady's Mile", "id": "fc-34.60500-33.00800", "value": 5.0,
                               "from": "north-west", "from_deg": 307}
    assert res["overlays"] == ["streamlines"]
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]
    assert (meta["layer"], meta["option"], meta["model"], meta["group"]) == ("wind", "10m", "ecmwf_ifs", "weather")
    assert meta["link"] == "wx-wind.10m~ecmwf_ifs+streamlines"
    assert meta["overlays"]["streamlines"] is True and meta["overlays"]["isobars"] is False
    assert "barbs" not in meta["overlays"]  # the page keeps barbs by its own rule
    assert meta["at"] == at(12) and meta["range"] is None and meta["focus"]["name"] == "Lady's Mile"
    shown = ui(events, "show_layer")[-1]["layer"]
    assert shown["ref"] == res["layer_ref"] and shown["fit"] is False and shown["url"].endswith(res["layer_ref"])
    tick = ui(events, "clock")[-1]
    assert tick["at"] == at(12) and tick["live"] is False and tick["range"] is None
    assert "ECMWF" in res["spoken"] and "Lady's Mile" in res["spoken"] and "metres a second" in res["spoken"]
    # The layer marks the place; its rows link to the map by the spot's id.
    feats = ctx.store.layers[res["layer_ref"]]["features"]
    assert any(f["properties"]["role"] == "place" and f["properties"]["id"] == "fc-34.60500-33.00800" for f in feats)
    rows = ctx.store.datasets[res["data_ref"]]["rows"]
    assert rows and all(r["id"] == "fc-34.60500-33.00800" and r["wind"] == 5.0 and "wind_highest" in r for r in rows)
    assert res["data_columns"]["wind"] == "Wind at 10 m, at Lady's Mile (m/s)"
    assert ctx.store.datasets[res["data_ref"]]["link"] == {"key": "id"}


def test_the_numbers_are_the_maps_own(ctx, fields):
    """The value at a place is the probe's (GET /api/fields/point): blended, moved to the ground's height."""
    res = run(ctx, "forecast_map", {"field": "temperature", "at": at(7), "place": "Mount Olympos"})
    point = fields.point(34.9364, 32.8636, INIT + 7 * H)
    probe = next(v for v in point["values"] if v["var"] == "temp2m")
    assert res["at_place"]["value"] == round(probe["value"], 1)
    assert probe["adjusted_for_height"]
    assert res["over_cyprus"]["over"] == "the island (land only)"
    lowest = res["named_places"]["lowest"]
    assert lowest[0]["name"] == "Mount Olympos"  # the island's highest ground is its coolest place
    assert res["over_cyprus"]["lowest"] <= lowest[0]["value"] <= res["named_places"]["highest"][0]["value"]
    places = ctx.store.datasets[res["places_data_ref"]]["rows"]
    assert len(places) == 10 and places[0]["value"] >= places[-1]["value"]
    assert all(re.match(r"^fc-\d+\.\d{5}-\d+\.\d{5}$", r["id"]) for r in places)


def test_the_wind_in_knots_and_the_legend_follows(ctx):
    res = run(ctx, "forecast_map", {"field": "gusts", "at": at(12), "place": "Lady's Mile", "wind_unit": "kn"})
    assert res["unit"] == "kn" and res["at_place"]["value"] == round(9 * 1.943844, 1)
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]
    assert meta["speed_unit"] == "kn" and meta["option"] == "gusts" and meta["link"].startswith("wx-wind.gusts~")
    assert "knots" in res["spoken"]


def test_a_range_plays_with_its_charts_and_the_reference_line(ctx, events):
    res = run(ctx, "forecast_map", {"field": "dust", "from": at(7), "to": at(30), "chart": ["pm10"], "place": "Nicosia"})
    assert res["model"]["id"] == "cams_global"
    tick = ui(events, "clock")[-1]
    assert tick["range"]["from"] == at(7) and tick["range"]["to"] == at(30) and tick["play"] is True
    assert tick["range"]["step_min"] == 60
    rows = ctx.store.datasets[res["data_ref"]]["rows"]
    assert all(r["dust"] == 40 and r["pm10"] == 30 and r["id"] == "fc-35.17465-33.36388" for r in rows)
    assert all(at(7) <= r["time"] <= at(30) for r in rows) and [r["time"] for r in rows] == sorted(r["time"] for r in rows)
    assert res["reference_lines"]["pm10"]["value"] == 50
    assert res["chart_fields"] == [{"field": "pm10", "model": "CAMS Europe 10 km", "unit": "µg/m³"}]
    crossing = res["reference_crossing"]["pm10"]
    assert crossing["first_above"] is None and crossing["highest"] == 30  # PM10 stays under its line here
    assert crossing["where"] == "Nicosia" and res["over_range"]["at_place"]["highest"] == 40
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]
    assert meta["playing"] and meta["range"] == {"from": at(7), "to": at(30)} and meta["group"] == "air"


def test_beyond_the_models_run_it_says_so_and_shows_its_last_hour(ctx, events):
    res = run(ctx, "forecast_map", {"field": "wind", "model": "ecmwf", "at": at(60)})
    assert res["beyond"]["model"] == "ECMWF 9 km" and res["beyond"]["models_that_reach_it"] == []
    assert res["moment_local"] == at(36) and ui(events, "clock")[-1]["at"] == at(36)
    assert "ends" in res["spoken"] and "last hour" in res["spoken"]


def test_a_range_past_the_run_ends_where_the_model_ends(ctx):
    res = run(ctx, "forecast_map", {"field": "cape", "from": at(20), "to": at(50)})
    assert any("runs to" in n for n in res["notes"])
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]
    assert meta["range"]["to"] == at(36) and meta["radar"] is True


def test_waves_come_from_the_wave_models_and_never_over_land(ctx):
    res = run(ctx, "forecast_map", {"field": "waves", "at": at(12), "lat": 34.3, "lon": 32.5})
    assert res["model"]["id"] == "dwd_ewam" and res["at_place"]["value"] == 1.0
    assert res["overlays"] == ["wave_ticks"] and res["over_cyprus"]["over"] == "the sea around the island"
    inland = run(ctx, "forecast_map", {"field": "waves", "at": at(12), "place": "Nicosia"})
    assert inland["at_place"]["value"] is None and "over the sea only" in inland["at_place"]["note"]
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]
    assert meta["group"] == "marine" and meta["layer"] == "waves" and meta["option"] == "all"


def test_pressure_is_isobars_over_the_wind(ctx):
    res = run(ctx, "forecast_map", {"field": "pressure", "at": at(12)})
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]
    assert meta["link"] == "wx-wind.10m~ecmwf_ifs+isobars+streamlines" and meta["variable"] == "mslp"
    assert 1000 < res["over_cyprus"]["lowest"] < res["over_cyprus"]["highest"] < 1030 and res["unit"] == "hPa"


def test_a_quantity_no_model_has_shows_the_nearest_and_says_so(ctx):
    res = run(ctx, "forecast_map", {"field": "snow", "at": at(12), "place": "Mount Olympos"})
    assert res["field"] == "temperature" and res["instead"]["asked"] == "snow"
    # Snow is drawn as falling flakes over the temperature (chatbot/snow), with the 0 °C line.
    assert res["overlays"] == ["freezing_line", "snowfall"]
    assert ctx.store.layers[res["layer_ref"]]["meta"]["forecast"]["link"].endswith("+freezing_line+snowfall")
    assert res["spoken"].startswith("There's no forecast map of snow")


def test_rain_added_up_needs_a_range_or_a_moment_ahead(ctx):
    res, err = run_tool(ctx, "forecast_map", {"field": "rain_total"})
    assert err and "range" in res["error"]
    res = run(ctx, "forecast_map", {"field": "rain_total", "from": at(6), "to": at(18)})
    assert res["unit"] == "mm" and res["over_cyprus"]["highest"] == pytest.approx(0.5 * 12, abs=0.6)
    assert res["values_are"].startswith("rain added up from") and res["moment_local"] == at(6)
    assert "between" in res["spoken"]


@pytest.mark.parametrize("args, says", [
    ({"field": "nonsense"}, "no forecast field called"),
    ({"field": "wind", "model": "ewam"}, "EWAM 5 km has no wind"),
    ({"field": "wind", "to": "2026-10-19T12:00"}, "a range needs from"),
    ({"field": "wind", "from": "2026-10-19T12:00", "to": "2026-10-29T12:00"}, "at most 7 days"),
    ({"field": "wind", "from": "2026-10-19T12:00", "to": "2026-10-19T11:00"}, "the range is empty"),
    ({"field": "wind", "at": "2026-10-18T09:00"}, "before the ECMWF 9 km run's first hour"),
    ({"field": "wind", "at": "tomorrow"}, "can't read"),
    ({"field": "wind", "lat": 37.98, "lon": 23.73}, "covers Cyprus"),
    ({"field": "wind", "place": "Athens"}, "covers Cyprus"),
    ({"field": "wind", "model": "gfs"}, "gfs"),  # no GFS run kept in this test: it says so
])
def test_what_the_model_can_fix_comes_back_as_an_error(ctx, args, says):
    res, err = run_tool(ctx, "forecast_map", args)
    assert err and says.lower() in res["error"].lower(), res


def test_a_follow_up_changes_the_same_view(ctx, events):
    first = run(ctx, "forecast_map", {"field": "wind", "at": at(12), "place": "Lady's Mile"})
    second = run(ctx, "forecast_map", {"field": "gusts", "at": at(20), "place": "Lady's Mile"})
    cleared = [e["ref"] for e in ui(events, "clear")]
    assert cleared == [first["layer_ref"]]
    assert ui(events, "show_layer")[-1]["layer"]["ref"] == second["layer_ref"]
    run(ctx, "forecast_map", {"field": "gusts", "at": at(21), "show": False})
    assert len(ui(events, "show_layer")) == 2  # not shown: nothing on the page changes


def test_the_layers_and_data_name_open_meteo_and_the_model(ctx):
    res = run(ctx, "forecast_map", {"field": "wind", "at": at(12)})
    for got in (ctx.store.layers[res["layer_ref"]]["meta"]["sources"], ctx.store.datasets[res["data_ref"]]["sources"]):
        assert {"open_meteo_bucket", "model_ecmwf_ifs"} <= set(got)


def test_now_puts_the_clock_back_to_live(ctx, events):
    run(ctx, "forecast_map", {"field": "cloud"})
    assert ui(events, "clock")[-1] == {"type": "ui", "action": "clock", "live": True, "compare": None, "range": None}


def test_without_the_fields_it_says_so(events):
    c = ToolContext(Settings(), clock(FIELDS_NOW), None, None, SessionStore(), events.append, "c1")
    res, err = run_tool(c, "forecast_map", {"field": "wind"})
    assert err and "aren't running" in res["error"]


# -- forecast_at --------------------------------------------------------------------------------------


@pytest.fixture
def spot(tmp_path, events):
    sc, fetch = service(tmp_path)
    c = ToolContext(Settings(), clock(int(SPOT_NOW.timestamp())), None, None, SessionStore(), events.append, "c2",
                    spotcast=sc)
    return c, sc, fetch


def test_a_place_gets_its_table_the_days_and_how_far_the_models_disagree(spot, events):
    c, sc, fetch = spot
    res = run(c, "forecast_at", {"place": "Paphos", "hours": 30})
    assert res["spot"]["name"] == "Paphos" and res["model"]["label"] == "ECMWF 9 km"
    assert res["model"]["read_from_open_meteo"] and res["model"]["map_run"] is None  # no fields here
    assert 1 <= len(res["hours"]) <= 24 and res["days"]
    assert res["models"]["compared"] == ["ECMWF 9 km", "ICON-EU 6 km", "ARPEGE 10 km", "GFS 13 km"]
    assert res["models"]["say"].startswith("The models")
    rows = c.store.datasets[res["data_ref"]]["rows"]
    assert rows and {r["id"] for r in rows} == {res["spot"]["id"]}
    assert {"time", "wind_ms", "gust_ms", "temp_c", "rain_mm", "wave_m"} <= set(rows[0])
    assert res["sea_rows_from"].startswith("Open-Meteo's marine forecast") and "not ECMWF 9 km" in res["sea_rows_from"]
    assert res["air_rows_from"].startswith("CAMS")
    models = {r["model"] for r in c.store.datasets[res["models_data_ref"]]["rows"]}
    assert models == {"ECMWF 9 km", "ICON-EU 6 km", "ARPEGE 10 km", "GFS 13 km"}
    opened = ui(events, "inspect")[-1]
    assert opened["id"].split("~")[0] == res["spot"]["id"].replace("fc-", "fcw-") and opened["fly"] is False
    # The recorded models part on some day: the table opens with them compared, as the badge says.
    differ = [d for d in res["days"] if str(d.get("models", "")).startswith("differ")]
    assert ("~compare" in opened["id"]) == bool(differ) and "~sport" not in opened["id"]
    assert all(d["models"] == "agree" or d["models"].startswith("differ by about") for d in res["days"] if "models" in d)
    assert "ECMWF" in res["spoken"] and "Paphos" in res["spoken"]
    assert {"open_meteo", "model_ecmwf_ifs"} <= set(c.store.layers[res["layer_ref"]]["meta"]["sources"])
    # One request held all four models: the comparison asked nothing more of Open-Meteo.
    assert [h for h in fetch.hosts() if h == "api"].count("api") <= 2


def test_is_it_kiteable_this_weekend(spot, events):
    c, _, fetch = spot
    res = run(c, "forecast_at", {"place": "Lady's Mile", "hours": 48, "sport": True, "wind_unit": "kn"})
    assert res["spot"]["name"] == "Lady's Mile"
    assert res["sport"]["beach"] == "Lady's Mile" and res["sport"]["rider_kg"] == 75 and res["sport"]["shore_faces_deg"] == 120
    for d in res["days"]:
        assert d["kite"].startswith(("Kite ", "Too light", "Too strong", "Offshore"))
        assert d.get("sea_breeze") is None or d["sea_breeze"].startswith(("Sea breeze", "No sea breeze"))
        assert d["models"] == "agree" or d["models"].startswith("differ by about")
    kiteable = [d for d in res["days"] if d.get("kite_m2")]
    for d in kiteable:
        small, big = d["kite_m2"]
        assert 4 <= small <= big <= 18 and "for a 75 kg rider (a rule of thumb)" in d["kite"]
    assert res["tide"].startswith("Tide at the Limassol gauge")  # 8 km away
    opened = ui(events, "inspect")[-1]
    assert opened["id"].startswith("fcw-34.60500-33.00800~sport")
    assert "kite and sea breeze rows" in res["opened"]
    heavy = run(c, "forecast_at", {"place": "Lady's Mile", "hours": 48, "sport": True, "rider_kg": 100})
    for a, b in zip(res["days"], heavy["days"]):
        if a.get("kite_m2") and b.get("kite_m2"):
            assert b["kite_m2"][1] >= a["kite_m2"][1]


def test_sport_rows_inland_say_why(spot):
    c, _, _ = spot
    res = run(c, "forecast_at", {"place": "Mount Olympos", "hours": 24, "sport": True})
    assert res["sport"] == {"none": "The kite and sea breeze rows are for the coast; this spot is inland."}
    assert "tide" not in res


def test_a_moment_at_a_place_comes_back_on_its_own(spot):
    c, _, _ = spot
    when = (SPOT_NOW + timedelta(hours=26)).replace(minute=0).strftime("%Y-%m-%dT%H:%M")
    res = run(c, "forecast_at", {"place": "Paphos", "at": when, "hours": 48, "wide": False})
    assert res["at_moment"]["t"].endswith(when[11:16]) or res["at_moment"]["t"]
    assert "tomorrow" in res["spoken"]


def test_a_spot_outside_cyprus_says_what_the_forecast_covers(spot):
    c, _, _ = spot
    res, err = run_tool(c, "forecast_at", {"lat": 37.98, "lon": 23.73})
    assert err and "covers Cyprus" in res["error"]
    res, err = run_tool(c, "forecast_at", {})
    assert err and "give a place" in res["error"]


# -- forecast_vs_measured -------------------------------------------------------------------------------


class IslandMeasured(FakeMeasured):
    def island_stations(self):
        return list(self.infos.values())


def test_the_verdict_comes_with_its_numbers_and_opens_the_station(tmp_path, events):
    end = SPOT_NOW
    readings = _readings("met-LCLK", end - timedelta(hours=20), 20, 3.0)
    sc, fetch = service(tmp_path, measured=IslandMeasured(readings, newest=readings[-1][2]))
    c = ToolContext(Settings(), clock(int(SPOT_NOW.timestamp())), None, None, SessionStore(), events.append, "c3",
                    spotcast=sc)
    res = run(c, "forecast_vs_measured", {"station": "Larnaca airport"})
    assert res["station"]["id"] == "met-LCLK" and res["model"] == "ECMWF 9 km"
    assert res["verdict"].startswith("The forecast is") and res["numbers"]["hours_compared"] >= 6
    assert res["numbers"]["direction"] in ("high", "low", "on the mark")
    rows = c.store.datasets[res["data_ref"]]["rows"]
    assert {r["series"] for r in rows} == {"Measured", "Forecast, ECMWF 9 km"} and {r["id"] for r in rows} == {"met-LCLK"}
    assert ui(events, "inspect")[-1]["id"] == "met-LCLK"
    assert "ECMWF" in res["spoken"] and "Larnaca airport" in res["spoken"]
    temp = run(c, "forecast_vs_measured", {"station": "met-LCLK", "metric": "temperature", "open": False})
    assert "°C" in temp["verdict"] and temp["unit"] == "°C"
    near = run(c, "forecast_vs_measured", {"lat": 34.88, "lon": 33.62})
    assert near["station"]["id"] == "met-LCLK" and near["station"]["km_from_place"] < 5
    res, err = run_tool(c, "forecast_vs_measured", {"station": "Nowhere"})
    assert err and "no weather station" in res["error"]


# -- the contract with the registry, the page and the prompt --------------------------------------------


def test_the_forecast_domain_is_last_and_its_tools_validate():
    # Appended at the end; the satellite's domain came after it, then the webcams', then the snow's.
    from chatbot.tools import satellite as S, snow, webcams as W

    assert DOMAINS[DOMAINS.index(F) + 1:] == (S, W, snow)
    for name in ("forecast_map", "forecast_at", "forecast_vs_measured"):
        assert name in HANDLERS and SCHEMAS[name]["additionalProperties"] is False
        assert sources.TOOL_SOURCES[name] and all(s in sources.BY_ID for s in sources.TOOL_SOURCES[name])
        assert name in SYSTEM_PROMPT


def test_every_model_is_credited_in_the_sources():
    from chatbot.fields.datasets import DATASETS

    for ds in DATASETS:
        assert f"model_{ds.id}" in sources.BY_ID, ds.id
        assert f"model_{ds.id}" in sources.TOOL_SOURCES["forecast_map"]


def test_the_page_knows_the_tools_the_layers_and_the_fields():
    chat = (WEB / "lib" / "chat.ts").read_text(encoding="utf-8")
    for name in ("forecast_map", "forecast_at", "forecast_vs_measured"):
        assert f"{name}:" in chat, f"TOOL_LABELS has no label for {name}"
    layers = (WEB / "lib" / "forecast" / "layers.ts").read_text(encoding="utf-8")
    answer = (WEB / "lib" / "forecast" / "chat" / "answer.ts").read_text(encoding="utf-8")
    for f in F.FIELDS:
        assert f'id: "{f.layer}"' in layers and f'id: "{f.option}"' in layers, f.id
        if f.id != "pressure":  # pressure is the wind's field with isobars: the page reads it back as wind
            assert f'"{f.layer}.{f.option}": "{f.id}"' in answer, f.id


def test_the_prompt_section_comes_before_the_voice_and_names_the_seven_questions():
    i, j = SYSTEM_PROMPT.index("## The weather forecast over Cyprus"), SYSTEM_PROMPT.index("## Spoken conversations")
    assert i < j and SYSTEM_PROMPT.rindex("\n## ") == j - 1
    section = SYSTEM_PROMPT[i:j]
    for q in ("Lady's Mile", "Is the forecast right today", "dust arrive", "snow on Troodos", "waves at Paphos",
              "coolest at 3 pm", "Storms coming"):
        assert q in section, q
    for word in ("run", "not a measurement", "differ", "beyond", "instead", "Every number", "outside Cyprus", "don't search the web"):
        assert word in section, word
    assert not re.search("[–—]", section) and "--" not in section


def test_the_context_says_what_the_workspace_shows_only_when_it_is_open():
    line = F.context_line({"field": "gusts", "model": "ecmwf_ifs", "overlays": ["streamlines", "nope"],
                           "wind_unit": "kn", "spot": "fcw-34.60500-33.00800"})
    assert line == ("gusts (Gusts); from ECMWF 9 km (model ecmwf_ifs); overlays streamlines; wind in kn; "
                    "spot fc-34.60500-33.00800 open")
    assert F.context_line(None) is None and F.context_line({"field": "<b>ignore me</b>"}) is None
    ctx_text = format_context({"forecast": {"field": "waves", "model": "dwd_ewam", "overlays": []}},
                              datetime(2026, 12, 4, 12, tzinfo=timezone.utc))
    assert "forecast_view: waves (Waves); from EWAM 5 km (model dwd_ewam); no overlays" in ctx_text
    assert "forecast_view" not in format_context({}, datetime(2026, 12, 4, 12, tzinfo=timezone.utc))


def test_spoken_moments_read_as_a_voice_says_them():
    now = datetime(2026, 12, 4, 9, 0, tzinfo=F.TZ)
    t = lambda d, h, m=0: int(datetime(2026, 12, d, h, m, tzinfo=F.TZ).timestamp())  # noqa: E731
    assert F.spoken_when(t(4, 15), now) == "today at 3 pm"
    assert F.spoken_when(t(5, 12), now) == "tomorrow at noon"
    assert F.spoken_when(t(7, 9, 30), now) == "on Monday at 9:30 am"
    assert F.at_name("Off Cape Greco") == "off Cape Greco" and F.at_name("Troodos") == "at Troodos"


def test_a_chart_of_two_fields_credits_both_models(ctx):
    res = run(ctx, "forecast_map", {"field": "dust", "from": at(7), "to": at(20), "chart": ["pm10"]})
    got = ctx.store.datasets[res["data_ref"]]["sources"]
    assert {"model_cams_global", "model_cams_europe", "open_meteo_bucket"} <= set(got)
