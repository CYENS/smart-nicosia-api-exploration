"""The satellite and lightning frames the twin shows, fetched gently from EUMETSAT's view service.

Nothing is read ahead of need. The catalogue (which times each layer has) is read from each
layer's own small capabilities document at most every five minutes, and only when a page or a
tool asks. A frame is fetched only when a page or a tool asks for that time: once, behind a lock
(a second ask for the same frame waits for the first), at most two at a time, with the settings'
user agent. It is kept under data/chatbot_cache/eumetview/ and never fetched again; frames
fetched more than 48 hours ago are pruned. Every request for a frame counts against a daily
allowance (432 a UTC day by default, the research's budget for three layers every ten minutes);
once it is spent, what is held still shows and nothing new is fetched until the next day.

When the service is down the catalogue says so, its last good times stand, and the frames
already held keep being served with their time, so the page can say how old they are.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from chatbot.satellite import render as R
from chatbot.satellite.catalog import CapabilitiesError, Times, read_times
from chatbot.satellite.layers import BOX, LAYERS, Box, Layer, getmap_url, parse_stamp, stamp
from chatbot.settings import CACHE_DIR, Settings
from chatbot.web import WebError, get_bytes

log = logging.getLogger(__name__)

CATALOG_TTL_S = 300
RETRY_DOWN_S = 120  # after a failed read of the catalogue, ask again no sooner than this
KEEP_S = 48 * 3600
# How the infrared and the lightning are drawn changes now and then; their pictures are kept by
# drawing (redrawn from the service's frames, which are kept too, so nothing is fetched again).
DRAWING = "v4"
PRUNE_EVERY_S = 600
DAILY_CAP = 432
CONCURRENT = 2
CREDIT = "Contains EUMETSAT Meteosat data"
STALE_AFTER_S = 3 * 3600  # a layer whose newest frame is older than this is marked stale


class SatelliteError(Exception):
    """A frame that can't be shown, with what to say and the HTTP status for the page."""

    status = 503

    def __init__(self, message: str, **more):
        super().__init__(message)
        self.more = more


class NotYet(SatelliteError):
    """The moment is past the newest frame: the satellite shows only what has happened."""

    status = 404


class Before(SatelliteError):
    """The moment is before the layer's first frame."""

    status = 404


class BadTime(SatelliteError):
    """Not a time the layer makes frames at."""

    status = 400


class Capped(SatelliteError):
    """The day's allowance of frames is spent."""

    status = 429


class Unavailable(SatelliteError):
    """The service didn't answer, or answered with something that is not a frame."""

    status = 503


