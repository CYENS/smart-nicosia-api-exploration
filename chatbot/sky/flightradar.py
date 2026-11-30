"""Live flights over Cyprus from the feed behind Flightradar24's own web map.

This is an unofficial use of Flightradar24's web feed. Flightradar24 publishes no reuse licence
for it and its terms forbid automated reading; the owner chose to read it anyway, knowing that.
So it is read gently: one bounds request for the whole island at most every `BOUNDS_MIN_S`
seconds however many pages, tools and inspectors ask, a flight's details only when someone opens
that flight (kept `DETAILS_TTL_S`), only the user agent header, and a growing pause after any
error (longer after a 403 or 429). When it fails or changes shape, adsb.lol takes over
(`chatbot/sky/aircraft.py`). See docs/flight-radar.md for the URLs and the response shapes.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime
from pathlib import Path

log = logging.getLogger(__name__)

# north, south, west, east: Cyprus and its approaches, so Larnaca, Paphos and Ercan traffic shows.
BOUNDS = (36.2, 33.5, 31.5, 35.5)
FEED_URL = "https://data-cloud.flightradar24.com/zones/fcgi/feed.js"
FEED_PARAMS = (
    "faa=1&satellite=1&mlat=1&flarm=1&adsb=1&gnd=1&air=1&vehicles=0&estimated=1"
    "&maxage=14400&gliders=1&stats=0"
)
DETAILS_URL = "https://data-live.flightradar24.com/clickhandler/?version=1.5&flight={id}"
# Every flight to or from the island's airports, wherever it is in the world, in one request.
AIRPORTS = ("LCA", "PFO")
AIRPORTS_MIN_S = 30.0  # at most one airports request per this many seconds
# One flight anywhere, by its callsign (WZZ5668) or flight number (W64666), instead of an area.
FIND_URL = FEED_URL + "?{field}={code}&" + FEED_PARAMS
FIND_TTL_S = 12.0  # a found flight is asked again at most this often
FIND_MISS_TTL_S = 60.0  # a code that found nothing is not asked again for this long
FIND_MIN_S = 2.0  # at most one find request per this many seconds
WEB_URL = "https://www.flightradar24.com/"

BOUNDS_MIN_S = 12.0  # at most one bounds request per this many seconds
DETAILS_TTL_S = 300.0  # a flight's details are kept this long
DETAILS_MIN_S = 2.0  # at most one details request per this many seconds
DETAILS_KEEP = 64  # flights whose details are kept in memory
BACKOFF_FIRST_S = 30.0
BACKOFF_MAX_S = 900.0
BLOCKED_S = 600.0  # the pause after a 403 or 429

_ID = re.compile(r"^[0-9a-f]{6,12}$")
FLIGHT_CODE = re.compile(r"^[A-Z0-9]{2,3}[0-9]{1,4}[A-Z]{0,2}$")


def flight_code(text):
    """A flight number or callsign as typed (wzz 5668, W6 4666), or None if it is not one."""
    code = re.sub(r"[\s-]", "", (text or "")).upper()
    if not FLIGHT_CODE.match(code) or not any(c.isalpha() for c in code):
        return None
    return code
_HTTP = re.compile(r"HTTP (\d{3})")


class FeedShapeError(ValueError):
    """The feed answered with something that isn't the shape this client reads."""


def airports_url(airports: tuple[str, ...] = AIRPORTS) -> str:
    return f"{FEED_URL}?airport={','.join(airports)}&{FEED_PARAMS}"


def bounds_url(bounds: tuple[float, float, float, float] = BOUNDS) -> str:
    n, s, w, e = bounds
    return f"{FEED_URL}?bounds={n:.2f},{s:.2f},{w:.2f},{e:.2f}&{FEED_PARAMS}"


def _str(v: object) -> str | None:
    if not isinstance(v, str):
        return None
    s = v.strip()
    return s or None


def _num(v: object) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v)


