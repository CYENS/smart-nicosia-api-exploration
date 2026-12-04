"""The city clock: what its track draws (how much of the city the memory covers, hour by hour,
and the events it logged) and every device of a kind at a moment, for restating the map's
layers when the clock is moved."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from chatbot.moments import CLOCK_KINDS, MAX_DAYS, frame_of, is_future, label, local_iso
from chatbot.overview import forecast_of, moments_of
from chatbot.routes import agent_of
from chatbot.routes.live import AT, moment
from chatbot.store import STATE_COLORS
from chatbot.weather_memory import weather_of

router = APIRouter()


@router.get("/api/clock")
def clock(request: Request, days: int = Query(31, ge=1, le=MAX_DAYS)) -> JSONResponse:
    """The track: coverage per kind and in all, per hour, the oldest moment the memory holds,
    the events per hour (cached for 5 minutes), the hours of weather the memory holds, and the
    weather forecast horizon into the future."""
    agent = agent_of(request)
    span = weather_of(agent).span()
    wf = forecast_of(agent)
    now = agent.city.now()
    cfg = wf.config()
    spec = wf.active_spec()
    ceiling = wf.horizon(now)
    return JSONResponse({
        **moments_of(agent).track(days),
        "weather": {
            "from": local_iso(span["from"]) if span["from"] else None,
            "to": local_iso(span["to"]) if span["to"] else None,
        },
        "forecast": {
            "to": local_iso(ceiling),
            "horizon_days": cfg.horizon_days,
            "provider": spec.id,
            "provider_name": spec.name,
            "short": spec.short,
            "tier": spec.tier,
            "predicted": ["weather"],
        },
    }, headers={"Cache-Control": "max-age=120"})


@router.get("/api/clock/states")
def states(request: Request, kind: str = Query(..., max_length=40), at: str | None = AT) -> JSONResponse:
    """Every device of `kind` at the moment `at`: {devices: {id: {s: state, ...values}}}."""
    if kind not in CLOCK_KINDS:
        raise HTTPException(400, f"kind must be one of {', '.join(CLOCK_KINDS)}")
    agent = agent_of(request)
    when = moment(request, at)
    if when is None:
        raise HTTPException(400, "give a past moment as `at`; the layers already show now")
    if is_future(when, agent.city.now()):
        f = frame_of(when)
        return JSONResponse(
            {"kind": kind, "at": local_iso(f), "label": label(f), "known": False, "future": True,
             "coverage_pct": 0.0, "reason": "not predicted yet",
             "colors": {"unknown": STATE_COLORS["unknown"]}, "devices": {}},
            headers={"Cache-Control": "max-age=300"},
        )
    return JSONResponse(moments_of(agent).states_at(kind, when),
                        headers={"Cache-Control": "max-age=300"})
