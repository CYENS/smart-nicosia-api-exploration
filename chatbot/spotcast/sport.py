"""The spot table's sport rows: a kite size from the wind and the rider's weight, and when a sea
breeze is likely. Both are rules of thumb, written down here so a reader can check them, pure and
tested (tests/test_spot_sport.py). The page has its own copy of the kite rule, since the rider's
weight is kept on the device (chatbot/web/src/lib/forecast/spot/sport.ts); both are tested
against the same cases (tests/fixtures/spotcast/kite_cases.json).

Kite size. Kite schools give a rule of thumb: the kite's area in square metres is about 2.2 times
the rider's weight in kilograms over the wind in knots. The bigger end of the range is sized for
the mean wind, the smaller for halfway between the mean and the gusts (a kiter rigs for the
gusts they will meet). Under 11 knots most riders on most kites stay on the beach, over 35 knots
(or gusts over 45) nobody should be out on ordinary kit, and the range keeps to the kites riders
own, 4 to 18 square metres. A wind blowing off the land carries a rider out to sea: those hours
are marked offshore, whatever the size.

Sea breeze. On a sunny day the land warms faster than the sea, the air over it rises, and air
from the sea flows in under it from late morning to late afternoon. The rule asks, hour by hour:

- the time: from 2 hours after sunrise to 1 hour before sunset;
- the land warmer than the sea: by 3 °C or more, likely; by 1.5 °C or more, possible;
- the wind aloft (850 hPa, about 1,500 m) light enough not to sweep it away: 7 m/s or less
  likely, 10 m/s or less possible; when it blows off the land, 4 and 7 m/s;
- the sky clear enough for the sun to heat the land: cloud under 50 % likely, under 80 % possible.

The hour's level is the lowest of the four (likely, possible or none); with no wind aloft from
any model it is at most possible. A day's span is its longest run of likely hours, or else of
possible ones: "Sea breeze likely 12:00 to 17:00".
"""

from __future__ import annotations

KN_PER_MS = 1 / 0.514444
KITE_FACTOR = 2.2  # m² per kg per knot
KITE_MIN_KN = 11.0
KITE_MAX_KN = 35.0
KITE_MAX_GUST_KN = 45.0
KITE_SIZES = (4, 18)  # m²: the kites riders own
RIDER_KG = 75
SHORE_DEG = 60  # a wind from within this of the way the shore faces is onshore; from within this of the land, offshore

BREEZE_START_H = 2  # hours after sunrise
BREEZE_END_H = 1  # hours before sunset
BREEZE_CONTRAST_C = (1.5, 3.0)  # land warmer than the sea by: (possible, likely)
BREEZE_ALOFT_MS = (10.0, 7.0)  # the wind at 850 hPa at most: (possible, likely)
BREEZE_ALOFT_OFFSHORE_MS = (7.0, 4.0)  # the same, when it blows off the land
BREEZE_CLOUD_PCT = (80.0, 50.0)  # cloud under: (possible, likely)
LIKELY, POSSIBLE, NONE = 2, 1, 0
BREEZE_WORDS = {LIKELY: "likely", POSSIBLE: "possible"}


def _angle(a: float, b: float) -> float:
    """The angle between two bearings, 0 to 180."""
    d = abs((a - b) % 360)
    return 360 - d if d > 180 else d


def to_shore(from_deg: float | None, faces: float | None) -> str | None:
    """"onshore" (from the sea), "offshore" (from the land) or "cross" for a wind from `from_deg`
    at a shore that looks out to sea at `faces`; None when either is unknown."""
    if from_deg is None or faces is None:
        return None
    d = _angle(from_deg, faces)
    return "onshore" if d <= SHORE_DEG else "offshore" if d >= 180 - SHORE_DEG else "cross"


def kite(wind_ms: float | None, gust_ms: float | None = None, rider_kg: float = RIDER_KG,
         from_deg: float | None = None, faces: float | None = None) -> dict:
    """{"state", "small", "big"}: state "ok" with a range of kite sizes in m², "light" (too little
    wind), "strong" (too much), "offshore" (sizes kept, but the wind blows off the land) or
    "unknown" (no wind)."""
    if wind_ms is None or rider_kg is None or rider_kg <= 0:
        return {"state": "unknown", "small": None, "big": None}
    w = wind_ms * KN_PER_MS
    g = max(w, gust_ms * KN_PER_MS) if gust_ms is not None else w
    if w > KITE_MAX_KN or g > KITE_MAX_GUST_KN:
        state = "strong"
    elif w < KITE_MIN_KN:
        return {"state": "light", "small": None, "big": None}
    else:
        state = "ok"
    small, big = None, None
    if state == "ok":
        big = round(KITE_FACTOR * rider_kg / w)
        small = round(KITE_FACTOR * rider_kg / ((w + g) / 2))
        if small > KITE_SIZES[1]:
            return {"state": "light", "small": None, "big": None}
        if big < KITE_SIZES[0]:
            state, small, big = "strong", None, None
        else:
            small, big = max(small, KITE_SIZES[0]), min(big, KITE_SIZES[1])
    if state == "ok" and to_shore(from_deg, faces) == "offshore":
        state = "offshore"
    return {"state": state, "small": small, "big": big}


