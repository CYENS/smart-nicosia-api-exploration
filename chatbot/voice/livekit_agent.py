"""LiveKit Agents (WebRTC) voice worker for the Nicosia Digital Twin.

Bridges WebRTC audio (Krisp BVC + ElevenLabs Scribe v3 Live STT + Silero VAD + LiveKit turn
detection + adaptive interruption + ElevenLabs Flash TTS) to the FastAPI chatbot's `/api/chat`
SSE endpoint so Claude remains the brain with all tools, memory, and prompt caching intact.

Run locally during development:
    uv run chatbot-livekit dev
Or in production (auto-started by deploy/entrypoint.sh when LIVEKIT_* env vars are set):
    uv run chatbot-livekit start
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx2 as httpx
from dotenv import load_dotenv
from livekit.agents import (
    DEFAULT_API_CONNECT_OPTIONS,
    NOT_GIVEN,
    Agent,
    AgentServer,
    AgentSession,
    AgentStateChangedEvent,
    APIConnectOptions,
    ConversationItemAddedEvent,
    InterruptionOptions,
    JobContext,
    TurnHandlingOptions,
    UserInputTranscribedEvent,
    cli,
    inference,
    llm,
    room_io,
)
from livekit.agents.llm import ChatChunk, ChatContext, ChoiceDelta, Tool
from livekit.plugins import elevenlabs, noise_cancellation, silero

from chatbot.auth import COOKIE_NAME, load_users, session_secret, sign_session
from chatbot.settings import ROOT, load_settings
from chatbot.voice.hints import hints as name_hints
from chatbot.voice.provider import LANGUAGES, iso639_1
from chatbot.voice.text import HOLDING, SpeakableBuffer, sayable, speakable

log = logging.getLogger("chatbot.livekit")

DATA_TOPIC_EVENTS = "nicosia.events"
DATA_TOPIC_CONTROL = "nicosia.control"
RPC_GET_CONTEXT = "nicosia.getContext"


class NicosiaTurnClient:
    """HTTP/SSE client connecting the LiveKit worker to the FastAPI chatbot server."""

    def __init__(
        self,
        base_url: str | None = None,
        *,
        stream_turn: Callable[..., AsyncIterator[dict[str, Any]]] | None = None,
        stop_fn: Callable[[str, str], Awaitable[None]] | None = None,
        usage_fn: Callable[..., Awaitable[None]] | None = None,
    ) -> None:
        settings = load_settings()
        env_url = (os.environ.get("CHATBOT_INTERNAL_URL") or "").strip()
        self.base_url = (base_url or env_url or f"http://127.0.0.1:{settings.port}").rstrip("/")
        self._stream_turn = stream_turn
        self._stop_fn = stop_fn
        self._usage_fn = usage_fn

    def _auth_headers(self, user: str) -> dict[str, str]:
        mode, users = load_users()
        if mode != "cookie" or not users:
            return {}
        chosen = user if (user in users or "*" in users) else next(iter(users))
        token = sign_session(chosen, session_secret(users), ttl_s=3600)
        return {"Cookie": f"{COOKIE_NAME}={token}"}

    async def stream_chat(
        self,
        *,
        message: str,
        conversation_id: str | None,
        context: dict[str, Any],
        user: str = "local",
    ) -> AsyncIterator[dict[str, Any]]:
        if self._stream_turn is not None:
            async for event in self._stream_turn(
                message=message,
                conversation_id=conversation_id,
                context=context,
                user=user,
            ):
                yield event
            return

        payload: dict[str, Any] = {
            "message": message,
            "conversation_id": conversation_id,
            "context": context,
        }
        headers = self._auth_headers(user)
        async with httpx.AsyncClient(base_url=self.base_url, headers=headers, timeout=None) as client:
            async with client.stream("POST", "/api/chat", json=payload) as resp:
                if resp.status_code >= 400:
                    raw = await resp.aread()
                    detail = raw.decode("utf-8", errors="replace")[:300]
                    try:
                        parsed = json.loads(detail)
                        if isinstance(parsed, dict) and isinstance(parsed.get("detail"), str):
                            detail = parsed["detail"]
                    except ValueError:
                        pass
                    raise RuntimeError(f"Chat request failed (HTTP {resp.status_code}): {detail}")
                async for line in resp.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    try:
                        event = json.loads(line[6:])
                    except ValueError:
                        continue
                    if isinstance(event, dict):
                        yield event

    async def stop_turn(self, conversation_id: str, run_id: str, *, user: str = "local") -> None:
        if self._stop_fn is not None:
            await self._stop_fn(conversation_id, run_id)
            return
        headers = self._auth_headers(user)
        try:
            async with httpx.AsyncClient(base_url=self.base_url, headers=headers, timeout=5.0) as client:
                await client.post(f"/api/stop/{conversation_id}/{run_id}")
        except Exception as exc:  # noqa: BLE001
            log.debug("stop_turn failed for %s/%s: %s", conversation_id, run_id, exc)

    async def report_usage(
        self,
        *,
        user: str = "local",
        heard_s: float = 0.0,
        said_chars: int = 0,
        run_id: str | None = None,
    ) -> None:
        if heard_s <= 0 and said_chars <= 0:
            return
        if self._usage_fn is not None:
            await self._usage_fn(heard_s=heard_s, said_chars=said_chars, run_id=run_id)
            return
        headers = self._auth_headers(user)
        body: dict[str, Any] = {"heard_s": heard_s, "said_chars": said_chars}
        if run_id:
            body["run"] = run_id
        try:
            async with httpx.AsyncClient(base_url=self.base_url, headers=headers, timeout=5.0) as client:
                await client.post("/api/voice/livekit/usage", json=body)
        except Exception as exc:  # noqa: BLE001
            log.debug("report_usage failed: %s", exc)


def _last_user_text(chat_ctx: ChatContext) -> str:
    """Extract the most recent user message text from a LiveKit ChatContext."""
    items = list(chat_ctx.messages()) if hasattr(chat_ctx, "messages") else list(getattr(chat_ctx, "items", []))
    for item in reversed(items):
        if getattr(item, "role", None) == "user":
            text = getattr(item, "text_content", None)
            if isinstance(text, str) and text.strip():
                return text.strip()
    return ""


class NicosiaLiveKitLLM(llm.LLM):
    """LiveKit custom LLM adapter that routes turns through Nicosia's Claude agent."""

    def __init__(
        self,
        turn_client: NicosiaTurnClient,
        *,
        conversation_id: str | None = None,
        language: str = "auto",
        user: str = "local",
        initial_context: dict[str, Any] | None = None,
        fetch_context: Callable[[], Awaitable[dict[str, Any] | None]] | None = None,
        emit_data: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ) -> None:
        super().__init__()
        self.turn_client = turn_client
        self.conversation_id = conversation_id
        self.language = language or "auto"
        self.detected_language: str | None = None
        self.user = user or "local"
        self.initial_context = dict(initial_context or {})
        self.fetch_context = fetch_context
        self.emit_data = emit_data
        self.last_interrupted_heard: str | None = None
        self.last_run_id: str | None = None

    def note_interrupted(self, text: str) -> None:
        cleaned = " ".join((text or "").split()).strip()
        if cleaned:
            self.last_interrupted_heard = cleaned[-240:]

    def chat(
        self,
        *,
        chat_ctx: ChatContext,
        tools: list[Tool] | None = None,
        conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS,
        parallel_tool_calls: Any = NOT_GIVEN,
        tool_choice: Any = NOT_GIVEN,
        extra_kwargs: Any = NOT_GIVEN,
    ) -> llm.LLMStream:
        return NicosiaLiveKitLLMStream(
            self,
            chat_ctx=chat_ctx,
            tools=tools or [],
            conn_options=conn_options,
        )


