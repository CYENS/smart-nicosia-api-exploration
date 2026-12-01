"""Entity kinds for Living Sky & CyNAP ITS: `aircraft` (ac-<hex>), `its_cctv` (cctv-<id>),
and `its_detector` (det-<id>)."""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from chatbot import entities as E
from chatbot.settings import CACHE_DIR, TIMEZONE
from chatbot.sky.aircraft import COVERAGE_NOTE, FR24_NOTE
from chatbot.sky.its import CCTV_COLOR, DETECTOR_CYCLE_COLOR, DETECTOR_VEH_COLOR, LICENCE

TZ = ZoneInfo(TIMEZONE)
log = logging.getLogger(__name__)

E.KIND_LABELS.update({
    "aircraft": "Aircraft",
    "its_cctv": "PWD CCTV camera",
    "its_detector": "PWD traffic detector",
})

AC_COLOR = "#38bdf8"
AC_GROUND_COLOR = "#8798b0"
AC_SELECTED_COLOR = "#ffae45"

# The altitude scale the planes and their trails are coloured by: cool to warm-pink, so it reads
# on the night base and never meets sodium (selected) or signal red (alarms). The page has the
# same stops in lib/sky/altitude.ts.
ALT_STOPS: tuple[tuple[int, str], ...] = (
    (0, "#4ade80"),
    (4000, "#2dd4bf"),
    (10000, "#38bdf8"),
    (20000, "#818cf8"),
    (30000, "#c084fc"),
    (40000, "#f472b6"),
)

# The island's airports by the names people search them by.
AIRPORT_NAMES = {
    "LCA": ("Larnaca", "Larnaka"),
    "PFO": ("Paphos", "Pafos"),
    "ECN": ("Ercan", "Tymbou"),
    "AKT": ("Akrotiri",),
}

# Airports the tools measure arrivals against (lat, lon).
AIRPORTS = {
    "LCA": (34.8751, 33.6249), "LCLK": (34.8751, 33.6249),
    "PFO": (34.7180, 32.4857), "LCPH": (34.7180, 32.4857),
    "ECN": (35.1547, 33.4961), "LCEN": (35.1547, 33.4961),
    "NIC": (35.1508, 33.2772), "LCNC": (35.1508, 33.2772),
    "AKT": (34.5904, 32.9879), "LCRA": (34.5904, 32.9879),
}


def _hex(c: str) -> tuple[int, int, int]:
    return int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)


def altitude_color(alt_ft: float | None, on_ground: bool | None = False) -> str:
    """The plane's colour on the altitude scale (muted on the ground)."""
    if on_ground or alt_ft is None:
        return AC_GROUND_COLOR
    if alt_ft <= ALT_STOPS[0][0]:
        return ALT_STOPS[0][1]
    for (a0, c0), (a1, c1) in zip(ALT_STOPS, ALT_STOPS[1:]):
        if alt_ft <= a1:
            t = (alt_ft - a0) / (a1 - a0)
            r0, g0, b0 = _hex(c0)
            r1, g1, b1 = _hex(c1)
            return "#{:02x}{:02x}{:02x}".format(round(r0 + (r1 - r0) * t), round(g0 + (g1 - g0) * t),
                                                round(b0 + (b1 - b0) * t))
    return ALT_STOPS[-1][1]


def altitude_legend() -> dict[str, str]:
    legend = {f"{a:,} ft": c for a, c in ALT_STOPS}
    legend["On the ground"] = AC_GROUND_COLOR
    return legend
CCTV_DATASET_URL = "https://traffic4cyprus.org.cy/dataset/cctv"
DET_DATASET_URL = "https://traffic4cyprus.org.cy/dataset/traffic_detectors"
SWARCO_DATASET_URL = "https://traffic4cyprus.org.cy/dataset/trafficsensors"


def _sky(ents):
    return getattr(ents, "sky", None)


