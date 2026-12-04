"""Forecast fields over Cyprus for the page (chatbot/fields, docs/forecast-fields.md):

- GET /api/fields: the catalogue of domains, variables, models and their runs.
- GET /api/fields/{domain}/{var}/{day}.png?model=&run=: one variable's frames for a UTC day,
  stacked top to bottom; immutable once the run is in the URL.
- GET /api/fields/point?lat=&lon=&at=&model=: every variable at a point and moment, from the
  kept runs, with no call upstream.
- GET /api/fields/{domain}/lines/{var}/{stamp}.json?model=&run=: one frame's isobars and
  pressure centres (mslp) or freezing line (temp2m) as GeoJSON, worked out once and kept with
  the run (chatbot/fields/contours.py); immutable once the run is in the URL.
- GET /api/fields/{domain}/lines/{var}.json?model=&run=: the run's frames, each with the range
  its lines are drawn from, and whether the temperature goes below 0 °C anywhere.
- GET /api/fields/static/{name}: the land mask, the terrain and each model's ground.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse, Response

from chatbot.fields import NotReady, Unknown, fields_of
from chatbot.fields.contours import lines_of
from chatbot.routes import agent_of

router = APIRouter()

DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
RUN = re.compile(r"^\d{10}$")
STAMP = re.compile(r"^\d{8}T\d{4}Z$")
IMMUTABLE = "public, max-age=31536000, immutable"


def _error(status: int, message: str, **headers) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status,
                        headers={"Cache-Control": "no-store", **headers})


def _moment(at: str | None) -> int | None:
    if at is None or at.strip() == "":
        return None
    s = at.strip()
    if s.lstrip("-").isdigit():
        n = int(s)
        return n // 1000 if n > 10**11 else n
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"at must be an ISO time such as 2026-12-05T12:00Z, not {at!r}") from None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


@router.get("/api/fields")
def fields_catalog(request: Request) -> JSONResponse:
    """Domains, variables (unit, scale and offset, mask, which models have it) and, per model,
    its run, when it was fetched and its valid times, day by day."""
    c = fields_of(agent_of(request)).catalog()
    return JSONResponse(c, headers={
        "Cache-Control": "no-store" if c["fetching"] else "public, max-age=60"})


@router.get("/api/fields/point")
def fields_point(request: Request, lat: float, lon: float, at: str | None = None,
                 model: str | None = None) -> JSONResponse:
    try:
        t = _moment(at)
    except ValueError as e:
        return _error(400, str(e))
    f = fields_of(agent_of(request))
    try:
        out = f.point(lat, lon, t, model)
    except Unknown as e:
        return _error(404 if model else 400, str(e))
    return JSONResponse(out, headers={"Cache-Control": "public, max-age=60"})


def _lines_answer(make, run: str | None) -> Response:
    if run is not None and not RUN.match(run):
        return _error(404, f"the run must be its start as YYYYMMDDHH, such as 2026120400, not {run!r}")
    try:
        data, used_model, used_run = make()
    except NotReady:
        return _error(503, "this model's newest run is being read from the open data bucket; "
                           "try again in a minute", **{"Retry-After": "30"})
    except Unknown as e:
        return _error(404, str(e))
    return Response(data, media_type="application/geo+json", headers={
        "Cache-Control": IMMUTABLE if run else "public, max-age=300",
        "X-Forecast-Model": used_model,
        "X-Forecast-Run": used_run,
    })


@router.get("/api/fields/{domain}/lines/{var}.json")
def fields_lines_index(request: Request, domain: str, var: str, model: str | None = None,
                       run: str | None = None):
    """The run's frames, each with the lowest and highest value its lines are drawn from."""
    lines = lines_of(fields_of(agent_of(request)))
    return _lines_answer(lambda: lines.index(domain, var, model, run), run)


@router.get("/api/fields/{domain}/lines/{var}/{stamp}.json")
def fields_lines(request: Request, domain: str, var: str, stamp: str, model: str | None = None,
                 run: str | None = None):
    """One frame's lines: isobars every whole hPa with H and L, or the freezing line."""
    if not STAMP.match(stamp):
        return _error(404, f"the frame must be its valid time in UTC as YYYYMMDDTHHMMZ, such as "
                           f"20261205T1200Z, not {stamp!r}")
    lines = lines_of(fields_of(agent_of(request)))
    return _lines_answer(lambda: lines.frame(domain, var, stamp, model, run), run)


@router.get("/api/fields/static/{name}")
def fields_static(request: Request, name: str):
    path = fields_of(agent_of(request)).static.files().get(name)
    if path is None:
        return _error(404, f"there is no static field texture called {name}")
    return FileResponse(path, headers={"Cache-Control": "public, max-age=86400"})


@router.get("/api/fields/{domain}/{var}/{day}.png")
def fields_strip(request: Request, domain: str, var: str, day: str, model: str | None = None,
                 run: str | None = None):
    if not DAY.match(day):
        return _error(404, f"the day must be a UTC date such as 2026-12-05, not {day!r}")
    if run is not None and not RUN.match(run):
        return _error(404, f"the run must be its start as YYYYMMDDHH, such as 2026120400, not {run!r}")
    f = fields_of(agent_of(request))
    try:
        data, used_model, used_run = f.strip(domain, var, day, model, run)
    except NotReady:
        return _error(503, "this model's newest run is being read from the open data bucket; "
                           "try again in a minute", **{"Retry-After": "30"})
    except Unknown as e:
        return _error(404, str(e))
    return Response(data, media_type="image/png", headers={
        "Cache-Control": IMMUTABLE if run else "public, max-age=300",
        "X-Forecast-Model": used_model,
        "X-Forecast-Run": used_run,
    })
