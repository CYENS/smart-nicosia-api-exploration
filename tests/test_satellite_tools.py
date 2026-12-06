"""The chat's satellite tool (chatbot/tools/satellite.py), offline: the frames of tests/fixtures/
satellite through the fake view service of test_satellite.py, with the clock given."""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from test_satellite import NOW, SMALL, FakeService
from chatbot import sources
from chatbot.prompt import SYSTEM_PROMPT
from chatbot.satellite import Satellite
from chatbot.satellite.layers import parse_stamp
from chatbot.settings import Settings
from chatbot.store import SessionStore
from chatbot.tools import ToolContext, run_tool
from chatbot.tools.registry import DOMAINS, SCHEMAS


def clock(t: int):
    return SimpleNamespace(now=lambda: datetime.fromtimestamp(t, tz=timezone.utc))


@pytest.fixture
def fake():
    return FakeService()


@pytest.fixture
def events():
    return []


def make(tmp_path, fake, events, now=NOW):
    sat = Satellite(Settings(), fetch=fake, now=lambda: now, cache_dir=tmp_path, box=SMALL)
    return ToolContext(Settings(), clock(now), None, None, SessionStore(), events.append, "c1", satellite=sat)


def run(ctx, args):
    res, err = run_tool(ctx, "satellite_map", args)
    assert not err, res
    return res


def ui(events, action):
    return [e for e in events if e.get("type") == "ui" and e.get("action") == action]


def test_the_newest_picture_with_the_cloud_at_named_places(tmp_path, fake, events):
    ctx = make(tmp_path, fake, events)
    res = run(ctx, {})
    assert res["picture"]["layer"] == "visible"  # 09:15 in Nicosia: day
    assert res["picture"]["frame_local"] == "2026-12-05T08:50" and res["picture"]["age"] == "25 minutes old"
    assert res["credit"] == "Contains EUMETSAT Meteosat data"
    assert "places_under_cloud" in res["cloud"] and len(res["cloud"]["cloudiest"]) == 5
    assert all(0 <= p["cloud"] <= 1 for p in res["cloud"]["cloudiest"])
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["satellite"]
    assert meta["option"] == "visible" and meta["live"] and meta["link"] == "wx-satellite.visible"
    assert ui(events, "show_layer") and ui(events, "clock")[0]["live"] is True
    rows = ctx.store.datasets[res["data_ref"]]["rows"]
    assert rows and {"name", "cloud", "sky"} <= set(rows[0])
    assert ctx.store.datasets[res["data_ref"]]["sources"]


def test_infrared_by_night_and_the_lightning_rows(tmp_path, fake, events):
    ctx = make(tmp_path, fake, events)
    res = run(ctx, {"at": "2026-12-05T02:08", "lightning": True, "place": "Larnaca"})
    assert res["picture"]["layer"] == "infrared"  # 02:08 in Nicosia: night
    assert res["picture"]["frame_local"] == "2026-12-05T02:00"
    li = res["lightning"]
    assert li["seen"] and li["window"].endswith("02:05")
    n = li["nearest"]
    assert n["km"] > 50 and n["when"] in ("02:00", "02:05") and n["strength"].endswith("flashes")
    assert " of " in n["where"]  # "120 km east of Cape ..."
    rows = ctx.store.datasets[res["data_ref"]]["rows"]
    assert rows[0]["time"] >= rows[-1]["time"]  # newest first
    assert {"time", "lat", "lon", "where", "km_from", "area_km2", "strength"} <= set(rows[0])
    assert ctx.store.layers[res["layer_ref"]]["meta"]["satellite"]["lightning"] is True
    assert "Lightning" in res["spoken"]


def test_the_last_three_hours_play_on_the_clock(tmp_path, fake, events):
    ctx = make(tmp_path, fake, events)
    res = run(ctx, {"hours_back": 3})
    assert res["range"]["to"].endswith("08:50") and res["range"]["from"].endswith("06:00")
    c = ui(events, "clock")[0]
    assert c["range"]["step_min"] == 10 and c["play"] is True and c["at"] == "2026-12-05T06:00"
    meta = ctx.store.layers[res["layer_ref"]]["meta"]["satellite"]
    assert meta["playing"] and meta["range"] == {"from": "2026-12-05T06:00", "to": "2026-12-05T08:50"}
    # The tool itself fetched one picture's infrared for the numbers, not the range: the page
    # asks for the frames it plays.
    assert len(fake.frames()) == 1


def test_the_future_is_answered_with_the_forecast(tmp_path, fake, events):
    ctx = make(tmp_path, fake, events)
    res, err = run_tool(ctx, "satellite_map", {"at": "2026-12-05T15:00"})
    assert err and "only what has happened" in res["error"] and "forecast_map" in res["error"]
    assert not ui(events, "show_layer")


def test_no_lightning_is_an_answer(tmp_path, fake, events):
    ctx = make(tmp_path, fake, events)
    res = run(ctx, {"at": "2026-12-05T08:40", "lightning": True, "show": False})
    assert res["lightning"]["seen"] is False and "No lightning" in res["lightning"]["say"]
    assert not ui(events, "show_layer") and res["shown"] == "nothing changed on the map"


def test_it_is_registered_with_its_sources_and_the_prompt_names_it():
    names = [d.__name__ for d in DOMAINS]  # appended at the end; the webcams' and the snow's came after it
    assert names[names.index("chatbot.tools.satellite") + 1:] == ["chatbot.tools.webcams", "chatbot.tools.snow"]
    assert "satellite_map" in SCHEMAS
    assert sources.TOOL_SOURCES["satellite_map"][0] == "eumetsat_view"
    src = sources.BY_ID["eumetsat_view"]
    assert src.credit == "Contains EUMETSAT Meteosat data" and src.group == "Weather"
    for line in ("Show me the satellite", "Where are the clouds now?", "Any lightning near Cyprus?"):
        assert line in SYSTEM_PROMPT
    storms = SYSTEM_PROMPT.split('"Storms coming?"')[1].split("\n-")[0]
    assert "satellite_map with lightning true" in storms  # the storms answer gains the lightning
    assert parse_stamp("20261205T0650Z") < NOW
