"""Live aircraft over Cyprus, with 24-hour DuckDB history for the city clock.

Two feeds, one shape. Flightradar24's web feed (`chatbot/sky/flightradar.py`, unofficial and
against its terms, chosen by the owner) is read first when it is switched on; when it fails,
pauses after an error or changes shape, adsb.lol (ODbL, keyless community receivers) takes over
on its own, and every answer says which feed it came from (`feed`). Both are recorded to the
memory so the clock replays either.

Community ADS-B coverage around Cyprus is partial, especially at low altitude and on quiet
evenings, so an empty or sparse sky from adsb.lol is a receiver limit, never a claim that the
airspace is empty.
"""

from __future__ import annotations

import logging
import math
import threading
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import duckdb

from collector import db

from chatbot.settings import NICOSIA_CENTER, TIMEZONE
from chatbot.sky.flightradar import BOUNDS, BOUNDS_MIN_S, FlightRadar, flight_code, parse_feed

log = logging.getLogger(__name__)
TZ = ZoneInfo(TIMEZONE)

# adsb.lol around the middle of the island, wide enough to cover the same box as Flightradar24.
ADSB_URL = "https://api.adsb.lol/v2/lat/34.85/lon/33.50/dist/130"
ADSB_TTL_S = 30.0
FR24_TTL_S = BOUNDS_MIN_S
ADSB_KEEP_S = 180.0
HISTORY_HOURS = 24
REPLAY_WINDOW_S = 180
TRAIL_S = 300  # the short live trail behind every plane
PRUNE_EVERY_S = 600.0
MIN_WRITE_STEP_S = 10

FEED_FR24 = "flightradar24"
FEED_ADSB = "adsb_lol"
FEED_LABELS = {FEED_FR24: "Flightradar24", FEED_ADSB: "adsb.lol"}

COVERAGE_NOTE = (
    "Community ADS-B receiver coverage around Cyprus is partial; low-level flights and "
    "quiet evenings may show few or no aircraft."
)
FR24_NOTE = (
    "Read from Flightradar24's web feed, which has no open licence: it may stop answering, "
    "and then adsb.lol's community receivers take over."
)
NO_RECORD_NOTE = "No recorded aircraft positions for this moment"

TABLE = """CREATE TABLE IF NOT EXISTS aircraft_positions (
    hex VARCHAR NOT NULL,
    reported_ts TIMESTAMPTZ NOT NULL,
    callsign VARCHAR,
    registration VARCHAR,
    aircraft_type VARCHAR,
    lat DOUBLE NOT NULL,
    lon DOUBLE NOT NULL,
    altitude_ft INTEGER,
    speed_kmh DOUBLE,
    track_deg DOUBLE,
    vertical_rate_fpm INTEGER,
    on_ground BOOLEAN,
    squawk VARCHAR,
    recorded_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (hex, reported_ts)
)"""
# Added for Flightradar24: older memories gain them on the first write.
NEW_COLUMNS = {
    "flight_number": "VARCHAR",
    "origin": "VARCHAR",
    "destination": "VARCHAR",
    "airline": "VARCHAR",
    "fr24_id": "VARCHAR",
    "feed": "VARCHAR",
}

_COLS = {
    "hex": "VARCHAR",
    "reported_ts": "BIGINT",
    "callsign": "VARCHAR",
    "registration": "VARCHAR",
    "aircraft_type": "VARCHAR",
    "lat": "DOUBLE",
    "lon": "DOUBLE",
    "altitude_ft": "INTEGER",
    "speed_kmh": "DOUBLE",
    "track_deg": "DOUBLE",
    "vertical_rate_fpm": "INTEGER",
    "on_ground": "BOOLEAN",
    "squawk": "VARCHAR",
    "recorded_at": "BIGINT",
    **NEW_COLUMNS,
}

# -- Type families, for the icons -----------------------------------------------------------------

FAMILIES = ("narrow", "wide", "regional", "bizjet", "heli", "light")

_WIDE = ("A30", "A31", "A33", "A34", "A35", "A38", "A400", "B74", "B76", "B77", "B78",
         "IL76", "IL96", "MD11", "C5M", "K35", "KC1", "A124", "A225", "B52", "P8")
