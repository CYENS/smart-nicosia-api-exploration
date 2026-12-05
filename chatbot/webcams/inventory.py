"""The committed inventory, `data/webcams_cyprus.json`: the island's cameras the twin can show
without a Windy key. Windy's play in Windy's own embed player (a page Windy offers for embedding,
with no key) and link to their page on windy.com; the other operators' link out only.

`check()` is what the tests hold every entry to: a position on or near the island, an operator,
a page link, a show mode it is allowed and a terms note.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from chatbot.settings import ROOT
from chatbot.webcams.model import ID_RE, SHOW_MODES, SHOWS, Cam, windy_cam_id

PATH = ROOT / "data" / "webcams_cyprus.json"
BOX = (34.4, 32.2, 35.75, 34.65)  # lat_min, lon_min, lat_max, lon_max: the island and its capes
WINDY_PLAYER = "https://webcams.windy.com/webcams/public/embed/player/{id}/{kind}"
WINDY_PAGE = "https://windy.com/webcams/{id}"  # as the API gives urls.detail
WINDY_CREDIT = "Webcams provided by windy.com"


def windy_player(windy_id: int, kind: str = "day") -> str:
    return WINDY_PLAYER.format(id=int(windy_id), kind=kind)


@lru_cache(maxsize=4)
def _read(path: Path) -> tuple[dict, ...]:
    body = json.loads(path.read_text(encoding="utf-8"))
    return tuple(body.get("cameras") or ())


def load(path: Path = PATH) -> list[Cam]:
    """Every camera of the inventory in the one shape, a fresh copy each call."""
    out = []
    for raw in _read(path):
        cam = dict(raw)
        wid = cam.get("windy_id")
        if wid:
            cam["id"] = windy_cam_id(wid)
            cam.setdefault("page_url", WINDY_PAGE.format(id=wid))
            cam["player_url"] = windy_player(wid, "day")
            cam["credit"] = WINDY_CREDIT
        else:
            cam["player_url"] = None
            cam["credit"] = f"Webcam: {cam.get('operator')}"
        cam.update({"image_url": None, "thumb_url": None, "taken_at": None, "expires_at": None,
                    "elevation_m": None, "status": "unknown", "active": True, "live_player_url": None})
        out.append(cam)
    return out


def check(cam: dict) -> list[str]:
    """What is wrong with an inventory entry, in words (empty: nothing)."""
    bad = []
    if not ID_RE.match(str(cam.get("id") or "")):
        bad.append("an id like webcam-windy-1611067697 or webcam-skicyprus-zeus")
    lat, lon = cam.get("lat"), cam.get("lon")
    if not (isinstance(lat, (int, float)) and isinstance(lon, (int, float))
            and BOX[0] <= lat <= BOX[2] and BOX[1] <= lon <= BOX[3]):
        bad.append("a position on the island")
    for key in ("name", "operator", "page_url", "terms", "source"):
        if not isinstance(cam.get(key), str) or not cam[key].strip():
            bad.append(f"a {key}")
    if not str(cam.get("page_url") or "").startswith("https://"):
        bad.append("a page link over https")
    if cam.get("show") not in SHOW_MODES:
        bad.append(f"a show mode, one of {SHOW_MODES}")
    if cam.get("show") == "player" and not cam.get("windy_id"):
        bad.append("a player only where the operator offers one (Windy's)")
    if cam.get("show") == "image":
        bad.append("no picture in the inventory: pictures come from an API, never from git")
    if cam.get("shows") not in SHOWS:
        bad.append(f"what it shows, one of {SHOWS}")
    h = cam.get("heading_deg")
    if h is not None and not (isinstance(h, (int, float)) and 0 <= h < 360):
        bad.append("a heading from 0 to 359, or none")
    pos = cam.get("position")
    if not isinstance(pos, dict) or not pos.get("how") or not isinstance(pos.get("within_km"), (int, float)):
        bad.append("how its position is known and how close")
    return bad
