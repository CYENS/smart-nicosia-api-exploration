"""The twin's voice: the provider the settings chose, what an admin has set (config.py), what it may
spend (limits.py per request and per person, usage.py per day), what each exchange cost (the
ledger), and what the page is told it can do. One `Voice` on the app (app.state.voice)."""

from __future__ import annotations

import json
import logging
import os
import time
import uuid
from collections.abc import AsyncIterator
from datetime import timedelta
from pathlib import Path

from chatbot.settings import Settings, livekit_krisp
from chatbot.voice.config import VOICE_ID, ConfigError, ConfigStore, VoiceConfig, changed, settings_path
from chatbot.voice.hints import hints as name_hints
from chatbot.voice.limits import VoiceLimits
from chatbot.voice.provider import LANGUAGES, Clip, Provider, VoiceError, iso639_1
from chatbot.voice.usage import DailyCap, Ledger

log = logging.getLogger(__name__)

SPEEDS = (0.8, 1.2)  # what the settings' speed may be
OFF_BY_ADMIN = "An admin has switched talking off on this server. Typing works as usual."


class Voice:
    def __init__(self, provider: Provider | None, settings: Settings, *, reason: str = "",
                 limits: VoiceLimits | None = None, daily: DailyCap | None = None,
                 ledger: Ledger | None = None, config_path: Path | None = None):
        self.provider = provider
        self.settings = settings
        self.reason = reason  # why there is no provider, in plain words
        self.limits = limits or VoiceLimits()
        self.daily = daily or DailyCap()
        self.ledger = ledger or Ledger()
        defaults = VoiceConfig(
            enabled=True,
            listening=settings.voice_listening if settings.voice_listening in ("realtime", "clips", "livekit") else "realtime",
            voice_id=settings.voice_id if provider is None or provider.name != "fake" else "fake-calm",
            speaking_model=settings.voice_tts_model, listening_model=settings.voice_stt_model,
            chars_per_day=int(self.daily.chars), seconds_per_day=int(self.daily.seconds),
            clips_per_hour=self.limits.clips_per_hour, chars_per_hour=self.limits.chars_per_hour)
        # The admin's changes are kept on disk for the app's own Voice; tests keep them in memory.
        self.store = ConfigStore(defaults, config_path) if config_path else None
        self.config = defaults
        self.apply(self.store.load() if self.store else defaults)

    @classmethod
    def from_settings(cls, settings: Settings) -> Voice:
        if settings.voice == "fake":
            from chatbot.voice.fake import FakeProvider
            return cls(FakeProvider(), settings, config_path=settings_path())
        if settings.voice == "elevenlabs":
            key = (os.environ.get("ELEVENLABS_API_KEY") or "").strip()
            if not key:
                return cls(None, settings, config_path=settings_path(), reason="Talking needs a speech key "
                           "on the server (ELEVENLABS_API_KEY). Typing works as usual.")
            from chatbot.voice.elevenlabs import BASE_URL, ElevenLabs
            return cls(ElevenLabs(key, stt_model=settings.voice_stt_model,
                                  tts_model=settings.voice_tts_model,
                                  base_url=os.environ.get("ELEVENLABS_BASE_URL") or BASE_URL), settings,
                       config_path=settings_path())
        return cls(None, settings, config_path=settings_path(),
                   reason="Talking is not set up on this server. Typing works as usual.")

    # -- what an admin can change ----------------------------------------------------------

    def apply(self, config: VoiceConfig) -> None:
        self.config = config
        self.daily.chars, self.daily.seconds = config.chars_per_day, config.seconds_per_day
        self.limits.clips_per_hour, self.limits.chars_per_hour = config.clips_per_hour, config.chars_per_hour
        if self.provider is not None:  # the adapters read these on every request
            if hasattr(self.provider, "tts_model"):
                self.provider.tts_model = config.speaking_model  # type: ignore[attr-defined]
            if hasattr(self.provider, "stt_model"):
                self.provider.stt_model = config.listening_model  # type: ignore[attr-defined]

    def livekit_status(self) -> tuple[bool, str]:
        """Whether LiveKit WebRTC voice is configured and usable on this server."""
        if self.provider is None:
            return False, self.reason
        missing = [
            name
            for name, val in (
                ("LIVEKIT_URL", self.settings.livekit_url),
                ("LIVEKIT_API_KEY", self.settings.livekit_api_key),
                ("LIVEKIT_API_SECRET", self.settings.livekit_api_secret),
            )
            if not (val or "").strip()
        ]
        if missing:
            return False, f"LiveKit needs {', '.join(missing)} set on the server."
        return True, ""

    def krisp_enabled(self) -> bool:
        if self.settings.livekit_krisp_enabled is not None:
            return self.settings.livekit_krisp_enabled
        return livekit_krisp(self.settings.livekit_url, None)

    def change(self, patch: object) -> VoiceConfig:
        """An admin's changes: checked (ConfigError), applied at once, kept on disk."""
        config = changed(self.config, patch)
        if config.listening == "livekit":
            ok, reason = self.livekit_status()
            if not ok:
                raise ConfigError(reason)
        if self.store is not None:
            self.store.save(config)
        self.apply(config)
        log.info("voice settings changed: %s", ", ".join(sorted(patch)) if isinstance(patch, dict) else "")
        return config

    async def admin_report(self) -> dict:
        from chatbot.voice.config import LISTENING_MODELS, LISTENING_MODES, SPEAKING_MODELS
        voices, voices_error = [], ""
        if self.provider is not None:
            try:
                voices = [v.public() for v in await self.provider.voices()]
            except VoiceError as e:
                voices_error = e.message
        lk_ok, lk_reason = self.livekit_status()
        return {"provider": self.provider.name if self.provider else None,
                "unavailable": None if self.provider else self.reason,
                "livekit_available": lk_ok,
                "livekit_reason": lk_reason,
                "config": self.config.public(),
                "defaults": self.store.defaults.public() if self.store else self.config.public(),
                "voices": voices, "voices_error": voices_error,
                "listening_modes": [{"id": k, "label": v} for k, v in LISTENING_MODES.items()],
                "speaking_models": [{"id": k, "label": v} for k, v in SPEAKING_MODELS.items()],
                "listening_models": [{"id": k, "label": v} for k, v in LISTENING_MODELS.items()],
                "today": self.daily.public(),
                "limits": self.limits.public()}

    # -- what the page uses ------------------------------------------------------------------

    def require(self) -> Provider:
        if self.provider is None:
            raise VoiceError("unavailable", self.reason, 503)
        if not self.config.enabled:
            raise VoiceError("unavailable", OFF_BY_ADMIN, 503)
        return self.provider

    async def capabilities(self) -> dict:
        lk_ok, lk_reason = self.livekit_status()
        if self.provider is None:
            return {"available": False, "reason": self.reason, "livekit_available": lk_ok, "livekit_reason": lk_reason}
        if not self.config.enabled:
            return {"available": False, "reason": OFF_BY_ADMIN, "livekit_available": lk_ok, "livekit_reason": lk_reason}
        try:
            voices = [v.public() for v in await self.provider.voices()]
            voices_error = ""
        except VoiceError as e:  # still usable with the default voice
            voices, voices_error = [], e.message
        return {"available": True, "provider": self.provider.name, "listener": self.listener(),
                "livekit_available": lk_ok, "livekit_reason": lk_reason,
                "voices": voices,
                "voices_error": voices_error, "default_voice": self.config.voice_id,
                "languages": [{"code": c, "name": n} for c, n in LANGUAGES.items()],
                "sample_rate": self.provider.sample_rate, "speeds": list(SPEEDS),
                "limits": self.limits.public()}

    def listener(self) -> str:
        """How the page listens: livekit when chosen and configured, realtime when chosen and the
        provider streams (the fake provider stands in with a scripted listener), else on-device clips."""
        if self.config.listening == "livekit":
            if self.livekit_status()[0]:
                return "livekit"
            if self.provider is None:
                return "clips"
            return "realtime" if hasattr(self.provider, "listen_token") else "scripted"
        if self.config.listening != "realtime" or self.provider is None:
            return "clips"
        return "realtime" if hasattr(self.provider, "listen_token") else "scripted"

    def listened(self, key: str, seconds: object, *, exchange: bool = True) -> float:
        """Seconds of microphone the page streamed to the speech service (realtime), counted for
        the day and (`exchange`) for the person's next spoken turn. The page says; it is clamped."""
        try:
            s = min(max(float(seconds), 0.0), 3600.0)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 0.0
        if s:
            self.daily.add_seconds(s)
            if exchange:
                self.ledger.add_heard(key, s)
        return s

    async def transcribe(self, clip: Clip, *, key: str, language: str | None,
                         hints: list[str] | None = None, fake_text: str | None = None) -> dict:
        provider = self.require()
        if clip.seconds < self.limits.min_clip_s:
            return {"text": "", "language": language, "ms": 0}
        self.limits.take_clip(key, clip.seconds)
        self.daily.take_seconds(clip.seconds)
        self.ledger.add_heard(key, clip.seconds)
        lang = iso639_1(language) if language and language != "auto" else None
        hints = name_hints(lang, hints)
        self.limits.enter()
        t0 = time.perf_counter()
        try:
            if fake_text is not None and provider.name == "fake":
                heard = await provider.transcribe(clip, lang, hints or [], text=fake_text)  # type: ignore[call-arg]
            else:
                heard = await provider.transcribe(clip, lang, hints or [])
        finally:
            self.limits.leave()
        ms = round((time.perf_counter() - t0) * 1000)
        log.info("voice heard %.1f s in %d ms (%s)", clip.seconds, ms, heard.language or "?")
        return {"text": heard.text, "language": heard.language or lang, "ms": ms}

    async def speak(self, text: str, *, key: str, voice: str | None, language: str | None,
                    speed: float, previous_text: str | None, run: str | None = None) -> AsyncIterator[bytes]:
        """The audio for `text`, checked and budgeted before anything is spent. The first piece
        is fetched before this returns, so a failure is an HTTP error, not a broken stream. `run`
        is the chat turn it belongs to, for the cost log."""
        provider = self.require()
        text = " ".join(text.split())
        if not text:
            raise VoiceError("bad_text", "There is nothing to say.", 422)
        self.limits.take_chars(key, len(text))
        self.daily.take_chars(len(text))
        lang = iso639_1(language)
        speed = min(max(speed, SPEEDS[0]), SPEEDS[1])
        billed: list[int] = []
        self.limits.enter()
        t0 = time.perf_counter()
        stream = provider.speak(text, voice=voice or self.config.voice_id, language=lang, speed=speed,
                                previous_text=previous_text, on_billed=billed.append)
        try:
            first = await anext(stream, b"")
        except BaseException:
            self.limits.leave()
            await stream.aclose()
            raise
        self.ledger.add_said(run, len(text), billed[0] if billed else None)
        log.info("voice first audio for %d characters in %d ms", len(text),
                 round((time.perf_counter() - t0) * 1000))

        async def rest() -> AsyncIterator[bytes]:
            try:
                if first:
                    yield first
                async for chunk in stream:
                    yield chunk
            except VoiceError as e:  # mid-sentence: the page hears the sentence end early
                log.warning("voice stream ended early: %s", e.message)
            finally:
                self.limits.leave()
                await stream.aclose()

        return rest()

    async def listen_session(self, *, key: str, language: str | None, hints: list[str]) -> dict:
        """What the page needs to stream the microphone to realtime Scribe itself: a single-use
        token and the connection's options, with the names to listen for (hints.py). Each
        session counts as one question in the hourly budget."""
        provider = self.require()
        if not hasattr(provider, "listen_token"):
            raise VoiceError("unavailable", "Realtime listening needs the ElevenLabs provider.", 501)
        if not self.daily.seconds_left():
            raise VoiceError("limit", "Today's allowance for listening is used up, so the twin "
                             "can't hear questions until midnight. Type them instead.", 429)
        self.limits.take_clip(key, 0)
        token = await provider.listen_token()  # type: ignore[attr-defined]
        params: list[tuple[str, str]] = [
            ("model_id", "scribe_v3_live"), ("audio_format", "pcm_16000"),
            ("commit_strategy", "turn_prediction"), ("include_language_detection", "true")]
        lang = iso639_1(language) if language and language != "auto" else None
        if lang:
            params.append(("language_code", lang))
        params += [("keyterms", h) for h in name_hints(lang, hints)]
        return {"url": "wss://api.elevenlabs.io/v1/speech-to-text/realtime", "params": params + [("token", token)],
                "expires_in_s": 900}

    def livekit_token(self, *, key: str, user: str, conversation_id: str | None = None,
                      language: str | None = None, voice_id: str | None = None,
                      speed: float = 1.0, interrupt: bool = True,
                      hints: list[str] | None = None, initial_context: dict | None = None) -> dict:
        """Mint a short-lived LiveKit room token and dispatch metadata for the agent worker."""
        self.require()
        ok, reason = self.livekit_status()
        if not ok:
            raise VoiceError("unavailable", reason, 503)
        if not self.daily.seconds_left():
            raise VoiceError("limit", "Today's allowance for listening is used up, so the twin "
                             "can't hear questions until midnight. Type them instead.", 429)
        self.limits.take_clip(key, 0)

        from livekit.api import AccessToken, RoomAgentDispatch, RoomConfiguration, VideoGrants

        chosen_voice = voice_id if voice_id and VOICE_ID.match(voice_id) else self.config.voice_id
        chosen_speed = min(max(float(speed), SPEEDS[0]), SPEEDS[1])
        lang = iso639_1(language) if language and language != "auto" else None
        keyterms = name_hints(lang, hints)
        room = f"nicosia-{uuid.uuid4().hex[:12]}"
        identity = f"user-{uuid.uuid4().hex[:10]}"
        krisp = self.krisp_enabled()
        metadata = {
            "conversation_id": conversation_id,
            "user": user,
            "user_key": key,
            "language": lang or "auto",
            "voice_id": chosen_voice,
            "speaking_model": self.config.speaking_model,
            "speed": chosen_speed,
            "interrupt": bool(interrupt),
            "hints": keyterms,
            "krisp_enabled": krisp,
            "initial_context": initial_context or {},
        }
        token = (
            AccessToken(self.settings.livekit_api_key, self.settings.livekit_api_secret)
            .with_identity(identity)
            .with_name(user or "visitor")
            .with_ttl(timedelta(minutes=30))
            .with_grants(VideoGrants(
                room_join=True,
                room=room,
                can_publish=True,
                can_subscribe=True,
                can_publish_data=True,
            ))
            .with_room_config(RoomConfiguration(
                agents=[RoomAgentDispatch(
                    agent_name=self.settings.livekit_agent_name,
                    metadata=json.dumps(metadata, ensure_ascii=False),
                )]
            ))
            .to_jwt()
        )
        return {
            "url": self.settings.livekit_url,
            "token": token,
            "room": room,
            "krisp_enabled": krisp,
            "expires_in_s": 1800,
        }

    def record_livekit_usage(self, key: str, *, heard_s: float = 0.0,
                             said_chars: int = 0, run: str | None = None) -> dict:
        """Record LiveKit session speech-in seconds and TTS characters for daily caps & ledger."""
        s = min(max(float(heard_s), 0.0), 3600.0)
        chars = min(max(int(said_chars), 0), 100_000)
        if s:
            self.daily.add_seconds(s)
            self.ledger.add_heard(key, s)
        if chars:
            self.daily.add_chars(chars)
            self.ledger.add_said(run, chars, None)
        return {"counted_s": s, "counted_chars": chars}

    async def close(self) -> None:
        if self.provider is not None:
            await self.provider.close()
