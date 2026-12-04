"""FastAPI app: serves the map and chat page, behind optional cookie auth. The API
routes live in chatbot/routes/, one router per area."""

from __future__ import annotations

import logging
import os
import threading
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from chatbot import moments
from chatbot.agent import Agent
from chatbot.auth import AuthMiddleware, router as auth_router
from chatbot.city import CityData
from chatbot.citytiles import CityTiles
from chatbot.collectors import Collectors
from chatbot.dls import DLS
from chatbot.eoa import Registry
from chatbot.geo import Places
from chatbot.memory import Memory
from chatbot.osm3d import OsmBuildings
from chatbot.overture import Overture
from chatbot.ratelimit import ChatLimiter
from chatbot.routes import routers
from chatbot.routing import Router
from chatbot.settings import ROOT, STATIC_DIR, load_settings
from chatbot.tools import vega_lite_validator
from chatbot.voice import Voice

log = logging.getLogger("chatbot")


def _warm_up(agent: Agent) -> None:
    """Load the slow, cacheable things in the background so the first question is quick."""
    # The traffic cameras (one request, kept 6 h) let search and the inspector find them by name.
    # The bus timetable loads in the background (about 5 MB the first time, then from disk).
    # ISS passes and the CyNAP ITS site inventory warm Clock track marks, search and Swarco status.
    for step in (agent.mobility.warm_up, agent.city.overview, agent.city.traffic_cameras,
                 agent.tonight.warm_up, agent.sky.iss.summary, agent.sky.its.geojson,
                 agent.fabric.warm_up, lambda: vega_lite_validator(agent.settings)):
        try:
            step()
        except Exception as e:  # noqa: BLE001 - best effort
            log.warning("warm-up step failed: %s", e)
    # Overpass is often at capacity: retry with growing pauses (Photon covers place search meanwhile).
    for pause in (0, 60, 180, 600, 1800):
        time.sleep(pause)
        agent.places.refresh_if_needed()
        if agent.places.ready:
            break


@asynccontextmanager
async def lifespan(app: FastAPI):
    load_dotenv(ROOT / ".env")
    settings = load_settings()
    dls = DLS(settings)
    registers = Registry(settings, dls)
    memory = Memory(settings.memory_path, record=settings.record)
    overture = Overture()  # the second places index, from the last copy on disk
    agent = Agent(settings, CityData(settings, recorder=memory.recorder),
                  Places(settings, overture=overture), Router(settings), dls=dls,
                  registers=registers, memory=memory)
    app.state.agent = agent
    app.state.voice = Voice.from_settings(settings)  # talking with the twin (chatbot/voice)
    log.info("voice: %s", app.state.voice.provider.name if app.state.voice.provider else "off")
    # The 3D city's vector tiles (DLS buildings, OpenStreetMap's where the DLS has none).
    app.state.city_tiles = CityTiles(dls, OsmBuildings(settings))
    if settings.city_fill:
        app.state.city_tiles.start()
    if memory.recorder is not None:
        memory.recorder.start()
    agent.watcher.start()
    # The measuring stations: the Met file every 10 minutes, the EEA files every 20 (each comes
    # down again only once it has changed), recorded in the memory for the clock.
    agent.environment.measured.start()
    agent.grid.start()  # the island's grid, read as the operator publishes it
    if os.environ.get("CHATBOT_HAZARDS", "1").strip().lower() not in ("0", "false", "no", "off"):
        agent.hazards.start()  # earthquakes, warnings and fire danger (CHATBOT_HAZARDS=0: from the memory only)
    agent.sky.start()
    # The full collector runs on a thread here while collection is on: CHATBOT_COLLECT sets the
    # default, and the admin page (/admin) starts, pauses and steers it from then on.
    collectors = Collectors(memory, collect_default=settings.collect,
                            record_default=settings.record)
    app.state.collectors = collectors
    # The clock reaches as far back as the memory holds the weather; a weather backfill that
    # ends shows its hours at once. And it reaches into the future up to the forecast horizon.
    moments.WEATHER_REACH = agent.weather_memory.oldest
    moments.FORECAST_REACH = agent.weather_forecast.horizon
    from chatbot import overview

    agent.weather_forecast.on_change = overview.invalidate_weather_cache
    collectors.on_weather_change = agent.weather_memory.forget
    collectors.start()
    log.info("twin's memory: %s (recording %s, full collection %s)", memory.path,
             "on" if collectors.recording() else "off",
             "on" if collectors.collecting() else "off")
    threading.Thread(target=_warm_up, args=(agent,), daemon=True).start()
    threading.Thread(target=agent.streets.warm_up, daemon=True, name="streets-warm-up").start()
    # Overture's places: a newer release is looked for at most monthly (a minute or two to cut).
    threading.Thread(target=overture.watch, daemon=True).start()
    # The registers refresh daily; the first build (parcels, then 3D heights) takes ~2 minutes.
    threading.Thread(target=registers.refresh_if_needed, daemon=True).start()
    yield
    collectors.stop(timeout=20.0)
    app.state.city_tiles.stop()
    agent.sky.stop()
    agent.watcher.stop()
    agent.environment.measured.stop()
    agent.grid.stop()
    agent.hazards.stop()
    agent.accommodation.close()
    if memory.recorder is not None:
        memory.recorder.stop()
    await app.state.voice.close()


app = FastAPI(title="Nicosia digital twin", lifespan=lifespan)
app.state.chat_limiter = ChatLimiter()
app.add_middleware(GZipMiddleware, minimum_size=4096)  # the register layer and 3D tiles are big
app.add_middleware(AuthMiddleware)  # added last, so it runs first
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.api_route("/healthz", methods=["GET", "HEAD"])
def healthz() -> JSONResponse:
    """Minimal unauthenticated liveness probe for Docker and uptime monitors."""
    return JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})


@app.get("/")
@app.get("/admin")
def index() -> FileResponse:
    # Always revalidated: it names the hashed bundles of the current build. The same page draws
    # the admin page at /admin (src/main.tsx picks by path).
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


app.include_router(auth_router)
for router in routers():
    app.include_router(router)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    load_dotenv(ROOT / ".env")
    settings = load_settings()
    import uvicorn

    print(f"Nicosia digital twin: http://{settings.host}:{settings.port}")
    uvicorn.run(app, host=settings.host, port=settings.port, log_level="info")


if __name__ == "__main__":
    main()
