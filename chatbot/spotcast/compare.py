"""The four models side by side on the table's own columns, and each day's "Models agree" or
"Models differ by 4 m/s", from the spot's one cached answer (one request holds all four models,
so comparing them costs Open-Meteo nothing more).

The rule, pure and tested (tests/test_spot_sport.py):

- Each column where two or more models give a value, their spread is the highest less the
  lowest: the wind in m/s, the temperature in °C.
- A day's spread is the mean of its columns' spreads (the hours the table shows of it); the
  rain's is the most less the least that the models add up over the day, on the columns every
  model gives.
- Each is set against what is worth saying: 2 m/s of wind, 2 °C, 3 mm of rain (and only when
  some model has at least 1 mm). Below all three the models agree. Otherwise the one furthest
  past its mark is what the badge names; on a tie the wind first, then the rain.
"""

from __future__ import annotations

import statistics

from chatbot.spotcast.table import MODELS

# What the comparison reads of each model: row -> Open-Meteo column.
COMPARE_ROWS = {"wind": "wind_speed_10m", "gust": "wind_gusts_10m", "dir": "wind_direction_10m",
                "temp": "temperature_2m", "rain": "precipitation",
                "aloft": "wind_speed_850hPa", "aloft_dir": "wind_direction_850hPa", "cloud": "cloud_cover"}
AGREE_WITHIN = {"wind": 2.0, "temp": 2.0, "rain": 3.0}  # m/s, °C, mm in the day
RAIN_FLOOR_MM = 1.0
ORDER = ("wind", "rain", "temp")  # on a tie, the first named


def _r(v, digits: int = 1):
    return round(float(v), digits) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def model_rows(hourly: dict, three: dict, columns: list[dict], models: tuple[str, ...], shift: float = 0.0) -> dict[str, dict]:
    """{model: {row: [value per column]}} on the table's columns: hourly ones from the hourly
    answer, 3 hour ones from the thinned (rain summed, gusts the highest). Temperatures are moved
    to the spot's height by `shift` as the table's are."""
    index_h = {t: i for i, t in enumerate(hourly.get("t_ms") or [])}
    index_3 = {t: i for i, t in enumerate(three.get("t_ms") or [])}
    out: dict[str, dict] = {}
    for m in models:
        ch = (hourly["models"].get(m) or {}).get("cols") or {}
        c3 = (three["models"].get(m) or {}).get("cols") or {}
        rows: dict[str, list] = {k: [] for k in COMPARE_ROWS}
        for c in columns:
            cols, i = (ch, index_h.get(c["ms"])) if c["span_h"] == 1 else (c3, index_3.get(c["ms"]))
            for key, var in COMPARE_ROWS.items():
                col = cols.get(var) or []
                v = col[i] if i is not None and i < len(col) else None
                if v is not None and key == "temp" and shift:
                    v += shift
                rows[key].append(round(v) if v is not None and key in ("dir", "aloft_dir", "cloud")
                                 else _r(v, 2 if key == "rain" else 1))
        out[m] = rows
    return out


def _spread(vals: list) -> float | None:
    xs = [v for v in vals if v is not None]
    return max(xs) - min(xs) if len(xs) >= 2 else None


def day_agreement(idx: list[int], columns: list[dict], rows: dict[str, dict]) -> dict:
    """One day's agreement over the columns `idx`: {"agree", "by", "wind_ms", "temp_c", "rain_mm",
    "most_at", "models", "words", "mean_wind_ms", "rain_totals"}. `agree` is None with fewer than
    two models."""
    models = list(rows)
    rows = {m: {q: r.get(q) or [None] * len(columns) for q in ("wind", "temp", "rain")} for m, r in rows.items()}
    n = max((sum(rows[m]["wind"][i] is not None or rows[m]["temp"][i] is not None for m in models) for i in idx), default=0)
    if n < 2:
        return {"agree": None, "by": None, "models": n, "words": "One model only" if n else None}
    spreads = {"wind": [], "temp": []}
    most = {"wind": (None, -1.0), "temp": (None, -1.0)}
    for i in idx:
        for q in ("wind", "temp"):
            s = _spread([rows[m][q][i] for m in models])
            if s is not None:
                spreads[q].append(s)
                if s > most[q][1]:
                    most[q] = (i, s)
    wind = statistics.fmean(spreads["wind"]) if spreads["wind"] else None
    temp = statistics.fmean(spreads["temp"]) if spreads["temp"] else None
    present = [m for m in models if any(rows[m]["rain"][i] is not None for i in idx)]
    common = [i for i in idx if all(rows[m]["rain"][i] is not None for m in present)]
    totals = {m: round(sum(rows[m]["rain"][i] for i in common), 1) for m in present} if len(present) >= 2 and common else {}
    rain = (max(totals.values()) - min(totals.values())) if totals else None
    score = {"wind": (wind or 0) / AGREE_WITHIN["wind"], "temp": (temp or 0) / AGREE_WITHIN["temp"],
             "rain": (rain or 0) / AGREE_WITHIN["rain"] if totals and max(totals.values()) >= RAIN_FLOOR_MM else 0.0}
    by = max(ORDER, key=lambda q: (score[q], -ORDER.index(q)))
    agree = score[by] < 1
    winds = [rows[m]["wind"][i] for m in models for i in idx if rows[m]["wind"][i] is not None]
    at = most["wind" if by == "rain" or agree else by][0]
    out = {"agree": agree, "by": None if agree else by, "models": n,
           "wind_ms": _r(wind), "temp_c": _r(temp), "rain_mm": _r(rain),
           "most_at": columns[at]["t"][11:16] if at is not None else None,
           "most_wind_ms": _r(most["wind"][1]) if most["wind"][0] is not None else None,
           "mean_wind_ms": _r(statistics.fmean(winds)) if winds else None,
           "rain_totals": {MODELS[m]["label"] if m in MODELS else m: v for m, v in totals.items()}}
    out["words"] = agreement_words(out)
    return out


def agreement_words(a: dict) -> str | None:
    """The badge in m/s, °C and mm (the page says the wind in the reader's unit)."""
    if a.get("agree") is None:
        return a.get("words")
    if a["agree"]:
        return "Models agree"
    if a["by"] == "wind":
        return f"Models differ by {a['wind_ms']:.0f} m/s"
    if a["by"] == "temp":
        return f"Models differ by {a['temp_c']:.0f} °C"
    return f"Models differ by {a['rain_mm']:.0f} mm of rain"


def agreement(columns: list[dict], rows: dict[str, dict]) -> dict[str, dict]:
    """{date: day_agreement} for each day of the table."""
    out = {}
    for d in dict.fromkeys(c["day"] for c in columns):
        idx = [i for i, c in enumerate(columns) if c["day"] == d]
        out[d] = day_agreement(idx, columns, rows)
    return out
