"""Talking with the twin (chatbot/voice): the WAV reader, the fake provider, the ElevenLabs adapter
against a mock transport, the budgets, the routes, and the spoken line and prompt section."""

from __future__ import annotations

import asyncio
import json
import math
import struct
from datetime import datetime, timezone
from urllib.parse import quote

import httpx2 as httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from chatbot import prompt as prompt_mod
from chatbot.agent import format_context, spoken
from chatbot.routes import voice as voice_routes
from chatbot.settings import Settings, memory_path, voice_provider
from chatbot.voice import Voice, VoiceError
from chatbot.voice.elevenlabs import ElevenLabs
from chatbot.voice.fake import FakeProvider
from chatbot.voice.limits import VoiceLimits
from chatbot.voice.provider import Clip, iso639_1
from chatbot.voice.wav import read_wav, wav_bytes
from tests.conftest import FIXTURES

VOICE = FIXTURES / "voice"
NOW = datetime(2026, 12, 1, 15, 0, tzinfo=timezone.utc)


def tone(seconds: float, amp: float = 0.3, rate: int = 16000) -> bytes:
    n = int(seconds * rate)
    return struct.pack(f"<{n}h", *(int(amp * 32767 * math.sin(2 * math.pi * 220 * i / rate)) for i in range(n)))


def run(coro):
    return asyncio.run(coro)


async def collect(stream) -> bytes:
    return b"".join([chunk async for chunk in stream])


# -- the WAV the page sends --------------------------------------------------------------------


def test_reads_the_speech_fixtures():
    clip = read_wav((VOICE / "how_busy_en.wav").read_bytes())
    assert clip.rate == 16000 and 1.5 < clip.seconds < 2.5


def test_wav_round_trip_and_refusals():
    pcm = tone(0.5)
    assert read_wav(wav_bytes(pcm)).pcm == pcm
    with pytest.raises(VoiceError) as e:
        read_wav(b"not audio at all")
    assert e.value.kind == "bad_audio" and e.value.status == 422
    stereo = struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36, b"WAVE", b"fmt ", 16, 1, 2, 16000, 64000, 4, 16, b"data", 0)
    with pytest.raises(VoiceError, match="mono"):
        read_wav(stereo)
    with pytest.raises(VoiceError, match="16 kHz"):
        read_wav(wav_bytes(pcm, rate=44100))


def test_language_codes():
    assert iso639_1("ell") == "el" and iso639_1("el-GR") == "el" and iso639_1("eng") == "en"
    assert iso639_1("") is None and iso639_1(None) is None and iso639_1("xx-yy-zz") == "xx"


# -- the fake provider -------------------------------------------------------------------------


def test_fake_hears_silence_as_nothing_and_speech_as_its_script():
    fake = FakeProvider(script=("How busy is the centre right now?", "Πόσο κόσμο έχει το κέντρο;"))
    assert run(fake.transcribe(Clip(b"\0\0" * 16000), None, [])).text == ""
    first = run(fake.transcribe(Clip(tone(1)), None, []))
    second = run(fake.transcribe(Clip(tone(1)), None, []))
    assert (first.text, first.language) == ("How busy is the centre right now?", "en")
    assert second.language == "el"
    asked = run(fake.transcribe(Clip(tone(1)), "en", [], text="And parking?"))
    assert asked.text == "And parking?"


def test_fake_speaks_a_word_shaped_hum_in_pieces():
    fake = FakeProvider(first_byte_s=0)
    pieces = run(_pieces(fake.speak("Four words, said slowly.", voice="fake-calm", language="en",
                                    speed=1.0, previous_text=None)))
    assert len(pieces) > 3 and all(len(p) % 2 == 0 for p in pieces)
    pcm = b"".join(pieces)
    seconds = len(pcm) / 2 / fake.sample_rate
    assert 1.0 < seconds < 3.0
    assert pcm == b"".join(run(_pieces(fake.speak("Four words, said slowly.", voice="x", language=None,
                                                  speed=1.0, previous_text=None))))  # deterministic
    faster = b"".join(run(_pieces(fake.speak("Four words, said slowly.", voice="x", language=None,
                                             speed=1.2, previous_text=None))))
    assert len(faster) < len(pcm)


