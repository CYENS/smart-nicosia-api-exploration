"""Webcams around Cyprus (chatbot/webcams): the committed inventory, the three providers, the
picture links' renewal against a fake clock, the routes, the entity kind and the chat tool.
Offline: Windy's answers come from tests/fixtures/windy_webcams_cy.json, captured from the real API
on 6 December 2026 and trimmed to four cameras; the clock stands just after the capture."""

from __future__ import annotations

import io
import json
import threading
import urllib.error
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from chatbot import entities as E
from chatbot import webcams
from chatbot.routes import webcams as routes
from chatbot.settings import Settings, webcams_provider
from chatbot.store import SessionStore
from chatbot.tools import ToolContext, run_tool
from chatbot.tools.base import LocationNotShared
from chatbot.web import WebError
from chatbot.webcams import Webcams, inventory, model, windy
from chatbot.webcams.windy import WindyClient

from conftest import load

NOW = datetime(2026, 12, 5, 23, 0, tzinfo=timezone.utc)  # just after the fixture was captured
FIX = load("windy_webcams_cy.json")
TROODOS = (34.9364, 32.8636)


class Clock:
    def __init__(self, t: datetime = NOW):
        self.t = t

    def __call__(self) -> datetime:
        return self.t

    def tick(self, **kw) -> None:
        self.t += timedelta(**kw)


# Not in the capture (every camera was active): a camera Windy has taken down, to try that state.
GONE = {"webcamId": 1700000001, "title": "Larnaca › South: Finikoudes", "status": "inactive", "viewCount": 15,
        "lastUpdatedOn": "2026-10-01T09:00:00.000Z", "categories": [{"id": "coast", "name": "Coast"}],
        "location": {"latitude": 34.9135, "longitude": 33.6375, "city": "Larnaca", "region": "Cyprus",
                     "country": "Cyprus", "country_code": "CY", "continent": "Asia", "continent_code": "AS"},
        "player": {"day": "https://webcams.windy.com/webcams/public/embed/player/1700000001/day"},
        "urls": {"detail": "https://windy.com/webcams/1700000001", "edit": "", "provider": ""}}


class FakeWindy:
    """Answers like Windy's API from the fixture, counting what it is asked."""

    def __init__(self, extra: list[dict] | None = None):
        self.calls: list[dict] = []
        self.fail = False
        self.extra = extra or []

    def __call__(self, url: str, params: dict) -> dict:
        self.calls.append(dict(params))
        if self.fail:
            raise WebError("api.windy.com unreachable: test")
        if "webcamIds" in params:
            ids = [int(x) for x in params["webcamIds"].split(",")]
            cams = [{"webcamId": w["webcamId"], "title": w["title"], "status": w["status"],
                     "viewCount": w["viewCount"], "lastUpdatedOn": w["lastUpdatedOn"],
                     "images": FIX["images"].get(str(w["webcamId"]), {})}
                    for w in FIX["list"]["webcams"] + self.extra if w["webcamId"] in ids]
            return {"total": len(cams), "webcams": cams}
        body = json.loads(json.dumps(FIX["list"]))
        body["webcams"] += json.loads(json.dumps(self.extra))
        body["total"] = len(body["webcams"])
        return body

    def count(self, kind: str) -> int:
        return sum(1 for p in self.calls if ("webcamIds" in p) == (kind == "pictures"))


def windy_service(tmp_path, clock=None, fetch=None, key="test-key-not-real"):
    fetch = fetch or FakeWindy()
    client = WindyClient("test-agent", fetch=fetch, key_of=lambda: key)
    wc = Webcams(Settings(), provider="windy", client=client, now=clock or Clock(), cache_dir=tmp_path, background=False,
                 height=lambda lat, lon: 1700.0 if lat > 34.9 else 30.0)
    return wc, fetch


# -- the inventory ---------------------------------------------------------------------------------------


