"""Offline tests for accommodation MCP integration, tools, entities, routes, and sources."""

from __future__ import annotations

import json
import urllib.error
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from chatbot.accommodation import AccommodationService
from chatbot.accommodation.geocode import GlobalGeocoder, resolve_destination
from chatbot.accommodation.mcp_client import HttpMcpClient, McpError
from chatbot.accommodation.providers import BookingMcpProvider, StaykerMcpProvider, TrivagoMcpProvider
from chatbot.entities import Entities
from chatbot.routes import sources as sources_route
from chatbot.server import app
from chatbot.settings import Settings
from chatbot.store import SessionStore
from chatbot.tools import ToolContext, run_tool
from chatbot.tools.base import resolve_place

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "accommodation"


class _FakeHttpResp:
    def __init__(self, body: str, headers: dict[str, str] | None = None, status: int = 200):
        self._buf = body.encode("utf-8")
        self.headers = headers or {"Content-Type": "application/json"}
        self.status = status

    def read(self) -> bytes:
        return self._buf

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class _FakePlaces:
    ready = True
    overture = None

    def __init__(self, rows: list[dict]):
        self._rows = rows
        self._by_id = {r["id"]: r for r in rows}

    def find(self, category=None, query=None, near=None, radius_m=None, limit=50):
        out = [r for r in self._rows if not category or r.get("category") == category]
        return out[:limit], "OpenStreetMap"

    def named(self, name: str, near=None):
        return [r for r in self._rows if name.lower() == (r.get("name") or "").lower()]

    def geocode(self, text: str, limit: int = 3):
        return []

    def by_id(self, pid: str):
        return self._by_id.get(pid)


def _fake_urlopen(routes: dict[str, list], calls: list):
    def opener(req, timeout=20.0):
        url = req.full_url
        body = json.loads(req.data.decode("utf-8")) if req.data else {}
        calls.append((url, dict(req.headers), body))
        method = body.get("method", "")
        if method == "initialize":
            return _FakeHttpResp(
                json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": {"protocolVersion": "2025-03-26"}}),
                {"Content-Type": "application/json", "Mcp-Session-Id": "sid-123"},
            )
        if method == "notifications/initialized":
            return _FakeHttpResp("", {"Content-Type": "application/json"}, status=202)
        if method == "tools/list":
            return _FakeHttpResp(
                json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": {"tools": [{"name": "accommodations_search"}]}}),
                {"Content-Type": "application/json"},
            )
        if method == "tools/call":
            tname = (body.get("params") or {}).get("name")
            handler = routes.get(tname)
            if handler is None:
                raise AssertionError(f"unexpected tool call {tname}")
            item = handler(body["params"]["arguments"]) if callable(handler) else handler
            if isinstance(item, Exception):
                raise item
            ct, payload = item
            return _FakeHttpResp(payload, {"Content-Type": ct})
        raise AssertionError(f"unexpected method {method}")

    return opener


def test_http_mcp_client_json_sse_headers_and_session_retry(monkeypatch):
    calls: list = []
    attempt = {"n": 0}

    def opener(req, timeout=20.0):
        body = json.loads(req.data.decode("utf-8"))
        calls.append((dict(req.headers), body))
        if body.get("method") == "initialize":
            return _FakeHttpResp(
                json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": {"ok": True}}),
                {"Content-Type": "application/json", "Mcp-Session-Id": f"sid-{attempt['n']}"},
            )
        if body.get("method") == "notifications/initialized":
            return _FakeHttpResp("", {"Content-Type": "application/json"})
        if body.get("method") == "tools/call":
            attempt["n"] += 1
            if attempt["n"] == 1:
                raise urllib.error.HTTPError(
                    req.full_url, 404, "Session expired", {}, BytesIO(b"session expired")
                )
            return _FakeHttpResp(
                'event: message\ndata: {"jsonrpc":"2.0","id":9,"result":{"structuredContent":{"ok":1}}}\n\n',
                {"Content-Type": "text/event-stream"},
            )
        raise AssertionError(body)

    monkeypatch.setattr("urllib.request.urlopen", opener)
    client = HttpMcpClient(
        "https://example.test/mcp",
        user_agent="test-ua",
        headers={"x-custom": "secret"},
        throttle_s=0.0,
    )
    res = client.call_tool("ping", {"a": 1})
    assert res["structuredContent"] == {"ok": 1}
    assert attempt["n"] == 2
    assert any(h.get("X-custom") == "secret" for h, _ in calls)
    assert client.health()["state"] == "live"


