"""Chat tools for accommodation search, room details, and seasonal price trends."""

from __future__ import annotations

from chatbot.store import STATE_COLORS, point
from chatbot.tools.base import ToolContext, ToolError, ToolSet, obj

TOOLS = ToolSet()
tool = TOOLS.tool

TIER_LEGEND = {
    "budget": STATE_COLORS["budget"],
    "midrange": STATE_COLORS["midrange"],
    "upscale": STATE_COLORS["upscale"],
    "luxury": STATE_COLORS["luxury"],
    "directory": STATE_COLORS["directory"],
}


def _service(ctx: ToolContext):
    svc = getattr(ctx, "accommodation", None)
    if svc is None:
        raise ToolError("Accommodation search is not enabled on this server")
    return svc


@tool(
    "search_accommodation",
    "Search live hotels, apartments, hostels, guesthouses and villas across Booking.com, Airbnb, "
    "Agoda, Trip.com and direct hotel channels (powered by Trivago MCP, 1Stay MCP, optional "
    "Booking.com Partner MCP and Nicosia's OpenStreetMap/Overture directory). Defaults to Nicosia "
    "when location is omitted, and works for any destination worldwide ('Limassol', 'Athens', "
    "'Paris', 'near Eleftheria Square', 'my location'). If check_in/check_out are omitted, uses "
    "sample 2-night dates 7 days ahead and flags dates_assumed. Returns stay-... ids (click to "
    "inspect, or pass to plan_route/plan_transit in Nicosia), a map layer_ref, a chartable "
    "data_ref, and emits interactive stay cards in chat.",
    obj(
        {
            "location": {
                "type": "string",
                "description": "City, neighbourhood, landmark or 'my location'. Omit or pass 'Nicosia' for Nicosia.",
            },
            "lat": {"type": "number"},
            "lon": {"type": "number"},
            "check_in": {"type": "string", "description": "YYYY-MM-DD (optional; defaults to 7 days from today)."},
            "check_out": {"type": "string", "description": "YYYY-MM-DD (optional; defaults to 2 nights after check_in)."},
            "adults": {"type": "integer", "minimum": 1, "maximum": 16},
            "children": {"type": "integer", "minimum": 0, "maximum": 8},
            "rooms": {"type": "integer", "minimum": 1, "maximum": 6},
            "currency": {"type": "string", "description": "3-letter currency code, default EUR."},
            "provider": {
                "type": "string",
                "enum": ["all", "booking", "airbnb", "direct"],
                "description": "Filter by booking platform (default 'all').",
            },
            "property_type": {
                "type": "string",
                "enum": ["all", "hotel", "apartment", "hostel", "guest_house", "villa"],
            },
            "min_price": {"type": "integer", "minimum": 0},
            "max_price": {"type": "integer", "minimum": 1},
            "min_stars": {"type": "integer", "minimum": 1, "maximum": 5},
            "min_rating": {"type": "number", "minimum": 1, "maximum": 10},
            "amenities": {
                "type": "array",
                "items": {"type": "string"},
                "description": "Any of: wifi, pool, spa, gym, parking, ac, kitchen, breakfast, pet_friendly.",
            },
            "free_cancellation": {"type": "boolean"},
            "breakfast_included": {"type": "boolean"},
            "sort": {"type": "string", "enum": ["recommended", "price_asc", "price_desc", "rating", "distance"]},
            "limit": {"type": "integer", "minimum": 1, "maximum": 25},
        }
    ),
)
def h_search_accommodation(ctx: ToolContext, a: dict) -> dict:
    svc = _service(ctx)
    out = svc.search(
        location=a.get("location"),
        lat=a.get("lat"),
        lon=a.get("lon"),
        user_location=ctx.user_location,
        check_in=a.get("check_in"),
        check_out=a.get("check_out"),
        adults=int(a.get("adults") or 2),
        children=int(a.get("children") or 0),
        rooms=int(a.get("rooms") or 1),
        currency=a.get("currency") or "EUR",
        provider=a.get("provider") or "all",
        property_type=a.get("property_type") or "all",
        min_price=a.get("min_price"),
        max_price=a.get("max_price"),
        min_stars=a.get("min_stars"),
        min_rating=a.get("min_rating"),
        amenities=a.get("amenities"),
        free_cancellation=bool(a.get("free_cancellation")),
        breakfast_included=bool(a.get("breakfast_included")),
        sort=a.get("sort") or "recommended",
        limit=int(a.get("limit") or 15),
    )

    dest = out["destination"]
    stays = out["stays"]
    features: list[dict] = []
    rows: list[dict] = []
    tiers_seen: set[str] = set()
    used_sources: list[str] = []

    for s in stays:
        for src in s.get("sources") or []:
            if src not in used_sources:
                used_sources.append(src)
        tier = s.get("tier") or "directory"
        tiers_seen.add(tier)
        if s.get("lat") is not None and s.get("lon") is not None:
            price_line = (
                f"{s['currency']} {s['price_per_night']:g}/night ({s.get('best_advertiser') or 'deal'})"
                if s.get("price_per_night") is not None
                else "Local directory listing"
            )
            rating_line = (
                f"Rating {s['review_score']}/10 ({s['review_count']:,} reviews)"
                if s.get("review_score") is not None and s.get("review_count")
                else (f"Rating {s['review_score']}/10" if s.get("review_score") is not None else "")
            )
            props = {
                "id": s["id"],
                "label": s["name"],
                "kind": "stay",
                "state": tier,
                "color": TIER_LEGEND.get(tier, STATE_COLORS["place"]),
                "popup": "\n".join(x for x in (s["name"], price_line, rating_line, s.get("area")) if x),
            }
            if s.get("price_per_night") is not None:
                props["price_per_night"] = s["price_per_night"]
            if s.get("review_score") is not None:
                props["review_score"] = s["review_score"]
            features.append(point(s["lon"], s["lat"], props))

        rows.append({
            "id": s["id"],
            "name": s["name"],
            "price_per_night": s.get("price_per_night"),
            "price_total": s.get("price_total"),
            "currency": s.get("currency"),
            "stars": s.get("stars"),
            "review_score": s.get("review_score"),
            "review_count": s.get("review_count"),
            "best_advertiser": s.get("best_advertiser"),
            "distance_m": s.get("distance_m"),
            "area": s.get("area"),
            "property_type": s.get("property_type"),
        })

    sources = used_sources or ["trivago_mcp"]
    title = f"Stays in {dest['name']}"
    res: dict = {
        "destination": dest["name"],
        "in_nicosia": dest["in_nicosia"],
        "check_in": out["check_in"],
        "check_out": out["check_out"],
        "nights": out["nights"],
        "dates_assumed": out["dates_assumed"],
        "currency": out["currency"],
        "total_matched": out["total_matched"],
        "providers_used": out["providers_used"],
        "provider_notes": out["provider_notes"],
        "stays": [
            {
                "id": s["id"],
                "name": s["name"],
                "property_type": s.get("property_type"),
                "stars": s.get("stars"),
                "review_score": s.get("review_score"),
                "review_count": s.get("review_count"),
                "price_per_night": s.get("price_per_night"),
                "price_total": s.get("price_total"),
                "currency": s.get("currency"),
                "best_advertiser": s.get("best_advertiser"),
                "deal_url": s.get("deal_url"),
                "badges": s.get("badges"),
                "deals": [{"advertiser": d["advertiser"], "price_per_night": d["price_per_night"],
                           "price_total": d["price_total"], "url": d.get("url"), "badges": d.get("badges", [])}
                          for d in (s.get("deals") or [])[:5]],
                "amenities": s.get("amenities"),
                "distance_m": s.get("distance_m"),
                "area": s.get("area"),
                "address": s.get("address"),
                "phone": s.get("phone"),
                "website": s.get("website"),
                "lat": s.get("lat"),
                "lon": s.get("lon"),
            }
            for s in stays
        ],
    }

    if features:
        res["layer_ref"] = ctx.store.add_layer(
            "accommodation",
            features,
            geometry="point",
            title=title,
            legend={k: TIER_LEGEND[k] for k in ("budget", "midrange", "upscale", "luxury", "directory") if k in tiers_seen},
            value_fields=["price_per_night", "review_score"],
            sources=sources,
        )
    if rows:
        res["data_ref"] = ctx.store.add_dataset(
            "accommodation",
            rows,
            title=title,
            link={"key": "id"},
            sources=sources,
        )
    if stays:
        ctx.emit({
            "type": "ui",
            "action": "accommodation_results",
            "destination": dest["name"],
            "in_nicosia": dest["in_nicosia"],
            "check_in": out["check_in"],
            "check_out": out["check_out"],
            "nights": out["nights"],
            "dates_assumed": out["dates_assumed"],
            "adults": out["adults"],
            "rooms": out["rooms"],
            "currency": out["currency"],
            "providers_used": out["providers_used"],
            "stays": [
                {
                    "id": s["id"],
                    "name": s["name"],
                    "property_type": s.get("property_type"),
                    "stars": s.get("stars"),
                    "review_score": s.get("review_score"),
                    "review_count": s.get("review_count"),
                    "price_per_night": s.get("price_per_night"),
                    "price_total": s.get("price_total"),
                    "currency": s.get("currency"),
                    "best_advertiser": s.get("best_advertiser"),
                    "deal_url": s.get("deal_url"),
                    "badges": s.get("badges") or [],
                    "deals": [
                        {
                            "advertiser": d["advertiser"],
                            "price_per_night": d.get("price_per_night"),
                            "price_total": d.get("price_total"),
                            "url": d.get("url"),
                        }
                        for d in (s.get("deals") or [])[:4]
                    ],
                    "amenities": (s.get("amenities") or [])[:5],
                    "image_url": s.get("image_url"),
                    "area": s.get("area"),
                    "distance_m": s.get("distance_m"),
                    "lat": s.get("lat"),
                    "lon": s.get("lon"),
                }
                for s in stays[:15]
            ],
        })
    res["_summary"] = f"{len(stays)} stays in {dest['name']}"
    return res


