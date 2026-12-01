"""Live mobility for the page: the buses on the road, the stops and route shapes they glide
along, road speeds now or at a moment (`?at=`, for the city clock), and the Mobility
workspace's summary. Every page shares one fetch of each feed (chatbot/mobility)."""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response

from chatbot import context, overview
from chatbot.entities import _camera_lines
from chatbot.memory import Unavailable
from chatbot.mobility.gtfs import TZ, simplify
from chatbot.mobility.roads import LEGEND, STALLED_LEGEND, parse_moment, segment_feature
from chatbot.moments import MAX_DAYS
from chatbot.overview import cached
from chatbot.routes import agent_of
from chatbot.routes.collectors import guard_change
from chatbot.routes.live import AT, moment
from chatbot.settings import ROOT
from chatbot.sky.bus_archive import buses_at
from collector import parse
from collector.http import ApiError

router = APIRouter()

BUS_FIELDS = ("id", "line", "line_id", "color", "text_color", "headsign", "lon", "lat", "heading",
              "speed_kmh", "reported", "along_m", "shape_id", "delay_s", "delay_source", "finished",
              "waiting")


@router.get("/api/buses")
def buses(request: Request, lines: str | None = Query(None, max_length=400),
          at: str | None = AT) -> JSONResponse:
    """The buses on the road now (live every 30 s) or recorded in `bus_positions` at `?at=`."""
    agent = agent_of(request)
    m = agent.mobility
    when = moment(request, at)
    wanted = {x.strip().lower() for x in lines.split(",") if x.strip()} if lines else None
    if when is not None:
        tt = m.timetable(0)
        body = buses_at(agent.memory, when, lines=wanted, timetable_state="ready" if tt else "loading")
        return JSONResponse(body, headers={"Cache-Control": "max-age=300"})
    tt = m.timetable(20)
    snap = m.snapshot()
    rows = [{k: b.get(k) for k in BUS_FIELDS if b.get(k) is not None}
            for b in snap.vehicles if not wanted or (b.get("line_id") or "") in wanted]
    body = {"status": snap.status, "error": snap.error, "count": len(rows),
            "fetched_at": int(snap.fetched_at * 1000), "feed_time": int(snap.feed_time * 1000) if snap.feed_time else None,
            "timetable": "ready" if tt else "loading", "buses": rows}
    return JSONResponse(body, headers={"Cache-Control": "max-age=10"})


@router.get("/api/transit/shapes/{shape_id}")
def shape(shape_id: str, request: Request) -> JSONResponse:
    """A route's line, simplified, for gliding buses along it (cached by the browser a day)."""
    tt = agent_of(request).mobility.timetable(20)
    s = tt.shapes.get(shape_id) if tt else None
    if s is None:
        raise HTTPException(404, f"no route shape {shape_id!r}")
    coords = [[round(x, 6), round(y, 6)] for x, y in simplify(s.coords, 1.5)]
    return JSONResponse({"id": shape_id, "coordinates": coords},
                        headers={"Cache-Control": "max-age=86400"})


@router.get("/api/transit/stops")
def stops(request: Request) -> JSONResponse:
    """Every served stop in Greater Nicosia, as GeoJSON (cached an hour)."""
    m = agent_of(request).mobility

    def build():
        tt = m.timetable(20)
        if tt is None:
            return None
        feats = []
        for s in tt.stops:
            if not (33.0 <= s.lon <= 33.75 and 34.95 <= s.lat <= 35.3):
                continue
            lines = tt.lines_at(s)
            if not lines:
                continue
            feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [s.lon, s.lat]},
                          "properties": {"id": f"stop-{s.id}", "name": s.name, "code": s.code,
                                         "lines": " ".join(ln.short for ln in lines[:10])}})
        return {"type": "FeatureCollection", "features": feats}

    body = cached("transit_stops", 3600, build, keep=lambda v: v is not None)
    if body is None:
        raise HTTPException(503, "the bus timetable is still loading; try again in a minute")
    return JSONResponse(body, headers={"Cache-Control": "max-age=3600"})


@router.get("/api/roads")
def roads(request: Request, at: str | None = Query(None, max_length=40)) -> JSONResponse:
    """Road segments coloured by speed against free flow, now or at a moment the twin's memory
    recorded (`at`: ISO local time or epoch ms, for the city clock)."""
    agent = agent_of(request)
    m = agent.mobility
    try:
        moment = parse_moment(at, agent.city.now())
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    try:
        segs = {s.id: s for s in m.roads.segments()}
    except Exception as e:  # noqa: BLE001 - the inventory never came
        raise HTTPException(502, f"the road inventory couldn't be read: {e}") from None
    out = m.roads.speeds(moment)
    feats = [segment_feature(segs[r["id"]], r) for r in out["segments"] if r["id"] in segs]
    stalled = out["status"] == "stalled"  # the detectors' last time, and roads at their usual
    body = {"type": "FeatureCollection", "features": feats,
            "meta": {"status": out["status"], "error": out.get("error"), "measured": out.get("measured", 0),
                     "total": out.get("total", len(feats)), "legend": STALLED_LEGEND if stalled else LEGEND,
                     "at": out["at"].isoformat() if isinstance(out.get("at"), datetime) else None,
                     "free_flow": sorted({r["free_flow"] for r in out["segments"]}),
                     "last_measured_at": out.get("last_measured_at"), "usual": out.get("usual", 0)}}
    return JSONResponse(body, headers={"Cache-Control": "max-age=60" if moment is None else "max-age=600"})