def _now(ents) -> datetime:
    s = _sky(ents)
    if s is not None:
        return s.now()
    return ents.now() if hasattr(ents, "now") else datetime.now(timezone.utc)


def _iso(ts: float | datetime | None) -> str | None:
    if ts is None:
        return None
    dt = ts if isinstance(ts, datetime) else datetime.fromtimestamp(ts, timezone.utc)
    return dt.astimezone(TZ).isoformat(timespec="minutes")


def _state(value: str, label: str, color: str, tone: str, as_of=None, now=None, reason=None) -> dict:
    age = (now - as_of).total_seconds() if isinstance(as_of, datetime) and now else None
    return {
        "value": value,
        "label": label,
        "color": color,
        "tone": tone,
        "stale": False,
        "reason": reason,
        "local": None,
        "as_of": _iso(as_of),
        "age_s": round(age) if age is not None else None,
    }


FEED_SOURCES = {
    "flightradar24": {"source": "flightradar24", "name": "Flightradar24",
                      "detail": "its web map's live feed, unofficial use with no reuse licence",
                      "url": "https://www.flightradar24.com/"},
    "adsb_lol": {"source": "adsb_lol", "name": "adsb.lol ADS-B",
                 "detail": "community aircraft receivers, ODbL", "url": "https://adsb.lol"},
}


def _airport_ref(code: str | None, full: dict | None) -> dict | None:
    if full:
        return full
    return {"iata": code, "icao": None, "name": None, "city": None, "country": None,
            "lat": None, "lon": None} if code else None


def merge_trail(details: dict | None, ac: dict) -> tuple[list, str]:
    """The flight's whole trail from its details when there are some, then the live points read
    since, ending at the current position. Points are [lon, lat, altitude_ft]."""
    live = [p for p in ac.get("trail") or []]
    here = [ac["lon"], ac["lat"], ac.get("altitude_ft")]
    if details and details.get("trail"):
        last_ts = details["trail"][-1][3] or 0
        out = [[p[0], p[1], p[2]] for p in details["trail"]]
        out += [[p[0], p[1], p[2]] for p in live if len(p) > 3 and (p[3] or 0) > last_ts]
        return out + [here], "details"
    out = [[p[0], p[1], p[2]] for p in live]
    if not out or out[-1][:2] != here[:2]:
        out.append(here)
    return out, "live"


def _hm(ts: int | None) -> str | None:
    if not ts:
        return None
    return datetime.fromtimestamp(ts, timezone.utc).astimezone(TZ).strftime("%H:%M")


# Registration prefixes to the country an aircraft is registered in (longest prefix first).
REG_PREFIXES = {
    "5B": "Cyprus", "SX": "Greece", "TC": "Turkey", "4X": "Israel", "OD": "Lebanon", "JY": "Jordan",
    "SU": "Egypt", "A6": "United Arab Emirates", "A7": "Qatar", "HZ": "Saudi Arabia", "9K": "Kuwait",
    "A9C": "Bahrain", "A4O": "Oman", "YI": "Iraq", "EP": "Iran", "YK": "Syria", "9H": "Malta",
    "HA": "Hungary", "G": "United Kingdom", "M": "Isle of Man", "2": "Guernsey", "D": "Germany",
    "F": "France", "EI": "Ireland", "LY": "Lithuania", "YL": "Latvia", "ES": "Estonia",
    "LZ": "Bulgaria", "YR": "Romania", "SP": "Poland", "OE": "Austria", "HB": "Switzerland",
    "I": "Italy", "EC": "Spain", "CS": "Portugal", "PH": "Netherlands", "OO": "Belgium",
    "LX": "Luxembourg", "OY": "Denmark", "SE": "Sweden", "LN": "Norway", "OH": "Finland",
    "TF": "Iceland", "OK": "Czechia", "OM": "Slovakia", "S5": "Slovenia", "9A": "Croatia",
    "YU": "Serbia", "Z3": "North Macedonia", "ZA": "Albania", "E7": "Bosnia and Herzegovina",
    "4O": "Montenegro", "ER": "Moldova", "UR": "Ukraine", "EW": "Belarus", "RA": "Russia",
    "4L": "Georgia", "4K": "Azerbaijan", "EK": "Armenia", "UK": "Uzbekistan", "UP": "Kazakhstan",
    "EX": "Kyrgyzstan", "AP": "Pakistan", "VT": "India", "5A": "Libya", "7T": "Algeria",
    "CN": "Morocco", "TS": "Tunisia", "ET": "Ethiopia", "5Y": "Kenya", "ZS": "South Africa",
    "B": "China", "JA": "Japan", "HL": "South Korea", "VH": "Australia", "ZK": "New Zealand",
    "9V": "Singapore", "9M": "Malaysia", "HS": "Thailand", "PK": "Indonesia", "RP": "Philippines",
    "N": "United States", "C": "Canada", "XA": "Mexico", "PR": "Brazil", "PP": "Brazil",
    "PT": "Brazil", "LV": "Argentina", "CC": "Chile", "VP-B": "Bermuda", "VQ-B": "Bermuda",
    "T7": "San Marino", "9G": "Ghana", "5N": "Nigeria", "ST": "Sudan", "4R": "Sri Lanka",
}


