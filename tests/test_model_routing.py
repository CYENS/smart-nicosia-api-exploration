"""Tests for Haiku 5.5 / Sonnet 5.5 tiered model routing, sticky escalation, and rewind."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from chatbot.agent import Agent
from chatbot.model_routing import choose_turn_model
from chatbot.settings import Settings, load_settings
from tests.conftest import utc
from tests.test_chat_basics import FakeClaude, block, final


def _recording_agent(script, **settings_kw):
    fake = FakeClaude(script)
    orig = fake._stream
    captured = []

    def recording(**kwargs):
        captured.append(kwargs)
        return orig(**kwargs)

    fake.beta = SimpleNamespace(messages=SimpleNamespace(stream=recording))
    city = SimpleNamespace(now=lambda: utc(2026, 12, 3, 12, 0))
    agent = Agent(Settings(**settings_kw), city, None, None, client=fake)
    return captured, agent, agent.conversation(None)


def test_choose_turn_model_routes_simple_to_haiku_and_complex_to_sonnet():
    s = Settings()
    for prompt in (
        "How many street lights are on right now?",
        "Where can I park near Eleftheria Square?",
        "Are the buses running on time right now?",
        "Plan a safe walk from Eleftheria Square to Famagusta Gate.",
        "Which pharmacies are on overnight duty tonight in Nicosia?",
    ):
        model, is_fast, reason = choose_turn_model(prompt, None, escalated=False, has_images=False, settings=s)
        assert model == "claude-haiku-5-5" and is_fast is True and reason == "fast_lookup", prompt

    model, is_fast, _ = choose_turn_model(
        "Is the air quality okay right now?", {"spoken": {"language": "en"}},
        escalated=False, has_images=False, settings=s,
    )
    assert model == "claude-haiku-5-5" and is_fast is True

    for prompt in (
        "Compare foot traffic on Ledras and Makariou today hour by hour.",
        "Show the five tallest dangerous buildings in Nicosia in 3D.",
        "How full is parking on Makariou on weekday evenings compared with usual?",
        "What if we dimmed street lights after midnight?",
        "What is going wrong in the city?",
        "Plot a chart of bin fill levels.",
        "Σύγκρινε την κίνηση στη Λήδρας και στη Μακαρίου.",
    ):
        model, is_fast, reason = choose_turn_model(prompt, None, escalated=False, has_images=False, settings=s)
        assert model == "claude-sonnet-5-5" and is_fast is False and reason == "complex_intent", prompt

    assert choose_turn_model("What is this?", None, escalated=False, has_images=True, settings=s) == (
        "claude-sonnet-5-5", False, "images"
    )
    assert choose_turn_model("Fix it", {"visual_errors": ["err"]}, escalated=False, has_images=False, settings=s) == (
        "claude-sonnet-5-5", False, "visual_error"
    )
    assert choose_turn_model("First question? Second question?", None, escalated=False, has_images=False, settings=s) == (
        "claude-sonnet-5-5", False, "multi_part"
    )
    assert choose_turn_model("Walk me there", None, escalated=True, has_images=False, settings=s) == (
        "claude-sonnet-5-5", False, "sticky_sonnet"
    )


def test_sticky_escalation_thinking_disabled_on_haiku_and_rewind():
    captured, agent, conv = _recording_agent([
        final([block("text", text="0 lamps on.")]),
        final([block("text", text="Comparing.")]),
        final([block("text", text="Follow-up on Sonnet.")]),
        final([block("text", text="Retried on Haiku.")]),
    ])

    async def go():
        await agent.run_turn(conv, "How many street lights are on?", None, lambda e: None)
        assert conv.escalated is False
        await agent.run_turn(conv, "Compare Ledras and Makariou.", None, lambda e: None)
        assert conv.escalated is True
        await agent.run_turn(conv, "Walk me there.", None, lambda e: None)
        assert conv.escalated is True
        # Rewind back to turn 1 (replacing the complex turn with a simple one) restores escalated=False.
        await agent.run_turn(conv, "Where can I park?", None, lambda e: None, replace=1)
        assert conv.escalated is False

    asyncio.run(go())

    # Turn 0: Haiku with thinking disabled and no output_config
    assert captured[0]["model"] == "claude-haiku-5-5"
    assert captured[0]["thinking"] == {"type": "disabled"}
    assert "output_config" not in captured[0]

    # Turn 1 (complex) and Turn 2 (sticky follow-up): Sonnet with adaptive thinking
    assert captured[1]["model"] == "claude-sonnet-5-5"
    assert captured[1]["thinking"]["type"] == "adaptive"
    assert captured[1]["output_config"] == {"effort": "medium"}
    assert captured[2]["model"] == "claude-sonnet-5-5"

    # Turn 1 retried with simple question: back on Haiku
    assert captured[3]["model"] == "claude-haiku-5-5"
    assert captured[3]["thinking"] == {"type": "disabled"}


def test_disable_routing_via_env(monkeypatch):
    monkeypatch.setenv("CHATBOT_FAST_MODEL", "")
    s = load_settings()
    assert s.fast_model == ""
    assert choose_turn_model("hi", None, escalated=False, has_images=False, settings=s) == (
        "claude-sonnet-5-5", False, "routing_off"
    )
