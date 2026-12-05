"""Snow on Cyprus for the chat: get_snow (chatbot/snow, docs/snow.md).

"Is it snowing on Troodos?" and "Will it snow this weekend?": the state at a moment with its basis
(measured at a mountain station, modelled or forecast from a named model run, or unknown), the
snow line, the places, a layer of where it falls (the snowing ground as areas, the places as
points), and a data_ref of the hours ahead at Mount Olympos and Troodos square (time, snow,
temperature, snow line), so a chart follows the clock. It can fly the map there, where the flakes
fall at the clock's moment, and moves the clock to the first snowy hour of a range.

The one rule is chatbot/snow/rule.py: forecast_at states snow by it too. Nothing here calls a
public service, but for the spot forecast's own cached answer, used as a cross check only.
"""

from __future__ import annotations

import math

import numpy as np
from contourpy import FillType, contour_generator

from chatbot.fields.contours import simplify
from chatbot.snow import snow_of
from chatbot.snow.service import PLACE_BY_ID
from chatbot.tools.base import ToolContext, ToolError, ToolSet, obj
from chatbot.tools.forecast import epoch, fields_of, label, local_iso, moment_of, now_of, spoken_when

TOOLS = ToolSet()
tool = TOOLS.tool

HOUR = 3600
SOURCES = ["met_stations", "twin_memory", "open_meteo_bucket", "model_ecmwf_ifs", "terrain_tiles", "cyprus_places"]
CHART_PLACES = (PLACE_BY_ID["olympos"], PLACE_BY_ID["troodos_square"])
UP_M = 450  # Go there's eye above the slopes (lib/snow/go.ts)


def _t(valid: str) -> int:
    """'2026-12-06T12:00Z' -> epoch seconds."""
    return moment_of(valid.replace("Z", "+00:00"), "valid")


def snow_service(ctx: ToolContext):
    env = getattr(ctx, "environment", None)
    return snow_of(fields_of(ctx), getattr(env, "measured", None))


def areas(mask: dict | None) -> list[dict]:
    """The snowing ground of a mask as GeoJSON polygons (snow where the rate is above 0 and the
    height above the snow line is 0 or more), traced between lattice points."""
    if not mask:
        return []
    nx, ny, step = mask["nx"], mask["ny"], mask["step"]
    w, s, e, n = mask["bbox"]
    rate = np.array(mask["rate_cm_h_x100"], dtype=float).reshape(ny, nx)
    above = np.array(mask["above_m"], dtype=float).reshape(ny, nx)
    z = np.where(rate > 0, above, -999.0)
    z = np.pad(z, 1, constant_values=-999.0)  # closed at the box's edge
    lons = w + (np.arange(nx + 2) - 1) * step
    lats = n - (np.arange(ny + 2) - 1) * step
    gen = contour_generator(x=lons, y=lats[::-1], z=np.ascontiguousarray(z[::-1]), fill_type=FillType.OuterOffset)
    polys, offsets = gen.filled(0.0, 1e9)
    out = []
    for pts, offs in zip(polys, offsets):
        rings = [simplify(np.asarray(pts[a:b]), step / 6) for a, b in zip(offs[:-1], offs[1:])]
        rings = [np.round(r, 5).tolist() for r in rings if len(r) >= 4]
        if rings:
            out.append({"type": "Polygon", "coordinates": rings})
    return out


def features(answer: dict) -> list[dict]:
    feats = []
    for i, g in enumerate(areas(answer.get("mask"))):
        feats.append({"type": "Feature", "geometry": g,
                      "properties": {"id": f"snow-area-{i + 1}", "state": "snowing",
                                     "label": answer.get("summary") or "Snow falling"}})
    for p in answer["places"]:
        state = "snowing" if p["snowing"] else "unknown" if p["snowing"] is None else "dry"
        t = p.get("temperature_c")
        words = ("snowing" if p["snowing"] else "not snowing" if p["snowing"] is False else "unknown")
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
                      "properties": {"id": f"snow-{p['id']}", "name": p["name"], "state": state,
                                     "label": f"{p['name']}: {words}" + (f", {t:.1f} °C" if t is not None else ""),
                                     "elevation_m": p["elevation_m"], "rate_cm_h": p["rate_cm_h"],
                                     "basis": p["basis"]}})
    return feats


def view_of(answer: dict) -> dict:
    """The view Go there flies to (as lib/snow/go.ts builds it): above the slopes south-east of
    the snowiest place, looking at it."""
    snowy = sorted((p for p in answer["places"] if p["snowing"]), key=lambda p: -(p["rate_cm_h"] or 0))
    p = snowy[0] if snowy else next(x for x in answer["places"] if x["id"] == "troodos_square")
    r = math.radians(140)
    lat = p["lat"] + 3400 * math.cos(r) / 111_320
    lon = p["lon"] + 3400 * math.sin(r) / (111_320 * math.cos(math.radians(p["lat"])))
    ground = (p["elevation_m"] or 1700) - 150
    return {"id": f"snow-{p['id']}", "name": "above Troodos", "lat": round(lat, 5), "lon": round(lon, 5),
            "ground_m": ground, "eye_m": ground + UP_M, "height_m": UP_M, "above_centre_m": ground + UP_M - 150,
            "bearing": 320, "pitch": 80, "landmarks": [],
            "toward": {"name": p["name"], "lat": p["lat"], "lon": p["lon"], "ground_m": p["elevation_m"], "in_sight": True}}