async def _pieces(stream):
    return [p async for p in stream]


# -- ElevenLabs, against a mock transport ------------------------------------------------------


def eleven(handler) -> ElevenLabs:
    client = httpx.AsyncClient(base_url="https://api.elevenlabs.io", headers={"xi-api-key": "k"},
                               transport=httpx.MockTransport(handler))
    return ElevenLabs("k", stt_model="scribe_v3", tts_model="eleven_flash_v2_5", client=client)


def test_elevenlabs_transcribe_sends_raw_pcm_and_reads_the_language():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["key"] = request.headers.get("xi-api-key")
        seen["body"] = request.read()
        return httpx.Response(200, json=json.loads((VOICE / "elevenlabs_stt.json").read_text()))

    heard = run(eleven(handler).transcribe(Clip(tone(0.5)), "el", ["Ledras Street", "Eleftheria Square", "bad{term}"]))
    assert (heard.text, heard.language) == ("Πόσο κόσμο έχει το κέντρο τώρα;", "el")
    assert seen["path"] == "/v1/speech-to-text" and seen["key"] == "k"
    body = seen["body"]
    for field, value in (("model_id", b"scribe_v3"), ("file_format", b"pcm_s16le_16"),
                         ("language_code", b"el"), ("tag_audio_events", b"false"),
                         ("keyterms", b"Ledras Street"), ("keyterms", b"Eleftheria Square")):
        assert f'name="{field}"'.encode() in body and value in body
    assert b"bad{term}" not in body  # characters the service refuses are left out


def test_elevenlabs_speak_streams_pcm():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"], seen["params"] = request.url.path, dict(request.url.params)
        seen["json"] = json.loads(request.read())
        return httpx.Response(200, content=b"\x01\x00" * 4800)

    pcm = run(collect(eleven(handler).speak("Hello there.", voice="V1", language="el", speed=1.1,
                                            previous_text="Before.")))
    assert len(pcm) == 9600
    assert seen["path"] == "/v1/text-to-speech/V1/stream"
    assert seen["params"] == {"output_format": "pcm_24000"}
    assert seen["json"]["model_id"] == "eleven_flash_v2_5" and seen["json"]["language_code"] == "el"
    assert seen["json"]["voice_settings"]["speed"] == 1.1 and seen["json"]["previous_text"] == "Before."


@pytest.mark.parametrize("status,body,kind", [
    (401, {"detail": {"status": "invalid_api_key", "message": "Invalid API key"}}, "rejected"),
    (401, {"detail": {"status": "quota_exceeded", "message": "You have 0 credits remaining"}}, "limit"),
    (429, {"detail": {"status": "too_many_concurrent_requests", "message": "busy"}}, "limit"),
    (500, {"detail": "boom"}, "failed"),
])
def test_elevenlabs_errors_become_plain_words(status, body, kind):
    provider = eleven(lambda r: httpx.Response(status, json=body))
    with pytest.raises(VoiceError) as e:
        run(collect(provider.speak("Hi.", voice="V", language=None, speed=1, previous_text=None)))
    assert e.value.kind == kind and "ELEVENLABS" not in e.value.message or kind == "rejected"
    with pytest.raises(VoiceError) as e:
        run(provider.transcribe(Clip(tone(0.3)), None, []))
    assert e.value.kind == kind


def test_elevenlabs_unreachable():
    def handler(request):
        raise httpx.ConnectError("down")

    with pytest.raises(VoiceError, match="could not be reached"):
        run(eleven(handler).transcribe(Clip(tone(0.3)), None, []))


def test_elevenlabs_voices():
    calls = []

    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json=json.loads((VOICE / "elevenlabs_voices.json").read_text()))

    provider = eleven(handler)
    voices = run(provider.voices())
    run(provider.voices())
    assert calls == ["/v2/voices"]  # kept an hour
    george, eleni = voices
    assert george.id == "JBFqnCBsd6RMkjVDRZzb" and george.languages == ("el", "en")
    assert "british" in george.description and eleni.languages == ("el",)


