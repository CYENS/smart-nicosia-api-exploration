"""Validation and storage for every generic answer geometry."""

from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from typing import TYPE_CHECKING

from chatbot.settings import NICOSIA_BBOX
from chatbot.tool_error import ToolError

if TYPE_CHECKING:
    from chatbot.tools.base import ToolContext

MAX_BYTES = 2 * 1024 * 1024
MAX_FEATURES = 2_000
MAX_VERTICES = 50_000
MAX_TIMED_FEATURES = 200
MAX_SAMPLES = 4_000
MAX_DURATION_SECONDS = 48 * 3600
MAX_PLAY_STEPS = 360
MAX_PROPERTIES = 12
MAX_PROPERTY_LENGTH = 240
TYPES = ("Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon")
PROPERTY_KEY = re.compile(r"[A-Za-z][A-Za-z0-9 _-]{0,39}")
COLOR = re.compile(r"#[0-9a-fA-F]{6}")
OFFSET_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)")
RESERVED_PROPERTIES = {"id", "kind", "entity_kind", "state", "popup", "camera", "constructor", "prototype"}
PRIORITY_PROPERTIES = ("name", "label", "value", "color", "description")


def limit_error(field: str, limit: str) -> ToolError:
    return ToolError(f"{field} exceeds {limit}. Supply a smaller export.")


def finite(number: object) -> bool:
    return type(number) is int or (type(number) is float and math.isfinite(number))


def plain_text(value: str, length: int = MAX_PROPERTY_LENGTH) -> str:
    return " ".join("".join(c for c in value if not 0xD800 <= ord(c) <= 0xDFFF).split())[:length]


def position(value: object, field: str) -> list:
    if (not isinstance(value, list) or len(value) not in (2, 3)
            or not all(finite(v) and abs(v) <= 1e308 for v in value)
            or not -180 <= value[0] <= 180 or not -90 <= value[1] <= 90):
        raise ToolError(f"{field} must be finite WGS84 [longitude, latitude] with optional altitude."
                        " Longitude must be within -180 to 180 and latitude within -90 to 90.")
    return value


def _array(value: object, minimum: int, field: str) -> list:
    if not isinstance(value, list) or len(value) < minimum:
        raise ToolError(f"{field} must be an array with at least {minimum} entries.")
    return value


def _properties(value: object, field: str) -> tuple[dict, bool]:
    if value is None:
        return {}, False
    if not isinstance(value, dict):
        raise ToolError(f"{field} must be an object or null.")
    result = {}
    changed = False
    for key in dict.fromkeys((*PRIORITY_PROPERTIES, *value)):
        if key not in value:
            continue
        v = value[key]
        if (not PROPERTY_KEY.fullmatch(key) or key.lower() in RESERVED_PROPERTIES
                or len(result) >= MAX_PROPERTIES or v is None or isinstance(v, (list, dict))):
            changed = True
            continue
        if key == "color" and (not isinstance(v, str) or not COLOR.fullmatch(v)):
            changed = True
            continue
        if isinstance(v, str):
            result[key] = plain_text(v)
            changed |= result[key] != v
        elif isinstance(v, bool) or (finite(v) and abs(v) <= 1e308):
            result[key] = v
        else:
            changed = True
    return result, changed


def bounds(positions: list[list], paths: list[list[list]] = ()) -> list[float]:
    """Exclude the largest empty longitude gap, accounting for segments through it."""
    lats = [p[1] for p in positions]
    lons = {-180 if p[0] == 180 else p[0] for p in positions}
    intervals = [(lon, lon) for lon in lons]
    for path in paths:
        for a, b in zip(path, path[1:]):
            lo, hi = sorted((a[0], b[0]))
            if hi - lo > 180:
                intervals.extend(((-180, lo), (hi, 180)))
            else:
                intervals.append((lo, hi))
    intervals.sort()
    merged: list[tuple[float, float]] = []
    for lo, hi in intervals:
        if merged and lo <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], hi))
        else:
            merged.append((lo, hi))
    gaps = [(b[0] - a[1], b[0], a[1]) for a, b in zip(merged, merged[1:])]
    gaps.append((merged[0][0] + 360 - merged[-1][1], merged[0][0], merged[-1][1]))
    gap, west, east = max(gaps, key=lambda entry: entry[0])
    return [west if gap > 0 else -180, min(lats), east if gap > 0 else 180, max(lats)]


def _instant(value: object, field: str) -> datetime:
    if isinstance(value, str) and OFFSET_TIME.fullmatch(value):
        try:
            return datetime.fromisoformat(value).astimezone(timezone.utc)
        except (ValueError, OverflowError):
            pass
    raise ToolError(f"{field} must be an ISO timestamp with seconds and an explicit UTC offset"
                    " (for example 2026-11-28T12:00:00+02:00).")


