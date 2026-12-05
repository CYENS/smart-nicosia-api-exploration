"""The spot forecast's second wave, offline: the kite size and sea breeze rules, the models' agree
or differ rule, the tide gauges, the tagged beaches and which way a shore faces, and the spot's
answer carrying them (Open-Meteo's answers recorded on 4 December 2026, the Limassol tide gauge
read on 5 December)."""

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from chatbot import gazetteer
from chatbot.settings import Settings
from chatbot.spotcast import compare, sport, tides
from chatbot.spotcast import places as P
from chatbot.spotcast.cache import Cached
from chatbot.weather_forecast import CallBudget, WeatherForecastService
from chatbot.web import WebError

FIX = Path(__file__).parent / "fixtures" / "spotcast"
TZ = ZoneInfo("Asia/Nicosia")
NOW = datetime(2026, 12, 4, 13, 0, tzinfo=TZ)
LADYS_MILE = (34.6050, 33.0080)


def load(name: str):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


# -- the kite size -----------------------------------------------------------------------------------


@pytest.mark.parametrize("case", load("kite_cases.json")["cases"], ids=lambda c: c["why"])
def test_the_kite_rule_on_the_shared_cases(case):
    got = sport.kite(case["wind_ms"], case["gust_ms"], case["kg"], case.get("from"), case.get("faces"))
    assert got == case["expect"]


def test_the_kite_rule_is_the_rule_of_thumb():
    # 2.2 times 75 kg over 16 knots (8.23 m/s) is 10.3 m²: a 10.
    assert sport.kite(16 * 0.514444, None, 75) == {"state": "ok", "small": 10, "big": 10}
    # A heavier rider needs a bigger kite in the same wind.
    assert sport.kite(8, 11, 95)["big"] > sport.kite(8, 11, 75)["big"]
    assert sport.kite(8, 11, 0)["state"] == "unknown"


def test_kite_cells_in_words():
    assert sport.kite_words({"state": "ok", "small": 9, "big": 11}) == "kite 9 to 11 square metres"
    assert sport.kite_words({"state": "ok", "small": 8, "big": 8}) == "kite 8 square metres"
    assert sport.kite_words({"state": "light", "small": None, "big": None}) == "too light to kite"
    assert sport.kite_words({"state": "offshore", "small": 9, "big": 11}).startswith("offshore wind")


def test_onshore_offshore_and_cross():
    assert sport.to_shore(120, 120) == "onshore" and sport.to_shore(180, 120) == "onshore"
    assert sport.to_shore(300, 120) == "offshore" and sport.to_shore(240, 120) == "offshore"
    assert sport.to_shore(210, 120) == "cross" and sport.to_shore(30, 120) == "cross"
    assert sport.to_shore(None, 120) is None and sport.to_shore(120, None) is None
    assert sport.to_shore(350, 10) == "onshore"  # across north


# -- the sea breeze ----------------------------------------------------------------------------------


def test_the_sea_breeze_part_of_the_day():
    assert not sport.daytime("2026-12-05T08:00", "06:40", "16:35")  # within 2 hours of sunrise
    assert sport.daytime("2026-12-05T08:40", "06:40", "16:35")
    assert sport.daytime("2026-12-05T15:35", "06:40", "16:35")
    assert not sport.daytime("2026-12-05T16:00", "06:40", "16:35")  # within the hour before sunset
    assert not sport.daytime("2026-12-05T12:00", None, "16:35")