@tool(
    "get_accommodation_details",
    "Get full room options, bed types, cancellation policies, check-in/out times, and competing "
    "booking deals for a stay (by its stay-... id or name from search_accommodation).",
    obj(
        {
            "stay": {"type": "string", "description": "Stay id (stay-...) or property name."},
            "check_in": {"type": "string", "description": "Optional YYYY-MM-DD."},
            "check_out": {"type": "string", "description": "Optional YYYY-MM-DD."},
            "adults": {"type": "integer", "minimum": 1, "maximum": 10},
        },
        ["stay"],
    ),
)
def h_get_accommodation_details(ctx: ToolContext, a: dict) -> dict:
    svc = _service(ctx)
    out = svc.details(
        a["stay"],
        check_in=a.get("check_in"),
        check_out=a.get("check_out"),
        adults=int(a.get("adults") or 2),
    )
    s = out["stay"]
    res: dict = {
        "id": s["id"],
        "name": s["name"],
        "check_in": out["check_in"],
        "check_out": out["check_out"],
        "stars": s.get("stars"),
        "review_score": s.get("review_score"),
        "review_count": s.get("review_count"),
        "address": s.get("address"),
        "area": s.get("area"),
        "phone": s.get("phone"),
        "website": s.get("website"),
        "amenities": s.get("amenities"),
        "deals": s.get("deals"),
        "room_details": out["room_details"],
        "in_nicosia": bool(s.get("in_nicosia")),
        "lat": s.get("lat"),
        "lon": s.get("lon"),
        "_summary": s["name"],
    }
    if s.get("lat") is not None and s.get("lon") is not None:
        tier = s.get("tier") or "directory"
        res["layer_ref"] = ctx.store.add_layer(
            "stay",
            [point(s["lon"], s["lat"], {
                "id": s["id"],
                "label": s["name"],
                "kind": "stay",
                "state": tier,
                "color": TIER_LEGEND.get(tier, STATE_COLORS["place"]),
                "popup": s["name"],
            })],
            geometry="point",
            title=s["name"],
            legend={tier: TIER_LEGEND.get(tier, STATE_COLORS["place"])},
            sources=s.get("sources") or ["trivago_mcp"],
        )
    return res