_WIDE_EXACT = {"C17", "E3TF", "E3CF", "E6", "E767"}
_REGIONAL = ("AT4", "AT7", "ATP", "DH8", "SF34", "SB20", "F50", "F70", "F100", "E13", "E14",
             "E17", "E75", "CRJ", "J328", "D328", "B190", "JS4", "SW4", "C130", "C30J", "AN26",
             "AN32", "CN35", "C295", "L410", "DHC6", "Q400", "RJ", "BA46", "B461", "B462", "B463",
             "AN12", "AN72", "C27J")
_BIZJET = ("C25", "C50", "C51", "C52", "C55", "C56", "C68", "C700", "C750", "CL30", "CL35",
           "CL60", "GLF", "GLEX", "GL5T", "GL6T", "GL7T", "GA5C", "GA6C", "F2TH", "F900", "FA",
           "LJ", "E35L", "E50P", "E55P", "E545", "E550", "PC24", "H25", "PRM1", "HDJT", "BE40",
           "C650", "SBR", "ASTR", "G150", "G280", "WW24", "EA50", "SF50")
_HELI = ("A109", "A119", "A129", "A139", "A169", "A189", "AS", "EC", "H1", "H2", "H47", "H53",
         "H60", "H64", "B06", "B05", "B212", "B412", "B407", "B429", "B505", "R22", "R44", "R66",
         "S61", "S76", "S92", "UH1", "MI8", "MI17", "MI24", "MI26", "NH90", "AW", "BK17",
         "EXPL", "LYNX", "PUMA", "TIGR", "ALO", "GAZL", "KA")
_LIGHT = ("C15", "C17", "C18", "C20", "C21", "C33", "C34", "C40", "C42", "P28", "P32", "P46",
          "PA", "SR2", "DA4", "DA6", "DA2", "BE3", "BE2", "BE5", "BE9", "BE1", "M20", "TB",
          "DR4", "GLID", "ULAC", "PC12", "PC6", "PC7", "PC9", "PC21", "TBM", "C208", "C210",
          "AA5", "RV", "G115", "SIRA", "TOBA", "AT3", "AT5", "AT6", "ECHO", "C77R", "EV97",
          "TEX2", "L39", "M346", "F16", "F15", "F18", "F35", "EUFI", "RFAL", "M2000", "TOR",
          "HAWK", "SU", "MG")


def type_family(code: str | None, category: str | None = None) -> str:
    """Which icon a type code draws with (an ICAO type designator such as A21N, B77W, AT76)."""
    c = (code or "").upper().strip()
    if c:
        # Narrow-body airliners first: their prefixes overlap the business jet and light lists.
        if c.startswith(("A19N", "A20N", "A21N", "A318", "A319", "A320", "A321", "B37", "B38",
                         "B39", "B73", "B71", "B72", "B75", "MD8", "MD9", "BCS", "E19", "E29",
                         "A22", "C919", "SU95", "T204", "T154", "IL62")):
            return "narrow"
        if c in _WIDE_EXACT:
            return "wide"
        # Order matters: the business jet prefixes (H25, ASTR) come before the helicopter ones
        # (H2, AS), and those before the light aircraft ones.
        for fam, prefixes in (("wide", _WIDE), ("regional", _REGIONAL), ("bizjet", _BIZJET),
                              ("heli", _HELI), ("light", _LIGHT)):
            if c.startswith(prefixes):
                return fam
    cat = (category or "").upper()
    if cat == "A7":
        return "heli"
    if cat in ("A1", "B1", "B4"):
        return "light"
    if cat == "A2":
        return "bizjet"
    if cat in ("A5", "A4"):
        return "wide"
    return "narrow"


# -- Helpers --------------------------------------------------------------------------------------


def _clean_str(val: object) -> str | None:
    if not isinstance(val, str):
        return None
    s = val.strip()
    return s or None


def _num(val: object) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    return float(val)


def distance_km(lat: float, lon: float) -> float:
    """Ground distance from the centre of Nicosia."""
    clat, clon = NICOSIA_CENTER
    p1, p2 = math.radians(clat), math.radians(lat)
    dp, dl = p2 - p1, math.radians(lon - clon)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * 6371.0088 * math.asin(math.sqrt(a)), 1)


def in_bounds(lat: float, lon: float, bounds=BOUNDS) -> bool:
    n, s, w, e = bounds
    return s <= lat <= n and w <= lon <= e


