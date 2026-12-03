"""The conversation: each turn streamed as Server-Sent Events, the layers it drew, Stop, and a
reset.

A turn runs in its own task. It ends early when the page calls Stop or when the page goes away
(the stream is closed); either way the agent takes the turn out of the history (agent.run_turn).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field
from starlette.types import Message

from chatbot.agent import describe_api_error
from chatbot.chat_images import MAX_CHAT_BODY, MAX_IMAGES, ChatImage, ImageInputError, image_blocks
from chatbot.ratelimit import client_ip
from chatbot.routes import agent_of

log = logging.getLogger("chatbot")
router = APIRouter()
CHAT_KEEPALIVE_S = 20.0

# USD per million tokens: (input, output, cache_read, cache_write_5m, cache_write_1h).
MODEL_PRICES: dict[str, tuple[float, float, float, float, float]] = {
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50, 4.00),
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00, 8.00),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125, 0.20),
    "claude-fable-5-2": (8.00, 40.00, 0.20, 10.00, 16.00),
}


def estimate_turn_usd(totals: dict) -> float:
    """Estimate USD cost for a turn's token usage, using 5m/1h cache write splits when given."""
    model = str(totals.get("model") or "")
    prices = next((p for prefix, p in MODEL_PRICES.items() if model.startswith(prefix)),
                  MODEL_PRICES["claude-sonnet-5-5"])
    in_p, out_p, read_p, w5_p, w1h_p = prices
    cw_1h = int(totals.get("cache_write_1h") or 0)
    cw_5m = int(totals.get("cache_write_5m") or 0)
    cw_total = int(totals.get("cache_write") or 0)
    if cw_1h == 0 and cw_5m == 0 and cw_total > 0:
        cw_5m = cw_total
    return (
        int(totals.get("input") or 0) * in_p
        + int(totals.get("output") or 0) * out_p
        + int(totals.get("cache_read") or 0) * read_p
        + cw_5m * w5_p
        + cw_1h * w1h_p
    ) / 1_000_000.0


class ChatRequest(BaseModel):
    message: str = Field(default="", max_length=4000)
    images: list[ChatImage] = Field(default_factory=list, max_length=MAX_IMAGES)
    conversation_id: str | None = None
    context: dict | None = None
    # Ask in place of this turn and every turn after it (Retry, Edit): the turn number the
    # "turn" event gave.
    replace_turn: int | None = Field(default=None, ge=0)


class ChatBodyRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def bounded(request: Request) -> Response:
            detail = "This message is too large. Attach up to 5 MiB of images in total."
            length = request.headers.get("content-length")
            if length:
                try:
                    if int(length) > MAX_CHAT_BODY:
                        raise HTTPException(413, detail)
                except ValueError:
                    raise HTTPException(400, "Invalid request length.") from None

            received = 0

            async def receive() -> Message:
                nonlocal received
                chunk = await request.receive()
                received += len(chunk.get("body", b""))
                if received > MAX_CHAT_BODY:
                    raise HTTPException(413, detail)
                return chunk

            try:
                return await handler(Request(request.scope, receive=receive))
            except RequestValidationError as error:
                # The default validation response echoes invalid values, including base64.
                issues = [{"loc": problem["loc"], "msg": problem["msg"]} for problem in error.errors()]
                raise HTTPException(422, issues) from None

        return bounded


