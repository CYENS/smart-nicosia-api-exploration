"""Talking with the twin (chatbot/voice): what voice can do here, hearing one utterance, and saying
one piece of an answer as streamed audio. Behind the same guard as the rest of /api, with hard
caps, hourly budgets and a daily cap, because both directions spend the owner's money. Audio is
never stored.

The admin page reads and changes the voice settings at /api/admin/voice, with the same admin
password as the collectors (routes/collectors.py): reading is open, changing needs it.
"""

from __future__ import annotations

import logging
from urllib.parse import unquote

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from chatbot.ratelimit import client_ip
from chatbot.routes.collectors import NO_STORE, admin_state, guard_change
from chatbot.voice import Voice, VoiceError
from chatbot.voice.config import ConfigError
from chatbot.voice.provider import IN_RATE
from chatbot.voice.wav import read_wav

log = logging.getLogger("chatbot")
router = APIRouter()


def voice_of(request: Request) -> Voice:
    return request.app.state.voice


def _key(request: Request) -> str:
    user = getattr(getattr(request, "state", None), "user", None) or "local"
    return f"{user}:{client_ip(request)}"


def _refusal(e: VoiceError) -> JSONResponse:
    return JSONResponse({"detail": e.message, "kind": e.kind}, status_code=e.status,
                        headers={"Cache-Control": "no-store"})


@router.get("/api/voice")
async def capabilities(request: Request) -> dict:
    """Whether talking works here, the voices, the languages and the limits."""
    return await voice_of(request).capabilities()


async def _body(request: Request, limit: int) -> bytes:
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > limit:
        raise VoiceError("too_long", "That recording is too long. Ask in shorter pieces.", 413)
    out = bytearray()
    async for chunk in request.stream():
        out += chunk
        if len(out) > limit:
            raise VoiceError("too_long", "That recording is too long. Ask in shorter pieces.", 413)
    return bytes(out)


@router.post("/api/voice/transcribe")
async def transcribe(request: Request, language: str = "auto", hint: list[str] = Query(default=[])) -> Response:
    """One utterance (a 16 kHz mono 16-bit WAV as the body) as text and its language."""
    voice = voice_of(request)
    try:
        voice.require()
        body = await _body(request, 64 + int(voice.limits.max_clip_s * IN_RATE * 2) + 4096)
        clip = read_wav(body)
        # What a browser check wants heard, percent-encoded; only the fake provider reads it.
        fake_text = unquote(request.headers.get("x-voice-fake-text") or "")[:400] or None
        heard = await voice.transcribe(clip, key=_key(request), language=language[:8],
                                       hints=[h[:60] for h in hint[:20]], fake_text=fake_text)
    except VoiceError as e:
        return _refusal(e)
    return JSONResponse(heard, headers={"Cache-Control": "no-store"})


class ListenRequest(BaseModel):
    language: str = Field(default="auto", max_length=8)
    hints: list[str] = Field(default_factory=list, max_length=50)


@router.post("/api/voice/listen")
async def listen(req: ListenRequest, request: Request) -> Response:
    """A single-use token and options for streaming the microphone to realtime Scribe from the
    page (the key stays on the server)."""
    try:
        session = await voice_of(request).listen_session(key=_key(request), language=req.language,
                                                         hints=[h[:50] for h in req.hints])
    except VoiceError as e:
        return _refusal(e)
    return JSONResponse(session, headers={"Cache-Control": "no-store"})


class Listened(BaseModel):
    seconds: float = Field(ge=0, le=3600)


@router.post("/api/voice/listened")
async def listened(req: Listened, request: Request) -> dict:
    """Seconds of microphone streamed after the last question (realtime), sent when a
    conversation ends, so the day's count is whole."""
    return {"counted_s": voice_of(request).listened(_key(request), req.seconds, exchange=False)}


class LiveKitTokenRequest(BaseModel):
    conversation_id: str | None = Field(default=None, max_length=64)
    language: str = Field(default="auto", max_length=8)
    voice_id: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    interrupt: bool = True
    hints: list[str] = Field(default_factory=list, max_length=50)
    initial_context: dict | None = None


@router.post("/api/voice/livekit/token")
async def livekit_token(req: LiveKitTokenRequest, request: Request) -> Response:
    """Mint a short-lived LiveKit room token and dispatch the agent worker to a fresh room."""
    user = getattr(getattr(request, "state", None), "user", None) or "local"
    try:
        session = voice_of(request).livekit_token(
            key=_key(request),
            user=str(user),
            conversation_id=req.conversation_id,
            language=req.language,
            voice_id=req.voice_id,
            speed=req.speed,
            interrupt=req.interrupt,
            hints=[h[:50] for h in req.hints],
            initial_context=req.initial_context,
        )
    except VoiceError as e:
        return _refusal(e)
    return JSONResponse(session, headers={"Cache-Control": "no-store"})


class LiveKitUsageRequest(BaseModel):
    heard_s: float = Field(default=0.0, ge=0.0, le=3600.0)
    said_chars: int = Field(default=0, ge=0, le=100_000)
    run: str | None = Field(default=None, pattern=r"^[0-9a-f]{12}$")


@router.post("/api/voice/livekit/usage")
async def livekit_usage(req: LiveKitUsageRequest, request: Request) -> dict:
    """Record speech-in seconds and TTS characters from a LiveKit session."""
    return voice_of(request).record_livekit_usage(
        _key(request), heard_s=req.heard_s, said_chars=req.said_chars, run=req.run
    )


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)  # the budget's own cap is lower
    voice: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    language: str | None = Field(default=None, max_length=8)
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    previous_text: str | None = Field(default=None, max_length=1000)
    run: str | None = Field(default=None, pattern=r"^[0-9a-f]{12}$")  # its chat turn, for the cost log


@router.post("/api/voice/speak")
async def speak(req: SpeakRequest, request: Request) -> Response:
    """A piece of an answer said aloud: 16-bit mono PCM at the rate in X-Sample-Rate, streamed."""
    voice = voice_of(request)
    try:
        audio = await voice.speak(req.text, key=_key(request), voice=req.voice,
                                  language=req.language, speed=req.speed,
                                  previous_text=req.previous_text, run=req.run)
    except VoiceError as e:
        return _refusal(e)
    rate = voice.require().sample_rate
    return StreamingResponse(audio, media_type=f"audio/L16;rate={rate};channels=1",
                             headers={"Cache-Control": "no-store", "X-Sample-Rate": str(rate),
                                      "X-Accel-Buffering": "no"})


# -- the admin page ------------------------------------------------------------------------------


async def _admin(voice: Voice, request: Request) -> JSONResponse:
    body = await voice.admin_report()
    body["admin"] = admin_state(request)
    return JSONResponse(body, headers=NO_STORE)


@router.get("/api/admin/voice")
async def admin_voice(request: Request) -> JSONResponse:
    """The voice settings, the choices, and what talking has spent today."""
    return await _admin(voice_of(request), request)


@router.put("/api/admin/voice")
async def change_voice(request: Request, body: dict = Body(...)) -> JSONResponse:
    """Change some of the voice settings (the admin password in X-Admin-Password)."""
    guard_change(request)
    voice = voice_of(request)
    try:
        voice.change(body)
    except ConfigError as e:
        raise HTTPException(400, str(e)) from None
    return await _admin(voice, request)
