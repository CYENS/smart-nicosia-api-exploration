"""The webcams' API (chatbot/webcams, docs/webcams.md).

- `GET /api/webcams`: every camera around Cyprus; or `?near=<lat>,<lon>&km=<n>&limit=<n>`, nearest
  first with `distance_km`; or `?bbox=<west>,<south>,<east>,<north>`. With the summary the
  Layers row says, the credit to show beside them and the provider that ran.
- `GET /api/webcams/{id}`: one camera, its picture renewed when its link is about to run out.
- `GET /api/webcams/fake/{id}.svg` and `/api/webcams/fake/{id}/player`: the fake provider's
  generated pictures and timelapse (404 under any other provider).

The sibling feature (snow on Troodos) reads `?near=`: keep its fields (`id, name, lat, lon,
elevation_m, heading_deg, show, image_url, taken_at, player_url, page_url, operator,
distance_km`) and the top level `credit`; add fields freely.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

from chatbot import webcams
from chatbot.routes import agent_of
from chatbot.webcams.model import ID_RE

router = APIRouter()
NO_STORE = {"Cache-Control": "no-store"}  # picture links run out: never let a browser keep an answer


def _wc(request: Request) -> webcams.Webcams:
    return webcams.of_agent(agent_of(request))


def _floats(text: str, n: int, what: str) -> list[float]:
    try:
        vals = [float(x) for x in text.split(",")]
    except ValueError:
        vals = []
    if len(vals) != n:
        raise HTTPException(400, f"{what} is {n} numbers separated by commas")
    return vals


@router.get("/api/webcams")
def list_webcams(request: Request, near: str | None = None, km: float = 25.0, limit: int | None = None,
                 bbox: str | None = None) -> JSONResponse:
    """Every camera, or those near a point (nearest first), or in a box."""
    wc = _wc(request)
    if near:
        lat, lon = _floats(near, 2, "near (latitude, longitude)")
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise HTTPException(400, "near is a latitude and a longitude")
        cams = wc.near(lat, lon, max(0.1, min(km, 250.0)), max(1, min(limit or 12, 100)))
    elif bbox:
        w, s, e, n = _floats(bbox, 4, "bbox (west, south, east, north)")
        cams = wc.box(s, w, n, e)[:limit] if limit else wc.box(s, w, n, e)
    else:
        cams = wc.all()
        if limit:
            cams = cams[:max(1, min(limit, 500))]
    return JSONResponse({"webcams": cams, "credit": wc.credit(cams), "summary": wc.summary(None if near or bbox else cams),
                         "provider": wc.mode}, headers=NO_STORE)


@router.get("/api/webcams/fake/{cam_id}.svg")
def fake_picture(request: Request, cam_id: str, t: int | None = None, thumb: int = 0) -> Response:
    body = _wc(request).fake_picture(cam_id, t, bool(thumb))
    if body is None:
        raise HTTPException(404, "the fake provider isn't running, or there is no such camera")
    return Response(body, media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=600"})


@router.get("/api/webcams/fake/{cam_id}/player")
def fake_player(request: Request, cam_id: str) -> HTMLResponse:
    body = _wc(request).fake_player(cam_id)
    if body is None:
        raise HTTPException(404, "the fake provider isn't running, or there is no such camera")
    return HTMLResponse(body, headers=NO_STORE)


@router.get("/api/webcams/{cam_id}")
def one_webcam(request: Request, cam_id: str) -> JSONResponse:
    """One camera, with its picture's link renewed when it is about to run out."""
    if not ID_RE.match(cam_id.lower()):
        raise HTTPException(400, "a webcam's id looks like webcam-windy-1611067697")
    wc = _wc(request)
    cam = wc.get(cam_id)
    if cam is None:
        raise HTTPException(404, f"there is no webcam {cam_id}")
    return JSONResponse({"webcam": cam, "credit": cam["credit"], "provider": wc.mode}, headers=NO_STORE)
