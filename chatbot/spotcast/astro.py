"""The sun and the moon over a spot, computed here (Open-Meteo has no moon): sunrise and sunset
from `chatbot/environment/sun.py`, and the moon's phase, how much of it is lit, and when it rises
and sets, from the low-precision lunar and solar series astronomers use for almanacs (good to a
few minutes of time, far finer than a forecast table's columns).
"""

from __future__ import annotations

import math
from datetime import date, datetime, time, timedelta, timezone

from chatbot.environment.sun import TZ, sun_times

RAD = math.pi / 180
J2000 = 2451545.0
OBLIQUITY = RAD * 23.4397
MOON_HORIZON = 0.133  # degrees: the moon's parallax and radius against refraction
PHASES = ((0.03, "New moon"), (0.22, "Waxing crescent"), (0.28, "First quarter"), (0.47, "Waxing gibbous"),
          (0.53, "Full moon"), (0.72, "Waning gibbous"), (0.78, "Last quarter"), (0.97, "Waning crescent"),
          (1.01, "New moon"))


def _days(t: datetime) -> float:
    """Days since J2000.0."""
    return t.astimezone(timezone.utc).timestamp() / 86400 + 2440587.5 - J2000


def _ra(lon: float, lat: float) -> float:
    return math.atan2(math.sin(lon) * math.cos(OBLIQUITY) - math.tan(lat) * math.sin(OBLIQUITY), math.cos(lon))


def _dec(lon: float, lat: float) -> float:
    return math.asin(math.sin(lat) * math.cos(OBLIQUITY) + math.cos(lat) * math.sin(OBLIQUITY) * math.sin(lon))


def _sun(d: float) -> tuple[float, float]:
    m = RAD * (357.5291 + 0.98560028 * d)
    c = RAD * (1.9148 * math.sin(m) + 0.02 * math.sin(2 * m) + 0.0003 * math.sin(3 * m))
    lon = m + c + RAD * 102.9372 + math.pi
    return _ra(lon, 0.0), _dec(lon, 0.0)


def _moon(d: float) -> tuple[float, float, float]:
    """(right ascension, declination, distance in km)."""
    mean_lon = RAD * (218.316 + 13.176396 * d)
    anomaly = RAD * (134.963 + 13.064993 * d)
    node = RAD * (93.272 + 13.229350 * d)
    lon = mean_lon + RAD * 6.289 * math.sin(anomaly)
    lat = RAD * 5.128 * math.sin(node)
    return _ra(lon, lat), _dec(lon, lat), 385001 - 20905 * math.cos(anomaly)


def moon_altitude(t: datetime, lat: float, lon: float) -> float:
    """The moon's centre above the horizon, in degrees."""
    d = _days(t)
    ra, dec, _ = _moon(d)
    hour_angle = RAD * (280.16 + 360.9856235 * d) + RAD * lon - ra
    phi = RAD * lat
    return math.degrees(math.asin(math.sin(phi) * math.sin(dec) + math.cos(phi) * math.cos(dec) * math.cos(hour_angle)))


def moon_phase(t: datetime) -> dict:
    """{"phase": 0 new, 0.5 full, back to 1; "lit": the lit fraction; "name"}."""
    d = _days(t)
    s_ra, s_dec = _sun(d)
    m_ra, m_dec, dist = _moon(d)
    sun_km = 149598000
    elong = math.acos(max(-1.0, min(1.0, math.sin(s_dec) * math.sin(m_dec)
                                    + math.cos(s_dec) * math.cos(m_dec) * math.cos(s_ra - m_ra))))
    inc = math.atan2(sun_km * math.sin(elong), dist - sun_km * math.cos(elong))
    angle = math.atan2(math.cos(s_dec) * math.sin(s_ra - m_ra),
                       math.sin(s_dec) * math.cos(m_dec) - math.cos(s_dec) * math.sin(m_dec) * math.cos(s_ra - m_ra))
    phase = 0.5 + 0.5 * inc * (-1 if angle < 0 else 1) / math.pi
    name = next(n for limit, n in PHASES if phase < limit)
    return {"phase": round(phase, 3), "lit": round((1 + math.cos(inc)) / 2, 3), "name": name}


def moon_times(day: date, lat: float, lon: float) -> dict:
    """Moonrise and moonset (local HH:MM) of a day; either may be missing (the moon rises
    about 50 minutes later each day, so some days it doesn't rise, or doesn't set)."""
    start = datetime.combine(day, time(0, 0), TZ)
    alt = [(m, moon_altitude(start + timedelta(minutes=m), lat, lon) - MOON_HORIZON)
           for m in range(0, 24 * 60 + 1, 10)]
    rise = set_ = None
    for (m1, a1), (m2, a2) in zip(alt, alt[1:]):
        if a1 < 0 <= a2 and rise is None:
            rise = m1 + (m2 - m1) * (-a1) / (a2 - a1)
        elif a1 >= 0 > a2 and set_ is None:
            set_ = m1 + (m2 - m1) * a1 / (a1 - a2)

    def hhmm(minute: float | None) -> str | None:
        if minute is None:
            return None
        return min(start + timedelta(minutes=round(minute)), start + timedelta(hours=23, minutes=59)).strftime("%H:%M")

    return {"moonrise": hhmm(rise), "moonset": hhmm(set_)}


def day_sky(day: date, lat: float, lon: float) -> dict:
    """A day of the spot's sky: sunrise and sunset, daylight, and the moon at local noon."""
    s = sun_times(day, lat, lon)
    noon = datetime.combine(day, time(12, 0), TZ)
    return {"sunrise": s["sunrise"], "sunset": s["sunset"], "daylight_h": s["daylight_h"],
            "moon": {**moon_phase(noon), **moon_times(day, lat, lon)}}