# -- budgets -----------------------------------------------------------------------------------


def test_budgets():
    limits = VoiceLimits(max_clip_s=10, max_text=50, clips_per_hour=2, chars_per_hour=60, max_concurrent=1)
    with pytest.raises(VoiceError) as e:
        limits.take_clip("a", 11)
    assert e.value.status == 413
    limits.take_clip("a", 2)
    limits.take_clip("a", 2)
    with pytest.raises(VoiceError, match="hourly limit"):
        limits.take_clip("a", 2)
    limits.take_clip("b", 2)  # per person
    with pytest.raises(VoiceError):
        limits.take_chars("a", 51)
    limits.take_chars("a", 40, now=0)
    with pytest.raises(VoiceError, match="used up"):
        limits.take_chars("a", 30, now=1)
    limits.take_chars("a", 30, now=3601)  # an hour on
    limits.enter()
    with pytest.raises(VoiceError, match="busy"):
        limits.enter()
    limits.leave()
    limits.enter()


def test_which_provider(monkeypatch):
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)  # other tests load .env, which may have one
    assert voice_provider({}) == "off"
    assert voice_provider({"ELEVENLABS_API_KEY": "k"}) == "elevenlabs"
    assert voice_provider({"ELEVENLABS_API_KEY": "k", "CHATBOT_VOICE": "fake"}) == "fake"
    assert voice_provider({"ELEVENLABS_API_KEY": "k", "CHATBOT_VOICE": "off"}) == "off"
    missing = Voice.from_settings(Settings(voice="elevenlabs"))
    assert missing.provider is None and "ELEVENLABS_API_KEY" in missing.reason


# -- the routes --------------------------------------------------------------------------------


def client_for(voice: Voice) -> TestClient:
    app = FastAPI()
    app.state.voice = voice
    app.include_router(voice_routes.router)
    return TestClient(app)


def fake_voice(**kw) -> Voice:
    return Voice(FakeProvider(first_byte_s=0, **kw), Settings(voice="fake"),
                 limits=VoiceLimits(max_clip_s=5, max_text=200, clips_per_hour=50, chars_per_hour=5000, max_concurrent=4))


def test_routes_say_why_voice_is_off():
    c = client_for(Voice.from_settings(Settings(voice="off")))
    caps = c.get("/api/voice").json()
    assert caps["available"] is False and "Typing works" in caps["reason"]
    r = c.post("/api/voice/transcribe", content=wav_bytes(tone(1)))
    assert r.status_code == 503 and r.json()["kind"] == "unavailable"
    r = c.post("/api/voice/speak", json={"text": "Hello."})
    assert r.status_code == 503 and r.json()["kind"] == "unavailable"


def test_routes_hear_and_speak_on_the_fake():
    c = client_for(fake_voice())
    caps = c.get("/api/voice").json()
    assert caps["available"] and caps["provider"] == "fake" and caps["sample_rate"] == 24000
    assert {v["id"] for v in caps["voices"]} == {"fake-calm", "fake-bright"}
    assert caps["limits"]["max_clip_s"] == 5
    heard = c.post("/api/voice/transcribe?language=auto",
                   content=(VOICE / "how_busy_en.wav").read_bytes()).json()
    assert heard["text"] == "How busy is the centre right now?" and heard["language"] == "en"
    asked = c.post("/api/voice/transcribe", content=(VOICE / "how_busy_el.wav").read_bytes(),
                   headers={"X-Voice-Fake-Text": quote("Πόσο κόσμο έχει το κέντρο τώρα;")}).json()
    assert asked["language"] == "el"
    assert c.post("/api/voice/transcribe", content=wav_bytes(b"\0\0" * 16000)).json()["text"] == ""
    r = c.post("/api/voice/speak", json={"text": "About 40 people are in the centre.", "language": "en"})
    assert r.status_code == 200 and r.headers["x-sample-rate"] == "24000"
    assert r.headers["content-type"].startswith("audio/L16") and len(r.content) > 24000