def registration_country(reg: str | None) -> str | None:
    if not reg:
        return None
    r = reg.upper()
    for n in (4, 3, 2, 1):
        if len(r) > n and r[:n] in REG_PREFIXES:
            return REG_PREFIXES[r[:n]]
    return None


def data_source(ac: dict) -> str:
    """How the position was measured, in plain words."""
    if (ac.get("feed") or "adsb_lol") == "adsb_lol":
        return "ADS-B, community receivers"
    r = (ac.get("radar") or "").upper()
    if "MLAT" in r:
        return "Multilateration (MLAT)"
    if r.startswith("SAT") or "SAT" in r[:4]:
        return "Satellite ADS-B"
    if r.startswith("FAA"):
        return "Radar (FAA)"
    if r.startswith("ESTIM") or r.startswith("E-"):
        return "Estimated"
    if r.startswith("F-") or r.startswith("T-"):
        return "Terrestrial ADS-B"
    return "Flightradar24 receivers"


def _profile(details: dict | None, ac: dict) -> list:
    """Altitude and speed through the flight, [epoch s, altitude ft, ground speed kt], for the
    card's graph: the details' trail, then the live points since, at most 160."""
    pts = []
    last = 0
    for p in (details or {}).get("trail") or []:
        if p[3] is not None and p[2] is not None:
            pts.append([p[3], p[2], p[4] if len(p) > 4 else None])
            last = p[3]
    for p in ac.get("trail") or []:
        if len(p) > 3 and p[3] and p[3] > last and p[2] is not None:
            pts.append([p[3], p[2], None])
    if ac.get("altitude_ft") is not None and (not pts or ac["reported"] > pts[-1][0]):
        pts.append([ac["reported"], ac["altitude_ft"], ac.get("ground_speed_kt")])
    if len(pts) > 160:
        step = len(pts) / 160
        pts = [pts[int(i * step)] for i in range(159)] + [pts[-1]]
    return pts


