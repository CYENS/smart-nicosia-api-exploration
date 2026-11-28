"""Offline chat endpoint for browser QA, using the real agent loop and layer API."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from urllib.parse import urlsplit

from fastapi import FastAPI
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles

from chatbot.agent import Agent
from chatbot.routes import chat
from chatbot.settings import Settings
from chatbot.sky.iss import ISSTracker
from chatbot.tools import geodata
from test_chat_basics import FakeStream, block, final

FIXTURES = Path(__file__).parent / "fixtures" / "geodata"
NOW = datetime(2026, 11, 28, 10, tzinfo=timezone.utc)
NASA = "https://eclipse.gsfc.nasa.gov/SEpath/SEpath2001/SE2027Aug02Tpath.html"
LOCAL_ECLIPSE = "https://www.timeanddate.com/eclipse/in/cyprus/nicosia?iso=20270802"
CENTER = {"name": "Eleftheria Square", "lat": 35.17037, "lon": 33.36074, "source": "OpenStreetMap"}


def fixture_download(url, _user_agent):
    name = urlsplit(url).path.rsplit("/", 1)[-1]
    if urlsplit(url).hostname != "example.org" or name not in {"city-track.gpx", "mixed.kml", "mixed.geojson"}:
        raise AssertionError("unexpected fixture URL")
    return (FIXTURES / name).read_bytes(), url, ""


class FixtureModel:
    def __init__(self):
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self.stream))

    def stream(self, messages, **_):
        turns = [m for m in messages if m["role"] == "user"]
        prompt = next(m["content"][0]["text"] for m in reversed(turns)
                      if m["content"][0]["type"] == "text").rsplit("</context>", 1)[-1].lower()
        last = messages[-1]["content"][0]
        if "eleftheria square" in prompt:
            tool, args = "geodesic_buffer", {"place": "Eleftheria Square", "radius_m": 2000}
            answer = "I drew a 2 km circle around Eleftheria Square using its OpenStreetMap location."
        elif "iss ground track" in prompt:
            tool, args = "get_sky", {"what": "iss", "ground_track_minutes": 90}
            answer = "The predicted ISS ground track covers the next 90 minutes using CelesTrak orbital elements."
        elif "eclipse line" in prompt:
            tool, args = "draw_geometry", {
                "geojson": json.loads((FIXTURES / "eclipse-2027.geojson").read_bytes()),
                "title": "2 August 2027 eclipse",
                "source": f"NASA GSFC northern limit {NASA} and Nicosia local circumstances {LOCAL_ECLIPSE}",
                "precision": "Published limit sampled every two minutes. Segments between samples are approximate.",
            }
            answer = ("Totality misses Cyprus. The 2 August 2027 eclipse is partial in Nicosia, "
                      "with maximum at about 12:52 EEST. The map shows the nearest part of NASA’s "
                      "published northern limit of totality and a Nicosia reference point.")
        elif "clear the map" in prompt:
            tool, args, answer = "map_clear", {}, "I cleared the map."
        else:
            name = next((n for n in ("city-track.gpx", "mixed.kml", "mixed.geojson") if n in prompt), "city-track.gpx")
            tool, args = "fetch_geodata", {"url": f"https://example.org/{name}", "expected_area": "Nicosia"}
            answer = f"I drew {name} as published."
        if last["type"] == "text":
            return FakeStream(final([block("tool_use", id="make", name=tool, input=args)], "tool_use"), 64)
        result = json.loads(last["content"])
        if last["is_error"]:
            answer = result["error"]
        elif last["tool_use_id"] == "make" and "layer_ref" in result:
            show = {"layer_ref": result["layer_ref"], "style": "geometry"}
            return FakeStream(final([block("tool_use", id="show", name="show_on_map", input=show)], "tool_use"), 64)
        return FakeStream(final([block("text", text=answer)]), 64)


def fixture_app(cache_dir, web_root=None):
    city = SimpleNamespace(now=lambda: NOW)
    places = SimpleNamespace(ready=False, geocode=lambda text: [CENTER] if text == CENTER["name"] else [])
    agent = Agent(Settings(web_search=False), city, places, None, client=FixtureModel())
    agent.iss = ISSTracker(lambda _: (FIXTURES / "iss_tle.txt").read_text(encoding="utf-8"),
                          cache_dir=cache_dir, now=city.now)
    app = FastAPI()
    app.state.agent = agent
    app.include_router(chat.router)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "has_credentials": True}

    @app.get("/api/incidents/marks")
    def incident_marks():
        return {"marks": []}

    @app.get("/api/watch/stream")
    def watch_stream():
        return Response(status_code=204)

    @app.get("/api/overview")
    def overview(at: str | None = None):
        return {"live": at is None, "at": at}

    @app.get("/api/clock")
    def clock():
        return {"status": "ok", "coverage": {"start": "2026-11-27T00:00", "all": [], "kinds": {}}, "events": []}

    @app.get("/api/sources")
    def sources():
        from chatbot.sources import GROUPS, SOURCES
        return {"groups": GROUPS, "sources": [s.public() for s in SOURCES]}

    @app.get("/api/lamps")
    def lamps():
        return {"type": "FeatureCollection", "features": []}

    if web_root is not None:
        app.mount("/static", StaticFiles(directory=web_root), name="static")

        @app.get("/")
        def index():
            # Keep the browser and server on the same fixture date even in a regular browser.
            instant = int(NOW.timestamp() * 1000)
            clock = f"""<script>
            {{
              const instant = {instant};
              window.Date = new Proxy(Date, {{
                construct(target, args, newTarget) {{
                  return Reflect.construct(target, args.length ? args : [instant], newTarget);
                }},
                apply(target) {{ return new target(instant).toString(); }},
                get(target, key, receiver) {{
                  return key === "now" ? () => instant : Reflect.get(target, key, receiver);
                }}
              }});
            }}
            </script>"""
            html = (web_root / "index.html").read_text(encoding="utf-8")
            return HTMLResponse(html.replace("</head>", f"{clock}\n</head>", 1))

    return app


if __name__ == "__main__":
    import uvicorn

    geodata.download = fixture_download
    with TemporaryDirectory() as temp:
        web_root = os.getenv("GEODATA_WEB_ROOT")
        uvicorn.run(fixture_app(Path(temp), Path(web_root) if web_root else None), host="127.0.0.1",
                    port=int(os.getenv("GEODATA_FIXTURE_PORT", "8147")), log_level="warning")
