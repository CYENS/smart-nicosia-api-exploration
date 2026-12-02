"""Accommodation service: Nicosia-first, worldwide-capable orchestration over MCP providers.

Coordinates destination resolution, parallel live MCP queries, multi-provider deduplication
and deal merging, Nicosia OSM/Overture enrichment & fallback, caching, and persistent stay
lookup by `stay-...` ID for the inspector and routing tools.
"""

from __future__ import annotations

import concurrent.futures
import json
import logging
import re
import threading
import time
from datetime import date, datetime, timedelta
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from chatbot.accommodation.geocode import GlobalGeocoder, resolve_destination
from chatbot.accommodation.mcp_client import McpError
from chatbot.accommodation.providers import (
    AirbnbStdioMcpProvider,
    BookingMcpProvider,
    LocalNicosiaProvider,
    StaykerMcpProvider,
    TrivagoMcpProvider,
    price_tier,
)
from chatbot.geo import Places, haversine_m, loose, norm
from chatbot.settings import CACHE_DIR, TIMEZONE, Settings
from chatbot.tool_error import ToolError

log = logging.getLogger(__name__)
TZ = ZoneInfo(TIMEZONE)

SEARCH_TTL_S = 15 * 60
TRENDS_TTL_S = 6 * 3600
KEEP_STAYS = 500
STRIP_NOISE = re.compile(r"\b(the|hotel|boutique|suites?|residence|rooms?|apartments?|nicosia|lefkosia|by|collection|autograph|handwritten|resort|spa)\b", re.IGNORECASE)


def _core_name(name: str) -> str:
    cleaned = STRIP_NOISE.sub(" ", name or "")
    cleaned = re.sub(r"[^0-9a-zα-ωάέήίόύώ\s]+", " ", cleaned, flags=re.IGNORECASE)
    return loose(re.sub(r"\s+", " ", cleaned).strip()) or loose(name)


def _same_property(a: dict[str, Any], b: dict[str, Any]) -> bool:
    na, nb = _core_name(a["name"]), _core_name(b["name"])
    if not na or not nb:
        return False
    # If both have coordinates and are > 350 m apart, they are different properties.
    if a.get("lat") is not None and b.get("lat") is not None:
        if haversine_m(a["lat"], a["lon"], b["lat"], b["lon"]) > 350:
            return False
    if na == nb:
        return True
    if (len(na) >= 5 and na in nb) or (len(nb) >= 5 and nb in na):
        return True
    return SequenceMatcher(None, na, nb).ratio() >= 0.86