def test_trivago_provider_strips_system_message_and_normalizes(monkeypatch):
    trivago_raw = (FIXTURES / "trivago_nicosia.json").read_text(encoding="utf-8")
    trends_raw = (FIXTURES / "trivago_athens_trends.json").read_text(encoding="utf-8")
    calls: list = []
    monkeypatch.setattr(
        "urllib.request.urlopen",
        _fake_urlopen(
            {
                "trivago-accommodation-radius-search": ("application/json", trivago_raw),
                "trivago-destination-price-trends": ("application/json", trends_raw),
            },
            calls,
        ),
    )

    s = Settings()
    prov = TrivagoMcpProvider(s, HttpMcpClient(s.accommodation_trivago_url, user_agent=s.user_agent, throttle_s=0.0))
    stays = prov.search(
        query="Nicosia",
        lat=35.1725,
        lon=33.3615,
        check_in="2026-12-10",
        check_out="2026-12-12",
        nights=2,
    )
    assert len(stays) == 3
    landmark = stays[0]
    assert landmark["name"] == "The Landmark Nicosia, Autograph Collection"
    assert landmark["price_per_night"] == 187.0
    assert landmark["price_total"] == 374.0
    assert landmark["best_advertiser"] == "Booking.com"
    assert landmark["badges"] == ["Breakfast included", "Free cancellation"]
    # roomOnly is filtered out of Stasikratous Residence
    airbnb = stays[2]
    assert airbnb["best_advertiser"] == "Airbnb"
    assert airbnb["badges"] == []
    assert "system_message" not in json.dumps(stays)

    trends = prov.price_trends(query="Athens")
    assert trends["destination"] == "Athens"
    assert len(trends["rows"]) == 3
    assert trends["rows"][0]["avg_price"] == 118.0


def test_stayker_provider_search_and_details(monkeypatch):
    search_sse = (FIXTURES / "stayker_nicosia_search.sse").read_text(encoding="utf-8")
    details_sse = (FIXTURES / "stayker_classic_details.sse").read_text(encoding="utf-8")
    calls: list = []
    monkeypatch.setattr(
        "urllib.request.urlopen",
        _fake_urlopen(
            {
                "search_hotels": ("text/event-stream", search_sse),
                "get_hotel_details": ("text/event-stream", details_sse),
            },
            calls,
        ),
    )

    s = Settings()
    prov = StaykerMcpProvider(s, HttpMcpClient(s.accommodation_stayker_url, user_agent=s.user_agent, throttle_s=0.0))
    stays = prov.search(
        location="Nicosia, Cyprus",
        lat=35.1725,
        lon=33.3615,
        check_in="2026-12-10",
        check_out="2026-12-12",
        nights=2,
    )
    assert len(stays) == 2
    assert stays[0]["price_per_night"] == 130.0
    assert stays[0]["provider_refs"]["stayker_id"] == "TP-RT-I4556"

    det = prov.details("TP-RT-I4556", check_in="2026-12-10", check_out="2026-12-12")
    assert det["check_in_time"] == "2PM"
    assert det["rooms"][0]["rate_plans"][0]["refundable"] is True