def spot_cross_check(ctx: ToolContext, lat: float, lon: float, t: int) -> dict | None:
    """Open-Meteo's own snowfall at a place from the spot forecast's cached answer: it belongs to
    the model cell's mean height, so it is a cross check only, never the answer."""
    try:
        from chatbot.tools.forecast import spot_of

        fc = spot_of(ctx).forecast(lat, lon, "ecmwf_ifs", 1)
        cols, snow = fc["columns"], fc["rows"].get("snow")
    except Exception:  # noqa: BLE001 - a cross check that can't be had is left out
        return None
    if not snow:
        return None
    best = min(range(len(cols)), key=lambda i: abs(moment_of(cols[i]["t"], "t") - t))
    v = snow[best]
    if v is None:
        return None
    return {"open_meteo_snowfall_cm": v, "at": cols[best]["t"], "height_m": fc.get("height_m"),
            "note": "Open-Meteo's own snowfall, for the model cell's height: a cross check, not the answer"}


@tool("get_snow",
      "Whether it is snowing (or will snow) on Cyprus, on Troodos above all: the state at a moment with "
      "how the twin knows (measured at a mountain station of the Department of Meteorology, modelled or "
      "forecast by a named model run, or unknown), the snow line (the height above which what falls is "
      "snow), the places (Mount Olympos, Troodos square, Prodromos, Platres...) with their temperature, "
      "a layer_ref of where snow falls (areas) and the places, and a data_ref of the hours ahead at Mount "
      "Olympos and Troodos square: time, snowing, snow_cm_h, temp_c, snow_line_m, for a chart over time. "
      "With a range (from and to) it says which hours snow and moves the clock to the first. While it "
      "snows at that moment it flies the map to Troodos with the ground raised, where the flakes fall. Use it for any question about snow; forecast_map and forecast_at follow the same rule.",
      obj({"at": {"type": "string", "description": "A moment, local time (2026-12-06T14:00). Left out: now, or the "
                                                  "range's first snowy hour."},
           "from": {"type": "string", "description": "Start of a range to look through, local time (a weekend: "
                                                    "Saturday 00:00)."},
           "to": {"type": "string", "description": "End of the range, local time."},
           "hours": {"type": "integer", "minimum": 6, "maximum": 120,
                     "description": "Hours ahead in the data_ref's chart (default 48, or the range)."},
           "fly": {"type": "boolean", "description": "Fly the map to Troodos with the ground raised (default: "
                                                    "while it snows at the moment answered)."}}))