def _aircraft_entity(ac: dict, now: datetime, *, recorded: bool = False,
                     details: dict | None = None) -> dict:
    as_of_dt = datetime.fromtimestamp(ac["reported"], timezone.utc)
    if ac.get("on_ground"):
        st = _state("on_ground", "On the ground", AC_GROUND_COLOR, "muted", as_of_dt, now)
    else:
        vr = ac.get("vertical_rate_fpm") or 0
        if vr >= 300:
            st = _state("climbing", "Climbing", AC_COLOR, "live", as_of_dt, now)
        elif vr <= -300:
            st = _state("descending", "Descending", AC_COLOR, "live", as_of_dt, now)
        else:
            st = _state("airborne", "Airborne", AC_COLOR, "live", as_of_dt, now)

    d = details or {}
    readings = []
    if ac.get("altitude_ft") is not None:
        readings.append({
            "key": "altitude_ft", "label": "Altitude", "value": ac["altitude_ft"],
            "unit": "ft", "as_of": _iso(as_of_dt), "stale": False,
        })
    if ac.get("speed_kmh") is not None:
        readings.append({
            "key": "speed_kmh", "label": "Ground speed", "value": round(ac["speed_kmh"]),
            "unit": "km/h", "as_of": _iso(as_of_dt), "stale": False,
        })
    if ac.get("vertical_rate_fpm") is not None and not ac.get("on_ground"):
        readings.append({
            "key": "vertical_rate_fpm", "label": "Vertical rate", "value": ac["vertical_rate_fpm"],
            "unit": "ft/min", "as_of": _iso(as_of_dt), "stale": False,
        })
    if ac.get("track_deg") is not None:
        readings.append({
            "key": "track_deg", "label": "Track", "value": round(ac["track_deg"]),
            "unit": "°", "as_of": _iso(as_of_dt), "stale": False,
        })

    origin = _airport_ref(ac.get("origin"), d.get("origin"))
    destination = _airport_ref(ac.get("destination"), d.get("destination"))
    model = d.get("model")
    ac_type = ac.get("type") or d.get("type")
    airline_name = d.get("airline_name")
    number = ac.get("flight_number") or d.get("flight_number")
    reg = ac.get("registration") or d.get("registration")
    route = None
    if origin or destination:
        route = f"{(origin or {}).get('iata') or '?'} to {(destination or {}).get('iata') or '?'}"
    subtitle = ", ".join(x for x in (airline_name, route, model or ac_type) if x) or (
        ", ".join(x for x in (ac_type, reg) if x) or f"ICAO {ac['hex'].upper()}"
    )
    hex_shown = ac["hex"].upper() if not ac["hex"].startswith("~") else None
    attrs = [
        E.attr("Callsign", ac.get("callsign")),
        E.attr("Flight", number),
        E.attr("Airline", airline_name or ac.get("airline")),
        E.attr("From", (origin or {}).get("name") or (origin or {}).get("iata")),
        E.attr("To", (destination or {}).get("name") or (destination or {}).get("iata")),
        E.attr("Aircraft", model or ac_type),
        E.attr("Registration", reg),
        E.attr("Registered in", registration_country(reg)),
        E.attr("Altitude (m)", f"{ac['altitude_m']:,} m" if ac.get("altitude_m") is not None else None),
        E.attr("Ground speed (kt)", f"{round(ac['ground_speed_kt'])} kt" if ac.get("ground_speed_kt") is not None else None),
        E.attr("Squawk", ac.get("squawk")),
        E.attr("Distance from centre", f"{ac['distance_km']} km" if ac.get("distance_km") is not None else None),
        E.attr("ICAO hex", hex_shown),
    ]
    feed = ac.get("feed") or "adsb_lol"
    sources = [{**FEED_SOURCES.get(feed, FEED_SOURCES["adsb_lol"]), "as_of": _iso(as_of_dt)}]
    if recorded:
        sources.insert(0, {"source": "twin_memory", "name": "The twin's memory",
                           "detail": "recorded aircraft positions (24 h)", "as_of": _iso(as_of_dt)})
    trail, trail_from = merge_trail(details, ac)
    return E.new_entity(
        ac["id"], "aircraft", number or ac["callsign"],
        subtitle=subtitle,
        geometry=E.point_geom(ac["lon"], ac["lat"]),
        center=[ac["lon"], ac["lat"]],
        state=st,
        readings=readings,
        attributes=attrs,
        relations=[],
        sources=sources,
        as_of=_iso(as_of_dt),
        aircraft={
            "hex": ac["hex"],
            "callsign": ac["callsign"],
            "flight_number": number,
            "airline": ac.get("airline") or d.get("airline_icao"),
            "airline_name": airline_name,
            "type": ac_type,
            "model": model,
            "family": ac.get("family"),
            "registration": reg,
            "altitude_ft": ac.get("altitude_ft"),
            "speed_kmh": ac.get("speed_kmh"),
            "ground_speed_kt": ac.get("ground_speed_kt"),
            "vertical_rate_fpm": ac.get("vertical_rate_fpm"),
            "squawk": ac.get("squawk"),
            "track_deg": ac.get("track_deg"),
            "on_ground": ac.get("on_ground"),
            "origin": origin,
            "destination": destination,
            "status_text": d.get("status_text"),
            "departed": _hm(d.get("actual_departure")),
            "scheduled_departure": _hm(d.get("scheduled_departure")),
            "scheduled_arrival": _hm(d.get("scheduled_arrival")),
            "estimated_arrival": _hm(d.get("estimated_arrival")),
            "times": {k: d.get(k) for k in ("scheduled_departure", "actual_departure",
                                             "scheduled_arrival", "estimated_arrival",
                                             "actual_arrival")} if d else None,
            "photo": d.get("photo"),
            "registration_country": registration_country(reg),
            "recent_flights": d.get("history") or [],
            "profile": _profile(details, ac),
            "data_source": data_source(ac),
            "feed": feed,
            "feed_label": "Flightradar24" if feed == "flightradar24" else "adsb.lol",
            "fr24_id": ac.get("fr24_id"),
            "reported": ac["reported"],
            "details": bool(details),
            "trail": trail,
            "trail_from": trail_from,
            "coverage_note": FR24_NOTE if feed == "flightradar24" else COVERAGE_NOTE,
        },
    )


