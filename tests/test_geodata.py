import gzip
import io
import json
import socket
import time
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from chatbot import geodata_download as downloads
from chatbot.geodata import MAX_BYTES, MAX_FEATURES, MAX_VERTICES
from chatbot.geodata_import import convert
from chatbot.settings import Settings
from chatbot.store import SessionStore, point
from chatbot.tools import ToolContext, ToolError, run_tool
from chatbot.tools import geodata as tools
from geodata_browser_app import CENTER, FIXTURES, NASA, fixture_app, fixture_download


@pytest.fixture
def ctx():
    return ToolContext(Settings(), None, None, None, SessionStore(), lambda _: None, "geo")


def draw(ctx, data, **kw):
    return run_tool(ctx, "draw_geometry", {"geojson": data, "title": "Fixture", "source": "Tests",
                                           "precision": "as supplied", **kw})


@pytest.mark.parametrize("name,kinds", [
    ("city-track.gpx", ["MultiLineString", "Point"]),
    ("mixed.kml", ["LineString", "Point", "Polygon"]),
    ("mixed.geojson", ["MultiLineString", "MultiPoint", "MultiPolygon"]),
])
def test_import_uses_shared_storage_and_strips_mapped_controls(ctx, monkeypatch, name, kinds):
    monkeypatch.setattr(tools, "download", fixture_download)
    out, failed = run_tool(ctx, "fetch_geodata", {"url": f"https://example.org/{name}", "expected_area": "Nicosia"})
    assert not failed, out
    assert out["geometry_types"] == kinds
    assert out["precision"] == "as published" and out["recommended_style"] == "geometry"
    stored = ctx.store.layers[out["layer_ref"]]
    assert stored["meta"]["geometry"] == "geometry" and "sky" not in stored["meta"]
    assert out["count"] == len(stored["features"])
    assert len(out["property_sample"]) <= 3
    if name == "mixed.geojson":
        props = stored["features"][0]["properties"]
        assert props == {"name": "Fixture waypoints", "color": "#ea65af", "value": 7}
        assert "id" not in stored["features"][0]
        assert stored["features"][2]["properties"]["description"] == "<b>Plain text</b>"


def test_public_timed_import_reuses_geometry_validation(ctx, monkeypatch):
    url = "https://example.org/flood-boundary.geojson"
    start = "2026-11-28T10:00:00.125Z"
    end = "2026-11-28T10:05:00.125Z"
    feature = {"type": "Feature", "geometry": {"type": "Polygon",
               "coordinates": [[[33.36, 35.17], [33.37, 35.17], [33.37, 35.18], [33.36, 35.17]]]},
               "properties": {"name": "Flood boundary", "id": "YL1015", "popup": "inert"},
               "when": {"from": start, "to": end}}
    data = {"type": "FeatureCollection", "features": [feature], "meta": {"sky": "aircraft"},
            "playback": {"start": start, "end": end, "step_seconds": 60}}
    monkeypatch.setattr(tools, "download", lambda *_: (json.dumps(data).encode(), url, "application/geo+json"))

    static, failed = run_tool(ctx, "fetch_geodata", {"url": url})
    assert not failed and "playback" not in static
    assert "when" not in ctx.store.layers[static["layer_ref"]]["features"][0]
    timed, failed = run_tool(ctx, "fetch_geodata", {"url": url, "timed": True})
    assert not failed, timed
    layer = ctx.store.layers[timed["layer_ref"]]
    assert layer["playback"]["start"] == "2026-11-28T10:00:00.125+00:00"
    assert layer["features"][0]["properties"] == {"name": "Flood boundary"}
    assert layer["features"][0]["when"]["from"] == layer["playback"]["start"]
    assert "sky" not in layer["meta"]

    data["playback"] = True
    invalid, failed = run_tool(ctx, "fetch_geodata", {"url": url, "timed": True})
    assert failed and "playback must contain" in invalid["error"]


def test_catalog_returns_dated_exports_to_shared_importer(ctx, monkeypatch):
    def unexpected_download(*_):
        pytest.fail("Packaged geodata should be read from disk")

    monkeypatch.setattr(tools, "download", unexpected_download)
    empty, failed = run_tool(ctx, "fetch_geodata", {"query": "flood boundaries in Nicosia"})
    assert not failed and empty["matches"] == []
    hits, failed = run_tool(ctx, "fetch_geodata", {"query": "solar eclipse Cyprus 2060-04-30"})
    assert not failed and hits["matches"][0]["date"] == "2060-04-30"
    result, failed = run_tool(ctx, "fetch_geodata", {"url": hits["matches"][0]["url"]})
    assert not failed, result
    layer = ctx.store.layers[result["layer_ref"]]
    assert layer["meta"]["sources"] == ["nasa_eclipses"]
    assert layer["playback"] == result["playback"] and "frames" not in layer
    assert {"Polygon", "LineString", "MultiLineString", "Point"} == set(result["geometry_types"])
    for name in ("Umbra (totality)", "Penumbra (partial eclipse)"):
        features = [f for f in layer["features"] if f["properties"]["name"] == name]
        assert len(features) > 2 and features[0]["geometry"] != features[-1]["geometry"]
        assert features[0]["when"]["to"] == features[1]["when"]["from"]
    assert result["series"]["value_field"] == "value"
    assert max(r["value"] for r in ctx.store.datasets[result["data_ref"]]["rows"]) == 100

    unknown, failed = run_tool(ctx, "fetch_geodata", {"url": "catalog:../../.env"})
    assert failed and "Unknown catalog URL" in unknown["error"]


