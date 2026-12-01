"""ElevenLabs: Scribe hears, a Flash voice speaks, one key for both (ELEVENLABS_API_KEY).

From the API reference (December 2026): speech to text is POST /v1/speech-to-text (multipart:
model_id, file, file_format pcm_s16le_16 for raw 16 kHz PCM, which is the quickest, language_code
as ISO 639-1 or 639-3, keyterms to bias names, tag_audio_events); it answers text and
language_code. Text to speech is POST /v1/text-to-speech/{voice_id}/stream with output_format
pcm_24000 (44.1 kHz PCM needs a Pro plan), streaming raw PCM back. Voices are GET /v2/voices.
Greek, Turkish and Russian are supported both ways. Zero retention (enable_logging=false) is for
enterprise plans only, so it is not asked for; the twin itself never stores audio.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import AsyncIterator, Callable

import httpx2 as httpx

from chatbot.voice.provider import Clip, Transcript, VoiceError, VoiceInfo, iso639_1

log = logging.getLogger(__name__)
BASE_URL = "https://api.elevenlabs.io"
MAX_KEYTERMS = 50  # over 100 bills every clip as 20 seconds; each also adds 20% to the price
VOICES_TTL_S = 3600.0


class ElevenLabs:
    name = "elevenlabs"
    sample_rate = 24_000

    def __init__(self, key: str, *, stt_model: str, tts_model: str, base_url: str = BASE_URL,
                 client: httpx.AsyncClient | None = None):
        self._key = key
        self.stt_model = stt_model
        self.tts_model = tts_model
        self.base_url = base_url.rstrip("/")
        self._client = client
        self._voices: tuple[float, list[VoiceInfo]] | None = None

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self.base_url, headers={"xi-api-key": self._key},
                timeout=httpx.Timeout(20.0, connect=5.0))
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()

    async def transcribe(self, clip: Clip, language: str | None, hints: list[str]) -> Transcript:
        data: dict = {"model_id": self.stt_model, "file_format": "pcm_s16le_16",
                      "tag_audio_events": "false"}
        if language:
            data["language_code"] = language
        terms = [h for h in hints if 0 < len(h) <= 50 and len(h.split()) <= 5
                 and not any(c in h for c in "<>{}[]\\")][:MAX_KEYTERMS]
        if terms:
            data["keyterms"] = terms
        try:
            r = await self.client.post("/v1/speech-to-text", data=data,
                                       files={"file": ("utterance.pcm", clip.pcm, "application/octet-stream")})
        except httpx.HTTPError as e:
            raise _network(e) from None
        if r.status_code != 200:
            raise _status(r.status_code, r.text)
        body = r.json()
        return Transcript(str(body.get("text") or "").strip(), iso639_1(body.get("language_code")),
                          body.get("language_probability"))

    async def speak(self, text: str, *, voice: str, language: str | None, speed: float,
                    previous_text: str | None,
                    on_billed: Callable[[int], None] | None = None) -> AsyncIterator[bytes]:
        body: dict = {"text": text, "model_id": self.tts_model, "apply_text_normalization": "auto",
                      "voice_settings": {"stability": 0.5, "similarity_boost": 0.75,
                                         "speed": min(max(speed, 0.7), 1.2)}}
        if language:
            body["language_code"] = language
        if previous_text:
            body["previous_text"] = previous_text[-400:]
        try:
            async with self.client.stream("POST", f"/v1/text-to-speech/{voice}/stream",
                                          params={"output_format": f"pcm_{self.sample_rate}"},
                                          json=body) as r:
                if r.status_code != 200:
                    raise _status(r.status_code, (await r.aread()).decode("utf-8", "replace"))
                if on_billed:  # the credits it charged, for the cost log (seen: 0.2 a character on Flash)
                    credits = r.headers.get("character-cost") or ""
                    on_billed(int(credits) if credits.isdigit() else len(text))
                async for chunk in r.aiter_bytes():
                    if chunk:
                        yield chunk
        except httpx.HTTPError as e:
            raise _network(e) from None

    async def listen_token(self) -> str:
        """A single-use token for realtime Scribe from the browser (15 minutes, one session), so
        the key stays here."""
        try:
            r = await self.client.post("/v1/single-use-token/realtime_scribe")
        except httpx.HTTPError as e:
            raise _network(e) from None
        if r.status_code != 200:
            raise _status(r.status_code, r.text)
        return str(r.json().get("token") or "")

    async def voices(self) -> list[VoiceInfo]:
        if self._voices and time.monotonic() - self._voices[0] < VOICES_TTL_S:
            return self._voices[1]
        try:
            r = await self.client.get("/v2/voices", params={"page_size": 100, "sort": "name",
                                                            "sort_direction": "asc"})
        except httpx.HTTPError as e:
            raise _network(e) from None
        if r.status_code != 200:
            raise _status(r.status_code, r.text)
        out = []
        for v in r.json().get("voices") or []:
            labels = v.get("labels") or {}
            langs = {iso639_1(x.get("language")) for x in v.get("verified_languages") or []}
            langs.add(iso639_1(labels.get("language")))
            what = ", ".join(str(labels[k]) for k in ("gender", "age", "accent", "descriptive", "use_case")
                             if labels.get(k))
            out.append(VoiceInfo(str(v.get("voice_id")), str(v.get("name") or "Unnamed voice"),
                                 tuple(sorted(x for x in langs if x)), what, v.get("preview_url")))
        self._voices = (time.monotonic(), out)
        return out


def _detail(text: str) -> str:
    try:
        d = json.loads(text).get("detail")
    except (ValueError, AttributeError):
        return ""
    if isinstance(d, dict):
        return " ".join(str(d.get(k) or "") for k in ("status", "message")).strip()
    if isinstance(d, list) and d and isinstance(d[0], dict):
        return str(d[0].get("msg") or "")
    return str(d or "")


def _status(code: int, text: str) -> VoiceError:
    detail = _detail(text)
    log.warning("ElevenLabs answered %s: %s", code, detail[:200])
    low = detail.lower()
    if code == 429 or any(w in low for w in ("quota", "credits", "too_many", "concurren")):
        return VoiceError("limit", "The speech service's limit is reached for now. Answers still "
                          "appear as text.", 429)
    if code == 402:
        return VoiceError("rejected", "That voice needs a paid ElevenLabs plan. Choose one of the "
                          "account's own voices on the admin page.", 502)
    if code in (401, 403):
        return VoiceError("rejected", "The speech service turned the key down. Check "
                          "ELEVENLABS_API_KEY on the server.", 502)
    if code == 422 or code == 400:
        return VoiceError("rejected", "The speech service could not use this request.", 502)
    return VoiceError("failed", f"The speech service had a problem ({code}). Try again in a moment.", 502)


def _network(e: Exception) -> VoiceError:
    log.warning("ElevenLabs unreachable: %s", type(e).__name__)
    if isinstance(e, httpx.TimeoutException):
        return VoiceError("failed", "The speech service took too long to answer.", 504)
    return VoiceError("failed", "The speech service could not be reached.", 502)