async def chat(req: ChatRequest, request: Request) -> StreamingResponse:
    if not req.message.strip() and not req.images:
        raise HTTPException(422, "Write a message or attach an image.")
    agent = agent_of(request)
    app_obj = getattr(request, "app", None)
    app_state = getattr(app_obj, "state", None) if app_obj is not None else None
    limiter = getattr(app_state, "chat_limiter", None)
    req_state = getattr(request, "state", None)
    user = getattr(req_state, "user", None) or "local"
    ip = client_ip(request)
    if limiter is not None:
        ok, detail, retry_after = limiter.acquire(f"{user}:{ip}")
        if not ok:
            headers = {"Retry-After": str(retry_after)} if retry_after else None
            raise HTTPException(429, detail, headers=headers)

    released = False

    def release_once() -> None:
        nonlocal released
        if limiter is not None and not released:
            released = True
            limiter.release()

    try:
        try:
            images = await asyncio.to_thread(image_blocks, req.images) if req.images else []
        except ImageInputError as error:
            raise HTTPException(422, str(error)) from None
        conv = agent.conversation(req.conversation_id)
        queue: asyncio.Queue = asyncio.Queue()
        run_id = uuid.uuid4().hex[:12]
        # A spoken turn's speech is counted with it, for the "chat turn" line (chatbot/voice/usage.py).
        voice = getattr(app_state, "voice", None) if app_state is not None else None
        spoken = (req.context or {}).get("spoken")
        ledger = getattr(voice, "ledger", None) if isinstance(spoken, (dict, bool)) else None
        if ledger is not None:
            if isinstance(spoken, dict) and spoken.get("listened_s"):
                voice.listened(f"{user}:{ip}", spoken["listened_s"])  # streamed before this question
            ledger.start(run_id, f"{user}:{ip}", conv.id)
        t_start = time.monotonic()
        usage_totals = {
            "input": 0, "output": 0, "cache_read": 0, "cache_write": 0,
            "cache_write_1h": 0, "cache_write_5m": 0,
            "steps": 0, "tool_calls": 0, "route_reason": "", "model": "",
        }

        def emit_event(event: dict) -> None:
            etype = event.get("type")
            if etype == "usage":
                usage_totals["steps"] += 1
                usage_totals["input"] += int(event.get("input") or 0)
                usage_totals["output"] += int(event.get("output") or 0)
                usage_totals["cache_read"] += int(event.get("cache_read") or 0)
                usage_totals["cache_write"] += int(event.get("cache_write") or 0)
                usage_totals["cache_write_1h"] += int(event.get("cache_write_1h") or 0)
                usage_totals["cache_write_5m"] += int(event.get("cache_write_5m") or 0)
                if event.get("route_reason"):
                    usage_totals["route_reason"] = str(event["route_reason"])
                if event.get("model"):
                    usage_totals["model"] = str(event["model"])
            elif etype == "tool_start":
                usage_totals["tool_calls"] += 1
            queue.put_nowait(event)

        async def run() -> None:
            try:
                async with conv.lock:
                    await agent.run_turn(conv, req.message, req.context, emit_event,
                                         replace=req.replace_turn, images=images)
            except asyncio.CancelledError:  # Stop, or the page went away; this task ends here
                queue.put_nowait({"type": "stopped"})
            except ImageInputError as e:
                queue.put_nowait({"type": "error", "message": str(e)})
            except Exception as e:  # noqa: BLE001 - every failure becomes a message in the chat
                log.exception("turn failed")
                queue.put_nowait({"type": "error", "message": describe_api_error(e)})
            finally:
                conv.runs.pop(run_id, None)
                release_once()
                if usage_totals["model"] or usage_totals["input"] or usage_totals["output"]:
                    ms = int((time.monotonic() - t_start) * 1000)
                    usd = estimate_turn_usd(usage_totals)
                    route = f" route={usage_totals['route_reason']}" if usage_totals["route_reason"] else ""
                    line = ("chat turn user=%s conv=%s model=%s in=%d out=%d cache_read=%d "
                            "cache_write=%d steps=%d tools=%d ms=%d usd=%.5f%s" % (
                                user, conv.id, usage_totals["model"] or "-",
                                usage_totals["input"], usage_totals["output"],
                                usage_totals["cache_read"], usage_totals["cache_write"],
                                usage_totals["steps"], usage_totals["tool_calls"],
                                ms, usd, route))
                    if ledger is not None:  # written once the answer has been said
                        ledger.end(run_id, line)
                    else:
                        log.info(line)
                queue.put_nowait({"type": "done"})

        task = asyncio.create_task(run())
        conv.runs[run_id] = task

        async def events():
            try:
                yield f"data: {json.dumps({'type': 'conversation', 'id': conv.id, 'run': run_id})}\n\n"
                while True:
                    try:
                        event = await asyncio.wait_for(queue.get(), timeout=CHAT_KEEPALIVE_S)
                    except TimeoutError:
                        yield ": keepalive\n\n"
                        continue
                    yield f"data: {json.dumps(event, ensure_ascii=False, default=str)}\n\n"
                    if event["type"] == "done":
                        break
                await task
            finally:
                if not task.done():  # the page closed the stream: nobody is reading the answer
                    task.cancel()

        return StreamingResponse(events(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
    except BaseException:
        release_once()
        raise


router.add_api_route("/api/chat", chat, methods=["POST"], response_class=StreamingResponse,
                     route_class_override=ChatBodyRoute)


@router.post("/api/stop/{cid}/{run}")
async def stop(cid: str, run: str, request: Request) -> dict:
    """Stop a turn (the run id from its "conversation" event). Async on purpose: a task is
    cancelled from the event loop's own thread."""
    conv = agent_of(request).conversations.get(cid)
    task = conv.runs.get(run) if conv else None
    if task is None or task.done():
        return {"stopped": False}
    task.cancel()
    return {"stopped": True}


@router.get("/api/layers/{cid}/{ref}")
def layer(cid: str, ref: str, request: Request) -> JSONResponse:
    conv = agent_of(request).conversations.get(cid)
    if conv is None or ref not in conv.store.layers:
        raise HTTPException(404, "unknown layer")
    return JSONResponse(conv.store.layers[ref])


@router.post("/api/reset/{cid}")
def reset(cid: str, request: Request) -> dict:
    agent_of(request).conversations.pop(cid, None)
    return {"ok": True}