def test_xml_disables_entities():
    with pytest.raises(ToolError, match="document types and entities"):
        convert(b'<!DOCTYPE kml [<!ENTITY secret SYSTEM "file:///sensitive">]><kml>&secret;</kml>', "kml")


@pytest.mark.parametrize("geometry,field", [
    ({"type": "FeatureCollection", "features": []}, "geojson.features"),
    (point(35.17, 33.36, {}), "appear swapped"),
    (point(float("inf"), 35.17, {}), "finite WGS84"),
    (point(181, 35.17, {}), "finite WGS84"),
    (point(True, 35.17, {}), "finite WGS84"),
    ({"type": "Feature", "geometry": None}, "geometry.type"),
    ({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[33, 35]]}}, "at least 2"),
    ({"type": "Feature", "geometry": {
        "type": "Polygon", "coordinates": [[[33, 35], [34, 35], [34, 36], [33, 36]]],
    }}, "closed polygon ring"),
])
def test_validation_reports_the_field(ctx, geometry, field):
    out, failed = draw(ctx, geometry, expected_area="Nicosia")
    assert failed and field in out["error"]
    assert ctx.store.layers == {}


def test_limits_and_named_area_mixed_geometry(ctx):
    p = point(33.36, 35.17, {})
    mixed = {"type": "FeatureCollection", "features": [p, point(35.17, 33.36, {})]}
    out, failed = draw(ctx, mixed, expected_area="Nicosia")
    assert failed and "features[1]" in out["error"]
    data = {"type": "FeatureCollection", "features": [p] * (MAX_FEATURES + 1)}
    out, failed = draw(ctx, data)
    assert failed and "2,000 features" in out["error"] and "smaller export" in out["error"]
    line = {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[33, 35]] * (MAX_VERTICES + 1)}}
    out, failed = draw(ctx, line)
    assert failed and "50,000 vertices" in out["error"]
    out, failed = draw(ctx, point(33.36, 35.17, {"name": "x" * MAX_BYTES}))
    assert failed and "2 MiB" in out["error"]


def test_timing_requires_offsets_order_and_bounds(ctx):
    start, end = "2026-11-28T12:00:00+02:00", "2026-11-28T10:02:00Z"
    play = {"start": start, "end": end, "step_seconds": 60}
    p = {**point(179, 5, {}), "when": {"samples": [
        {"at": start, "coordinates": [179, 5]}, {"at": end, "coordinates": [-179, 6]},
    ]}}
    out, failed = draw(ctx, p, playback=play)
    assert not failed, out
    layer = ctx.store.layers[out["layer_ref"]]
    assert layer["bbox"] == [179, 5, -179, 6] and "frames" not in layer
    assert layer["playback"]["start"] == "2026-11-28T10:00:00+00:00"
    out, failed = draw(ctx, p, playback={**play, "start": "2026-11-28T10:00:00"})
    assert failed and "explicit UTC offset" in out["error"]
    out, failed = draw(ctx, p, playback={**play, "end": "2026-12-01T10:00:00Z"})
    assert failed and "48 hours" in out["error"]
    out, failed = draw(ctx, p, playback={**play, "end": "2026-11-28T11:00:00Z", "step_seconds": 1})
    assert failed and "360 playback steps" in out["error"]
    p["when"]["samples"].reverse()
    out, failed = draw(ctx, p, playback=play)
    assert failed and "increase strictly" in out["error"]


def test_track_that_circles_the_world_has_full_longitude_bounds(ctx):
    line = {"type": "Feature", "geometry": {"type": "LineString",
            "coordinates": [[0, 0], [120, 5], [-120, -5], [0, 0]]}}
    out, failed = draw(ctx, line)
    assert not failed
    assert out["bbox"] == [-180, -5, 180, 5]


@pytest.mark.parametrize("url", ["http://example.org", "https://a@example.org", "https://example.org:444/"])
def test_download_rejects_invalid_urls(url):
    with pytest.raises(ToolError, match="public HTTPS"):
        downloads.download(url, "tests")


def test_download_rejects_private_and_mixed_dns(monkeypatch):
    def answer(ip):
        return socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, 443)
    for addresses in [["127.0.0.1"], ["8.8.8.8", "169.254.169.254"], ["100.64.0.1"], ["224.0.0.1"]]:
        monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_kw: [answer(ip) for ip in addresses])
        with pytest.raises(ToolError, match="non-public"):
            downloads._addresses("fixture.example", time.monotonic() + 1)
    assert not downloads._public("::ffff:127.0.0.1")
    assert not downloads._public("2002:7f00:1::")