def test_routes_refuse_what_costs_too_much():
    c = client_for(fake_voice())
    r = c.post("/api/voice/transcribe", content=wav_bytes(tone(6)))
    assert r.status_code == 413 and r.json()["kind"] == "too_long"
    r = c.post("/api/voice/transcribe", content=b"RIFF....nonsense")
    assert r.status_code == 422 and r.json()["kind"] == "bad_audio"
    r = c.post("/api/voice/speak", json={"text": "x" * 201})
    assert r.status_code == 413
    r = c.post("/api/voice/speak", json={"text": "   "})
    assert r.status_code == 422


def test_a_failing_service_is_an_error_before_the_stream():
    c = client_for(fake_voice(fail="speak"))
    r = c.post("/api/voice/speak", json={"text": "Hello."})
    assert r.status_code == 502 and r.json()["kind"] == "failed"
    c = client_for(fake_voice(fail="hear"))
    r = c.post("/api/voice/transcribe", content=wav_bytes(tone(1)))
    assert r.status_code == 502 and "could not be reached" in r.json()["detail"]


# -- the turn: one line in <context>, one section in the prompt ---------------------------------


def test_spoken_line():
    plain = "yes, your answer is read aloud, so at most three short sentences"
    assert spoken(None) is None and spoken("yes") is None and spoken({}) == plain
    assert spoken({"language": "el"}) == plain + "; they spoke Greek"
    assert spoken({"language": "ell"}).endswith("Greek")
    assert spoken({"language": "<b>x</b>"}) == plain
    text = format_context({"spoken": {"language": "el"}}, NOW)
    assert f"spoken: {plain}; they spoke Greek" in text
    assert "spoken" not in format_context({}, NOW)


def test_prompt_section_is_stable_and_keeps_the_tags():
    p = prompt_mod.SYSTEM_PROMPT
    section = p[p.index("## Spoken conversations"):]
    assert '"spoken: yes"' in section and "<next>" in section and "<choices>" in section and "<do>" in section
    assert "{" not in p


# -- what it costs: the daily cap, the ledger, the admin's settings ------------------------------

from chatbot.voice.config import ConfigError, ConfigStore, changed, settings_path  # noqa: E402
from chatbot.voice.usage import DailyCap, Ledger  # noqa: E402


def test_daily_cap_rolls_over_at_midnight():
    day = ["2026-12-01"]
    cap = DailyCap(chars=100, seconds=60, today=lambda: day[0])
    cap.take_chars(90)
    with pytest.raises(VoiceError) as e:
        cap.take_chars(20)
    assert e.value.kind == "speech_limit" and "until midnight" in e.value.message
    cap.take_seconds(59)
    with pytest.raises(VoiceError) as e:
        cap.take_seconds(2)
    assert e.value.kind == "limit" and "Type them instead" in e.value.message
    day[0] = "2026-12-02"
    cap.take_chars(90)
    cap.take_seconds(59)
    assert cap.public()["chars_today"] == 90
    DailyCap(chars=0, seconds=0).take_chars(10**9)  # 0: no cap


def test_ledger_writes_a_spoken_turn_once_its_answer_is_said():
    lines = []
    ledger = Ledger(write=lines.append)
    ledger.add_heard("u:ip", 2.5)
    ledger.start("aaaaaaaaaaaa", "u:ip", "c1")
    ledger.add_said("aaaaaaaaaaaa", 25, 25)  # the opening words, while the turn runs
    ledger.end("aaaaaaaaaaaa", "chat turn user=u conv=c1 model=m in=10 out=20 cache_read=30")
    assert lines == []  # the answer is still being said
    ledger.add_said("aaaaaaaaaaaa", 200, 210)
    ledger.add_said("ffffffffffff", 50, None)  # a turn it does not know: not counted here
    ledger.start("bbbbbbbbbbbb", "u:ip", "c1")  # the next turn: the last answer is over
    assert lines == ["chat turn user=u conv=c1 model=m in=10 out=20 cache_read=30 heard_s=2.5 "
                     "said_chars=225 credits=235"]
    ledger.end("cccccccccccc", "typed turn")  # never started as spoken: written at once
    assert lines[-1] == "typed turn"


