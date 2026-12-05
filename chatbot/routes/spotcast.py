"""The spot forecast's API: the table at any point of Cyprus and its sea, the places to ask it
of by name, and a station's measured wind beside what was forecast for it (chatbot/spotcast)."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, HTTPException, Request

from chatbot import spotcast
from chatbot.routes import agent_of
from chatbot.routes.live import AT, moment
from chatbot.spotcast import places as P
from chatbot.spotcast.table import DEFAULT_MODEL

router = APIRouter()


def _sc(request: Request) -> spotcast.Spotcast:
    return spotcast.of_agent(agent_of(request))


def _where(id: str | None, lat: float | None, lon: float | None) -> tuple[float, float]:
    if id:
        where = P.parse(id)
        if where is None:
            raise HTTPException(400, "a spot's id looks like fc-34.93500-32.86300, inside the box around Cyprus")
        return where
    if lat is None or lon is None:
        raise HTTPException(400, "give a spot's id, or its lat and lon")
    return lat, lon


@router.get("/api/forecast/spot")
def forecast_spot(request: Request, id: str | None = None, lat: float | None = None, lon: float | None = None,
                  model: str = DEFAULT_MODEL, step: int = 3, sport: int | None = None) -> dict:
    """The spot table: `id` (fc-<lat>-<lon>) or `lat` and `lon`, one `model`, a 1 or 3 hour `step`;
    `sport` 1 for the kite and sea breeze rows at any coastal spot, 0 for none (by default the
    beaches tagged for them have them)."""
    la, lo = _where(id, lat, lon)
    try:
        return _sc(request).forecast(la, lo, model, step, None if sport is None else bool(sport))
    except spotcast.SpotError as e:
        raise HTTPException(e.status, str(e)) from None


@router.get("/api/forecast/places")
def forecast_places(request: Request, q: str = "", limit: int = 8) -> dict:
    """Towns, villages, peaks, beaches and harbours whose name starts with `q`, each with its spot's id."""
    return {"places": _sc(request).places(q, max(1, min(limit, 20)))}


@router.get("/api/forecast/verify")
def forecast_verify(request: Request, station: str, model: str = DEFAULT_MODEL, at: str | None = AT) -> dict:
    """A Met station's measured wind, gusts and temperature over the last day beside what `model`
    forecast for those hours, the forecast ahead and a one line verdict; `at` ends the day there."""
    when: datetime | None = moment(request, at)
    try:
        return _sc(request).verify(station, model, when)
    except spotcast.SpotError as e:
        raise HTTPException(e.status, str(e)) from None