def _normalize_camera_row(camera: str, device_name: str | None, lat: float | None, lon: float | None,
                          counts: dict[str, int]) -> dict:
    people = int(counts.get("people") or 0)
    car = int(counts.get("car") or 0)
    bus = int(counts.get("bus") or 0)
    bike = int(counts.get("bike") or 0)
    motorcycle = int(counts.get("motorcycle") or 0)
    truck = int(counts.get("truck") or 0)
    vehicles = car + bus + motorcycle + truck
    total = int(counts.get("total") or (people + bike + vehicles))
    return {
        "id": device_name or camera,
        "camera": camera,
        "lat": lat,
        "lon": lon,
        "people": people,
        "car": car,
        "bus": bus,
        "bike": bike,
        "motorcycle": motorcycle,
        "truck": truck,
        "vehicles": vehicles,
        "total": total,
    }


def _live_camera_rows(agent) -> list[dict] | None:
    def build() -> list[dict]:
        res = context.traffic(agent.city, "today", "camera", None)
        by_name = {c["name"]: c for c in agent.city.traffic_cameras() if c.get("name")}
        out = []
        for r in res.get("rows") or []:
            meta = by_name.get(r["camera"]) or {}
            out.append(_normalize_camera_row(
                r["camera"], meta.get("device_name"), r.get("lat"), r.get("lon"), r,
            ))
        return out

    return cached("traffic_counts_today", 600, build, keep=lambda v: v is not None)


def _accumulate_line(bucket: dict[str, int], obj_type: int, dir1: int | None,
                     dir2: int | None, total: int | None) -> None:
    label = context.OBJECT_TYPES.get(obj_type, str(obj_type))
    t = int(total or 0)
    bucket["total"] += t
    bucket["dir1"] += int(dir1 or 0)
    bucket["dir2"] += int(dir2 or 0)
    if label == "people":
        bucket["people"] += t
    elif label == "bike":
        bucket["bike"] += t
    elif label in ("car", "bus", "motorcycle", "truck"):
        bucket["vehicles"] += t


def _empty_line_counts() -> dict[str, int]:
    return {"total": 0, "dir1": 0, "dir2": 0, "vehicles": 0, "people": 0, "bike": 0}


def _live_stream_lines(agent) -> dict[tuple[int, str], dict[str, int]] | None:
    def build() -> dict[tuple[int, str], dict[str, int]]:
        start, end, _ = context._period_bounds("today", agent.city.now())
        payload = agent.city.client.get_json(
            "getTrafficReports", group_by="stream", va_ids="[]",
            start_date=context._ms(start), end_date=context._ms(end),
        )
        rows = parse.parse_traffic_stream(payload or {}, TZ)
        if hasattr(agent.city, "record"):
            agent.city.record("traffic", context.finished(rows, agent.city.now()))
        per: dict[tuple[int, str], dict[str, int]] = defaultdict(_empty_line_counts)
        for r in rows:
            _accumulate_line(per[(r.analytics_id, r.line_name)], r.object_type, r.dir1, r.dir2, r.total)
        return dict(per)

    return cached("traffic_stream_today", 600, build, keep=lambda v: v is not None)


def camera_line_counts(agent, analytics_ids: list[int],
                       when: datetime | None) -> tuple[dict[tuple[int, str], dict[str, int]], str | None]:
    """Per-line day counts for `analytics_ids` today (live) or at a past moment (from memory)."""
    if not analytics_ids:
        return {}, None
    want = set(analytics_ids)
    if when is None:
        try:
            stream = _live_stream_lines(agent) or {}
        except Exception:  # noqa: BLE001 - lines still render without live counts
            return {}, None
        day_str = agent.city.now().astimezone(TZ).date().isoformat()
        return {k: v for k, v in stream.items() if k[0] in want}, day_str
    mem = getattr(agent, "memory", None)
    if mem is None:
        return {}, None
    local_day = when.astimezone(TZ).date()
    day_start = parse.local_midnight(local_day, TZ)
    day_end = parse.local_midnight(local_day + timedelta(days=1), TZ)
    try:
        rows = mem.traffic_by_line(day_start, day_end, analytics_ids)
    except Unavailable:
        return {}, None
    per: dict[tuple[int, str], dict[str, int]] = defaultdict(_empty_line_counts)
    for aid, line_name, obj_type, d1, d2, tot in rows:
        _accumulate_line(per[(int(aid), line_name)], int(obj_type), d1, d2, tot)
    return dict(per), local_day.isoformat()


