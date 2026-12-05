"""The twin's one `Webcams`: every camera around Cyprus in one shape, from one provider.

- `windy` (WINDY_WEBCAMS_API_KEY set): Windy's island list, read once a day and kept on disk; the
  pictures asked for on demand, all of them in one call shared by everyone looking, renewed
  before their links run out and never more often than every 5 minutes. The other operators'
  cameras from the inventory join them (link out only).
- `curated` (no key): the committed inventory. Windy's cameras play in Windy's own player,
  the others link out. The twin sees no picture, so it never says how fresh one is.
- `fake`: the inventory with generated pictures (tests, browser checks, screenshots).

No picture is ever fetched, proxied or stored by the twin: it hands the page Windy's own links
(the fake provider's are drawn here). The ground's height under each camera comes from the
twin's terrain tiles, in the background, once per camera.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path

from chatbot.settings import CACHE_DIR, Settings
from chatbot.web import WebError
from chatbot.webcams import fake, inventory
from chatbot.webcams.model import SHOWS, Cam, km_between, parse_time, public, status_of
from chatbot.webcams.windy import TOKEN_S, TOKEN_SLACK_S, WindyClient, parse, with_picture

log = logging.getLogger(__name__)

LIST_TTL_S = 24 * 3600  # Windy's island list: once a day
PICTURE_MIN_S = 300  # pictures: never more often than every 5 minutes
RENEW_LEFT_S = 300  # and renewed when less than this is left on their links
RETRY_S = 60  # after a failed read, wait this long before asking again
PROVIDERS = ("windy", "curated", "fake")
BACKGROUND_HEIGHTS = True  # the tests switch the background terrain reads off (tests/conftest.py)


class Webcams:
    def __init__(self, settings: Settings, *, provider: str | None = None, client: WindyClient | None = None,
                 height: Callable[[float, float], float] | None = None,
                 now: Callable[[], datetime] | None = None, cache_dir: Path | None = CACHE_DIR / "webcams",
                 background: bool = True, inventory_path: Path = inventory.PATH):
        self.settings = settings
        chosen = provider or getattr(settings, "webcams", "curated")
        self.provider = chosen if chosen in PROVIDERS else "curated"
        self.client = client or WindyClient(settings.user_agent)
        self._height = height
        self._now = now or (lambda: datetime.now(timezone.utc))
        self.cache_dir = cache_dir
        self.background = background
        self.inventory_path = inventory_path
        self._lock = threading.Lock()
        self._pic_lock = threading.Lock()  # one picture fetch at a time, shared by all who wait
        self._list: list[Cam] | None = None
        self._list_at: float | None = None  # when the island list was read (epoch s)
        self._list_error: str | None = None
        self._list_tried: float = -1e18
        self._pics: dict[int, dict] = {}
        self._pics_at: datetime | None = None  # when the pictures were read
        self._pics_error: str | None = None
        self._pics_tried: datetime | None = None
        self._heights: dict[str, float | None] = {}
        self._height_thread: threading.Thread | None = None

    # -- what is shown ----------------------------------------------------------------------------

    def now(self) -> datetime:
        return self._now()

    @property
    def mode(self) -> str:
        """What actually runs: windy only with a key, else the inventory."""
        if self.provider == "windy" and not self.client.has_key:
            return "curated"
        return self.provider

    def cameras(self) -> list[Cam]:
        """Every camera, with its picture where there is one, its status and its height."""
        now = self.now()
        mode = self.mode
        if mode == "fake":
            cams = fake.cameras(inventory.load(self.inventory_path), now)
        elif mode == "windy":
            cams = self._windy(now)
        else:
            cams = inventory.load(self.inventory_path)
        self._fill_heights(cams)
        for c in cams:
            c["elevation_m"] = self._heights.get(c["id"])
        return cams

    def all(self) -> list[dict]:
        now = self.now()
        return [public(c, now) for c in self.cameras()]

    def listed(self) -> list[dict]:
        """Every camera from what is already at hand, asking no one anything (no picture, no
        list): quick enough for search on every keystroke and for an entity's neighbours."""
        now = self.now()
        mode = self.mode
        if mode == "fake":
            cams = fake.cameras(inventory.load(self.inventory_path), now)
        elif mode == "windy" and self._list is not None:
            cams = [dict(c) for c in self._list]
        elif mode == "windy" and (disk := self._read_disk()):
            cams = self._merge(disk[0])
        else:
            cams = inventory.load(self.inventory_path)
        for c in cams:
            c["elevation_m"] = self._heights.get(c["id"])
        return [public(c, now) for c in cams]

    def near(self, lat: float, lon: float, km: float = 25.0, limit: int | None = None) -> list[dict]:
        now = self.now()
        out = []
        for c in self.cameras():
            d = km_between(lat, lon, c["lat"], c["lon"])
            if d <= km:
                p = public(c, now)
                p["distance_km"] = round(d, 1)
                out.append(p)
        out.sort(key=lambda p: (p["distance_km"], p["name"]))
        return out[:limit] if limit else out

    def box(self, south: float, west: float, north: float, east: float) -> list[dict]:
        now = self.now()
        return [public(c, now) for c in self.cameras() if south <= c["lat"] <= north and west <= c["lon"] <= east]

    def get(self, cam_id: str) -> dict | None:
        cid = (cam_id or "").strip().lower()
        now = self.now()
        for c in self.cameras():
            if c["id"] == cid:
                return public(c, now)
        return None

    def summary(self, cams: list[dict] | None = None) -> dict:
        cams = self.all() if cams is None else cams
        count = {s: sum(1 for c in cams if c["status"] == s) for s in ("live", "stale", "offline", "unknown")}
        shows = {s: sum(1 for c in cams if c["show"] == s) for s in ("image", "player", "link")}
        return {"total": len(cams), **count, "pictures": shows["image"], "players": shows["player"],
                "links": shows["link"], "provider": self.mode, "key": self.client.has_key,
                "key_wanted": self.provider == "windy" or self.mode != "windy"}

    def credit(self, cams: list[dict]) -> str:
        return "; ".join(dict.fromkeys(c["credit"] for c in cams if c.get("credit"))) or inventory.WINDY_CREDIT

    def health(self) -> dict:
        """For the data sources panel: what was read, when, and what went wrong."""
        return {"provider": self.provider, "mode": self.mode, "key": self.client.has_key,
                "list_at": self._list_at, "list_error": self._list_error,
                "pictures_at": self._pics_at.timestamp() if self._pics_at else None,
                "pictures_error": self._pics_error, "calls": self.client.calls,
                "count": len(self._list) if self._list is not None else None}

    # -- Windy ------------------------------------------------------------------------------------

    def _cache_path(self) -> Path | None:
        return self.cache_dir / "windy_island.json" if self.cache_dir else None

    def _read_disk(self) -> tuple[list[dict], float] | None:
        path = self._cache_path()
        try:
            body = json.loads(path.read_text(encoding="utf-8")) if path else None
        except (OSError, ValueError):
            return None
        if not isinstance(body, dict) or not isinstance(body.get("webcams"), list):
            return None
        return body["webcams"], float(body.get("read_at") or 0)

    def _write_disk(self, raw: list[dict], at: float) -> None:
        path = self._cache_path()
        if not path:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            # The list only: positions, titles, players and links. Never a picture or its link.
            path.write_text(json.dumps({"read_at": at, "webcams": raw}, ensure_ascii=False), encoding="utf-8")
        except OSError as e:
            log.info("webcams: the island list could not be kept on disk: %s", e)

    def _island(self) -> list[Cam]:
        """Windy's island list, read at most once a day (from the disk when it is young enough),
        with the inventory's link-only cameras of other operators beside it."""
        now_s = self.now().timestamp()
        with self._lock:
            if self._list is not None and self._list_at is not None and now_s - self._list_at < LIST_TTL_S:
                return self._list
            if self._list is None:
                disk = self._read_disk()
                if disk and now_s - disk[1] < LIST_TTL_S:
                    self._list, self._list_at = self._merge(disk[0]), disk[1]
                    return self._list
            if now_s - self._list_tried < RETRY_S and self._list is not None:
                return self._list
            self._list_tried = now_s
            try:
                raw = self.client.island()
                for w in raw:
                    w.pop("images", None)  # never kept
                self._list, self._list_at, self._list_error = self._merge(raw), now_s, None
                self._write_disk(raw, now_s)
            except WebError as e:
                self._list_error = str(e)
                log.info("webcams: Windy's island list could not be read: %s", e)
                if self._list is None:
                    disk = self._read_disk()
                    if disk:
                        self._list, self._list_at = self._merge(disk[0]), disk[1]
                    else:  # nothing read yet: the inventory stands in
                        self._list = inventory.load(self.inventory_path)
            return self._list

    def _merge(self, raw: list[dict]) -> list[Cam]:
        cams = [c for c in (parse(w) for w in raw) if c is not None]
        known = {c["id"] for c in cams}
        cur = {c["id"]: c for c in inventory.load(self.inventory_path)}
        for c in cams:  # Windy's position and provider; the inventory's plain name, place and look
            inv = cur.get(c["id"])
            if inv:
                c["name"], c["place"] = inv["name"], inv["place"]
                if inv.get("operator_url") and not c.get("operator_url"):
                    c["operator_url"] = inv["operator_url"]
                if c["operator"] == "A Windy.com contributor" and inv.get("operator"):
                    c["operator"] = inv["operator"]
                if c["heading_deg"] is None:
                    c["heading_deg"] = inv.get("heading_deg")
                if inv.get("shows") in SHOWS:
                    c["shows"] = inv["shows"]
        others = [c for c in cur.values() if not c.get("windy_id") and c["id"] not in known]
        return cams + others

    def _windy(self, now: datetime) -> list[Cam]:
        cams = self._island()
        self._renew_pictures([c["windy_id"] for c in cams if c.get("windy_id")], now)
        pics, at = self._pics, self._pics_at
        out = []
        for c in cams:
            if c.get("windy_id") and at is not None:
                out.append(with_picture(c, pics.get(c["windy_id"]), at, now))
            elif c.get("windy_id"):
                out.append({**c, "status": status_of(parse_time(c.get("last_updated")), now, c.get("active", True))})
            else:
                out.append(dict(c))
        return out

    def _links_left(self, now: datetime) -> float:
        if self._pics_at is None:
            return -1.0
        return (self._pics_at + timedelta(seconds=TOKEN_S - TOKEN_SLACK_S) - now).total_seconds()

    def _renew_pictures(self, windy_ids: list[int], now: datetime) -> None:
        """Ask Windy for the pictures again when their links have less than RENEW_LEFT_S left,
        at most every PICTURE_MIN_S, one call for everyone who is waiting."""
        if not windy_ids:
            return
        with self._pic_lock:
            if self._pics_at is not None and (now - self._pics_at).total_seconds() < PICTURE_MIN_S:
                return
            if self._links_left(now) > RENEW_LEFT_S and set(windy_ids) <= set(self._pics):
                return
            if self._pics_tried is not None and (now - self._pics_tried).total_seconds() < RETRY_S and self._pics_error:
                return
            self._pics_tried = now
            try:
                self._pics = self.client.pictures(windy_ids)
                self._pics_at, self._pics_error = now, None
            except WebError as e:
                self._pics_error = str(e)
                log.info("webcams: Windy's pictures could not be read: %s", e)

    # -- heights ----------------------------------------------------------------------------------

    def _fill_heights(self, cams: list[Cam]) -> None:
        if self._height is None:
            return
        todo = [(c["id"], c["lat"], c["lon"]) for c in cams if c["id"] not in self._heights]
        if not todo:
            return
        if not self.background:
            self._heights_for(todo)
            return
        if not BACKGROUND_HEIGHTS:
            return
        with self._lock:
            if self._height_thread is not None and self._height_thread.is_alive():
                return
            self._height_thread = threading.Thread(target=self._heights_for, args=(todo,), daemon=True,
                                                   name="webcam-heights")
            self._height_thread.start()

    def _heights_for(self, todo: list[tuple[str, float, float]]) -> None:
        for cid, lat, lon in todo:
            try:
                h = self._height(lat, lon)
                self._heights[cid] = round(h) if isinstance(h, (int, float)) and h == h else None
            except Exception as e:  # noqa: BLE001 - a camera without its height still shows
                log.info("webcams: no height for %s: %s", cid, e)
                self._heights[cid] = None
                time.sleep(0)

    # -- the fake provider's pictures -------------------------------------------------------------

    def fake_picture(self, cam_id: str, t: int | None, thumb: bool = False) -> str | None:
        if self.mode != "fake":
            return None
        cam = next((c for c in inventory.load(self.inventory_path) if c["id"] == cam_id), None)
        if cam is None:
            return None
        at = datetime.fromtimestamp(t, tz=timezone.utc) if t else fake.taken_at(cam_id, self.now())
        return fake.svg(cam, at, thumb)

    def fake_player(self, cam_id: str) -> str | None:
        if self.mode != "fake":
            return None
        cam = next((c for c in inventory.load(self.inventory_path) if c["id"] == cam_id), None)
        return fake.player(cam, fake.taken_at(cam_id, self.now())) if cam else None