def _playback(value: dict) -> tuple[dict, datetime, datetime]:
    if not isinstance(value, dict) or set(value) - {"start", "end", "step_seconds"}:
        raise ToolError("playback must contain start, end and optional step_seconds.")
    start = _instant(value.get("start"), "playback.start")
    end = _instant(value.get("end"), "playback.end")
    duration = (end - start).total_seconds()
    step = value.get("step_seconds", max(1, math.ceil(duration / 90)))
    if duration <= 0:
        raise ToolError("playback.end must be after playback.start.")
    if duration > MAX_DURATION_SECONDS:
        raise limit_error("playback duration", "48 hours")
    if type(step) is not int or not 1 <= step <= MAX_DURATION_SECONDS:
        raise ToolError("playback.step_seconds must be an integer from 1 to 172800.")
    if math.ceil(duration / step) > MAX_PLAY_STEPS:
        raise ToolError(f"playback.step_seconds would exceed {MAX_PLAY_STEPS} playback steps."
                        " Use a larger step or shorter range.")
    return {"start": _iso(start), "end": _iso(end), "step_seconds": step}, start, end


def _iso(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds" if value.microsecond else "seconds")


def _expected_bounds(ctx: ToolContext, area: str | list) -> list[float]:
    from chatbot.tools.base import resolve_place

    if isinstance(area, list):
        west, south = position(area[:2], "expected_area west and south")
        east, north = position(area[2:], "expected_area east and north")
        if south > north:
            raise ToolError("expected_area south must be at or below north.")
        return [west, south, east, north]
    if area.strip().casefold() in {"cyprus", "κύπρος"}:
        return [32.1, 34.5, 34.8, 35.8]
    if area.strip().casefold() in {"nicosia", "lefkosia", "λευκωσία"}:
        return list(NICOSIA_BBOX)
    place = resolve_place(ctx, area)
    lon, lat = position([place["lon"], place["lat"]], "expected_area geocoder result")
    return [max(-180, lon - 0.25), max(-90, lat - 0.25),
            min(180, lon + 0.25), min(90, lat + 0.25)]


def _overlaps(bbox: list[float], expected: list[float]) -> bool:
    west, south, east, north = bbox
    w, s, e, n = expected
    if north < s or south > n:
        return False
    left = [(west, east)] if east >= west else [(west, 180), (-180, east)]
    right = [(w, e)] if e >= w else [(w, 180), (-180, e)]
    return any(a <= d and c <= b for a, b in left for c, d in right)


class _Validator:
    def __init__(self, coverage: tuple[datetime, datetime] | None, *, imported: bool):
        self.coverage = coverage
        self.imported = imported
        self.positions: list[list] = []
        self.paths: list[list[list]] = []
        self.sample_count = 0
        self.timed_count = 0
        self.trimmed_properties = False

    def vertex(self, value: object, field: str) -> list:
        if len(self.positions) >= MAX_VERTICES:
            raise limit_error(field, f"{MAX_VERTICES:,} vertices including playback samples")
        p = position(value, field)
        self.positions.append(p)
        return p

    def shape(self, kind: str, value: object, field: str) -> list:
        if kind == "Point":
            return self.vertex(value, field)
        if kind == "Polygon":
            rings = []
            for i, ring in enumerate(_array(value, 1, field)):
                path = f"{field}[{i}]"
                vertices = [self.vertex(p, f"{path}[{j}]") for j, p in enumerate(_array(ring, 4, path))]
                if vertices[0] != vertices[-1]:
                    raise ToolError(f"{path} must be a closed polygon ring. Repeat its first position at the end.")
                if len({tuple(p[:2]) for p in vertices}) < 3:
                    raise ToolError(f"{path} must have at least three distinct vertices.")
                rings.append(vertices)
                self.paths.append(vertices)
            return rings
        item_type = "Point" if kind == "LineString" else kind.removeprefix("Multi")
        parts = [self.shape(item_type, p, f"{field}[{i}]")
                 for i, p in enumerate(_array(value, 2 if kind == "LineString" else 1, field))]
        if kind == "LineString":
            self.paths.append(parts)
        return parts

    def timing(self, when: object, kind: str, field: str) -> dict:
        if self.coverage is None:
            raise ToolError(f"{field} needs a layer playback start and end.")
        if not isinstance(when, dict):
            raise ToolError(f"{field} must be a validity interval or sampled positions.")
        self.timed_count += 1
        if self.timed_count > MAX_TIMED_FEATURES:
            raise limit_error(field, f"{MAX_TIMED_FEATURES} timed features")
        start, end = self.coverage
        if set(when) == {"from", "to"}:
            first, last = (_instant(when[k], f"{field}.{k}") for k in ("from", "to"))
            if not start <= first < last <= end:
                raise ToolError(f"{field} must have from before to, both inside playback coverage.")
            return {"from": _iso(first), "to": _iso(last)}
        if set(when) != {"samples"} or kind != "Point":
            raise ToolError(f"{field} must have from and to, or samples on a Point feature.")
        samples = _array(when["samples"], 2, f"{field}.samples")
        self.sample_count += len(samples)
        if self.sample_count > MAX_SAMPLES:
            raise limit_error(f"{field}.samples", f"{MAX_SAMPLES:,} sampled positions per layer")
        previous = None
        result = []
        for i, sample in enumerate(samples):
            path = f"{field}.samples[{i}]"
            if not isinstance(sample, dict) or set(sample) != {"at", "coordinates"}:
                raise ToolError(f"{path} must contain at and coordinates.")
            at = _instant(sample["at"], f"{path}.at")
            if not start <= at <= end or (previous is not None and at <= previous):
                raise ToolError(f"{path}.at must increase strictly and stay inside playback coverage.")
            previous = at
            result.append({"at": _iso(at), "coordinates": self.vertex(sample["coordinates"], f"{path}.coordinates")})
        self.paths.append([s["coordinates"] for s in result])
        return {"samples": result}

    def feature(self, raw: object, field: str) -> dict:
        if not isinstance(raw, dict) or raw.get("type") != "Feature":
            raise ToolError(f"{field}.type must be Feature.")
        geometry = raw.get("geometry")
        kind = geometry.get("type") if isinstance(geometry, dict) else None
        if kind not in TYPES:
            raise ToolError(f"{field}.geometry.type must be Point, LineString, Polygon or a Multi variant.")
        coords = self.shape(kind, geometry.get("coordinates"), f"{field}.geometry.coordinates")
        properties, changed = _properties(raw.get("properties"), f"{field}.properties")
        self.trimmed_properties |= changed
        result = {"type": "Feature", "geometry": {"type": kind, "coordinates": coords}, "properties": properties}
        if not self.imported and "when" in raw:
            result["when"] = self.timing(raw["when"], kind, f"{field}.when")
        return result


def save_geometry(ctx: ToolContext, geojson: dict, *, title: str, source: str, precision: str,
                  expected_area: str | list | None = None, playback: dict | None = None,
                  imported: bool = False, warnings: list[str] | tuple[str, ...] = (),
                  sources: list[str] | None = None, legend: dict[str, str] | None = None) -> dict:
    try:
        size = len(json.dumps({"geojson": geojson, "playback": playback}, separators=(",", ":"),
                              ensure_ascii=False).encode("utf-8", errors="surrogatepass"))
    except (RecursionError, ValueError, TypeError):
        raise ToolError("geojson must be a JSON object with bounded nesting and valid values.") from None
    if size > MAX_BYTES:
        raise limit_error("geojson", "2 MiB of UTF-8 JSON")
    if geojson.get("type") == "Feature":
        raw = [geojson]
    elif geojson.get("type") == "FeatureCollection":
        raw = _array(geojson.get("features"), 1, "geojson.features")
    else:
        raise ToolError("geojson.type must be Feature or FeatureCollection.")
    if len(raw) > MAX_FEATURES:
        raise limit_error("geojson.features", f"{MAX_FEATURES:,} features")
    options, start, end = _playback(playback) if playback is not None else (None, None, None)
    validator = _Validator((start, end) if start is not None else None, imported=imported)
    features = []
    expected = _expected_bounds(ctx, expected_area) if expected_area is not None else None
    plausible = expected is None
    for i, item in enumerate(raw):
        begin = len(validator.positions)
        path_start = len(validator.paths)
        field = "geojson" if geojson.get("type") == "Feature" else f"geojson.features[{i}]"
        features.append(validator.feature(item, field))
        if expected is not None:
            feature_positions = validator.positions[begin:]
            if _overlaps(bounds(feature_positions, validator.paths[path_start:]), expected):
                plausible = True
            elif all(-90 <= p[0] <= 90 for p in feature_positions) and _overlaps(
                    bounds([[p[1], p[0]] for p in feature_positions]), expected):
                raise ToolError(f"{field}.geometry falls outside expected_area {expected_area!r}."
                                " Its latitude and longitude appear swapped. Use [longitude, latitude].")
    if not plausible:
        raise ToolError(f"geojson coordinates fall outside expected_area {expected_area!r}. Check that"
                        " positions are [longitude, latitude] and match the named area.")
    if options is not None and not validator.timed_count:
        raise ToolError("playback requires at least one feature with a when interval or samples.")
    bbox = bounds(validator.positions, validator.paths)
    types = sorted({f["geometry"]["type"] for f in features})
    warnings = list(warnings)
    if validator.trimmed_properties:
        warnings.append("Some feature properties were dropped or shortened to fit display limits.")
    details = {"bbox": bbox, "geometry_types": types, "source": plain_text(source, 500) or "Supplied geometry",
               "precision": plain_text(precision) or "as published"}
    title = plain_text(title, 120) or "Geometry"
    ref = ctx.store.add_layer("geometry", features, geometry="geometry", title=title,
                              geometry_details=details, playback=options, sources=sources, legend=legend)
    return {"layer_ref": ref, "count": len(features), "title": title, **details,
            "recommended_style": "geometry", "warnings": warnings,
            **({"playback": options} if options else {}), "_summary": f"{len(features):,} features"}
