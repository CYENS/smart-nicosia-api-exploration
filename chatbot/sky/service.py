"""Living sky and CyNAP ITS service shared across routes, tools and the inspector."""

from __future__ import annotations

from datetime import datetime, timezone

from chatbot import web
from chatbot.settings import CACHE_DIR, Settings
from chatbot.sky.aircraft import AircraftTracker
from chatbot.sky.bus_archive import BusArchiver
from chatbot.sky.flightradar import FlightRadar
from chatbot.sky.iss import ISSTracker
from chatbot.sky.its import ITSInventory


class SkyService:
    def __init__(self, settings: Settings, memory=None, mobility=None, *,
                 fetch_json=None, fetch_text=None, fetch_fr24=None, now=None, cache_dir=None,
                 clock=None):
        ua = settings.user_agent
        f_json = fetch_json or (lambda url: web.get_json(url, user_agent=ua, timeout=12.0))
        f_text = fetch_text or (lambda url: web.request(url, user_agent=ua, timeout=20.0, accept="*/*"))
        cdir = cache_dir or CACHE_DIR
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.memory = memory
        # Flightradar24 gets only the user agent header, a short timeout and its own fetch, so a
        # test (or a block) never touches adsb.lol's.
        f_fr24 = fetch_fr24 or (lambda url: web.get_json(url, user_agent=ua, timeout=10.0))
        self.flightradar = FlightRadar(
            f_fr24, cache_dir=cdir, enabled=settings.flightradar24,
            airports=settings.flightradar24_airports,
            clock=clock or (lambda: self.now().timestamp()),
        )
        self.aircraft = AircraftTracker(f_json, memory=memory, now=self.now, fr24=self.flightradar)
        self.iss = ISSTracker(f_text, cache_dir=cdir, now=self.now)
        self.its = ITSInventory(f_text, cache_dir=cdir)
        self.bus_archiver = (
            BusArchiver(mobility, memory)
            if (settings.record and memory is not None and mobility is not None)
            else None
        )

    def start(self) -> None:
        if self.bus_archiver is not None:
            self.bus_archiver.start()

    def stop(self) -> None:
        if self.bus_archiver is not None:
            self.bus_archiver.stop()