def _city_speed_now(agent) -> float | None:
    now = agent.city.now()
    mem = getattr(agent, "memory", None)
    if mem is not None:
        try:
            rows = mem.speeds(now - timedelta(hours=2), now + timedelta(minutes=5))
            if rows and rows[-1][1] is not None:
                return round(float(rows[-1][1]), 1)
        except Unavailable:
            pass

    def fetch_speed() -> float | None:
        start = now - timedelta(hours=2)
        payload = agent.city.client.get_json(
            "generalReports", group_by="FIVE_MIN", line_type="AVERAGE_SPEED",
            start_date=int(start.timestamp() * 1000), end_date=int(now.timestamp() * 1000),
        )
        rows = parse.parse_speed(payload or [], TZ)
        if mem is not None and mem.recorder is not None:
            mem.recorder.speeds(rows, "FIVE_MIN", "AVERAGE_SPEED")
        vals = [r.value for r in rows if r.value is not None]
        return round(float(vals[-1]), 1) if vals else None

    return cached("city_speed_now", 300, fetch_speed)


_VEHICLE_LABELS = ("car", "bus", "motorcycle", "truck")


def _empty_hour_counts() -> dict[str, int]:
    return {
        "people": 0, "car": 0, "bus": 0, "bike": 0, "motorcycle": 0,
        "truck": 0, "vehicles": 0, "total": 0,
    }


def _camera_hours_for_day(agent, local_day: date) -> dict | None:
    """Cached per-camera hourly traffic breakdown for `local_day` (DuckDB first, API fallback for today/yesterday)."""
    now = agent.city.now().astimezone(TZ)
    today = now.date()
    ttl = 600 if local_day == today else 1800

    def build() -> dict | None:
        mem = getattr(agent, "memory", None)
        cams: list[dict] = []
        if mem is not None:
            try:
                cams = mem.traffic_cameras() or []
            except Unavailable:
                cams = []
        if not cams:
            if hasattr(agent.city, "cached_traffic_cameras"):
                cams = agent.city.cached_traffic_cameras() or []
            elif hasattr(agent.city, "traffic_cameras"):
                cams = agent.city.traffic_cameras() or []

        by_id = {int(c["analytics_id"]): c for c in cams if c.get("analytics_id") is not None}
        by_name: dict[str, dict] = {}
        for c in cams:
            name = c.get("name") or (str(c["analytics_id"]) if c.get("analytics_id") is not None else "")
            if not name:
                continue
            cur = by_name.setdefault(name, {
                "id": c.get("device_name") or name,
                "device_name": c.get("device_name"),
                "lat": c.get("lat"),
                "lon": c.get("lon"),
            })
            if cur["lat"] is None and c.get("lat") is not None:
                cur["lat"], cur["lon"] = c.get("lat"), c.get("lon")
            if cur["device_name"] is None and c.get("device_name"):
                cur["device_name"] = c["device_name"]
                cur["id"] = c["device_name"]

        cameras: dict[str, dict[str, dict[str, int]]] = defaultdict(lambda: defaultdict(_empty_hour_counts))
        if mem is not None and by_id:
            day_start = parse.local_midnight(local_day, TZ)
            day_end = parse.local_midnight(local_day + timedelta(days=1), TZ)
            try:
                raw = mem.traffic("hour", day_start, day_end, list(by_id))
            except Unavailable:
                raw = []
            for bucket_start, va_id, obj_type, total in raw:
                c = by_id.get(int(va_id), {})
                cam_name = c.get("name") or str(va_id)
                hour_key = bucket_start.astimezone(TZ).strftime(context.HOUR_FMT)
                bucket = cameras[cam_name][hour_key]
                label = context.OBJECT_TYPES.get(obj_type, str(obj_type))
                val = int(total or 0)
                if label in bucket:
                    bucket[label] += val
                if label in _VEHICLE_LABELS:
                    bucket["vehicles"] += val
                bucket["total"] += val

        if local_day in (today, today - timedelta(days=1)) and len(cameras) < 5 and hasattr(agent.city, "each"):
            period = "today" if local_day == today else "yesterday"
            try:
                api_cams = context.traffic_camera_hours(agent.city, period, None)
            except (ApiError, AttributeError):
                api_cams = []
            for c in api_cams:
                cam_name = c.get("camera")
                if not cam_name:
                    continue
                if cam_name not in by_name:
                    by_name[cam_name] = {
                        "id": cam_name, "device_name": None,
                        "lat": c.get("lat"), "lon": c.get("lon"),
                    }
                if cameras.get(cam_name):
                    continue
                for hour_key, counts in (c.get("hours") or {}).items():
                    bucket = cameras[cam_name][hour_key]
                    for k in ("people", "car", "bus", "bike", "motorcycle", "truck"):
                        bucket[k] = int(counts.get(k, 0) or 0)
                    bucket["vehicles"] = sum(bucket[k] for k in _VEHICLE_LABELS)
                    bucket["total"] = int(counts.get("total") or (
                        bucket["people"] + bucket["bike"] + bucket["vehicles"]
                    ))

        if not cameras:
            return None

        all_hours: set[str] = set()
        max_vals: dict[str, int] = _empty_hour_counts()
        clean_cameras: dict[str, dict[str, dict[str, int]]] = {}
        clean_meta: dict[str, dict[str, Any]] = {}
        for cam_name, hours_map in cameras.items():
            clean_cameras[cam_name] = dict(sorted(hours_map.items()))
            if cam_name in by_name:
                clean_meta[cam_name] = by_name[cam_name]
            for hour_key, bucket in hours_map.items():
                all_hours.add(hour_key)
                for k, val in bucket.items():
                    if val > max_vals[k]:
                        max_vals[k] = val

        return {
            "day": local_day.isoformat(),
            "hours": sorted(all_hours),
            "cameras": clean_cameras,
            "meta": clean_meta,
            "max": max_vals,
        }

    return cached(f"traffic_hours:{local_day.isoformat()}", ttl, build, keep=lambda v: v is not None)


