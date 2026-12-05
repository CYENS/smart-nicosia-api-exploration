"""The sky from space: what Meteosat saw over Cyprus, and where lightning flashed.

- satellite_map: the satellite picture (visible by day, infrared by night, or as asked) in the
  Weather workspace at a past moment or played over the last hours, with the lightning of the 30
  minutes up to the moment over it when asked. It opens the workspace on the Satellite layer (a
  layer_ref whose meta.satellite the page's renderer claims) and moves the city clock itself.
  Its numbers: the cloud the infrared sees at the island's named places (the opacity the map
  draws, 0 clear to 1 thick cold cloud) and, with lightning, where and when flashes were seen,
  with how far they were from the place asked about.

Everything is read through chatbot/satellite, which fetches a frame from EUMETSAT only when it
is asked for and keeps it. The satellite is measured: a moment ahead of now has no picture, and
the tool says to use forecast_map's clouds for it instead.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone

from chatbot import gazetteer
from chatbot.environment.sun import position as sun_position
from chatbot.satellite import CREDIT, LAYERS, SatelliteError
from chatbot.spotcast import places as P
from chatbot.tools.base import ToolContext, ToolError, ToolSet, obj
from chatbot.tools.forecast import COMPASS, find_place, label, local_iso, moment_of, named_places

TOOLS = ToolSet()
tool = TOOLS.tool

MIN = 60
HOUR = 3600
NICOSIA = {"name": "Nicosia", "lat": 35.1725, "lon": 33.365}
MAX_RANGE_H = 6
MAX_LIGHTNING_RANGE_H = 3


def sat_of(ctx: ToolContext):
    s = getattr(ctx, "satellite", None)
    if s is None:
        raise ToolError("the satellite isn't running on this server; say so plainly")
    return s


def epoch(dt: datetime) -> int:
    return int(dt.timestamp())


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(a))


def bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def towns() -> list[dict]:
    return [p for p in (*gazetteer.places(), *gazetteer.LANDMARKS)
            if p.get("kind") in ("city", "town", "cape", "peak", "harbour")]


def where_from_cyprus(lat: float, lon: float) -> str:
    """'over Larnaca', '35 km south-east of Larnaca', '140 km east of Cape Apostolos Andreas'."""
    best, d = None, math.inf
    for p in towns():
        x = km(lat, lon, p["lat"], p["lon"])
        if x < d:
            best, d = p, x
    if best is None:
        return f"{lat:.2f} N, {lon:.2f} E"
    if d < 6:
        return f"over {best['name']}"
    way = COMPASS[round(bearing(best["lat"], best["lon"], lat, lon) / 45) % 8]
    return f"{round(d / 5) * 5 if d >= 20 else round(d)} km {way} of {best['name']}"


def sky_words(c: float) -> str:
    return ("clear" if c < 0.15 else "thin or broken cloud" if c < 0.45 else "cloud" if c < 0.8
            else "thick, cold cloud")


def daylight(t: int) -> bool:
    return sun_position(datetime.fromtimestamp(t, tz=timezone.utc), NICOSIA["lat"], NICOSIA["lon"]).altitude > 3


def age_words(seconds: int) -> str:
    m = round(seconds / 60)
    if m < 60:
        return f"{m} minutes old"
    return f"{m // 60} h {m % 60:02d} min old"


@tool("satellite_map",
      "Show what the sky looked like from space over Cyprus, measured by Meteosat: the satellite picture "
      "in the Weather workspace at a past moment (or now: its newest picture, about 20 minutes old), or "
      "played over the last hours, with the lightning of the 30 minutes up to the moment over it when asked. "
      "It opens the workspace on the Satellite layer and moves the clock itself: don't also call "
      "show_on_map or set_city_time for it. Returns the picture's time and age, the cloud the infrared sees "
      "at the island's named places (cloud 0 clear to 1 thick, cold cloud: the opacity the map draws) with "
      "where it is cloudiest and clearest, and with lightning: whether any was seen, the nearest flashes to "
      "the place asked about (else Nicosia) with when and how far, and data_ref rows of where and when "
      "flashes were seen (time, lat, lon, where, km_from, area_km2, strength). The satellite shows only what "
      "has happened: for a moment ahead of now it answers with what to do instead (forecast_map's cloud).",
      obj({"layer": {"type": "string", "enum": ["visible", "infrared"],
                     "description": "visible: as the eye would see it by day (city lights and cloud by night); "
                                    "infrared: cloud by the cold of its top, day and night alike. Left out: "
                                    "visible by day, infrared by night."},
           "lightning": {"type": "boolean",
                         "description": "Also show and read the lightning (default false; true for lightning, "
                                        "thunder or storms)."},
           "at": {"type": "string", "description": "A past moment, local time (2026-12-05T08:40). Left out: "
                                                   "now (the newest picture), or the range's end."},
           "hours_back": {"type": "number", "minimum": 0.5, "maximum": MAX_RANGE_H,
                          "description": "Play the last N hours up to the newest picture (3 for 'how did it "
                                         "develop')."},
           "from": {"type": "string", "description": "Start of a past range to play, local time."},
           "to": {"type": "string", "description": "End of that range, local time (at most 6 hours after from)."},
           "play": {"type": "boolean", "description": "Play the range (default true with a range)."},
           "place": {"type": "string", "description": "A place of Cyprus the question is about (or 'my "
                                                      "location'): its cloud is read and lightning measured "
                                                      "from it."},
           "lat": {"type": "number"}, "lon": {"type": "number"},
           "show": {"type": "boolean", "description": "Open it on the map (default true). False only reads the "
                                                      "numbers, keeping the map as it is (beside a forecast_map "
                                                      "for storms)."}}))
def h_satellite_map(ctx: ToolContext, a: dict) -> dict:
    sat = sat_of(ctx)
    if ctx.city is None:
        raise ToolError("the city clock isn't available on this server")
    now_dt = ctx.city.now()
    now = epoch(now_dt)

    # The moment and the range (in the past only).
    rng: list[int] | None = None
    if a.get("to") and not a.get("from"):
        raise ToolError("a range needs from (and to)")
    if a.get("from"):
        start = moment_of(a["from"], "from")
        end = moment_of(a["to"], "to") if a.get("to") else min(now, start + 3 * HOUR)
        if end <= start:
            raise ToolError("the range is empty: from must be before to")
        if end - start > MAX_RANGE_H * HOUR:
            raise ToolError(f"a satellite range plays at most {MAX_RANGE_H} hours; shorten it")
        rng = [start, end]
    elif a.get("hours_back"):
        rng = [now - int(float(a["hours_back"]) * HOUR), now]
    at = moment_of(a["at"], "at") if a.get("at") else (rng[1] if rng else now)
    if at > now + 60 or (rng and rng[0] > now + 60):
        newest = sat.newest("visible")
        raise ToolError(
            f"{label(at)} is ahead of now: the satellite shows only what has happened (its newest picture is of "
            f"{label(newest) if newest else 'a few minutes ago'}). For the clouds then, call forecast_map with field "
            "cloud at that moment and say it is a forecast, not a picture")
    if rng and rng[1] > now:
        rng[1] = now

    layer_id = a.get("layer") or ("visible" if daylight(at) else "infrared")
    lightning = bool(a.get("lightning"))
    place = find_place(ctx, a.get("place"), a.get("lat"), a.get("lon"))
    here = place or NICOSIA

    try:
        frame = sat.at_or_before(layer_id, at)
        newest = sat.newest(layer_id)
    except SatelliteError as e:
        raise ToolError(str(e)) from None
    if frame is None:
        raise ToolError(f"there is no {LAYERS[layer_id].label.lower()} picture for {label(at)}; the satellite's "
                        "pictures the twin can read begin on 23 Sep 2024")
    if rng:
        step = LAYERS[layer_id].step_s
        rng[0] = rng[0] - rng[0] % (30 * MIN)  # on the half hour: the clock's steps and the frames' meet there
        rng[1] = sat.at_or_before(layer_id, rng[1]) or rng[1]
        if rng[1] - rng[0] < 2 * step:
            rng = None
        else:
            at = rng[1] if not a.get("at") else max(rng[0], min(at, rng[1]))
            frame = sat.at_or_before(layer_id, at) or frame

    res: dict = {"picture": {"layer": layer_id, "label": LAYERS[layer_id].label, "what": LAYERS[layer_id].title,
                             "frame": label(frame), "frame_local": local_iso(frame),
                             "age": age_words(now - frame), "newest": label(newest) if newest else None},
                 "credit": CREDIT,
                 "measured": "Pictures from the satellite: measured, not forecast."}
    if not daylight(frame) and layer_id == "visible":
        res["picture"]["note"] = "It is night: the picture shows the city lights and the cloud the infrared sees."
    if rng:
        res["range"] = {"from": label(rng[0]), "to": label(rng[1]), "frames": (rng[1] - rng[0]) // LAYERS[layer_id].step_s + 1,
                        "every": f"{LAYERS[layer_id].step_s // 60} minutes"}

    # The cloud at the named places, from the infrared (day and night alike).
    rows: list[dict] = []
    try:
        points = [{"name": p["name"], "lat": p["lat"], "lon": p["lon"], "id": P.fc_id(p["lat"], p["lon"])}
                  for p in named_places()]
        if place:
            points.append({"name": place["name"], "lat": place["lat"], "lon": place["lon"], "id": place["id"]})
        cl = sat.clouds(frame, points)
        rows = cl["rows"]
        cloudy = [r for r in rows if r["cloud"] >= 0.45]
        ranked = sorted(rows, key=lambda r: -r["cloud"])
        res["cloud"] = {
            "read_from": f"the infrared picture of {label(cl['at'])}",
            "places_under_cloud": f"{len(cloudy)} of {len(rows)} named places",
            "cloudiest": [{"name": r["name"], "cloud": r["cloud"], "sky": sky_words(r["cloud"])} for r in ranked[:5]],
            "clearest": [{"name": r["name"], "cloud": r["cloud"], "sky": sky_words(r["cloud"])} for r in ranked[::-1][:5]],
            "scale": "cloud is 0 (clear) to 1 (thick, cold cloud): how opaque the map draws it",
        }
        if place:
            mine = next((r for r in rows if r["id"] == place["id"]), None)
            if mine:
                res["cloud"]["at_place"] = {"name": place["name"], "cloud": mine["cloud"], "sky": sky_words(mine["cloud"])}
    except SatelliteError as e:
        res["cloud"] = {"unavailable": str(e)}

    # Lightning: the 30 minutes up to the moment, or every frame over a range of at most 3 hours.
    flashes: list[dict] = []
    if lightning:
        flashes, res["lightning"] = read_lightning(sat, at, rng, here, now)

    meta = {"option": layer_id, "lightning": lightning, "at": local_iso(frame),
            "live": not rng and newest is not None and frame >= newest,
            "range": ({"from": local_iso(rng[0]), "to": local_iso(rng[1])} if rng else None),
            "playing": bool(rng and a.get("play", True)),
            "link": f"wx-satellite.{layer_id}" + ("+lightning" if lightning else ""),
            "focus": ({"name": place["name"], "id": place["id"], "lon": place["lon"], "lat": place["lat"]}
                      if place else None)}
    feats = []
    if place:
        feats.append(point(place["lon"], place["lat"], {"role": "place", "label": place["name"], "id": place["id"]}))
    near = (res.get("lightning") or {}).get("nearest")
    if near:
        feats.append(point(near["lon"], near["lat"], {"role": "flash", "label": f"Lightning, {near['when']}"}))
    title = (f"{LAYERS[layer_id].label} satellite" + (" and lightning" if lightning else "")
             + (f", {label(rng[0])} to {label(rng[1])}" if rng else f", {label(frame)}"))
    ref = ctx.store.add_layer("satellite", feats, geometry="point", title=title, legend={}, value_fields=[],
                              sources=["eumetsat_view"])
    ctx.store.layers[ref]["meta"]["satellite"] = meta
    res["layer_ref"] = ref
    if lightning:
        res["data_ref"] = ctx.store.add_dataset(
            "lightning", flashes, title=f"Lightning seen from space near Cyprus, {res['lightning']['window']}",
            sources=["eumetsat_view"])
    else:
        res["data_ref"] = ctx.store.add_dataset(
            "satellite_cloud", [{"name": r["name"], "lat": r["lat"], "lon": r["lon"], "id": r["id"], "cloud": r["cloud"],
                                 "sky": sky_words(r["cloud"])} for r in rows],
            title=f"Cloud the infrared sees, {label(frame)}", sources=["eumetsat_view", "cyprus_places"])
    if a.get("show", True):
        for old, layer in list(ctx.store.layers.items()):
            if old != ref and layer.get("meta", {}).get("satellite") and layer["meta"].get("shown"):
                ctx.emit({"type": "ui", "action": "clear", "ref": old})
                layer["meta"]["shown"] = False
        ctx.store.layers[ref]["meta"]["shown"] = True
        from chatbot import sources as data_sources

        ctx.emit({"type": "ui", "action": "show_layer", "layer": {
            "ref": ref, "url": f"/api/layers/{ctx.conversation_id}/{ref}", "style": "points", "value_field": None,
            "title": title, "fit": False, "labels": True, "legend": {}, "count": len(feats), "timeseries": False,
            "sources": data_sources.known(["eumetsat_view"])}})
        emit_clock(ctx, frame, rng, bool(a.get("play", True)), meta["live"])
        res["shown"] = (f"the Weather workspace shows the {LAYERS[layer_id].label.lower()} satellite"
                        + (" with lightning" if lightning else "")
                        + (f"; the clock plays {label(rng[0])} to {label(rng[1])}" if rng and a.get("play", True)
                           else f"; the clock is at {label(frame)}"))
    else:
        res["shown"] = "nothing changed on the map"
    res["spoken"] = spoken(res, layer_id, lightning, here)
    res["_summary"] = (f"{LAYERS[layer_id].label.lower()} satellite {label(frame)}"
                       + (f", lightning {'seen' if res.get('lightning', {}).get('seen') else 'none'}" if lightning else ""))
    return res


def read_lightning(sat, at: int, rng: list[int] | None, here: dict, now: int) -> tuple[list[dict], dict]:
    """Rows of where and when flashes were seen, and what to say about them."""
    windows = []
    if rng and rng[1] - rng[0] <= MAX_LIGHTNING_RANGE_H * HOUR:
        end = sat.at_or_before("lightning", rng[1])
        t = end
        while t is not None and t >= rng[0]:
            windows.append(t)
            t -= 30 * MIN  # each window covers 30 minutes
    else:
        windows.append(at)
    cells: dict[tuple[int, float, float], dict] = {}
    missing, error, first_from, last_to = 0, None, None, None
    for w in windows:
        try:
            info = sat.lightning(w)
        except SatelliteError as e:
            error = str(e)
            continue
        missing += len(info["missing"])
        first_from = info["from"] if first_from is None else min(first_from, info["from"])
        last_to = info["to"] if last_to is None else max(last_to, info["to"])
        error = error or info.get("error")
        for c in info["cells"]:
            cells[(c["t"], c["lat"], c["lon"])] = c
    rows = []
    for c in sorted(cells.values(), key=lambda c: (-c["t"], -c["area_km2"])):
        d = km(here["lat"], here["lon"], c["lat"], c["lon"])
        rows.append({"time": local_iso(c["t"]), "minutes_ago": round((now - c["t"]) / 60), "lat": c["lat"],
                     "lon": c["lon"], "where": where_from_cyprus(c["lat"], c["lon"]), "km_from": round(d, 1),
                     "area_km2": c["area_km2"], "strength": c["strength"]})
    if first_from is None:
        return [], {"unavailable": error or "no lightning frames could be read", "seen": None,
                    "window": "no frames"}
    window = f"{label(first_from)} to {label(last_to)}"
    out: dict = {"window": window, "seen": bool(rows), "measured_from": here["name"],
                 "note": "Seen from space by the Lightning Imager: where flashes lit the cloud tops. Its picture "
                         "has no counts, so strength is an order (few, more, many flashes)."}
    if rows:
        near = min(rows, key=lambda r: r["km_from"])
        out["nearest"] = {"km": near["km_from"], "where": near["where"], "when": near["time"][11:16],
                          "minutes_ago": near["minutes_ago"], "strength": near["strength"],
                          "lat": near["lat"], "lon": near["lon"]}
        out["flash_cells"] = len(rows)
        out["within_50_km"] = sum(1 for r in rows if r["km_from"] <= 50)
        out["over_or_near_cyprus"] = sum(1 for r in rows if 31.8 <= r["lon"] <= 35.0 and 34.4 <= r["lat"] <= 35.9)
    else:
        out["say"] = f"No lightning seen from space near Cyprus from {window}."
    if missing:
        out["frames_missing"] = missing
    if error:
        out["error"] = error
    return rows, out


def point(lon: float, lat: float, props: dict) -> dict:
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": props}


def emit_clock(ctx: ToolContext, t: int, rng: list[int] | None, play: bool, live: bool) -> None:
    """The existing `clock` command: live, a past moment, or a past range played ten minutes a step."""
    if rng:
        ctx.emit({"type": "ui", "action": "clock", "live": False, "at": local_iso(rng[0]),
                  "range": {"from": local_iso(rng[0]), "to": local_iso(rng[1]), "step_min": 10,
                            "label": f"From space, {label(rng[0])} to {label(rng[1])}"},
                  "play": play, "speed": 1, "compare": None, "compare_offset_min": None})
        return
    if live:
        ctx.emit({"type": "ui", "action": "clock", "live": True, "compare": None, "range": None})
        return
    ctx.emit({"type": "ui", "action": "clock", "live": False, "at": local_iso(t), "range": None, "play": False,
              "speed": 1, "compare": None, "compare_offset_min": None})


def spoken(res: dict, layer_id: str, lightning: bool, here: dict) -> str:
    pic = res["picture"]
    parts = [f"Meteosat's {pic['label'].lower()} picture of {pic['frame'][-5:]}, {pic['age']}."]
    cloud = res.get("cloud") or {}
    if cloud.get("at_place"):
        parts.append(f"At {cloud['at_place']['name']} it shows {cloud['at_place']['sky']}.")
    elif cloud.get("places_under_cloud"):
        parts.append(f"Cloud over {cloud['places_under_cloud']}.")
    li = res.get("lightning") or {}
    if lightning and li.get("seen"):
        n = li["nearest"]
        parts.append(f"Lightning {n['minutes_ago']} minutes ago, {n['where']}, {round(n['km'])} km from {here['name']}.")
    elif lightning and li.get("seen") is False:
        parts.append("No lightning seen near Cyprus.")
    return " ".join(parts)


WALL = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")


def context_line(value: object) -> str | None:
    """What the Weather workspace shows from space, from the page ({"layer", "picture", "lightning"}),
    as one line of <context>, so "and an hour ago?" changes the same view. Only known values pass."""
    if not isinstance(value, dict):
        return None
    layer = value.get("layer") if value.get("layer") in ("visible", "infrared") else None
    lightning = value.get("lightning") is True
    if not layer and not lightning:
        return None
    parts = []
    if layer:
        pic = value.get("picture")
        parts.append(f"the {layer} satellite" + (f", picture of {pic}" if isinstance(pic, str) and WALL.match(pic) else ""))
    parts.append("lightning on" if lightning else "lightning off")
    return "; ".join(parts)


__all__ = ["TOOLS", "context_line"]
