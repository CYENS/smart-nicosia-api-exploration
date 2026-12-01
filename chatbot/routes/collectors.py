"""The admin page's API (`/admin`): every collector described, and its controls.

Reading is open to whoever can open the twin. Changing anything needs the admin password
(CHATBOT_ADMIN_PASSWORD) in the X-Admin-Password header; without one set on the server, the
page is read-only. A browser only sends that header from the twin's own page (any other site
would need a CORS preflight, which this server never grants), and a request a browser marks as
coming from another site is refused before anything else, so no other page can change the
collectors on someone's behalf.

Every change answers with the whole report again, so the page redraws from one shape. A change
applies on the collector's next turn, within seconds, with no restart (chatbot/collectors.py).
"""

from __future__ import annotations

import os
import secrets
import time
from contextlib import contextmanager
from http.client import HTTPException as HTTPClientError
from typing import Annotated, Any, Literal

import duckdb
from fastapi import APIRouter, Body, HTTPException, Path, Query, Request
from fastapi.responses import JSONResponse

from chatbot.collector_replay import ReplayBusy
from chatbot.collectors import BackfillBusy, Collectors, TooSoon, UnknownJob
from chatbot.memory import Unavailable
from collector import history
from collector.request_details import describe_call

router = APIRouter()

NO_STORE = {"Cache-Control": "no-store"}
ADMIN_HEADER = "X-Admin-Password"
WRONG_PASSWORD_PAUSE_S = 1.0  # slows down guessing


def collectors_of(request: Request) -> Collectors:
    c = getattr(request.app.state, "collectors", None)
    if c is None:
        raise HTTPException(503, "the collectors are not set up on this server")
    return c


def admin_state(request: Request) -> dict:
    """Whether changes are possible on this server, and whether this request may make them."""
    expected = os.environ.get("CHATBOT_ADMIN_PASSWORD") or ""
    if not expected:
        return {"configured": False, "unlocked": False}
    given = request.headers.get(ADMIN_HEADER) or ""
    ok = bool(given) and secrets.compare_digest(given.encode(), expected.encode())
    return {"configured": True, "unlocked": ok}


def guard_change(request: Request) -> None:
    """Refuse a change from another site, one without a JSON body, or one without the admin
    password. Called first by every route that changes something."""
    if (request.headers.get("sec-fetch-site") or "") in ("cross-site", "same-site"):
        raise HTTPException(403, "changes are only taken from the twin's own admin page")
    if not (request.headers.get("content-type") or "").startswith("application/json"):
        raise HTTPException(415, "send changes as JSON")
    state = admin_state(request)
    if not state["configured"]:
        raise HTTPException(403, "changes are switched off on this server: set "
                                 "CHATBOT_ADMIN_PASSWORD there to allow them")
    if not state["unlocked"]:
        if request.headers.get(ADMIN_HEADER):
            time.sleep(WRONG_PASSWORD_PAUSE_S)
            raise HTTPException(403, "that admin password isn't right")
        raise HTTPException(403, "changes need the admin password")


def _report(c: Collectors, request: Request, status: int = 200) -> JSONResponse:
    body = c.report()
    body["admin"] = admin_state(request)
    if body["admin"]["configured"] and not body["admin"]["unlocked"] \
            and request.headers.get(ADMIN_HEADER):
        time.sleep(WRONG_PASSWORD_PAUSE_S)  # the report says whether it was right: as slow
    return JSONResponse(body, status_code=status, headers=NO_STORE)


def _on(body: Any) -> bool:
    if not isinstance(body, dict) or not isinstance(body.get("on"), bool):
        raise HTTPException(400, 'send {"on": true} or {"on": false}')
    return body["on"]


@router.get("/api/admin/collectors")
def collectors_report(request: Request) -> JSONResponse:
    return _report(collectors_of(request), request)


@contextmanager
def _history_reader(request: Request):
    try:
        with collectors_of(request).memory.reading(timeout=2.0) as con:
            yield con
    except Unavailable as e:
        if e.reason == "missing":
            raise FileNotFoundError from e
        status = 503 if e.reason == "busy" else 500
        raise HTTPException(status, "collection history couldn't be read. Try again in a moment") from e
    except duckdb.Error as e:
        raise HTTPException(500, "collection history couldn't be read") from e


