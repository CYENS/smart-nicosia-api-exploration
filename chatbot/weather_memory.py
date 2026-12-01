"""The weather the twin's memory holds (`weather_hours`, filled by collector/weather.py), read for
the city clock: the strip's temperature and sky word, and what the map draws at a past moment
(cloud by layer, how far one sees, rain, snow, wet streets, wind, dust and haze).

Hours are read a week at a time and kept, so scrubbing through a month reads the memory a few
times, not once per moment. An hour the memory doesn't hold is None: the caller falls back to
Open-Meteo for the last 62 days (chatbot/context.py `weather_history`) or says nothing. The span
the memory holds is kept for a few minutes; it sets how far back the clock reaches
(`chatbot.moments.reach`), and a finished weather backfill forgets it at once.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone

import duckdb

from chatbot.context import WEATHER_CODES, WET_HOURS, _rain_mm, map_weather
from chatbot.memory import Memory, Unavailable
from collector.weather import HOURLY

log = logging.getLogger(__name__)

BLOCK_DAYS = 7
CACHE_BLOCKS = 24
SPAN_TTL_S = 300
LIVE_TTL_S = 600  # a block that reaches into the last day is read again after this
HOUR = timedelta(hours=1)
COLUMNS = ("ts", *HOURLY.values(), "source", "dust_ugm3", "aod")
TO_OPEN_METEO = {col: name for name, col in HOURLY.items()}  # map_weather reads Open-Meteo's names


def _hour(at: datetime) -> datetime:
    t = at.astimezone(timezone.utc)
    return t.replace(minute=0, second=0, microsecond=0)


class WeatherMemory:
    def __init__(self, memory: Memory | None):
        self.memory = memory
        self._lock = threading.Lock()
        self._blocks: OrderedDict[datetime, tuple[float, dict[datetime, dict]]] = OrderedDict()
        self._span: tuple[float, dict] | None = None

    # -- one moment ----------------------------------------------------------------------------

    def at(self, at: datetime) -> dict | None:
        """The weather at the hour holding `at`, as the strip and the map take it (chatbot/context.py
        `map_weather`, plus the temperature, the sky word, daylight, dust and haze, and which
        source said so). None when the memory doesn't hold that hour."""
        hour = _hour(at)
        rows = self._rows_near(hour)
        row = rows.get(hour)
        if row is None:
            return None
        om = {TO_OPEN_METEO.get(k, k): v for k, v in row.items()}
        wet = sum(_rain_mm({TO_OPEN_METEO.get(k, k): v for k, v in r.items()})
                  for r in (rows.get(hour - HOUR * i) for i in range(WET_HOURS)) if r)
        code = row.get("weather_code")
        return {
            "temp_c": row.get("temperature_c"),
            "sky": WEATHER_CODES.get(code, str(code)) if code is not None else None,
            "daylight": bool(row.get("is_day")),
            **map_weather(om, round(wet, 2)),
            "dust_ugm3": row.get("dust_ugm3"), "aod": row.get("aod"),
            "source": row.get("source"),
        }

    def _rows_near(self, hour: datetime) -> dict[datetime, dict]:
        """The block holding `hour`, with the hours just before it for wet streets."""
        epoch = datetime(2000, 1, 3, tzinfo=timezone.utc)  # a Monday: blocks run Monday to Monday
        start = epoch + timedelta(days=(hour - epoch).days // BLOCK_DAYS * BLOCK_DAYS)
        rows = dict(self._block(start))
        if hour - start < HOUR * WET_HOURS:
            rows.update(self._block(start - timedelta(days=BLOCK_DAYS)))
        return rows

    def _block(self, start: datetime) -> dict[datetime, dict]:
        end = start + timedelta(days=BLOCK_DAYS)
        fresh_for = LIVE_TTL_S if end > datetime.now(timezone.utc) - timedelta(days=1) else 1e12
        with self._lock:
            hit = self._blocks.get(start)
            if hit and time.time() - hit[0] < fresh_for:
                self._blocks.move_to_end(start)
                return hit[1]
        rows = self._read(start, end)
        if rows is None:  # the memory is busy or missing: say less, and ask again next time
            return {}
        with self._lock:
            self._blocks[start] = (time.time(), rows)
            self._blocks.move_to_end(start)
            while len(self._blocks) > CACHE_BLOCKS:
                self._blocks.popitem(last=False)
        return rows

    def _read(self, start: datetime, end: datetime) -> dict[datetime, dict] | None:
        if self.memory is None or not self.memory.exists():
            return {}
        try:
            with self.memory.reading() as con:
                found = con.execute(
                    f"""SELECT {", ".join(COLUMNS)} FROM weather_hours
                        WHERE ts >= ? AND ts < ? AND source IS NOT NULL""",
                    [start, end]).fetchall()
        except duckdb.CatalogException:
            return {}  # nothing recorded yet
        except (Unavailable, duckdb.Error) as e:
            log.info("weather memory: not read now: %s", e)
            return None
        return {r[0].astimezone(timezone.utc): dict(zip(COLUMNS[1:], r[1:])) for r in found}

    # -- what the memory holds -----------------------------------------------------------------

    def span(self) -> dict:
        """{"from", "to"}: the oldest and newest hours of weather the memory holds (None, None
        when it holds none). Kept for a few minutes."""
        with self._lock:
            if self._span and time.time() - self._span[0] < SPAN_TTL_S:
                return self._span[1]
        out: dict = {"from": None, "to": None}
        if self.memory is not None and self.memory.exists():
            try:
                with self.memory.reading() as con:
                    lo, hi = con.execute(
                        """SELECT min(ts), max(ts) FROM weather_hours
                           WHERE source IS NOT NULL""").fetchone()
                out = {"from": lo.astimezone(timezone.utc) if lo else None,
                       "to": hi.astimezone(timezone.utc) if hi else None}
            except duckdb.CatalogException:
                pass
            except (Unavailable, duckdb.Error) as e:
                log.info("weather memory: span not read now: %s", e)
                with self._lock:  # keep what was known; try again soon
                    return self._span[1] if self._span else out
        with self._lock:
            self._span = (time.time(), out)
        return out

    def oldest(self) -> datetime | None:
        return self.span()["from"]

    def forget(self) -> None:
        """Drop what was read, after a backfill wrote new hours."""
        with self._lock:
            self._blocks.clear()
            self._span = None


def weather_of(agent) -> WeatherMemory:
    """The agent's weather memory (made on first use)."""
    w = getattr(agent, "weather_memory", None)
    if w is None:
        w = WeatherMemory(getattr(agent, "memory", None))
        agent.weather_memory = w
    return w
