"""LiveKit (WebRTC) voice mode tests: config switching, token minting, usage accounting,
speakable text cleaning, interruption context formatting, and the custom NicosiaLiveKitLLM."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone

import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from chatbot.agent import format_context
from chatbot.auth import AuthMiddleware
from chatbot.routes import voice as voice_routes
from chatbot.settings import Settings, livekit_krisp
from chatbot.voice import Voice
from chatbot.voice.config import ConfigError
from chatbot.voice.fake import FakeProvider
from chatbot.voice.limits import VoiceLimits
from chatbot.voice.livekit_agent import NicosiaLiveKitLLM, NicosiaTurnClient
from chatbot.voice.text import HOLDING, SpeakableBuffer, sayable, speakable
from chatbot.voice.usage import DailyCap, Ledger

NOW = datetime(2026, 12, 4, 10, 0, tzinfo=timezone.utc)


def run(coro):
    return asyncio.run(coro)


def client_for(voice: Voice, *, with_auth: bool = False) -> TestClient:
    app = FastAPI()
    app.state.voice = voice
    if with_auth:
        app.add_middleware(AuthMiddleware)
    app.include_router(voice_routes.router)
    return TestClient(app)


def lk_settings(**overrides) -> Settings:
    base = dict(
        voice="fake",
        livekit_url="wss://nicosia.livekit.cloud",
        livekit_api_key="APItestkey",
        livekit_api_secret="super-secret-livekit-signing-key-32-chars",
        livekit_agent_name="nicosia-twin",
    )
    base.update(overrides)
    return Settings(**base)


def test_livekit_krisp_auto_detection():
    assert livekit_krisp("wss://foo.livekit.cloud", None) is True
    assert livekit_krisp("ws://localhost:7880", None) is False
    assert livekit_krisp("ws://localhost:7880", "true") is True
    assert livekit_krisp("wss://foo.livekit.cloud", "0") is False


def test_mode_switching_requires_livekit_credentials_and_allows_round_trip(tmp_path):
    unconfigured = Voice(FakeProvider(first_byte_s=0), Settings(voice="fake"), config_path=tmp_path / "u.json")
    c_off = client_for(unconfigured)
    caps_off = c_off.get("/api/voice").json()
    assert caps_off["livekit_available"] is False
    assert "LIVEKIT_URL" in caps_off["livekit_reason"]
    with pytest.raises(ConfigError, match="LIVEKIT_URL"):
        unconfigured.change({"listening": "livekit"})

    configured = Voice(FakeProvider(first_byte_s=0), lk_settings(), config_path=tmp_path / "c.json")
    c_on = client_for(configured)
    assert c_on.get("/api/voice").json()["livekit_available"] is True
    assert c_on.get("/api/voice").json()["listener"] == "scripted"

    configured.change({"listening": "livekit"})
    assert c_on.get("/api/voice").json()["listener"] == "livekit"
    configured.change({"listening": "clips"})
    assert c_on.get("/api/voice").json()["listener"] == "clips"
    configured.change({"listening": "realtime"})
    assert c_on.get("/api/voice").json()["listener"] == "scripted"

    admin = c_on.get("/api/admin/voice").json()
    assert admin["livekit_available"] is True
    assert {m["id"] for m in admin["listening_modes"]} == {"realtime", "clips", "livekit"}


def test_livekit_token_endpoint_auth_caps_and_jwt_claims(monkeypatch):
    # Auth gate check when CHATBOT_USERS is enabled
    monkeypatch.setenv("CHATBOT_USERS", "alice:secret123")
    monkeypatch.setenv("CHATBOT_SESSION_SECRET", "session-secret")
    v_auth = Voice(FakeProvider(first_byte_s=0), lk_settings())
    c_auth = client_for(v_auth, with_auth=True)
    assert c_auth.post("/api/voice/livekit/token", json={}).status_code == 401

    monkeypatch.delenv("CHATBOT_USERS", raising=False)

    # Unconfigured returns 503
    c_missing = client_for(Voice(FakeProvider(first_byte_s=0), Settings(voice="fake")))
    r_missing = c_missing.post("/api/voice/livekit/token", json={})
    assert r_missing.status_code == 503 and r_missing.json()["kind"] == "unavailable"

    # Daily seconds exhausted returns 429
    v_cap = Voice(
        FakeProvider(first_byte_s=0),
        lk_settings(),
        daily=DailyCap(chars=1000, seconds=1),
    )
    v_cap.daily.add_seconds(2.0)
    assert client_for(v_cap).post("/api/voice/livekit/token", json={}).status_code == 429

    # Hourly clip limit returns 429 after 1
    v_ok = Voice(
        FakeProvider(first_byte_s=0),
        lk_settings(),
        limits=VoiceLimits(clips_per_hour=1),
        daily=DailyCap(chars=1000, seconds=600),
    )
    c_ok = client_for(v_ok)
    res = c_ok.post(
        "/api/voice/livekit/token",
        json={
            "conversation_id": "conv123",
            "language": "el",
            "voice_id": "Xb7hH8MSUJpSbSDYk0k2",
            "speed": 1.1,
            "interrupt": False,
            "hints": ["Ledras Street", "Eleftheria Square"],
            "initial_context": {"map_view": {"center": [33.36, 35.17], "zoom": 14}},
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["url"] == "wss://nicosia.livekit.cloud"
    assert body["room"].startswith("nicosia-")
    assert body["krisp_enabled"] is True

    claims = jwt.decode(body["token"], lk_settings().livekit_api_secret, algorithms=["HS256"])
    assert claims["iss"] == "APItestkey"
    assert claims["video"]["roomJoin"] is True
    assert claims["video"]["room"] == body["room"]
    agents = claims["roomConfig"]["agents"]
    assert len(agents) == 1 and agents[0]["agentName"] == "nicosia-twin"
    meta = json.loads(agents[0]["metadata"])
    assert meta["conversation_id"] == "conv123"
    assert meta["language"] == "el"
    assert meta["voice_id"] == "Xb7hH8MSUJpSbSDYk0k2"
    assert meta["speed"] == 1.1
    assert meta["interrupt"] is False
    assert "Λήδρας" in meta["hints"]
    assert meta["initial_context"]["map_view"]["zoom"] == 14

    # Second call hits hourly clips_per_hour=1 cap
    assert c_ok.post("/api/voice/livekit/token", json={}).status_code == 429


def test_livekit_usage_endpoint_records_daily_and_ledger():
    lines: list[str] = []
    voice = Voice(
        FakeProvider(first_byte_s=0),
        lk_settings(),
        daily=DailyCap(chars=1000, seconds=600),
        ledger=Ledger(write=lines.append),
    )
    c = client_for(voice)
    voice.ledger.start("abcdef123456", "local:testclient", "conv1")
    r = c.post(
        "/api/voice/livekit/usage",
        json={"heard_s": 12.4, "said_chars": 85, "run": "abcdef123456"},
    )
    assert r.status_code == 200
    assert r.json() == {"counted_s": 12.4, "counted_chars": 85}
    assert voice.daily.used_seconds == pytest.approx(12.4)
    assert voice.daily.used_chars == 85
    assert voice.ledger.runs["abcdef123456"]["said"] == 85


def test_speakable_cleaning_and_streaming_buffer():
    assert speakable("See [Ledras](https://example.com) — **busy** now → 42 cars 🚗!") == "See Ledras, busy now to 42 cars !"
    assert not sayable("...")

    buf = SpeakableBuffer()
    out: list[str] = []
    for delta in ["Check [Led", "ras Street](https://nicosia.cy) ", "e.g. near the gate. ", "Πόσο κόσμο έχει; ", "Busy."]:
        out.extend(buf.push(delta))
    out.extend(buf.flush())
    joined = " ".join(out)
    assert "https://" not in joined
    assert "Ledras Street" in joined
    assert "Πόσο κόσμο έχει;" in joined
    assert joined.endswith("Busy.")


def test_format_context_includes_interrupted_after():
    ctx = format_context({"spoken": {"language": "en", "interrupted_after": "There are 40 cars"}}, NOW)
    assert "spoken: yes, your answer is read aloud, so at most three short sentences; they spoke English" in ctx
    assert 'they interrupted your previous answer after hearing: "There are 40 cars"' in ctx


def test_nicosia_livekit_llm_streams_tts_forwards_ui_and_handles_interruption():
    from livekit.agents.llm import ChatContext

    seen_calls: list[dict] = []
    stopped: list[tuple[str, str]] = []
    emitted_data: list[dict] = []

    async def fake_stream_turn(*, message, conversation_id, context, user):
        seen_calls.append({"message": message, "cid": conversation_id, "context": context, "user": user})
        yield {"type": "conversation", "id": conversation_id or "conv-1", "run": "run123456789"}
        yield {"type": "tool_start", "id": "t1", "name": "get_traffic"}
        yield {"type": "ui", "action": "show_layer", "layer": {"ref": "layer-1"}}
        yield {"type": "tool_end", "id": "t1", "name": "get_traffic", "ok": True, "summary": "40 cars"}
        yield {"type": "text", "text": "Traffic near **Ledras Street** is light. "}
        yield {"type": "text", "text": "Only 40 cars passed."}
        yield {"type": "follow_ups", "next": ["Check parking"]}
        yield {"type": "done"}

    async def fake_stop(cid, run_id):
        stopped.append((cid, run_id))

    async def fake_fetch_context():
        return {"map_view": {"center": [33.36, 35.17], "zoom": 15}, "hints": ["Ledras"]}

    async def fake_emit(payload):
        emitted_data.append(payload)

    client = NicosiaTurnClient(stream_turn=fake_stream_turn, stop_fn=fake_stop)
    lk_llm = NicosiaLiveKitLLM(
        client,
        language="en",
        user="alice",
        fetch_context=fake_fetch_context,
        emit_data=fake_emit,
    )

    async def run_one(prompt_text: str) -> list[str]:
        ctx = ChatContext()
        ctx.add_message(role="user", content=prompt_text)
        chunks: list[str] = []
        async with lk_llm.chat(chat_ctx=ctx) as stream:
            async for chunk in stream:
                if chunk.delta and chunk.delta.content:
                    chunks.append(chunk.delta.content)
        return chunks

    spoken_chunks = run(run_one("How busy is Ledras?"))
    assert spoken_chunks[0].strip() == HOLDING["en"]
    full_spoken = "".join(spoken_chunks)
    assert "Traffic near Ledras Street is light." in full_spoken
    assert "Only 40 cars passed." in full_spoken
    assert "**" not in full_spoken

    # UI & tool events were forwarded over data channel
    event_types = [p["event"]["type"] for p in emitted_data if p["kind"] == "chat_event"]
    assert event_types == ["conversation", "tool_start", "ui", "tool_end", "text", "text", "follow_ups", "done"]
    assert emitted_data[0]["kind"] == "turn_start"
    assert emitted_data[-1] == {"kind": "turn_end", "turn_key": emitted_data[0]["turn_key"], "status": "done"}
    assert "hints" not in seen_calls[0]["context"]
    assert seen_calls[0]["context"]["map_view"]["zoom"] == 15

    # Interruption on previous answer feeds into the next turn's context
    lk_llm.note_interrupted("Traffic near Ledras Street is")
    run(run_one("Continue"))
    assert seen_calls[1]["cid"] == "conv-1"
    assert seen_calls[1]["context"]["spoken"]["interrupted_after"] == "Traffic near Ledras Street is"


def test_nicosia_livekit_llm_fallback_on_rpc_error_and_cancellation_stops_turn():
    from livekit.agents.llm import ChatContext

    stopped: list[tuple[str, str]] = []
    emitted_data: list[dict] = []

    async def slow_stream_turn(*, message, conversation_id, context, user):
        yield {"type": "conversation", "id": "conv-cancel", "run": "abcdef123456"}
        await asyncio.sleep(5)
        yield {"type": "text", "text": "Never reached."}

    async def failing_rpc():
        raise TimeoutError("browser offline")

    client = NicosiaTurnClient(
        stream_turn=slow_stream_turn,
        stop_fn=lambda cid, r: _record_stop(stopped, cid, r),
    )
    lk_llm = NicosiaLiveKitLLM(
        client,
        initial_context={"map_view": {"center": [33.35, 35.16], "zoom": 13}},
        fetch_context=failing_rpc,
        emit_data=lambda p: _append_async(emitted_data, p),
    )

    async def cancel_mid_turn():
        ctx = ChatContext()
        ctx.add_message(role="user", content="Cancel me")
        stream = lk_llm.chat(chat_ctx=ctx)
        task = asyncio.create_task(_drain(stream))
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    run(cancel_mid_turn())
    assert stopped == [("conv-cancel", "abcdef123456")]
    assert any(p.get("kind") == "turn_end" and p.get("status") == "stopped" for p in emitted_data)


async def _record_stop(stopped, cid, run_id):
    stopped.append((cid, run_id))


async def _append_async(target, item):
    target.append(item)


async def _drain(stream):
    async with stream:
        async for _ in stream:
            pass