@router.get("/api/traffic-hours")
def traffic_hours(request: Request, day: str | None = Query(None, max_length=20)) -> JSONResponse:
    """Hourly counts per camera for a local day (`YYYY-MM-DD`, default today), for animating maps over a plot."""
    agent = agent_of(request)
    today = agent.city.now().astimezone(TZ).date()
    if day:
        try:
            local_day = date.fromisoformat(day.strip())
        except ValueError:
            raise HTTPException(400, f"invalid day {day!r}; use YYYY-MM-DD") from None
        if local_day > today:
            raise HTTPException(400, "that day is in the future")
        if local_day < today - timedelta(days=MAX_DAYS):
            raise HTTPException(400, f"traffic hours reach back {MAX_DAYS} days at most")
    else:
        local_day = today

    data = _camera_hours_for_day(agent, local_day)
    body = data or {"day": local_day.isoformat(), "hours": [], "cameras": {}, "meta": {}, "max": {}}
    return JSONResponse(body, headers={"Cache-Control": "max-age=120"})


@router.get("/api/traffic-counts")
def traffic_counts(request: Request, at: str | None = Query(None, max_length=40)) -> JSONResponse:
    """Smart Nicosia camera traffic counts (people, vehicles, total) and city-wide average speed,
    now or for a past local moment recorded in the twin's memory (`?at=`, for the city clock)."""
    agent = agent_of(request)
    try:
        moment = parse_moment(at, agent.city.now())
    except ValueError as e:
        raise HTTPException(400, str(e)) from None

    error: str | None = None
    speed_kmh: float | None = None
    rows: list[dict] = []
    granularity = "day"

    if moment is None:
        day_str = agent.city.now().astimezone(TZ).date().isoformat()
        try:
            live = _live_camera_rows(agent)
        except ApiError as e:
            live = None
            error = str(e)
        if live is None:
            status = "unavailable"
            error = error or "Smart Nicosia traffic counts aren't answering right now."
        elif not live:
            status = "no_data"
        else:
            status = "live"
            rows = live
        speed_kmh = _city_speed_now(agent)
    else:
        local_day = moment.astimezone(TZ).date()
        day_str = local_day.isoformat()
        hour_key = moment.astimezone(TZ).replace(minute=0, second=0, microsecond=0).strftime(context.HOUR_FMT)
        mem = getattr(agent, "memory", None)
        if mem is None:
            status = "unavailable"
            error = "The twin's memory isn't available."
        else:
            try:
                day_hours = _camera_hours_for_day(agent, local_day)
                hourly_rows: list[dict] = []
                if day_hours and day_hours.get("cameras"):
                    for cam_name, cam_hours in day_hours["cameras"].items():
                        counts = cam_hours.get(hour_key)
                        if not counts:
                            continue
                        m = day_hours["meta"].get(cam_name, {})
                        hourly_rows.append(_normalize_camera_row(
                            cam_name, m.get("device_name"), m.get("lat"), m.get("lon"), counts,
                        ))
                if hourly_rows:
                    rows = hourly_rows
                    granularity = "hour"
                else:
                    cams = mem.traffic_cameras() or agent.city.cached_traffic_cameras()
                    by_id = {c["analytics_id"]: c for c in cams if c.get("analytics_id") is not None}
                    day_start = parse.local_midnight(local_day, TZ)
                    day_end = parse.local_midnight(local_day + timedelta(days=1), TZ)
                    raw = mem.traffic("day", day_start, day_end, list(by_id)) if by_id else []
                    per: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
                    for _, va_id, obj_type, total in raw:
                        label = context.OBJECT_TYPES.get(obj_type, str(obj_type))
                        per[va_id][label] += int(total or 0)
                    for va_id, counts in per.items():
                        c = by_id.get(va_id, {})
                        name = c.get("name") or str(va_id)
                        rows.append(_normalize_camera_row(
                            name, c.get("device_name"), c.get("lat"), c.get("lon"), counts,
                        ))
                rows.sort(key=lambda r: -r["total"])
                speed_rows = mem.speeds(moment - timedelta(hours=1), moment + timedelta(minutes=30))
                if speed_rows:
                    best = min(speed_rows, key=lambda r: abs((r[0] - moment).total_seconds()))
                    if best[1] is not None:
                        speed_kmh = round(float(best[1]), 1)
                status = "recorded" if rows else "no_data"
            except Unavailable as e:
                status = "unavailable"
                error = str(e)

    features = [
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [r["lon"], r["lat"]]},
            "properties": {
                "id": r["id"], "camera": r["camera"], "people": r["people"], "car": r["car"],
                "bus": r["bus"], "bike": r["bike"], "motorcycle": r["motorcycle"],
                "truck": r["truck"], "vehicles": r["vehicles"], "total": r["total"],
            },
        }
        for r in rows if r["lat"] is not None and r["lon"] is not None and r["total"] > 0
    ]
    top = max(features, key=lambda f: f["properties"]["total"])["properties"] if features else None
    meta = {
        "status": status,
        "error": error,
        "day": day_str,
        "granularity": granularity,
        "at": moment.isoformat() if isinstance(moment, datetime) else None,
        "cameras": len(features),
        "total": sum(f["properties"]["total"] for f in features),
        "people": sum(f["properties"]["people"] for f in features),
        "vehicles": sum(f["properties"]["vehicles"] for f in features),
        "speed_kmh": speed_kmh,
        "max": {
            "total": max((f["properties"]["total"] for f in features), default=1),
            "vehicles": max((f["properties"]["vehicles"] for f in features), default=1),
            "people": max((f["properties"]["people"] for f in features), default=1),
        },
        "busiest": {
            "camera": top["camera"], "total": top["total"],
            "people": top["people"], "vehicles": top["vehicles"],
        } if top else None,
    }
    return JSONResponse(
        {"type": "FeatureCollection", "features": features, "meta": meta},
        headers={"Cache-Control": "max-age=60" if moment is None else "max-age=600"},
    )