def h_get_snow(ctx: ToolContext, a: dict) -> dict:
    sn = snow_service(ctx)
    now = now_of(ctx)
    t_now = epoch(now)
    start = moment_of(a["from"], "from") if a.get("from") else None
    end = moment_of(a["to"], "to") if a.get("to") else None
    if (start is None) != (end is None):
        raise ToolError("give both from and to for a range, or neither")
    if start is not None and end <= start:
        raise ToolError("to must come after from")
    at = moment_of(a["at"], "at") if a.get("at") else None
    rng: dict | None = None
    if start is not None:
        try:
            idx = sn.run_index()
        except Exception as e:  # noqa: BLE001
            raise ToolError(f"the forecast runs can't be read just now ({e}); say so plainly") from None
        frames = [f for f in idx["frames"] if start <= _t(f["valid"]) <= end]
        snowy = [f for f in frames if f["snowing"]]
        rng = {"from": label(start), "to": label(end), "model": idx["model_label"], "run": idx["run"],
               "hours_covered": len(frames), "snowy_hours": len(snowy),
               "first_snow": label(_t(snowy[0]["valid"])) if snowy else None,
               "last_snow": label(_t(snowy[-1]["valid"])) if snowy else None,
               "most_cm_h": max((f["max_rate_cm_h"] or 0 for f in snowy), default=0.0),
               "lowest_snow_line_m": min((f["snow_line_m"] for f in snowy if f["snow_line_m"] is not None),
                                         default=None)}
        if not frames:
            rng["note"] = f"{idx['model_label']}'s run of {idx['run']} doesn't reach that range"
        if at is None:
            at = _t(snowy[0]["valid"]) if snowy else start
    ans = sn.answer(at)
    hours = a.get("hours") or (max(6, min(120, round((end - start) / HOUR))) if start is not None else 48)
    chart_from = start if start is not None else min(at or t_now, t_now)
    rows = sn.series(list(CHART_PLACES), chart_from, hours)
    sq = next(p for p in ans["places"] if p["id"] == "troodos_square")
    top = next(p for p in ans["places"] if p["id"] == "olympos")
    res: dict = {
        "state": ans["state"], "basis": ans["basis"], "basis_words": ans["basis_words"], "summary": ans["summary"],
        "at": local_iso(_t(ans["at"])), "now": ans["now"],
        "forecast": ans["forecast"], "snow_line_m": ans["snow_line_m"], "where": ans["where"],
        "troodos_square": {"temperature_c": sq["temperature_c"], "measured": bool(sq.get("measured_temperature")),
                           "station": sq.get("station_name"), "snowing": sq["snowing"], "elevation_m": sq["elevation_m"]},
        "summit": {"temperature_c": top["temperature_c"], "measured": bool(top.get("measured_temperature")),
                   "station": top.get("station_name"), "snowing": top["snowing"], "elevation_m": top["elevation_m"]},
        "places": [{k: p.get(k) for k in ("name", "elevation_m", "snowing", "rate_cm_h", "temperature_c", "basis")}
                   for p in ans["places"]],
        "evidence": [e["text"] for e in ans["evidence"]],
        "model": ans["model"],
        "rule": "Snow where precipitation falls and the wet bulb temperature on the real ground is at or below "
                "1 °C; a station measures snow with precipitation in the last hour at or below 1.5 °C.",
    }
    if rng:
        res["range"] = rng
    if ans["state"] == "snowing":
        cc = spot_cross_check(ctx, top["lat"], top["lon"], _t(ans["at"]))
        if cc:
            res["cross_check"] = cc
    sources = list(dict.fromkeys([*SOURCES, *ans["sources"]]))
    feats = features(ans)
    res["layer_ref"] = ctx.store.add_layer("snow", feats, geometry="area",
                                           title=ans["summary"] or "Snow on Cyprus", sources=sources)
    if rows:
        res["data_ref"] = ctx.store.add_dataset("snow_hours", rows, title="Snow at Mount Olympos and Troodos square",
                                                link={"key": "id"}, sources=sources)
        res["data_columns"] = {"x": "time", "series": "place", "y": ["snow_cm_h", "temp_c", "snow_line_m"],
                               "flag": "snowing"}
        snowy = [r for r in rows if r["snowing"]]
        res["hours_ahead"] = {"rows": len(rows), "snowy_rows": len(snowy),
                              "first_snow": snowy[0]["time"] if snowy else None,
                              "most_cm_h": max((r["snow_cm_h"] or 0 for r in snowy), default=0.0)}
    else:
        res["hours_ahead"] = {"rows": 0, "note": "no kept forecast run covers those hours"}
    ctx.emit({"type": "ui", "action": "show_layer", "layer": {
        "ref": res["layer_ref"], "url": f"/api/layers/{ctx.conversation_id}/{res['layer_ref']}", "style": "area",
        "value_field": None, "title": ans["summary"] or "Snow on Cyprus", "fit": False, "labels": True,
        "legend": {"snowing": "#dbe9ff", "dry": "#8798b0", "unknown": "#a3a3a3"}, "count": len(feats),
        "timeseries": False, "sources": sources}})
    # The clock goes to the moment answered (the flakes are the clock's moment), then the map flies.
    if at is not None and abs(at - t_now) > 30 * 60:
        ctx.emit({"type": "ui", "action": "clock", "live": False, "at": local_iso(at), "range": None, "play": False,
                  "speed": 1, "compare": None, "compare_offset_min": None})
    # Flies there by default while snow falls at the moment answered, so the flakes are seen.
    if a.get("fly", ans["state"] == "snowing"):
        ctx.emit({"type": "ui", "action": "view", "view": view_of(ans)})
        res["flown"] = "the map flies to Troodos with the ground raised; flakes fall where it snows at the clock's moment"
    res["spoken"] = spoken(ans, sq, now, at)
    res["_summary"] = f"{ans['state']} ({ans['basis'] or 'no basis'}), {len(rows)} rows"
    return res


def spoken(ans: dict, sq: dict, now, at: int | None) -> str:
    t = sq.get("temperature_c")
    temp = f"; Troodos square {'measures' if sq.get('measured_temperature') else 'is about'} {round(t, 1):g} degrees" \
        if t is not None else ""
    when = "" if ans["now"] or at is None else f" {spoken_when(at, now)}"
    if ans["state"] == "snowing":
        line = ans["snow_line_m"]
        above = f" above {line:,} metres" if line else ""
        how = "measured at a mountain station" if ans["basis"] == "measured" else \
            "in the forecast" if ans["forecast"] else "by the model"
        return f"Yes, snow{when} on {ans['where'] or 'Troodos'}{above}, {how}{temp}."
    if ans["state"] == "not_snowing":
        return f"No snow on Troodos{when}{temp}."
    return f"I can't tell whether it snows{when}: the twin holds no forecast or station readings for it."