def test_admin_settings_are_checked_and_kept(tmp_path):
    voice = Voice(FakeProvider(first_byte_s=0), Settings(voice="fake"), config_path=tmp_path / "v.json",
                  limits=VoiceLimits(max_clip_s=5, max_text=200, clips_per_hour=50, chars_per_hour=5000),
                  daily=DailyCap(chars=1000, seconds=600))
    for bad in ({}, {"nope": 1}, {"enabled": "yes"}, {"speaking_model": "eleven_v9"},
                {"chars_per_day": -1}, {"chars_per_day": 1.5}, {"voice_id": "a b"}):
        with pytest.raises(ConfigError):
            voice.change(bad)
    voice.change({"chars_per_day": 50, "clips_per_hour": 7, "speaking_model": "eleven_multilingual_v2"})
    assert voice.daily.chars == 50 and voice.limits.clips_per_hour == 7
    saved = json.loads((tmp_path / "v.json").read_text())
    assert saved == {"chars_per_day": 50, "clips_per_hour": 7, "speaking_model": "eleven_multilingual_v2"}
    again = Voice(FakeProvider(), Settings(voice="fake"), config_path=tmp_path / "v.json",
                  daily=DailyCap(chars=1000, seconds=600))
    assert again.config.chars_per_day == 50  # kept across a restart
    assert ConfigStore(again.store.defaults, tmp_path / "missing.json").load() == again.store.defaults
    assert changed(again.config, {"enabled": False}).enabled is False


def test_admin_settings_live_beside_the_memory(monkeypatch, tmp_path):
    # Docker keeps only the memory's volume across a deploy, so the admin's changes sit beside it.
    monkeypatch.setenv("COLLECTOR_DB", str(tmp_path / "memory" / "smart_nicosia.duckdb"))
    assert settings_path() == tmp_path / "memory" / "voice_settings.json"
    monkeypatch.delenv("COLLECTOR_DB")
    assert settings_path().parent == memory_path().parent  # data/ in a checkout, as before


def test_routes_count_speech_and_stop_at_the_daily_cap(tmp_path):
    voice = Voice(FakeProvider(first_byte_s=0), Settings(voice="fake"), config_path=tmp_path / "v.json",
                  limits=VoiceLimits(max_clip_s=5, max_text=200, clips_per_hour=50, chars_per_hour=5000, max_concurrent=4),
                  daily=DailyCap(chars=40, seconds=3), ledger=Ledger(write=lambda line: None))
    c = client_for(voice)
    voice.ledger.start("abcdefabcdef", "local:testclient", "c1")
    r = c.post("/api/voice/speak", json={"text": "About 40 people are here.", "run": "abcdefabcdef"})
    assert r.status_code == 200
    assert voice.ledger.runs["abcdefabcdef"]["said"] == 25
    r = c.post("/api/voice/speak", json={"text": "That is close to the midday peak."})
    assert r.status_code == 429 and r.json()["kind"] == "speech_limit"
    assert c.post("/api/voice/transcribe", content=wav_bytes(tone(2))).status_code == 200
    r = c.post("/api/voice/transcribe", content=wav_bytes(tone(2)))
    assert r.status_code == 429 and r.json()["kind"] == "limit" and "Type them" in r.json()["detail"]