def test_booking_optional_provider_headers(monkeypatch):
    calls: list = []
    booking_resp = json.dumps({
        "jsonrpc": "2.0",
        "id": 3,
        "result": {
            "structuredContent": {
                "data": [{
                    "id": "bk-101",
                    "name": "Centrum Hotel",
                    "stars": 3,
                    "location": {"latitude": 35.1700, "longitude": 33.3616},
                    "price": {"total": 240, "per_night": 120, "currency": "EUR"},
                    "url": "https://www.booking.com/hotel/cy/centrum.html",
                }]
            }
        },
    })
    monkeypatch.setattr(
        "urllib.request.urlopen",
        _fake_urlopen({"accommodations_search": ("application/json", booking_resp)}, calls),
    )
    s_off = Settings()
    assert BookingMcpProvider(s_off).enabled is False

    s_on = Settings(booking_mcp_affiliate_id="999111", booking_mcp_api_key="key-xyz")
    prov = BookingMcpProvider(s_on, HttpMcpClient(s_on.booking_mcp_url, user_agent=s_on.user_agent, headers={"x-booking-affiliate-id": "999111", "x-booking-authorization": "key-xyz"}, throttle_s=0.0))
    stays = prov.search(lat=35.17, lon=33.36, check_in="2026-12-10", check_out="2026-12-12", nights=2)
    assert len(stays) == 1
    assert stays[0]["best_advertiser"] == "Booking.com"
    assert any(h.get("X-booking-affiliate-id") == "999111" and h.get("X-booking-authorization") == "key-xyz" for _, h, _ in calls)


def _make_service(tmp_path: Path, monkeypatch, *, fail_live: bool = False):
    trivago_raw = (FIXTURES / "trivago_nicosia.json").read_text(encoding="utf-8")
    trends_raw = (FIXTURES / "trivago_athens_trends.json").read_text(encoding="utf-8")
    search_sse = (FIXTURES / "stayker_nicosia_search.sse").read_text(encoding="utf-8")
    details_sse = (FIXTURES / "stayker_classic_details.sse").read_text(encoding="utf-8")

    routes = {
        "trivago-accommodation-radius-search": McpError("trivago down") if fail_live else ("application/json", trivago_raw),
        "trivago-destination-price-trends": ("application/json", trends_raw),
        "search_hotels": McpError("1stay down") if fail_live else ("text/event-stream", search_sse),
        "get_hotel_details": ("text/event-stream", details_sse),
    }
    monkeypatch.setattr("urllib.request.urlopen", _fake_urlopen(routes, []))

    places = _FakePlaces([
        {
            "id": "n219329628",
            "category": "hotel",
            "name": "The Classic Hotel Nicosia",
            "lat": 35.17287,
            "lon": 33.35761,
            "phone": "+357 22 664006",
            "website": "https://www.classic.com.cy",
        }
    ])
    s = Settings()
    geocoder = GlobalGeocoder(s, cache_path=tmp_path / "geo.json")
    monkeypatch.setattr(
        geocoder,
        "lookup",
        lambda q: {
            "name": "Athens, Greece",
            "lat": 37.9838,
            "lon": 23.7275,
            "country": "GR",
            "in_nicosia": False,
            "source": "photon",
        },
    )
    svc = AccommodationService(
        s,
        places=places,
        cache_path=tmp_path / "stays.json",
        trivago=TrivagoMcpProvider(s, HttpMcpClient(s.accommodation_trivago_url, user_agent=s.user_agent, throttle_s=0.0)),
        stayker=StaykerMcpProvider(s, HttpMcpClient(s.accommodation_stayker_url, user_agent=s.user_agent, throttle_s=0.0)),
        geocoder=geocoder,
    )
    return svc, places


def test_service_nicosia_first_dedup_filtering_and_persistence(tmp_path, monkeypatch):
    svc, _ = _make_service(tmp_path, monkeypatch)

    # Nicosia-first default when location is omitted
    res = svc.search()
    assert res["destination"]["in_nicosia"] is True
    assert res["dates_assumed"] is True
    assert "trivago_mcp" in res["providers_used"] and "stayker_mcp" in res["providers_used"]

    # The Classic Hotel Nicosia (Trivago EUR 135 Booking.com) merged with The Classic Hotel (1Stay EUR 130 Direct)
    classic = next(s for s in res["stays"] if "Classic" in s["name"])
    assert classic["price_per_night"] == 130.0
    assert classic["best_advertiser"] == "Direct hotel (1Stay)"
    assert classic["phone"] == "+357 22 664006"
    assert classic["provider_refs"]["stayker_id"] == "TP-RT-I4556"
    assert len(classic["deals"]) >= 2

    # Platform filter: airbnb
    abnb = svc.search(provider="airbnb")
    assert len(abnb["stays"]) == 1
    assert "Stasikratous" in abnb["stays"][0]["name"]

    # Platform filter: booking
    bk = svc.search(provider="booking")
    assert len(bk["stays"]) == 2

    # Worldwide destination resolution
    ath = svc.search(location="Athens")
    assert ath["destination"]["name"] == "Athens, Greece"
    assert ath["destination"]["in_nicosia"] is False

    # Details fetch enriches room rate plans
    det = svc.details(classic["id"])
    assert det["room_details"]["rooms"][0]["name"] == "Superior Room With 1 Double Bed"

    # Persistence across restart
    svc2 = AccommodationService(Settings(), cache_path=tmp_path / "stays.json")
    reloaded = svc2.get_stay(classic["id"])
    assert reloaded is not None and reloaded["room_details"]["check_in_time"] == "2PM"


