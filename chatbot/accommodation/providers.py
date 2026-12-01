"""Accommodation providers behind a unified normalized Stay schema.

Providers:
- TrivagoMcpProvider: public zero-auth Streamable HTTP MCP aggregating Booking.com, Airbnb,
  Agoda, Trip.com, Marriott, Accor, Hotels.com, and direct hotel sites.
- StaykerMcpProvider: public zero-auth Streamable HTTP (SSE) 1Stay MCP with direct hotel rates
  and room-level details/cancellation policies (read-only: never exposes booking tools).
- BookingMcpProvider: optional official Booking.com Demand API MCP (when affiliate credentials
  are configured in .env).
- AirbnbStdioMcpProvider: optional local stdio Airbnb MCP (when AIRBNB_MCP_ENABLED=1).
- LocalNicosiaProvider: local OpenStreetMap + Overture lodging index for Nicosia enrichment and
  resilient offline fallback.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import shlex
import urllib.parse
from typing import Any

from chatbot.accommodation.mcp_client import HttpMcpClient, McpError, StdioMcpClient
from chatbot.geo import Places, haversine_m, in_bbox, loose, norm
from chatbot.settings import Settings

log = logging.getLogger(__name__)

DASHES_RE = re.compile(r"\s*[—–]\s*|--+")
PRICE_RE = re.compile(r"([0-9][0-9.,]*)")
KEEP_DEAL_ATTRS = {
    "freeCancellation": "Free cancellation",
    "breakfastIncluded": "Breakfast included",
    "halfBoard": "Half board",
    "fullBoard": "Full board",
    "allInclusive": "All inclusive",
    "payAtProperty": "Pay at property",
    "payInInstalments": "Pay in instalments",
}


def sanitize_text(text: object, limit: int = 300) -> str:
    if text is None:
        return ""
    s = re.sub(r"[\x00-\x1f\x7f<>]+", " ", str(text))
    s = re.sub(r"\s+", " ", s).strip()
    s = DASHES_RE.sub(", ", s)
    return re.sub(r"\s+,", ",", s).strip(" ,")[:limit]


def clean_url(url: object) -> str | None:
    if not isinstance(url, str):
        return None
    s = url.strip()
    if not s:
        return None
    parts = urllib.parse.urlsplit(s)
    if parts.scheme in ("http", "https") and parts.netloc and " " not in s:
        return s[:1000]
    return None


def parse_price(raw: object) -> float | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return float(raw) if raw >= 0 else None
    if not isinstance(raw, str):
        return None
    m = PRICE_RE.search(raw.replace(",", ""))
    if not m:
        return None
    try:
        return float(m.group(1))
    except ValueError:
        return None


def make_stay_id(key: str) -> str:
    return "stay-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]


def price_tier(nightly: float | None) -> str:
    if nightly is None:
        return "directory"
    if nightly < 95:
        return "budget"
    if nightly < 160:
        return "midrange"
    if nightly < 240:
        return "upscale"
    return "luxury"


def infer_property_type(name: str, amenities: list[str] | None = None, deals: list[dict[str, Any]] | None = None) -> str:
    low = norm(name)
    if any(w in low for w in ("hostel", "dorm", "backpack")):
        return "hostel"
    if any(w in low for w in ("villa", "chalet")):
        return "villa"
    if any(w in low for w in ("apartment", "suite", "suites", "residence", "studios", "studio", "flat", "loft")):
        return "apartment"
    if any(w in low for w in ("guest house", "guesthouse", "b&b", "bed and breakfast", "konak")):
        return "guest_house"
    if deals and all(norm(d.get("advertiser")) == "airbnb" for d in deals):
        return "apartment"
    return "hotel"


def _extract_trivago_json(result: dict[str, Any]) -> dict[str, Any]:
    """Parse Trivago MCP text output, discarding any embedded system_message instructions."""
    texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
    if not texts:
        raise McpError("Trivago MCP returned empty content")
    for raw in texts:
        brace = raw.find("{")
        if brace < 0:
            continue
        try:
            blob = json.loads(raw[brace:])
        except ValueError:
            continue
        if isinstance(blob, dict):
            blob.pop("system_message", None)
            return blob
    raise McpError("Trivago MCP returned malformed JSON")


class TrivagoMcpProvider:
    id = "trivago_mcp"
    label = "Trivago MCP"

    def __init__(self, settings: Settings, client: HttpMcpClient | None = None) -> None:
        self.s = settings
        self.client = client or HttpMcpClient(
            settings.accommodation_trivago_url,
            user_agent=settings.user_agent,
            timeout=20.0,
            throttle_s=0.35,
        )

    @property
    def enabled(self) -> bool:
        return bool(self.s.accommodation and self.s.accommodation_trivago_url)

    def health(self) -> dict[str, Any]:
        return self.client.health()

    def search(
        self,
        *,
        query: str | None,
        lat: float,
        lon: float,
        check_in: str,
        check_out: str,
        nights: int,
        adults: int = 2,
        children: int = 0,
        rooms: int = 1,
        currency: str = "EUR",
        country: str | None = None,
        min_price: int | None = None,
        max_price: int | None = None,
        min_stars: int | None = None,
        min_rating: float | None = None,
        amenities: list[str] | None = None,
        free_cancellation: bool = False,
        breakfast_included: bool = False,
    ) -> list[dict[str, Any]]:
        args: dict[str, Any] = {
            "arrival": check_in,
            "departure": check_out,
            "adults": adults,
            "rooms": min(max(rooms, 1), adults, 6),
            "currency": currency.upper(),
            "country": (country or "CY").upper(),
            "language": "EN_GB",
        }
        if children > 0:
            args["children"] = children
            args["children_ages"] = "-".join(["8"] * children)

        filters: dict[str, bool] = {}
        if free_cancellation:
            filters["freeCancellation"] = True
        if breakfast_included:
            filters["breakfastIncluded"] = True
        for am in amenities or ():
            key = norm(am).replace(" ", "")
            mapping = {
                "wifi": "freeWiFi", "freewifi": "freeWiFi",
                "pool": "pool", "spa": "spa", "gym": "gym",
                "parking": "parking", "ac": "airConditioning",
                "airconditioning": "airConditioning", "kitchen": "kitchen",
                "petfriendly": "petFriendly", "pets": "petFriendly",
                "breakfast": "breakfastIncluded",
            }
            if key in mapping:
                filters[mapping[key]] = True
        if filters:
            args["filters"] = filters

        if min_price is not None or max_price is not None:
            pr: dict[str, Any] = {"budgetType": "PRICE_PER_NIGHT"}
            if min_price is not None:
                pr["minPrice"] = int(min_price)
            if max_price is not None:
                pr["maxPrice"] = int(max_price)
            args["price_range"] = pr

        if min_stars is not None:
            hr = {f"{s}star": True for s in range(max(1, int(min_stars)), 6)}
            if hr:
                args["hotel_rating"] = hr

        if min_rating is not None:
            rr = {}
            if min_rating >= 8.5:
                rr["rating85"] = True
            elif min_rating >= 8.0:
                rr["rating80"] = True
            elif min_rating >= 7.5:
                rr["rating75"] = True
            elif min_rating >= 7.0:
                rr["rating70"] = True
            if rr:
                args["review_rating"] = rr

        if query and not lat and not lon:
            tool_name = "trivago-accommodation-search"
            args["query"] = query
        else:
            tool_name = "trivago-accommodation-radius-search"
            args["latitude"] = lat
            args["longitude"] = lon

        raw = self.client.call_tool(tool_name, args)
        blob = _extract_trivago_json(raw)
        output = blob.get("output")
        items = json.loads(output) if isinstance(output, str) else (output or [])
        stays: list[dict[str, Any]] = []
        for it in items:
            if not isinstance(it, dict):
                continue
            name = sanitize_text(it.get("accommodation_name"), 140)
            if not name:
                continue
            slat = it.get("latitude")
            slon = it.get("longitude")
            slat_f = float(slat) if isinstance(slat, (int, float)) else None
            slon_f = float(slon) if isinstance(slon, (int, float)) else None

            deals: list[dict[str, Any]] = []
            for d in it.get("deals") or []:
                if not isinstance(d, dict):
                    continue
                adv = sanitize_text(d.get("advertiser"), 60) or "Partner"
                ppn = parse_price(d.get("price_per_night"))
                pps = parse_price(d.get("price_per_stay"))
                if ppn is None and pps is not None and nights > 0:
                    ppn = round(pps / nights, 2)
                if pps is None and ppn is not None and nights > 0:
                    pps = round(ppn * nights, 2)
                badges = [
                    KEEP_DEAL_ATTRS[attr["id"]]
                    for attr in (d.get("price_attributes") or [])
                    if isinstance(attr, dict) and attr.get("id") in KEEP_DEAL_ATTRS
                ][:3]
                deals.append({
                    "advertiser": adv,
                    "price_per_night": ppn,
                    "price_total": pps,
                    "currency": str(d.get("currency") or currency).upper(),
                    "url": clean_url(d.get("deal_url")),
                    "badges": badges,
                    "source": self.id,
                })

            best_deal = min(
                deals,
                key=lambda d: d["price_per_night"] if d["price_per_night"] is not None else 1e12,
                default=None,
            )
            nightly = best_deal["price_per_night"] if best_deal else None
            total = best_deal["price_total"] if best_deal else None

            stars_raw = it.get("hotel_rating")
            stars = int(stars_raw) if isinstance(stars_raw, (int, float)) and stars_raw > 0 else None
            rev_score = parse_price(it.get("review_rating"))
            rev_count_raw = str(it.get("review_count") or "").replace(",", "").strip()
            rev_count = int(rev_count_raw) if rev_count_raw.isdigit() else None
            ams = [sanitize_text(x, 40) for x in str(it.get("top_amenities") or "").split(",") if sanitize_text(x, 40)]

            tid = str(it.get("accommodation_id") or "")
            key = f"trivago:{tid}" if tid else f"{norm(name)}|{round(slat_f or lat, 3)},{round(slon_f or lon, 3)}"
            stays.append({
                "id": make_stay_id(key),
                "name": name,
                "property_type": infer_property_type(name, ams, deals),
                "stars": stars,
                "review_score": rev_score,
                "review_count": rev_count,
                "lat": round(slat_f, 6) if slat_f is not None else None,
                "lon": round(slon_f, 6) if slon_f is not None else None,
                "in_nicosia": in_bbox(slat_f, slon_f) if slat_f is not None and slon_f is not None else in_bbox(lat, lon),
                "distance_m": round(haversine_m(lat, lon, slat_f, slon_f)) if slat_f is not None and slon_f is not None else None,
                "area": sanitize_text(it.get("country_city"), 80) or None,
                "address": sanitize_text(it.get("distance"), 120) or None,
                "amenities": ams[:10],
                "image_url": clean_url(it.get("main_image")),
                "price_per_night": nightly,
                "price_total": total,
                "currency": (best_deal["currency"] if best_deal else currency.upper()),
                "best_advertiser": best_deal["advertiser"] if best_deal else None,
                "deal_url": best_deal["url"] if best_deal else None,
                "badges": best_deal["badges"] if best_deal else [],
                "deals": deals,
                "tier": price_tier(nightly),
                "check_in": check_in,
                "check_out": check_out,
                "nights": nights,
                "sources": [self.id],
                "provider_refs": {"trivago_id": tid} if tid else {},
            })
        return stays

    def price_trends(
        self,
        *,
        query: str,
        start_month: str | None = None,
        end_month: str | None = None,
        currency: str = "EUR",
        country: str = "CY",
        stars: int | None = None,
    ) -> dict[str, Any]:
        args: dict[str, Any] = {
            "query": query,
            "currency": currency.upper(),
            "country": country.upper(),
            "language": "EN_GB",
        }
        if start_month:
            args["start_month"] = start_month
        if end_month:
            args["end_month"] = end_month
        if stars is not None and 1 <= int(stars) <= 5:
            args["hotel_rating"] = {f"{int(stars)}star": True}

        raw = self.client.call_tool("trivago-destination-price-trends", args)
        blob = _extract_trivago_json(raw)
        dests = blob.get("destinations") or []
        rows: list[dict[str, Any]] = []
        dest_name = query
        for d in dests[:1]:
            if not isinstance(d, dict):
                continue
            dest_name = sanitize_text(d.get("name"), 80) or query
            for mp in d.get("monthly_prices") or []:
                if not isinstance(mp, dict):
                    continue
                month = str(mp.get("month") or "")
                for sr in mp.get("star_rating_prices") or []:
                    if not isinstance(sr, dict):
                        continue
                    avg_p = parse_price(sr.get("average_price"))
                    min_p = parse_price(sr.get("minimum_price"))
                    max_p = parse_price(sr.get("maximum_price"))
                    if avg_p is None and min_p is None and max_p is None:
                        continue
                    rows.append({
                        "month": month,
                        "star_rating": int(sr["star_rating"]) if sr.get("star_rating") else None,
                        "avg_price": avg_p,
                        "min_price": min_p,
                        "max_price": max_p,
                        "currency": str(blob.get("currency") or currency).upper(),
                    })
        return {
            "destination": dest_name,
            "currency": str(blob.get("currency") or currency).upper(),
            "rows": rows,
        }


class StaykerMcpProvider:
    """1Stay MCP provider (read-only: search_hotels and get_hotel_details)."""

    id = "stayker_mcp"
    label = "1Stay Direct Hotel MCP"

    def __init__(self, settings: Settings, client: HttpMcpClient | None = None) -> None:
        self.s = settings
        self.client = client or HttpMcpClient(
            settings.accommodation_stayker_url,
            user_agent=settings.user_agent,
            timeout=20.0,
            throttle_s=0.35,
        )

    @property
    def enabled(self) -> bool:
        return bool(self.s.accommodation and self.s.accommodation_stayker_url)

    def health(self) -> dict[str, Any]:
        return self.client.health()

    @staticmethod
    def _extract_payload(result: dict[str, Any]) -> dict[str, Any]:
        sc = result.get("structuredContent")
        if isinstance(sc, dict):
            return sc
        texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
        raw = "\n".join(texts).strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}

    def search(
        self,
        *,
        location: str,
        lat: float,
        lon: float,
        check_in: str,
        check_out: str,
        nights: int,
        adults: int = 2,
        rooms: int = 1,
        currency: str = "EUR",
    ) -> list[dict[str, Any]]:
        # 1Stay supports one room per search.
        if rooms > 1:
            return []
        args: dict[str, Any] = {
            "location": location,
            "latitude": lat,
            "longitude": lon,
            "check_in": check_in,
            "check_out": check_out,
            "guests_per_room": min(max(adults, 1), 10),
            "rooms": 1,
            "currency": currency.upper(),
            "max_results": 6,
        }
        raw = self.client.call_tool("search_hotels", args)
        data = self._extract_payload(raw)
        stays: list[dict[str, Any]] = []
        for it in data.get("results") or []:
            if not isinstance(it, dict):
                continue
            hid = str(it.get("hotel_id") or "")
            name = sanitize_text(it.get("name"), 140)
            if not name or not hid:
                continue
            addr_obj = it.get("address") or {}
            addr_parts = [
                sanitize_text(addr_obj.get(k), 80)
                for k in ("line1", "line2", "city", "postal_code")
                if sanitize_text(addr_obj.get(k), 80)
            ]
            addr = ", ".join(addr_parts) or None
            nightly = parse_price(it.get("avg_nightly_rate"))
            total = parse_price(it.get("total_stay"))
            if nightly is None and total is not None and nights > 0:
                nightly = round(total / nights, 2)
            cur = str(it.get("currency") or currency).upper()
            deals = [{
                "advertiser": "Direct hotel (1Stay)",
                "price_per_night": nightly,
                "price_total": total,
                "currency": cur,
                "url": None,
                "badges": ["Direct confirmation"] if it.get("booking_type") else [],
                "source": self.id,
            }]
            stays.append({
                "id": make_stay_id(f"stayker:{hid}"),
                "name": name,
                "property_type": infer_property_type(name),
                "stars": None,
                "review_score": None,
                "review_count": None,
                "lat": None,
                "lon": None,
                "in_nicosia": in_bbox(lat, lon),
                "distance_m": None,
                "area": sanitize_text(addr_obj.get("city"), 60) or None,
                "address": addr,
                "amenities": [sanitize_text(a, 40) for a in (it.get("amenities") or []) if sanitize_text(a, 40)][:8],
                "image_url": clean_url(it.get("photo")),
                "price_per_night": nightly,
                "price_total": total,
                "currency": cur,
                "best_advertiser": "Direct hotel (1Stay)",
                "deal_url": None,
                "badges": deals[0]["badges"],
                "deals": deals,
                "tier": price_tier(nightly),
                "check_in": check_in,
                "check_out": check_out,
                "nights": nights,
                "chain": sanitize_text(it.get("chain"), 60) or None,
                "sources": [self.id],
                "provider_refs": {"stayker_id": hid},
            })
        return stays

    def details(
        self,
        hotel_id: str,
        *,
        check_in: str,
        check_out: str,
        guests: int = 2,
    ) -> dict[str, Any]:
        raw = self.client.call_tool(
            "get_hotel_details",
            {
                "hotel_id": hotel_id,
                "check_in": check_in,
                "check_out": check_out,
                "guests": min(max(guests, 1), 10),
                "rooms": 1,
            },
        )
        data = self._extract_payload(raw)
        hotel = data.get("hotel") or {}
        addr_obj = hotel.get("address") or {}
        addr_parts = [
            sanitize_text(addr_obj.get(k), 80)
            for k in ("line1", "line2", "city", "postal_code")
            if sanitize_text(addr_obj.get(k), 80)
        ]
        photos = [
            clean_url(p.get("url") or p.get("thumbnail"))
            for p in (hotel.get("photos") or [])
            if isinstance(p, dict) and clean_url(p.get("url") or p.get("thumbnail"))
        ]
        rooms_out: list[dict[str, Any]] = []
        for rm in data.get("rooms") or []:
            if not isinstance(rm, dict):
                continue
            plans_out: list[dict[str, Any]] = []
            for rp in rm.get("rate_plans") or []:
                if not isinstance(rp, dict):
                    continue
                plans_out.append({
                    "name": sanitize_text(rp.get("name"), 100),
                    "total_with_taxes": parse_price(rp.get("total_with_taxes")),
                    "avg_nightly_rate": parse_price(rp.get("avg_nightly_rate")),
                    "currency": str(rp.get("currency") or "EUR").upper(),
                    "meal_plan": sanitize_text(rp.get("meal_plan"), 40) or None,
                    "refundable": bool(rp.get("refundable")),
                    "cancellation_policy": sanitize_text(rp.get("cancellation_policy"), 240) or None,
                })
            rooms_out.append({
                "name": sanitize_text(rm.get("name"), 120),
                "bed_type": sanitize_text(rm.get("bed_type"), 40) or None,
                "max_occupancy": rm.get("max_occupancy"),
                "rate_plans": plans_out[:4],
            })
        return {
            "availability_status": sanitize_text(data.get("availability_status"), 40) or "unknown",
            "check_in_time": sanitize_text(hotel.get("check_in_time"), 20) or None,
            "check_out_time": sanitize_text(hotel.get("check_out_time"), 20) or None,
            "address": ", ".join(addr_parts) or None,
            "photos": photos[:6],
            "rooms": rooms_out[:8],
            "amenities": [sanitize_text(a, 40) for a in (hotel.get("amenities") or []) if sanitize_text(a, 40)][:10],
        }


class BookingMcpProvider:
    """Optional official Booking.com Demand API remote MCP (requires Managed Affiliate credentials)."""

    id = "booking_mcp"
    label = "Booking.com Partner MCP"

    def __init__(self, settings: Settings, client: HttpMcpClient | None = None) -> None:
        self.s = settings
        headers: dict[str, str] = {}
        if settings.booking_mcp_affiliate_id and settings.booking_mcp_api_key:
            headers = {
                "x-booking-affiliate-id": settings.booking_mcp_affiliate_id.strip(),
                "x-booking-authorization": settings.booking_mcp_api_key.strip(),
            }
        self.client = client or HttpMcpClient(
            settings.booking_mcp_url,
            user_agent=settings.user_agent,
            headers=headers,
            timeout=20.0,
            throttle_s=0.35,
        )
        self._search_tool: str | None = None

    @property
    def enabled(self) -> bool:
        return bool(
            self.s.accommodation
            and self.s.booking_mcp_url
            and self.s.booking_mcp_affiliate_id.strip()
            and self.s.booking_mcp_api_key.strip()
        )

    def health(self) -> dict[str, Any]:
        if not self.enabled:
            return {
                "state": "waiting",
                "as_of": None,
                "note": "set BOOKING_MCP_AFFILIATE_ID and BOOKING_MCP_API_KEY in .env to enable",
            }
        return self.client.health()

    def _discover_search_tool(self) -> str:
        if self._search_tool:
            return self._search_tool
        tools = self.client.list_tools()
        names = [t.get("name", "") for t in tools if isinstance(t, dict)]
        for preferred in ("accommodations_search", "search_accommodations", "accommodation_search"):
            if preferred in names:
                self._search_tool = preferred
                return preferred
        for n in names:
            if "search" in n.lower() or "accommodation" in n.lower():
                self._search_tool = n
                return n
        raise McpError(f"Booking.com MCP exposed no accommodation search tool: {names}")

    def search(
        self,
        *,
        lat: float,
        lon: float,
        check_in: str,
        check_out: str,
        nights: int,
        adults: int = 2,
        rooms: int = 1,
        currency: str = "EUR",
    ) -> list[dict[str, Any]]:
        if not self.enabled:
            return []
        tool_name = self._discover_search_tool()
        args = {
            "checkin": check_in,
            "checkout": check_out,
            "guests": {"number_of_adults": adults, "number_of_rooms": rooms},
            "coordinates": {"latitude": lat, "longitude": lon, "radius": 10},
            "currency": currency.upper(),
        }
        raw = self.client.call_tool(tool_name, args)
        payload = raw.get("structuredContent")
        if not isinstance(payload, dict):
            texts = [c.get("text", "") for c in raw.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
            try:
                payload = json.loads("\n".join(texts))
            except ValueError:
                payload = {}
        rows = payload.get("data") or payload.get("results") or payload.get("accommodations") or []
        stays: list[dict[str, Any]] = []
        for it in rows:
            if not isinstance(it, dict):
                continue
            name = sanitize_text(it.get("name") or it.get("accommodation_name"), 140)
            if not name:
                continue
            loc = it.get("location") or it.get("coordinates") or {}
            slat = loc.get("latitude", it.get("latitude"))
            slon = loc.get("longitude", it.get("longitude"))
            slat_f = float(slat) if isinstance(slat, (int, float)) else None
            slon_f = float(slon) if isinstance(slon, (int, float)) else None
            price_obj = it.get("price") or {}
            total = parse_price(price_obj.get("total") or price_obj.get("book") or it.get("price_total"))
            nightly = parse_price(price_obj.get("per_night")) or (round(total / nights, 2) if total and nights > 0 else None)
            cur = str(price_obj.get("currency") or currency).upper()
            url = clean_url(it.get("url") or it.get("deep_link_url"))
            bid = str(it.get("id") or "")
            stays.append({
                "id": make_stay_id(f"booking:{bid}" if bid else f"booking:{norm(name)}"),
                "name": name,
                "property_type": infer_property_type(name),
                "stars": int(it["stars"]) if isinstance(it.get("stars"), (int, float)) else None,
                "review_score": parse_price((it.get("rating") or {}).get("review_score") or it.get("review_score")),
                "review_count": None,
                "lat": round(slat_f, 6) if slat_f is not None else None,
                "lon": round(slon_f, 6) if slon_f is not None else None,
                "in_nicosia": in_bbox(slat_f, slon_f) if slat_f is not None and slon_f is not None else in_bbox(lat, lon),
                "distance_m": round(haversine_m(lat, lon, slat_f, slon_f)) if slat_f is not None and slon_f is not None else None,
                "area": None,
                "address": sanitize_text(it.get("address"), 120) or None,
                "amenities": [],
                "image_url": clean_url(it.get("photo") or it.get("main_image")),
                "price_per_night": nightly,
                "price_total": total,
                "currency": cur,
                "best_advertiser": "Booking.com",
                "deal_url": url,
                "badges": [],
                "deals": [{
                    "advertiser": "Booking.com",
                    "price_per_night": nightly,
                    "price_total": total,
                    "currency": cur,
                    "url": url,
                    "badges": [],
                    "source": self.id,
                }],
                "tier": price_tier(nightly),
                "check_in": check_in,
                "check_out": check_out,
                "nights": nights,
                "sources": [self.id],
                "provider_refs": {"booking_id": bid} if bid else {},
            })
        return stays


class AirbnbStdioMcpProvider:
    """Optional local stdio MCP provider for @openbnb/mcp-server-airbnb (disabled by default)."""

    id = "airbnb_mcp"
    label = "Airbnb Local MCP"

    def __init__(self, settings: Settings, client: StdioMcpClient | None = None) -> None:
        self.s = settings
        cmd = shlex.split(settings.airbnb_mcp_command)
        if settings.airbnb_mcp_ignore_robots and "--ignore-robots-txt" not in cmd:
            cmd.append("--ignore-robots-txt")
        self.client = client or StdioMcpClient(cmd, timeout=25.0)

    @property
    def enabled(self) -> bool:
        return bool(self.s.accommodation and self.s.airbnb_mcp_enabled)

    def health(self) -> dict[str, Any]:
        return self.client.health()

    def search(
        self,
        *,
        location: str,
        lat: float,
        lon: float,
        check_in: str,
        check_out: str,
        nights: int,
        adults: int = 2,
        children: int = 0,
        currency: str = "EUR",
    ) -> list[dict[str, Any]]:
        if not self.enabled:
            return []
        args: dict[str, Any] = {
            "location": location,
            "checkin": check_in,
            "checkout": check_out,
            "adults": adults,
        }
        if children > 0:
            args["children"] = children
        if self.s.airbnb_mcp_ignore_robots:
            args["ignoreRobotsText"] = True
        raw = self.client.call_tool("airbnb_search", args)
        texts = [c.get("text", "") for c in raw.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
        try:
            data = json.loads("\n".join(texts))
        except ValueError:
            return []
        items = data.get("searchResults") or data.get("results") or []
        stays: list[dict[str, Any]] = []
        for it in items:
            if not isinstance(it, dict):
                continue
            aid = str(it.get("id") or "")
            name = sanitize_text((it.get("demandStayListing") or {}).get("description", {}).get("name", {}).get("localizedStringWithTranslationPreference") or it.get("name"), 140)
            if not name:
                continue
            coord = (it.get("demandStayListing") or {}).get("location", {}).get("coordinate") or {}
            slat = coord.get("latitude", it.get("lat"))
            slon = coord.get("longitude", it.get("lon"))
            slat_f = float(slat) if isinstance(slat, (int, float)) else None
            slon_f = float(slon) if isinstance(slon, (int, float)) else None
            url = clean_url(it.get("url") or (f"https://www.airbnb.com/rooms/{aid}" if aid else None))
            stays.append({
                "id": make_stay_id(f"airbnb:{aid}" if aid else f"airbnb:{norm(name)}"),
                "name": name,
                "property_type": "apartment",
                "stars": None,
                "review_score": parse_price(it.get("avgRatingA11yLabel")),
                "review_count": None,
                "lat": round(slat_f, 6) if slat_f is not None else None,
                "lon": round(slon_f, 6) if slon_f is not None else None,
                "in_nicosia": in_bbox(slat_f, slon_f) if slat_f is not None and slon_f is not None else in_bbox(lat, lon),
                "distance_m": round(haversine_m(lat, lon, slat_f, slon_f)) if slat_f is not None and slon_f is not None else None,
                "area": location,
                "address": None,
                "amenities": [],
                "image_url": None,
                "price_per_night": parse_price(it.get("price")),
                "price_total": None,
                "currency": currency.upper(),
                "best_advertiser": "Airbnb",
                "deal_url": url,
                "badges": [],
                "deals": [{
                    "advertiser": "Airbnb",
                    "price_per_night": parse_price(it.get("price")),
                    "price_total": None,
                    "currency": currency.upper(),
                    "url": url,
                    "badges": [],
                    "source": self.id,
                }],
                "tier": "directory",
                "check_in": check_in,
                "check_out": check_out,
                "nights": nights,
                "sources": [self.id],
                "provider_refs": {"airbnb_id": aid} if aid else {},
            })
        return stays

    def close(self) -> None:
        self.client.close()


class LocalNicosiaProvider:
    """Nicosia OSM + Overture lodging index: enriches live Nicosia stays and provides offline fallback."""

    id = "local_nicosia"
    label = "Nicosia local directory (OpenStreetMap & Overture)"

    def __init__(self, places: Places | None) -> None:
        self.places = places

    def search(self, *, lat: float, lon: float, radius_m: float = 5000.0, limit: int = 25) -> list[dict[str, Any]]:
        if self.places is None or not self.places.ready:
            return []
        found, _ = self.places.find(category="hotel", near=(lat, lon), radius_m=radius_m, limit=limit)
        stays: list[dict[str, Any]] = []
        for p in found:
            name = sanitize_text(p.get("name"), 140)
            if not name:
                continue
            pid = str(p.get("id") or "")
            src_id = "overture" if pid.startswith("ov-") else "openstreetmap"
            slat = float(p["lat"])
            slon = float(p["lon"])
            stays.append({
                "id": make_stay_id(f"local:{pid}"),
                "name": name,
                "property_type": infer_property_type(name),
                "stars": None,
                "review_score": None,
                "review_count": None,
                "lat": round(slat, 6),
                "lon": round(slon, 6),
                "in_nicosia": True,
                "distance_m": round(p.get("distance_m") or haversine_m(lat, lon, slat, slon)),
                "area": "Nicosia, Cyprus",
                "address": sanitize_text(p.get("address") or p.get("street"), 120) or None,
                "phone": sanitize_text(p.get("phone"), 40) or None,
                "website": clean_url(p.get("website")),
                "amenities": [],
                "image_url": None,
                "price_per_night": None,
                "price_total": None,
                "currency": "EUR",
                "best_advertiser": "Local directory (no live rates)",
                "deal_url": clean_url(p.get("website")),
                "badges": [],
                "deals": [],
                "tier": "directory",
                "sources": [src_id],
                "provider_refs": {"place_id": pid},
                "loose_name": loose(name),
            })
        return stays