class Satellite:
    def __init__(self, settings: Settings, *, fetch: Callable[..., bytes] = get_bytes,
                 now: Callable[[], float] | None = None, cache_dir: Path | None = None,
                 daily_cap: int = DAILY_CAP, box: Box = BOX):
        self.s = settings
        self._fetch = fetch
        self._now = now or time.time
        self.dir = Path(cache_dir) if cache_dir else CACHE_DIR / "eumetview"
        self.cap = daily_cap
        self.box = box
        self._lock = threading.Lock()
        self._keys: dict[str, threading.Lock] = {}
        self._slots = threading.BoundedSemaphore(CONCURRENT)
        self._times: dict[str, tuple[float, Times | None, str | None]] = {}  # layer -> (read at, times, error)
        self._caps_locks = {k: threading.Lock() for k in LAYERS}
        self._pruned = 0.0
        self.last_error: str | None = None
        self.last_fetch: float | None = None

    def now(self) -> int:
        return int(self._now())

    # -- the catalogue ------------------------------------------------------------------------------

    def times(self, layer_id: str) -> Times | None:
        """The layer's times: read again when five minutes old; on a failure the last good ones
        (from memory, else from the copy on disk) stand."""
        layer = LAYERS[layer_id]
        now = self._now()
        hit = self._times.get(layer_id)
        if hit and (now - hit[0] < CATALOG_TTL_S if hit[2] is None else now - hit[0] < RETRY_DOWN_S):
            return hit[1]
        with self._caps_locks[layer_id]:
            hit = self._times.get(layer_id)
            if hit and (now - hit[0] < CATALOG_TTL_S if hit[2] is None else now - hit[0] < RETRY_DOWN_S):
                return hit[1]
            try:
                body = self._fetch(layer.caps_url, user_agent=self.s.user_agent, timeout=20)
                t = read_times(body, layer.wms)
                self._write(self.dir / "caps" / f"{layer_id}.xml", body)
                self._times[layer_id] = (now, t, None)
                return t
            except (WebError, CapabilitiesError, OSError) as e:
                log.warning("eumetview capabilities for %s: %s", layer_id, e)
                old = hit[1] if hit else self._caps_on_disk(layer)
                self._times[layer_id] = (now, old, str(e))
                self.last_error = str(e)
                return old

    def _caps_on_disk(self, layer: Layer) -> Times | None:
        p = self.dir / "caps" / f"{layer.id}.xml"
        try:
            return read_times(p.read_bytes(), layer.wms)
        except (OSError, CapabilitiesError):
            return None

    def down(self, layer_id: str) -> str | None:
        """Why the catalogue's last read failed, or None while it answers."""
        hit = self._times.get(layer_id)
        return hit[2] if hit else None

    def held(self, layer_id: str) -> list[int]:
        """The frames on disk, oldest first."""
        d = self._frame_dir(layer_id)
        out = []
        if d.is_dir():
            for p in d.iterdir():
                t = parse_stamp(p.stem)
                if t is not None and p.is_file():
                    out.append(t)
        return sorted(out)

    def catalog(self) -> dict:
        now = self.now()
        layers = {}
        status = "ok"
        for lid, layer in LAYERS.items():
            t = self.times(lid)
            held = self.held(lid)
            err = self.down(lid)
            if err:
                status = "down"
            newest = t.newest if t else None
            entry = {"id": lid, "label": layer.label, "title": layer.title, "step_s": layer.step_s,
                     "first": t.first if t else None, "newest": newest,
                     "age_s": now - newest if newest else None,
                     "newest_held": held[-1] if held else None, "held": len(held),
                     "status": "down" if err else "stale" if newest and now - newest > STALE_AFTER_S
                     else "ok" if t else "unknown"}
            if err:
                entry["error"] = err
            layers[lid] = entry
        return {"box": self.box.public(), "layers": layers, "credit": CREDIT, "now": now,
                "status": status, "window_s": R.WINDOW_S, "drawing": DRAWING,
                "allowance": {"per_day": self.cap, "used_today": self._used_today()},
                "source": "eumetsat_view"}

    # -- frames -------------------------------------------------------------------------------------

    def _frame_dir(self, layer_id: str) -> Path:
        # What is held: the picture for the visible, the service's own frame for the others.
        return self.dir / layer_id / ("" if layer_id == "visible" else "raw")

    def frame_file(self, layer_id: str, t: int) -> Path:
        if layer_id == "lightning":
            return self.dir / "lightning" / "raw" / f"{stamp(t)}.png"
        if layer_id == "infrared":
            return self.dir / "infrared" / DRAWING / f"{stamp(t)}.webp"
        return self.dir / layer_id / f"{stamp(t)}.webp"

    def _raw_file(self, layer_id: str, t: int) -> Path:
        return self.dir / layer_id / "raw" / f"{stamp(t)}.png"

    def check_time(self, layer_id: str, t: int) -> Times | None:
        """Raise if t is not a frame the layer can have; the times when they are known."""
        layer = LAYERS[layer_id]
        if t % layer.step_s:
            raise BadTime(f"{layer.label} frames come every {layer.step_s // 60} minutes, on the minute")
        if t > self.now() + 60:
            raise NotYet("the satellite shows only what has happened, never ahead of now")
        times = self.times(layer_id)
        if times is None:
            return None
        if t < times.first:
            raise Before(f"{layer.label} frames begin on {_day(times.first)}", first=times.first)
        if t > times.newest:
            raise NotYet(f"the newest {layer.label.lower()} frame is of {_hm(times.newest)} UTC; "
                         "the satellite shows only what has happened", newest=times.newest)
        return times

    def frame(self, layer_id: str, t: int) -> Path:
        """The frame's file, fetched first if it isn't held."""
        path = self.frame_file(layer_id, t)
        if path.is_file():
            return path
        kept = self._raw_file(layer_id, t)
        if layer_id == "infrared" and kept.is_file():
            # Held, drawn another way before: drawn again from the service's frame.
            with self._key(f"{layer_id}/{t}"):
                if not path.is_file():
                    self._write(path, R.render_infrared(kept.read_bytes()))
            return path
        times = self.check_time(layer_id, t)
        if times is None:
            raise Unavailable("EUMETSAT's view service isn't answering and this frame isn't held",
                              error=self.down(layer_id))
        with self._key(f"{layer_id}/{t}"):
            if path.is_file():
                return path
            raw = self._get(LAYERS[layer_id], t)
            if layer_id == "visible":
                self._write(path, R.render_visible(raw))
            elif layer_id == "infrared":
                self._write(self._raw_file(layer_id, t), raw)
                self._write(path, R.render_infrared(raw))
            else:
                self._write(path, raw)
        return path

    def raw(self, layer_id: str, t: int) -> bytes:
        """The service's own frame (infrared and lightning keep it, for the numbers)."""
        if layer_id == "lightning":
            return self.frame(layer_id, t).read_bytes()
        p = self._raw_file(layer_id, t)
        if not p.is_file():
            self.frame(layer_id, t)
        return p.read_bytes()

    def _get(self, layer: Layer, t: int) -> bytes:
        self.prune()
        with self._lock:
            used = self._used_today()
            if used >= self.cap:
                raise Capped(f"the twin has fetched its {self.cap} satellite frames for today; the frames "
                             "it holds still show, and new ones come after midnight UTC", per_day=self.cap)
            self._count()
        with self._slots:
            try:
                body = self._fetch(getmap_url(layer, t, self.box), user_agent=self.s.user_agent, timeout=45)
            except WebError as e:
                self.last_error = str(e)
                raise Unavailable(f"EUMETSAT's view service didn't answer: {e}") from None
        if not R.is_png(body):
            msg = body[:200].decode("utf-8", "replace").strip()
            self.last_error = f"not a frame: {msg[:120]}"
            raise Unavailable("EUMETSAT's view service answered without a frame", detail=msg[:200])
        self.last_fetch = self._now()
        self.last_error = None
        return body

    # -- the frame at a moment -----------------------------------------------------------------------

    def at_or_before(self, layer_id: str, t: int) -> int | None:
        """The frame shown at a moment: the one at or just before it (between the newest frame and
        now, the newest). Ahead of now there is none: the satellite shows only what has happened."""
        if t > self.now() + 60:
            return None
        times = self.times(layer_id)
        if times is None:
            held = [h for h in self.held(layer_id) if h <= t]
            return held[-1] if held else None
        return times.at_or_before(t)

    def newest(self, layer_id: str) -> int | None:
        times = self.times(layer_id)
        if times is not None:
            return times.newest
        held = self.held(layer_id)
        return held[-1] if held else None

    # -- lightning ------------------------------------------------------------------------------------

    def lightning(self, t: int) -> dict:
        """Lightning in the 30 minutes up to the frame at or before t: the frames read (each once),
        the image the map shows and where flashes were seen, frame by frame. A frame that can't be
        had is left out and said so; nothing is guessed for it."""
        end = self.at_or_before("lightning", t)
        if end is None:
            if t > self.now():
                raise NotYet("lightning is measured: nothing is seen ahead of now", newest=self.newest("lightning"))
            raise Before("no lightning frames reach back that far")
        cache = self.dir / "lightning" / f"window-{DRAWING}" / f"{stamp(end)}.json"
        if cache.is_file():
            try:
                return json.loads(cache.read_text("utf-8"))
            except (OSError, ValueError):
                pass
        step = LAYERS["lightning"].step_s
        first = (self.times("lightning") or Times(0, end, step)).first
        frames, missing, errors = [], [], []
        for k in range(R.WINDOW_S // step):
            ft = end - k * step
            if ft < first:
                break
            try:
                frames.append((ft, R.flash_levels(self.raw("lightning", ft))))
            except SatelliteError as e:
                missing.append(ft)
                errors.append(str(e))
        cells = []
        for ft, lv in frames:
            for c in R.flash_cells(lv, self.box):
                cells.append({"t": ft, **c, "strength": R.strength_word(c["level"])})
        image = R.render_lightning([(end - ft, lv) for ft, lv in frames], (self.box.height, self.box.width))
        out = {"at": end, "from": end - R.WINDOW_S + step, "to": end, "frames": [ft for ft, _ in frames],
               "missing": missing, "seen": bool(cells), "cells": cells, "marks": R.flash_marks(cells),
               "image": f"{stamp(end)}.png"}
        if errors:
            out["error"] = errors[0]
        img = self.dir / "lightning" / f"window-{DRAWING}" / out["image"]
        self._write(img, image)
        if not missing:
            self._write(cache, json.dumps(out).encode("utf-8"))
        return out

    def lightning_image(self, t: int) -> Path:
        return self.lightning_image_path(self.lightning(t))

    def lightning_image_path(self, info: dict) -> Path:
        return self.dir / "lightning" / f"window-{DRAWING}" / info["image"]

    # -- cloud, as the infrared sees it ----------------------------------------------------------------

    def clouds(self, t: int, points: list[dict]) -> dict:
        """The infrared's cloudiness (0 clear to 1 thick, cold cloud: the opacity the map draws)
        at each point, for the frame at or before t."""
        ft = self.at_or_before("infrared", t)
        if ft is None:
            if t > self.now():
                raise NotYet("the satellite shows only what has happened", newest=self.newest("infrared"))
            raise Before("no infrared frames reach back that far")
        cloud = R.ir_cloud(self.raw("infrared", ft))
        rows = []
        for p in points:
            c = R.cloud_at(cloud, p["lon"], p["lat"], self.box)
            if c is not None:
                rows.append({**p, "cloud": round(c, 2)})
        return {"at": ft, "rows": rows}

    # -- house keeping -----------------------------------------------------------------------------------

    def _key(self, key: str) -> threading.Lock:
        with self._lock:
            lock = self._keys.get(key)
            if lock is None:
                if len(self._keys) > 512:
                    self._keys = {k: v for k, v in self._keys.items() if v.locked()}
                lock = self._keys[key] = threading.Lock()
            return lock

    def _write(self, path: Path, body: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        tmp.write_bytes(body)
        os.replace(tmp, path)

    def _budget_file(self) -> Path:
        return self.dir / "allowance.json"

    def _day(self) -> str:
        return datetime.fromtimestamp(self._now(), tz=timezone.utc).strftime("%Y-%m-%d")

    def _read_budget(self) -> dict:
        try:
            return json.loads(self._budget_file().read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    def _used_today(self) -> int:
        return int(self._read_budget().get(self._day(), 0))

    def _count(self) -> None:
        b = self._read_budget()
        day = self._day()
        oldest = _day(self.now() - 3 * 86400)
        b = {k: v for k, v in b.items() if k >= oldest}
        b[day] = int(b.get(day, 0)) + 1
        self._write(self._budget_file(), json.dumps(b, sort_keys=True).encode("utf-8"))

    def prune(self, force: bool = False) -> int:
        """Delete frames fetched more than 48 hours ago. Returns how many went."""
        now = self._now()
        if not force and now - self._pruned < PRUNE_EVERY_S:
            return 0
        self._pruned = now
        gone = 0
        if not self.dir.is_dir():
            return 0
        for p in self.dir.rglob("*"):
            if p.is_file() and p.suffix in (".png", ".webp", ".json") and p.name != "allowance.json":
                try:
                    if now - p.stat().st_mtime > KEEP_S:
                        p.unlink()
                        gone += 1
                except OSError:
                    pass
        if gone:
            log.info("eumetview: pruned %d frames older than 48 hours", gone)
        return gone

    def freshness(self) -> dict:
        """For the data sources panel: the newest frame of each layer read so far and its age."""
        out = {}
        for lid in LAYERS:
            hit = self._times.get(lid)
            if hit is None:
                continue
            at, times, err = hit
            out[lid] = {"read_at": at, "newest": times.newest if times else None, "error": err}
        return out


def _day(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%d")


def _hm(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%H:%M")


_shared: Satellite | None = None
_shared_lock = threading.Lock()


def satellite_of(agent) -> Satellite:
    """The agent's satellite service (made on first use)."""
    s = getattr(agent, "satellite", None)
    if s is None:
        with _shared_lock:
            s = getattr(agent, "satellite", None)
            if s is None:
                s = Satellite(agent.settings)
                agent.satellite = s
    return s


__all__ = ["Satellite", "SatelliteError", "NotYet", "Before", "BadTime", "Capped", "Unavailable",
           "satellite_of", "CREDIT"]