def test_service_falls_back_to_local_nicosia_directory(tmp_path, monkeypatch):
    svc, _ = _make_service(tmp_path, monkeypatch, fail_live=True)
    res = svc.search(location="Nicosia")
    assert res["providers_used"] == ["local_nicosia"]
    assert len(res["stays"]) == 1
    assert res["stays"][0]["name"] == "The Classic Hotel Nicosia"
    assert res["stays"][0]["tier"] == "directory"


def test_tools_entities_routing_and_api_routes(tmp_path, monkeypatch):
    svc, places = _make_service(tmp_path, monkeypatch)
    events: list[dict] = []
    store = SessionStore()
    ctx = ToolContext(
        Settings(),
        None,
        places,
        None,
        store,
        events.append,
        "conv-acc",
        accommodation=svc,
    )

    res, is_err = run_tool(ctx, "search_accommodation", {"sort": "price_asc"})
    assert not is_err, res
    assert res["layer_ref"] in store.layers
    assert res["data_ref"] in store.datasets
    assert "trivago_mcp" in store.layers[res["layer_ref"]]["meta"]["sources"]
    ui_cards = [e for e in events if e.get("action") == "accommodation_results"]
    assert len(ui_cards) == 1
    assert len(ui_cards[0]["stays"]) == len(res["stays"])

    stay_id = res["stays"][0]["id"]
    # Routing place resolution works directly with stay-... ids
    resolved = resolve_place(ctx, stay_id)
    assert resolved["id"] == stay_id

    # Details tool
    det_res, det_err = run_tool(ctx, "get_accommodation_details", {"stay": stay_id})
    assert not det_err, det_res
    assert det_res["id"] == stay_id

    # Price trends tool
    tr_res, tr_err = run_tool(ctx, "get_accommodation_price_trends", {"destination": "Athens"})
    assert not tr_err, tr_res
    assert tr_res["data_ref"] in store.datasets

    # Entity building in Entities
    ents = Entities(None, places=places)
    ents.accommodation = svc
    entity = ents.get(stay_id)
    assert entity["kind"] == "stay"
    assert entity["accommodation"]["deals"]

    # FastAPI routes + /api/sources read-only probes
    fake_agent = SimpleNamespace(
        settings=Settings(),
        accommodation=svc,
        registers=SimpleNamespace(ready=True, fetched_at=0.0, sources=None),
        mobility=None,
        memory=None,
        city=None,
    )
    src_resp = sources_route.data_sources(SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(agent=fake_agent))))
    src_body = json.loads(src_resp.body)
    by_id = {s["id"]: s for s in src_body["sources"]}
    assert by_id["trivago_mcp"]["status"]["state"] == "live"
    assert by_id["booking_mcp"]["status"]["state"] == "waiting"

    monkeypatch.setattr(app.state, "agent", fake_agent, raising=False)
    client = TestClient(app)
    r_prov = client.get("/api/accommodation/providers")
    assert r_prov.status_code == 200
    assert any(p["id"] == "trivago_mcp" for p in r_prov.json()["providers"])
    r_stay = client.get(f"/api/accommodation/stays/{stay_id}")
    assert r_stay.status_code == 200
    assert r_stay.json()["id"] == stay_id