def test_a_sea_breeze_needs_warm_land_light_wind_aloft_and_sun():
    sunny = dict(day=True, land_c=31, sea_c=26, aloft_ms=5, aloft_from=220, cloud_pct=10, faces=180)
    assert sport.breeze(**sunny) == sport.LIKELY
    assert sport.breeze(**{**sunny, "land_c": 28}) == sport.POSSIBLE  # 2 °C warmer only
    assert sport.breeze(**{**sunny, "land_c": 26.5}) == sport.NONE  # hardly warmer
    assert sport.breeze(**{**sunny, "aloft_ms": 9}) == sport.POSSIBLE
    assert sport.breeze(**{**sunny, "aloft_ms": 12}) == sport.NONE
    assert sport.breeze(**{**sunny, "cloud_pct": 65}) == sport.POSSIBLE
    assert sport.breeze(**{**sunny, "cloud_pct": 95}) == sport.NONE
    assert sport.breeze(**{**sunny, "day": False}) == sport.NONE
    # Aloft from the land (north, at a shore facing south), stricter.
    assert sport.breeze(**{**sunny, "aloft_from": 0, "aloft_ms": 5}) == sport.POSSIBLE
    assert sport.breeze(**{**sunny, "aloft_from": 0, "aloft_ms": 8}) == sport.NONE
    # No wind aloft from any model: at most possible. No sea or land temperature: can't tell.
    assert sport.breeze(**{**sunny, "aloft_ms": None}) == sport.POSSIBLE
    assert sport.breeze(**{**sunny, "sea_c": None}) is None
    assert sport.breeze(**{**sunny, "land_c": None}) is None


def _cols(day: str, hours: list[int], span: int = 1):
    return [{"t": f"{day}T{h:02d}:00", "day": day, "span_h": span, "ms": h} for h in hours]


def test_a_days_sea_breeze_is_its_longest_run():
    cols = _cols("2026-07-04", list(range(8, 20))) + _cols("2026-07-05", [11, 14, 17], 3) + _cols("2026-07-06", [12])
    levels = [0, 0, 1, 2, 2, 2, 2, 2, 2, 1, 0, 0] + [1, 1, 0] + [None]
    days = sport.breeze_days(cols, levels)
    assert days["2026-07-04"] == {"level": 2, "from": "11:00", "to": "16:00", "words": "Sea breeze likely 11:00 to 16:00"}
    assert days["2026-07-05"]["words"] == "Sea breeze possible 11:00 to 14:00"
    assert days["2026-07-06"] == {"level": None, "from": None, "to": None, "words": None}
    none = sport.breeze_days(_cols("2026-12-05", [9, 12, 15], 3), [0, 0, 0])
    assert none["2026-12-05"]["words"] == "No sea breeze expected"
    one = sport.breeze_days(_cols("2026-12-05", [9, 12], 3), [0, 2])
    assert one["2026-12-05"]["words"] == "Sea breeze likely 12:00"


def test_the_wind_aloft_is_the_middle_of_the_models_that_give_it():
    rows = {"ecmwf_ifs": {"aloft": [None], "aloft_dir": [None]},
            "icon_eu": {"aloft": [3.0], "aloft_dir": [290]},
            "arpege_europe": {"aloft": [5.0], "aloft_dir": [300]},
            "gfs_seamless": {"aloft": [9.0], "aloft_dir": [10]}}
    assert sport.aloft_of(rows, 0) == (5.0, 300, ["icon_eu", "arpege_europe", "gfs_seamless"])
    assert sport.aloft_of({"ecmwf_ifs": {"aloft": [None], "aloft_dir": [None]}}, 0) == (None, None, [])


# -- agree or differ ---------------------------------------------------------------------------------


def _models(**q):
    """{model: {quantity: [values]}} from quantity=[[model a's], [model b's], ...]."""
    names = ["ecmwf_ifs", "icon_eu", "arpege_europe", "gfs_seamless"]
    n = max(len(v) for v in q.values())
    out = {}
    for k, name in enumerate(names[:n]):
        out[name] = {key: (vals[k] if k < len(vals) else [None] * len(vals[0])) for key, vals in q.items()}
    return out


COLS3 = _cols("2026-12-05", [9, 12, 15], 3)


def test_models_that_stay_close_agree():
    rows = _models(wind=[[5, 6, 7], [5.5, 6.5, 6], [6, 6, 7.5]], temp=[[18, 20, 19], [18.5, 19, 19]],
                   rain=[[0, 0, 0], [0, 0.2, 0], [0, 0, 0]])
    a = compare.day_agreement([0, 1, 2], COLS3, rows)
    assert a["agree"] is True and a["by"] is None and a["words"] == "Models agree" and a["models"] == 3


