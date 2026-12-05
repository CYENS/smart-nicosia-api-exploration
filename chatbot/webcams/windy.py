"""Windy's Webcams API v3, read the way its documentation and terms ask
(https://api.windy.com/webcams/docs, /terms, /version-transfer; read 5 December 2026).

- One header, `x-windy-api-key`, from WINDY_WEBCAMS_API_KEY in the environment (WINDY_WEBCAMS_KEY is
  still accepted; WINDY_API_KEY is another Windy product's key and is never read). The key never leaves
  this module: it is not in the settings, not in an error, not in a log line.
- `island()`: every camera in Cyprus (`countries=CY`), 50 a page, with its location, player,
  links and categories. The service keeps it for a day, on disk too.
- `pictures(ids)`: the pictures of some cameras (`webcamIds`, 50 at most a call). The docs say
  their links carry a token that lasts 10 minutes on the free tier (24 hours on the professional),
  so the service asks again before then, never more often than every 5 minutes. Checked against the
  live API on 6 December 2026 with the free key: the links were imgproxy.windy.com paths ending
  `current/original.jpg?v=2` with no token at all, the same link for every picture of a camera
  (served with `max-age=150`), so the renewal mostly brings each picture's new taken time, and the
  page reloads a picture when that time changes.
- Every camera names its provider's page (`urls.provider`); the operator's name comes from it.
- `images` holds a URL per size name (`icon` and the others the tier allows) and each size's
  width and height; sizes are picked by width, not by name, and never stretched.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import datetime, timedelta

from chatbot.web import Throttle, WebError
from chatbot.webcams.inventory import WINDY_CREDIT, WINDY_PAGE, windy_player
from chatbot.webcams.model import Cam, heading_from_title, iso, parse_time, shows_from_categories, status_of, windy_cam_id

log = logging.getLogger(__name__)

API = "https://api.windy.com/webcams/api/v3/webcams"
KEY_ENVS = ("WINDY_WEBCAMS_API_KEY", "WINDY_WEBCAMS_KEY")  # the setting's name, then an older one still accepted
COUNTRY = "CY"
PAGE = 50  # the API's most per call
MAX_OFFSET = 1000  # the free tier's furthest page
TOKEN_S = 600  # a picture link's life on the free tier
TOKEN_SLACK_S = 30  # taken off it, for the clocks and the trip
LIST_INCLUDE = "categories,location,player,urls"
PICTURE_INCLUDE = "images"
THUMB_MIN_W = 200  # the smallest size good enough for a gallery tile
# Who runs a camera, by its provider's site (`urls.provider`); any other site is named by its host.
OPERATORS = {"kitasweather.com": "Kitas Weather", "newsincyprus.com": "News in Cyprus",
             "vassosnissiplage.com": "Vassos Nissi Plage"}


def operator_of(provider: str | None) -> str:
    host = urllib.parse.urlsplit(provider or "").netloc.lower().removeprefix("www.")
    if not host:
        return "A Windy.com contributor"
    return OPERATORS.get(host, host)

Fetch = Callable[[str, dict], dict]


def key() -> str | None:
    """The Windy key from the environment, or None. Never print it."""
    for name in KEY_ENVS:
        k = (os.environ.get(name) or "").strip()
        if k:
            return k
    return None


class WindyClient:
    def __init__(self, user_agent: str, *, fetch: Fetch | None = None, key_of: Callable[[], str | None] = key,
                 interval_s: float = 1.0):
        self.user_agent = user_agent
        self._fetch = fetch or self._http
        self._key = key_of
        self._throttle = Throttle(interval_s)
        self.calls = 0  # requests made, for the tests and the sources panel

    @property
    def has_key(self) -> bool:
        return self._key() is not None

    def _http(self, url: str, params: dict) -> dict:
        k = self._key()
        if not k:
            raise WebError("no Windy key is set (WINDY_WEBCAMS_API_KEY)")
        self._throttle.wait()
        req = urllib.request.Request(f"{url}?{urllib.parse.urlencode(params)}", headers={
            "User-Agent": self.user_agent, "Accept": "application/json", "x-windy-api-key": k})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise WebError(f"api.windy.com refused the key (HTTP {e.code}); check WINDY_WEBCAMS_API_KEY") from None
            raise WebError(f"api.windy.com answered HTTP {e.code}") from None
        except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionError) as e:
            raise WebError(f"api.windy.com unreachable: {getattr(e, 'reason', e)}") from None
        except ValueError:
            raise WebError("api.windy.com returned something that isn't JSON") from None

    def _get(self, params: dict) -> dict:
        self.calls += 1
        body = self._fetch(API, params)
        if not isinstance(body, dict) or not isinstance(body.get("webcams"), list):
            raise WebError("api.windy.com returned an unexpected shape")
        return body

    def island(self) -> list[dict]:
        """Every Windy camera in Cyprus, as the API gives them (without pictures)."""
        out: list[dict] = []
        offset = 0
        while offset <= MAX_OFFSET:
            body = self._get({"countries": COUNTRY, "limit": PAGE, "offset": offset, "include": LIST_INCLUDE, "lang": "en"})
            page = body["webcams"]
            out += page
            total = body.get("total") if isinstance(body.get("total"), (int, float)) else len(out)
            offset += PAGE
            if not page or len(out) >= total:
                break
        return out

    def pictures(self, windy_ids: list[int]) -> dict[int, dict]:
        """The pictures of these cameras, by Windy id: {"images", "lastUpdatedOn", "status"}."""
        out: dict[int, dict] = {}
        ids = sorted(set(int(i) for i in windy_ids))
        for i in range(0, len(ids), PAGE):
            chunk = ids[i:i + PAGE]
            body = self._get({"webcamIds": ",".join(map(str, chunk)), "limit": PAGE, "include": PICTURE_INCLUDE, "lang": "en"})
            for w in body["webcams"]:
                if isinstance(w, dict) and w.get("webcamId") is not None:
                    out[int(w["webcamId"])] = w
        return out


def _sizes(images: dict) -> list[tuple[str, int, int]]:
    """(name, width, height) of each size the tier gives, smallest first."""
    sizes = images.get("sizes") if isinstance(images, dict) else None
    cur = images.get("current") if isinstance(images, dict) else None
    if not isinstance(sizes, dict) or not isinstance(cur, dict):
        return []
    out = []
    for name, wh in sizes.items():
        if isinstance(wh, dict) and isinstance(cur.get(name), str) and cur[name].startswith("https://"):
            w, h = wh.get("width"), wh.get("height")
            if isinstance(w, (int, float)) and isinstance(h, (int, float)) and w > 0 and h > 0:
                out.append((name, int(w), int(h)))
    return sorted(out, key=lambda t: t[1])


def picture_fields(w: dict, fetched_at: datetime, token_s: int = TOKEN_S) -> dict:
    """A camera's picture from an API answer: the largest size for the inspector, the smallest
    of at least THUMB_MIN_W for tiles, when it was taken and when its link runs out."""
    images = w.get("images") or {}
    sizes = _sizes(images)
    if not sizes:
        return {"image_url": None, "thumb_url": None, "image_size": None, "taken_at": iso(parse_time(w.get("lastUpdatedOn"))),
                "expires_at": None}
    big = sizes[-1]
    thumb = next((s for s in sizes if s[1] >= THUMB_MIN_W), big)
    cur = images["current"]
    return {"image_url": cur[big[0]], "thumb_url": cur[thumb[0]], "image_size": [big[1], big[2]],
            "taken_at": iso(parse_time(w.get("lastUpdatedOn"))),
            "expires_at": iso(fetched_at + timedelta(seconds=token_s - TOKEN_SLACK_S))}


def parse(w: dict) -> Cam | None:
    """One API camera in the twin's shape (no picture yet), or None without a position."""
    loc = w.get("location") or {}
    lat, lon = loc.get("latitude"), loc.get("longitude")
    wid = w.get("webcamId")
    if wid is None or not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
        return None
    title = str(w.get("title") or f"Webcam {wid}")
    player = w.get("player") or {}
    urls = w.get("urls") or {}
    city = str(loc.get("city") or "").strip()
    place = city if city and city.lower() != "unknown" else (title.split(":")[0].split("›")[0].strip() or "Cyprus")
    return {
        "id": windy_cam_id(wid), "windy_id": int(wid), "name": title.replace(" › ", ", "), "title": title,
        "place": place, "lat": round(float(lat), 5), "lon": round(float(lon), 5),
        "heading_deg": heading_from_title(title), "shows": shows_from_categories(w.get("categories"), title),
        "operator": operator_of(urls.get("provider")), "operator_url": urls.get("provider") or None,
        "source": "windy", "page_url": urls.get("detail") or WINDY_PAGE.format(id=wid),
        "show": "player", "player_url": player.get("day") or windy_player(wid, "day"),
        "live_player_url": player.get("live") or None,
        "credit": WINDY_CREDIT, "active": w.get("status", "active") == "active",
        "status": "unknown", "image_url": None, "thumb_url": None, "image_size": None, "taken_at": None,
        "expires_at": None, "elevation_m": None,
        "position": {"how": "Windy's position", "within_km": 0.1},
        "terms": "A picture from Windy's API, linked to its page on windy.com; the day's timelapse in Windy's player.",
        "last_updated": w.get("lastUpdatedOn"),
    }


def with_picture(cam: Cam, w: dict | None, fetched_at: datetime, now: datetime) -> Cam:
    """The camera with its picture from a pictures() answer (or its status without one)."""
    out = dict(cam)
    if w is None:
        out["status"] = status_of(parse_time(cam.get("last_updated")), now, cam.get("active", True))
        return out
    out.update(picture_fields(w, fetched_at))
    out["active"] = w.get("status", "active") == "active"
    out["status"] = status_of(parse_time(out["taken_at"]), now, out["active"])
    if out["image_url"]:
        out["show"] = "image"
    return out