def parse_feed(payload: object, now: datetime) -> list[dict]:
    """The flights in a bounds feed response, in the layer's aircraft shape (positions only;
    `chatbot.sky.aircraft` adds the family, the distance and the trail).

    Raises FeedShapeError when the response isn't the feed this reads, so the caller falls back.
    """
    if not isinstance(payload, dict) or not ("full_count" in payload or "version" in payload):
        raise FeedShapeError("the Flightradar24 feed answered without its usual fields")
    now_s = now.timestamp()
    rows = [(k, v) for k, v in payload.items() if isinstance(v, list)]
    out: list[dict] = []
    bad = 0
    for fid, row in rows:
        if len(row) < 17:
            bad += 1
            continue
        lat, lon = _num(row[1]), _num(row[2])
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            bad += 1
            continue
        fid_l = str(fid).lower()
        hex_code = (_str(row[0]) or "").lower()
        key = hex_code if hex_code else f"~{fid_l}"
        callsign_icao = _str(row[16])
        number = _str(row[13])
        reg = _str(row[9])
        on_ground = bool(row[14]) if isinstance(row[14], (int, bool)) else False
        alt = _num(row[4])
        alt_ft = 0 if on_ground else (round(alt) if alt is not None else None)
        gs = _num(row[5])
        trk = _num(row[3])
        vr = _num(row[15])
        ts = _num(row[10])
        reported = int(ts) if ts is not None else int(now_s)
        out.append({
            "id": f"ac-{key}",
            "hex": key,
            "fr24_id": fid_l,
            "callsign": callsign_icao or number or reg or key.upper(),
            "flight": callsign_icao,
            "flight_number": number,
            "registration": reg,
            "type": _str(row[8]),
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "altitude_ft": alt_ft,
            "altitude_m": round(alt_ft * 0.3048) if alt_ft is not None else None,
            "on_ground": on_ground,
            "ground_speed_kt": round(gs, 1) if gs is not None else None,
            "speed_kmh": round(gs * 1.852, 1) if gs is not None else None,
            "track_deg": round(trk % 360, 1) if trk is not None else None,
            "heading": round(trk % 360, 1) if trk is not None else None,
            "vertical_rate_fpm": round(vr) if vr is not None and not on_ground else None,
            "squawk": _str(row[6]),
            "origin": _str(row[11]),
            "destination": _str(row[12]),
            "airline": _str(row[18]) if len(row) > 18 else None,
            "radar": _str(row[7]),
            "category": None,
            "seen_s": round(max(0.0, now_s - reported), 1),
            "reported": reported,
        })
    if rows and bad > len(rows) / 2:
        raise FeedShapeError(f"the Flightradar24 feed changed shape ({bad} of {len(rows)} rows unreadable)")
    return out


def _airport(raw: object) -> dict | None:
    if not isinstance(raw, dict):
        return None
    code = raw.get("code") or {}
    pos = raw.get("position") or {}
    region = pos.get("region") or {}
    country = pos.get("country") or {}
    iata = _str(code.get("iata"))
    icao = _str(code.get("icao"))
    if not (iata or icao):
        return None
    tz = raw.get("timezone") or {}
    return {
        "iata": iata,
        "icao": icao,
        "name": _str(raw.get("name")),
        "city": _str(region.get("city")),
        "country": _str(country.get("name")),
        "country_code": _str(country.get("code")),
        "lat": _num(pos.get("latitude")),
        "lon": _num(pos.get("longitude")),
        "tz": _str(tz.get("name")),
        "tz_abbr": _str(tz.get("abbr")),
        "utc_offset_s": int(tz["offset"]) if isinstance(tz.get("offset"), int) else None,
    }


def _photo(images: object) -> dict | None:
    """The aircraft's first photo, with its photographer and where it is published."""
    if not isinstance(images, dict):
        return None
    for size in ("medium", "large", "thumbnails"):
        for im in images.get(size) or []:
            if isinstance(im, dict) and _str(im.get("src")):
                src = im["src"].strip()
                if not src.startswith("https://"):
                    continue
                return {"src": src, "link": _str(im.get("link")),
                        "credit": _str(im.get("copyright")), "source": _str(im.get("source"))}
    return None


def _history(raw: object, current_id: str | None) -> list[dict]:
    """The airframe's recent flights (the details list the last few)."""
    out = []
    for f in (raw or {}).get("aircraft") or [] if isinstance(raw, dict) else []:
        if not isinstance(f, dict):
            continue
        ident = f.get("identification") or {}
        ports = f.get("airport") or {}
        dep = ((f.get("time") or {}).get("real") or {}).get("departure")
        fid = _str(ident.get("id"))
        out.append({
            "fr24_id": fid,
            "flight_number": _str((ident.get("number") or {}).get("default")),
            "from": _airport(ports.get("origin")),
            "to": _airport(ports.get("destination")),
            "departed": int(dep) if isinstance(dep, (int, float)) and not isinstance(dep, bool) else None,
            "current": fid is not None and fid == current_id,
        })
    return out[:6]


