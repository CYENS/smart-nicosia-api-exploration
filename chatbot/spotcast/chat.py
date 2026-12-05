"""The second wave's part of the chat's answer about a spot (forecast_at in chatbot/tools/forecast.py):
each day's agree or differ by the spot table's own rule, the kite sizes and the sea breeze's span
for the hours asked, the tide near a gauge, the id that opens the table with them, and the words
for a spoken answer. Every number is the table's; the rules are chatbot/spotcast/compare.py,
sport.py and tides.py.
"""

from __future__ import annotations

from datetime import datetime

from chatbot.spotcast import sport, tides

SAY_WIND = {"ms": (1.0, "m/s", "metres a second"), "kn": (1.943844, "kn", "knots"), "kmh": (3.6, "km/h", "kilometres an hour")}


def _hhmm(t: str) -> str:
    return t[11:16]


def _day_name(date: str) -> str:
    d = datetime.fromisoformat(date)
    return f"{d:%a} {d.day} {d:%b}"


def differ_words(a: dict | None, unit: str = "ms") -> str | None:
    """The badge in words for the chat, the wind in the asked unit (Beaufort said in m/s)."""
    if not a or a.get("agree") is None:
        return (a or {}).get("words")
    if a["agree"]:
        return "agree"
    if a["by"] == "wind":
        f, short, _ = SAY_WIND.get(unit, SAY_WIND["ms"])
        return f"differ by about {a['wind_ms'] * f:.0f} {short} on the wind"
    if a["by"] == "temp":
        return f"differ by about {a['temp_c']:.0f} °C on the temperature"
    return f"differ by about {a['rain_mm']:.0f} mm on the rain"


def kite_day(rows: list[dict], day: dict, kg: float, faces: float | None) -> dict | None:
    """The kite over a day's daylight hours: {"kiteable": "11:00 to 16:00", "kite_m2": [9, 12], "kite"}
    or why not. `rows` are the tool's hourly rows of that day."""
    lit = [x for x in rows if day.get("sunrise") and day.get("sunset") and day["sunrise"] <= _hhmm(x["time"]) <= day["sunset"]]
    if not lit:
        return None
    ks = [(x, sport.kite(x["wind_ms"], x["gust_ms"], kg, x["wind_from_deg"], faces)) for x in lit]
    ok = [(x, k) for x, k in ks if k["state"] == "ok"]
    if ok:
        runs, cur = [], []
        for x, k in ks:
            if k["state"] == "ok":
                cur.append((x, k))
            elif cur:
                runs.append(cur)
                cur = []
        if cur:
            runs.append(cur)
        best = max(runs, key=len)
        small = min(k["small"] for _, k in best)
        big = max(k["big"] for _, k in best)
        a, b = _hhmm(best[0][0]["time"]), _hhmm(best[-1][0]["time"])
        span = a if a == b else f"{a} to {b}"
        size = f"{small}" if small == big else f"{small} to {big}"
        return {"kiteable": span, "kite_m2": [small, big],
                "kite": f"Kite {size} m² from {span} for a {kg:g} kg rider (a rule of thumb)"}
    states = {k["state"] for _, k in ks}
    why = ("offshore wind in daylight: not for kiting" if "offshore" in states
           else "too strong to kite" if "strong" in states and "light" not in states
           else "too light to kite in daylight")
    return {"kiteable": None, "kite": why[0].upper() + why[1:]}


def second_wave(fc: dict, rows: list[dict], *, sport_asked: bool, rider_kg: float, unit: str, now: datetime) -> dict:
    """{"days": {date: extra}, "sport", "tide", "compare", "view_id", "focus"} for the hours asked."""
    days_fc = {d["date"]: d for d in fc.get("days") or []}
    sp = fc.get("sport")
    breeze = (sp or {}).get("breeze") or {}
    by_day: dict[str, list[dict]] = {}
    for x in rows:
        by_day.setdefault(x["time"][:10], []).append(x)
    out_days: dict[str, dict] = {}
    differs = False
    for date, xs in by_day.items():
        d = days_fc.get(date) or {}
        extra: dict = {}
        a = d.get("agree")
        if a and a.get("agree") is not None:
            extra["models"] = differ_words(a, unit)
            differs = differs or a["agree"] is False
            if a["agree"] is False and a.get("most_at"):
                extra["models_most_apart_at"] = a["most_at"]
        if sp:
            k = kite_day(xs, d, rider_kg, sp.get("faces"))
            if k:
                extra.update(k)
            words = (breeze.get("days") or {}).get(date, {}).get("words")
            if words:
                extra["sea_breeze"] = words
        out_days[date] = extra
    res: dict = {"days": out_days, "compare": differs}
    if sp:
        res["sport"] = {"beach": (sp.get("tagged") or {}).get("name"), "rider_kg": rider_kg,
                        "shore_faces_deg": sp.get("faces"), "rule": "kite m² is about 2.2 times the rider's kg over the wind in knots",
                        "sea_breeze_note": breeze.get("note")}
    elif sport_asked:
        res["sport"] = {"none": "The kite and sea breeze rows are for the coast; this spot is inland."
                        if not fc.get("sport_ok") else "The sport rows could not be worked out here."}
    tide = fc.get("tide")
    if tide:
        res["tide"] = tides.tide_words(tide, int(now.timestamp() * 1000))
    flags = ("~sport" if sp else "") + ("~compare" if differs else "")
    res["view_id"] = fc["id"].replace("fc-", "fcw-") + flags
    return res


def spoken_extra(extra: dict, date: str | None) -> str:
    """A short clause for a spoken answer: the kite and the sea breeze on the day spoken of."""
    d = (extra.get("days") or {}).get(date or "", {})
    bits = []
    if d.get("kite_m2"):
        small, big = d["kite_m2"]
        size = f"{small}" if small == big else f"{small} to {big}"
        bits.append(f"kite {size} square metres from {d['kiteable']}")
    elif d.get("kite"):
        bits.append(d["kite"][0].lower() + d["kite"][1:])
    if d.get("sea_breeze") and not d["sea_breeze"].startswith("No "):
        bits.append(d["sea_breeze"][0].lower() + d["sea_breeze"][1:])
    return f" On {_day_name(date)}, {', '.join(bits)}." if bits and date else ""
