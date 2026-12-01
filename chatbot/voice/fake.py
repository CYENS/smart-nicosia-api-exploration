"""A speech provider that needs no key and spends nothing: every test, and the browser checks, run
the whole loop on it. It is deterministic.

- Hearing: a clip that is silence is heard as nothing. Anything else is heard as the next line of
  its script (CHATBOT_VOICE_FAKE_SCRIPT, lines separated by "|"), or as the text a check asks
  for in the X-Voice-Fake-Text header. Greek letters make it Greek.
- Speaking: a soft hum, one rise and fall per word, about as long as the words would take to
  say, streamed in small pieces after a short wait like a real service.
"""

from __future__ import annotations

import asyncio
import os
import re
from collections.abc import AsyncIterator, Callable

import numpy as np

from chatbot.voice.provider import Clip, Transcript, VoiceError, VoiceInfo

DEFAULT_SCRIPT = ("How busy is the centre right now?",)
GREEK = re.compile(r"[Ͱ-Ͽἀ-῿]")
SILENCE_RMS = 0.01  # of full scale: below this a clip is nobody talking


class FakeProvider:
    name = "fake"
    sample_rate = 24_000

    def __init__(self, script: tuple[str, ...] | None = None, first_byte_s: float = 0.08,
                 chunk_s: float = 0.1, fail: str | None = None):
        env = os.environ.get("CHATBOT_VOICE_FAKE_SCRIPT", "")
        lines = tuple(x.strip() for x in env.split("|") if x.strip())
        self.script = script or lines or DEFAULT_SCRIPT
        self.first_byte_s = first_byte_s
        self.chunk_s = chunk_s
        # CHATBOT_VOICE_FAKE_FAIL=hear|speak makes that direction fail, for the error states.
        self.fail = fail if fail is not None else (os.environ.get("CHATBOT_VOICE_FAKE_FAIL") or None)
        self.heard = 0
        self.spoken: list[str] = []  # what it was asked to say, for tests

    async def transcribe(self, clip: Clip, language: str | None, hints: list[str],
                         text: str | None = None) -> Transcript:
        if self.fail == "hear":
            raise VoiceError("failed", "The speech service could not be reached (a test failure).")
        samples = np.frombuffer(clip.pcm, dtype="<i2").astype(np.float32) / 32768
        if not samples.size or float(np.sqrt(np.mean(samples ** 2))) < SILENCE_RMS:
            return Transcript("", language)
        if not text:
            text = self.script[self.heard % len(self.script)]
            self.heard += 1
        lang = "el" if GREEK.search(text) else (language or "en")
        return Transcript(text, lang, 0.99)

    async def speak(self, text: str, *, voice: str, language: str | None, speed: float,
                    previous_text: str | None,
                    on_billed: Callable[[int], None] | None = None) -> AsyncIterator[bytes]:
        if self.fail == "speak":
            raise VoiceError("failed", "The speech service could not be reached (a test failure).")
        self.spoken.append(text)
        if on_billed:
            on_billed(len(text))
        pcm = hum(text, self.sample_rate, speed)
        step = int(self.sample_rate * self.chunk_s) * 2
        await asyncio.sleep(self.first_byte_s)
        for i in range(0, len(pcm), step):
            yield pcm[i:i + step]
            await asyncio.sleep(0)

    async def voices(self) -> list[VoiceInfo]:
        return [VoiceInfo("fake-calm", "Calm (test voice)", ("en", "el"), "A steady hum for checks"),
                VoiceInfo("fake-bright", "Bright (test voice)", (), "A higher hum for checks")]

    async def close(self) -> None:
        return None


def hum(text: str, rate: int, speed: float = 1.0) -> bytes:
    """A word-shaped hum: one swell per word, 65 ms a letter at speed 1, at most 20 seconds."""
    words = text.split() or [""]
    parts = []
    for i, word in enumerate(words):
        n = int(rate * max(0.12, 0.065 * len(word)) / max(speed, 0.5))
        t = np.arange(n) / rate
        pitch = 170 + 25 * ((i * 7) % 5)
        env = np.sin(np.pi * np.arange(n) / max(n - 1, 1)) ** 2
        parts.append(0.18 * env * np.sin(2 * np.pi * pitch * t))
        parts.append(np.zeros(int(rate * 0.06)))
    wave = np.concatenate(parts)[: rate * 20]
    return (wave * 32767).astype("<i2").tobytes()