class NicosiaLiveKitLLMStream(llm.LLMStream):
    """Streams speakable text chunks to LiveKit TTS while forwarding full UI events to React."""

    def __init__(
        self,
        llm_owner: NicosiaLiveKitLLM,
        *,
        chat_ctx: ChatContext,
        tools: list[Tool],
        conn_options: APIConnectOptions,
    ) -> None:
        super().__init__(llm_owner, chat_ctx=chat_ctx, tools=tools, conn_options=conn_options)
        self._owner = llm_owner

    async def _emit_data(self, payload: dict[str, Any]) -> None:
        if self._owner.emit_data is not None:
            try:
                await self._owner.emit_data(payload)
            except Exception as exc:  # noqa: BLE001
                log.debug("emit_data failed: %s", exc)

    def _send_tts_text(self, chunk_id: str, text: str) -> None:
        if not text or not sayable(text):
            return
        self._event_ch.send_nowait(
            ChatChunk(
                id=chunk_id,
                delta=ChoiceDelta(role="assistant", content=text + " "),
            )
        )

    async def _run(self) -> None:
        question = _last_user_text(self.chat_ctx)
        if not question:
            return

        live_ctx: dict[str, Any] = {}
        if self._owner.fetch_context is not None:
            try:
                fetched = await asyncio.wait_for(self._owner.fetch_context(), timeout=2.5)
                if isinstance(fetched, dict):
                    live_ctx = fetched
            except Exception as exc:  # noqa: BLE001
                log.debug("RPC context fetch timed out/failed, using fallback: %s", exc)

        # Keep conversation_id aligned if the frontend reset the chat ("New chat").
        if "conversation_id" in live_ctx:
            cid = live_ctx.pop("conversation_id", None)
            self._owner.conversation_id = cid if isinstance(cid, str) and cid else None
        live_ctx.pop("hints", None)

        context: dict[str, Any] = {**self._owner.initial_context, **live_ctx}
        pref_lang = iso639_1(self._owner.language) if self._owner.language != "auto" else None
        active_lang = self._owner.detected_language or pref_lang
        spoken_meta: dict[str, Any] = {"language": active_lang}
        if self._owner.last_interrupted_heard:
            spoken_meta["interrupted_after"] = self._owner.last_interrupted_heard
            self._owner.last_interrupted_heard = None
        context["spoken"] = spoken_meta

        turn_key = uuid.uuid4().hex[:12]
        await self._emit_data({
            "kind": "turn_start",
            "turn_key": turn_key,
            "question": question,
            "language": active_lang,
        })

        buf = SpeakableBuffer()
        emitted_tts = False
        held = False
        active_cid = self._owner.conversation_id
        active_run: str | None = None
        status = "done"

        try:
            async for event in self._owner.turn_client.stream_chat(
                message=question,
                conversation_id=active_cid,
                context=context,
                user=self._owner.user,
            ):
                etype = event.get("type")
                if etype == "conversation":
                    if isinstance(event.get("id"), str) and event["id"]:
                        active_cid = event["id"]
                        self._owner.conversation_id = active_cid
                    if isinstance(event.get("run"), str) and event["run"]:
                        active_run = event["run"]
                        self._owner.last_run_id = active_run

                await self._emit_data({
                    "kind": "chat_event",
                    "turn_key": turn_key,
                    "event": event,
                })

                if etype == "tool_start":
                    if not emitted_tts and not held:
                        held = True
                        lang_key = active_lang if active_lang in HOLDING else "en"
                        holding_phrase = HOLDING[lang_key]
                        self._send_tts_text(f"{turn_key}-hold", holding_phrase)
                        emitted_tts = True
                    else:
                        for piece in buf.flush():
                            self._send_tts_text(f"{turn_key}-flush", piece)
                            emitted_tts = True
                elif etype == "text":
                    delta = event.get("text")
                    if isinstance(delta, str) and delta:
                        for piece in buf.push(delta):
                            self._send_tts_text(turn_key, piece)
                            emitted_tts = True
                elif etype == "error":
                    msg = event.get("message")
                    if not emitted_tts and isinstance(msg, str) and msg:
                        cleaned = speakable(msg)
                        if sayable(cleaned):
                            self._send_tts_text(f"{turn_key}-err", cleaned)
                            emitted_tts = True

            for piece in buf.flush():
                self._send_tts_text(f"{turn_key}-end", piece)
                emitted_tts = True
        except asyncio.CancelledError:
            status = "stopped"
            if active_cid and active_run:
                try:
                    await asyncio.shield(
                        self._owner.turn_client.stop_turn(active_cid, active_run, user=self._owner.user)
                    )
                except Exception:  # noqa: BLE001
                    pass
            await self._emit_data({"kind": "turn_end", "turn_key": turn_key, "status": "stopped"})
            raise
        except Exception as exc:  # noqa: BLE001
            status = "done"
            log.exception("LiveKit turn failed: %s", exc)
            msg = "Sorry, I couldn't reach the twin right now. Please try again."
            await self._emit_data({
                "kind": "chat_event",
                "turn_key": turn_key,
                "event": {"type": "error", "message": msg},
            })
            if not emitted_tts:
                self._send_tts_text(f"{turn_key}-fail", msg)
        finally:
            if status != "stopped":
                await self._emit_data({"kind": "turn_end", "turn_key": turn_key, "status": status})