def test_every_inventory_entry_is_complete():
    raw = json.loads(inventory.PATH.read_text(encoding="utf-8"))["cameras"]
    assert len(raw) >= 12
    ids = [c["id"] for c in raw]
    assert len(ids) == len(set(ids))
    for c in raw:
        assert inventory.check(c) == [], (c["id"], inventory.check(c))
        assert c["show"] != "image", "no picture is committed"
        assert c["show"] == "player" or c["page_url"] and c["show"] == "link"
        # Copy the page shows: no em or en dashes.
        for key in ("name", "title", "terms", "operator"):
            assert "—" not in (c[key] or "") and "–" not in (c[key] or ""), c["id"]
    windy_ids = [c["windy_id"] for c in raw if c["windy_id"]]
    assert len(windy_ids) == len(set(windy_ids)) and all(c["id"] == f"webcam-windy-{c['windy_id']}" for c in raw if c["windy_id"])


def test_check_names_what_an_entry_lacks():
    bad = inventory.check({"id": "cam 1", "lat": 40.0, "lon": 20.0, "show": "image", "shows": "sky"})
    assert any("position" in b for b in bad) and any("operator" in b for b in bad)
    assert any("never from git" in b for b in bad) and any("id like" in b for b in bad)


@pytest.mark.parametrize("title,deg", [
    ("Pera Pedi › North", 0), ("Ayia Napa › South-east: Nissi Beach", 135), ("Tala › South-west: Tsada", 225),
    ("Prastio: North-west", 315), ("Vavatsinia › North-east", 45), ("Pissouri", None),
    ("Parekklisia: Βαβατσινια", None), ("Northern Cyprus: Kyrenia", None), (None, None)])
def test_a_title_says_where_a_camera_looks(title, deg):
    assert model.heading_from_title(title) == deg


def test_the_view_cone_opens_around_the_heading():
    ring = model.cone(34.9, 32.9, 0)
    assert ring[0] == ring[-1] == [32.9, 34.9]
    assert all(p[1] > 34.9 for p in ring[1:-1])  # looking north, the arc is north of the camera


# -- the providers -------------------------------------------------------------------------------------


def test_without_a_key_the_inventory_plays_in_windys_player():
    wc = Webcams(Settings(), provider="windy", client=WindyClient("t", key_of=lambda: None), background=False)
    assert wc.mode == "curated"
    cams = wc.all()
    assert len(cams) == len(inventory.load())
    troodos = next(c for c in cams if c["id"] == "webcam-windy-1611067697")
    assert troodos["show"] == "player" and troodos["image_url"] is None and troodos["taken_at"] is None
    assert troodos["player_url"] == "https://webcams.windy.com/webcams/public/embed/player/1611067697/day"
    assert troodos["page_url"] == "https://windy.com/webcams/1611067697"
    assert troodos["status"] == "unknown" and "player" in troodos["status_label"]
    links = [c for c in cams if c["show"] == "link"]
    assert links and all(c["player_url"] is None and c["page_url"].startswith("https://") for c in links)
    s = wc.summary(cams)
    assert s["total"] == len(cams) and s["players"] + s["links"] == len(cams) and s["pictures"] == 0
    assert s["provider"] == "curated" and s["key"] is False
    assert "windy.com" in wc.credit(cams)


def test_near_sorts_by_distance_and_says_it():
    wc = Webcams(Settings(), provider="curated", background=False, height=lambda lat, lon: 1500.0)
    near = wc.near(*TROODOS, km=10)
    assert near and [c["distance_km"] for c in near] == sorted(c["distance_km"] for c in near)
    assert all(c["distance_km"] <= 10 for c in near)
    assert all(c["elevation_m"] == 1500 for c in near)
    for field in ("id", "name", "lat", "lon", "elevation_m", "heading_deg", "show", "image_url", "taken_at",
                  "player_url", "page_url", "operator", "distance_km"):
        assert field in near[0], field
    box = wc.box(34.6, 32.9, 34.8, 33.1)
    assert box and all(34.6 <= c["lat"] <= 34.8 and 32.9 <= c["lon"] <= 33.1 for c in box)