def parse_details(payload: object) -> dict:
    """A flight's details (route, airline, aircraft, times and its whole trail)."""
    if not isinstance(payload, dict) or not isinstance(payload.get("identification"), dict):
        raise FeedShapeError("the Flightradar24 flight details answered without their usual fields")
    ident = payload["identification"]
    number = (ident.get("number") or {}) if isinstance(ident.get("number"), dict) else {}
    aircraft = payload.get("aircraft") or {}
    model = aircraft.get("model") or {}
    airline = payload.get("airline") or {}
    al_code = airline.get("code") or {}
    airport = payload.get("airport") or {}
    status = payload.get("status") or {}
    generic = (status.get("generic") or {}).get("status") or {}
    times = payload.get("time") or {}

    def t(group: str, key: str) -> int | None:
        v = (times.get(group) or {}).get(key)
        return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None

    trail = []
    for p in payload.get("trail") or []:
        if not isinstance(p, dict):
            continue
        lat, lon = _num(p.get("lat")), _num(p.get("lng"))
        if lat is None or lon is None:
            continue
        alt = _num(p.get("alt"))
        ts = _num(p.get("ts"))
        spd = _num(p.get("spd"))
        trail.append([round(lon, 5), round(lat, 5), round(alt) if alt is not None else None,
                      int(ts) if ts is not None else None, round(spd) if spd is not None else None])
    trail.sort(key=lambda q: q[3] or 0)  # the feed lists newest first

    return {
        "fr24_id": _str(ident.get("id")),
        "flight_number": _str(number.get("default")),
        "callsign": _str(ident.get("callsign")),
        "airline_name": _str(airline.get("name")),
        "airline_icao": _str(al_code.get("icao")),
        "airline_iata": _str(al_code.get("iata")),
        "type": _str(model.get("code")),
        "model": _str(model.get("text")),
        "registration": _str(aircraft.get("registration")),
        "hex": (_str(aircraft.get("hex")) or "").lower() or None,
        "photo": _photo(aircraft.get("images")),
        "history": _history(payload.get("flightHistory"), _str(ident.get("id"))),
        "origin": _airport(airport.get("origin")),
        "destination": _airport(airport.get("destination")),
        "status_text": _str(status.get("text")),
        "status_kind": _str(generic.get("text")),
        "live": bool(status.get("live")),
        "scheduled_departure": t("scheduled", "departure"),
        "scheduled_arrival": t("scheduled", "arrival"),
        "actual_departure": t("real", "departure"),
        "actual_arrival": t("real", "arrival"),
        "estimated_arrival": t("estimated", "arrival") or t("other", "eta"),
        "trail": trail,
    }


def http_status(error: BaseException) -> int | None:
    m = _HTTP.search(str(error))
    return int(m.group(1)) if m else None