def _finish(items: list[dict], feed: str) -> list[dict]:
    for a in items:
        a["feed"] = feed
        a["family"] = type_family(a.get("type"), a.get("category"))
        a["distance_km"] = distance_km(a["lat"], a["lon"])
        a.setdefault("flight_number", None)
        a.setdefault("origin", None)
        a.setdefault("destination", None)
        a.setdefault("airline", None)
        a.setdefault("fr24_id", None)
        a.setdefault("far", not in_bounds(a["lat"], a["lon"]))
    items.sort(key=lambda a: (a.get("far", False), a["on_ground"], a["distance_km"], a["callsign"]))
    return items


def parse_aircraft(payload: dict, now: datetime) -> list[dict]:
    """Normalise an adsb.lol v2 /lat/.../lon/.../dist/... JSON response."""
    now_ts = now.timestamp()
    out: list[dict] = []
    for raw in payload.get("ac") or []:
        if not isinstance(raw, dict):
            continue
        hex_code = _clean_str(raw.get("hex"))
        lat = _num(raw.get("lat"))
        lon = _num(raw.get("lon"))
        if not hex_code or lat is None or lon is None or not in_bounds(lat, lon):
            continue
        hex_l = hex_code.lower()
        reg = _clean_str(raw.get("r"))
        flight = _clean_str(raw.get("flight"))
        callsign = flight or reg or hex_l.upper()
        ac_type = _clean_str(raw.get("t"))

        raw_alt = raw.get("alt_baro")
        on_ground = raw_alt == "ground"
        if on_ground:
            alt_ft = 0
        else:
            v = _num(raw_alt)
            if v is None:
                v = _num(raw.get("alt_geom"))
            alt_ft = round(v) if v is not None else None
        alt_m = round(alt_ft * 0.3048) if alt_ft is not None else None

        gs_kt = _num(raw.get("gs"))
        speed_kmh = round(gs_kt * 1.852, 1) if gs_kt is not None else None

        track = _num(raw.get("track"))
        if track is None:
            track = _num(raw.get("true_heading"))
        if track is None:
            track = _num(raw.get("mag_heading"))
        track_deg = round(track % 360, 1) if track is not None else None

        vrate = _num(raw.get("baro_rate"))
        if vrate is None:
            vrate = _num(raw.get("geom_rate"))
        vrate_fpm = round(vrate) if vrate is not None else None

        seen_s = _num(raw.get("seen_pos"))
        if seen_s is None:
            seen_s = _num(raw.get("seen"))
        seen_val = round(max(0.0, seen_s), 1) if seen_s is not None else 0.0
        reported = int(round(now_ts - seen_val))

        out.append({
            "id": f"ac-{hex_l}",
            "hex": hex_l,
            "callsign": callsign,
            "flight": flight,
            "registration": reg,
            "type": ac_type,
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "altitude_ft": alt_ft,
            "altitude_m": alt_m,
            "on_ground": on_ground,
            "ground_speed_kt": round(gs_kt, 1) if gs_kt is not None else None,
            "speed_kmh": speed_kmh,
            "track_deg": track_deg,
            "heading": track_deg,
            "vertical_rate_fpm": vrate_fpm,
            "squawk": _clean_str(raw.get("squawk")),
            "category": _clean_str(raw.get("category")),
            "seen_s": seen_val,
            "reported": reported,
        })
    return _finish(out, FEED_ADSB)


def parse_fr24(payload: dict, now: datetime) -> list[dict]:
    """Normalise a Flightradar24 bounds feed response (see `flightradar.parse_feed`)."""
    return _finish(parse_feed(payload, now), FEED_FR24)