def test_the_fake_provider_draws_every_state():
    clock = Clock()
    wc = Webcams(Settings(), provider="fake", now=clock, background=False)
    cams = {c["id"]: c for c in wc.all()}
    live = cams["webcam-windy-1611067697"]
    assert live["show"] == "image" and live["status"] == "live" and live["image_url"].startswith("/api/webcams/fake/")
    assert live["player_url"] == "/api/webcams/fake/webcam-windy-1611067697/player"  # never a real player
    assert cams["webcam-windy-1656239810"]["status"] == "stale"
    assert cams["webcam-windy-1656239810"]["status_label"].startswith("Last picture 3 days ago")
    off = cams["webcam-windy-1793900316"]
    assert off["status"] == "offline" and off["show"] == "player" and off["image_url"] is None
    assert cams["webcam-skicyprus-zeus"]["show"] == "link"
    svg = wc.fake_picture("webcam-windy-1611067697", int(NOW.timestamp()))
    assert svg.startswith("<svg") and "Test picture" in svg
    assert "Test timelapse" in wc.fake_player("webcam-windy-1611067697")
    clock.tick(minutes=11)  # the fake links run out like Windy's free tier: a new one each read
    assert wc.get("webcam-windy-1611067697")["expires_at"] > live["expires_at"]
    assert Webcams(Settings(), provider="curated").fake_picture("webcam-windy-1611067697", None) is None


# -- Windy: the list once a day, pictures renewed before they run out ----------------------------------------------


def test_windy_reads_the_list_and_the_pictures_into_one_shape(tmp_path):
    wc, fetch = windy_service(tmp_path, fetch=FakeWindy([GONE]))
    cams = {c["id"]: c for c in wc.all()}
    t = cams["webcam-windy-1611067697"]
    assert t["show"] == "image" and t["image_url"] == "https://imgproxy.windy.com/_/preview/plain/current/1611067697/original.jpg?v=2"
    assert t["thumb_url"].endswith("/thumbnail/plain/current/1611067697/original.jpg?v=2") and t["image_size"] == [400, 224]
    assert t["taken_at"] == "2026-12-05T22:53:33Z" and t["status"] == "live" and t["age_words"] == "6 minutes ago"
    assert t["operator"] == "Kitas Weather"  # named from the provider page Windy gives
    assert t["operator_url"] == "https://www.kitasweather.com/troodos-jubilee-hotel-cam/"
    assert t["page_url"] == "https://windy.com/webcams/1611067697" and t["lat"] == 34.92538  # Windy's own position
    assert t["name"] == "Troodos, Jubilee Hotel" and t["place"] == "Troodos"  # the inventory's plain words
    assert t["title"] == "Limassol District: Troodos Mountains"
    assert t["elevation_m"] == 1700 and t["shows"] == "mountain"
    assert cams["webcam-windy-1671723030"]["heading_deg"] == 0 and cams["webcam-windy-1671723030"]["looking"] == "north"
    assert cams["webcam-windy-1706342674"]["operator"] == "Vassos Nissi Plage"
    napa = cams["webcam-windy-1656239810"]
    assert napa["status"] == "stale" and napa["status_label"] == "Last picture 4 hours ago"
    assert napa["operator"] == "News in Cyprus"
    gone = cams["webcam-windy-1700000001"]
    assert gone["status"] == "offline" and gone["show"] == "player"  # no picture: its player
    assert "webcam-skicyprus-zeus" in cams and cams["webcam-skicyprus-zeus"]["show"] == "link"  # the others join
    # A camera the API doesn't list isn't kept from the inventory.
    assert "webcam-windy-1736266979" not in cams
    assert fetch.count("list") == 1 and fetch.count("pictures") == 1
    assert fetch.calls[0]["countries"] == "CY" and "location" in fetch.calls[0]["include"]


def test_pictures_are_renewed_before_they_expire_and_never_more_than_every_five_minutes(tmp_path):
    clock = Clock()
    wc, fetch = windy_service(tmp_path, clock)
    first = wc.get("webcam-windy-1611067697")
    assert first["expires_at"] == "2026-12-05T23:09:30Z"  # ten minutes, less a margin
    for minute in range(1, 5):  # everyone looking shares the one read
        clock.tick(minutes=1)
        wc.get("webcam-windy-1611067697")
        wc.all()
    assert fetch.count("pictures") == 1
    clock.tick(minutes=1, seconds=1)  # five minutes on: less than five left on the links
    again = wc.get("webcam-windy-1611067697")
    assert fetch.count("pictures") == 2 and again["expires_at"] > first["expires_at"]
    # An hour of a page asking every 4 minutes: a picture link is never handed out expired.
    for _ in range(15):
        clock.tick(minutes=4)
        cam = wc.get("webcam-windy-1611067697")
        assert cam["image_url"] and model.parse_time(cam["expires_at"]) > clock.t + timedelta(minutes=4)
    assert fetch.count("list") == 1  # the list is read once a day