def test_the_wind_is_named_when_it_differs_most():
    rows = _models(wind=[[4, 8, 10], [5, 3, 5], [4, 5, 6]], temp=[[18, 20, 19], [18.5, 19, 19], [18, 19, 20]])
    a = compare.day_agreement([0, 1, 2], COLS3, rows)
    # Spreads 1, 5, 5: a mean of 3.7 m/s, most at 12:00.
    assert a["agree"] is False and a["by"] == "wind" and a["wind_ms"] == pytest.approx(3.7, abs=0.05)
    assert a["words"] == "Models differ by 4 m/s" and a["most_at"] == "12:00" and a["most_wind_ms"] == 5


def test_the_temperature_or_the_rain_when_they_differ_more():
    temp = _models(wind=[[5, 6], [6, 7]], temp=[[14, 15], [19, 20]])
    a = compare.day_agreement([0, 1], COLS3[:2], temp)
    assert a["by"] == "temp" and a["words"] == "Models differ by 5 °C"
    rain = _models(wind=[[5, 6], [6, 7]], temp=[[14, 15], [14, 15]], rain=[[0, 1], [6, 5]])
    b = compare.day_agreement([0, 1], COLS3[:2], rain)
    assert b["by"] == "rain" and b["rain_mm"] == 10 and b["words"] == "Models differ by 10 mm of rain"
    assert b["rain_totals"] == {"ECMWF 9 km": 1, "ICON-EU 6 km": 11}


def test_a_drizzle_difference_is_not_worth_a_badge():
    rows = _models(wind=[[5], [5]], temp=[[14], [14]], rain=[[0.0], [0.8]])
    assert compare.day_agreement([0], COLS3[:1], rows)["agree"] is True  # under the 1 mm floor


def test_a_tie_names_the_wind():
    rows = _models(wind=[[5], [9]], temp=[[14], [18]])  # 4 m/s and 4 °C: both twice their mark
    assert compare.day_agreement([0], COLS3[:1], rows)["by"] == "wind"


def test_one_model_alone_cant_agree():
    rows = _models(wind=[[5, 6], [None, None]], temp=[[14, 15], [None, None]])
    a = compare.day_agreement([0, 1], COLS3[:2], rows)
    assert a["agree"] is None and a["words"] == "One model only"


def test_agreement_is_day_by_day():
    cols = _cols("2026-12-05", [12, 15], 3) + _cols("2026-12-06", [12, 15], 3)
    rows = _models(wind=[[5, 5, 5, 5], [5, 6, 10, 11]], temp=[[14] * 4, [14] * 4])
    days = compare.agreement(cols, rows)
    assert days["2026-12-05"]["agree"] and not days["2026-12-06"]["agree"]


# -- the tide ----------------------------------------------------------------------------------------


def test_ten_minute_means_leave_spikes_out():
    rows = [{"slevel": 0.10, "stime": f"2026-12-04 00:0{m}:00", "sensor": "rad"} for m in range(10)]
    rows += [{"slevel": 3.5, "stime": "2026-12-04 00:10:00"}, {"slevel": 0.2, "stime": "2026-12-04 00:11:00"},
             {"slevel": None, "stime": "2026-12-04 00:12:00"}, {"slevel": 0.22, "stime": "bad"}]
    got = tides.means(rows)
    t0 = int(datetime(2026, 12, 4, tzinfo=timezone.utc).timestamp() * 1000)
    assert got == [(t0, pytest.approx(0.10)), (t0 + 600_000, pytest.approx(0.2))]


