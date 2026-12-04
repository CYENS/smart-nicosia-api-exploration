"""The inspector's endpoints: search everything, one entity, and its last 24 hours. With `?at=`
(the city clock) an entity reads as it was at that moment, and its series covers the 24 hours
around it."""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Query, Request

from collector.http import ApiError

from chatbot.entities import AT_RESOLVERS, HISTORY_KINDS, EntityNotFound, at_moment, public
from chatbot.moments import frame_of, is_future, label
from chatbot.overview import cached, moments_of
from chatbot.routes import agent_of
from chatbot.routes.live import AT, moment
from chatbot.routes.mobility import camera_line_counts, camera_photos_for
from chatbot.web import WebError

router = APIRouter()


def _near(lat: float | None, lon: float | None) -> tuple[float, float] | None:
    return (lon, lat) if lat is not None and lon is not None else None


@router.get("/api/entities/search")
def search(request: Request, q: str = Query("", max_length=120),
           limit: int = Query(24, ge=1, le=60)) -> dict:
    """Devices, register buildings, places and streets matching `q`, from the caches."""
    agent = agent_of(request)
    return {"query": q, "results": agent.entities.search(q, limit),
            "ready": {"places": bool(agent.places and agent.places.ready),
                      "registers": bool(agent.registers and agent.registers.ready)}}


def _get(request: Request, eid: str, lat: float | None, lon: float | None):
    try:
        return agent_of(request).entities.get(eid, _near(lat, lon))
    except EntityNotFound as e:
        raise HTTPException(404, str(e)) from None
    except (ApiError, WebError) as e:
        raise HTTPException(502, f"a data source didn't answer: {e}") from None


def series_end(at: datetime, now: datetime) -> datetime:
    """Where the 24 hours shown around a past moment end: 12 hours after it (on the hour, so
    moving the clock within the hour keeps the same window), and never after now."""
    return min(now, at.replace(minute=0, second=0, microsecond=0) + timedelta(hours=12))


def _at(request: Request, entity: dict, when: datetime) -> dict:
    """The entity at a past or future moment, cached per quarter hour."""
    agent = agent_of(request)
    now = agent.city.now() if getattr(agent, "city", None) is not None else datetime.now().astimezone()
    if is_future(when, now):
        if entity["kind"] in ("spot", "forecast") and entity["kind"] in AT_RESOLVERS:  # kinds that read ahead
            return AT_RESOLVERS[entity["kind"]](agent.entities, entity, when)
        return at_moment(entity, None, False, when, label(frame_of(when)))
    if entity["kind"] in AT_RESOLVERS:  # a kind that reads its own past (road speeds)
        return AT_RESOLVERS[entity["kind"]](agent.entities, entity, when)
    if entity["kind"] not in HISTORY_KINDS or "_device" not in entity:
        return at_moment(entity, None, False, when, label(frame_of(when)))
    moments = moments_of(agent)
    key = f"entity_at:{entity['id'].lower()}:{int(frame_of(when).timestamp())}"
    interp, known = cached(key, 600, lambda: moments.device_at(entity["_device"], when),
                           keep=lambda v: v is not None) or (None, False)
    if interp is None:
        raise HTTPException(503, "the twin's memory could not be read; try again in a moment")
    return at_moment(entity, interp, known, when, label(when))


@router.get("/api/entities/{eid}")
def entity(eid: str, request: Request, lat: float | None = None, lon: float | None = None,
           series: bool = True, at: str | None = AT) -> dict:
    """One entity. `lat`/`lon` say where it was clicked (it saves a lookup for a 3D building);
    `series=false` leaves out the last 24 hours, which /series then fetches; `at` gives it as
    it was at a past moment."""
    when = moment(request, at)
    record = _get(request, eid, lat, lon)
    if when is not None:
        record = _at(request, record, when)
    out = public(record)
    if out.get("kind") == "camera":
        if out.get("counting_lines") and not (when is not None and is_future(when, agent_of(request).city.now())):
            va_ids = sorted({int(l["analytics_id"]) for l in out["counting_lines"]
                             if l.get("analytics_id") is not None})
            counts_map, day_iso = camera_line_counts(agent_of(request), va_ids, when)
            merged = []
            for line in out["counting_lines"]:
                item = dict(line)
                key = (item.get("analytics_id"), item.get("name") or "")
                if key in counts_map:
                    item.update(counts_map[key])
                merged.append(item)
            out["counting_lines"] = merged
            if counts_map and day_iso:
                out["counting_lines_day"] = day_iso
        aliases = [str(out.get("id") or ""), eid]
        for a in out.get("attributes") or []:
            if a.get("label") in ("Device id", "Stream") and a.get("value"):
                aliases.append(str(a["value"]))
            elif a.get("label") == "Counts traffic" and a.get("value"):
                aliases.extend(p.strip() for p in str(a["value"]).split(",") if p.strip())
        out["photos"] = camera_photos_for(agent_of(request), aliases)
    if series:
        out["series"] = _series(request, eid, lat, lon, when)
    return out


@router.get("/api/entities/{eid}/series")
def entity_series(eid: str, request: Request, lat: float | None = None,
                  lon: float | None = None, at: str | None = AT) -> dict:
    when = moment(request, at)
    _get(request, eid, lat, lon)
    return {"id": eid, "series": _series(request, eid, lat, lon, when)}


def _series(request: Request, eid: str, lat: float | None, lon: float | None,
            when: datetime | None = None) -> dict | None:
    agent = agent_of(request)
    if when is not None:
        now = agent.city.now() if getattr(agent, "city", None) is not None else datetime.now().astimezone()
        if is_future(when, now):
            return None
        end = series_end(when, now)
    else:
        end = None
    try:
        return agent.entities.series(eid, _near(lat, lon), end)
    except (ApiError, WebError) as e:
        return {"error": f"the city's API didn't send the history: {e}"}
