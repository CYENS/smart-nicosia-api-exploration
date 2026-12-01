"""The twin's voice: the provider the settings chose, what it may spend, and what the page is told
it can do. One `Voice` on the app (app.state.voice)."""

from __future__ import annotations

import logging
import os
import time
from collections.abc import AsyncIterator

from chatbot.settings import Settings
from chatbot.voice.limits import VoiceLimits
from chatbot.voice.provider import LANGUAGES, Clip, Provider, VoiceError, iso639_1

log = logging.getLogger(__name__)

SPEEDS = (0.8, 1.2)  # what the settings' speed may be


class Voice:
    def __init__(self, provider: Provider | None, settings: Settings, *, reason: str = "",
                 limits: VoiceLimits | None = None):
        self.provider = provider
        self.settings = settings
        self.reason = reason  # why there is no provider, in plain words
        self.limits = limits or VoiceLimits()

    @classmethod
    def from_settings(cls, settings: Settings) -> Voice:
        if settings.voice == "fake":
            from chatbot.voice.fake import FakeProvider
            return cls(FakeProvider(), settings)
        if settings.voice == "elevenlabs":
            key = (os.environ.get("ELEVENLABS_API_KEY") or "").strip()
            if not key:
                return cls(None, settings, reason="Talking needs a speech key on the server "
                           "(ELEVENLABS_API_KEY). Typing works as usual.")
            from chatbot.voice.elevenlabs import BASE_URL, ElevenLabs
            return cls(ElevenLabs(key, stt_model=settings.voice_stt_model,
                                  tts_model=settings.voice_tts_model,
                                  base_url=os.environ.get("ELEVENLABS_BASE_URL") or BASE_URL), settings)
        return cls(None, settings, reason="Talking is not set up on this server. Typing works as usual.")

    def require(self) -> Provider:
        if self.provider is None:
            raise VoiceError("unavailable", self.reason, 503)
        return self.provider

    async def capabilities(self) -> dict:
        if self.provider is None:
            return {"available": False, "reason": self.reason}
        try:
            voices = [v.public() for v in await self.provider.voices()]
            voices_error = ""
        except VoiceError as e:  # still usable with the default voice
            voices, voices_error = [], e.message
        return {"available": True, "provider": self.provider.name, "voices": voices,
                "voices_error": voices_error, "default_voice": self.settings.voice_id
                if self.provider.name != "fake" else "fake-calm",
                "languages": [{"code": c, "name": n} for c, n in LANGUAGES.items()],
                "sample_rate": self.provider.sample_rate, "speeds": list(SPEEDS),
                "limits": self.limits.public()}

    async def transcribe(self, clip: Clip, *, key: str, language: str | None,
                         hints: list[str] | None = None, fake_text: str | None = None) -> dict:
        provider = self.require()
        if clip.seconds < self.limits.min_clip_s:
            return {"text": "", "language": language, "ms": 0}
        self.limits.take_clip(key, clip.seconds)
        lang = iso639_1(language) if language and language != "auto" else None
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
                    speed: float, previous_text: str | None) -> AsyncIterator[bytes]:
        """The audio for `text`, checked and budgeted before anything is spent. The first piece
        is fetched before this returns, so a failure is an HTTP error, not a broken stream."""
        provider = self.require()
        text = " ".join(text.split())
        if not text:
            raise VoiceError("bad_text", "There is nothing to say.", 422)
        self.limits.take_chars(key, len(text))
        lang = iso639_1(language)
        speed = min(max(speed, SPEEDS[0]), SPEEDS[1])
        voice = voice or (self.settings.voice_id if provider.name != "fake" else "fake-calm")
        self.limits.enter()
        t0 = time.perf_counter()
        stream = provider.speak(text, voice=voice, language=lang, speed=speed,
                                previous_text=previous_text)
        try:
            first = await anext(stream, b"")
        except BaseException:
            self.limits.leave()
            await stream.aclose()
            raise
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

    async def close(self) -> None:
        if self.provider is not None:
            await self.provider.close()
