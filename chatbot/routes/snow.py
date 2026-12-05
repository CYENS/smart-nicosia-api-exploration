"""Snow on Cyprus for the page and its neighbours (chatbot/snow, docs/snow.md):

- GET /api/snow?at=&model=&trial=: where it is snowing at a moment (now by default), with its
  basis (measured or modelled), the snow line, the places, the evidence, and the mask the page
  puts the flakes on. `trial=troodos` lays snow over Troodos to try the flakes, marked a trial.
- GET /api/snow/at?lat=&lon=&at=&model=: {"snowing", "rate_cm_h", "basis", "snow_line_m"} at a
  point; the webcams' inspector asks this of a camera's place.
- GET /api/snow/run?model=&run=: every frame of a kept run with whether snow falls anywhere on
  the island, for the Weather workspace's "Falling snow" switch and the chat's days ahead.

Nothing here calls a public service: the forecast runs on disk and the stations' readings.
"""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from chatbot.fields import NotReady, Unknown, fields_of
from chatbot.routes import agent_of
from chatbot.routes.fields import _moment
from chatbot.snow import snow_of

router = APIRouter()
TRIALS = ("troodos",)


def _error(status: int, message: str, **headers) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status, headers={"Cache-Control": "no-store", **headers})


def service(request: Request):
    agent = agent_of(request)
    env = getattr(agent, "environment", None)
    return snow_of(fields_of(agent), getattr(env, "measured", None))


@router.get("/api/snow")
def snow_now(request: Request, at: str | None = None, model: str | None = None,
             trial: str | None = None, mask: bool = True) -> JSONResponse:
    try:
        t = _moment(at)
    except ValueError as e:
        return _error(400, str(e))
    if trial is not None and trial not in TRIALS:
        return _error(400, f"trial must be one of {', '.join(TRIALS)}")
    try:
        out = service(request).answer(t, model, trial=trial, mask=mask)
    except NotReady:
        return _error(503, "the forecast's first run is being read; ask again in a minute", **{"Retry-After": "60"})
    except Unknown as e:
        return _error(404, str(e))
    # A moment now changes as the stations report (every 10 minutes); a past or future moment
    # only when a new model run lands.
    return JSONResponse(out, headers={"Cache-Control": "public, max-age=60" if out["now"] else "public, max-age=300"})


@router.get("/api/snow/at")
def snow_at(request: Request, lat: float, lon: float, at: str | None = None,
            model: str | None = None) -> JSONResponse:
    try:
        t = _moment(at)
    except ValueError as e:
        return _error(400, str(e))
    try:
        out = service(request).at_point(lat, lon, t, model)
    except NotReady:
        return _error(503, "the forecast's first run is being read; ask again in a minute", **{"Retry-After": "60"})
    except Unknown as e:
        return _error(404 if model else 400, str(e))
    return JSONResponse(out, headers={"Cache-Control": "public, max-age=60"})


@router.get("/api/snow/run")
def snow_run(request: Request, model: str | None = None, run: str | None = None) -> JSONResponse:
    try:
        out = service(request).run_index(model, run)
    except NotReady:
        return _error(503, "the forecast's first run is being read; ask again in a minute", **{"Retry-After": "60"})
    except Unknown as e:
        return _error(404, str(e))
    return JSONResponse(out, headers={"Cache-Control": "public, max-age=31536000, immutable" if run
                                      else "public, max-age=300"})
