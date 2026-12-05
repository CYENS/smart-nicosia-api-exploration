"""The sky from space for the page (chatbot/satellite, docs/weather-satellite.md):

- GET /api/satellite: the box, each layer's first and newest frame, its step and how old the
  newest is, whether the service answers, the frames held and the day's allowance.
- GET /api/satellite/{visible|infrared}/{stamp}.webp: one frame (20261205T0650Z), fetched from
  EUMETSAT the first time it is asked for and kept; immutable.
- GET /api/satellite/lightning/{stamp}.png: the flashes of the 30 minutes up to that frame (a
  five minute stamp) in the twin's colours, the freshest strongest.
- GET /api/satellite/lightning/{stamp}.json: where and when flashes were seen in those minutes.
- GET /api/satellite/point?lat=&lon=&at=: the infrared's cloud at a point, and the nearest
  flashes, at a moment.

A moment ahead of now has no frame (404 with the reason); a frame the service can't give is 503
with what happened; past the day's allowance it is 429. The page says each in plain words.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse, Response

from chatbot.routes import agent_of
from chatbot.satellite import IMAGERY, LAYERS, SatelliteError, satellite_of
from chatbot.satellite.layers import parse_stamp

router = APIRouter()

IMMUTABLE = "public, max-age=31536000, immutable"


def _error(e: SatelliteError | str, status: int = 400) -> JSONResponse:
    body = {"error": str(e), **(e.more if isinstance(e, SatelliteError) else {})}
    return JSONResponse(body, status_code=e.status if isinstance(e, SatelliteError) else status,
                        headers={"Cache-Control": "no-store"})


def _moment(at: str | None, now: int) -> int:
    if at is None or not at.strip():
        return now
    s = at.strip()
    if s.lstrip("-").isdigit():
        n = int(s)
        return n // 1000 if n > 10**11 else n
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


@router.get("/api/satellite")
def satellite_catalog(request: Request) -> JSONResponse:
    sat = satellite_of(agent_of(request))
    return JSONResponse(sat.catalog(), headers={"Cache-Control": "no-store"})


@router.get("/api/satellite/point")
def satellite_point(request: Request, lat: float, lon: float, at: str | None = None) -> JSONResponse:
    sat = satellite_of(agent_of(request))
    try:
        t = _moment(at, sat.now())
    except ValueError:
        return _error("at must be a time such as 2026-12-05T06:50Z")
    out: dict = {"lat": lat, "lon": lon}
    try:
        cl = sat.clouds(t, [{"lat": lat, "lon": lon}])
        out["infrared"] = {"at": cl["at"], "cloud": cl["rows"][0]["cloud"] if cl["rows"] else None}
    except SatelliteError as e:
        out["infrared"] = {"error": str(e)}
    try:
        li = sat.lightning(t)
        near = None
        for c in li["cells"]:
            d = _km(lat, lon, c["lat"], c["lon"])
            if near is None or d < near["km"]:
                near = {"km": round(d, 1), "t": c["t"], "strength": c["strength"]}
        out["lightning"] = {"from": li["from"], "to": li["to"], "nearest": near, "missing": li["missing"]}
    except SatelliteError as e:
        out["lightning"] = {"error": str(e)}
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


@router.get("/api/satellite/lightning/{name}")
def satellite_lightning(request: Request, name: str) -> Response:
    stem, _, ext = name.partition(".")
    t = parse_stamp(stem)
    if t is None or ext not in ("png", "json"):
        return _error("ask for /api/satellite/lightning/<20261205T0700Z>.png or .json", 404)
    sat = satellite_of(agent_of(request))
    try:
        info = sat.lightning(t)
    except SatelliteError as e:
        return _error(e)
    whole = not info["missing"] and info["at"] == t
    cache = IMMUTABLE if whole else "no-store"
    if ext == "json":
        return JSONResponse(info, headers={"Cache-Control": cache})
    path = sat.dir / "lightning" / "window" / info["image"]
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": cache})


@router.get("/api/satellite/{layer}/{name}")
def satellite_frame(request: Request, layer: str, name: str) -> Response:
    stem, _, ext = name.partition(".")
    t = parse_stamp(stem)
    if layer not in IMAGERY or t is None or ext != "webp":
        return _error(f"ask for /api/satellite/<{'|'.join(IMAGERY)}>/<20261205T0650Z>.webp", 404)
    sat = satellite_of(agent_of(request))
    try:
        path = sat.frame(layer, t)
    except SatelliteError as e:
        return _error(e)
    return FileResponse(path, media_type="image/webp", headers={"Cache-Control": IMMUTABLE,
                                                                "X-Frame-Layer": LAYERS[layer].wms})


def _km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(a))
