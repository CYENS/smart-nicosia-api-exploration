"""A small cache for the spot forecast's upstream reads: in memory and on disk (so a restart
spends nothing), one request per key however many ask at once, a failure remembered for a
minute so a broken service isn't asked again on every open."""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from pathlib import Path

log = logging.getLogger(__name__)
FAILED_RETRY_S = 60
MEMORY_KEYS = 512


class Cached:
    def __init__(self, ttl_s: float, cache_dir: Path | None, clock: Callable[[], float] = time.time):
        self.ttl_s = ttl_s
        self.dir = cache_dir
        self._clock = clock
        self._lock = threading.Lock()
        self._mem: OrderedDict[str, tuple[float, object, str | None]] = OrderedDict()
        self._flight: dict[str, threading.Lock] = {}
        self.reads = 0  # upstream reads made, for tests and the measured cost of a spot

    def get(self, key: str, fetch: Callable[[], object], ttl_s: float | None = None) -> tuple[object, bool]:
        """(value, cached): the value kept for `key`, or `fetch()` once. Raises what `fetch`
        raised (and the same for a minute after, without asking again)."""
        ttl = self.ttl_s if ttl_s is None else ttl_s
        hit = self._hit(key, ttl)
        if hit is not None:
            return hit, True
        with self._lock:
            flight = self._flight.setdefault(key, threading.Lock())
        with flight:
            hit = self._hit(key, ttl)
            if hit is not None:
                return hit, True
            saved = self._disk(key, ttl)
            if saved is not None:
                return saved, True
            try:
                self.reads += 1
                value = fetch()
            except Exception as e:
                with self._lock:
                    self._mem[key] = (self._clock(), _Failed(e), None)
                raise
            self._keep(key, value)
            return value, False

    def peek(self, key: str) -> tuple[float, object] | None:
        """(read at, value) kept for `key` in memory or on disk, however old; never fetches."""
        with self._lock:
            hit = self._mem.get(key)
        if hit is not None and not isinstance(hit[1], _Failed):
            return hit[0], hit[1]
        if self.dir is None:
            return None
        try:
            saved = json.loads((self.dir / f"{key}.json").read_text(encoding="utf-8"))
            return float(saved["read_at"]), saved["value"]
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _hit(self, key: str, ttl: float):
        with self._lock:
            hit = self._mem.get(key)
        if hit is None:
            return None
        at, value, _ = hit
        if isinstance(value, _Failed):
            if self._clock() - at < FAILED_RETRY_S:
                raise value.error
            return None
        return value if self._clock() - at < ttl else None

    def _disk(self, key: str, ttl: float):
        if self.dir is None:
            return None
        try:
            saved = json.loads((self.dir / f"{key}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if self._clock() - float(saved.get("read_at", 0)) >= ttl:
            return None
        with self._lock:
            self._mem[key] = (float(saved["read_at"]), saved["value"], None)
        return saved["value"]

    def _keep(self, key: str, value: object) -> None:
        now = self._clock()
        with self._lock:
            self._mem[key] = (now, value, None)
            self._mem.move_to_end(key)
            while len(self._mem) > MEMORY_KEYS:
                self._mem.popitem(last=False)
        if self.dir is None:
            return
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
            tmp = self.dir / f"{key}.tmp"
            tmp.write_text(json.dumps({"read_at": now, "value": value}, separators=(",", ":")), encoding="utf-8")
            tmp.replace(self.dir / f"{key}.json")
        except (OSError, TypeError) as e:
            log.info("spot forecast: %s not kept on disk: %s", key, e)


class _Failed:
    def __init__(self, error: Exception):
        self.error = error
