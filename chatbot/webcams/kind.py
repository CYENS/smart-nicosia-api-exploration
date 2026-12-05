"""A webcam as one of the twin's entities: kind `webcam`, ids `webcam-windy-1611067697` or
`webcam-skicyprus-zeus`. The record says how fresh its picture is (or that only its operator's
player or page shows it), where it looks and how high it stands, and links the nearest weather
station, the spot forecast there and the cameras nearby. The page's section reads the camera
itself from `entity["webcam"]`.

Pictures are live only: at another moment of the city clock the record says so and never passes
the live picture off as that moment's.
"""

from __future__ import annotations

import logging
from datetime import datetime

from chatbot import entities as E
from chatbot.webcams.model import km_between

log = logging.getLogger(__name__)
E.KIND_LABELS["webcam"] = "Webcam"
TTL_S = 60  # the picture's link and its age move on: read the record again after a minute
COLOR = "#6fd3c1"
TONES = {"live": "live", "stale": "warn", "offline": "muted", "unknown": "muted"}
HOW = {"image": "A picture from Windy's API, linked to its page",
       "player": "In the operator's own player, loaded when you ask for it",
       "link": "On the operator's own page (a link out)"}
SOURCE_OF = {"windy": "windy_webcams", "kitas_weather": "kitas_weather", "cyprus_ski_club": "cyprus_ski_club",
             "skicyprus": "skicyprus", "fake": "webcam_inventory"}
SOURCE_NAMES = {"windy_webcams": ("Windy.com webcams", "https://www.windy.com/webcams"),
                "kitas_weather": ("Kitas Weather cameras", "https://kitasweather.com/cyprus-weather-camera/"),
                "cyprus_ski_club": ("Cyprus Ski Federation and Club", "https://www.cyprusski.com/north-face-camera"),
                "skicyprus": ("SkiCyprus.com", "https://www.skicyprus.com/webcam/"),
                "webcam_inventory": ("The twin's webcam inventory", None)}


def webcams_of(ents):
    wc = getattr(ents, "webcams", None)
    if wc is None:
        from chatbot.webcams import shared

        wc = shared()
    return wc


def _station(ents, lat: float, lon: float) -> dict | None:
    try:
        from chatbot import spotcast

        return spotcast.shared(ents).nearest_station(lat, lon)
    except Exception as e:  # noqa: BLE001 - the camera stands without its station
        log.info("webcam: no nearest station: %s", e)
        return None


