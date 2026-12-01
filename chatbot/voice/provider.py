"""The seam between the twin and a speech service: hear one utterance as text, say one piece of
text as a stream of audio, and list the voices. The page never sees a provider or its key; a
second provider is one more module that implements `Provider`.

Audio in is one utterance as 16 kHz mono 16-bit PCM (the page endpoints it and sends a WAV).
Audio out is 16-bit mono PCM at the provider's `sample_rate`, streamed as it is made, so the page
can start playing before the sentence is finished. Nothing is ever written to disk.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Protocol

IN_RATE = 16_000  # what transcribe takes

# Languages the page offers and the prompt names, as ISO 639-1. Providers report 639-3 too.
LANGUAGES = {"en": "English", "el": "Greek", "tr": "Turkish", "ru": "Russian"}
_ISO3 = {"eng": "en", "ell": "el", "gre": "el", "tur": "tr", "rus": "ru", "ara": "ar",
         "fra": "fr", "fre": "fr", "deu": "de", "ger": "de", "ita": "it", "spa": "es",
         "ukr": "uk", "pol": "pl", "ron": "ro", "rum": "ro", "bul": "bg", "heb": "he",
         "zho": "zh", "chi": "zh", "hin": "hi", "fas": "fa", "per": "fa", "jpn": "ja"}


def iso639_1(code: object) -> str | None:
    """A language code as two letters ("ell" and "el-GR" are "el"), or None."""
    if not isinstance(code, str):
        return None
    code = code.strip().lower().replace("_", "-").split("-")[0]
    if len(code) == 2 and code.isalpha():
        return code
    return _ISO3.get(code)


@dataclass(frozen=True)
class Clip:
    """One utterance: 16-bit little-endian mono PCM at IN_RATE."""
    pcm: bytes
    rate: int = IN_RATE

    @property
    def seconds(self) -> float:
        return len(self.pcm) / 2 / self.rate


@dataclass(frozen=True)
class Transcript:
    text: str
    language: str | None = None  # ISO 639-1, when the provider says
    confidence: float | None = None  # of the language, 0 to 1


@dataclass(frozen=True)
class VoiceInfo:
    id: str
    name: str
    languages: tuple[str, ...] = ()  # ISO 639-1 it is known to speak well; empty: any
    description: str = ""
    preview_url: str | None = None
    extra: dict = field(default_factory=dict)

    def public(self) -> dict:
        return {"id": self.id, "name": self.name, "languages": list(self.languages),
                "description": self.description, "preview_url": self.preview_url}


class VoiceError(Exception):
    """A speech request that failed, in words the page can show. `kind` lets the page choose
    what to offer: "unavailable" (not set up), "rejected" (the key or the request), "limit"
    (a quota or rate limit), "failed" (the service, the network)."""

    def __init__(self, kind: str, message: str, status: int = 502):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.status = status


class Provider(Protocol):
    name: str
    sample_rate: int  # of the audio speak() yields

    async def transcribe(self, clip: Clip, language: str | None, hints: list[str]) -> Transcript: ...

    # on_billed gets the characters the service says it charged, once it answers.
    def speak(self, text: str, *, voice: str, language: str | None, speed: float,
              previous_text: str | None,
              on_billed: Callable[[int], None] | None = None) -> AsyncIterator[bytes]: ...

    async def voices(self) -> list[VoiceInfo]: ...

    async def close(self) -> None: ...
