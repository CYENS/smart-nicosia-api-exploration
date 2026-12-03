"""Tests for the slim agent harness: modular prompt, deferred tool search, 1h cache TTL,
first-use domain guide injection, legacy parity mode, and eval_harness helpers."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

from chatbot.agent import Agent
from chatbot.prompt import CORE_SYSTEM_PROMPT, DOMAIN_GUIDES, FULL_SYSTEM_PROMPT, SYSTEM_PROMPT
from chatbot.routes.chat import estimate_turn_usd
from chatbot.settings import Settings, load_settings
from chatbot.tools import CORE_TOOL_NAMES, TOOL_DOMAIN, TOOL_SEARCH_BM25, TOOLS, build_tools, run_tool
from chatbot.tools.guides import GUIDE_DOMAINS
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


def test_modular_prompt_size_and_stability():
    assert SYSTEM_PROMPT == CORE_SYSTEM_PROMPT
    assert len(CORE_SYSTEM_PROMPT) < 18_000
    assert len(FULL_SYSTEM_PROMPT) > 60_000
    assert "{" not in CORE_SYSTEM_PROMPT and "2026" not in CORE_SYSTEM_PROMPT
    assert "## Spoken conversations" in CORE_SYSTEM_PROMPT
    assert set(GUIDE_DOMAINS) == set(DOMAIN_GUIDES) - {"spoken"}
    for tool_name, domain in TOOL_DOMAIN.items():
        if domain:
            assert domain in DOMAIN_GUIDES and DOMAIN_GUIDES[domain].strip(), (tool_name, domain)


def test_build_tools_deferred_and_legacy():
    deferred = build_tools(web_search=True, deferred=True)
    assert deferred[0] == TOOL_SEARCH_BM25
    assert deferred[-1]["name"] == "web_search"
    schema_tools = [t for t in deferred if "input_schema" in t]
    assert len(schema_tools) == len(TOOLS)
    assert all(t.get("eager_input_streaming") is True for t in schema_tools)
    for t in schema_tools:
        if t["name"] in CORE_TOOL_NAMES:
            assert not t.get("defer_loading")
        else:
            assert t.get("defer_loading") is True

    legacy = build_tools(web_search=False, deferred=False)
    names = [t["name"] for t in legacy]
    assert "tool_search_tool_bm25" not in names
    assert "get_domain_guide" not in names
    assert all(not t.get("defer_loading") for t in legacy)


def test_cache_ttl_and_tool_search_stream_events():
    search_use = block("server_tool_use", id="srv1", name="tool_search_tool_bm25", input={"query": "buses"})
    search_res = block(
        "tool_search_tool_result",
        tool_use_id="srv1",
        content=SimpleNamespace(tool_references=[SimpleNamespace(tool_name="get_buses")]),
    )
    search_err = block(
        "tool_search_tool_result",
        tool_use_id="srv2",
        content=SimpleNamespace(error_code="unavailable"),
    )
    msg1 = _final_with_cache([search_use, search_res, block("text", text="Checking.")], "pause_turn", cw_1h=6500)
    msg2 = _final_with_cache(
        [block("server_tool_use", id="srv2", name="tool_search_tool_bm25", input={"query": "x"}), search_err,
         block("text", text="Done.")],
        "end_turn",
        cw_5m=200,
    )
    _, captured, agent, conv = _make_agent([msg1, msg2])
    events = []

    async def go():
        await agent.run_turn(conv, "hi", None, events.append)
        await asyncio.sleep(0)

    asyncio.run(go())

    call = captured[0]
    assert call["system"] == [
        {"type": "text", "text": CORE_SYSTEM_PROMPT, "cache_control": {"type": "ephemeral", "ttl": "1h"}}
    ]
    assert call["cache_control"] == {"type": "ephemeral"}

    tool_ends = [e for e in events if e["type"] == "tool_end" and e["name"] == "tool_search_tool_bm25"]
    assert tool_ends == [
        {"type": "tool_end", "id": "srv1", "name": "tool_search_tool_bm25", "ok": True, "summary": "1 tools"},
        {"type": "tool_end", "id": "srv2", "name": "tool_search_tool_bm25", "ok": False, "summary": "search failed"},
    ]
    usages = [e for e in events if e["type"] == "usage"]
    assert usages[0]["cache_write_1h"] == 6500 and usages[1]["cache_write_5m"] == 200


def test_first_use_domain_guide_injection_dedup_and_rewind(monkeypatch):
    def fake_run_tool(ctx, name, args):
        if name == "get_domain_guide":
            return run_tool(ctx, name, args)
        return {"ok": True, "name": name}, False

    monkeypatch.setattr("chatbot.agent.run_tool", fake_run_tool)

    # Turn 0: two parallel calls in the same domain ("city") -> only the first attaches _domain_guide.
    step1 = final([
        block("tool_use", id="t1", name="city_overview", input={}),
        block("tool_use", id="t2", name="get_speed", input={}),
    ], "tool_use")
    step2 = final([block("text", text="City ok.")], "end_turn")
    # Turn 1: another "city" call -> guide already loaded, not attached again; get_domain_guide marks "buildings".
    step3 = final([
        block("tool_use", id="t3", name="get_alarms", input={}),
        block("tool_use", id="t4", name="get_domain_guide", input={"domain": "buildings"}),
    ], "tool_use")
    step4 = final([block("text", text="Alarms ok.")], "end_turn")
    # Turn 1 retried (replace=1) after rewind: "buildings" must no longer be in loaded_guides, "city" must remain.
    step5 = final([block("tool_use", id="t5", name="find_dangerous_buildings", input={})], "tool_use")
    step6 = final([block("text", text="Buildings ok.")], "end_turn")

    _, _, agent, conv = _make_agent([step1, step2, step3, step4, step5, step6])

    async def go():
        await agent.run_turn(conv, "city?", None, lambda e: None)
        await agent.run_turn(conv, "alarms?", None, lambda e: None)
        await agent.run_turn(conv, "buildings?", None, lambda e: None, replace=1)

    asyncio.run(go())

    turn0_results = [json.loads(b["content"]) for b in conv.messages[2]["content"]]
    assert "_domain_guide" in turn0_results[0]
    assert "_domain_guide" not in turn0_results[1]

    # After replace=1, turn 1's old messages are gone and turn 1 now has t5 with buildings guide attached.
    assert "buildings" in conv.loaded_guides and "city" in conv.loaded_guides
    turn1_results = [json.loads(b["content"]) for b in conv.messages[6]["content"]]
    assert turn1_results[0]["_domain_guide"] == DOMAIN_GUIDES["buildings"]


def test_legacy_mode_parity(monkeypatch):
    monkeypatch.setenv("CHATBOT_DEFERRED_TOOLS", "0")
    monkeypatch.setenv("CHATBOT_MODULAR_PROMPT", "0")
    monkeypatch.setenv("CHATBOT_CACHE_TTL", "5m")
    s = load_settings()
    assert s.deferred_tools is False and s.modular_prompt is False and s.cache_ttl == "5m"

    _, captured, agent, conv = _make_agent(
        [final([block("text", text="Legacy ok.")], "end_turn")],
        deferred_tools=False,
        modular_prompt=False,
        cache_ttl="5m",
    )
    asyncio.run(agent.run_turn(conv, "hi", None, lambda e: None))
    call = captured[0]
    assert call["system"] == [{"type": "text", "text": FULL_SYSTEM_PROMPT, "cache_control": {"type": "ephemeral"}}]
    assert "tool_search_tool_bm25" not in [t["name"] for t in call["tools"]]


def test_eval_harness_helpers():
    # 1M input at $2.00 + 1M cache_write_1h at $4.00 + 1M cache_read at $0.10 + 1M output at $10.00 = $16.10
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
        question_id=q.id, server_label="b",
        tools_called=["get_traffic", "show_on_map", "show_chart"],
        layers=[{"ref": "L1", "style": "columns_3d", "count": 5}],
        charts=["Foot traffic"],
        text="Ledras was busier than Makariou from 17:00 to 19:00.",
    )
    ok, failures = eval_harness.evaluate_checks(q, good)
    assert ok and failures == []

    bad = eval_harness.TurnOutcome(
        question_id=q.id, server_label="a",
        tools_called=["run_sql"],
        layers=[],
        charts=[],
        text="Bad \u2014 dash",
    )
    ok2, failures2 = eval_harness.evaluate_checks(q, bad)
    assert not ok2 and "missing_map_layer" in failures2 and "contains_em_or_en_dash" in failures2