def test_connection_uses_pinned_ip_and_verifies_host(monkeypatch):
    calls = []
    address = ("8.8.8.8", 443)
    fake = SimpleNamespace(settimeout=lambda _: None, connect=lambda peer: calls.append(peer),
                           getpeername=lambda: address, close=lambda: None)
    monkeypatch.setattr(downloads, "_addresses", lambda *_: [(socket.AF_INET, address)])
    monkeypatch.setattr(socket, "socket", lambda *_: fake)
    monkeypatch.setattr(downloads._TLS, "wrap_socket", lambda sock, server_hostname: calls.append(server_hostname) or sock)
    conn = downloads._PublicHTTPSConnection("example.org", time.monotonic() + 1)
    conn.connect()
    assert calls == [address, "example.org"]
    fake.getpeername = lambda: ("127.0.0.1", 443)
    with pytest.raises(ToolError, match="connected to a non-public"):
        conn.connect()


def test_download_rechecks_redirect_destinations_and_caps_hops(monkeypatch):
    urls = []

    class Redirect:
        def __init__(self, host, deadline):
            urls.append(host)

        def request(self, *_args, **_kwargs):
            if urls[-1] == "localhost":
                raise ToolError("non-public address")

        def getresponse(self):
            return self

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def close(self):
            pass

        status = 302
        location = "https://localhost/layer"

        def getheader(self, _):
            return self.location

    monkeypatch.setattr(downloads, "_PublicHTTPSConnection", Redirect)
    with pytest.raises(ToolError, match="non-public"):
        downloads.download("https://example.org/", "tests")
    assert urls == ["example.org", "localhost"]
    Redirect.location = "http://example.org/insecure"
    with pytest.raises(ToolError, match="public HTTPS"):
        downloads.download("https://example.org/", "tests")
    Redirect.location = "https://example.org/redirect"
    with pytest.raises(ToolError, match="3 redirects"):
        downloads.download("https://example.org/", "tests")


@pytest.mark.parametrize("encoding", ["identity", "gzip"])
def test_download_caps_streamed_and_decoded_bytes(encoding):
    oversized = b"a" * (MAX_BYTES + 1)
    body = io.BytesIO(gzip.compress(oversized) if encoding == "gzip" else oversized)
    resp = SimpleNamespace(length=None, read1=body.read1,
                           getheader=lambda name, default: encoding if name == "Content-Encoding" else default)
    with pytest.raises(ToolError, match="2 MiB"):
        downloads._body(resp, time.monotonic() + 1)
    with pytest.raises(TimeoutError):
        downloads._body(resp, time.monotonic() - 1)


def test_agent_chat_to_layer_endpoint(tmp_path, monkeypatch):
    monkeypatch.setattr(tools, "download", fixture_download)
    with TestClient(fixture_app(tmp_path)) as client:
        cid = None
        for question, tool, count in [
            ("Draw a 2 km circle around Eleftheria Square.", "geodesic_buffer", 1),
            ("Show this GPX.", "fetch_geodata", 2),
            ("Show https://example.org/mixed.kml", "fetch_geodata", 3),
            ("Show https://example.org/mixed.geojson", "fetch_geodata", 3),
            ("Show the ISS ground track for the next 90 minutes.", "get_sky", 2),
            ("Show the next eclipse line in Cyprus.", "draw_geometry", 2),
            ("Clear the map.", "map_clear", 0),
        ]:
            response = client.post("/api/chat", json={"message": question, "conversation_id": cid})
            events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
            cid = events[0]["id"]
            assert [e["name"] for e in events if e["type"] == "tool_start"] == (
                [tool, "show_on_map"] if count else [tool])
            action, = [e for e in events if e["type"] == "ui"]
            if not count:
                assert action["action"] == "clear"
                continue
            endpoint = action["layer"]["url"]
            assert action["layer"]["style"] == "geometry" and action["layer"]["fit"]
            assert client.get(endpoint.replace(cid, "different")).status_code == 404
            result = client.get(endpoint).json()
            assert result["meta"]["count"] == count
            if tool == "geodesic_buffer":
                ring = result["features"][0]["geometry"]["coordinates"][0]
                assert len(ring) == 97 and ring[0] == ring[-1]
                # WGS84 meridian arc integrated over two kilometres from the fixture latitude.
                assert ring[0] == pytest.approx([CENTER["lon"], 35.1883971477], abs=2e-7)
                assert "OpenStreetMap" in result["meta"]["geometry_details"]["source"]
            if tool == "get_sky":
                samples = result["features"][1]["when"]["samples"]
                assert len(samples) == 91 and "frames" not in result
                assert abs((datetime.fromisoformat(samples[-1]["at"]) - datetime.fromisoformat(samples[0]["at"])).total_seconds()) == 5400
                assert any(abs(a["coordinates"][0] - b["coordinates"][0]) > 180 for a, b in zip(samples, samples[1:]))
                assert "CelesTrak ISS two-line elements, epoch 2026-11-27T09:29:" in result["meta"]["geometry_details"]["source"]
            if tool == "draw_geometry":
                answer = "".join(e["text"] for e in events if e["type"] == "text")
                assert answer.startswith("Totality misses Cyprus.")
                assert NASA in result["meta"]["geometry_details"]["source"]