@router.get("/api/admin/collectors/history")
def collection_history(
    request: Request,
    job: Annotated[str | None, Query(max_length=80)] = None,
    status: Literal["ok", "partial", "error"] | None = None,
    before: Annotated[int | None, Query(gt=0, le=2**63 - 1)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> JSONResponse:
    try:
        with _history_reader(request) as con:
            body = history.list_runs(con, job=job, status=status, before=before, limit=limit)
    except FileNotFoundError:
        body = {"runs": [], "next_before": None}
    return JSONResponse(body, headers=NO_STORE)


@router.get("/api/admin/collectors/history/{run_id}")
def collection_details(
    request: Request,
    run_id: Annotated[int, Path(gt=0, le=2**63 - 1)],
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> JSONResponse:
    body = _run_details(request, run_id, offset=offset, limit=limit)
    cfg = collectors_of(request).config()
    for call in body["calls"]:
        call["request"] = describe_call(call, cfg)
    return JSONResponse(body, headers=NO_STORE)


def _run_details(request: Request, run_id: int, *, offset: int, limit: int) -> dict:
    try:
        with _history_reader(request) as con:
            body = history.run_details(con, run_id, offset=offset, limit=limit)
    except FileNotFoundError:
        body = None
    if body is None:
        raise HTTPException(404, "details are unavailable for this run")
    return body


@router.post("/api/admin/collectors/history/{run_id}/calls/{index}/replay")
def replay_collection_call(
    request: Request,
    run_id: Annotated[int, Path(gt=0, le=2**63 - 1)],
    index: Annotated[int, Path(ge=0, le=2**31 - 1)],
) -> JSONResponse:
    guard_change(request)
    c = collectors_of(request)
    calls = _run_details(request, run_id, offset=index, limit=1)["calls"]
    if not calls:
        raise HTTPException(404, "this run has no such API call")
    call = calls[0]
    details = describe_call(call, c.config())
    if details is None:
        raise HTTPException(422, "this call has no public URL to replay")
    try:
        result = c.replay.run(call["endpoint"], details)
    except ReplayBusy as e:
        raise HTTPException(429, f"try replaying again in {e.retry_after} s",
                            headers={"Retry-After": str(e.retry_after)}) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    except (OSError, HTTPClientError):
        raise HTTPException(502, "the source did not return a readable response") from None
    return JSONResponse(result, headers=NO_STORE)


@router.get("/api/admin/collectors/jobs/{name}/how")
def how_it_is_collected(name: str, request: Request) -> JSONResponse:
    """One job in depth: how it works in plain words, then what the code, the settings and the
    database say about it right now (chatbot/collectors.py, Collectors.how)."""
    c = collectors_of(request)
    try:
        body = c.how(name)
    except UnknownJob:
        raise HTTPException(404, f"there is no collector job called {name!r}") from None
    return JSONResponse(body, headers=NO_STORE)


@router.put("/api/admin/collectors/collecting")
def set_collecting(request: Request, body: Any = Body(None)) -> JSONResponse:
    """Start or pause all collection on this database (Task Scheduler's passes too)."""
    guard_change(request)
    c = collectors_of(request)
    c.set_collecting(_on(body))
    return _report(c, request)


@router.put("/api/admin/collectors/recording")
def set_recording(request: Request, body: Any = Body(None)) -> JSONResponse:
    """Keep, or stop keeping, what the twin's pages fetch."""
    guard_change(request)
    c = collectors_of(request)
    try:
        c.set_recording(_on(body))
    except ValueError as e:
        raise HTTPException(409, str(e)) from None
    return _report(c, request)


@router.patch("/api/admin/collectors/jobs/{name}")
def update_job(name: str, request: Request, body: Any = Body(None)) -> JSONResponse:
    """Switch a job on or off, or change how often it runs: {"enabled", "every_minutes",
    "night_only"}, any of them."""
    guard_change(request)
    c = collectors_of(request)
    if not isinstance(body, dict) or not body:
        raise HTTPException(400, "send the settings to change, such as {\"every_minutes\": 15}")
    try:
        c.update_job(name, body)
    except UnknownJob:
        raise HTTPException(404, f"there is no collector job called {name!r}") from None
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    return _report(c, request)


@router.delete("/api/admin/collectors/jobs/{name}/changes")
def reset_job(name: str, request: Request) -> JSONResponse:
    """Put a job back to its defaults (collector.toml, then the built-in ones)."""
    guard_change(request)
    c = collectors_of(request)
    try:
        c.reset_job(name)
    except UnknownJob:
        raise HTTPException(404, f"there is no collector job called {name!r}") from None
    return _report(c, request)


@router.post("/api/admin/collectors/jobs/{name}/run")
def run_job_now(name: str, request: Request) -> JSONResponse:
    """Run a job straight away, whether or not it is due or switched on; once a minute at most."""
    guard_change(request)
    c = collectors_of(request)
    try:
        c.run_now(name)
    except UnknownJob:
        raise HTTPException(404, f"there is no collector job called {name!r}") from None
    except TooSoon as e:
        raise HTTPException(429, str(e), headers={"Retry-After": str(e.seconds)}) from None
    return _report(c, request, 202)


@router.post("/api/admin/collectors/backfill")
def start_backfill(request: Request, body: Any = Body(None)) -> JSONResponse:
    """Start a gentle history backfill in the background."""
    guard_change(request)
    c = collectors_of(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "send backfill options as a JSON object")
    try:
        c.start_backfill(body)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    except BackfillBusy as e:
        raise HTTPException(409, str(e)) from None
    return _report(c, request, 202)


@router.post("/api/admin/collectors/backfill/stop")
def stop_backfill(request: Request) -> JSONResponse:
    """Ask a running backfill to stop and save its progress."""
    guard_change(request)
    c = collectors_of(request)
    c.stop_backfill()
    return _report(c, request, 200)


# -- the weather's history ----------------------------------------------------------------------


@router.get("/api/admin/collectors/weather/estimate")
def weather_estimate(request: Request, first: str, last: str | None = None, air: bool = True,
                     redo: bool = False) -> JSONResponse:
    """What a weather backfill of these days would fetch and spend, against what the memory
    already holds. Reading only, so open like the report."""
    c = collectors_of(request)
    try:
        body = c.weather_estimate({"first": first, "last": last, "air": air, "redo": redo})
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    return JSONResponse(body, headers=NO_STORE)


@router.post("/api/admin/collectors/weather/backfill")
def start_weather_backfill(request: Request, body: Any = Body(None)) -> JSONResponse:
    """Fill the twin's memory with the weather of past days, a month at a time, in the
    background: {"first", "last", "air", "redo", "max_calls"}."""
    guard_change(request)
    c = collectors_of(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "send the weather backfill's days as a JSON object")
    try:
        c.start_weather_backfill(body)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    except BackfillBusy as e:
        raise HTTPException(409, str(e)) from None
    return _report(c, request, 202)


@router.post("/api/admin/collectors/weather/backfill/stop")
def stop_weather_backfill(request: Request) -> JSONResponse:
    """Ask a running weather backfill to stop; the months it finished are kept."""
    guard_change(request)
    c = collectors_of(request)
    c.stop_weather_backfill()
    return _report(c, request)
