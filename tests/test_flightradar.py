"""Offline tests for the Flightradar24 feed (chatbot/sky/flightradar.py): parsing the bounds feed
and a flight's details from real captured responses, the shared throttle, the backoff, the
automatic fallback to adsb.lol, replay from the memory, the flight card and the tools."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from chatbot import overview
from chatbot.entities import Entities
from chatbot.memory import Memory
from chatbot.routes import sky as sky_routes
from chatbot.routes import sources as sources_routes
from chatbot.settings import Settings
from chatbot.sky import SkyService
from chatbot.sky.aircraft import ADSB_URL, AircraftTracker, parse_fr24
from chatbot.sky.entities import altitude_color, merge_trail
from chatbot.sky.flightradar import (
    BLOCKED_S,
    BOUNDS_MIN_S,
    DETAILS_TTL_S,
    FeedShapeError,
    FlightRadar,
    AIRPORTS_MIN_S,
    airports_url,
    bounds_url,
    parse_details,
    parse_feed,
)
from chatbot.store import SessionStore
from chatbot.tools import ToolContext, run_tool
from chatbot.web import WebError

FIX = Path(__file__).resolve().parent / "fixtures" / "sky"
BOUNDS = json.loads((FIX / "fr24_bounds_cyprus.json").read_text(encoding="utf-8"))
DETAILS = json.loads((FIX / "fr24_details_cyp121.json").read_text(encoding="utf-8"))
ADSB = json.loads((FIX / "adsb_nicosia.json").read_text(encoding="utf-8"))
# Every flight to or from Larnaca and Paphos, wherever it was (captured 22:21 on 30 November).
AIRPORT_FLIGHTS = json.loads((FIX / "fr24_airports_lca_pfo.json").read_text(encoding="utf-8"))
# The moment the bounds fixture was captured (its newest position is 1796066443).
NOW = datetime.fromtimestamp(1796066450, tz=timezone.utc)


class Feeds:
    """Fake Flightradar24 and adsb.lol, counting requests; `fr24_error` blocks Flightradar24."""

    def __init__(self):
        self.fr24_error: Exception | None = None
        self.fr24_payload: object = BOUNDS
        self.urls: list[str] = []

    def fr24(self, url: str):
        self.urls.append(url)
        if self.fr24_error is not None:
            raise self.fr24_error
        if "clickhandler" in url:
            if "flight=42caa24a" not in url:
                raise WebError("data-live.flightradar24.com answered HTTP 404: no such flight")
            return DETAILS
        if "callsign=" in url or "flight=" in url and "clickhandler" not in url:
            field, code = url.split("?", 1)[1].split("&", 1)[0].split("=")
            col = 16 if field == "callsign" else 13
            # Like the real feed, a code matches the start of a callsign or number.
            found = {k: v for k, v in AIRPORT_FLIGHTS.items() if isinstance(v, list) and v[col].startswith(code)}
            return {"full_count": 1, "version": 4, **found}
        if "airport=" in url:
            assert url == airports_url()
            return AIRPORT_FLIGHTS
        assert url == bounds_url()
        return self.fr24_payload

    def adsb(self, url: str):
        assert url == ADSB_URL
        self.urls.append(url)
        return ADSB

    def count(self, part: str) -> int:
        return sum(1 for u in self.urls if part in u)


def make(tmp_path, *, enabled=True, memory=None, cache=True):
    clock = [NOW]
    feeds = Feeds()
    fr = FlightRadar(feeds.fr24, cache_dir=tmp_path if cache else None, enabled=enabled,
                     clock=lambda: clock[0].timestamp())
    tracker = AircraftTracker(feeds.adsb, memory=memory, now=lambda: clock[0], fr24=fr)
    return tracker, fr, feeds, clock


# -- Parsing ------------------------------------------------------------------------------------


def test_bounds_url_covers_cyprus():
    url = bounds_url()
    assert url.startswith("https://data-cloud.flightradar24.com/zones/fcgi/feed.js?bounds=36.20,33.50,31.50,35.50&")
    assert "gnd=1" in url and "air=1" in url


def test_parse_feed_fixture():
    items = parse_fr24(BOUNDS, NOW)
    assert len(items) == 11
    by = {a["fr24_id"]: a for a in items}
    cy = by["42caa24a"]
    assert cy["id"] == "ac-4c80a6" and cy["hex"] == "4c80a6"
    assert cy["callsign"] == "CYP121" and cy["flight_number"] == "CY121"
    assert (cy["origin"], cy["destination"]) == ("BEY", "LCA")
    assert cy["type"] == "BCS3" and cy["family"] == "narrow"
    assert cy["registration"] == "5B-DEF" and cy["airline"] == "CYP"
    assert cy["altitude_ft"] == 23525 and cy["on_ground"] is False
    assert cy["vertical_rate_fpm"] == 1216 and cy["track_deg"] == 318
    assert cy["ground_speed_kt"] == 389 and cy["speed_kmh"] == pytest.approx(720.4, abs=0.1)
    assert cy["squawk"] is None  # empty in the feed
    assert cy["feed"] == "flightradar24" and cy["seen_s"] == 7
    assert by["42c8f9d2"]["family"] == "wide"  # an A400M
    # Sorted airborne first, nearest Nicosia first.
    dists = [a["distance_km"] for a in items]
    assert dists == sorted(dists)


def test_parse_feed_ground_and_missing_hex():
    row = ["", 34.87, 33.62, 120, 0, 3, "", "F-LCLK1", "A320", "5B-DCN", 1796066440, "LCA", "ATH",
           "CY332", 1, 0, "CYP332", 0, "CYP"]
    items = parse_feed({"full_count": 1, "version": 4, "abc123ff": row}, NOW)
    assert items[0]["on_ground"] is True and items[0]["altitude_ft"] == 0
    assert items[0]["hex"] == "~abc123ff" and items[0]["id"] == "ac-~abc123ff"
    assert items[0]["vertical_rate_fpm"] is None
    assert parse_feed({"full_count": 0, "version": 4}, NOW) == []  # a quiet sky is not an error


@pytest.mark.parametrize("payload", [
    "<html>Just a moment...</html>",
    {"error": "blocked"},
    {"full_count": 3, "version": 5, "a1": [1, 2], "a2": [3], "a3": {"lat": 1}},
    {"full_count": 2, "version": 5, "a1": ["x"] * 19, "a2": ["y"] * 19},
])
def test_parse_feed_changed_shape_raises(payload):
    with pytest.raises(FeedShapeError):
        parse_feed(payload, NOW)


def test_parse_details_fixture():
    d = parse_details(DETAILS)
    assert d["fr24_id"] == "42caa24a" and d["flight_number"] == "CY121" and d["callsign"] == "CYP121"
    assert d["airline_name"] == "Cyprus Airways" and d["airline_icao"] == "CYP"
    assert d["model"] == "Airbus A220-300" and d["registration"] == "5B-DEF" and d["hex"] == "4c80a6"
    assert d["origin"]["iata"] == "BEY" and "Beirut" in d["origin"]["name"]
    assert d["destination"]["iata"] == "LCA" and d["destination"]["name"] == "Larnaca International Airport"
    assert d["destination"]["lat"] == pytest.approx(34.875, abs=0.01)
    assert len(d["trail"]) == 241
    times = [p[3] for p in d["trail"]]
    assert times == sorted(times)  # oldest first, though the feed lists newest first
    assert d["estimated_arrival"] == 1796067437
    with pytest.raises(FeedShapeError):
        parse_details({"result": None})


def test_altitude_scale():
    assert altitude_color(0, True) == "#8798b0"
    assert altitude_color(0) == "#4ade80"
    assert altitude_color(45000) == "#f472b6"
    assert altitude_color(7000) not in ("#2dd4bf", "#38bdf8")  # interpolated between stops


# -- Throttle, backoff and fallback -------------------------------------------------------------


def test_one_bounds_request_per_throttle_however_many_readers(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path)
    for _ in range(20):  # twenty pages, tools and inspectors asking at once
        snap = tracker.snapshot()
    assert snap["feed"] == "flightradar24" and snap["count"] - snap["far"] >= 11
    assert feeds.count("bounds=") == 1
    clock[0] = NOW + timedelta(seconds=BOUNDS_MIN_S - 1)
    tracker.snapshot()
    assert feeds.count("bounds=") == 1
    clock[0] = NOW + timedelta(seconds=BOUNDS_MIN_S + 0.5)
    tracker.snapshot()
    assert feeds.count("bounds=") == 2
    # The client itself refuses to ask twice inside the throttle, whoever calls it.
    payload, read_at = fr.feed()
    assert feeds.count("bounds=") == 2 and payload is BOUNDS
    assert feeds.count("adsb.lol") == 0


def test_fallback_to_adsb_when_blocked_then_back(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path)
    feeds.fr24_error = WebError("data-cloud.flightradar24.com answered HTTP 403: Forbidden")
    snap = tracker.snapshot()
    assert snap["status"] == "live" and snap["feed"] == "adsb_lol" and snap["count"] == 4
    assert "403" in snap["fallback_reason"]
    assert snap["coverage_note"].startswith("Community")
    assert fr.blocked_until == pytest.approx(NOW.timestamp() + BLOCKED_S)
    assert feeds.count("bounds=") == 1 and feeds.count("adsb.lol") == 1

    # During the pause Flightradar24 is not asked at all; adsb.lol keeps answering every 30 s.
    clock[0] = NOW + timedelta(seconds=31)
    snap = tracker.snapshot()
    assert snap["feed"] == "adsb_lol" and feeds.count("bounds=") == 1 and feeds.count("adsb.lol") == 2

    # After the pause it tries again, and takes over when it answers.
    feeds.fr24_error = None
    clock[0] = NOW + timedelta(seconds=BLOCKED_S + 1)
    snap = tracker.snapshot()
    assert snap["feed"] == "flightradar24" and snap["fallback_reason"] is None
    assert feeds.count("bounds=") == 2


def test_fallback_when_feed_changes_shape_and_backoff_grows(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path)
    feeds.fr24_payload = {"error": "new api"}
    snap = tracker.snapshot()
    assert snap["feed"] == "adsb_lol" and "usual fields" in snap["fallback_reason"]
    first_pause = fr.blocked_until - NOW.timestamp()
    clock[0] = NOW + timedelta(seconds=first_pause + 1)
    tracker.snapshot()
    second_pause = fr.blocked_until - clock[0].timestamp()
    assert second_pause == pytest.approx(first_pause * 2)


def test_switched_off_never_asks(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path, enabled=False)
    snap = tracker.snapshot()
    assert snap["feed"] == "adsb_lol" and "switched off" in snap["fallback_reason"]
    assert feeds.count("flightradar24") == 0
    assert fr.health() == {"enabled": False}


def test_both_feeds_down_is_unavailable(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path)
    feeds.fr24_error = WebError("data-cloud.flightradar24.com answered HTTP 429: slow down")
    tracker.fetch_json = lambda url: (_ for _ in ()).throw(WebError("api.adsb.lol unreachable"))
    snap = tracker.snapshot()
    assert snap["status"] == "unavailable" and snap["aircraft"] == []
    assert "429" in snap["fallback_reason"]


# -- Details on demand -------------------------------------------------------------------------


def test_details_cached_per_flight_and_on_disk(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path)
    assert fr.details("42caa24a")["flight_number"] == "CY121"
    assert fr.details("42caa24a")["flight_number"] == "CY121"
    assert feeds.count("clickhandler") == 1
    assert fr.details("not an id!") is None and fr.details(None) is None

    # A restart reads the same flight from the disk cache within its lifetime.
    fr2 = FlightRadar(feeds.fr24, cache_dir=tmp_path, clock=lambda: clock[0].timestamp())
    assert fr2.details("42caa24a")["airline_name"] == "Cyprus Airways"
    assert feeds.count("clickhandler") == 1

    clock[0] = NOW + timedelta(seconds=DETAILS_TTL_S + 1)
    fr.details("42caa24a")
    assert feeds.count("clickhandler") == 2


def test_details_not_asked_while_paused(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path, cache=False)
    feeds.fr24_error = WebError("data-live.flightradar24.com answered HTTP 403: Forbidden")
    assert fr.details("42caa24a") is None
    assert fr.details("42caa24a") is None
    assert feeds.count("clickhandler") == 1


def test_merge_trail_details_then_live():
    ac = {"lon": 34.6, "lat": 34.7, "altitude_ft": 24000,
          "trail": [[34.55, 34.65, 23000, 1796066000], [34.58, 34.68, 23500, 1796066500]]}
    d = parse_details(DETAILS)
    trail, src = merge_trail(d, ac)
    assert src == "details" and len(trail) == 241 + 1 + 1  # the details, one newer live point, here
    assert trail[-1] == [34.6, 34.7, 24000]
    live, src = merge_trail(None, ac)
    assert src == "live" and len(live) == 3


# -- Replay, the flight card, the tool and the routes -------------------------------------------


def test_recorded_and_replayed_with_routes_and_trails(tmp_path):
    mem = Memory(tmp_path / "mem.duckdb", record=False)
    # An older memory, from before Flightradar24, gains the new columns on the first write.
    with mem.writing() as con:
        con.execute("""CREATE TABLE aircraft_positions (
            hex VARCHAR NOT NULL, reported_ts TIMESTAMPTZ NOT NULL, callsign VARCHAR,
            registration VARCHAR, aircraft_type VARCHAR, lat DOUBLE NOT NULL, lon DOUBLE NOT NULL,
            altitude_ft INTEGER, speed_kmh DOUBLE, track_deg DOUBLE, vertical_rate_fpm INTEGER,
            on_ground BOOLEAN, squawk VARCHAR, recorded_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (hex, reported_ts))""")
    tracker, fr, feeds, clock = make(tmp_path, memory=mem)
    tracker.snapshot()
    # A later position of CY121, read 20 s on.
    moved = json.loads(json.dumps(BOUNDS))
    row = moved["42caa24a"]
    row[1], row[2], row[10], row[4] = 34.73, 34.60, row[10] + 20, 22000
    feeds.fr24_payload = moved
    clock[0] = NOW + timedelta(seconds=20)
    live = tracker.snapshot()
    cy_live = next(a for a in live["aircraft"] if a["fr24_id"] == "42caa24a")
    assert len(cy_live["trail"]) == 2  # the short live trail

    rec = tracker.at(NOW + timedelta(seconds=25))
    assert rec["status"] == "recorded" and rec["feed"] == "flightradar24"
    assert sum(1 for a in rec["aircraft"] if not a["far"]) == 11
    cy = next(a for a in rec["aircraft"] if a["id"] == "ac-4c80a6")
    assert (cy["origin"], cy["destination"], cy["flight_number"]) == ("BEY", "LCA", "CY121")
    assert cy["altitude_ft"] == 22000 and len(cy["trail"]) == 2
    assert tracker.latest_recorded("ac-4c80a6")["destination"] == "LCA"


def _service(tmp_path):
    feeds = Feeds()
    mem = Memory(tmp_path / "mem.duckdb", record=False)
    sky = SkyService(Settings(), memory=mem, fetch_json=feeds.adsb, fetch_fr24=feeds.fr24,
                     fetch_text=lambda url: (_ for _ in ()).throw(WebError("offline")),
                     now=lambda: NOW, cache_dir=tmp_path)
    ents = Entities(None, places=None, dls=None, registers=None, memory=mem)
    ents.sky = sky
    return sky, ents, feeds, mem


def test_flight_card_reads_details_only_when_opened(tmp_path):
    sky, ents, feeds, mem = _service(tmp_path)
    sky.aircraft.snapshot()
    assert feeds.count("clickhandler") == 0  # the map never reads details
    e = ents.get("ac-4c80a6")
    assert feeds.count("clickhandler") == 1
    ac = e["aircraft"]
    assert e["name"] == "CY121" and "Cyprus Airways" in e["subtitle"]
    assert ac["origin"]["name"].startswith("Beirut") and ac["destination"]["iata"] == "LCA"
    assert ac["model"] == "Airbus A220-300" and ac["registration"] == "5B-DEF"
    assert ac["vertical_rate_fpm"] == 1216 and ac["feed"] == "flightradar24"
    assert ac["trail_from"] == "details" and len(ac["trail"]) >= 242
    assert ac["estimated_arrival"]
    # What a Flightradar24-like card shows: the photo and its credit, times in each airport's
    # zone, the airframe's country and recent flights, the altitude and speed profile, the source.
    assert ac["photo"]["src"].startswith("https://") and ac["photo"]["credit"] == "Chow Kin Hei - AHKGAP"
    assert ac["origin"]["tz"] == "Asia/Beirut" and ac["destination"]["tz_abbr"] == "EET"
    assert ac["times"]["actual_departure"] == 1796065571 and ac["times"]["estimated_arrival"] == 1796067437
    assert ac["registration_country"] == "Cyprus"
    assert [f["flight_number"] for f in ac["recent_flights"]][:2] == ["CY120", "CY381"]
    assert 100 <= len(ac["profile"]) <= 160 and ac["profile"][-1][1] == 23525
    assert all(p[0] >= q[0] for p, q in zip(ac["profile"][1:], ac["profile"]))
    assert ac["data_source"] == "Multilateration (MLAT)"
    assert e["sources"][0]["source"] == "flightradar24"
    txt = json.dumps(e)
    assert "—" not in txt and "–" not in txt


def test_tool_arrivals_and_nearest(tmp_path):
    sky, ents, feeds, mem = _service(tmp_path)
    ctx = ToolContext(Settings(), SimpleNamespace(now=lambda: NOW), None, None, SessionStore(),
                      lambda e: None, "conv1", memory=mem, sky=sky)
    res, err = run_tool(ctx, "get_sky", {"what": "aircraft", "airport": "LCA", "direction": "arriving"})
    assert not err, res
    items = res["aircraft"]["items"]
    assert {i["flight_number"] for i in items} >= {"CY121", "W61791", "A9773", "RJ135"}
    assert all(i["destination"] == "LCA" for i in items)
    d = [i["distance_to_airport_km"] for i in items]
    assert d == sorted(d)
    assert res["aircraft"]["feed"] == "flightradar24"
    assert ctx.store.layers[res["layer_ref"]]["meta"]["sources"][0] == "flightradar24"
    rows = ctx.store.datasets[res["data_ref"]]["rows"]
    assert {"origin", "destination", "airline", "vertical_rate_fpm"} <= set(rows[0])

    res2, err2 = run_tool(ctx, "get_sky", {"what": "aircraft", "near_lat": 34.71, "near_lon": 34.63,
                                           "within_km": 30, "include_ground": False})
    assert not err2, res2
    assert res2["aircraft"]["items"][0]["flight_number"] == "CY121"
    assert res2["aircraft"]["nearest_route"]["to"] == "Larnaca International Airport"


def test_route_and_sources_name_the_live_feed(tmp_path, monkeypatch):
    sky, ents, feeds, mem = _service(tmp_path)
    fake_agent = SimpleNamespace(
        settings=Settings(), city=SimpleNamespace(now=lambda: NOW), places=SimpleNamespace(ready=True),
        mobility=None, memory=mem, sky=sky, entities=ents,
        registers=SimpleNamespace(ready=True, fetched_at=0.0, sources=None),
    )
    monkeypatch.setattr(overview, "_cache", {})
    # Just the two routers, without the full app's start-up warm-ups (they would race the memory).
    bare = FastAPI()
    bare.include_router(sky_routes.router)
    bare.include_router(sources_routes.router)
    bare.state.agent = fake_agent
    with TestClient(bare) as client:
        body = client.get("/api/sky/aircraft").json()
        assert body["feed"] == "flightradar24" and body["feed_label"] == "Flightradar24"
        assert body["count"] - body["far"] >= 11 and "retry_at" not in body
        assert body["aircraft"][0]["trail"]
        by_id = {s["id"]: s for s in client.get("/api/sources").json()["sources"]}
        fr = by_id["flightradar24"]
        assert fr["status"]["state"] == "live"
        assert "Proprietary" in fr["licence"]
        assert by_id["adsb_lol"]["status"]["state"] == "waiting"

        # Blocked: the route says adsb.lol answered, and the sources page says why.
        feeds.fr24_error = WebError("data-cloud.flightradar24.com answered HTTP 403: Forbidden")
        sky.aircraft._last = None
        sky.flightradar._payload = None
        sky.flightradar._last_request = float("-inf")
        body = client.get("/api/sky/aircraft").json()
        assert body["feed"] == "adsb_lol" and "403" in body["fallback_reason"]
        by_id = {s["id"]: s for s in client.get("/api/sources").json()["sources"]}
        assert by_id["flightradar24"]["status"]["state"] == "stale"
        assert by_id["adsb_lol"]["status"]["state"] == "live"
        for sid in ("flightradar24", "adsb_lol"):
            txt = json.dumps(by_id[sid])
            assert "—" not in txt and "–" not in txt and "--" not in txt


def test_ctrl_k_finds_a_flight_by_route_and_number(tmp_path):
    sky, ents, feeds, mem = _service(tmp_path)
    sky.aircraft.snapshot()
    for q in ("BEY LCA", "BEY to LCA", "BEY -> LCA", "bey-lca", "CY121", "CYP121", "5B-DEF"):
        hits = [h for h in ents.search(q) if h["kind"] == "aircraft"]
        assert hits and hits[0]["id"] == "ac-4c80a6", q
    hit = next(h for h in ents.search("CY121") if h["kind"] == "aircraft")
    assert hit["name"] == "CY121" and hit["detail"].startswith("BEY to LCA")


def test_search_reads_flights_in_the_background_when_the_layer_is_off(tmp_path):
    import time as _time

    sky, ents, feeds, mem = _service(tmp_path)
    assert not [h for h in ents.search("CY121") if h["kind"] == "aircraft"]  # never waits
    for _ in range(50):
        if sky.aircraft._last:
            break
        _time.sleep(0.05)
    assert [h for h in ents.search("CY121") if h["kind"] == "aircraft"]
    assert feeds.count("bounds=") == 1


def test_ctrl_k_finds_every_flight_heading_to_an_airport(tmp_path):
    sky, ents, feeds, mem = _service(tmp_path)
    sky.aircraft.snapshot()
    to_lca = {"CY121", "W61791", "A9773", "RJ135"}
    by_name = {a.get("flight_number") or a["callsign"]: a for a in sky.aircraft.snapshot()["aircraft"]}
    for q in ("to LCA", "arriving Larnaka", "landing LCA"):
        names = [h["name"] for h in ents.search(q) if h["kind"] == "aircraft"]
        assert set(names) >= to_lca, q
        # Arrivals match the whole phrase and come first; any departures after them.
        dest = [by_name[n]["destination"] == "LCA" for n in names]
        assert dest == sorted(dest, reverse=True), q
    assert len({h["name"] for h in ents.search("Larnaca") if h["kind"] == "aircraft"}) > len(to_lca)
    # Leaving an airport is found by its own words, not mixed into the arrivals.
    assert {h["name"] for h in ents.search("from ECN") if h["kind"] == "aircraft"} == {"PC1877"}
    assert {h["name"] for h in ents.search("Ercan departures") if h["kind"] == "aircraft"} == {"PC1877"}
    # Paphos arrivals come from the airports request, from Budapest and Krakow.
    pfo = [h["name"] for h in ents.search("to Pafos") if h["kind"] == "aircraft"]
    assert pfo and by_name[pfo[0]]["destination"] == "PFO"


def test_every_flight_to_or_from_larnaca_and_paphos_wherever_it_is(tmp_path):
    tracker, fr, feeds, clock = make(tmp_path)
    snap = tracker.snapshot()
    far = [a for a in snap["aircraft"] if a["far"]]
    assert snap["airports"] == ["LCA", "PFO"] and snap["far"] == len(far) > 0
    wzz = next(a for a in snap["aircraft"] if a["callsign"] == "WZZ5668")
    assert (wzz["flight_number"], wzz["origin"], wzz["destination"], wzz["far"]) == ("W64666", "BCN", "LCA", True)
    assert any(a["destination"] == "PFO" for a in far) and any(a["origin"] == "LCA" for a in far)
    # Flights already in the box aren't counted twice.
    ids = [a["id"] for a in snap["aircraft"]]
    assert len(ids) == len(set(ids))
    assert all(not a["far"] for a in snap["aircraft"][:11])  # the island's first
    # The airports request is read at most every 30 s, the box every 12 s.
    clock[0] = NOW + timedelta(seconds=13)
    tracker.snapshot()
    assert feeds.count("bounds=") == 2 and feeds.count("airport=") == 1
    clock[0] = NOW + timedelta(seconds=AIRPORTS_MIN_S + 1)
    tracker.snapshot()
    assert feeds.count("airport=") == 2


def test_no_airports_setting_reads_the_box_only(tmp_path):
    feeds = Feeds()
    fr = FlightRadar(feeds.fr24, cache_dir=None, clock=lambda: NOW.timestamp(), airports=())
    tracker = AircraftTracker(feeds.adsb, now=lambda: NOW, fr24=fr)
    snap = tracker.snapshot()
    assert snap["far"] == 0 and snap["count"] == 11 and feeds.count("airport=") == 0


def test_ctrl_k_finds_a_far_flight_by_code_and_route(tmp_path):
    sky, ents, feeds, mem = _service(tmp_path)
    sky.aircraft.snapshot()
    for q in ("WZZ5668", "W64666", "BCN LCA", "BCN -> LCA", "HA-LXM"):
        hits = [h for h in ents.search(q) if h["kind"] == "aircraft"]
        assert hits and hits[0]["name"] == "W64666", q
    # Leaving Larnaca, wherever they are now.
    names = {h["name"] for h in ents.search("from LCA") if h["kind"] == "aircraft"}
    assert len(names) >= 4


def test_find_a_flight_anywhere_by_callsign_or_number(tmp_path):
    from chatbot.sky.flightradar import flight_code

    assert [flight_code(x) for x in ("wzz 5668", "W6-4666", "Larnaca", "5B-DEF", "LCA")] == [
        "WZZ5668", "W64666", None, None, None]
    sky, ents, feeds, mem = _service(tmp_path)
    fr = sky.flightradar
    fr.airports_url = None  # only the island's box, so this flight is nowhere else
    sky.aircraft.snapshot()
    assert not [h for h in ents.search("WZZ5668") if h["kind"] == "aircraft"]
    found = sky.aircraft.find("WZZ5668")
    assert [a["flight_number"] for a in found] == ["W64666"] and feeds.count("callsign=WZZ5668") == 1
    # By flight number, asking flight= first.
    assert sky.aircraft.find("W64666")[0]["callsign"] == "WZZ5668" and feeds.count("flight=W64666") == 1
    # Cached: asking again inside the TTL sends nothing.
    sky.aircraft.find("WZZ5668")
    assert feeds.count("callsign=WZZ5668") == 1
    # The inspector can open it, and the layer carries it while it is followed.
    e = ents.get(found[0]["id"])
    assert e["aircraft"]["origin"]["iata"] == "BCN" and e["aircraft"]["destination"]["iata"] == "LCA"
    snap = sky.aircraft.with_followed(sky.aircraft.snapshot(), "WZZ5668")
    assert snap["followed"] == [found[0]["id"]]
    # Only exact matches: WZZ5 matches the start of WZZ5668 in the feed, but isn't that flight.
    assert sky.aircraft.find("WZZ5") == []
    # A code that finds nothing is remembered for a minute.
    assert sky.aircraft.find("ZZZ999") == []
    sky.aircraft.find("ZZZ999")
    assert feeds.count("ZZZ999") == 2  # callsign= then flight=, once


def test_find_route(tmp_path, monkeypatch):
    sky, ents, feeds, mem = _service(tmp_path)
    bare = FastAPI()
    bare.include_router(sky_routes.router)
    bare.state.agent = SimpleNamespace(sky=sky)
    with TestClient(bare) as client:
        body = client.get("/api/sky/find", params={"q": "wzz 5668"}).json()
        assert body["status"] == "found" and body["aircraft"][0]["origin"] == "BCN"
        assert client.get("/api/sky/find", params={"q": "Larnaca"}).status_code == 400
        assert client.get("/api/sky/find", params={"q": "ZZZ999"}).json()["status"] == "none"
