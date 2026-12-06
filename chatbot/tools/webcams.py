"""Webcams around Cyprus in the chat (chatbot/webcams, docs/webcams.md).

`find_webcams` finds cameras by a place anywhere on the island, near a point, or by what they
show, puts them on the map and their pictures (or the operator's own player) under the answer as
a card, and returns compact JSON with a layer_ref and a data_ref. The model never sees a
picture: it says where the cameras are and when each picture was taken, and never describes one.
"""

from __future__ import annotations

from chatbot import gazetteer
from chatbot.tools.base import ME, ToolContext, ToolError, ToolSet, my_location, obj, resolve_place
from chatbot.tools.maps import h_show_on_map
from chatbot.geo import norm
from chatbot.webcams.model import SHOWS, cone

TOOLS = ToolSet()
tool = TOOLS.tool

COLOR = "#6fd3c1"
DEFAULT_KM = 25.0
DEFAULT_LIMIT = 6
SHOW_WORDS = {"image": "a picture in the twin", "player": "plays in Windy's own player under the answer",
              "link": "a link to the operator's own page"}


def _webcams(ctx: ToolContext):
    wc = getattr(ctx, "webcams", None)
    if wc is None:
        from chatbot import webcams

        wc = webcams.shared()
    return wc


def _where(ctx: ToolContext, place: str | None, lat: float | None, lon: float | None) -> dict | None:
    """A place anywhere on the island (towns, villages, peaks, beaches), the user's location, a
    point, or None for the whole island."""
    if lat is not None and lon is not None:
        return {"name": f"{lat:.4f}, {lon:.4f}", "lat": lat, "lon": lon}
    if not place:
        return None
    if norm(place) in ME:
        return my_location(ctx)
    if norm(place) in ("cyprus", "the island", "κυπρος", "κύπρος"):
        return None
    hit = gazetteer.named(place)
    if hit is None:
        from chatbot.spotcast import places as P

        found = P.search(place, 1)
        hit = found[0] if found else None
    if hit is not None:
        return {"name": hit["name"], "lat": hit["lat"], "lon": hit["lon"]}
    try:
        return resolve_place(ctx, place)
    except ToolError:
        raise ToolError(f"could not find {place!r} in Cyprus; try a town, village, peak or beach") from None


@tool("find_webcams",
      "Live webcams around Cyprus (Windy.com's network and the ski cameras on Troodos), for what it "
      "looks like somewhere now: 'what does it look like at Troodos', 'show me the snow on Troodos', "
      "'is the sea rough at Limassol', 'webcams near Ayia Napa'. Whether it is snowing is get_snow's "
      "to answer; this lets the user look. Give a place anywhere on the island "
      "(or 'my location'), or lat and lon, and optionally what they should show. It puts the cameras "
      "on the map and their pictures, or the operator's own player, under your answer by itself: "
      "never call show_on_map for it. You can't see the pictures: say where the cameras are, which "
      "way they look and when each picture was taken (taken), never what a picture shows. Returns a "
      "layer_ref and a data_ref (id, name, place, distance_km, elevation_m, shows, status, taken).",
      obj({
          "place": {"type": "string", "description": "A town, village, peak, beach or marina of Cyprus, or "
                                                     "'my location'. Leave out (and lat and lon) for the whole island."},
          "lat": {"type": "number"},
          "lon": {"type": "number"},
          "km": {"type": "number", "minimum": 1, "maximum": 120,
                 "description": "How far around the place (default 25 km)."},
          "shows": {"type": "string", "enum": list(SHOWS),
                    "description": "Only cameras of mountains, the coast, towns or ski slopes."},
          "limit": {"type": "integer", "minimum": 1, "maximum": 12,
                    "description": "How many to put under the answer (default 6), nearest first."},
      }))