def build_aircraft(ents, eid: str, near) -> dict | None:
    sky = _sky(ents)
    if sky is None:
        return None
    ac = sky.aircraft.aircraft(eid)
    if ac is not None:
        # Someone opened this flight: now (and only now) read its details, cached per flight.
        return _aircraft_entity(ac, _now(ents), details=sky.aircraft.details(ac))
    archived = sky.aircraft.latest_recorded(eid)
    if archived is not None:
        e = _aircraft_entity(archived, _now(ents), recorded=True)
        e["state"] = _state(
            "out_of_range", "Out of live range", AC_GROUND_COLOR, "muted",
            datetime.fromtimestamp(archived["reported"], timezone.utc), _now(ents),
            reason="last seen earlier in the twin's memory",
        )
        return e
    raise E.EntityNotFound(f"no aircraft {eid} in range right now (aircraft leave once out of receiver range)")


def aircraft_at(ents, entity: dict, at: datetime) -> dict:
    from chatbot.moments import label

    sky = _sky(ents)
    ac = sky.aircraft.aircraft(entity["id"], at=at) if sky is not None else None
    if ac is not None:
        out = _aircraft_entity(ac, at, recorded=True)
        out["moment"] = {"at": _iso(at), "label": label(at), "known": True, "applies": True}
        return out
    out = dict(entity)
    out["moment"] = {"at": _iso(at), "label": label(at), "known": False, "applies": True}
    out["readings"] = []
    out["state"] = _state("unknown", "No record at that moment", AC_GROUND_COLOR, "muted", reason="no recorded position")
    out["sources"] = [
        {"source": "twin_memory", "name": "The twin's memory", "detail": "no record of this aircraft then"},
        *entity.get("sources", []),
    ]
    return out


