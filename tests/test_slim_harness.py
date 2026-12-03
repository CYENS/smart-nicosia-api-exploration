"""Tests for 1h prompt caching, DLS shade fast-fail/fallback, facility ID routing,
and A/B eval_harness helpers."""

from __future__ import annotations

import asyncio
import json
import time
from types import SimpleNamespace

import pytest

from chatbot import dls as dls_mod
from chatbot.agent import Agent
from chatbot.dls import BUILDINGS_URL, DLS
from chatbot.environment.service import Environment
from chatbot.environment.shade import Shade
from chatbot.mobility.facilities import Facility
from chatbot.prompt import SYSTEM_PROMPT
from chatbot.routes.chat import estimate_turn_usd
from chatbot.settings import Settings, load_settings
from chatbot.store import SessionStore
from chatbot.tools.base import ToolContext, ToolError, resolve_place
from chatbot.tools.registry import run_tool
from chatbot.web import WebError
from tests.conftest import utc
from tests.test_chat_basics import FakeClaude, block, final
from tools import eval_harness


def _final_with_cache(content, stop_reason="end_turn", *, cw_1h=0, cw_5m=0):
    cc = SimpleNamespace(ephemeral_1h_input_tokens=cw_1h, ephemeral_5m_input_tokens=cw_5m)
    usage = SimpleNamespace(
        input_tokens=120,
        output_tokens=30,
        cache_read_input_tokens=4000,
        cache_creation_input_tokens=cw_1h + cw_5m,
        cache_creation=cc,
    )
    return SimpleNamespace(content=content, stop_reason=stop_reason, usage=usage, model="claude-sonnet-5-5")


def _make_agent(script, **settings_kw):
    fake = FakeClaude(script)
    orig_stream = fake._stream
    captured = []

    def recording(**kwargs):
        captured.append(kwargs)
        return orig_stream(**kwargs)

    fake.beta = SimpleNamespace(messages=SimpleNamespace(stream=recording))
    city = SimpleNamespace(now=lambda: utc(2026, 10, 20, 9, 0))
    agent = Agent(Settings(**settings_kw), city, None, None, client=fake)
    return fake, captured, agent, agent.conversation(None)


def test_cache_ttl_1h_and_5m_usage_telemetry(monkeypatch):
    monkeypatch.delenv("CHATBOT_CACHE_TTL", raising=False)
    s_default = load_settings()
    assert s_default.cache_ttl == "5m"
    _, captured5, agent5, conv5 = _make_agent([final([block("text", text="5m.")])])
    asyncio.run(agent5.run_turn(conv5, "hi", None, lambda e: None))
    # Five minutes: the prefix still has a breakpoint of its own, so new conversations read it.
    assert captured5[0]["system"] == [
        {"type": "text", "text": SYSTEM_PROMPT, "cache_control": {"type": "ephemeral"}}
    ]
    assert captured5[0]["cache_control"] == {"type": "ephemeral"}

    monkeypatch.setenv("CHATBOT_CACHE_TTL", "1h")
    s = load_settings()
    assert s.cache_ttl == "1h"
    msg1 = _final_with_cache([block("text", text="Ok.")], "end_turn", cw_1h=65000, cw_5m=120)
    _, captured, agent, conv = _make_agent([msg1], cache_ttl="1h")
    events = []
    asyncio.run(agent.run_turn(conv, "hi", None, events.append))
    call = captured[0]
    assert call["system"] == [
        {"type": "text", "text": SYSTEM_PROMPT, "cache_control": {"type": "ephemeral", "ttl": "1h"}}
    ]
    assert call["cache_control"] == {"type": "ephemeral"}
    usage = next(e for e in events if e["type"] == "usage")
    assert usage["cache_write_1h"] == 65000 and usage["cache_write_5m"] == 120


def test_dls_circuit_breaker_and_stale_tile_fallback(tmp_path, monkeypatch):
    calls = []
    mode = ["fail"]

    def fake_get_json(url, *, user_agent="", data=None, timeout=30):
        calls.append((url, timeout))
        if mode[0] == "fail":
            raise WebError("DLS timed out")
        return {"features": []}

    monkeypatch.setattr(dls_mod, "get_json", fake_get_json)
    dls = DLS(Settings(), cache_dir=tmp_path, interval_s=0.0)

    # First two failures trip the circuit breaker; the 3rd fails fast without hitting get_json.
    for _ in range(2):
        with pytest.raises(WebError, match="DLS timed out"):
            dls.query(BUILDINGS_URL, {"where": "1=1"})
    with pytest.raises(WebError, match="temporarily unavailable"):
        dls.query(BUILDINGS_URL, {"where": "1=1"})
    assert len(calls) == 2

    # Cooldown expiry + success resets the breaker.
    dls._down_until = time.monotonic() - 1.0
    mode[0] = "ok"
    assert dls.query(BUILDINGS_URL, {"where": "1=1"}) == {"features": []}
    assert dls._fail_streak == 0

    # Stale expired disk tile is returned when live DLS fails.
    tile_path = dls._tile_path(38841, 25920)
    tile_path.parent.mkdir(parents=True, exist_ok=True)
    stale_feat = [{"type": "Feature", "id": 1, "geometry": {"type": "Polygon", "coordinates": []}, "properties": {"h": 12.0}}]
    tile_path.write_text(json.dumps({"fetched_at": 1.0, "features": stale_feat}), encoding="utf-8")
    mode[0] = "fail"
    assert dls.tile(38841, 25920) == stale_feat