class FlightRadar:
    """Reads the bounds feed and flight details, with one shared throttle and a backoff.

    `fetch_json(url)` does the request (the server's sends only the user agent). Every method
    is safe to call from many threads; none of them blocks on another's request for long.
    """

    def __init__(self, fetch_json, *, cache_dir: Path | None = None, enabled: bool = True,
                 clock=time.time, bounds=BOUNDS, airports: tuple[str, ...] = AIRPORTS):
        self.fetch_json = fetch_json
        self.cache_dir = Path(cache_dir) / "flightradar" if cache_dir is not None else None
        self.enabled = enabled
        self.clock = clock
        self.bounds = bounds
        self.url = bounds_url(bounds)
        self.airports = tuple(a.strip().upper() for a in airports if a.strip())
        self.airports_url = airports_url(self.airports) if self.airports else None
        self._airports_payload: dict | None = None
        self._find_lock = threading.Lock()
        self._finds: dict[str, tuple[float, dict]] = {}
        self._last_find = float("-inf")
        self.find_requests = 0
        self._airports_at = float("-inf")
        self.airports_requests = 0
        self._lock = threading.Lock()
        self._details_lock = threading.Lock()
        self._last_request = float("-inf")
        self._last_details_request = float("-inf")
        self._payload: dict | None = None
        self._payload_at: float | None = None
        self._failures = 0
        self.blocked_until = 0.0
        self.error: str | None = None
        self.read_at: float | None = None
        self.read_ok_at: float | None = None
        self.count = 0
        self.requests = 0
        self.details_requests = 0
        self._details: OrderedDict[str, tuple[float, dict]] = OrderedDict()
        self._warm_start()

    # -- state ----------------------------------------------------------------------------------

    def available(self) -> bool:
        """Whether the feed may be asked now (on, and not pausing after an error)."""
        return self.enabled and self.clock() >= self.blocked_until

    def health(self) -> dict | None:
        if not self.enabled:
            return {"enabled": False}
        if self.read_at is None:
            return None
        return {
            "enabled": True,
            "read_at": self.read_at,
            "read_ok_at": self.read_ok_at,
            "error": self.error,
            "count": self.count,
            "blocked_until": self.blocked_until if self.blocked_until > self.clock() else None,
        }

    def _fail(self, error: BaseException) -> str:
        code = http_status(error)
        self._failures += 1
        pause = min(BACKOFF_MAX_S, BACKOFF_FIRST_S * 2 ** (self._failures - 1))
        if code in (403, 429):
            pause = max(pause, BLOCKED_S)
        self.blocked_until = self.clock() + pause
        msg = str(error)[:200]
        if code in (403, 429):
            msg = f"Flightradar24 refused the request (HTTP {code}); paused for {round(pause / 60)} min"
        self.error = msg
        log.warning("flightradar24 feed failed (%s), pausing %.0f s", msg, pause)
        return msg

    # -- bounds feed ----------------------------------------------------------------------------

    def feed(self) -> tuple[dict, float]:
        """The latest bounds payload and when it was read (epoch seconds).

        Reuses the last payload within `BOUNDS_MIN_S`; raises when the feed is off, paused or
        failing, so the caller falls back.
        """
        with self._lock:
            now = self.clock()
            if not self.enabled:
                raise RuntimeError("Flightradar24 is switched off in the settings")
            if self._payload is not None and self._payload_at is not None and now - self._payload_at < BOUNDS_MIN_S:
                return self._payload, self._payload_at
            if now < self.blocked_until:
                raise RuntimeError(self.error or "Flightradar24 is paused after an error")
            if now - self._last_request < BOUNDS_MIN_S:
                raise RuntimeError("Flightradar24 was asked moments ago")
            self._last_request = now
            self.read_at = now
            self.requests += 1
            try:
                payload = self.fetch_json(self.url)
                parse_feed(payload, datetime.fromtimestamp(now).astimezone())  # validates the shape
            except Exception as e:  # noqa: BLE001
                raise RuntimeError(self._fail(e)) from None
            self._failures = 0
            self.error = None
            self.read_ok_at = now
            self._payload, self._payload_at = payload, now
            self.count = sum(1 for v in payload.values() if isinstance(v, list))
            self._save("bounds.json", {"at": now, "payload": payload})
            return payload, now

    # -- every flight to or from the island's airports ------------------------------------------

    def airports_feed(self) -> dict | None:
        """Every flight to or from AIRPORTS anywhere in the world, read at most every
        AIRPORTS_MIN_S, so a flight from Barcelona shows from take-off. None when it is off,
        paused or failing (the island's box still answers)."""
        if not self.airports_url or not self.enabled:
            return None
        with self._lock:
            now = self.clock()
            if now - self._airports_at < AIRPORTS_MIN_S:
                return self._airports_payload
            if now < self.blocked_until:
                return self._airports_payload
            self._airports_at = now
            self.airports_requests += 1
            try:
                payload = self.fetch_json(self.airports_url)
                parse_feed(payload, datetime.fromtimestamp(now).astimezone())
            except Exception as e:  # noqa: BLE001
                self._fail(e)
                return self._airports_payload
            self._airports_payload = payload
            return payload

    # -- one flight anywhere ----------------------------------------------------------------

    def find(self, code):
        """The feed's reply for one flight anywhere, by callsign or flight number. Asked only
        when someone looks a flight up; kept FIND_TTL_S (a miss FIND_MISS_TTL_S). None when the
        feed is off, paused or failing."""
        code = flight_code(code)
        if code is None or not self.enabled:
            return None
        with self._find_lock:
            now = self.clock()
            hit = self._finds.get(code)
            if hit:
                found = any(isinstance(v, list) for v in hit[1].values())
                if now - hit[0] < (FIND_TTL_S if found else FIND_MISS_TTL_S):
                    return hit[1]
            if not self.available():
                return hit[1] if hit else None
            wait = FIND_MIN_S - (now - self._last_find)
            if wait > 0 and self.clock is time.time:
                time.sleep(wait)  # someone chose to look a flight up: a short wait
            # A callsign starts with an airline's three letters (WZZ5668); a flight number two.
            fields = ("callsign", "flight") if re.match(r"^[A-Z]{3}[0-9]", code) else ("flight", "callsign")
            payload = {}
            try:
                for field in fields:
                    self._last_find = self.clock()
                    self.find_requests += 1
                    payload = self.fetch_json(FIND_URL.format(field=field, code=code))
                    parse_feed(payload, datetime.fromtimestamp(self.clock()).astimezone())
                    if any(isinstance(v, list) for v in payload.values()):
                        break
            except Exception as e:  # noqa: BLE001
                self._fail(e)
                return hit[1] if hit else None
            self._finds[code] = (self.clock(), payload)
            if len(self._finds) > 128:
                self._finds.pop(next(iter(self._finds)))
            return payload

    # -- flight details -------------------------------------------------------------------------

    def details(self, fr24_id: str | None) -> dict | None:
        """A flight's details, read once per `DETAILS_TTL_S`. None when unknown or failing."""
        if not fr24_id or not _ID.match(fr24_id.lower()):
            return None
        fid = fr24_id.lower()
        with self._details_lock:
            now = self.clock()
            hit = self._details.get(fid)
            if hit and now - hit[0] < DETAILS_TTL_S:
                self._details.move_to_end(fid)
                return hit[1]
            disk = self._load(f"details-{fid}.json")
            if disk and isinstance(disk.get("at"), (int, float)) and now - disk["at"] < DETAILS_TTL_S:
                try:
                    parsed = parse_details(disk.get("payload"))
                    self._keep(fid, disk["at"], parsed)
                    return parsed
                except FeedShapeError:
                    pass
            if not self.available():
                return hit[1] if hit else None
            if now - self._last_details_request < DETAILS_MIN_S:
                return hit[1] if hit else None
            self._last_details_request = now
            self.details_requests += 1
            try:
                payload = self.fetch_json(DETAILS_URL.format(id=fid))
                parsed = parse_details(payload)
            except Exception as e:  # noqa: BLE001
                # A refusal pauses everything; one flight without details (ended, unknown) doesn't.
                if http_status(e) in (403, 429):
                    self._fail(e)
                else:
                    log.info("no details for flight %s: %s", fid, str(e)[:120])
                return hit[1] if hit else None
            self._keep(fid, now, parsed)
            self._save(f"details-{fid}.json", {"at": now, "payload": payload})
            return parsed

    def _keep(self, fid: str, at: float, parsed: dict) -> None:
        self._details[fid] = (at, parsed)
        self._details.move_to_end(fid)
        while len(self._details) > DETAILS_KEEP:
            self._details.popitem(last=False)

    # -- disk cache -----------------------------------------------------------------------------

    def _warm_start(self) -> None:
        """Reuse a bounds payload a restart left behind, if it is still within the throttle."""
        hit = self._load("bounds.json")
        if not hit or not isinstance(hit.get("at"), (int, float)):
            return
        if self.clock() - hit["at"] < BOUNDS_MIN_S and isinstance(hit.get("payload"), dict):
            self._payload, self._payload_at = hit["payload"], float(hit["at"])
            self._last_request = float(hit["at"])

    def _load(self, name: str) -> dict | None:
        if self.cache_dir is None:
            return None
        try:
            return json.loads((self.cache_dir / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def _save(self, name: str, body: dict) -> None:
        if self.cache_dir is None:
            return
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.cache_dir / f".{name}.tmp"
            tmp.write_text(json.dumps(body, separators=(",", ":")), encoding="utf-8")
            tmp.replace(self.cache_dir / name)
            if name.startswith("details-"):
                self._prune_disk()
        except OSError as e:
            log.debug("flightradar cache write skipped: %s", e)

    def _prune_disk(self) -> None:
        cutoff = time.time() - 6 * 3600
        for p in self.cache_dir.glob("details-*.json"):
            try:
                if p.stat().st_mtime < cutoff:
                    p.unlink()
            except OSError:
                pass
