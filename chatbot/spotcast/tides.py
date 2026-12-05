"""The tide at a harbour spot: the nearest live tide gauge's measured level and, ahead, what can
honestly be shown of it.

The gauges are the IOC Sea Level Station Monitoring Facility's five live radar gauges on the
island (docs/weather-research/data-sources.md, section 4): Limassol, Larnaca, Paphos, Paralimni and
Pomos, each reporting every minute. Their data are not quality controlled and their datum is
their own, so the measured line is drawn around its mean over the hours read, as 10 minute
means, a reading more than half a metre from the window's middle left out as a spike.

Ahead there is no tide table for Cyprus to read; what there is, is Open-Meteo's marine sea level
(`sea_level_height_msl`: the tide and the push of the air's pressure, from the Copernicus global
ocean model at the spot's sea cell), already read with the waves. It is drawn the same way,
around its own mean, with its high and low waters to the hour. The tide in Cyprus is small,
about 0.2 to 0.3 m between low and high water, so the line is kept small and says its range.

One request per gauge every 15 minutes at most (a day and a half of minutes, about 150 KB),
however many spots ask, behind the spot forecast's cache and lock.
"""

from __future__ import annotations

import logging
import statistics
from datetime import datetime, timedelta, timezone

from chatbot.spotcast.cache import Cached
from chatbot.spotcast.places import _km
from chatbot.weather_forecast import TZ, wall

log = logging.getLogger(__name__)
IOC_URL = "https://www.ioc-sealevelmonitoring.org/service.php"
GAUGES = (  # the facility's station list, 5 December 2026: the island's live ones
    {"code": "leme", "name": "Limassol", "lat": 34.668691, "lon": 33.042388},
    {"code": "larn3", "name": "Larnaca", "lat": 34.928198, "lon": 33.645046},
    {"code": "pafo", "name": "Paphos", "lat": 34.754910, "lon": 32.407571},
    {"code": "para1", "name": "Paralimni", "lat": 35.038487, "lon": 34.036422},
    {"code": "pomo", "name": "Pomos", "lat": 35.175381, "lon": 32.555631},
)
GAUGE_KM = 12.0  # this near, a gauge measures the spot's own sea
HARBOUR_KINDS = ("harbour", "marina")
TTL_S = 15 * 60
HOURS_BACK = 30
MEAN_MIN = 10
SPIKE_M = 0.5
STOPPED_MIN = 90  # no reading for this long: the gauge has stopped


def nearest(lat: float, lon: float) -> tuple[dict, float]:
    g = min(GAUGES, key=lambda g: _km(lat, lon, g["lat"], g["lon"]))
    return g, round(_km(lat, lon, g["lat"], g["lon"]), 1)


def _ms(stime: str) -> int:
    """IOC's '2026-12-04 07:10:00' (UTC) -> epoch ms."""
    t = datetime.fromisoformat(stime.strip().replace(" ", "T")[:19]).replace(tzinfo=timezone.utc)
    return int(t.timestamp() * 1000)


def means(rows: list[dict], minutes: int = MEAN_MIN) -> list[tuple[int, float]]:
    """IOC's one minute rows as [(epoch ms at the bin's start, mean level m)], spikes left out:
    a reading further than SPIKE_M from the window's median."""
    vals = []
    for r in rows or []:
        v, t = r.get("slevel"), r.get("stime")
        if isinstance(v, (int, float)) and not isinstance(v, bool) and t:
            try:
                vals.append((_ms(str(t)), float(v)))
            except ValueError:
                continue
    if not vals:
        return []
    mid = statistics.median(v for _, v in vals)
    step = minutes * 60_000
    bins: dict[int, list[float]] = {}
    for t, v in vals:
        if abs(v - mid) <= SPIKE_M:
            bins.setdefault(t - t % step, []).append(v)
    return [(t, statistics.fmean(vs)) for t, vs in sorted(bins.items())]


def extremes(series: list[tuple[int, float]]) -> list[dict]:
    """High and low waters of an hourly series: the points higher (or lower) than both
    neighbours, a flat top taken at its first hour."""
    out = []
    for k in range(1, len(series) - 1):
        (_, a), (t, b), (_, c) = series[k - 1], series[k], series[k + 1]
        if b > a and b >= c:
            out.append({"kind": "high", "t": wall(t), "ms": t, "m": round(b, 2)})
        elif b < a and b <= c:
            out.append({"kind": "low", "t": wall(t), "ms": t, "m": round(b, 2)})
    return out


def _centred(series: list[tuple[int, float]]) -> list[tuple[int, float]]:
    if not series:
        return []
    mean = statistics.fmean(v for _, v in series)
    return [(t, v - mean) for t, v in series]


def trend(series: list[tuple[int, float]], back_min: int = 30) -> str | None:
    """'rising', 'falling' or 'steady' (within a centimetre) over the last `back_min` minutes."""
    if len(series) < 2:
        return None
    t1, v1 = series[-1]
    before = [v for t, v in series if t <= t1 - back_min * 60_000]
    if not before:
        return None
    d = v1 - before[-1]
    return "rising" if d > 0.01 else "falling" if d < -0.01 else "steady"