def _row_item(row: dict, moment_s: float | None) -> dict:
    """A recorded row (from `aircraft_positions`) in the layer's aircraft shape."""
    hx = row["hex"]
    rep_s = int(row["rep_ms"] // 1000)
    alt_ft = row.get("altitude_ft")
    spd = row.get("speed_kmh")
    item = {
        "id": f"ac-{hx}",
        "hex": hx,
        "callsign": row.get("callsign") or row.get("registration") or hx.upper(),
        "flight": row.get("callsign"),
        "registration": row.get("registration"),
        "type": row.get("aircraft_type"),
        "lat": round(row["lat"], 6),
        "lon": round(row["lon"], 6),
        "altitude_ft": alt_ft,
        "altitude_m": round(alt_ft * 0.3048) if alt_ft is not None else None,
        "on_ground": bool(row.get("on_ground")),
        "ground_speed_kt": round(spd / 1.852, 1) if spd is not None else None,
        "speed_kmh": round(spd, 1) if spd is not None else None,
        "track_deg": row.get("track_deg"),
        "heading": row.get("track_deg"),
        "vertical_rate_fpm": row.get("vertical_rate_fpm"),
        "squawk": row.get("squawk"),
        "flight_number": row.get("flight_number"),
        "origin": row.get("origin"),
        "destination": row.get("destination"),
        "airline": row.get("airline"),
        "fr24_id": row.get("fr24_id"),
        "feed": row.get("feed") or FEED_ADSB,
        "category": None,
        "family": type_family(row.get("aircraft_type")),
        "far": not in_bounds(row["lat"], row["lon"]),
        "distance_km": distance_km(row["lat"], row["lon"]),
        "seen_s": round(max(0.0, moment_s - rep_s), 1) if moment_s is not None else None,
        "reported": rep_s,
    }
    return item


_SELECT_BASE = ("hex", "callsign", "registration", "aircraft_type", "lat", "lon", "altitude_ft",
                "speed_kmh", "track_deg", "vertical_rate_fpm", "on_ground", "squawk")


def _select_list(con) -> tuple[str, list[str]]:
    """Columns to read, with NULL for the Flightradar24 ones an older memory lacks."""
    have = {r[0] for r in con.execute(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'aircraft_positions'"
    ).fetchall()}
    names = ["rep_ms", *_SELECT_BASE, *NEW_COLUMNS]
    parts = ["epoch_ms(reported_ts)", *_SELECT_BASE]
    parts += [c if c in have else f"NULL AS {c}" for c in NEW_COLUMNS]
    return ", ".join(parts), names


class AircraftTracker:
    """The live sky: Flightradar24 at most every 12 s when on (the island's box, and every
    flight to or from Larnaca and Paphos anywhere at most every 30 s), else adsb.lol at most
    every 30 s, shared by every page, tool and inspector; with short trails and 24 h in DuckDB."""

    def __init__(self, fetch_json, memory=None, *, now=None, ttl_s: float = ADSB_TTL_S,
                 fr24: FlightRadar | None = None):
        self.fetch_json = fetch_json
        self.memory = memory
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.ttl_s = ttl_s
        self.fr24 = fr24
        self._lock = threading.Lock()
        self._last: dict | None = None
        self._read_at: float | None = None
        self._read_ok_at: float | None = None
        self._error: str | None = None
        self._count = 0
        self._written: dict[str, int] = {}
        self._trails: dict[str, deque] = {}
        self._far: dict[str, tuple[float, dict]] = {}  # flights looked up anywhere, by id
        self._schema_ok = False
        self._last_prune = float("-inf")  # prune on the first write, however long the machine has been up
        self.fetches = 0

    def health(self) -> dict | None:
        """adsb.lol's last fetch metadata for /api/sources (never fetches)."""
        if self._read_at is None:
            return None
        last = self._last or {}
        return {
            "read_at": self._read_at,
            "read_ok_at": self._read_ok_at,
            "error": self._error,
            "status": last.get("status"),
            "count": self._count,
            "live_feed": last.get("feed"),
        }

    def snapshot(self) -> dict:
        """Live aircraft over Cyprus, cached until the serving feed may be asked again."""
        now_dt = self.now()
        now_s = now_dt.timestamp()
        with self._lock:
            if self._last and now_s < self._last.get("retry_at", 0.0):
                return self._last
            res = self._refresh(now_dt, self._last)
            self._last = res
            return res

    # -- reading the feeds ----------------------------------------------------------------------

    def _refresh(self, now_dt: datetime, previous: dict | None) -> dict:
        now_s = now_dt.timestamp()
        fallback_reason: str | None = None
        if self.fr24 is not None and self.fr24.enabled:
            if self.fr24.available():
                try:
                    payload, read_at = self.fr24.feed()
                    aircraft = parse_fr24(payload, now_dt)
                    for a in aircraft:
                        a["far"] = False
                    aircraft += self._airport_flights(now_dt, {a["id"] for a in aircraft})
                    return self._live(aircraft, now_dt, FEED_FR24, None, FR24_TTL_S)
                except Exception as e:  # noqa: BLE001 - any failure means adsb.lol takes over
                    fallback_reason = str(e)[:200]
            else:
                fallback_reason = self.fr24.error or "Flightradar24 is paused after an error"
        elif self.fr24 is not None:
            fallback_reason = "Flightradar24 is switched off in the settings"

        self._read_at = now_s
        try:
            self.fetches += 1
            payload = self.fetch_json(ADSB_URL)
            aircraft = parse_aircraft(payload, now_dt)
        except Exception as e:  # noqa: BLE001
            err = str(e)[:200]
            self._error = err
            log.warning("adsb.lol fetch failed: %s", err)
            if previous and previous.get("fetched_at") and now_s - (previous["fetched_at"] / 1000) < ADSB_KEEP_S:
                return {**previous, "status": "stale", "error": err, "retry_at": now_s + 15.0}
            return {
                **self._meta(now_dt, FEED_ADSB, fallback_reason),
                "status": "unavailable",
                "error": err,
                "known": False,
                "count": 0,
                "aircraft": [],
                "retry_at": now_s + 15.0,
            }
        self._read_ok_at = now_s
        self._error = None
        self._count = len(aircraft)
        return self._live(aircraft, now_dt, FEED_ADSB, fallback_reason, self.ttl_s)

    def _airport_flights(self, now_dt: datetime, have: set[str]) -> list[dict]:
        """Flights to or from the island's airports outside the box (from Barcelona, say)."""
        try:
            payload = self.fr24.airports_feed()
            items = parse_fr24(payload, now_dt) if payload else []
        except Exception as e:  # noqa: BLE001 - the box still answers
            log.warning("flightradar24 airports read failed: %s", e)
            return []
        out = []
        for a in items:
            if a["id"] in have:
                continue
            a["far"] = not in_bounds(a["lat"], a["lon"])
            out.append(a)
        return out

    def _meta(self, now_dt: datetime, feed: str, fallback_reason: str | None) -> dict:
        return {
            "recorded": False,
            "fetched_at": int(now_dt.timestamp() * 1000),
            "as_of": now_dt.astimezone(TZ).isoformat(timespec="seconds"),
            "feed": feed,
            "feed_label": FEED_LABELS[feed],
            "fallback_reason": fallback_reason,
            "coverage_note": FR24_NOTE if feed == FEED_FR24 else COVERAGE_NOTE,
            "bounds": list(BOUNDS),
            "airports": list(self.fr24.airports) if self.fr24 is not None and feed == FEED_FR24 else [],
        }

    def _live(self, aircraft: list[dict], now_dt: datetime, feed: str,
              fallback_reason: str | None, ttl: float) -> dict:
        self._trail_update(aircraft, now_dt.timestamp())
        if self.memory is not None and aircraft:
            self.record(aircraft, now_dt)
        return {
            **self._meta(now_dt, feed, fallback_reason),
            "status": "live",
            "error": None,
            "known": True,
            "count": len(aircraft),
            "far": sum(1 for a in aircraft if a.get("far")),
            "aircraft": aircraft,
            "retry_at": now_dt.timestamp() + ttl,
        }

    def _trail_update(self, aircraft: list[dict], now_s: float) -> None:
        """Keep the last few minutes of each plane's positions, for the short live trail."""
        seen = set()
        for a in aircraft:
            seen.add(a["hex"])
            dq = self._trails.setdefault(a["hex"], deque(maxlen=60))
            pt = (a["reported"], a["lon"], a["lat"], a.get("altitude_ft"))
            if not dq or dq[-1][0] < pt[0]:
                dq.append(pt)
            while dq and dq[0][0] < now_s - TRAIL_S:
                dq.popleft()
            a["trail"] = [[p[1], p[2], p[3], p[0]] for p in dq]
        for hx in [h for h in self._trails if h not in seen]:
            dq = self._trails[hx]
            if not dq or dq[-1][0] < now_s - TRAIL_S:
                del self._trails[hx]

    # -- one flight anywhere --------------------------------------------------------------------

    def find(self, code: str) -> list[dict]:
        """Flights matching a callsign or flight number anywhere (Flightradar24 only), kept so the
        inspector can open them though they are outside what the layer reads."""
        if self.fr24 is None:
            return []
        payload = self.fr24.find(code)
        if not payload:
            return []
        now_dt = self.now()
        try:
            items = parse_fr24(payload, now_dt)
        except Exception:  # noqa: BLE001
            return []
        # The feed matches the start of a code (BAW1 brings BAW135): keep exact matches only.
        want = flight_code(code)
        items = [a for a in items if want in ((a.get("flight") or "").upper(), (a.get("flight_number") or "").upper())]
        for a in items:
            a["trail"] = []
            a["found"] = True
            self._far[a["id"].lower()] = (now_dt.timestamp(), a)
        return items

    def with_followed(self, snap: dict, code: str | None) -> dict:
        """The live snapshot plus a looked-up flight it does not hold, while its card is open."""
        if not flight_code(code) or snap.get("recorded"):
            return snap
        ids = {a["id"] for a in snap["aircraft"]}
        extra = [a for a in self.find(code) if a["id"] not in ids]
        if not extra:
            return snap
        return {**snap, "aircraft": [*snap["aircraft"], *extra], "followed": [a["id"] for a in extra]}

    # -- details --------------------------------------------------------------------------------

    def details(self, ac: dict) -> dict | None:
        """Route, airline, model and the whole trail of a Flightradar24 flight, read only now
        that someone opened it (cached per flight)."""
        if self.fr24 is None or not ac.get("fr24_id"):
            return None
        try:
            return self.fr24.details(ac["fr24_id"])
        except Exception as e:  # noqa: BLE001
            log.warning("flight details failed: %s", e)
            return None

    # -- the memory -----------------------------------------------------------------------------

    def record(self, aircraft: list[dict], now_dt: datetime | None = None) -> int:
        """Archive current aircraft positions into `aircraft_positions` with 24 h retention."""
        if self.memory is None or not aircraft:
            return 0
        now_dt = now_dt or self.now()
        now_us = int(now_dt.timestamp() * 1_000_000)
        rows = []
        new_written: dict[str, int] = {}
        for a in aircraft:
            hx = a["hex"]
            rep_s = int(a["reported"])
            prev_s = self._written.get(hx)
            if prev_s is not None and abs(rep_s - prev_s) < MIN_WRITE_STEP_S:
                continue
            rows.append((
                hx,
                rep_s * 1_000_000,
                a.get("callsign"),
                a.get("registration"),
                a.get("type"),
                a["lat"],
                a["lon"],
                a.get("altitude_ft"),
                a.get("speed_kmh"),
                a.get("track_deg"),
                a.get("vertical_rate_fpm"),
                bool(a.get("on_ground")),
                a.get("squawk"),
                now_us,
                a.get("flight_number"),
                a.get("origin"),
                a.get("destination"),
                a.get("airline"),
                a.get("fr24_id"),
                a.get("feed") or FEED_ADSB,
            ))
            new_written[hx] = rep_s
        if not rows:
            return 0
        try:
            with self.memory.writing(timeout=3.0) as con:
                if not self._schema_ok:
                    con.execute(TABLE)
                    for col, typ in NEW_COLUMNS.items():
                        con.execute(f"ALTER TABLE aircraft_positions ADD COLUMN IF NOT EXISTS {col} {typ}")
                    self._schema_ok = True
                written = db.bulk(
                    con, _COLS, rows,
                    """INSERT OR IGNORE INTO aircraft_positions
                       (hex, reported_ts, callsign, registration, aircraft_type, lat, lon,
                        altitude_ft, speed_kmh, track_deg, vertical_rate_fpm, on_ground, squawk,
                        recorded_at, flight_number, origin, destination, airline, fr24_id, feed)
                       SELECT hex, make_timestamptz(reported_ts), callsign, registration,
                              aircraft_type, lat, lon, altitude_ft, speed_kmh, track_deg,
                              vertical_rate_fpm, on_ground, squawk, make_timestamptz(recorded_at),
                              flight_number, origin, destination, airline, fr24_id, feed
                       FROM __SRC__""",
                )
                if time.monotonic() - self._last_prune >= PRUNE_EVERY_S:
                    cutoff_us = int((now_dt - timedelta(hours=HISTORY_HOURS)).timestamp() * 1_000_000)
                    con.execute("DELETE FROM aircraft_positions WHERE reported_ts < make_timestamptz(?)", [cutoff_us])
                    self._last_prune = time.monotonic()
            self._written.update(new_written)
            return written
        except Exception as e:  # noqa: BLE001 - never break live response if store is busy
            self._schema_ok = False
            log.warning("aircraft archive write skipped: %s", e)
            return 0

    def at(self, moment: datetime) -> dict:
        """Aircraft recorded around a past moment in `aircraft_positions`, with their trails."""
        as_of = moment.astimezone(TZ).isoformat(timespec="seconds")
        empty = {
            "status": "unavailable",
            "error": NO_RECORD_NOTE,
            "note": NO_RECORD_NOTE,
            "known": False,
            "recorded": False,
            "at": as_of,
            "count": 0,
            "fetched_at": int(moment.timestamp() * 1000),
            "as_of": as_of,
            "feed": None,
            "feed_label": None,
            "fallback_reason": None,
            "coverage_note": COVERAGE_NOTE,
            "bounds": list(BOUNDS),
            "aircraft": [],
        }
        if self.memory is None:
            return empty
        lo = moment - timedelta(seconds=TRAIL_S)
        hi = moment + timedelta(seconds=30)
        try:
            with self.memory.reading() as con:
                cols, names = _select_list(con)
                rows = con.execute(
                    f"""SELECT {cols} FROM aircraft_positions
                        WHERE reported_ts BETWEEN ? AND ?
                        ORDER BY hex, reported_ts""",
                    [lo, hi],
                ).fetchall()
        except duckdb.CatalogException:
            return empty
        except Exception as e:  # noqa: BLE001
            log.warning("aircraft replay read failed: %s", e)
            return {**empty, "error": f"the twin's memory couldn't be read ({e})"}
        moment_s = moment.timestamp()
        latest: dict[str, dict] = {}
        trails: dict[str, list] = {}
        for r in rows:
            row = dict(zip(names, r))
            trails.setdefault(row["hex"], []).append([round(row["lon"], 6), round(row["lat"], 6), row["altitude_ft"], int(row["rep_ms"] // 1000)])
            latest[row["hex"]] = row
        items = []
        for hx, row in latest.items():
            if row["rep_ms"] / 1000 < moment_s - REPLAY_WINDOW_S:
                continue  # left the sky before the moment
            item = _row_item(row, moment_s)
            item["trail"] = trails[hx]
            items.append(item)
        if not items:
            return empty
        items.sort(key=lambda a: (a["on_ground"], a["callsign"]))
        feeds = {a["feed"] for a in items}
        feed = FEED_FR24 if FEED_FR24 in feeds else FEED_ADSB
        return {
            "status": "recorded",
            "error": None,
            "known": True,
            "recorded": True,
            "at": as_of,
            "count": len(items),
            "fetched_at": int(moment_s * 1000),
            "as_of": as_of,
            "feed": feed,
            "feed_label": FEED_LABELS[feed],
            "fallback_reason": None,
            "coverage_note": FR24_NOTE if feed == FEED_FR24 else COVERAGE_NOTE,
            "bounds": list(BOUNDS),
            "aircraft": items,
        }

    def aircraft(self, eid: str, at: datetime | None = None) -> dict | None:
        key = eid.strip().lower()
        snap = self.at(at) if at is not None else self.snapshot()
        hit = next((a for a in snap["aircraft"] if a["id"].lower() == key or a["hex"] == key), None)
        if hit is None and at is None:
            far = self._far.get(key if key.startswith("ac-") else f"ac-{key}")
            if far and self.now().timestamp() - far[0] < 600:
                code = far[1].get("flight") or far[1].get("flight_number")
                fresh = next((a for a in self.find(code) if a["id"] == far[1]["id"]), None) if code else None
                hit = fresh or far[1]
        return hit

    def latest_recorded(self, eid: str) -> dict | None:
        """Latest sighting of `eid` stored in `aircraft_positions` (for inspecting past tracks)."""
        if self.memory is None:
            return None
        hx = eid.strip().lower().removeprefix("ac-")
        try:
            with self.memory.reading() as con:
                cols, names = _select_list(con)
                row = con.execute(
                    f"""SELECT {cols} FROM aircraft_positions
                        WHERE hex = ? ORDER BY reported_ts DESC LIMIT 1""",
                    [hx],
                ).fetchone()
        except Exception:  # noqa: BLE001
            return None
        if row is None:
            return None
        item = _row_item(dict(zip(names, row)), None)
        item["distance_km"] = None
        return item