@router.get("/api/mobility")
def mobility(request: Request) -> JSONResponse:
    """What is moving now, for the Mobility workspace and the strip: buses per line, the
    slowest roads and the busiest counting cameras today (cached 30 s; cameras 10 min)."""
    agent = agent_of(request)
    body = cached("mobility_summary", 30, agent.mobility.summary) or {}

    def cams():
        rows = _live_camera_rows(agent) or []
        return [{k: r.get(k) for k in ("camera", "lat", "lon", "people", "car", "bus", "bike", "total")}
                for r in rows[:6]]

    body = {**body, "cameras": cached("mobility_cameras", 600, cams)}  # None if they failed
    body["as_of"] = datetime.now(timezone.utc).isoformat()
    return JSONResponse(body, headers={"Cache-Control": "max-age=30"})


@router.get("/api/cameras/lines")
def camera_lines_index(request: Request) -> JSONResponse:
    """Lightweight index of all cameras with configured geometric counting lines and coordinates."""
    agent = agent_of(request)

    def build() -> list[dict]:
        cams = agent.city.traffic_cameras()
        by_key: dict[str, list[dict]] = defaultdict(list)
        for c in cams:
            key = c.get("device_name") or c.get("name")
            if key:
                by_key[str(key)].append(c)

        devices_by_name: dict[str, Any] = {}
        try:
            devices_by_name = {d.name: d for d in agent.city.devices() if getattr(d, "lat", None) is not None and getattr(d, "lon", None) is not None}
        except Exception:  # noqa: BLE001 - fall back to feed coordinates
            devices_by_name = {}

        items: list[dict] = []
        for key, feeds in by_key.items():
            lines = [
                line for line in _camera_lines(feeds)
                if all(isinstance(line.get(k), (int, float)) for k in ("x1", "y1", "x2", "y2"))
            ]
            if not lines:
                continue
            dev = devices_by_name.get(key)
            lat: float | None = getattr(dev, "lat", None) if dev else None
            lon: float | None = getattr(dev, "lon", None) if dev else None
            if lat is None or lon is None:
                with_coords = next((f for f in feeds if f.get("lat") is not None and f.get("lon") is not None), None)
                if with_coords is None:
                    continue
                lat = float(with_coords["lat"])
                lon = float(with_coords["lon"])
            aliases = sorted({
                str(a) for f in feeds
                for a in (key, f.get("device_name"), f.get("name"), f.get("stream_name"))
                if a
            })
            items.append({
                "id": key,
                "name": feeds[0].get("name") or key,
                "aliases": aliases,
                "center": [round(float(lon), 6), round(float(lat), 6)],
                "lines": lines,
            })
        return items

    cameras = overview.cached("camera_lines_index", 600, build, keep=lambda v: v is not None)
    return JSONResponse({"cameras": cameras or []}, headers={"Cache-Control": "max-age=300"})