def measured(settings, fetch, cache: Cached, code: str, now: datetime) -> tuple[list[tuple[int, float]], bool]:
    """The gauge's last HOURS_BACK hours as 10 minute means: ([(ms, m)], cached)."""
    def read():
        start = (now - timedelta(hours=HOURS_BACK)).astimezone(timezone.utc)
        rows = fetch(IOC_URL, user_agent=settings.user_agent, timeout=20,
                     params={"query": "data", "code": code, "format": "json",
                             "timestart": start.strftime("%Y-%m-%dT%H:%M"),
                             "timestop": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M")})
        if not isinstance(rows, list):
            raise ValueError(f"the tide gauge {code} answered no rows")
        return [[t, round(v, 4)] for t, v in means(rows)]

    value, cached = cache.get(f"tide_{code}", read, TTL_S)
    end = int(now.timestamp() * 1000)
    return [(int(t), float(v)) for t, v in value if t <= end], cached


def modelled(sea: dict | None, now: datetime, end_ms: int | None = None) -> list[tuple[int, float]]:
    """The marine model's sea level ahead of now, hour by hour, from the spot's sea answer."""
    by = (sea or {}).get("by") or {}
    start = int(now.timestamp() * 1000) - 3_600_000
    out = []
    for hour, row in by.items():
        v = row.get("sea_level_height_msl")
        if not isinstance(v, (int, float)):
            continue
        t = int(datetime.fromisoformat(hour).replace(tzinfo=TZ).timestamp() * 1000)
        if t >= start and (end_ms is None or t <= end_ms):
            out.append((t, float(v)))
    return sorted(out)


def build(settings, fetch, cache: Cached, *, lat: float, lon: float, kind: str | None, coastal: bool,
          sea: dict | None, now: datetime, end_ms: int | None = None) -> tuple[dict | None, bool]:
    """The tide line for a spot: (block, spent a request). None for a spot it doesn't belong to
    (inland, or no gauge near and not a harbour)."""
    if not coastal:
        return None, False
    g, km = nearest(lat, lon)
    if km > GAUGE_KM:
        if kind in HARBOUR_KINDS:
            return {"gauge": None, "none": f"No tide gauge near enough: the nearest is {g['name']}, {km:g} km away."}, False
        return None, False
    block: dict = {"gauge": {**g, "km": km}, "measured": [], "ahead": [], "extremes": [], "latest": None,
                   "range_m": None, "error": None}
    spent = False
    try:
        series, cached = measured(settings, fetch, cache, g["code"], now)
        spent = not cached
    except Exception as e:  # noqa: BLE001 - the line stands on the model's sea level alone
        log.info("spot: the %s tide gauge failed: %s", g["code"], e)
        series = []
        block["error"] = f"The {g['name']} tide gauge could not be read just now; try again in a few minutes."
    if series:
        centred = _centred(series)
        block["measured"] = [{"t": wall(t), "ms": t, "m": round(v, 3)} for t, v in centred]
        last_t, last_v = centred[-1]
        age = round((now.timestamp() * 1000 - last_t) / 60000)
        block["latest"] = {"t": wall(last_t), "ms": last_t, "m": round(last_v, 2), "trend": trend(centred),
                           "age_min": age, "stopped": age > STOPPED_MIN}
        block["measured_range_m"] = round(max(v for _, v in series) - min(v for _, v in series), 2)
    elif not block["error"]:
        block["error"] = f"The {g['name']} tide gauge has sent nothing in the last {HOURS_BACK} hours."
    ahead = _centred(modelled(sea, now, end_ms))
    if ahead:
        block["ahead"] = [{"t": wall(t), "ms": t, "m": round(v, 3)} for t, v in ahead]
        block["extremes"] = extremes(ahead)
        day = [v for t, v in ahead if t <= ahead[0][0] + 25 * 3_600_000]
        block["range_m"] = round(max(day) - min(day), 2)
    if not series and not ahead:
        return {"gauge": block["gauge"], "none": block["error"] or "No tide here just now."}, spent
    return block, spent


def tide_words(block: dict | None, now_ms: int) -> str | None:
    """The tide in a line, for the chat: the next high and low water and the range."""
    if not block or block.get("none"):
        return (block or {}).get("none")
    bits = []
    last = block.get("latest")
    if last:
        bits.append(f"measured {abs(last['m']):.2f} m {'above' if last['m'] >= 0 else 'below'} its mean at "
                    f"{last['t'][11:16]}{', ' + last['trend'] if last.get('trend') else ''}")
    nxt = [e for e in block.get("extremes") or [] if e["ms"] >= now_ms][:2]
    for e in nxt:
        bits.append(f"{'high' if e['kind'] == 'high' else 'low'} water about {e['t'][11:16]} (modelled)")
    if block.get("range_m") is not None:
        bits.append(f"about {block['range_m']:.2f} m between low and high water")
    lead = f"Tide at the {block['gauge']['name']} gauge"
    return f"{lead}: {', '.join(bits)}." if bits else None


def health(cache: Cached, now_ms: int) -> dict:
    """How fresh the gauges are, from what the spot forecast has read of them (never asking):
    {"state", "as_of", "note"} for the data sources panel."""
    newest, read_at, gauges = None, None, []
    for g in GAUGES:
        hit = cache.peek(f"tide_{g['code']}")
        if not hit or not hit[1]:
            continue
        at, rows = hit
        gauges.append(g["name"])
        last = int(rows[-1][0])
        newest = last if newest is None else max(newest, last)
        read_at = at if read_at is None else max(read_at, at)
    if newest is None:
        return {"state": "waiting", "as_of": None, "note": "read when a spot near a gauge is opened"}
    age = round((now_ms - newest) / 60000)
    state = "live" if age <= STOPPED_MIN + TTL_S // 60 else "stalled"
    return {"state": state, "as_of": read_at, "note": f"{', '.join(gauges)}: newest reading {age} minutes old"}