def build_cctv(ents, eid: str, near) -> dict | None:
    sky = _sky(ents)
    if sky is None:
        return None
    site = sky.its.site(eid)
    if site is None or site["kind"] != "its_cctv":
        return None
    relations = ents.nearest_devices(site["lat"], site["lon"], max_m=500)
    relations += ents.places_within(site["lat"], site["lon"], 150, limit=2)
    return E.new_entity(
        site["id"], "its_cctv", site["name"],
        subtitle=f"PWD CCTV camera, site {site['site_id']}",
        geometry=E.point_geom(site["lon"], site["lat"]),
        center=[site["lon"], site["lat"]],
        state=_state("inventory", f"{site.get('subtype') or 'CCTV'} camera site", CCTV_COLOR, "ok"),
        attributes=[
            E.attr("Equipment", site.get("equipment_type") or "CCTV"),
            E.attr("Camera type", site.get("subtype") or "PTZ"),
            E.attr("Operator", "Public Works Department (PWD)"),
            E.attr("Site id", site["site_id"]),
            E.attr("Live feed", "Site inventory only; live video is not published openly"),
        ],
        relations=relations,
        sources=[{"source": "cynap_its", "name": "Cyprus National Access Point (PWD)",
                  "detail": LICENCE, "url": CCTV_DATASET_URL,
                  "as_of": site.get("publication_time")}],
        as_of=site.get("publication_time"),
        its={"site_id": site["site_id"], "kind": "cctv", "subtype": site.get("subtype"),
             "live_values": False},
    )


def build_detector(ents, eid: str, near) -> dict | None:
    sky = _sky(ents)
    if sky is None:
        return None
    site = sky.its.site(eid)
    if site is None or site["kind"] != "its_detector":
        return None
    sub = site.get("subtype") or "Vehicles"
    is_cycle = sub.lower() == "cycle"
    color = DETECTOR_CYCLE_COLOR if is_cycle else DETECTOR_VEH_COLOR
    sw = sky.its.swarco_health()
    if sw and sw.get("has_values"):
        meas_note = f"Swarco MeasuredDataPublication reports live values ({sw.get('measured_count')} values)"
    else:
        refs = (sw or {}).get("site_refs") or 92
        meas_note = f"Site inventory only; Swarco feed publishes {refs} site references with no flow counts yet"
    relations = ents.nearest_devices(site["lat"], site["lon"], max_m=500)
    relations += ents.places_within(site["lat"], site["lon"], 150, limit=2)
    return E.new_entity(
        site["id"], "its_detector", site["name"],
        subtitle=f"PWD {sub.lower()} detector, site {site['site_id']}",
        geometry=E.point_geom(site["lon"], site["lat"]),
        center=[site["lon"], site["lat"]],
        state=_state("inventory", f"{sub} detector site", color, "ok"),
        attributes=[
            E.attr("Equipment", site.get("equipment_type") or "Traffic Detector"),
            E.attr("Mode", sub),
            E.attr("Direction", site.get("direction")),
            E.attr("Operator", "Public Works Department (PWD)"),
            E.attr("Site id", site["site_id"]),
            E.attr("Flow counts", meas_note),
        ],
        relations=relations,
        sources=[
            {"source": "cynap_its", "name": "Cyprus National Access Point (PWD)",
             "detail": LICENCE, "url": DET_DATASET_URL, "as_of": site.get("publication_time")},
            {"source": "swarco_traffic", "name": "Swarco MeasuredDataPublication",
             "detail": meas_note, "url": SWARCO_DATASET_URL},
        ],
        as_of=site.get("publication_time"),
        its={"site_id": site["site_id"], "kind": "detector", "subtype": sub,
             "direction": site.get("direction"), "live_values": bool(sw and sw.get("has_values"))},
    )


SEARCH_FRESH_S = 60.0
_search_refresh = threading.Lock()


def _refresh_for_search(sky) -> None:
    """Read the flights in the background when someone searches and the layer hasn't lately,
    so the next keystroke finds them. One at a time, and through the feed's own throttle."""
    if not _search_refresh.acquire(blocking=False):
        return

    def run():
        try:
            sky.aircraft.snapshot()
        except Exception as e:  # noqa: BLE001
            log.warning("flight refresh for search failed: %s", e)
        finally:
            _search_refresh.release()

    threading.Thread(target=run, name="sky-search-refresh", daemon=True).start()


