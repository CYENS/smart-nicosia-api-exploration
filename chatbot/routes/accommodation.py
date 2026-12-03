"""Accommodation endpoints: provider health status and cached stay lookup."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from chatbot.routes import agent_of

router = APIRouter()


@router.get("/api/accommodation/providers")
def accommodation_providers(request: Request) -> dict:
    """List configured accommodation MCP providers and their read-only health."""
    svc = getattr(agent_of(request), "accommodation", None)
    if svc is None:
        return {"enabled": False, "providers": []}
    return {"enabled": True, "providers": svc.providers_summary()}


@router.get("/api/accommodation/stays/{stay_id}")
def accommodation_stay(request: Request, stay_id: str) -> dict:
    """Return a cached stay record by its stay-... id."""
    svc = getattr(agent_of(request), "accommodation", None)
    if svc is None:
        raise HTTPException(503, "Accommodation service is not enabled")
    stay = svc.get_stay(stay_id)
    if stay is None:
        raise HTTPException(404, f"no stay {stay_id!r}")
    return stay