def test_an_expired_picture_is_never_handed_out(tmp_path):
    clock = Clock()
    wc, fetch = windy_service(tmp_path, clock)
    assert wc.get("webcam-windy-1611067697")["show"] == "image"
    fetch.fail = True
    clock.tick(minutes=12)  # the links ran out and Windy doesn't answer
    cam = wc.get("webcam-windy-1611067697")
    assert cam["image_url"] is None and cam["show"] == "player" and cam["player_url"]
    assert wc.health()["pictures_error"]


def test_the_list_is_kept_on_disk_for_a_day_without_its_pictures(tmp_path):
    clock = Clock()
    wc, fetch = windy_service(tmp_path, clock)
    wc.all()
    kept = json.loads((tmp_path / "windy_island.json").read_text(encoding="utf-8"))
    assert "token=" not in json.dumps(kept) and all("images" not in w for w in kept["webcams"])
    other, fetch2 = windy_service(tmp_path, clock)  # a restart reads the disk, not Windy
    other.all()
    assert fetch2.count("list") == 0 and fetch2.count("pictures") == 1
    clock.tick(hours=25)
    other.all()
    assert fetch2.count("list") == 1


def test_a_failing_list_falls_back_to_the_inventory(tmp_path):
    fetch = FakeWindy()
    fetch.fail = True
    wc, _ = windy_service(tmp_path, fetch=fetch)
    cams = wc.all()
    assert len(cams) == len(inventory.load()) and all(c["show"] in ("player", "link") for c in cams)
    assert "unreachable" in wc.health()["list_error"]


def test_concurrent_lookers_share_one_picture_read(tmp_path):
    clock = Clock()
    gate = threading.Event()
    base = FakeWindy()

    def slow(url, params):
        if "webcamIds" in params:
            gate.wait(2)
        return base(url, params)

    wc, _ = windy_service(tmp_path, clock, fetch=slow)
    wc._island()
    threads = [threading.Thread(target=wc.get, args=("webcam-windy-1611067697",)) for _ in range(6)]
    for t in threads:
        t.start()
    gate.set()
    for t in threads:
        t.join()
    assert base.count("pictures") == 1


def test_one_size_is_never_stretched():
    w = {"lastUpdatedOn": "2026-12-05T22:00:00.000Z", "images": {
        "current": {"preview": "https://imgproxy.windy.com/_/preview/plain/current/1/original.jpg?v=2"},
        "sizes": {"preview": {"width": 400, "height": 224}}}}
    p = windy.picture_fields(w, NOW)
    assert p["thumb_url"] == p["image_url"] and p["image_size"] == [400, 224]
    assert windy.picture_fields({"images": {}}, NOW)["image_url"] is None


def test_operators_are_named_from_the_provider_page():
    assert windy.operator_of("https://www.kitasweather.com/tsada-cam/") == "Kitas Weather"
    assert windy.operator_of("http://www.newsincyprus.com/cyprus-cams/") == "News in Cyprus"
    assert windy.operator_of("https://example.org/cam") == "example.org"
    assert windy.operator_of("") == "A Windy.com contributor"


def test_the_key_goes_in_the_header_and_never_in_an_error(monkeypatch):
    seen = {}

    def urlopen(req, timeout):
        seen["key"] = req.get_header("X-windy-api-key")
        seen["url"] = req.full_url
        raise urllib.error.HTTPError(req.full_url, 401, "Unauthorized", {}, io.BytesIO(b"bad key"))

    monkeypatch.setattr(windy.urllib.request, "urlopen", urlopen)
    client = WindyClient("ua", key_of=lambda: "s3cret-key", interval_s=0)
    with pytest.raises(WebError) as e:
        client.island()
    assert seen["key"] == "s3cret-key" and "s3cret" not in seen["url"]
    assert "s3cret" not in str(e.value) and "refused the key" in str(e.value)


def test_the_provider_follows_the_key():
    assert webcams_provider({}) == "curated"
    assert webcams_provider({"WINDY_WEBCAMS_API_KEY": "x"}) == "windy"
    assert webcams_provider({"WINDY_WEBCAMS_KEY": "x"}) == "windy"  # the older name, still accepted
    assert webcams_provider({"WINDY_API_KEY": "x"}) == "curated"  # another Windy product's key: never used
    assert webcams_provider({"WINDY_WEBCAMS_API_KEY": "x", "CHATBOT_WEBCAMS": "fake"}) == "fake"