def test_admin_routes_read_openly_and_change_with_the_password(tmp_path, monkeypatch):
    voice = Voice(FakeProvider(first_byte_s=0), Settings(voice="fake"), config_path=tmp_path / "v.json")
    c = client_for(voice)
    monkeypatch.delenv("CHATBOT_ADMIN_PASSWORD", raising=False)
    report = c.get("/api/admin/voice").json()
    assert report["provider"] == "fake" and report["admin"] == {"configured": False, "unlocked": False}
    assert {m["id"] for m in report["speaking_models"]} == {"eleven_flash_v2_5", "eleven_multilingual_v2"}
    assert report["today"]["chars_today"] == 0 and len(report["voices"]) == 2
    assert c.put("/api/admin/voice", json={"enabled": False}).status_code == 403  # no password set
    monkeypatch.setenv("CHATBOT_ADMIN_PASSWORD", "s3cret")
    assert c.put("/api/admin/voice", json={"enabled": False}).status_code == 403  # none given
    ok = c.put("/api/admin/voice", json={"enabled": False}, headers={"X-Admin-Password": "s3cret"})
    assert ok.status_code == 200 and ok.json()["config"]["enabled"] is False
    caps = c.get("/api/voice").json()
    assert caps["available"] is False and "admin has switched talking off" in caps["reason"]
    assert c.post("/api/voice/speak", json={"text": "Hi."}).json()["kind"] == "unavailable"
    bad = c.put("/api/admin/voice", json={"chars_per_day": "lots"}, headers={"X-Admin-Password": "s3cret"})
    assert bad.status_code == 400 and "whole number" in bad.json()["detail"]


# -- realtime listening (the spike): a single-use token, never the key -----------------------------


def test_listen_route_mints_a_single_use_token_and_keeps_the_key_on_the_server():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"], seen["key"] = request.url.path, request.headers.get("xi-api-key")
        return httpx.Response(200, json={"token": "sutkn_fixture"})

    voice = Voice(eleven(handler), Settings(voice="elevenlabs"))
    c = client_for(voice)
    r = c.post("/api/voice/listen", json={"language": "el", "hints": ["Λήδρας", "Ledras Street"]})
    assert r.status_code == 200
    body = r.json()
    assert seen == {"path": "/v1/single-use-token/realtime_scribe", "key": "k"}
    params = [tuple(p) for p in body["params"]]
    assert ("token", "sutkn_fixture") in params and ("commit_strategy", "turn_prediction") in params
    assert ("language_code", "el") in params and ("keyterms", "Λήδρας") in params
    assert "k" not in [v for _, v in params] and body["url"].startswith("wss://api.elevenlabs.io/")
    r = client_for(fake_voice()).post("/api/voice/listen", json={})
    assert r.status_code == 501 and r.json()["kind"] == "unavailable"


def test_how_the_page_listens_follows_the_admin_setting(tmp_path):
    voice = Voice(FakeProvider(first_byte_s=0), Settings(voice="fake"), config_path=tmp_path / "v.json")
    c = client_for(voice)
    assert voice.config.listening == "realtime"
    assert c.get("/api/voice").json()["listener"] == "scripted"  # the fake stands in for realtime
    voice.change({"listening": "clips"})
    assert c.get("/api/voice").json()["listener"] == "clips"
    with pytest.raises(ConfigError):
        voice.change({"listening": "telepathy"})
    real = Voice(eleven(lambda r: httpx.Response(200, json={"token": "t"})), Settings(voice="elevenlabs"))
    assert real.listener() == "realtime"
    modes = run(voice.admin_report())["listening_modes"]
    assert {m["id"] for m in modes} == {"realtime", "clips", "livekit"} and "streams to ElevenLabs" in modes[0]["label"]


def test_streamed_seconds_are_counted_and_cap_new_sessions():
    lines = []
    voice = Voice(eleven(lambda r: httpx.Response(200, json={"token": "t"})), Settings(voice="elevenlabs"),
                  daily=DailyCap(chars=1000, seconds=60), ledger=Ledger(write=lines.append))
    c = client_for(voice)
    assert voice.listened("u:ip", 12.5) == 12.5 and voice.listened("u:ip", "lots") == 0.0
    assert voice.listened("u:ip", 99999) == 3600.0  # clamped
    voice.ledger.start("aaaaaaaaaaaa", "u:ip", "c1")
    assert voice.ledger.runs["aaaaaaaaaaaa"]["heard_s"] == 3612.5  # owned by the exchange
    r = c.post("/api/voice/listen", json={})
    assert r.status_code == 429 and "listening is used up" in r.json()["detail"]  # over the day's minute
    assert c.post("/api/voice/listened", json={"seconds": 5}).json() == {"counted_s": 5.0}
    assert voice.ledger.heard == {}  # the tail of a talk is the day's, not the next exchange's


