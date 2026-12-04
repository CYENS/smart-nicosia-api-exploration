"""The admin page's weather forecasting API (`/api/admin/weather`): list available forecast
services (free and API-keyed), inspect active status, switch providers live without a restart,
and test connectivity. Protected by the same admin password as the collectors and voice settings.
"""

from __future__ import annotations

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import JSONResponse

from chatbot.overview import forecast_of
from chatbot.routes import agent_of
from chatbot.routes.collectors import NO_STORE, admin_state, guard_change
from chatbot.weather_forecast import ForecastConfigError

router = APIRouter()


def _report(request: Request) -> JSONResponse:
    wf = forecast_of(agent_of(request))
    body = wf.admin_report()
    body["admin"] = admin_state(request)
    return JSONResponse(body, headers=NO_STORE)


@router.get("/api/admin/weather")
def admin_weather(request: Request) -> JSONResponse:
    """Active weather forecasting configuration, providers, and latest fetch status."""
    return _report(request)


@router.put("/api/admin/weather")
def change_weather(request: Request, body: dict = Body(...)) -> JSONResponse:
    """Switch weather forecast provider or horizon (needs X-Admin-Password)."""
    guard_change(request)
    wf = forecast_of(agent_of(request))
    try:
        wf.change(body)
    except ForecastConfigError as e:
        raise HTTPException(400, str(e)) from None
    return _report(request)


@router.post("/api/admin/weather/test")
def test_weather(request: Request, body: dict | None = Body(default=None)) -> JSONResponse:
    """Run a live test fetch against the active or requested weather provider."""
    guard_change(request)
    wf = forecast_of(agent_of(request))
    provider = body.get("provider") if isinstance(body, dict) else None
    try:
        result = wf.test_provider(provider)
    except ForecastConfigError as e:
        raise HTTPException(400, str(e)) from None
    return JSONResponse(result, headers=NO_STORE)