_SV_BASE = "https://maps.googleapis.com/maps/api/streetview"
_SV_META = "https://maps.googleapis.com/maps/api/streetview/metadata"
_SV_SOLUTION_ID = "gmp_git_agentskills_v1"
_SV_CACHE_TTL_S = 300.0
_SV_CACHE_MAX = 32
_SV_MEM_CACHE: dict[tuple, tuple[float, bytes, str]] = {}


def _google_maps_key() -> str:
    return os.environ.get("GOOGLE_MAPS_API_KEY", "").strip()


def _validate_nicosia_coords(lat: float, lon: float) -> None:
    if not (34.9 <= lat <= 35.4 and 33.0 <= lon <= 33.7):
        raise HTTPException(400, "Coordinates look outside Nicosia (expected lat ~35.17, lon ~33.36)")


def _sv_fetch(url: str, timeout: float = 10.0) -> tuple[int, bytes, str]:
    req = urllib.request.Request(
        url,
        headers={
            "X-Goog-Maps-Solution-ID": _SV_SOLUTION_ID,
            "User-Agent": "smart-nicosia-twin/0.1",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ctype = resp.headers.get("Content-Type", "application/octet-stream").split(";")[0].strip()
            return int(getattr(resp, "status", 200)), resp.read(), ctype
    except urllib.error.HTTPError as e:
        ctype = e.headers.get("Content-Type", "text/plain").split(";")[0].strip() if e.headers else "text/plain"
        return int(e.code), e.read(), ctype


@router.get("/api/cameras/streetview/meta")
def camera_streetview_meta(
    lat: float = Query(...),
    lon: float = Query(...),
    radius: int = Query(50, ge=10, le=100),
) -> JSONResponse:
    """Check whether Google Street View imagery exists near the given camera coordinates."""
    _validate_nicosia_coords(lat, lon)
    key = _google_maps_key()
    if not key:
        return JSONResponse({"available": False, "reason": "unconfigured"}, headers={"Cache-Control": "no-store"})

    def build() -> dict[str, Any]:
        last_status = "ZERO_RESULTS"
        last_err: str | None = None
        for source in ("outdoor", "default"):
            qs = urllib.parse.urlencode({
                "location": f"{lat:.6f},{lon:.6f}",
                "radius": radius,
                "source": source,
                "key": key,
                "solution_id": _SV_SOLUTION_ID,
            })
            code, raw, _ = _sv_fetch(f"{_SV_META}?{qs}")
            if code != 200:
                return {"available": False, "status": f"HTTP_{code}", "reason": "error"}
            try:
                data = json.loads(raw.decode("utf-8"))
            except ValueError:
                return {"available": False, "status": "INVALID_JSON", "reason": "error"}
            status = str(data.get("status") or "UNKNOWN")
            last_status = status
            last_err = data.get("error_message")
            if status == "OK":
                return {
                    "available": True,
                    "status": "OK",
                    "date": data.get("date"),
                    "copyright": data.get("copyright") or "© Google",
                    "location": data.get("location"),
                    "source": source,
                }
            if status != "ZERO_RESULTS":
                return {"available": False, "status": status, "reason": "error", "detail": last_err}
        return {"available": False, "status": last_status, "reason": "no_imagery"}

    cache_key = f"sv_meta:{lat:.5f},{lon:.5f},{radius}"
    res = overview.cached(
        cache_key,
        3600,
        build,
        keep=lambda v: isinstance(v, dict) and v.get("reason") != "error",
    )
    if res is None:
        return JSONResponse({"available": False, "reason": "error"}, headers={"Cache-Control": "no-store"})
    return JSONResponse(res, headers={"Cache-Control": "private, max-age=300"})


@router.get("/api/cameras/streetview")
def camera_streetview_image(
    lat: float = Query(...),
    lon: float = Query(...),
    heading: float = Query(0.0),
    pitch: float = Query(-12.0, ge=-65.0, le=30.0),
    fov: float = Query(73.0, ge=30.0, le=120.0),
    w: int = Query(640, ge=320, le=640),
    h: int = Query(360, ge=180, le=480),
    radius: int = Query(50, ge=10, le=100),
    source: str = Query("outdoor"),
) -> Response:
    """Proxy a live static Street View image oriented to a camera's estimated aim."""
    _validate_nicosia_coords(lat, lon)
    key = _google_maps_key()
    if not key:
        raise HTTPException(503, "Street View is not configured on this server")

    heading_r = round(((heading % 360.0) + 360.0) % 360.0, 1)
    pitch_r = round(pitch * 2.0) / 2.0
    fov_r = round(fov)
    src_param = "outdoor" if source == "outdoor" else "default"
    mem_key = (round(lat, 5), round(lon, 5), heading_r, pitch_r, fov_r, w, h, radius, src_param)
    now = time.monotonic()

    cached_entry = _SV_MEM_CACHE.get(mem_key)
    if cached_entry and now - cached_entry[0] < _SV_CACHE_TTL_S:
        return Response(
            content=cached_entry[1],
            media_type=cached_entry[2],
            headers={"Cache-Control": "private, max-age=300"},
        )

    qs = urllib.parse.urlencode({
        "size": f"{w}x{h}",
        "location": f"{lat:.6f},{lon:.6f}",
        "heading": heading_r,
        "pitch": pitch_r,
        "fov": fov_r,
        "radius": radius,
        "source": src_param,
        "return_error_code": "true",
        "key": key,
        "solution_id": _SV_SOLUTION_ID,
    })
    code, raw, ctype = _sv_fetch(f"{_SV_BASE}?{qs}")
    if code == 404:
        raise HTTPException(404, "No Street View imagery at this location")
    if code != 200 or not ctype.startswith("image/"):
        raise HTTPException(502, f"Street View request failed ({code})")

    # Keep short-lived bytes in RAM only (never archived to disk per Maps terms)
    while len(_SV_MEM_CACHE) >= _SV_CACHE_MAX:
        oldest = next(iter(_SV_MEM_CACHE))
        _SV_MEM_CACHE.pop(oldest, None)
    _SV_MEM_CACHE[mem_key] = (now, raw, ctype)

    return Response(
        content=raw,
        media_type=ctype,
        headers={"Cache-Control": "private, max-age=300"},
    )


@router.put("/api/cameras/location")
def update_camera_location(request: Request, body: Any = Body(None)) -> JSONResponse:
    """Save hand-adjusted coordinates and note for an unconfirmed analytics camera."""
    guard_change(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "Send a JSON object")
    raw_ids = body.get("analytics_ids")
    if not isinstance(raw_ids, list) or not raw_ids or len(raw_ids) > 10:
        raise HTTPException(400, "Provide 1 to 10 analytics_ids")
    try:
        analytics_ids = [int(x) for x in raw_ids if not isinstance(x, bool)]
    except (TypeError, ValueError):
        raise HTTPException(400, "analytics_ids must be integers") from None
    if len(analytics_ids) != len(raw_ids) or any(x <= 0 for x in analytics_ids):
        raise HTTPException(400, "analytics_ids must be positive integers")

    try:
        lat = float(body.get("lat"))
        lon = float(body.get("lon"))
    except (TypeError, ValueError):
        raise HTTPException(400, "Provide numeric lat and lon") from None
    if not (34.9 <= lat <= 35.4 and 33.0 <= lon <= 33.7):
        raise HTTPException(400, "Coordinates look outside Nicosia (expected lat ~35.17, lon ~33.36)")

    note = body.get("note")
    if note is not None and not isinstance(note, str):
        raise HTTPException(400, "note must be a string")
    if isinstance(note, str) and len(note) > 400:
        raise HTTPException(400, "note must be 400 characters or fewer")

    agent = agent_of(request)
    try:
        updated = agent.city.update_camera_location(analytics_ids, lat, lon, note)
    except KeyError:
        raise HTTPException(404, "No matching analytics camera found") from None
    except ValueError as e:
        raise HTTPException(400, str(e)) from None

    if getattr(agent, "entities", None) is not None:
        agent.entities.invalidate(*(c["name"] for c in updated if c.get("name")))
    overview._cache.pop("traffic_counts_today", None)
    overview._cache.pop("mobility_cameras", None)
    overview._cache.pop("camera_lines_index", None)
    return JSONResponse({
        "ok": True,
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "analytics_ids": analytics_ids,
        "note": (note or "").strip(),
    })


_PHOTO_DATA_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
_PHOTO_FILE_RE = re.compile(r"^[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp)$")
_MAX_PHOTO_BYTES = 5 * 1024 * 1024
_MEDIA_TYPES = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


def _photos_dir(agent) -> Path:
    return Path(getattr(agent.city, "camera_photos_dir", ROOT / "data" / "camera_photos"))


def _camera_photo_key(camera_id: str) -> str:
    slug = re.sub(r"[^a-z0-9_-]+", "_", camera_id.strip().lower()).strip("_")
    return slug[:80] or "camera"


def _read_photo_manifest(base: Path) -> dict[str, list[dict]]:
    path = base / "manifest.json"
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_photo_manifest(base: Path, data: dict[str, list[dict]]) -> None:
    base.mkdir(parents=True, exist_ok=True)
    (base / "manifest.json").write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def _valid_image_bytes(ext: str, raw: bytes) -> bool:
    if ext in ("jpg", "jpeg"):
        return raw.startswith(b"\xff\xd8\xff")
    if ext == "png":
        return raw.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == "webp":
        return len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    return False


def camera_photos_for(agent, camera_ids: list[str]) -> list[dict]:
    """Visible uploaded photos matching any of `camera_ids`."""
    base = _photos_dir(agent)
    manifest = _read_photo_manifest(base)
    if not manifest:
        return []
    keys = list(dict.fromkeys(_camera_photo_key(cid) for cid in camera_ids if cid and cid.strip()))
    seen: set[str] = set()
    out: list[dict] = []
    for k in keys:
        for entry in manifest.get(k) or []:
            if not isinstance(entry, dict) or entry.get("hidden"):
                continue
            pid = str(entry.get("id") or "")
            fname = str(entry.get("file") or "")
            if not pid or pid in seen or not _PHOTO_FILE_RE.match(fname):
                continue
            if not (base / fname).is_file():
                continue
            seen.add(pid)
            out.append({
                "id": pid,
                "url": f"/api/cameras/photos/{fname}",
                "caption": entry.get("caption") or "",
                "uploaded_at": entry.get("uploaded_at") or "",
            })
    return out


@router.post("/api/cameras/photos")
def upload_camera_photo(request: Request, body: Any = Body(None)) -> JSONResponse:
    """Attach a field or Street View photo to a camera (admin password required)."""
    guard_change(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "Send a JSON object")
    camera_id = str(body.get("camera_id") or "").strip()
    if not camera_id or len(camera_id) > 120:
        raise HTTPException(400, "Provide camera_id (1 to 120 characters)")
    caption = str(body.get("caption") or "").strip()
    if len(caption) > 240:
        raise HTTPException(400, "Caption must be 240 characters or fewer")
    data_url = str(body.get("data_url") or "").strip()
    m = _PHOTO_DATA_RE.match(data_url)
    if not m:
        raise HTTPException(400, "Upload a JPEG, PNG or WebP image")
    fmt = m.group(1).lower()
    ext = "jpg" if fmt == "jpeg" else fmt
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except ValueError:
        raise HTTPException(400, "Invalid base64 image data") from None
    if not raw or len(raw) > _MAX_PHOTO_BYTES:
        raise HTTPException(400, "Image must be 5 MB or smaller")
    if not _valid_image_bytes(ext, raw):
        raise HTTPException(400, "File contents do not match the declared image type")

    agent = agent_of(request)
    base = _photos_dir(agent)
    base.mkdir(parents=True, exist_ok=True)
    key = _camera_photo_key(camera_id)
    token = secrets.token_hex(6)
    pid = f"p_{token}"
    filename = f"{key[:40]}_{token}.{ext}"
    (base / filename).write_bytes(raw)
    uploaded_at = datetime.now(timezone.utc).isoformat()

    manifest = _read_photo_manifest(base)
    manifest.setdefault(key, []).append({
        "id": pid,
        "camera_id": camera_id,
        "file": filename,
        "caption": caption,
        "uploaded_at": uploaded_at,
    })
    _write_photo_manifest(base, manifest)

    if getattr(agent, "entities", None) is not None:
        agent.entities.invalidate(camera_id)
    return JSONResponse({
        "ok": True,
        "photo": {
            "id": pid,
            "url": f"/api/cameras/photos/{filename}",
            "caption": caption,
            "uploaded_at": uploaded_at,
        },
    })


@router.post("/api/cameras/photos/{photo_id}/hide")
def hide_camera_photo(photo_id: str, request: Request) -> JSONResponse:
    """Hide a camera photo from the inspector without deleting the file on disk."""
    guard_change(request)
    agent = agent_of(request)
    base = _photos_dir(agent)
    manifest = _read_photo_manifest(base)
    found_cam: str | None = None
    for entries in manifest.values():
        for entry in entries:
            if isinstance(entry, dict) and entry.get("id") == photo_id:
                entry["hidden"] = True
                found_cam = str(entry.get("camera_id") or "")
                break
        if found_cam is not None:
            break
    if found_cam is None:
        raise HTTPException(404, "Photo not found")
    _write_photo_manifest(base, manifest)
    if found_cam and getattr(agent, "entities", None) is not None:
        agent.entities.invalidate(found_cam)
    return JSONResponse({"ok": True, "id": photo_id})


@router.get("/api/cameras/photos/{filename}")
def get_camera_photo(filename: str, request: Request) -> FileResponse:
    """Serve a previously uploaded camera photo."""
    if ".." in filename or not _PHOTO_FILE_RE.match(filename):
        raise HTTPException(400, "Invalid photo filename")
    base = _photos_dir(agent_of(request)).resolve()
    path = (base / filename).resolve()
    if path.parent != base or not path.is_file():
        raise HTTPException(404, "Photo not found")
    ext = path.suffix.lstrip(".").lower()
    return FileResponse(
        path,
        media_type=_MEDIA_TYPES.get(ext, "application/octet-stream"),
        headers={"Cache-Control": "public, max-age=86400"},
    )