# -- names to listen for ------------------------------------------------------------------------

from chatbot.voice.hints import MAX_HINTS, hints as name_hints  # noqa: E402


def test_hints_put_the_screen_first_and_keep_within_the_services_rules():
    h = name_hints(None, ["Ledras St. cam05", "bad{name}", "x" * 60, "one two three four five six", "Ledras Street"])
    assert h[:2] == ["Ledras St. cam05", "bad name"]  # on screen first, cleaned
    assert len(h) <= MAX_HINTS and len({t.lower() for t in h}) == len(h)  # capped, no repeats
    assert all(len(t) <= 50 and len(t.split()) <= 5 for t in h)
    assert "Ονασαγόρου" in h and "Onasagorou Street" in h  # Auto: both languages
    greek = name_hints("el")
    assert "Ονασαγόρου" in greek and "Onasagorou Street" not in greek
    assert "Onasagorou Street" in name_hints("en") and "Λήδρας" not in name_hints("en")


def test_a_clips_hints_reach_the_speech_service():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = request.read()
        return httpx.Response(200, json={"text": "Parking near Onasagorou Street?", "language_code": "eng"})

    c = client_for(Voice(eleven(handler), Settings(voice="elevenlabs")))
    r = c.post("/api/voice/transcribe?language=en&hint=CYENS&hint=Plateia%20Eleftherias", content=wav_bytes(tone(1)))
    assert r.status_code == 200 and r.json()["text"] == "Parking near Onasagorou Street?"
    body = seen["body"]
    assert b"CYENS" in body and b"Plateia Eleftherias" in body and b"Onasagorou Street" in body


# -- spoken turns at their own effort (CHATBOT_SPOKEN_EFFORT, an experiment, off by default) ------


def test_spoken_turns_can_run_at_their_own_effort_without_touching_the_cache():
    from types import SimpleNamespace

    from chatbot.agent import EFFORT_BETA, Agent, effort_in_force
    from tests.test_chat_basics import FakeClaude, block, final

    def agent_with(effort: str):
        fake = FakeClaude([final([block("text", text="Busy.")]) for _ in range(4)])
        betas = []
        stream = fake._stream

        def recording(**kw):
            betas.append(kw["betas"])
            return stream(**kw)

        fake.beta = SimpleNamespace(messages=SimpleNamespace(stream=recording))
        city = SimpleNamespace(now=lambda: NOW)
        return fake, betas, Agent(Settings(spoken_effort=effort), city, None, None, client=fake)

    def ask(agent, conv, ctx):
        asyncio.run(agent.run_turn(conv, "How busy is it?", ctx, lambda e: None))

    fake, betas, agent = agent_with("low")
    conv = agent.conversation(None)
    ask(agent, conv, {"spoken": {"language": "en"}})
    ask(agent, conv, {"spoken": {"language": "en"}})  # still low: nothing more to say
    ask(agent, conv, {})  # typed: back to the usual effort
    roles = [m["role"] for m in conv.messages]
    assert roles == ["user", "system", "assistant", "user", "assistant", "user", "system", "assistant"]
    assert conv.messages[1] == {"role": "system", "content": [], "output_config": {"effort": "low"}}
    assert conv.messages[6]["output_config"] == {"effort": "medium"}
    assert effort_in_force(conv.messages, "medium") == "medium"
    assert all(EFFORT_BETA in b for b in betas)
    # Earlier requests are a prefix of later ones: the cache keeps them.
    assert fake.calls[1][:3] == fake.calls[0][:2] + [conv.messages[2]]

    fake, betas, agent = agent_with("")  # off: nothing changes
    conv = agent.conversation(None)
    ask(agent, conv, {"spoken": {"language": "en"}})
    assert [m["role"] for m in conv.messages] == ["user", "assistant"]
    assert all(EFFORT_BETA not in b for b in betas)