def test_the_key_is_read_by_its_name_then_the_older_one(monkeypatch):
    for name in ("WINDY_WEBCAMS_API_KEY", "WINDY_WEBCAMS_KEY", "WINDY_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("WINDY_API_KEY", "other-product")
    assert windy.key() is None
    monkeypatch.setenv("WINDY_WEBCAMS_KEY", "older")
    assert windy.key() == "older"
    monkeypatch.setenv("WINDY_WEBCAMS_API_KEY", "named")
    assert windy.key() == "named"
    assert webcams_provider({"CHATBOT_WEBCAMS": "nonsense"}) == "curated"


# -- the routes -----------------------------------------------------------------------------------------------


@pytest.fixture
def api_client():
    def make(wc):
        app = FastAPI()
        app.include_router(routes.router)
        app.state.agent = SimpleNamespace(webcams=wc)
        return TestClient(app)
    return make


def test_the_list_route_and_its_near_shape(api_client):
    c = api_client(Webcams(Settings(), provider="fake", background=False))
    body = c.get("/api/webcams").json()
    assert body["provider"] == "fake" and body["summary"]["total"] == len(body["webcams"]) and body["credit"]
    near = c.get("/api/webcams", params={"near": "34.9364,32.8636", "km": 10, "limit": 3})
    assert near.status_code == 200 and near.headers["cache-control"] == "no-store"
    cams = near.json()["webcams"]
    assert 0 < len(cams) <= 3 and cams[0]["distance_km"] <= cams[-1]["distance_km"]
    for field in ("id", "name", "lat", "lon", "elevation_m", "heading_deg", "show", "image_url", "taken_at",
                  "player_url", "page_url", "operator", "distance_km"):
        assert field in cams[0]
    assert c.get("/api/webcams", params={"near": "abc"}).status_code == 400
    box = c.get("/api/webcams", params={"bbox": "32.8,34.85,32.9,34.95"}).json()["webcams"]
    assert box and all(34.85 <= x["lat"] <= 34.95 for x in box)


def test_one_webcam_route(api_client):
    c = api_client(Webcams(Settings(), provider="fake", background=False))
    one = c.get("/api/webcams/webcam-windy-1611067697").json()
    assert one["webcam"]["id"] == "webcam-windy-1611067697" and one["credit"]
    assert c.get("/api/webcams/webcam-nowhere").status_code == 404
    assert c.get("/api/webcams/not a cam").status_code == 400
    pic = c.get("/api/webcams/fake/webcam-windy-1611067697.svg", params={"t": int(NOW.timestamp())})
    assert pic.status_code == 200 and pic.headers["content-type"].startswith("image/svg+xml")
    assert c.get("/api/webcams/fake/webcam-windy-1611067697/player").status_code == 200
    real = api_client(Webcams(Settings(), provider="curated", background=False))
    assert real.get("/api/webcams/fake/webcam-windy-1611067697.svg").status_code == 404


# -- the entity kind -----------------------------------------------------------------------------------------


@pytest.fixture
def ents():
    e = E.Entities(None)
    e.webcams = Webcams(Settings(), provider="fake", background=False, height=lambda lat, lon: 1720.4)
    return e


def test_a_webcam_is_an_entity(ents):
    e = ents.get("webcam-windy-1611067697")
    assert e["kind"] == "webcam" and e["kind_label"] == "Webcam" and e["center"] == [32.87735, 34.92538]
    assert e["state"]["value"] == "live" and e["state"]["tone"] == "live"
    attrs = {a["label"]: a["value"] for a in e["attributes"]}
    assert attrs["Height"] == "1,720 m above the sea" and attrs["Shows"] == "Mountain"
    rel = {r["relation"]: r for r in e["relations"]}
    assert rel["forecast"]["id"] == "fc-34.92538-32.87735" and rel["forecast"]["kind"] == "forecast"
    assert rel["nearby"]["kind"] == "webcam"
    assert e["webcam"]["image_url"] and E.public(e)["webcam"]["show"] == "image"
    m = E.for_model(e)
    assert "never describe" in m["webcam"]["note"] and "image_url" not in json.dumps(m)
    looks = ents.get("webcam-windy-1671723030")
    assert {a["label"]: a["value"] for a in looks["attributes"]}["Looks"] == "To the north"


def test_a_webcam_at_another_moment_says_it_is_live(ents):
    e = ents.get("webcam-windy-1611067697")
    then = E.AT_RESOLVERS["webcam"](ents, e, NOW - timedelta(days=1))
    assert then["moment"]["applies"] is False and "now only" in then["moment"]["note"]
    assert then["state"]["as_of"] is None and e["state"]["as_of"]  # no "reported" time for another moment


def test_search_finds_webcams(ents):
    hits = ents.search("webcam troodos")
    assert hits and all(h["kind"] == "webcam" for h in hits[:3]) and hits[0]["group"] == "Webcams"
    assert any(h["id"] == "webcam-windy-1611067697" for h in hits)
    with pytest.raises(E.EntityNotFound):
        ents.get("webcam-nowhere")


# -- the tool --------------------------------------------------------------------------------------------------------


def ctx_with(wc, events, location=None):
    return ToolContext(Settings(), None, SimpleNamespace(ready=False, geocode=lambda q: [], overture=None), None,
                       SessionStore(), events.append, "c1", user_location=location, webcams=wc)


def test_find_webcams_near_a_place_draws_them_and_puts_a_card_under_the_answer():
    events: list[dict] = []
    ctx = ctx_with(Webcams(Settings(), provider="fake", background=False), events)
    res, err = run_tool(ctx, "find_webcams", {"place": "Troodos", "km": 10})
    assert not err, res
    assert res["around"] == "Troodos" and res["count"] >= 4 and res["layer_ref"] and res["data_ref"]
    first = res["under_your_answer"][0]
    assert first["km"] is not None and first["taken"] and "never what it shows" in res["pictures"]
    kinds = [(e["type"], e.get("action")) for e in events]
    assert ("ui", "show_layer") in kinds and ("ui", "webcams") in kinds
    card = next(e for e in events if e.get("action") == "webcams")
    assert card["ids"] == [c["id"] for c in res["under_your_answer"]] and card["credit"]
    layer = ctx.store.layers[res["layer_ref"]]
    assert layer["meta"]["webcams"]["ids"] and "windy_webcams" in layer["meta"]["sources"]
    rows = ctx.store.datasets[res["data_ref"]]["rows"]
    assert {"id", "distance_km", "elevation_m", "status", "taken"} <= set(rows[0])


def test_find_webcams_without_a_key_says_they_play_in_windys_player():
    events: list[dict] = []
    ctx = ctx_with(Webcams(Settings(), provider="curated", background=False), events)
    res, err = run_tool(ctx, "find_webcams", {"place": "Limassol", "shows": "coast"})
    assert not err, res
    assert all(c["shows"] == "coast" for c in res["under_your_answer"])
    assert all(c["taken"] is None for c in res["under_your_answer"]) and "Windy's own" in res["pictures"]


def test_find_webcams_far_from_any_says_so_and_offers_the_nearest():
    events: list[dict] = []
    ctx = ctx_with(Webcams(Settings(), provider="fake", background=False), events)
    res, err = run_tool(ctx, "find_webcams", {"lat": 35.33, "lon": 33.32, "km": 5})  # Kyrenia: none there
    assert not err and "No webcam within 5 km" in res["note"] and len(res["under_your_answer"]) <= 3


def test_find_webcams_for_the_whole_island_and_my_location():
    events: list[dict] = []
    wc = Webcams(Settings(), provider="fake", background=False)
    res, err = run_tool(ctx_with(wc, events), "find_webcams", {"shows": "ski_slope"})
    assert not err and res["around"] == "Cyprus" and all(c["shows"] == "ski_slope" for c in res["under_your_answer"])
    res, err = run_tool(ctx_with(wc, events), "find_webcams", {"place": "my location"})
    assert err and "_actions" in res
    res, err = run_tool(ctx_with(wc, [], {"lat": 34.68, "lon": 33.04, "source": "gps", "accuracy_m": 10}),
                        "find_webcams", {"place": "my location", "km": 5})
    assert not err and res["around"] == "your location"
    assert issubclass(LocationNotShared, Exception)