def h_find_webcams(ctx: ToolContext, a: dict) -> dict:
    wc = _webcams(ctx)
    where = _where(ctx, a.get("place"), a.get("lat"), a.get("lon"))
    km = float(a.get("km") or DEFAULT_KM)
    limit = int(a.get("limit") or DEFAULT_LIMIT)
    shows = a.get("shows")
    note = None
    if where is None:
        cams = wc.all()
        title = "Webcams around Cyprus"
    else:
        cams = wc.near(where["lat"], where["lon"], km)
        if shows:
            cams = [c for c in cams if c["shows"] == shows]
        if not cams:  # none that close: the nearest anywhere, said so
            cams = wc.near(where["lat"], where["lon"], 400)
            if shows:
                cams = [c for c in cams if c["shows"] == shows]
            cams = cams[:3]
            if cams:
                note = (f"No webcam within {km:g} km of {where['name']}; these are the nearest. Say so.")
        title = f"Webcams near {where['name']}"
    if where is None and shows:
        cams = [c for c in cams if c["shows"] == shows]
    if not cams:
        raise ToolError("no webcam around Cyprus shows that; try without 'shows' or another place")
    if where is None:
        cams.sort(key=lambda c: (c["place"], c["name"]))
    shown = cams[:limit]
    features, rows = [], []
    for c in cams:
        taken = c["age_words"] if c["show"] == "image" else None
        dist = c.get("distance_km")
        features.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [c["lon"], c["lat"]]},
                         "properties": {"id": c["id"], "label": c["name"], "name": c["name"], "color": COLOR,
                                        "state": c["status"], "entity_kind": "webcam", "heading_deg": c["heading_deg"],
                                        "show": c["show"], "shows": c["shows"], "status": c["status"],
                                        "popup": f"{c['name']}\n{c['status_label']}"}})
        rows.append({"id": c["id"], "name": c["name"], "place": c["place"], "distance_km": dist,
                     "elevation_m": c["elevation_m"], "shows": c["shows"], "status": c["status"], "taken": taken,
                     "operator": c["operator"]})
    # Where a camera's heading is known, its view as a cone (no id: it opens nothing of its own).
    cones = [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [cone(c["lat"], c["lon"], c["heading_deg"])]},
              "properties": {"part": "cone", "color": COLOR}} for c in cams if c["heading_deg"] is not None]
    ref = ctx.store.add_layer("webcams", cones + features, geometry="point", title=title, legend={"Webcam": COLOR},
                              value_fields=["elevation_m"], count=len(cams))
    ctx.store.layers[ref]["meta"]["webcams"] = {"ids": [c["id"] for c in cams]}
    data = ctx.store.add_dataset("webcams", rows, title=title, link={"key": "id"})
    h_show_on_map(ctx, {"layer_ref": ref, "style": "points", "fit": True, "labels": len(cams) <= 20})
    credit = wc.credit(cams)
    ctx.emit({"type": "ui", "action": "webcams", "title": title, "around": where, "km": km if where else None,
              "ids": [c["id"] for c in shown], "cameras": shown, "more": max(0, len(cams) - len(shown)),
              "credit": credit, "provider": wc.mode, "layer_ref": ref})
    out = {
        "around": where["name"] if where else "Cyprus", "count": len(cams),
        "under_your_answer": [{"id": c["id"], "name": c["name"], "place": c["place"], "km": c.get("distance_km"),
                               "elevation_m": c["elevation_m"], "looks": c["looking"], "shows": c["shows"],
                               "status": c["status"], "how": SHOW_WORDS[c["show"]],
                               "taken": c["age_words"] if c["show"] == "image" else None} for c in shown],
        "layer_ref": ref, "data_ref": data, "credit": credit,
        "pictures": ("The pictures are live, under your answer: say when each was taken (taken), never what it shows."
                     if any(c["show"] == "image" for c in shown) else
                     "There are no pictures in the twin without a Windy key: the cameras play in Windy's own "
                     "player under your answer. Don't say how fresh they are; say they open there."),
        "_summary": f"{len(cams)} webcam{'' if len(cams) == 1 else 's'}" + (f" near {where['name']}" if where else " around Cyprus"),
    }
    if len(cams) > len(shown):
        out["more_on_the_map"] = len(cams) - len(shown)
    if note:
        out["note"] = note
    return out
