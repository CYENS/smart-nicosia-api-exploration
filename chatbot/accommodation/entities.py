"""Entity definition for `stay` (accommodation listings cached from search_accommodation).

Ids look like `stay-<10 hex chars>` (e.g. `stay-a1b2c3d4e5`). Registers with
`chatbot/entities.py` for inspector lookup, Nicosia relations (nearest bus stop, DLS
building, nearby city sensors), and Ctrl K search.
"""

from __future__ import annotations

import re

from chatbot import entities as E
from chatbot.store import STATE_COLORS

STAY_ID = re.compile(r"^stay-[0-9a-f]{10}$", re.IGNORECASE)

E.KIND_LABELS.update({"stay": "Accommodation"})

TIER_LABELS = {
    "budget": "Budget",
    "midrange": "Mid-range",
    "upscale": "Upscale",
    "luxury": "Luxury",
    "directory": "Local directory",
}


def _service(ents):
    return getattr(ents, "accommodation", None)


def build_stay(ents, eid: str, near, at=None) -> dict | None:
    svc = _service(ents)
    if svc is None or not STAY_ID.match(eid.strip()):
        return None
    s = svc.get_stay(eid)
    if s is None:
        return None

    lat, lon = s.get("lat"), s.get("lon")
    center = [lon, lat] if lat is not None and lon is not None else None
    geometry = E.point_geom(lon, lat)
    tier = s.get("tier") or "directory"
    nightly = s.get("price_per_night")
    cur = s.get("currency") or "EUR"

    state_label = f"{cur} {nightly:g}/night" if nightly is not None else TIER_LABELS.get(tier, "Stay")
    state = E.state_block("stay", tier, reason=s.get("best_advertiser") or None)
    if state:
        state["label"] = state_label
        state["color"] = STATE_COLORS.get(tier, STATE_COLORS["place"])
        state["tone"] = "live" if nightly is not None else "muted"

    readings: list[dict] = []
    if nightly is not None:
        readings.append({"key": "price_per_night", "label": "Nightly rate", "value": round(nightly, 2), "unit": cur})
    if s.get("review_score") is not None:
        readings.append({"key": "review_score", "label": "Guest rating", "value": s["review_score"], "unit": "/ 10"})

    stars_text = f"{s['stars']}-star" if s.get("stars") else None
    stay_dates = f"{s['check_in']} to {s['check_out']} ({s.get('nights', 2)} nights)" if s.get("check_in") and s.get("check_out") else None
    attributes = [
        E.attr("Area", s.get("area")),
        E.attr("Address", s.get("address")),
        E.attr("Property type", (s.get("property_type") or "").replace("_", " ").capitalize() or None),
        E.attr("Class", stars_text),
        E.attr("Dates", stay_dates),
        E.attr("Best deal via", s.get("best_advertiser")),
        E.attr("Phone", s.get("phone")),
        E.attr("Website", s.get("website") or s.get("deal_url")),
        E.attr("Amenities", ", ".join(s.get("amenities") or []) or None),
    ]

    relations: list[dict] = []
    if s.get("in_nicosia") and lat is not None and lon is not None:
        place_id = (s.get("provider_refs") or {}).get("place_id")
        if place_id:
            relations.append({
                "relation": "place",
                "label": "Map listing",
                "id": place_id,
                "kind": "overture_place" if place_id.startswith("ov-") else "place",
                "name": s["name"],
            })
        relations += E.nearest_stop(ents, lat, lon)
        b = ents.building_at(lat, lon)
        if b:
            relations.append({
                "relation": "building",
                "label": "In the DLS building",
                "id": f"B{b['id']}",
                "kind": "building_3d",
                "name": b["properties"].get("t") or "Building",
                "detail": f"{b['properties']['h']} m",
            })
        relations += ents.nearest_devices(lat, lon, max_m=400)

    source_names = {
        "trivago_mcp": ("Trivago MCP", "Aggregated Booking.com, Airbnb, Agoda and hotel deals", "https://mcp.trivago.com/mcp"),
        "stayker_mcp": ("1Stay Direct Hotel MCP", "Direct hotel rates and room availability", "https://mcp.stayker.com/mcp"),
        "booking_mcp": ("Booking.com Partner MCP", "Official Booking.com Demand API", "https://demandapi-mcp.booking.com/v1/sp/mcp/"),
        "openstreetmap": ("OpenStreetMap", "Local map listing", "https://www.openstreetmap.org/copyright"),
        "overture": ("Overture Maps", "Local business listing", "https://docs.overturemaps.org/attribution/"),
    }
    sources = [
        {"source": sid, "name": source_names[sid][0], "detail": source_names[sid][1], "url": source_names[sid][2]}
        for sid in (s.get("sources") or [])
        if sid in source_names
    ]

    subtitle = " · ".join(x for x in (stars_text, s.get("area"), s.get("best_advertiser")) if x)
    return E.new_entity(
        s["id"],
        "stay",
        s["name"],
        subtitle=subtitle or "Accommodation",
        geometry=geometry,
        center=center,
        state=state,
        readings=readings,
        attributes=attributes,
        relations=relations,
        sources=sources,
        accommodation={
            "id": s["id"],
            "name": s["name"],
            "property_type": s.get("property_type"),
            "stars": s.get("stars"),
            "review_score": s.get("review_score"),
            "review_count": s.get("review_count"),
            "area": s.get("area"),
            "address": s.get("address"),
            "image_url": s.get("image_url"),
            "photos": s.get("photos") or ([] if not s.get("image_url") else [s["image_url"]]),
            "price_per_night": nightly,
            "price_total": s.get("price_total"),
            "currency": cur,
            "best_advertiser": s.get("best_advertiser"),
            "deal_url": s.get("deal_url"),
            "badges": s.get("badges") or [],
            "deals": s.get("deals") or [],
            "amenities": s.get("amenities") or [],
            "check_in": s.get("check_in"),
            "check_out": s.get("check_out"),
            "nights": s.get("nights"),
            "in_nicosia": bool(s.get("in_nicosia")),
            "room_details": s.get("room_details"),
            "sources": s.get("sources") or [],
        },
        _for_model={
            "price_per_night": nightly,
            "price_total": s.get("price_total"),
            "currency": cur,
            "best_advertiser": s.get("best_advertiser"),
            "deals_count": len(s.get("deals") or []),
            "in_nicosia": bool(s.get("in_nicosia")),
        },
    )


def search_stays(ents) -> list[dict]:
    svc = _service(ents)
    if svc is None:
        return []
    out: list[dict] = []
    for s in svc.recent_stays(limit=25):
        detail_parts = [
            f"{s['currency']} {s['price_per_night']:g}/night" if s.get("price_per_night") is not None else None,
            s.get("best_advertiser"),
            s.get("area"),
        ]
        out.append(
            E.index_item(
                s["id"],
                "stay",
                s["name"],
                "Stays",
                " · ".join(x for x in detail_parts if x) or "Accommodation",
                s.get("lat"),
                s.get("lon"),
                [s["id"], s["name"], s.get("area"), s.get("best_advertiser"), "hotel", "stay", "accommodation"],
                state=s.get("tier") or "directory",
            )
        )
    return out


E.register_kind(E.Kind("stay", lambda i: bool(STAY_ID.match(i)), build_stay, ttl_s=120), first=True)
E.register_search(search_stays, {"Stays": 6})