class NicosiaVoiceAgent(Agent):
    """Voice agent shell; instructions and tools live on the Claude backend."""

    def __init__(self) -> None:
        super().__init__(instructions="")


def _build_turn_detector() -> Any:
    """Prefer LiveKit Inference TurnDetector; fall back cleanly if local weights aren't cached."""
    try:
        return inference.TurnDetector()
    except Exception as exc:  # noqa: BLE001
        log.warning("TurnDetector unavailable, using STT turn prediction: %s", exc)
        return "stt"


def _parse_metadata(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except ValueError:
        return {}


def create_server(agent_name: str | None = None) -> AgentServer:
    """Create the LiveKit AgentServer and bind the Nicosia twin rtc_session."""
    name = (agent_name or os.environ.get("LIVEKIT_AGENT_NAME") or load_settings().livekit_agent_name).strip() or "nicosia-twin"
    srv = AgentServer()
    srv.rtc_session(agent_name=name)(entrypoint)
    return srv


async def entrypoint(ctx: JobContext) -> None:
    """Handle one LiveKit room session for a browser user."""
    meta = _parse_metadata(ctx.job.metadata)
    settings = load_settings()
    el_key = (os.environ.get("ELEVENLABS_API_KEY") or os.environ.get("ELEVEN_API_KEY") or "").strip()

    user = str(meta.get("user") or "local")
    language = str(meta.get("language") or "auto")
    voice_id = str(meta.get("voice_id") or settings.voice_id)
    speaking_model = str(meta.get("speaking_model") or settings.voice_tts_model)
    speed = min(max(float(meta.get("speed") or 1.0), 0.8), 1.2)
    interrupt = bool(meta.get("interrupt", True))
    krisp_enabled = bool(meta.get("krisp_enabled", False))
    conversation_id = meta.get("conversation_id") if isinstance(meta.get("conversation_id"), str) else None
    initial_context = meta.get("initial_context") if isinstance(meta.get("initial_context"), dict) else {}
    raw_hints = meta.get("hints") if isinstance(meta.get("hints"), list) else []

    lang_code = iso639_1(language) if language != "auto" else None
    keyterms = name_hints(lang_code, [str(h) for h in raw_hints])

    await ctx.connect()
    participant = await ctx.wait_for_participant()
    user_identity = participant.identity

    turn_client = NicosiaTurnClient()

    async def emit_data(payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False, default=str)
        await ctx.room.local_participant.publish_data(
            raw,
            reliable=True,
            destination_identities=[user_identity],
            topic=DATA_TOPIC_EVENTS,
        )

    async def fetch_context() -> dict[str, Any] | None:
        raw = await ctx.room.local_participant.perform_rpc(
            destination_identity=user_identity,
            method=RPC_GET_CONTEXT,
            payload="{}",
            response_timeout=2.5,
        )
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None

    nicosia_llm = NicosiaLiveKitLLM(
        turn_client,
        conversation_id=conversation_id,
        language=language,
        user=user,
        initial_context=initial_context,
        fetch_context=fetch_context,
        emit_data=emit_data,
    )

    vad = silero.VAD.load()
    stt = elevenlabs.STT(
        api_key=el_key or NOT_GIVEN,
        model="scribe_v3_live",
        commit_strategy="turn_prediction",
        include_language_detection=True,
        tag_audio_events=False,
        language_code=lang_code if lang_code else NOT_GIVEN,
        secondary_languages=[c for c in LANGUAGES if c != lang_code] if lang_code else NOT_GIVEN,
        keyterms=keyterms or NOT_GIVEN,
        vad=vad,
    )
    tts = elevenlabs.TTS(
        api_key=el_key or NOT_GIVEN,
        model=speaking_model,
        voice_id=voice_id,
        voice_settings=elevenlabs.VoiceSettings(stability=0.5, similarity_boost=0.75, speed=speed),
    )

    session = AgentSession(
        vad=vad,
        stt=stt,
        llm=nicosia_llm,
        tts=tts,
        turn_handling=TurnHandlingOptions(
            turn_detection=_build_turn_detector(),
            interruption=InterruptionOptions(
                enabled=interrupt,
                mode="adaptive",
                resume_false_interruption=True,
                false_interruption_timeout=2.0,
            ),
        ),
    )

    session_start = time.monotonic()
    last_reported_s = 0.0
    said_chars_total = 0
    reported_chars = 0

    def _flush_usage(run_id: str | None = None) -> None:
        nonlocal last_reported_s, reported_chars
        now_s = time.monotonic() - session_start
        delta_s = max(0.0, now_s - last_reported_s)
        delta_chars = max(0, said_chars_total - reported_chars)
        last_reported_s = now_s
        reported_chars = said_chars_total
        if delta_s > 0.1 or delta_chars > 0:
            asyncio.create_task(
                turn_client.report_usage(
                    user=user,
                    heard_s=round(delta_s, 1),
                    said_chars=delta_chars,
                    run_id=run_id,
                )
            )

    @session.on("user_input_transcribed")
    def _on_user_transcribed(ev: UserInputTranscribedEvent) -> None:
        detected = iso639_1(ev.language)
        if detected:
            nicosia_llm.detected_language = detected
        asyncio.create_task(
            emit_data({
                "kind": "user_transcript",
                "text": ev.transcript,
                "is_final": ev.is_final,
                "language": detected,
            })
        )

    @session.on("conversation_item_added")
    def _on_item_added(ev: ConversationItemAddedEvent) -> None:
        nonlocal said_chars_total
        item = ev.item
        if getattr(item, "role", None) != "assistant":
            return
        text = getattr(item, "text_content", "") or ""
        if getattr(item, "interrupted", False):
            nicosia_llm.note_interrupted(text)
        if text:
            said_chars_total += len(text)
        _flush_usage(nicosia_llm.last_run_id)

    @session.on("agent_state_changed")
    def _on_state_changed(ev: AgentStateChangedEvent) -> None:
        asyncio.create_task(emit_data({"kind": "agent_state", "state": ev.new_state}))

    @ctx.room.on("data_received")
    def _on_data_received(packet: Any) -> None:
        if getattr(packet, "topic", "") != DATA_TOPIC_CONTROL:
            return
        try:
            msg = json.loads(bytes(packet.data).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return
        if not isinstance(msg, dict):
            return
        kind = msg.get("kind")
        if kind == "stop_speech":
            session.interrupt(force=True)
        elif kind == "ptt":
            if msg.get("active"):
                session.interrupt(force=True)
            else:
                session.commit_user_turn()
        elif kind == "hints" and isinstance(msg.get("hints"), list):
            lang_now = iso639_1(nicosia_llm.language) if nicosia_llm.language != "auto" else None
            stt.update_options(keyterms=name_hints(lang_now, [str(h) for h in msg["hints"]]))
        elif kind == "settings":
            new_voice = msg.get("voice_id")
            new_speed = msg.get("speed")
            new_lang = msg.get("language")
            new_interrupt = msg.get("interrupt")
            if isinstance(new_voice, str) or isinstance(new_speed, (int, float)):
                sp = min(max(float(new_speed if isinstance(new_speed, (int, float)) else speed), 0.8), 1.2)
                tts.update_options(
                    voice_id=new_voice if isinstance(new_voice, str) and new_voice else NOT_GIVEN,
                    voice_settings=elevenlabs.VoiceSettings(stability=0.5, similarity_boost=0.75, speed=sp),
                )
            if isinstance(new_lang, str):
                nicosia_llm.language = new_lang or "auto"
                if nicosia_llm.language != "auto":
                    nicosia_llm.detected_language = iso639_1(nicosia_llm.language)
                else:
                    nicosia_llm.detected_language = None
            if isinstance(new_interrupt, bool):
                session.options.interruption["enabled"] = new_interrupt

    nc = noise_cancellation.BVC() if krisp_enabled else None
    await session.start(
        agent=NicosiaVoiceAgent(),
        room=ctx.room,
        room_options=room_io.RoomOptions(
            participant_identity=user_identity,
            audio_input=room_io.AudioInputOptions(noise_cancellation=nc),
        ),
    )

    try:
        await ctx.wait_for_session_end()
    except AttributeError:
        # Older/custom contexts without wait_for_session_end wait until room disconnect.
        done = asyncio.Event()
        ctx.room.on("disconnected", lambda *_: done.set())
        await done.wait()
    finally:
        _flush_usage(nicosia_llm.last_run_id)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    load_dotenv(ROOT / ".env")
    cli.run_app(create_server())


if __name__ == "__main__":
    main()