def flight_search_texts(a: dict) -> list:
    """What a flight is found by: callsign, flight number, registration, type, airline and its
    route written the ways people type it (BCN LCA, BCN to LCA, BCN-LCA, BCN -> LCA)."""
    o, d = a.get("origin"), a.get("destination")
    route = [f"{o} to {d}", f"{o}-{d}", f"{o} -> {d}", f"{o}>{d}", f"{o} {d}"] if o and d else []
    ends = []
    if d:
        ends += [f"to {d}", f"arriving {d}", f"landing {d}"]
        for name in AIRPORT_NAMES.get(d, ()):
            ends += [f"to {name}", f"arriving {name}", f"landing {name}", f"{name} arrivals", name]
    if o:
        ends += [f"from {o}"]
        for name in AIRPORT_NAMES.get(o, ()):
            ends += [f"from {name}", f"{name} departures", name]
    return [a["callsign"], a.get("registration"), a.get("type"), a["hex"], a.get("flight_number"),
            a.get("airline"), o, d, *route, *ends, "aircraft flight plane"]


def search_sky(ents) -> list[dict]:
    """Live flights and cached ITS sites for Ctrl K search. Never waits on a feed: when the
    flights are older than a minute it reads them in the background for the next keystroke."""
    sky = _sky(ents)
    if sky is None:
        return []
    items: list[dict] = []
    last_ac = sky.aircraft._last
    if not last_ac or sky.now().timestamp() * 1000 - (last_ac.get("fetched_at") or 0) > SEARCH_FRESH_S * 1000:
        _refresh_for_search(sky)
    if last_ac:
        for a in last_ac.get("aircraft") or []:
            route = f"{a['origin']} to {a['destination']}" if a.get("origin") and a.get("destination") else None
            detail = " · ".join(x for x in (
                route,
                a.get("type"),
                "on the ground" if a.get("on_ground") else (
                    f"{a['altitude_ft']:,} ft" if a.get("altitude_ft") is not None else None),
            ) if x)
            items.append(E.index_item(
                a["id"], "aircraft", a.get("flight_number") or a["callsign"], "Aircraft",
                detail or "Live flight", a["lat"], a["lon"], flight_search_texts(a),
            ))
    inv = sky.its._sites[1] if sky.its._sites else None
    if inv is None:
        cdir = sky.its.cache_dir or CACHE_DIR
        if (cdir / "its_cctv.xml").exists() and (cdir / "its_detectors.xml").exists():
            try:
                inv = sky.its.inventories()
            except Exception:  # noqa: BLE001
                inv = None
    if inv:
        for s in inv.get("cctv") or []:
            items.append(E.index_item(
                s["id"], "its_cctv", s["name"], "PWD CCTV cameras",
                f"PWD {s.get('subtype') or 'CCTV'} camera", s["lat"], s["lon"],
                [s["name"], s["site_id"], s.get("subtype"), "cctv camera pwd"],
            ))
        for s in inv.get("detectors") or []:
            sub = s.get("subtype") or "Vehicles"
            items.append(E.index_item(
                s["id"], "its_detector", s["name"], "PWD traffic detectors",
                f"PWD {sub.lower()} detector" + (f" ({s['direction']})" if s.get("direction") else ""),
                s["lat"], s["lon"],
                [s["name"], s["site_id"], sub, s.get("direction"), "detector loop traffic pwd"],
            ))
    return items


E.register_kind(E.Kind("aircraft", lambda i: i.lower().startswith("ac-"), build_aircraft, ttl_s=15))
E.register_kind(E.Kind("its_cctv", lambda i: i.lower().startswith("cctv-"), build_cctv, ttl_s=600))
E.register_kind(E.Kind("its_detector", lambda i: i.lower().startswith("det-"), build_detector, ttl_s=600))
E.register_at("aircraft", aircraft_at)
E.register_search(search_sky, {"Aircraft": 20, "PWD CCTV cameras": 4, "PWD traffic detectors": 4})