def test_sun_and_shade_fails_fast_when_all_dls_tiles_missing():
    class DownDLS:
        def tile(self, x, y):
            raise WebError("Cyprus DLS service is temporarily unavailable")

        def cached_tile(self, x, y):
            return None

    shade = Shade(DownDLS())
    area = shade.area(35.1705, 33.3607, 150)
    assert area.tiles_total > 0 and area.tiles_missing == area.tiles_total
    assert shade._areas == {}  # failed reads must not poison the area cache

    env = Environment(Settings(), dls=None)
    env.shade = shade
    ctx = ToolContext(Settings(), SimpleNamespace(now=lambda: utc(2026, 7, 15, 12, 0)), None, None,
                      SessionStore(), lambda e: None, "c1", environment=env)
    res, err = run_tool(ctx, "sun_and_shade", {"lat": 35.1705, "lon": 33.3607, "date": "2026-07-15", "time": "15:00"})
    assert err and "unavailable" in res["error"].lower()


def test_resolve_place_supports_facility_ids():
    facilities_by_id = {
        "carpark-462": Facility("carpark-462", "car_park", "Car park", 35.1695, 33.3596),
        "charger-1a2b3c4d": Facility("charger-1a2b3c4d", "charger", "Fast charger", 35.1710, 33.3610),
        "nextbike-6495339": Facility("nextbike-6495339", "bike_station", "Eleftheria Station", 35.1705, 33.3607),
    }

    class FakeFacilities:
        @staticmethod
        def kind_of(fid):
            for prefix in ("carpark-", "pnr-", "charger-", "nextbike-", "bolt-", "rack-"):
                if fid.strip().lower().startswith(prefix):
                    return prefix
            return None

        @staticmethod
        def get(fid):
            return facilities_by_id.get(fid.strip().lower())

    ctx = ToolContext(
        Settings(),
        SimpleNamespace(now=lambda: utc(2026, 12, 3, 10, 0)),
        SimpleNamespace(ready=False, geocode=lambda q: []),
        None,
        SessionStore(),
        lambda e: None,
        "c1",
        mobility=SimpleNamespace(facilities=FakeFacilities()),
    )
    for fid in facilities_by_id:
        got = resolve_place(ctx, fid)
        assert got["id"] == fid and got["lat"] == facilities_by_id[fid].lat

    with pytest.raises(ToolError, match="could not find"):
        resolve_place(ctx, "carpark-999999")


def test_eval_harness_helpers():
    usd = eval_harness.estimate_usd(
        "claude-sonnet-5-5",
        input_tokens=1_000_000,
        output_tokens=1_000_000,
        cache_read=1_000_000,
        cache_write=1_000_000,
        cache_write_1h=1_000_000,
        cache_write_5m=0,
    )
    assert abs(usd - 16.10) < 1e-9
    assert abs(estimate_turn_usd({
        "model": "claude-sonnet-5-5", "input": 1000, "output": 500,
        "cache_read": 10_000, "cache_write_1h": 5_000, "cache_write_5m": 0,
    }) - 0.028) < 1e-9

    events = eval_harness.parse_sse_events([
        ": keepalive\n",
        'data: {"type": "text", "text": "Hello"}\n',
        'data: {"type": "done"}\n',
    ])
    assert events == [{"type": "text", "text": "Hello"}, {"type": "done"}]

    q = next(q for q in eval_harness.SUITE if q.id == "traffic-compare")
    good = eval_harness.TurnOutcome(
        question_id=q.id, server_label="b", model="claude-sonnet-5-5",
        tools_called=["get_traffic", "show_on_map", "show_chart"],
        layers=[{"ref": "L1", "style": "columns_3d", "count": 5}],
        charts=["Foot traffic"],
        text="Ledras was busier than Makariou from 17:00 to 19:00.",
    )
    ok, failures = eval_harness.evaluate_checks(q, good)
    assert ok and failures == []

    bad = eval_harness.TurnOutcome(
        question_id=q.id, server_label="a", model="claude-haiku-5-5",
        tools_called=["run_sql"], layers=[], charts=[], text="Bad \u2014 dash",
    )
    ok2, failures2 = eval_harness.evaluate_checks(q, bad)
    assert not ok2 and "missing_map_layer" in failures2 and "contains_em_or_en_dash" in failures2