def kite_words(k: dict) -> str:
    """A kite cell in words, for a screen reader and the chat."""
    if k["state"] == "light":
        return "too light to kite"
    if k["state"] == "strong":
        return "too strong to kite"
    if k["state"] == "unknown":
        return "no wind given"
    size = f"{k['small']} square metres" if k["small"] == k["big"] else f"{k['small']} to {k['big']} square metres"
    if k["state"] == "offshore":
        return f"offshore wind, it blows away from the beach ({size} kite)"
    return f"kite {size}"


# -- the sea breeze ---------------------------------------------------------------------------------


def daytime(t_wall: str, sunrise: str | None, sunset: str | None) -> bool:
    """Inside the sea breeze's part of the day: `t_wall` "2026-12-05T13:00", sun times "06:43"."""
    if not sunrise or not sunset:
        return False

    def minutes(hhmm: str) -> int:
        return int(hhmm[:2]) * 60 + int(hhmm[3:5])

    t = minutes(t_wall[11:16])
    return minutes(sunrise) + BREEZE_START_H * 60 <= t <= minutes(sunset) - BREEZE_END_H * 60


def _level(v: float | None, limits: tuple[float, float], higher_is_better: bool) -> int | None:
    if v is None:
        return None
    possible, likely = limits
    if higher_is_better:
        return LIKELY if v >= likely else POSSIBLE if v >= possible else NONE
    return LIKELY if v <= likely else POSSIBLE if v <= possible else NONE


def breeze(*, day: bool, land_c: float | None, sea_c: float | None, aloft_ms: float | None = None,
           aloft_from: float | None = None, cloud_pct: float | None = None, faces: float | None = None) -> int | None:
    """One hour's sea breeze: LIKELY, POSSIBLE or NONE; None when the land's or the sea's
    temperature is missing (it can't be told)."""
    if not day:
        return NONE
    if land_c is None or sea_c is None:
        return None
    levels = [_level(land_c - sea_c, BREEZE_CONTRAST_C, True)]
    offshore = to_shore(aloft_from, faces) == "offshore"
    aloft = _level(aloft_ms, BREEZE_ALOFT_OFFSHORE_MS if offshore else BREEZE_ALOFT_MS, False)
    levels.append(POSSIBLE if aloft is None else aloft)  # unknown aloft: at most possible
    cloud = _level(cloud_pct, BREEZE_CLOUD_PCT, False)
    levels.append(POSSIBLE if cloud is None else cloud)
    return min(levels)


def _runs(idx: list[int], ok) -> list[list[int]]:
    out, cur = [], []
    for i in idx:
        if ok(i):
            cur.append(i)
        elif cur:
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return out


def breeze_days(columns: list[dict], levels: list[int | None]) -> dict[str, dict]:
    """Each day's span from the hours' levels: {date: {"level", "from", "to", "words"}}; level None
    when no hour of the day's daytime could be told."""
    out: dict[str, dict] = {}
    for d in dict.fromkeys(c["day"] for c in columns):
        idx = [i for i, c in enumerate(columns) if c["day"] == d]
        told = [i for i in idx if levels[i] is not None]
        if not told:
            out[d] = {"level": None, "from": None, "to": None, "words": None}
            continue
        for want in (LIKELY, POSSIBLE):
            runs = _runs(idx, lambda i, w=want: levels[i] is not None and levels[i] >= w)
            if runs:
                best = max(runs, key=len)
                a, b = columns[best[0]]["t"][11:16], columns[best[-1]]["t"][11:16]
                span = a if a == b else f"{a} to {b}"
                out[d] = {"level": want, "from": a, "to": b, "words": f"Sea breeze {BREEZE_WORDS[want]} {span}"}
                break
        else:
            out[d] = {"level": NONE, "from": None, "to": None, "words": "No sea breeze expected"}
    return out


def median(xs: list[float]) -> float | None:
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def aloft_of(models: dict[str, dict], i: int) -> tuple[float | None, float | None, list[str]]:
    """The wind at 850 hPa at column i: the middle of what the models give (ECMWF 9 km gives
    none) and the direction of the model nearest that speed; with the models that gave it."""
    got = [(m, r["aloft"][i], r["aloft_dir"][i]) for m, r in models.items()
           if r.get("aloft") and r["aloft"][i] is not None]
    if not got:
        return None, None, []
    mid = median([s for _, s, _ in got])
    near = min(got, key=lambda x: abs(x[1] - mid))
    return mid, near[2], [m for m, _, _ in got]