def test_high_and_low_water_and_the_trend():
    h = 3_600_000
    series = [(k * h, v) for k, v in enumerate([0, 0.1, 0.15, 0.1, 0, -0.1, -0.12, -0.05, 0.05])]
    ex = tides.extremes(series)
    assert [(e["kind"], e["ms"] // h, e["m"]) for e in ex] == [("high", 2, 0.15), ("low", 6, -0.12)]
    assert tides.trend(series) == "rising" and tides.trend(series[:5]) == "falling"
    assert tides.trend([(0, 0.1), (h, 0.105)]) == "steady" and tides.trend([(0, 0.1)]) is None


def test_the_nearest_gauge():
    g, km = tides.nearest(*LADYS_MILE)
    assert g["code"] == "leme" and km == pytest.approx(7.7, abs=0.3)
    assert tides.nearest(34.7540, 32.4060)[0]["code"] == "pafo"


class GaugeFetch:
    def __init__(self, fail=False):
        self.calls, self.fail = [], fail

    def __call__(self, url, *, user_agent, params=None, timeout=20):
        self.calls.append(dict(params or {}))
        if self.fail:
            raise WebError("www.ioc-sealevelmonitoring.org answered HTTP 503")
        return load("ioc_leme.json")


def _sea_with_level():
    from chatbot.spotcast.sea_air import rows

    return {"by": rows(load("limassol_marine_sea_level.json")), "grid": [34.625, 33.04167], "km": 2}


def test_a_harbour_spot_has_its_gauge_and_the_model_ahead(tmp_path):
    fetch = GaugeFetch()
    now = datetime(2026, 12, 5, 9, 20, tzinfo=TZ)  # ten minutes after the fixture's last reading
    block, spent = tides.build(Settings(), fetch, Cached(60, tmp_path), lat=34.6705, lon=33.0410, kind="marina",
                               coastal=True, sea=_sea_with_level(), now=now)
    assert spent and fetch.calls[0]["code"] == "leme" and fetch.calls[0]["query"] == "data"
    assert fetch.calls[0]["timestart"] == "2026-12-04T01:20" and fetch.calls[0]["timestop"] == "2026-12-05T07:20"  # UTC
    assert block["gauge"]["name"] == "Limassol" and block["gauge"]["km"] < 1
    assert block["latest"]["t"] == "2026-12-05T09:10" and block["latest"]["age_min"] == 10
    assert block["latest"]["trend"] in ("rising", "falling", "steady") and not block["latest"]["stopped"]
    # Drawn around its own mean, as 10 minute means.
    assert abs(sum(p["m"] for p in block["measured"]) / len(block["measured"])) < 0.005
    assert 0.1 < block["measured_range_m"] < 0.5
    # Ahead: the marine model's sea level, with its high and low waters and a Cyprus sized range.
    assert block["ahead"] and block["ahead"][0]["t"] >= "2026-12-05T08:00"
    assert {e["kind"] for e in block["extremes"]} == {"high", "low"}
    assert 0.1 < block["range_m"] < 0.4
    again, spent = tides.build(Settings(), fetch, Cached(60, tmp_path), lat=34.6705, lon=33.0410, kind="marina",
                               coastal=True, sea=_sea_with_level(), now=now)
    assert not spent and len(fetch.calls) == 1  # kept on disk for 15 minutes
    words = tides.tide_words(block, int(now.timestamp() * 1000))
    assert words.startswith("Tide at the Limassol gauge:") and "between low and high water" in words


def test_no_gauge_near_says_why_at_a_harbour_and_nothing_elsewhere(tmp_path):
    fetch = GaugeFetch()
    args = dict(coastal=True, sea=None, now=NOW)
    latchi, _ = tides.build(Settings(), fetch, Cached(60, tmp_path), lat=35.0410, lon=32.3960, kind="harbour", **args)
    assert latchi == {"gauge": None, "none": "No tide gauge near enough: the nearest is Pomos, 20.8 km away."}
    beach, _ = tides.build(Settings(), fetch, Cached(60, tmp_path), lat=34.6578, lon=32.7036, kind="beach", **args)  # Pissouri Bay
    assert beach is None
    inland, _ = tides.build(Settings(), fetch, Cached(60, tmp_path), lat=34.67, lon=33.04, kind="point",
                            coastal=False, sea=None, now=NOW)
    assert inland is None and not fetch.calls


def test_a_broken_gauge_leaves_the_model_ahead(tmp_path):
    now = datetime(2026, 12, 5, 9, 20, tzinfo=TZ)
    block, _ = tides.build(Settings(), GaugeFetch(fail=True), Cached(60, tmp_path), lat=34.6705, lon=33.0410,
                           kind="marina", coastal=True, sea=_sea_with_level(), now=now)
    assert block["measured"] == [] and block["ahead"] and "could not be read just now" in block["error"]
    nothing, _ = tides.build(Settings(), GaugeFetch(fail=True), Cached(60, tmp_path / "b"), lat=34.6705, lon=33.0410,
                             kind="marina", coastal=True, sea=None, now=now)
    assert nothing["none"].startswith("The Limassol tide gauge could not be read")


# -- where a shore faces, and the tagged beaches -----------------------------------------------------


def test_which_way_a_shore_faces():
    assert 60 <= P.facing(34.9135, 33.6375) <= 130  # Larnaca's Finikoudes: east
    assert 120 <= P.facing(34.6705, 33.0410) <= 200  # Limassol marina: south-east
    assert P.facing(35.3400, 33.3190) in range(320, 361) or P.facing(35.3400, 33.3190) <= 40  # Kyrenia: north
    assert 200 <= P.facing(34.7540, 32.4060) <= 270  # Paphos harbour: south-west
    assert P.facing(35.17, 33.36) is None  # Nicosia: no sea
    assert P.facing(34.8, 34.2) is None  # far out at sea
    lat, lon = P.inland(34.7865, 33.4985, 165)
    assert P.on_land(lat, lon) and lat > 34.8  # behind Mazotos beach, inland


def test_the_beaches_tagged_for_kite_and_windsurf():
    tags = gazetteer.sport_tags()
    assert set(tags) == {"Lady's Mile", "Mazotos Beach", "Softades Beach", "Mandria Beach"}
    assert all("kite" in t["sports"] and 0 <= t["faces"] < 360 for t in tags.values())
    assert all(gazetteer.named(n) for n in tags)  # each is a landmark a reader can ask for
    assert gazetteer.sport_spot(*LADYS_MILE)["name"] == "Lady's Mile"
    assert gazetteer.sport_spot(34.6705, 33.0410) is None  # Limassol marina: no tag
    assert P.search("kiti beach")[0]["name"] == "Softades Beach"


# -- the spot's answer -------------------------------------------------------------------------------


class SpotFetch:
    """Open-Meteo as recorded at Paphos, with a warm summer's land behind the shore and the
    Limassol gauge."""

    def __init__(self, land_c: float = 30.0):
        self.calls = []
        self.land_c = land_c

    def __call__(self, url, *, user_agent, params=None, timeout=20):
        p = dict(params or {})
        host = url.split("//")[1].split(".")[0]
        self.calls.append((host, p))
        if host == "api" and p.get("hourly") == "temperature_2m" and p.get("elevation") != "nan":
            raw = load("paphos_forecast.json")
            t0 = raw["hourly"]["time"]
            return {"latitude": 34.66, "longitude": 32.9, "hourly": {"time": t0, "temperature_2m": [self.land_c] * len(t0)}}
        if host == "api":
            return load("paphos_ground.json" if p.get("elevation") == "nan" else "paphos_forecast.json")
        return load({"marine-api": "paphos_marine.json", "air-quality-api": "paphos_air.json", "www": "ioc_leme.json"}[host])

    def hosts(self):
        return [h for h, _ in self.calls]


def spot_service(tmp_path, fetch):
    from chatbot import spotcast

    weather = WeatherForecastService(Settings(), fetch=fetch, env={})
    return spotcast.Spotcast(Settings(), weather, None, fetch=fetch, height=lambda lat, lon: 2.0, cache_dir=tmp_path,
                             budget=CallBudget(300), now=lambda: NOW.astimezone(timezone.utc))


def test_ladys_mile_has_its_sport_rows_the_models_and_the_tide(tmp_path):
    fetch = SpotFetch()
    fc = spot_service(tmp_path, fetch).forecast(*LADYS_MILE, "ecmwf_ifs", 3)
    assert fc["name"] == "Lady's Mile" and fc["sport_ok"]
    cols = fc["columns"]
    # The four models on the table's own columns, from the one request.
    assert [m["short"] for m in fc["compare"]["models"]] == ["ECMWF", "ICON-EU", "ARPEGE", "GFS"]
    assert all(len(r["wind"]) == len(cols) for r in fc["compare"]["rows"].values())
    assert fc["compare"]["rows"]["ecmwf_ifs"]["wind"] == fc["rows"]["wind"]
    assert fc["compare"]["rows"]["ecmwf_ifs"]["temp"] == fc["rows"]["temp"]
    assert all(d["agree"]["words"] for d in fc["days"])
    # Tagged: the sport rows, the beach's own way to the sea, the land behind it read once.
    s = fc["sport"]
    assert s["tagged"] == {"name": "Lady's Mile", "sports": ["kite", "windsurf"]} and s["faces"] == 120
    assert s["faces_from"] == "tag" and s["breeze"]["land_from"] == "inland"
    land = [p for h, p in fetch.calls if h == "api" and p.get("hourly") == "temperature_2m" and p.get("elevation") != "nan"]
    assert len(land) == 1 and land[0]["models"] == "ecmwf_ifs" and "land" in fc["upstream"]["read"]
    b = s["breeze"]
    assert len(b["levels"]) == len(cols) and set(b["days"]) == {c["day"] for c in cols}
    assert b["aloft_models"] == []  # the recorded answer was asked without the wind aloft
    # A warm land by a December sea, sunny enough: a sea breeze is possible (no wind aloft known).
    assert any(d["level"] == sport.POSSIBLE for d in b["days"].values())
    assert any(lvl == sport.NONE for lvl, c in zip(b["levels"], cols) if c["night"])
    # The tide from the Limassol gauge, 8 km away.
    assert fc["tide"]["gauge"]["code"] == "leme" and "ioc_sea_level" in fc["sources"]
    # Opened again: nothing more upstream.
    again = spot_service(tmp_path, fetch).forecast(*LADYS_MILE, "ecmwf_ifs", 3)
    assert again["upstream"]["requests"] == 0


def test_a_cold_land_brings_no_sea_breeze(tmp_path):
    fc = spot_service(tmp_path, SpotFetch(land_c=12.0)).forecast(*LADYS_MILE, "ecmwf_ifs", 3)
    assert {d["words"] for d in fc["sport"]["breeze"]["days"].values()} <= {"No sea breeze expected", None}


def test_an_untagged_shore_asks_nothing_more_until_the_rows_are_wanted(tmp_path):
    fetch = SpotFetch()
    sc = spot_service(tmp_path, fetch)
    fc = sc.forecast(34.9135, 33.6375, "ecmwf_ifs", 3)  # Finikoudes, Larnaca
    assert fc["sport"] is None and fc["sport_ok"]
    assert not [p for h, p in fetch.calls if p.get("hourly") == "temperature_2m" and p.get("elevation") != "nan"]
    on = sc.forecast(34.9135, 33.6375, "ecmwf_ifs", 3, sport_rows=True)
    assert on["sport"]["tagged"] is None and on["sport"]["faces_from"] == "outline" and 60 <= on["sport"]["faces"] <= 130


def test_an_inland_spot_has_no_sport_rows_and_no_tide(tmp_path):
    fetch = SpotFetch()
    fc = spot_service(tmp_path, fetch).forecast(35.17, 33.36, "ecmwf_ifs", 3, sport_rows=True)
    assert fc["sport"] is None and not fc["sport_ok"] and fc["tide"] is None
    assert "www" not in fetch.hosts()


def test_the_days_agreement_rides_on_the_days(tmp_path):
    fc = spot_service(tmp_path, SpotFetch()).forecast(*LADYS_MILE, "icon_eu", 1)
    first = fc["days"][0]["agree"]
    assert first["models"] >= 2 and first["words"].startswith("Models ")
    assert first["mean_wind_ms"] is not None
    assert timedelta(0) <= datetime.fromisoformat(fc["columns"][0]["t"]).replace(tzinfo=TZ) - NOW + timedelta(hours=1)


def test_the_gauges_freshness_from_what_was_read(tmp_path):
    cache = Cached(60, tmp_path)
    now_ms = int(datetime(2026, 12, 5, 9, 20, tzinfo=TZ).timestamp() * 1000)
    assert tides.health(cache, now_ms)["state"] == "waiting"
    tides.build(Settings(), GaugeFetch(), cache, lat=34.6705, lon=33.0410, kind="marina", coastal=True,
                sea=None, now=datetime(2026, 12, 5, 9, 20, tzinfo=TZ))
    h = tides.health(cache, now_ms)
    assert h["state"] == "live" and h["note"] == "Limassol: newest reading 10 minutes old"
    assert tides.health(cache, now_ms + 6 * 3_600_000)["state"] == "stalled"