def _merge_stays(primary: list[dict[str, Any]], extra: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged = [dict(s, deals=list(s.get("deals") or []), sources=list(s.get("sources") or []),
                   provider_refs=dict(s.get("provider_refs") or {})) for s in primary]
    for item in extra:
        match = next((m for m in merged if _same_property(m, item)), None)
        if match is None:
            merged.append(item)
            continue
        for src in item.get("sources") or []:
            if src not in match["sources"]:
                match["sources"].append(src)
        match["provider_refs"].update(item.get("provider_refs") or {})
        if not match.get("image_url") and item.get("image_url"):
            match["image_url"] = item["image_url"]
        if not match.get("address") and item.get("address"):
            match["address"] = item["address"]
        if not match.get("phone") and item.get("phone"):
            match["phone"] = item["phone"]
        if not match.get("website") and item.get("website"):
            match["website"] = item["website"]
        existing_adv = {(norm(d.get("advertiser")), d.get("price_per_night")) for d in match["deals"]}
        for d in item.get("deals") or []:
            sig = (norm(d.get("advertiser")), d.get("price_per_night"))
            if sig not in existing_adv:
                match["deals"].append(d)
                existing_adv.add(sig)
        priced = [d for d in match["deals"] if d.get("price_per_night") is not None]
        if priced:
            best = min(priced, key=lambda d: d["price_per_night"])
            match["price_per_night"] = best["price_per_night"]
            match["price_total"] = best.get("price_total") or match.get("price_total")
            match["best_advertiser"] = best["advertiser"]
            if best.get("url"):
                match["deal_url"] = best["url"]
            match["tier"] = price_tier(match["price_per_night"])
    return merged


def _enrich_from_local(stays: list[dict[str, Any]], locals_list: list[dict[str, Any]]) -> None:
    for stay in stays:
        for loc in locals_list:
            if _same_property(stay, loc):
                if loc.get("phone") and not stay.get("phone"):
                    stay["phone"] = loc["phone"]
                if loc.get("website") and not stay.get("website"):
                    stay["website"] = loc["website"]
                if loc.get("address") and not stay.get("address"):
                    stay["address"] = loc["address"]
                if loc.get("provider_refs", {}).get("place_id"):
                    stay.setdefault("provider_refs", {})["place_id"] = loc["provider_refs"]["place_id"]
                for s in loc.get("sources") or []:
                    if s not in stay["sources"]:
                        stay["sources"].append(s)
                break


def _matches_provider(stay: dict[str, Any], provider: str) -> bool:
    p = norm(provider)
    if p in ("all", "any", ""):
        return True
    advs = [norm(d.get("advertiser")) for d in stay.get("deals") or []]
    if p in ("booking", "booking.com"):
        return any("booking" in a for a in advs) or "booking_mcp" in stay.get("sources", [])
    if p in ("airbnb",):
        return any("airbnb" in a for a in advs) or "airbnb_mcp" in stay.get("sources", [])
    if p in ("direct", "hotel", "1stay", "stayker"):
        return any("direct" in a or "hotel site" in a for a in advs) or "stayker_mcp" in stay.get("sources", [])
    return any(p in a for a in advs)


class AccommodationService:
    """Orchestrates accommodation search, room details, and price trends."""

    def __init__(
        self,
        settings: Settings,
        *,
        places: Places | None = None,
        web_places: Any = None,
        cache_path: Path | None = None,
        trivago: TrivagoMcpProvider | None = None,
        stayker: StaykerMcpProvider | None = None,
        booking: BookingMcpProvider | None = None,
        airbnb: AirbnbStdioMcpProvider | None = None,
        local: LocalNicosiaProvider | None = None,
        geocoder: GlobalGeocoder | None = None,
    ) -> None:
        self.s = settings
        self.places = places
        self.web_places = web_places
        self.stays_path = cache_path or CACHE_DIR / "accommodation_stays.json"
        self.geocoder = geocoder or GlobalGeocoder(settings)
        self.trivago = trivago or TrivagoMcpProvider(settings)
        self.stayker = stayker or StaykerMcpProvider(settings)
        self.booking = booking or BookingMcpProvider(settings)
        self.airbnb = airbnb or AirbnbStdioMcpProvider(settings)
        self.local = local or LocalNicosiaProvider(places)

        self._lock = threading.Lock()
        self._stays: dict[str, dict[str, Any]] = {}
        self._search_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._trends_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._load_stays()

    def _load_stays(self) -> None:
        try:
            data = json.loads(self.stays_path.read_text(encoding="utf-8"))
            for st in data.get("stays") or []:
                if isinstance(st, dict) and st.get("id"):
                    self._stays[st["id"]] = st
        except (OSError, ValueError, TypeError):
            pass

    def _save_stays(self, stays: list[dict[str, Any]]) -> None:
        now = time.time()
        with self._lock:
            for st in stays:
                clean = {k: v for k, v in st.items() if k != "loose_name"}
                clean["saved_at"] = now
                self._stays[clean["id"]] = clean
            keep = sorted(self._stays.values(), key=lambda x: -x.get("saved_at", 0.0))[:KEEP_STAYS]
            self._stays = {s["id"]: s for s in keep}
            try:
                self.stays_path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.stays_path.with_suffix(".tmp")
                tmp.write_text(json.dumps({"stays": keep}, ensure_ascii=False), encoding="utf-8")
                tmp.replace(self.stays_path)
            except OSError as e:
                log.debug("could not save accommodation stays: %s", e)

    def get_stay(self, stay_id: str) -> dict[str, Any] | None:
        sid = (stay_id or "").strip().lower()
        with self._lock:
            hit = self._stays.get(sid)
            return dict(hit) if hit else None

    def recent_stays(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._lock:
            items = sorted(self._stays.values(), key=lambda x: -x.get("saved_at", 0.0))
            return [dict(x) for x in items[:limit]]

    def find_stay_by_name(self, name: str) -> dict[str, Any] | None:
        q = norm(name)
        if not q:
            return None
        with self._lock:
            for st in sorted(self._stays.values(), key=lambda x: -x.get("saved_at", 0.0)):
                if norm(st.get("name")) == q:
                    return dict(st)
            for st in sorted(self._stays.values(), key=lambda x: -x.get("saved_at", 0.0)):
                if q in norm(st.get("name")):
                    return dict(st)
        return None

    def _resolve_dates(self, check_in: str | None, check_out: str | None) -> tuple[str, str, int, bool]:
        today = datetime.now(TZ).date()
        assumed = False
        if not check_in and not check_out:
            d_in = today + timedelta(days=7)
            d_out = d_in + timedelta(days=2)
            assumed = True
        elif check_in and not check_out:
            try:
                d_in = date.fromisoformat(check_in.strip())
            except ValueError:
                raise ToolError("check_in must be YYYY-MM-DD") from None
            d_out = d_in + timedelta(days=2)
            assumed = True
        else:
            try:
                d_in = date.fromisoformat((check_in or "").strip())
                d_out = date.fromisoformat((check_out or "").strip())
            except ValueError:
                raise ToolError("check_in and check_out must be YYYY-MM-DD dates") from None
        if d_in < today:
            raise ToolError(f"check_in ({d_in.isoformat()}) is in the past; use today ({today.isoformat()}) or later")
        if d_out <= d_in:
            raise ToolError("check_out must be after check_in")
        nights = (d_out - d_in).days
        if nights > 30:
            raise ToolError("stays longer than 30 nights aren't supported in a single search")
        return d_in.isoformat(), d_out.isoformat(), nights, assumed

    def search(
        self,
        *,
        location: str | None = None,
        lat: float | None = None,
        lon: float | None = None,
        user_location: dict[str, Any] | None = None,
        check_in: str | None = None,
        check_out: str | None = None,
        adults: int = 2,
        children: int = 0,
        rooms: int = 1,
        currency: str = "EUR",
        provider: str = "all",
        property_type: str = "all",
        min_price: int | None = None,
        max_price: int | None = None,
        min_stars: int | None = None,
        min_rating: float | None = None,
        amenities: list[str] | None = None,
        free_cancellation: bool = False,
        breakfast_included: bool = False,
        sort: str = "recommended",
        limit: int = 20,
    ) -> dict[str, Any]:
        dest = resolve_destination(
            location,
            places=self.places,
            user_location=user_location,
            geocoder=self.geocoder,
            web_places=self.web_places,
            lat=lat,
            lon=lon,
        )
        d_in, d_out, nights, assumed = self._resolve_dates(check_in, check_out)
        cur = (currency or "EUR").upper()[:3]
        cache_key = json.dumps(
            {
                "lat": round(dest["lat"], 3),
                "lon": round(dest["lon"], 3),
                "in": d_in,
                "out": d_out,
                "a": adults,
                "c": children,
                "r": rooms,
                "cur": cur,
                "minp": min_price,
                "maxp": max_price,
                "ms": min_stars,
                "mr": min_rating,
                "am": sorted(amenities or ()),
                "fc": free_cancellation,
                "bi": breakfast_included,
            },
            sort_keys=True,
        )
        with self._lock:
            cached = self._search_cache.get(cache_key)
            if cached and time.time() - cached[0] < SEARCH_TTL_S:
                raw_stays = list(cached[1]["stays"])
                providers_used = list(cached[1]["providers_used"])
                provider_notes = list(cached[1]["provider_notes"])
            else:
                cached = None

        if cached is None:
            raw_stays, providers_used, provider_notes = self._fetch_all(
                dest=dest,
                check_in=d_in,
                check_out=d_out,
                nights=nights,
                adults=adults,
                children=children,
                rooms=rooms,
                currency=cur,
                min_price=min_price,
                max_price=max_price,
                min_stars=min_stars,
                min_rating=min_rating,
                amenities=amenities,
                free_cancellation=free_cancellation,
                breakfast_included=breakfast_included,
            )
            with self._lock:
                self._search_cache[cache_key] = (
                    time.time(),
                    {"stays": raw_stays, "providers_used": providers_used, "provider_notes": provider_notes},
                )

        filtered = list(raw_stays)
        if provider and norm(provider) not in ("all", "any"):
            filtered = [s for s in filtered if _matches_provider(s, provider)]
        if property_type and norm(property_type) not in ("all", "any"):
            pt = norm(property_type)
            filtered = [s for s in filtered if norm(s.get("property_type")) == pt]
        if min_price is not None:
            filtered = [s for s in filtered if s.get("price_per_night") is None or s["price_per_night"] >= min_price]
        if max_price is not None:
            filtered = [s for s in filtered if s.get("price_per_night") is None or s["price_per_night"] <= max_price]
        if min_stars is not None:
            filtered = [s for s in filtered if (s.get("stars") or 0) >= min_stars]
        if min_rating is not None:
            filtered = [s for s in filtered if (s.get("review_score") or 0.0) >= min_rating]

        if sort == "price_asc":
            filtered.sort(key=lambda s: (s.get("price_per_night") is None, s.get("price_per_night") or 1e9))
        elif sort == "price_desc":
            filtered.sort(key=lambda s: (s.get("price_per_night") is None, -(s.get("price_per_night") or 0.0)))
        elif sort == "rating":
            filtered.sort(key=lambda s: (-(s.get("review_score") or 0.0), s.get("price_per_night") or 1e9))
        elif sort == "distance":
            filtered.sort(key=lambda s: (s.get("distance_m") is None, s.get("distance_m") or 1e9))

        shown = filtered[:limit]
        self._save_stays(shown)

        return {
            "destination": dest,
            "check_in": d_in,
            "check_out": d_out,
            "nights": nights,
            "dates_assumed": assumed,
            "adults": adults,
            "children": children,
            "rooms": rooms,
            "currency": cur,
            "total_matched": len(filtered),
            "stays": shown,
            "providers_used": providers_used,
            "provider_notes": provider_notes,
        }

    def _fetch_all(
        self,
        *,
        dest: dict[str, Any],
        check_in: str,
        check_out: str,
        nights: int,
        adults: int,
        children: int,
        rooms: int,
        currency: str,
        min_price: int | None,
        max_price: int | None,
        min_stars: int | None,
        min_rating: float | None,
        amenities: list[str] | None,
        free_cancellation: bool,
        breakfast_included: bool,
    ) -> tuple[list[dict[str, Any]], list[str], list[str]]:
        lat, lon = dest["lat"], dest["lon"]
        country = dest.get("country") or "CY"
        providers_used: list[str] = []
        notes: list[str] = []
        buckets: dict[str, list[dict[str, Any]]] = {}

        tasks: dict[str, Any] = {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            if self.trivago.enabled:
                tasks["trivago_mcp"] = pool.submit(
                    self.trivago.search,
                    query=dest["name"],
                    lat=lat,
                    lon=lon,
                    check_in=check_in,
                    check_out=check_out,
                    nights=nights,
                    adults=adults,
                    children=children,
                    rooms=rooms,
                    currency=currency,
                    country=country,
                    min_price=min_price,
                    max_price=max_price,
                    min_stars=min_stars,
                    min_rating=min_rating,
                    amenities=amenities,
                    free_cancellation=free_cancellation,
                    breakfast_included=breakfast_included,
                )
            if self.stayker.enabled and rooms <= 1:
                tasks["stayker_mcp"] = pool.submit(
                    self.stayker.search,
                    location=dest["name"],
                    lat=lat,
                    lon=lon,
                    check_in=check_in,
                    check_out=check_out,
                    nights=nights,
                    adults=adults,
                    rooms=rooms,
                    currency=currency,
                )
            if self.booking.enabled:
                tasks["booking_mcp"] = pool.submit(
                    self.booking.search,
                    lat=lat,
                    lon=lon,
                    check_in=check_in,
                    check_out=check_out,
                    nights=nights,
                    adults=adults,
                    rooms=rooms,
                    currency=currency,
                )
            if self.airbnb.enabled:
                tasks["airbnb_mcp"] = pool.submit(
                    self.airbnb.search,
                    location=dest["name"],
                    lat=lat,
                    lon=lon,
                    check_in=check_in,
                    check_out=check_out,
                    nights=nights,
                    adults=adults,
                    children=children,
                    currency=currency,
                )

            for pid, fut in tasks.items():
                try:
                    res = fut.result(timeout=22.0)
                    buckets[pid] = res
                    if res:
                        providers_used.append(pid)
                except (McpError, concurrent.futures.TimeoutError) as e:
                    log.warning("accommodation provider %s failed: %s", pid, e)
                    notes.append(f"{pid}: {e}")
                except Exception as e:  # noqa: BLE001 - isolate provider errors
                    log.warning("accommodation provider %s error: %s", pid, e)
                    notes.append(f"{pid}: {type(e).__name__}: {e}")

        merged: list[dict[str, Any]] = []
        for pid in ("trivago_mcp", "booking_mcp", "airbnb_mcp", "stayker_mcp"):
            if buckets.get(pid):
                merged = _merge_stays(merged, buckets[pid]) if merged else list(buckets[pid])

        # Nicosia-first enrichment & fallback
        if dest.get("in_nicosia"):
            locals_list = self.local.search(lat=lat, lon=lon, radius_m=6000.0, limit=30)
            if merged and locals_list:
                _enrich_from_local(merged, locals_list)
            elif not merged and locals_list:
                merged = locals_list
                providers_used.append("local_nicosia")
                notes.append("Showing local Nicosia hotel directory without live rates because live MCP feeds were unavailable.")

        return merged, providers_used, notes

    def details(
        self,
        stay_id_or_name: str,
        *,
        check_in: str | None = None,
        check_out: str | None = None,
        adults: int = 2,
    ) -> dict[str, Any]:
        stay = self.get_stay(stay_id_or_name) or self.find_stay_by_name(stay_id_or_name)
        if stay is None:
            raise ToolError(f"no stay found for {stay_id_or_name!r}; run search_accommodation first")
        d_in = check_in or stay.get("check_in")
        d_out = check_out or stay.get("check_out")
        if not d_in or not d_out:
            d_in, d_out, _, _ = self._resolve_dates(None, None)

        stayker_id = (stay.get("provider_refs") or {}).get("stayker_id")
        if not stayker_id and self.stayker.enabled and stay.get("lat") is not None and stay.get("lon") is not None:
            try:
                hits = self.stayker.search(
                    location=stay.get("area") or stay["name"],
                    lat=stay["lat"],
                    lon=stay["lon"],
                    check_in=d_in,
                    check_out=d_out,
                    nights=stay.get("nights") or 2,
                    adults=adults,
                    rooms=1,
                    currency=stay.get("currency") or "EUR",
                )
                for h in hits:
                    if _same_property(stay, h):
                        stayker_id = (h.get("provider_refs") or {}).get("stayker_id")
                        break
            except McpError as e:
                log.debug("1Stay match lookup failed for %s: %s", stay["name"], e)

        room_details: dict[str, Any] | None = None
        if stayker_id and self.stayker.enabled:
            try:
                room_details = self.stayker.details(stayker_id, check_in=d_in, check_out=d_out, guests=adults)
                stay = dict(stay)
                stay["room_details"] = room_details
                if room_details.get("address") and not stay.get("address"):
                    stay["address"] = room_details["address"]
                if room_details.get("photos"):
                    stay["photos"] = room_details["photos"]
                if "stayker_mcp" not in stay.get("sources", []):
                    stay["sources"] = [*stay.get("sources", []), "stayker_mcp"]
                self._save_stays([stay])
            except McpError as e:
                log.warning("1Stay get_hotel_details failed for %s: %s", stayker_id, e)

        return {
            "stay": stay,
            "room_details": room_details,
            "check_in": d_in,
            "check_out": d_out,
        }

    def price_trends(
        self,
        *,
        destination: str | None = None,
        start_month: str | None = None,
        end_month: str | None = None,
        currency: str = "EUR",
        stars: int | None = None,
    ) -> dict[str, Any]:
        if not self.trivago.enabled:
            raise ToolError("Trivago price trends MCP is disabled")
        dest_query = (destination or "").strip() or "Nicosia"
        today = datetime.now(TZ).date()
        if not start_month:
            start_month = f"{today:%Y-%m}"
        if not end_month:
            future = today + timedelta(days=150)
            end_month = f"{future:%Y-%m}"
        cur = (currency or "EUR").upper()[:3]
        key = f"{norm(dest_query)}|{start_month}|{end_month}|{cur}|{stars or 'all'}"
        with self._lock:
            cached = self._trends_cache.get(key)
            if cached and time.time() - cached[0] < TRENDS_TTL_S:
                return dict(cached[1])
        out = self.trivago.price_trends(
            query=dest_query,
            start_month=start_month,
            end_month=end_month,
            currency=cur,
            country="CY",
            stars=stars,
        )
        with self._lock:
            self._trends_cache[key] = (time.time(), out)
        return out

    def provider_health(self, provider_id: str) -> dict[str, Any]:
        if provider_id == "trivago_mcp":
            return self.trivago.health()
        if provider_id == "stayker_mcp":
            return self.stayker.health()
        if provider_id == "booking_mcp":
            return self.booking.health()
        if provider_id == "airbnb_mcp":
            return self.airbnb.health()
        return {"state": None, "as_of": None, "note": None}

    def providers_summary(self) -> list[dict[str, Any]]:
        out = []
        for p in (self.trivago, self.stayker, self.booking, self.airbnb):
            out.append({
                "id": p.id,
                "label": p.label,
                "enabled": p.enabled,
                "health": p.health(),
            })
        return out

    def close(self) -> None:
        for p in (self.trivago, self.stayker, self.booking, self.airbnb):
            client = getattr(p, "client", None)
            if client is not None:
                client.close()