def build_webcam(ents, eid: str, near) -> dict | None:
    if not eid.lower().startswith("webcam-"):
        return None
    wc = webcams_of(ents)
    cam = wc.get(eid)
    if cam is None:
        return None
    lat, lon = cam["lat"], cam["lon"]
    state = {"value": cam["status"], "label": cam["status_label"], "color": COLOR, "tone": TONES[cam["status"]],
             "stale": cam["status"] in ("stale", "offline"), "reason": None, "local": None,
             "as_of": cam.get("taken_at"), "age_s": None}
    looks = (f"To the {cam['looking']}" if cam.get("looking") else None)
    height = cam.get("elevation_m")
    pos = cam.get("position") or {}
    attributes = [
        E.attr("Looks", looks),
        E.attr("Height", f"{height:,.0f} m above the sea" if isinstance(height, (int, float)) and height > 2 else
               "At sea level" if height is not None else None),
        E.attr("Shows", cam.get("shows_label")),
        E.attr("Operator", cam.get("operator")),
        E.attr("How it is shown", HOW.get(cam["show"])),
        E.attr("Position", f"{str(pos.get('how', '')).capitalize()}, to about {pos['within_km']:g} km"
               if pos.get("within_km") is not None else None),
    ]
    relations = []
    station = _station(ents, lat, lon)
    if station:
        relations.append({"relation": "nearest", "label": "Nearest weather station", "id": station["id"],
                          "kind": "weather_station", "name": station["name"], "lon": station["lon"],
                          "lat": station["lat"], "distance_m": round(station["km"] * 1000),
                          "detail": (f"reported {station['age_min']} minutes ago" if station.get("age_min") is not None
                                     and not station.get("stopped") else "No recent reports")})
    try:
        from chatbot.spotcast import places as P

        if P.inside(lat, lon):
            relations.append({"relation": "forecast", "label": "Spot forecast here", "id": P.fc_id(lat, lon),
                              "kind": "forecast", "name": f"The forecast at {cam['place']}", "lon": lon, "lat": lat})
    except Exception as e:  # noqa: BLE001
        log.info("webcam: no spot forecast link: %s", e)
    others = sorted(((km_between(lat, lon, o["lat"], o["lon"]), o) for o in wc.listed() if o["id"] != cam["id"]),
                    key=lambda t: t[0])
    for d, o in others[:3]:
        if d > 40:
            break
        relations.append({"relation": "nearby", "label": "Webcam nearby", "id": o["id"], "kind": "webcam",
                          "name": o["name"], "lon": o["lon"], "lat": o["lat"], "distance_m": round(d * 1000),
                          "detail": o["status_label"], "color": COLOR})
    src = SOURCE_OF.get(cam.get("source") or "", "webcam_inventory")
    name, url = SOURCE_NAMES[src]
    sources = [{"source": src, "name": name, "detail": cam.get("credit"), "url": cam.get("page_url") or url,
                "as_of": cam.get("taken_at")}]
    if src != "webcam_inventory":
        sources.append({"source": "webcam_inventory", "name": "The twin's webcam inventory",
                        "detail": "where each camera stands and looks, from its operator's pages and published distances",
                        "url": None})
    if height is not None:
        sources.append({"source": "terrain_tiles", "name": "Terrain tiles", "detail": "the ground's height under the camera",
                        "url": None})
    entity = E.new_entity(
        cam["id"], "webcam", cam["name"],
        subtitle=f"{cam.get('shows_label') or 'Webcam'} at {cam['place']}",
        geometry=E.point_geom(lon, lat), center=[lon, lat], state=state, readings=[], attributes=attributes,
        relations=relations, sources=sources, as_of=cam.get("taken_at"), has_series=False)
    entity["webcam"] = cam
    entity["_source_ids"] = [s["source"] for s in sources]
    entity["_for_model"] = {"webcam": {
        "shows": cam.get("show"), "taken": cam.get("age_words"), "status": cam["status"], "page": cam.get("page_url"),
        "note": "You can't see the picture: the page shows it. Say when it was taken; never describe it."}}
    return entity


def webcam_at(ents, entity: dict, at: datetime) -> dict:
    """At another moment of the clock: the same live camera, saying it is live."""
    from chatbot.moments import label

    e = dict(entity)
    # The header says it in a few words; the camera's section says when the live picture was taken.
    e["moment"] = {"at": at.isoformat(timespec="minutes"), "label": label(at), "known": True, "applies": False,
                   "note": "Webcams show now only."}
    if e.get("state"):
        e["state"] = {**e["state"], "as_of": None, "age_s": None}
    return e


E.register_kind(E.Kind("webcam", lambda i: i.lower().startswith("webcam-"), build_webcam, ttl_s=TTL_S), first=True)
E.register_at("webcam", webcam_at)


def search_items(ents) -> list[dict]:
    """The cameras for Ctrl K and the entity search ("webcam troodos")."""
    out = []
    for c in webcams_of(ents).listed():
        out.append(E.index_item(c["id"], "webcam", c["name"], "Webcams", f"Webcam at {c['place']}, {c['status_label'].lower()}",
                                c["lat"], c["lon"], ["webcam", "webcams", "camera", "cam", c["name"], c["place"],
                                                     c.get("title"), c.get("operator"), c.get("shows_label")]))
    return out


E.register_search(search_items, {"Webcams": 6})
