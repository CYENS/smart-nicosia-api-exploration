"""Tools for Living Sky (aircraft, ISS visible passes) and CyNAP ITS infrastructure (PWD CCTV
cameras and urban loop detectors)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from chatbot.geo import haversine_m
from chatbot.geodata import save_geometry
from chatbot.moments import OutOfRange, parse_at
from chatbot.sky.aircraft import COVERAGE_NOTE
from chatbot.sky.entities import AIRPORTS, altitude_color, altitude_legend
from chatbot.sky.iss import TLE_URL
from chatbot.sky.its import CCTV_COLOR, DETECTOR_CYCLE_COLOR, DETECTOR_VEH_COLOR
from chatbot.store import point
from chatbot.tools.base import NEAR, ToolContext, ToolError, ToolSet, obj, resolve_point
from chatbot.web import WebError

TOOLS = ToolSet()
tool = TOOLS.tool


def _sky(ctx: ToolContext):
    sky = getattr(ctx, "sky", None)
    if sky is None:
        raise ToolError("the sky and ITS service isn't available on this server")
    return sky


@tool("get_sky",
      "What is flying over Cyprus right now (or at a past moment of the city clock, `at`), and "
      "when the International Space Station (ISS) next passes visibly overhead. Live flights "
      "come from Flightradar24's web feed over the whole island and its approaches, plus every "
      "flight to or from Larnaca and Paphos wherever it is in the world (`far` true) (callsign, "
      "flight number, airline, origin and destination airports, type, registration, altitude, "
      "speed, vertical rate, squawk); when that feed fails, adsb.lol's community receivers take "
      "over and `aircraft.feed` says which one answered. Positions are recorded for 24 hours so "
      "the city clock can replay them. Filter to flights arriving at or departing from an "
      "airport (`airport` as an IATA code: LCA Larnaca, PFO Paphos, ECN Ercan) or to the planes "
      "nearest a place (`near_place`, e.g. 'the old town'); with a near, the nearest flight's "
      "full route is read too. Returns the flights, a layer_ref of aircraft (show with style "
      "'points') and a data_ref for tables or charts.",
      obj({
          "what": {"type": "string", "enum": ["all", "aircraft", "iss"],
                   "description": "What to read: 'all' (default), 'aircraft' only, or 'iss' passes only."},
          "at": {"type": "string",
                 "description": "Past local ISO moment (e.g. 2026-11-27T19:00) for recorded aircraft and ISS."},
          "airport": {"type": "string", "minLength": 3, "maxLength": 4,
                      "description": "IATA (or ICAO) airport code: keep only flights to or from it."},
          "direction": {"type": "string", "enum": ["arriving", "departing", "both"],
                        "description": "With `airport`: flights landing there, leaving there, or both (default)."},
          "near_place": NEAR["near_place"],
          "near_lat": NEAR["near_lat"],
          "near_lon": NEAR["near_lon"],
          "within_km": {"type": "number", "minimum": 1, "maximum": 200,
                        "description": "With a near: only planes within this ground distance (default 25 km)."},
          "include_ground": {"type": "boolean",
                             "description": "Keep planes on the ground (default true; false for 'overhead')."},
          "days": {"type": "integer", "minimum": 1, "maximum": 7,
                   "description": "Days ahead to look for visible ISS passes (default 4)."},
          "ground_track_minutes": {"type": "integer", "minimum": 1, "maximum": 180,
                                   "description": "Ground track duration from now, in minutes, returned as a geometry layer."},
      }))
def h_get_sky(ctx: ToolContext, a: dict) -> dict:
    what = a.get("what") or "all"
    minutes = a.get("ground_track_minutes")
    sky = getattr(ctx, "sky", None)
    iss_tracker = (sky.iss if sky is not None else None) or getattr(ctx, "iss", None)
    if minutes is not None:
        if iss_tracker is None:
            raise ToolError("The ISS orbit service is unavailable.")
        if a.get("at"):
            raise ToolError("ground_track_minutes is a forecast from now. Omit at to draw it.")
        start = ctx.city.now().replace(microsecond=0)
        end = start + timedelta(minutes=minutes)
        try:
            tle, samples = iss_tracker.ground_track(start, end, timedelta(seconds=60))
        except (ToolError, WebError, OSError, ValueError) as error:
            raise ToolError(f"ISS ground track unavailable: {error}. Try again when fresh CelesTrak elements are available.") from None
        positions = [s["coordinates"] for s in samples]
        path = {"type": "Feature", "geometry": {"type": "LineString", "coordinates": positions},
                "properties": {"name": "Predicted ISS ground track", "color": "#38bdf8"}}
        marker = {"type": "Feature", "geometry": {"type": "Point", "coordinates": positions[0]},
                  "properties": {"name": "Predicted ISS position", "label": "ISS", "color": "#ffae45"},
                  "when": {"samples": samples}}
        source = f"CelesTrak ISS two-line elements, epoch {tle.epoch.isoformat()} ({TLE_URL})"
        result = save_geometry(ctx, {"type": "FeatureCollection", "features": [path, marker]},
                               title="ISS ground track", source=source,
                               precision="SGP4 forecast at one-minute intervals. Position uncertainty grows with element age.",
                               playback={"start": start.isoformat(), "end": end.isoformat(), "step_seconds": 60})
        return {**result, "tle_epoch": tle.epoch.isoformat(), "sample_count": len(samples)}
    if what == "iss" and sky is None and iss_tracker is not None:
        at = None
        if a.get("at"):
            try:
                at = parse_at(a["at"], ctx.city.now())
            except OutOfRange as e:
                raise ToolError(str(e)) from None
        iss = iss_tracker.summary(at=at, look_ahead_days=int(a.get("days") or 4))
        return {"iss": iss, "_summary": "ISS position and visible passes"}
    sky = _sky(ctx)
    at = None
    if a.get("at"):
        try:
            at = parse_at(a["at"], ctx.city.now())
        except OutOfRange as e:
            raise ToolError(str(e)) from None

    res: dict = {"what": what, "at": at.isoformat() if at else "now"}
    feats: list[dict] = []
    rows: list[dict] = []

    if what in ("all", "aircraft"):
        ac_snap = sky.aircraft.at(at) if at is not None else sky.aircraft.snapshot()
        aircraft = list(ac_snap["aircraft"])
        filters: list[str] = []
        if a.get("include_ground") is False:
            aircraft = [x for x in aircraft if not x.get("on_ground")]
            filters.append("airborne only")
        code = (a.get("airport") or "").strip().upper()
        if code:
            direction = a.get("direction") or "both"
            if ac_snap.get("feed") == "adsb_lol" and not any(x.get("origin") or x.get("destination") for x in aircraft):
                res["route_note"] = ("adsb.lol, the feed answering now, carries no routes, so flights "
                                     "can't be matched to an airport; only Flightradar24 has them.")

            def keep(x: dict) -> bool:
                o = (x.get("origin") or "").upper()
                d = (x.get("destination") or "").upper()
                if direction == "arriving":
                    return d == code
                if direction == "departing":
                    return o == code
                return code in (o, d)
            aircraft = [x for x in aircraft if keep(x)]
            port = AIRPORTS.get(code)
            if port is not None:
                for x in aircraft:
                    x["distance_to_airport_km"] = round(haversine_m(port[0], port[1], x["lat"], x["lon"]) / 1000, 1)
                aircraft.sort(key=lambda x: (x.get("on_ground") and direction == "arriving",
                                             x.get("distance_to_airport_km", 0)))
            filters.append(f"{direction} {code}" if direction != "both" else f"to or from {code}")
        pt = resolve_point(ctx, a.get("near_place"), a.get("near_lat"), a.get("near_lon"))
        nearest_route = None
        if pt is not None:
            plat, plon, pname = pt
            within = float(a.get("within_km") or 25)
            near = []
            for x in aircraft:
                dist = haversine_m(plat, plon, x["lat"], x["lon"]) / 1000
                if dist <= within:
                    near.append({**x, "distance_from_place_km": round(dist, 1)})
            near.sort(key=lambda x: (x.get("on_ground"), x["distance_from_place_km"]))
            aircraft = near
            filters.append(f"within {within:g} km of {pname}")
            if aircraft and at is None:
                det = sky.aircraft.details(aircraft[0])
                if det:
                    nearest_route = {
                        "flight": det.get("flight_number"),
                        "airline": det.get("airline_name"),
                        "aircraft": det.get("model"),
                        "from": (det.get("origin") or {}).get("name"),
                        "to": (det.get("destination") or {}).get("name"),
                        "status": det.get("status_text"),
                    }
        for item in aircraft:
            alt_text = "ground" if item.get("on_ground") else (
                f"{item['altitude_ft']:,} ft" if item.get("altitude_ft") is not None else "?"
            )
            spd_text = f"{round(item['speed_kmh'])} km/h" if item.get("speed_kmh") is not None else "?"
            route = " to ".join(x for x in (item.get("origin"), item.get("destination")) if x)
            name = item.get("flight_number") or item["callsign"]
            feats.append(point(item["lon"], item["lat"], {
                "id": item["id"],
                "label": name,
                "callsign": item["callsign"],
                "state": "on_ground" if item.get("on_ground") else "airborne",
                "color": altitude_color(item.get("altitude_ft"), item.get("on_ground")),
                "entity_kind": "aircraft",
                "heading": item.get("track_deg"),
                "altitude_ft": item.get("altitude_ft"),
                "speed_kmh": item.get("speed_kmh"),
                "on_ground": item.get("on_ground"),
                "family": item.get("family"),
                "origin": item.get("origin"),
                "destination": item.get("destination"),
                "popup": f"{name} ({item.get('type') or 'Aircraft'}){', ' + route if route else ''}\n{alt_text}, {spd_text}",
            }))
            rows.append({k: item.get(k) for k in (
                "id", "callsign", "flight_number", "airline", "origin", "destination", "type",
                "registration", "altitude_ft", "speed_kmh", "vertical_rate_fpm", "heading",
                "squawk", "on_ground", "far", "distance_km",
            )} | ({"distance_to_airport_km": item["distance_to_airport_km"]} if "distance_to_airport_km" in item else {})
              | ({"distance_from_place_km": item["distance_from_place_km"]} if "distance_from_place_km" in item else {}))
        rows_keys = ("id", "callsign", "flight_number", "airline", "origin", "destination", "type",
                     "registration", "altitude_ft", "speed_kmh", "vertical_rate_fpm", "track_deg",
                     "squawk", "on_ground", "far", "distance_km", "distance_to_airport_km",
                     "distance_from_place_km")
        res["aircraft"] = {
            "status": ac_snap["status"],
            "feed": ac_snap.get("feed"),
            "feed_label": ac_snap.get("feed_label"),
            "count": len(aircraft),
            "airborne": sum(1 for x in aircraft if not x.get("on_ground")),
            "on_ground": sum(1 for x in aircraft if x.get("on_ground")),
            "coverage_note": ac_snap.get("coverage_note") or COVERAGE_NOTE,
            "items": [{k: x[k] for k in rows_keys if x.get(k) is not None} for x in aircraft[:15]],
        }
        if filters:
            res["aircraft"]["filters"] = filters
        if nearest_route:
            res["aircraft"]["nearest_route"] = nearest_route
        if ac_snap.get("fallback_reason"):
            res["aircraft"]["fallback_reason"] = ac_snap["fallback_reason"]
        if ac_snap.get("error"):
            res["aircraft"]["note"] = ac_snap["error"]

    if what in ("all", "iss"):
        days = int(a.get("days") or 4)
        iss = sky.iss.summary(at=at, look_ahead_days=days)
        res["iss"] = {
            "status": iss["status"],
            "tle_epoch": iss.get("tle_epoch"),
            "position": iss.get("position"),
            "next_pass": iss.get("next_pass"),
            "upcoming_passes": iss.get("upcoming") or [],
        }
        if iss.get("error"):
            res["iss"]["note"] = iss["error"]
        if what == "iss" and not rows and iss.get("upcoming"):
            rows = [{
                "start": p["start"],
                "peak": p["peak"],
                "duration_min": p["duration_min"],
                "max_elevation_deg": p["max_elevation_deg"],
                "direction": f"{p['start_dir']} to {p['end_dir']}",
            } for p in iss["upcoming"]]

    if feats:
        title = "Recorded aircraft over Cyprus" if at is not None else "Aircraft over Cyprus"
        legend = altitude_legend()
        layer_ref = ctx.store.add_layer(
            "sky_aircraft", feats, geometry="point", title=title, legend=legend,
            value_fields=["altitude_ft", "speed_kmh"],
        )
        ctx.store.layers[layer_ref]["meta"]["sky"] = {
            "kind": "aircraft", "at": at.isoformat() if at else None,
        }
        res["layer_ref"] = layer_ref

    if rows:
        data_title = "Aircraft over Cyprus" if what != "iss" else "Visible ISS passes over Nicosia"
        link = {"key": "id"} if any("id" in r for r in rows) else None
        res["data_ref"] = ctx.store.add_dataset("sky", rows, title=data_title, link=link)

    ac_n = (res.get("aircraft") or {}).get("count", 0)
    nxt = (res.get("iss") or {}).get("next_pass")
    if what == "iss":
        res["_summary"] = (
            f"ISS next pass {nxt['start'][11:16]} ({nxt['max_elevation_deg']}°)"
            if nxt else "no visible ISS pass soon"
        )
    else:
        feed = (res.get("aircraft") or {}).get("feed_label")
        res["_summary"] = f"{ac_n} aircraft" + (f" ({feed})" if feed else "") + (
            f", ISS pass {nxt['start'][11:16]}" if nxt else "")
    return res


@tool("get_its_infrastructure",
      "The Public Works Department (PWD) road-monitoring infrastructure across Greater Nicosia "
      "from the Cyprus National Access Point: 13 CCTV camera sites and 39 urban loop and "
      "cycle traffic detectors, plus whether the Swarco MeasuredDataPublication feed is "
      "currently publishing live flow counts. These are static site locations (no camera "
      "video is published, and Swarco currently publishes 92 site references without measured "
      "values). Filter by kind ('cctv', 'detectors', or 'all'), detector_mode ('vehicles' or "
      "'cycle'), or near a place. Returns sites, counts, Swarco status, a layer_ref (show with "
      "style 'points') and a linked data_ref.",
      obj({
          "kind": {"type": "string", "enum": ["all", "cctv", "detectors"]},
          "detector_mode": {"type": "string", "enum": ["all", "vehicles", "cycle"]},
          **NEAR,
      }))
def h_get_its_infrastructure(ctx: ToolContext, a: dict) -> dict:
    sky = _sky(ctx)
    kind = a.get("kind") or "all"
    mode = a.get("detector_mode") or "all"
    try:
        fc = sky.its.geojson(kind=kind, detector_mode=mode)
    except WebError as e:
        raise ToolError(f"couldn't read the CyNAP ITS inventory: {e}") from None

    feats = fc["features"]
    pt = resolve_point(ctx, a.get("near_place"), a.get("near_lat"), a.get("near_lon"))
    if pt is not None:
        lat, lon, place_name = pt
        radius = float(a.get("radius_m") or 1000)
        kept = []
        for f in feats:
            flon, flat = f["geometry"]["coordinates"]
            dist = haversine_m(lat, lon, flat, flon)
            if dist <= radius:
                props = {**f["properties"], "distance_m": round(dist)}
                kept.append({**f, "properties": props})
        kept.sort(key=lambda f: f["properties"]["distance_m"])
        feats = kept
        where = f" within {round(radius)} m of {place_name}"
    else:
        where = " in Nicosia"

    legend = {}
    for f in feats:
        st = f["properties"]["state"]
        legend[st] = f["properties"]["color"]

    rows = [{
        "id": f["properties"]["id"],
        "name": f["properties"]["label"],
        "kind": "CCTV" if f["properties"]["kind"] == "its_cctv" else "Traffic detector",
        "subtype": f["properties"].get("subtype"),
        "direction": f["properties"].get("direction"),
        **({"distance_m": f["properties"]["distance_m"]} if "distance_m" in f["properties"] else {}),
        "lat": f["geometry"]["coordinates"][1],
        "lon": f["geometry"]["coordinates"][0],
    } for f in feats]

    title = f"PWD traffic detectors and CCTV{where}"
    layer_ref = ctx.store.add_layer(
        "its_sites", feats, geometry="point", title=title, legend=legend,
        value_fields=["distance_m"] if pt is not None else [],
    )
    data_ref = ctx.store.add_dataset("its_sites", rows, title=title, link={"key": "id"})

    sw = fc["meta"]["swarco"]
    sw_note = (
        f"Swarco MeasuredDataPublication reports {sw['measured_count']} live measured values"
        if sw.get("has_values")
        else f"Swarco MeasuredDataPublication returns {sw.get('site_refs', 92)} site references with no measured flow values yet"
    )
    cctv_n = sum(1 for r in rows if r["kind"] == "CCTV")
    det_n = sum(1 for r in rows if r["kind"] == "Traffic detector")
    return {
        "counts": {
            "total": len(rows),
            "cctv": cctv_n,
            "detectors": det_n,
            "vehicle_detectors": sum(1 for r in rows if r["kind"] == "Traffic detector" and (r.get("subtype") or "").lower() != "cycle"),
            "cycle_detectors": sum(1 for r in rows if r["kind"] == "Traffic detector" and (r.get("subtype") or "").lower() == "cycle"),
        },
        "swarco": {**sw, "note": sw_note},
        "note": "Static PWD site locations (CC BY 4.0). Live CCTV video is not published.",
        "sites": rows[:20],
        "layer_ref": layer_ref,
        "data_ref": data_ref,
        "_summary": f"{cctv_n} CCTV, {det_n} detectors",
    }