@tool(
    "get_accommodation_price_trends",
    "Get monthly average, minimum and maximum hotel nightly prices for a destination (defaults "
    "to Nicosia) to answer when it is cheapest or most expensive to visit. Returns a chartable "
    "data_ref.",
    obj(
        {
            "destination": {"type": "string", "description": "City or destination name (default 'Nicosia')."},
            "start_month": {"type": "string", "description": "Optional YYYY-MM."},
            "end_month": {"type": "string", "description": "Optional YYYY-MM."},
            "currency": {"type": "string", "description": "3-letter currency code, default EUR."},
            "stars": {"type": "integer", "minimum": 1, "maximum": 5},
        }
    ),
)
def h_get_accommodation_price_trends(ctx: ToolContext, a: dict) -> dict:
    svc = _service(ctx)
    out = svc.price_trends(
        destination=a.get("destination"),
        start_month=a.get("start_month"),
        end_month=a.get("end_month"),
        currency=a.get("currency") or "EUR",
        stars=a.get("stars"),
    )
    rows = out["rows"]
    data_ref = ctx.store.add_dataset(
        "accommodation_trends",
        rows,
        title=f"Hotel prices in {out['destination']}",
        sources=["trivago_mcp"],
    ) if rows else None
    res = {
        "destination": out["destination"],
        "currency": out["currency"],
        "rows": rows,
        "_summary": f"{len(rows)} monthly price points for {out['destination']}",
    }
    if data_ref:
        res["data_ref"] = data_ref
    return res
