"""One shape for every webcam, whichever provider it came from, and the small rules every
provider shares: where a title says a camera looks, what a camera shows, how fresh a picture is,
and how it may be shown (a picture, the operator's own player, or a link out only).

A camera is a plain dict (`Cam`), so the routes, the entity kind and the tool hand it on as JSON.
`public()` is what leaves the server: the sibling feature (snow on Troodos) and the page rely on
`id, name, lat, lon, elevation_m, heading_deg, show, image_url, taken_at, player_url, page_url,
operator, distance_km`; add fields, never rename these.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone

ID_RE = re.compile(r"^webcam-[a-z0-9][a-z0-9-]{1,60}$")
WINDY_ID_RE = re.compile(r"^webcam-windy-(\d{6,12})$")
SHOWS = ("mountain", "coast", "town", "ski_slope")
SHOW_LABELS = {"mountain": "Mountain", "coast": "Coast", "town": "Town", "ski_slope": "Ski slope"}
SHOW_MODES = ("image", "player", "link")
STATUSES = ("live", "stale", "offline", "unknown")
LIVE_MAX_MIN = 60  # a picture older than this is stale
OFFLINE_AFTER_DAYS = 7  # and older than this, the camera is taken as off
FOV_DEG = 60  # the cone drawn where a heading is known: a typical webcam's field of view

COMPASS = (("north-east", 45), ("north-west", 315), ("south-east", 135), ("south-west", 225),
           ("north", 0), ("east", 90), ("south", 180), ("west", 270))
COMPASS_8 = ("north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west")

# Windy's categories to what a camera shows, first match wins.
WINDY_CATEGORIES = (("sportArea", "ski_slope"), ("mountain", "mountain"), ("beach", "coast"),
                    ("coast", "coast"), ("port", "coast"), ("city", "town"), ("village", "town"),
                    ("square", "town"), ("traffic", "town"), ("building", "town"),
                    ("landscape", "mountain"), ("forest", "mountain"))

Cam = dict


def windy_cam_id(windy_id: int | str) -> str:
    return f"webcam-windy-{int(windy_id)}"


def windy_id_of(cam_id: str) -> int | None:
    m = WINDY_ID_RE.match(cam_id or "")
    return int(m.group(1)) if m else None


def heading_from_title(title: str | None) -> int | None:
    """'Pera Pedi › North' or 'Ayia Napa: South-east, Nissi Beach' -> the bearing it looks at."""
    if not title:
        return None
    parts = re.split(r"\s*[›>:,]\s*", title.lower())
    for part in parts[1:]:  # the first part is the place
        word = re.sub(r"\s+", "-", part.strip())
        for name, deg in COMPASS:
            if word == name:
                return deg
    return None


def compass_word(deg: float | None) -> str | None:
    if deg is None:
        return None
    return COMPASS_8[int(((deg % 360) + 22.5) // 45) % 8]


def shows_from_categories(categories: list | None, title: str = "") -> str:
    ids = [c.get("id") if isinstance(c, dict) else c for c in (categories or [])]
    for cat, shows in WINDY_CATEGORIES:
        if cat in ids:
            return shows
    t = title.lower()
    if any(w in t for w in ("ski", "slope", "piste")):
        return "ski_slope"
    if any(w in t for w in ("beach", "marina", "bay", "harbour", "port", "sea")):
        return "coast"
    return "town"


def parse_time(v: object) -> datetime | None:
    if not isinstance(v, str) or not v:
        return None
    try:
        dt = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z") if dt else None


def status_of(taken_at: datetime | None, now: datetime, active: bool = True) -> str:
    """live (a picture in the last hour), stale (older), offline (the operator took it down,
    or nothing for a week), unknown (the twin can't see the picture: a player or a link)."""
    if not active:
        return "offline"
    if taken_at is None:
        return "unknown"
    age_min = (now - taken_at).total_seconds() / 60
    if age_min > OFFLINE_AFTER_DAYS * 1440:
        return "offline"
    return "live" if age_min <= LIVE_MAX_MIN else "stale"


def age_words(taken_at: datetime | None, now: datetime) -> str | None:
    """'4 minutes ago', '3 hours ago', '3 days ago', in plain words."""
    if taken_at is None:
        return None
    s = max(0.0, (now - taken_at).total_seconds())
    if s < 90:
        return "just now"
    m = round(s / 60)
    if m < 60:
        return f"{m} minutes ago"
    h = round(s / 3600)
    if h < 36:
        return "1 hour ago" if h == 1 else f"{h} hours ago"
    d = round(s / 86400)
    return "1 day ago" if d == 1 else f"{d} days ago"


def status_label(cam: Cam, now: datetime) -> str:
    st = cam.get("status")
    taken = parse_time(cam.get("taken_at"))
    if st == "live":
        return f"Live, picture taken {age_words(taken, now)}"
    if st == "stale":
        return f"Last picture {age_words(taken, now)}"
    if st == "offline":
        return "Offline" + (f", last picture {age_words(taken, now)}" if taken else "")
    if cam.get("show") == "player":
        return "Plays in the operator's own player"
    return "On the operator's page"


def km_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(h))


def cone(lat: float, lon: float, heading: float, km: float = 1.2, fov: float = FOV_DEG, steps: int = 8) -> list:
    """The view as a ring of [lon, lat]: the camera, then an arc `km` out across the field of view."""
    ring = [[lon, lat]]
    k = math.cos(math.radians(lat))
    for i in range(steps + 1):
        b = math.radians(heading - fov / 2 + fov * i / steps)
        ring.append([round(lon + math.sin(b) * km / (111.32 * k), 6), round(lat + math.cos(b) * km / 110.574, 6)])
    ring.append([lon, lat])
    return ring


PUBLIC_FIELDS = ("id", "name", "title", "place", "lat", "lon", "elevation_m", "heading_deg", "fov_deg", "looking",
                 "shows", "shows_label", "show", "image_url", "thumb_url", "image_size", "taken_at", "expires_at",
                 "age_words", "player_url", "live_player_url", "page_url", "operator", "operator_url", "source",
                 "status", "status_label", "credit", "terms", "position", "distance_km")


def public(cam: Cam, now: datetime) -> dict:
    """The camera as it leaves the server: every public field, the picture only while its link
    is still good (an expired one is dropped, and the camera falls back to its player or link)."""
    out = {k: cam.get(k) for k in PUBLIC_FIELDS}
    expires = parse_time(cam.get("expires_at"))
    if out["image_url"] and expires is not None and expires <= now:
        out["image_url"] = out["thumb_url"] = None
        out["expires_at"] = None
    if out["show"] == "image" and not out["image_url"]:
        out["show"] = "player" if out["player_url"] else "link"
    out["looking"] = compass_word(out["heading_deg"])
    out["fov_deg"] = FOV_DEG if out["heading_deg"] is not None else None
    out["shows_label"] = SHOW_LABELS.get(out["shows"] or "", None)
    out["age_words"] = age_words(parse_time(out["taken_at"]), now)
    out["status_label"] = status_label(out, now)
    return out
