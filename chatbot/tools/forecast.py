"""Forecast tools: the weather ahead over Cyprus and its sea, as the Weather workspace draws it.

- forecast_map: one field (wind, gusts, temperature, rain, cloud, waves, the sea's temperature,
  the air, storm energy; pressure as isobars) at a moment or over a range to play, from one
  model, with the overlays that fit. It opens the Weather workspace on that field (a layer_ref
  whose meta.forecast the page's renderer claims) and moves the city clock there.
- forecast_at: the spot forecast at a place or a point: the hours ahead, the days in brief, and
  how far the four models disagree. It opens the spot's table (wide for one place).
- forecast_vs_measured: a station's measured wind or temperature against what a model forecast
  for it a day before, with the verdict in plain words.

Every number is read from chatbot/fields (the kept model runs: the map's own numbers) or
chatbot/spotcast (the spot table and its cached point forecasts). Nothing here calls a public
service itself, and nothing reinterprets a reading.
"""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache

import numpy as np

from chatbot import gazetteer
from chatbot.fields.datasets import BY_ID as DATASETS
from chatbot.fields.summary import ISLAND, NotReady, Unknown, View, lattice_ground_land, open_view, views_for
from chatbot.spotcast import places as P
from chatbot.geo import norm
from chatbot.tools.base import ME, ToolContext, ToolError, ToolSet, my_location, obj, resolve_place
from chatbot.weather_forecast import TZ, wall

TOOLS = ToolSet()
tool = TOOLS.tool

HOUR = 3600
DAY = 24 * HOUR
COMPASS = ("north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west")
SPEED = {  # the wind's units, as the workspace offers them: (factor from m/s, label, words)
    "ms": (1.0, "m/s", "metres a second"),
    "kn": (1.943844, "kn", "knots"),
    "kmh": (3.6, "km/h", "kilometres an hour"),
    "bft": (None, "Bft", "on the Beaufort scale"),
}
BEAUFORT_MS = (0.5, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7)  # lib/forecast/units.ts

# -- the fields ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class Field:
    id: str  # what the tool is asked for: "gusts"
    layer: str  # the workspace's layer (lib/forecast/layers.ts): "wind"
    option: str  # its sub option: "gusts"
    var: str  # the variable of chatbot/fields: "gust10m"
    label: str  # "Gusts"
    unit: str
    group: str  # the workspace's model group: weather | marine | air
    over: str  # where its range over Cyprus is read: land | sea | all
    overlays: tuple[str, ...] = ()  # what an answer shows over it unless it names others
    digits: int = 1
    words: str = ""  # how a voice says the unit


FIELDS: tuple[Field, ...] = (
    Field("wind", "wind", "10m", "wind10m", "Wind at 10 m", "m/s", "weather", "all", ("streamlines",), 1),
    Field("gusts", "wind", "gusts", "gust10m", "Gusts", "m/s", "weather", "all", ("streamlines",), 1),
    Field("wind_100m", "wind", "100m", "wind100m", "Wind at 100 m", "m/s", "weather", "all", ("streamlines",), 1),
    Field("temperature", "temperature", "air", "temp2m", "Temperature", "°C", "weather", "land", (), 1, "degrees"),
    Field("feels_like", "temperature", "feels", "feels2m", "Feels like", "°C", "weather", "land", (), 1, "degrees"),
    Field("rain", "rain", "rate", "precip", "Rain", "mm/h", "weather", "all", (), 1, "millimetres an hour"),
    Field("rain_total", "rain", "total", "precip_accum", "Rain added up", "mm", "weather", "all", (), 1, "millimetres"),
    Field("cloud", "clouds", "total", "cloud", "Cloud", "%", "weather", "all", (), 0, "per cent"),
    Field("cloud_low", "clouds", "low", "cloud_low", "Low cloud", "%", "weather", "all", (), 0, "per cent"),
    Field("cloud_mid", "clouds", "mid", "cloud_mid", "Middle cloud", "%", "weather", "all", (), 0, "per cent"),
    Field("cloud_high", "clouds", "high", "cloud_high", "High cloud", "%", "weather", "all", (), 0, "per cent"),
    Field("waves", "waves", "all", "wave_height", "Waves", "m", "marine", "sea", ("wave_ticks",), 1, "metres"),
    Field("swell", "waves", "swell", "swell_height", "Swell", "m", "marine", "sea", ("wave_ticks",), 1, "metres"),
    Field("wind_waves", "waves", "wind", "wind_wave_height", "Wind waves", "m", "marine", "sea", ("wave_ticks",), 1, "metres"),
    Field("sea_temperature", "sea_temp", "surface", "sst", "Sea temperature", "°C", "marine", "sea", ("values",), 1, "degrees"),
    Field("pm2_5", "air", "pm2_5", "pm2_5", "PM2.5", "µg/m³", "air", "all", (), 0, "micrograms per cubic metre"),
    Field("pm10", "air", "pm10", "pm10", "PM10", "µg/m³", "air", "all", (), 0, "micrograms per cubic metre"),
    Field("dust", "air", "dust", "dust", "Saharan dust", "µg/m³", "air", "all", (), 0, "micrograms per cubic metre"),
    Field("uv", "air", "uv", "uv", "UV index", "", "air", "all", (), 1, ""),
    Field("cape", "thunder", "cape", "cape", "Storm energy (CAPE)", "J/kg", "weather", "all", (), 0, "joules per kilogram"),
    # Pressure is lines, never a colour at the island's scale: isobars over the wind.
    Field("pressure", "wind", "10m", "mslp", "Pressure at sea level", "hPa", "weather", "all",
          ("isobars", "streamlines"), 1, "hectopascals"),
)
FIELD_BY_ID = {f.id: f for f in FIELDS}
ALIASES = {
    "wind10m": "wind", "wind_10m": "wind", "breeze": "wind", "gust": "gusts", "gust10m": "gusts",
    "wind_gusts": "gusts", "wind100m": "wind_100m", "temp": "temperature", "temp2m": "temperature",
    "air_temperature": "temperature", "heat": "temperature", "cold": "temperature", "feels": "feels_like",
    "feels2m": "feels_like", "apparent_temperature": "feels_like", "precip": "rain", "precipitation": "rain",
    "showers": "rain", "rain_rate": "rain", "precip_accum": "rain_total", "rain_accumulated": "rain_total",
    "accumulated_rain": "rain_total", "rain_sum": "rain_total", "clouds": "cloud", "cloud_cover": "cloud",
    "wave": "waves", "wave_height": "waves", "sea_state": "waves", "swell_height": "swell",
    "wind_wave_height": "wind_waves", "sst": "sea_temperature", "sea_temp": "sea_temperature",
    "water_temperature": "sea_temperature", "pm25": "pm2_5", "pm2.5": "pm2_5", "saharan_dust": "dust",
    "uv_index": "uv", "thunder": "cape", "storms": "cape", "thunderstorms": "cape", "storm_energy": "cape",
    "mslp": "pressure", "isobars": "pressure", "air_pressure": "pressure",
}
# Asked for but in no model here: what to show instead, and why.
INSTEAD = {
    "snow": ("temperature", ("freezing_line", "snowfall"), "Snow is drawn as flakes falling where the snow rule "
             "says it falls (the wet bulb on the real ground at or below 1 °C where precipitation falls), over the "
             "temperature with its 0 °C line; get_snow says where, above what height and how the twin knows."),
    "frost": ("temperature", ("freezing_line",), "Frost isn't a field of its own; the nearest is the temperature "
              "with its 0 °C line."),
    "freezing_level": ("temperature", ("freezing_line",), "The freezing level aloft isn't a field yet; the nearest is "
                       "the 0 °C line on the ground."),
    "humidity": ("temperature", (), "Humidity isn't drawn as a field; the spot forecast has it at any place, and the "
                 "temperature is the nearest field."),
    "visibility": ("cloud_low", (), "Visibility and fog aren't drawn as a field yet; low cloud, fog included, is the nearest."),
    "fog": ("cloud_low", (), "Fog isn't a field of its own; it is part of the low cloud."),
    "lightning": ("cape", (), "Lightning isn't forecast as a field here; CAPE, the energy storms grow from, is the nearest."),
    "hail": ("cape", (), "Hail isn't forecast as a field here; CAPE, the energy storms grow from, is the nearest."),
    "sunshine": ("cloud", (), "Sunshine isn't a field of its own; the cloud cover is the nearest."),
    "sun": ("cloud", (), "Sunshine isn't a field of its own; the cloud cover is the nearest."),
    "ozone": ("pm2_5", (), "Ozone and NO2 aren't in the forecast maps; the air layers are PM2.5, PM10, dust and UV."),
    "no2": ("pm2_5", (), "Ozone and NO2 aren't in the forecast maps; the air layers are PM2.5, PM10, dust and UV."),
    "currents": ("waves", (), "Sea currents aren't in the forecast maps; the waves are the nearest."),
    "tide": ("waves", (), "The tide isn't forecast here (it is about 0.3 m in Cyprus); the waves are the nearest."),
}
# Overlays by id (each is its own module on the page, lib/forecast/overlays.ts): an answer names
# the ones it wants on; the rest of these it turns off, except barbs, which the page keeps for
# reduced motion by its own rule.
OVERLAYS = {
    "streamlines": "white lines moving with the wind",
    "wave_ticks": "short ticks moving with the waves",
    "barbs": "wind barbs, still",
    "isobars": "lines of equal pressure every 2 hPa, with H and L",
    "freezing_line": "the 0 °C line",
    "values": "the numbers printed on the map",
    "stations": "the weather stations with their latest readings",
    "snowfall": "flakes falling where snow falls (on by itself while the run snows somewhere)",
}
# A model by the name a person (or the model) uses, to the fields' dataset and the spot's model.
MODELS = {
    "ecmwf": ("ecmwf_ifs", "ecmwf_ifs"), "ecmwf_ifs": ("ecmwf_ifs", "ecmwf_ifs"),
    "arpege": ("meteofrance_arpege_europe", "arpege_europe"),
    "meteofrance_arpege_europe": ("meteofrance_arpege_europe", "arpege_europe"),
    "arpege_europe": ("meteofrance_arpege_europe", "arpege_europe"),
    "icon": ("dwd_icon_eu_native", "icon_eu"), "icon_eu": ("dwd_icon_eu_native", "icon_eu"),
    "dwd_icon_eu_native": ("dwd_icon_eu_native", "icon_eu"),
    "gfs": ("ncep_gfs013", "gfs_seamless"), "ncep_gfs013": ("ncep_gfs013", "gfs_seamless"),
    "gfs_seamless": ("ncep_gfs013", "gfs_seamless"),
    # The Department of Meteorology's own WRF, 2.5 km: on the map only (no point API).
    "dom_wrf": ("dom_wrf", None), "wrf": ("dom_wrf", None), "cyprus_met": ("dom_wrf", None),
    "ewam": ("dwd_ewam", None), "dwd_ewam": ("dwd_ewam", None),
    "mfwam": ("meteofrance_wave", None), "meteofrance_wave": ("meteofrance_wave", None),
    "meteofrance_sea_surface_temperature": ("meteofrance_sea_surface_temperature", None),
    "cams_europe": ("cams_europe", None), "cams_global": ("cams_global", None),
}
SPOT_MODEL_IDS = ("ecmwf_ifs", "icon_eu", "arpege_europe", "gfs_seamless")
SPOT_TO_FIELD = {"ecmwf_ifs": "ecmwf_ifs", "icon_eu": "dwd_icon_eu_native",
                 "arpege_europe": "meteofrance_arpege_europe", "gfs_seamless": "ncep_gfs013"}
# A reference line a chart of the field can carry, with where the number comes from.
REFERENCE = {
    "pm10": {"value": 50, "unit": "µg/m³", "label": "EU daily limit for PM10",
             "from": "Directive 2008/50/EC: a day's mean above 50 µg/m³ counts as an exceedance"},
    "pm2_5": {"value": 15, "unit": "µg/m³", "label": "WHO daily guideline for PM2.5",
              "from": "WHO air quality guidelines, 2021"},
    "uv": {"value": 8, "unit": "", "label": "UV very high (WHO)", "from": "WHO UV index bands: 8 to 10 is very high"},
    "cape": {"value": 1000, "unit": "J/kg", "label": "Enough for strong storms",
             "from": "A common forecasters' rule of thumb; storms also need something to set them off"},
}


def field_of(name: str) -> tuple[Field, dict | None]:
    """The field for a name, or the nearest one for a quantity no model has (with why)."""
    key = name.strip().lower().replace(" ", "_").replace("-", "_")
    key = ALIASES.get(key, key)
    if key in FIELD_BY_ID:
        return FIELD_BY_ID[key], None
    if key in INSTEAD:
        to, overlays, why = INSTEAD[key]
        return FIELD_BY_ID[to], {"asked": name, "showing": to, "why": why, "overlays": list(overlays)}
    raise ToolError(f"there is no forecast field called {name!r}; fields: {', '.join(FIELD_BY_ID)}")


# -- the services -------------------------------------------------------------------------------


def fields_of(ctx: ToolContext):
    f = getattr(ctx, "fields", None)
    if f is None:
        raise ToolError("the forecast maps aren't running on this server; say so plainly")
    return f


def spot_of(ctx: ToolContext):
    sc = getattr(ctx, "spotcast", None)
    if sc is None:
        from chatbot import spotcast

        sc = spotcast.shared(ctx.entities)
    return sc


def now_of(ctx: ToolContext) -> datetime:
    if ctx.city is not None:
        return ctx.city.now()
    raise ToolError("the city clock isn't available on this server")


# -- moments --------------------------------------------------------------------------------------


def epoch(dt: datetime) -> int:
    return int(dt.timestamp())


def local_iso(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).astimezone(TZ).strftime("%Y-%m-%dT%H:%M")


def label(t: int) -> str:
    d = datetime.fromtimestamp(t, tz=timezone.utc).astimezone(TZ)
    return f"{d:%a} {d.day} {d:%b} {d:%H:%M}"


def utc_label(iso_utc: str) -> str:
    """2026-12-04T06:00Z -> 06:00 UTC on Fri 4 Dec."""
    d = datetime.fromisoformat(iso_utc.replace("Z", "+00:00"))
    return f"{d:%H:%M} UTC on {d:%a} {d.day} {d:%b}"


def moment_of(text: str, what: str) -> int:
    try:
        dt = datetime.fromisoformat(text.strip())
    except ValueError:
        raise ToolError(f"{what}: can't read {text!r} as a moment; use local time such as 2026-12-05T15:00") from None
    return epoch(dt.replace(tzinfo=TZ) if dt.tzinfo is None else dt)


def clock_reach(now: datetime) -> int:
    """The furthest moment the page's clock goes to (the forecast horizon it is told)."""
    from chatbot.moments import forecast_reach

    return epoch(forecast_reach(now))


def spoken_when(t: int, now: datetime) -> str:
    """'tomorrow at 3 pm', 'on Saturday at 9 am', 'today at noon': as a voice says it."""
    d = datetime.fromtimestamp(t, tz=timezone.utc).astimezone(TZ)
    today = now.astimezone(TZ).date()
    days = (d.date() - today).days
    day = "today" if days == 0 else "tomorrow" if days == 1 else "yesterday" if days == -1 else f"on {d:%A}"
    h, m = d.hour, d.minute
    if h == 12 and m == 0:
        clock = "noon"
    elif h == 0 and m == 0:
        clock = "midnight"
    else:
        hh = h % 12 or 12
        clock = f"{hh}{'' if m == 0 else f':{m:02d}'} {'am' if h < 12 else 'pm'}"
    return f"{day} at {clock}"


# -- places ---------------------------------------------------------------------------------------

OUTSIDE = ("The forecast covers Cyprus and the sea around it (31.5 to 35.2 E, 33.8 to 36.3 N); {what} is "
           "outside it. Say so plainly, and offer the nearest that can be shown: the island's field with "
           "forecast_map, or a spot on the Cyprus coast facing it.")


def find_place(ctx: ToolContext, place: str | None, lat: float | None, lon: float | None) -> dict | None:
    """{name, lat, lon, id, kind} inside the forecast's box: a point, a place of the island by its
    name (the spot forecast's list: towns, villages, peaks, beaches, capes, harbours), or any
    place the twin's indexes know. Raises ToolError outside the box."""
    if lat is not None and lon is not None:
        if not P.inside(lat, lon):
            raise ToolError(OUTSIDE.format(what=f"{lat:.4f}, {lon:.4f}"))
        d = P.describe(lat, lon)
        return {"name": d["name"], "lat": lat, "lon": lon, "id": P.fc_id(lat, lon), "kind": d["kind"]}
    if not place:
        return None
    if norm(place) in ME:
        p = my_location(ctx)  # asks the page to share it when it isn't (LocationNotShared)
        if not P.inside(p["lat"], p["lon"]):
            raise ToolError(OUTSIDE.format(what="your location"))
        return {"name": "your location", "lat": p["lat"], "lon": p["lon"], "id": P.fc_id(p["lat"], p["lon"]),
                "kind": "point"}
    hits = P.search(place, 1)
    if hits:
        h = hits[0]
        return {"name": h["name"], "lat": h["lat"], "lon": h["lon"], "id": h["id"], "kind": h["kind"]}
    try:
        if ctx.places is None:  # no index of the city's places on this server
            raise ToolError(place)
        p = resolve_place(ctx, place)
    except ToolError:
        raise ToolError(OUTSIDE.format(what=repr(place)) + " (It isn't a place of Cyprus the forecast knows "
                        "either: try the town's or beach's own name.)") from None
    if not P.inside(p["lat"], p["lon"]):
        raise ToolError(OUTSIDE.format(what=p.get("name") or place))
    return {"name": p.get("name") or place, "lat": p["lat"], "lon": p["lon"], "id": P.fc_id(p["lat"], p["lon"]),
            "kind": "place"}


@lru_cache(maxsize=1)
def named_places() -> tuple[dict, ...]:
    """The island's towns, villages and landmarks inside the island's box, for naming extremes."""
    w, s, e, n = ISLAND
    seen, out = set(), []
    for p in (*gazetteer.LANDMARKS, *gazetteer.places()):
        if p["name"] in seen or not (w <= p["lon"] <= e and s <= p["lat"] <= n):
            continue
        seen.add(p["name"])
        out.append({"name": p["name"], "kind": p["kind"], "lat": p["lat"], "lon": p["lon"]})
    return tuple(out)


def compass(deg: float | None) -> str | None:
    if deg is None or (isinstance(deg, float) and math.isnan(deg)):
        return None
    return COMPASS[int(((deg % 360) + 22.5) // 45) % 8]


# -- numbers --------------------------------------------------------------------------------------


def speed_in(v: float, unit: str) -> float:
    if unit == "bft":
        return float(next((i for i, top in enumerate(BEAUFORT_MS) if v < top), 12))
    return v * SPEED[unit][0]


class Units:
    """How the field's numbers are given: the wind in the asked unit, the rest as the model has them."""

    def __init__(self, f: Field, speed_unit: str):
        self.f = f
        self.speed = f.unit == "m/s"
        self.su = speed_unit if self.speed else "ms"

    @property
    def unit(self) -> str:
        return SPEED[self.su][1] if self.speed else self.f.unit

    @property
    def words(self) -> str:
        return SPEED[self.su][2] if self.speed else self.f.words

    def num(self, v) -> float | None:
        if v is None:
            return None
        v = float(v)
        if math.isnan(v):
            return None
        if self.speed:
            v = speed_in(v, self.su)
            return round(v) if self.su == "bft" else round(v, 1)
        return round(v, self.f.digits) if self.f.digits else round(v)

    def say(self, v: float | None) -> str:
        """A number as a voice says it: whole for the wind and the temperature, one decimal for
        waves and rain under ten."""
        if v is None:
            return "unknown"
        if self.speed or self.f.unit in ("°C", "%", "µg/m³", "J/kg", "hPa"):
            return f"{round(v):,}"
        return f"{v:.1f}" if abs(v) < 10 else f"{round(v):,}"


def safe(x) -> float | None:
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) else x


# -- reading a field ------------------------------------------------------------------------------


class FieldRead:
    """One field of one model run, with the island's region and named places, at any moment."""

    def __init__(self, view: View, f: Field, start: int | None = None):
        self.view, self.f = view, f
        self.start = start  # rain added up from here
        lat, lon = view.domain.mesh
        w, s, e, n = ISLAND
        region = (lon >= w) & (lon <= e) & (lat >= s) & (lat <= n)
        _, land = lattice_ground_land(view.fields.static, view.domain)
        if land is not None and f.over == "land":
            region &= land
        if land is not None and f.over == "sea":
            region &= ~land
        self.region = region
        self.lat, self.lon = lat, lon
        self.places = named_places()
        self._ranked: dict[int, list[tuple[dict, float]]] = {}

    def _total(self, t: int, values_at) -> np.ndarray:
        """Rain added up from `start` (or the run's first hour) to `t`: the later frame minus the earlier."""
        t0 = max(self.start if self.start is not None else self.view.first, self.view.first)
        return values_at(t) - values_at(min(t0, t)) if t > t0 else values_at(t) * 0.0

    def grid(self, t: int) -> np.ndarray:
        if self.f.id == "rain_total":
            return self._total(t, self.view.grid)
        return self.view.grid(t)

    def at(self, t: int, lats, lons) -> dict[str, np.ndarray]:
        if self.f.id == "rain_total":
            return {"value": self._total(t, lambda tt: self.view.at(tt, lats, lons)["value"])}
        return self.view.at(t, lats, lons)

    def stats(self, t: int) -> dict:
        """The range over the region: the lattice's points and the named places together, since a
        5 km lattice misses the peaks the map's per pixel height correction shows (Mount Olympos
        is colder than any lattice point near it)."""
        g = self.grid(t)
        vals = np.where(self.region, g, np.nan)
        if np.isnan(vals).all():
            return {}
        hi = np.unravel_index(np.nanargmax(vals), vals.shape)
        lo = np.unravel_index(np.nanargmin(vals), vals.shape)
        out = {"max": float(vals[hi]), "min": float(vals[lo]), "mean": float(np.nanmean(vals)),
               "max_at": (float(self.lat[hi]), float(self.lon[hi])), "min_at": (float(self.lat[lo]), float(self.lon[lo]))}
        ranked = self.ranked(t)
        if ranked and self.f.over != "sea":
            (lo_p, lo_v), (hi_p, hi_v) = ranked[0], ranked[-1]
            if lo_v < out["min"]:
                out["min"], out["min_at"] = lo_v, (lo_p["lat"], lo_p["lon"])
            if hi_v > out["max"]:
                out["max"], out["max_at"] = hi_v, (hi_p["lat"], hi_p["lon"])
        return out

    def ranked(self, t: int) -> list[tuple[dict, float]]:
        """The named places by their value at `t`, lowest first (places with no value left out)."""
        if t in self._ranked:
            return self._ranked[t]
        ps = self.places
        out: list[tuple[dict, float]] = []
        if ps:
            values = self.at(t, [p["lat"] for p in ps], [p["lon"] for p in ps])["value"]
            out = sorted(((p, float(v)) for p, v in zip(ps, values) if not math.isnan(float(v))), key=lambda pv: pv[1])
        self._ranked[t] = out
        return out


@lru_cache(maxsize=4096)
def _where(lat: float, lon: float) -> str:
    return P.describe(lat, lon)["name"]


def at_name(name: str) -> str:
    """'at Lady's Mile', 'off Cape Greco', 'over Limassol': a place as a sentence goes on."""
    first = name.split(" ")[0]
    if first in ("Off", "Over", "Near", "At"):
        return f"{first.lower()} {name[len(first) + 1:]}"
    return f"at {name}"


def where_name(lat: float, lon: float) -> str:
    """What to call a lattice point: "Troodos", "Over Limassol", "Off Cape Greco"."""
    return _where(round(lat, 4), round(lon, 4))


def run_words(view: View, now: datetime) -> dict:
    age = (epoch(now) - epoch(datetime.fromisoformat(view.init.replace("Z", "+00:00")))) / HOUR
    return {"id": view.ds.id, "name": view.ds.short, "label": view.ds.label, "run": utc_label(view.init),
            "run_age_h": round(age), "first": label(view.first), "last": label(view.last),
            "status": view.status(), "note": view.note()}


def pick_view(fields, f: Field, model: str | None, t: int) -> tuple[View, dict | None]:
    """The run to read `f` from at `t`: the model asked for, else the preferred one that covers
    `t` (the waves: EWAM to 78 hours, then MFWAM). Returns it and, when no model asked for
    covers `t`, what to say about it."""
    try:
        if model:
            v = open_view(fields, f.var, model)
            if v.covers(t):
                return v, None
            reach = [x.ds.short for x in views_for(fields, f.var) if x.covers(t) and x.ds.id != v.ds.id]
            return v, {"asked": label(t), "model_ends": label(v.last), "model": v.ds.short,
                       "models_that_reach_it": reach}
        views = views_for(fields, f.var)
    except NotReady:
        raise ToolError(f"the {DATASETS[model].short if model in DATASETS else 'forecast'} run is still being read "
                        "from the open data bucket; say so, and that it takes a minute or two") from None
    except Unknown as e:
        raise ToolError(f"{e}; choose another model or leave model out") from None
    if not views:
        raise ToolError(f"no model's run with {f.label.lower()} is kept yet (it is being read); say so plainly")
    for v in views:
        if v.covers(t):
            return v, None
    longest = max(views, key=lambda v: v.last)
    return longest, {"asked": label(t), "model_ends": label(longest.last), "model": longest.ds.short,
                     "models_that_reach_it": []}


# -- forecast_map ----------------------------------------------------------------------------------

FIELD_HELP = ("The field: wind, gusts, wind_100m, temperature, feels_like, rain (the rate), rain_total "
              "(added up over the range, or from now to the moment), cloud, cloud_low, cloud_mid, cloud_high, "
              "waves, swell, wind_waves, sea_temperature, pm2_5, pm10, dust, uv, cape (storm energy), or "
              "pressure (isobars over the wind). Something no model has (snow, fog, lightning, humidity...) "
              "shows the nearest field and says so.")
MODEL_ENUM = sorted(MODELS)


@tool("forecast_map",
      "Show the weather forecast over Cyprus and its sea as a map in the Weather workspace: one field "
      "from one model at a moment, or played over a range on the city clock, with overlays. It opens "
      "the workspace on that field, model and overlays and moves the clock there itself: don't also "
      "call show_on_map or set_city_time for it. Returns what to say without guessing: the value "
      "range over the island (land for temperatures, sea for waves), where the highest and lowest "
      "are with the named places there, the value at the place asked about, how it changes over the "
      "range, the model with its grid and run, and `beyond` when the moment is past what that model "
      "covers (it then shows the model's last hour). The layer_ref marks the extremes and the place; "
      "the data_ref has one row per model step for a chart over time: time, and a column per field "
      "(dust, pm10...: at the place asked, else the island's highest) with <field>_highest, "
      "<field>_lowest and <field>_mean (data_columns says which is which); places_data_ref has the warmest and coolest (or windiest and calmest) named "
      "places, linked to the map by id, for a ranking.",
      obj({"field": {"type": "string", "description": FIELD_HELP},
           "at": {"type": "string", "description": "The moment, local time (2026-12-05T15:00). Left out: now, or "
                                                   "the range's start."},
           "from": {"type": "string", "description": "Start of a range to play on the clock, local time."},
           "to": {"type": "string", "description": "End of the range, local time."},
           "play": {"type": "boolean", "description": "Play the range (default true with a range)."},
           "model": {"type": "string", "enum": MODEL_ENUM,
                     "description": "Leave out for the field's usual model (ECMWF 9 km for the weather, EWAM then "
                                    "MFWAM for waves, CAMS for the air). Name one only when asked, or "
                                    "dom_wrf (Cyprus Met WRF 2.5 km) for detail over the island's land."},
           "overlays": {"type": "array", "uniqueItems": True, "maxItems": 4,
                        "items": {"type": "string", "enum": list(OVERLAYS)},
                        "description": "Overlays to turn on: " + "; ".join(f"{k}, {v}" for k, v in OVERLAYS.items())
                                       + ". Left out: what fits the field (streamlines over wind, wave_ticks "
                                         "over waves, isobars for pressure)."},
           "place": {"type": "string", "description": "A place of Cyprus the question is about (a town, beach, "
                                                      "peak, cape, harbour, or 'my location'): its value is "
                                                      "read and it is marked."},
           "lat": {"type": "number"}, "lon": {"type": "number"},
           "chart": {"type": "array", "uniqueItems": True, "maxItems": 2, "items": {"type": "string"},
                     "description": "Other fields whose series over the range go into data_ref beside this "
                                    "one (dust with pm10; cape with rain)."},
           "wind_unit": {"type": "string", "enum": list(SPEED),
                         "description": "The wind's unit (default m/s; knots when the person uses knots). "
                                        "The map's legend follows."},
           "show": {"type": "boolean", "description": "Open it on the map (default true)."}},
          ["field"]))
def h_forecast_map(ctx: ToolContext, a: dict) -> dict:
    fields = fields_of(ctx)
    now = now_of(ctx)
    f, instead = field_of(a["field"])
    model = MODELS[a["model"]][0] if a.get("model") else None
    if model and f.var not in DATASETS[model].recipes:
        from chatbot.fields.datasets import models_for

        have = [DATASETS[m].short for m in models_for(f.var) if m in DATASETS]
        raise ToolError(f"{DATASETS[model].short} has no {f.label.lower()}; it comes from {', '.join(have)}. "
                        "Leave model out, or name one of those")
    su = a.get("wind_unit") or "ms"
    units = Units(f, su)
    t_now = epoch(now)
    reach = clock_reach(now)

    # The moment and the range.
    rng = None
    if a.get("to") and not a.get("from"):
        raise ToolError("a range needs from (and to)")
    if a.get("from"):
        start = moment_of(a["from"], "from")
        end = moment_of(a["to"], "to") if a.get("to") else start + DAY
        if end <= start:
            raise ToolError("the range is empty: from must be before to")
        if end - start > 7 * DAY:
            raise ToolError("a range plays at most 7 days; shorten it")
        rng = [start, end]
    at = moment_of(a["at"], "at") if a.get("at") else (rng[0] if rng else t_now)
    if rng and not (rng[0] <= at <= rng[1]):
        raise ToolError("at must fall inside the range")

    view, beyond = pick_view(fields, f, model, at)
    if at < view.first:
        raise ToolError(f"{label(at)} is before the {view.ds.short} run's first hour ({label(view.first)}): "
                        "the forecast map shows from then on. For what happened, use measured_stations or "
                        "set_city_time")
    notes: list[str] = []
    shown_at = at
    if beyond:
        shown_at = view.last
    if shown_at > reach:
        notes.append(f"The clock reaches to {label(reach)}; the map shows that hour.")
        shown_at = reach
        beyond = beyond or {"asked": label(at), "model_ends": label(view.last), "model": view.ds.short,
                            "clock_ends": label(reach), "models_that_reach_it": []}
    if rng:
        last = min(view.last, reach)
        if rng[1] > last:
            notes.append(f"{view.ds.short} runs to {label(view.last)}; the range ends there.")
            rng[1] = last
        rng[0] = max(rng[0], view.first)
        if rng[1] <= rng[0]:
            rng = None
        else:
            shown_at = min(max(shown_at, rng[0]), rng[1])
    read = FieldRead(view, f, start=(rng[0] if rng else min(t_now, shown_at)) if f.id == "rain_total" else None)
    if f.id == "rain_total" and not rng and shown_at <= max(t_now, view.first):
        raise ToolError("rain added up needs a range, or a moment after now (it adds up from now)")

    place = find_place(ctx, a.get("place"), a.get("lat"), a.get("lon"))
    # Rain added up over a range is read at its end: the whole range's rain (the clock still
    # starts the range at its beginning, and the map adds it up as it plays).
    value_at = rng[1] if (f.id == "rain_total" and rng) else shown_at
    st = read.stats(value_at)
    if not st:
        raise ToolError(f"{view.ds.short} has no {f.label.lower()} over Cyprus at {label(value_at)}")
    res: dict = {"field": f.id, "label": f.label, "unit": units.unit, "model": run_words(view, now),
                 "moment": label(shown_at), "moment_local": local_iso(shown_at)}
    if value_at != shown_at:
        res["values_are"] = f"rain added up from {label(rng[0])} to {label(rng[1])}"
    if instead:
        res["instead"] = {k: v for k, v in instead.items() if k != "overlays"}
    if beyond:
        res["beyond"] = beyond
    region = {"land": "the island (land only)", "sea": "the sea around the island",
              "all": "the island and the sea around it"}[f.over]
    res["over_cyprus"] = {"over": region, "lowest": units.num(st["min"]), "highest": units.num(st["max"]),
                          "mean": units.num(st["mean"]), "highest_at": where_name(*st["max_at"]),
                          "lowest_at": where_name(*st["min_at"])}
    ranked = read.ranked(value_at)
    off = "off " if f.over == "sea" else ""
    top = [{"name": p["name"], "value": units.num(v), "id": P.fc_id(p["lat"], p["lon"])} for p, v in ranked[::-1][:3]]
    bottom = [{"name": p["name"], "value": units.num(v), "id": P.fc_id(p["lat"], p["lon"])} for p, v in ranked[:3]]
    if ranked:
        res["named_places"] = {"highest": top, "lowest": bottom,
                               "note": f"read at {len(ranked)} named place{'' if len(ranked) == 1 else 's'}"
                                       + (" (the sea off them)" if off else "")}
    focus = None
    if place:
        v = read.at(value_at, [place["lat"]], [place["lon"]])
        value = safe(v["value"][0])
        focus = {"name": place["name"], "id": place["id"], "value": units.num(value)}
        if "from_deg" in v and value is not None:
            focus["from"] = compass(safe(v["from_deg"][0]))
            focus["from_deg"] = round(safe(v["from_deg"][0]) or 0)
        if value is None:
            focus["note"] = (f"{view.ds.short} has no {f.label.lower()} at {place['name']}"
                             + (": it is modelled over the sea only" if f.over == "sea" else ""))
        res["at_place"] = focus

    # Over time: the range, or the day around the moment.
    lo_t, hi_t = (rng[0], rng[1]) if rng else (max(view.first, shown_at - 12 * HOUR), min(view.last, shown_at + 24 * HOUR))
    times = view.times(lo_t, hi_t)
    rows = series_rows(read, f, units, times, place)
    extra = []
    series_sources = sources_for(view)
    for other in a.get("chart") or []:
        of, _ = field_of(other)
        if of.id == f.id:
            continue
        try:
            ov, _ = pick_view(fields, of, None, shown_at)
        except ToolError:
            continue
        oread = FieldRead(ov, of, start=lo_t if of.id == "rain_total" else None)
        rows += series_rows(oread, of, Units(of, su), ov.times(lo_t, hi_t), place)
        extra.append({"field": of.id, "model": ov.ds.short, "unit": Units(of, su).unit})
        series_sources += [s for s in sources_for(ov) if s not in series_sources]
    own = [r for r in rows if r["field"] == f.id]
    if own:
        peak = max(own, key=lambda r: r["highest"] if r["highest"] is not None else -math.inf)
        low = min(own, key=lambda r: r["lowest"] if r["lowest"] is not None else math.inf)
        over: dict = {"from": label(times[0]), "to": label(times[-1]), "steps": len(own),
                      "highest": {"value": peak["highest"], "when": peak["label"], "where": peak["highest_at"]},
                      "lowest": {"value": low["lowest"], "when": low["label"], "where": low["lowest_at"]}}
        if place:
            here = [r for r in own if r.get("at_place") is not None]
            if here:
                mx = max(here, key=lambda r: r["at_place"])
                mn = min(here, key=lambda r: r["at_place"])
                over["at_place"] = {"highest": mx["at_place"], "when_highest": mx["label"],
                                    "lowest": mn["at_place"], "when_lowest": mn["label"],
                                    "first": here[0]["at_place"], "last": here[-1]["at_place"]}
        res["over_range" if rng else "around_the_moment"] = over
    if extra:
        res["chart_fields"] = extra
    where = f"at {place['name']}" if place else "the highest over Cyprus"
    res["data_columns"] = {
        **{k: f"{FIELD_BY_ID[k].label}, {where} ({u})" for k, u in [(f.id, units.unit), *((e["field"], e["unit"]) for e in extra)]},
        "<field>_highest, <field>_lowest, <field>_mean": "over Cyprus; <field>_highest_at names where",
        "time": "local time, one row per model step"}
    refs = {k: REFERENCE[k] for k in [f.id, *(e["field"] for e in extra)] if k in REFERENCE}
    if refs:
        res["reference_lines"] = refs
        # When each charted series first passes its line, at the place (or anywhere on the island).
        crossing = {}
        for k, ref in refs.items():
            series = [r for r in rows if r["field"] == k]
            key = "at_place" if place else "highest"
            above = [r for r in series if r.get(key) is not None and r[key] > ref["value"]]
            best = max((r for r in series if r.get(key) is not None), key=lambda r: r[key], default=None)
            crossing[k] = {"where": place["name"] if place else "anywhere over Cyprus",
                           "first_above": above[0]["label"] if above else None,
                           "highest": best[key] if best else None, "highest_when": best["label"] if best else None}
        res["reference_crossing"] = crossing

    # The view the page opens.
    overlays = list(dict.fromkeys(a["overlays"] if a.get("overlays") is not None
                                  else [*f.overlays, *((instead or {}).get("overlays") or [])]))
    if f.id == "pressure" and "isobars" not in overlays:
        overlays.insert(0, "isobars")
    res["overlays"] = overlays
    # Barbs and falling snow keep the page's own rule (reduced motion; while the run snows) unless named.
    choices = {k: (k in overlays) for k in OVERLAYS if k not in ("barbs", "snowfall") or k in overlays}
    link = f"wx-{f.layer}.{f.option}~{view.ds.id}" + "".join(f"+{k}" for k in sorted(overlays))
    meta = {"field": f.id, "layer": f.layer, "option": f.option, "variable": f.var, "group": f.group,
            "model": view.ds.id, "model_label": view.ds.short, "run": view.init, "overlays": choices,
            "preferred_model": preferred_model(fields, f.var),
            "link": link, "at": local_iso(shown_at), "unit": units.unit,
            "speed_unit": su if a.get("wind_unit") and units.speed else None,
            "range": ({"from": local_iso(rng[0]), "to": local_iso(rng[1])} if rng else None),
            "playing": bool(rng and a.get("play", True)),
            "focus": ({"name": place["name"], "id": place["id"], "lon": place["lon"], "lat": place["lat"]}
                      if place else None),
            "radar": f.id == "cape",
            "values": {"min": units.num(st["min"]), "max": units.num(st["max"])}}
    feats = marker_features(f, units, st, ranked, place, focus)
    title = f"{f.label} from {view.ds.short}, {label(shown_at)}" + (f" to {label(rng[1])}" if rng else "")
    ref = ctx.store.add_layer("forecast", feats, geometry="point", title=title, legend={},
                              value_fields=["value"], sources=sources_for(view))
    ctx.store.layers[ref]["meta"]["forecast"] = meta
    res["layer_ref"] = ref
    res["data_ref"] = ctx.store.add_dataset(
        "forecast_series", wide_rows(rows, place), title=f"{f.label} over Cyprus from {view.ds.short}",
        sources=series_sources,
        link={"key": "id"} if place else None)
    prow = places_rows(ranked, units, f)
    if prow:
        res["places_data_ref"] = ctx.store.add_dataset(
            "forecast_places", prow, title=f"{f.label} at named places, {label(shown_at)}",
            link={"key": "id"}, sources=sources_for(view))
    res["notes"] = notes + field_notes(f, view)
    show = a.get("show", True)
    if show:
        for old, layer in list(ctx.store.layers.items()):
            if old != ref and layer.get("meta", {}).get("forecast") and layer["meta"].get("shown"):
                ctx.emit({"type": "ui", "action": "clear", "ref": old})
                layer["meta"]["shown"] = False
        ctx.store.layers[ref]["meta"]["shown"] = True
        emit_show(ctx, ref, title, len(feats), sources_for(view))
        emit_clock(ctx, shown_at, rng, bool(a.get("play", True)), now, view)
        res["shown"] = (f"the Weather workspace is open on {f.label.lower()} from {view.ds.short}"
                        + (f" with {', '.join(overlays)}" if overlays else "")
                        + (f"; the clock plays {label(rng[0])} to {label(rng[1])}" if rng and a.get("play", True)
                           else f"; the clock is at {label(shown_at)}"))
    res["spoken"] = spoken_map(f, units, view, st, focus, top, bottom, value_at, now, beyond, instead,
                               between=(rng[0], rng[1]) if value_at != shown_at else None)
    res["_summary"] = (f"{f.label.lower()} {units.num(st['min'])} to {units.num(st['max'])} {units.unit}, "
                       f"{view.ds.short}")
    return res


def wide_rows(series: list[dict], place: dict | None) -> list[dict]:
    """One row per moment with a column per field, the way a chart wants them: <field> (at the
    place asked, else the island's highest), <field>_highest, _lowest, _mean and _highest_at."""
    by: dict[str, dict] = {}
    for r in series:
        row = by.setdefault(r["time"], {"time": r["time"], "label": r["label"], **({"id": place["id"]} if place else {})})
        k = r["field"]
        row[k] = r["at_place"] if place else r["highest"]
        row[f"{k}_highest"], row[f"{k}_lowest"], row[f"{k}_mean"] = r["highest"], r["lowest"], r["mean"]
        row[f"{k}_highest_at"] = r["highest_at"]
    return [by[t] for t in sorted(by)]


def series_rows(read: FieldRead, f: Field, units: Units, times: list[int], place: dict | None) -> list[dict]:
    rows = []
    for t in times:
        st = read.stats(t)
        if not st:
            continue
        row = {"time": local_iso(t), "label": label(t), "field": f.id, "unit": units.unit,
               "highest": units.num(st["max"]), "lowest": units.num(st["min"]), "mean": units.num(st["mean"]),
               "highest_at": where_name(*st["max_at"]), "lowest_at": where_name(*st["min_at"])}
        if place:
            row["id"] = place["id"]
            row["at_place"] = units.num(safe(read.at(t, [place["lat"]], [place["lon"]])["value"][0]))
        rows.append(row)
    return rows


def places_rows(ranked: list[tuple[dict, float]], units: Units, f: Field) -> list[dict]:
    """The five highest and five lowest named places, highest first."""
    if not ranked:
        return []
    pick = ranked[::-1][:5] + [pv for pv in ranked[:5] if pv not in ranked[::-1][:5]][::-1]
    return [{"id": P.fc_id(p["lat"], p["lon"]), "name": p["name"], "kind": p["kind"], "field": f.id,
             "value": units.num(v), "unit": units.unit, "lat": p["lat"], "lon": p["lon"]} for p, v in pick]


def marker_features(f: Field, units: Units, st: dict, ranked, place: dict | None, focus: dict | None) -> list[dict]:
    """Points the renderer marks: the named places at the top and bottom, and the place asked about."""
    feats = []

    def add(p: dict, v: float | None, role: str, text: str):
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
                      "properties": {"id": P.fc_id(p["lat"], p["lon"]), "name": p["name"], "role": role,
                                     "value": units.num(v), "label": text, "state": "forecast"}})

    def text(name: str, v: float | None) -> str:
        n = units.num(v)
        return f"{name} {n:g} {units.unit}".strip() if n is not None else name

    if ranked:
        hi_p, hi_v = ranked[-1]
        lo_p, lo_v = ranked[0]
        add(hi_p, hi_v, "highest", text(hi_p["name"], hi_v))
        if lo_p["name"] != hi_p["name"]:
            add(lo_p, lo_v, "lowest", text(lo_p["name"], lo_v))
    if place and focus:
        feats = [x for x in feats if x["properties"]["name"] != place["name"]]
        v = focus.get("value")  # already in the answer's unit
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [place["lon"], place["lat"]]},
                      "properties": {"id": place["id"], "name": place["name"], "role": "place", "value": v,
                                     "label": f"{place['name']} {v:g} {units.unit}".strip() if v is not None
                                     else place["name"], "state": "forecast"}})
    return feats


def preferred_model(fields, var: str) -> str | None:
    """The model the workspace shows a variable from when the reader chose none."""
    from chatbot.fields.datasets import models_for

    return next((m for m in models_for(var) if m in fields.by_id), None)


def field_notes(f: Field, view: View) -> list[str]:
    out = ["Drawn smooth between the model's points; a forecast, not a measurement."]
    if f.var in ("temp2m", "feels2m") and not view.ds.heights:
        out.append(f"{view.ds.short} publishes no ground height, so its temperatures are its own at its "
                   "ground, not adjusted for the height of the real ground.")
    elif f.var in ("temp2m", "feels2m"):
        out.append("Temperatures are adjusted for the height of the ground (6.5 °C for every 1,000 m); on calm, "
                   "clear nights cold air settles in valleys and can be colder than shown.")
    if f.over == "sea":
        out.append("Waves are modelled offshore; bays and harbours are calmer.")
    if f.id == "cape":
        out.append("CAPE is the energy storms could grow from; they also need something to set them off.")
    if f.id == "pressure":
        out.append("Pressure is drawn as isobars every 2 hPa, with H and L for highs and lows.")
    if view.status() == "stale":
        out.append(f"{view.ds.short} is stale: no newer run has come.")
    return out


def sources_for(view: View) -> list[str]:
    from chatbot.sources import BY_ID

    own = f"model_{view.ds.id}"
    return [s for s in dict.fromkeys((view.ds.source_id, own, "cyprus_places")) if s in BY_ID]


def emit_show(ctx: ToolContext, ref: str, title: str, count: int, sources: list[str]) -> None:
    from chatbot import sources as data_sources

    ctx.emit({"type": "ui", "action": "show_layer", "layer": {
        "ref": ref, "url": f"/api/layers/{ctx.conversation_id}/{ref}", "style": "points", "value_field": None,
        "title": title, "fit": False, "labels": True, "legend": {}, "count": count, "timeseries": False,
        "sources": data_sources.known(sources)}})


def emit_clock(ctx: ToolContext, at: int, rng: list[int] | None, play: bool, now: datetime, view: View) -> None:
    """The existing `clock` command: the moment, or a range to play (an hour a step while the model
    is hourly, three after)."""
    if rng:
        hourly = (rng[1] - rng[0]) <= 4 * DAY
        ctx.emit({"type": "ui", "action": "clock", "live": False, "at": local_iso(at),
                  "range": {"from": local_iso(rng[0]), "to": local_iso(rng[1]), "step_min": 60 if hourly else 180,
                            "label": f"{label(rng[0])} to {label(rng[1])}"},
                  "play": play, "speed": 1, "compare": None, "compare_offset_min": None})
        return
    if abs(at - epoch(now)) < 30 * 60:
        ctx.emit({"type": "ui", "action": "clock", "live": True, "compare": None, "range": None})
        return
    ctx.emit({"type": "ui", "action": "clock", "live": False, "at": local_iso(at), "range": None, "play": False,
              "speed": 1, "compare": None, "compare_offset_min": None})


def spoken_map(f: Field, units: Units, view: View, st: dict, focus: dict | None, top: list, bottom: list,
               t: int, now: datetime, beyond: dict | None, instead: dict | None,
               between: tuple[int, int] | None = None) -> str:
    """A short answer for the ear: who says it, the one or two numbers that matter, when."""
    who = view.ds.short.split(" ")[0]
    when = spoken_when(t, now) if between is None else         f"between {spoken_when(between[0], now)} and {spoken_when(between[1], now)}"
    words = f" {units.words}" if units.words else ""
    lead = ""
    if instead:
        lead = f"There's no forecast map of {instead['asked']}, so here is {f.label.lower()} instead. "
    if beyond and not beyond.get("models_that_reach_it"):
        lead += f"{who}'s forecast ends {spoken_when(view.last, now)}, so this is its last hour. "
    elif beyond:
        lead += f"{who}'s run doesn't reach that far; {beyond['models_that_reach_it'][0]} does. "
    if focus and focus.get("value") is not None:
        line = f"{who} has {f.label.lower()} of about {units.say(focus['value'])}{words} {at_name(focus['name'])} {when}"
        if top and top[0]["name"] != focus["name"] and f.over != "sea":
            line += f", and up to {units.say(top[0]['value'])} {at_name(top[0]['name'])}"
        return lead + line + "."
    if f.over == "land" and top and bottom:
        return (lead + f"{when[0].upper()}{when[1:]}, {who} has it coolest {at_name(bottom[0]['name'])}, about "
                f"{units.say(bottom[0]['value'])}{words}, and warmest {at_name(top[0]['name'])}, about {units.say(top[0]['value'])}.")
    where = at_name(where_name(*st["max_at"]))
    return (lead + f"{who} has {f.label.lower()} from about {units.say(units.num(st['min']))} to "
            f"{units.say(units.num(st['max']))}{words} over Cyprus {when}, highest {where}.")


# -- forecast_at ------------------------------------------------------------------------------------


def _hour(c: dict) -> int:
    return c["ms"] // 1000


@tool("forecast_at",
      "The spot forecast at one place or point of Cyprus and its sea, from the spot table the "
      "inspector shows: hour by hour (then every third hour), wind and gusts with direction, "
      "temperature and how it feels, rain and its chance, cloud, the sea at coastal spots "
      "(waves, swell, period, water), dust and UV. Returns the hours asked compactly, the days in "
      "brief (the windiest hours, highs and lows, rain added up, the biggest waves), how far the "
      "four models (ECMWF 9 km, ICON-EU 6 km, ARPEGE 10 km, GFS 13 km) disagree day by day, the "
      "nearest station and the notes that keep it honest. It opens the spot's table itself (wide "
      "for one place). The data_ref has one row per hour (id, time, wind_ms, gust_ms, "
      "wind_from_deg, temp_c, feels_c, dew_c, rain_mm, rain_chance_pct, cloud_pct, wave_m, "
      "wave_period_s, swell_m, dust, pm10, uv) for a meteogram on the time line; models_data_ref "
      "one row per hour and model (model, wind_ms, gust_ms, temp_c, rain_mm) to compare them.",
      obj({"place": {"type": "string", "description": "A place of Cyprus by name (Lady's Mile, Troodos, Paphos, "
                                                      "Cape Greco, Mount Olympos...), or 'my location'."},
           "lat": {"type": "number"}, "lon": {"type": "number"},
           "from": {"type": "string", "description": "Start of the hours asked, local time (default now)."},
           "hours": {"type": "integer", "minimum": 1, "maximum": 168,
                     "description": "How many hours from `from` (default 24; up to a week)."},
           "at": {"type": "string", "description": "The moment the question is about, local time: its column is "
                                                   "returned on its own (at_moment)."},
           "model": {"type": "string", "enum": ["ecmwf", "icon", "arpege", "gfs"],
                     "description": "The table's model (default ECMWF 9 km)."},
           "models": {"type": "array", "uniqueItems": True, "minItems": 1, "maxItems": 4,
                      "items": {"type": "string", "enum": ["ecmwf", "icon", "arpege", "gfs"]},
                      "description": "Models to compare (default all four)."},
           "wind_unit": {"type": "string", "enum": list(SPEED)},
           "wide": {"type": "boolean", "description": "Open the table wide across the page (default true)."},
           "sport": {"type": "boolean", "description": "Kite, windsurf and sailing questions: the kite size and "
                                                       "sea breeze per day (the kite beaches have them anyway)."},
           "rider_kg": {"type": "number", "minimum": 30, "maximum": 150,
                        "description": "The rider's weight for the kite size, if they said it (default 75 kg)."},
           "open": {"type": "boolean", "description": "Open the spot in the inspector (default true)."}}))
def h_forecast_at(ctx: ToolContext, a: dict) -> dict:
    from chatbot.spotcast import SpotError
    from chatbot.spotcast.table import MODELS as SPOT_MODELS

    now = now_of(ctx)
    place = find_place(ctx, a.get("place"), a.get("lat"), a.get("lon"))
    if place is None:
        raise ToolError("give a place or lat and lon")
    main = MODELS[a.get("model") or "ecmwf"][1]
    compare = [MODELS[m][1] for m in (a.get("models") or ["ecmwf", "icon", "arpege", "gfs"])]
    if main not in compare:
        compare.insert(0, main)
    su = a.get("wind_unit") or "ms"
    sc = spot_of(ctx)
    try:
        fc = sc.forecast(place["lat"], place["lon"], main, 1, sport_rows=True if a.get("sport") else None)
    except SpotError as e:
        raise ToolError(f"{e} Say so plainly.") from None
    if fc.get("empty"):
        raise ToolError(f"{SPOT_MODELS[main]['label']} has no forecast at {place['name']} just now; try another model")
    start = moment_of(a["from"], "from") if a.get("from") else epoch(now)
    end = start + (a.get("hours") or 24) * HOUR
    cols = fc["columns"]
    keep = [i for i, c in enumerate(cols) if start - (c["span_h"] - 1) * HOUR <= _hour(c) <= end]
    if not keep:
        raise ToolError(f"{SPOT_MODELS[main]['label']}'s table at {place['name']} runs from {cols[0]['t']} to "
                        f"{cols[-1]['t']}; ask inside that")
    r = fc["rows"]
    wind = Units(FIELD_BY_ID["wind"], su)
    spot_id = fc["id"]
    rows = []
    for i in keep:
        c = cols[i]
        rows.append({"id": spot_id, "time": c["t"], "label": label(_hour(c)), "span_h": c["span_h"],
                     "night": c["night"], "model": SPOT_MODELS[main]["label"],
                     "wind_ms": r["wind"][i], "gust_ms": r["gust"][i], "wind_from_deg": r["wind_dir"][i],
                     "temp_c": r["temp"][i], "feels_c": r["feels"][i], "dew_c": r["dew"][i],
                     "rain_mm": r["rain"][i], "rain_chance_pct": r["rain_chance"][i], "cloud_pct": r["cloud"][i],
                     "wave_m": r["wave_h"][i], "wave_period_s": r["wave_t"][i], "swell_m": r["swell_h"][i],
                     "dust": r["dust"][i], "pm10": r["pm10"][i], "uv": r["uv"][i]})
    # Snow by the one rule (chatbot/snow/rule.py), from the spot's own temperature and dew point.
    for x in rows:
        x["snow_cm"] = snow_of_row(x, fc.get("height_m"))
    coastal = any(x["wave_m"] is not None for x in rows)
    hours = [compact_hour(x, wind, coastal) for x in thin(rows, 24)]
    res: dict = {
        "spot": {"id": spot_id, "name": fc["name"], "kind": fc.get("kind"), "height_m": fc.get("height_m"),
                 "at_sea": fc.get("at_sea"), "coastal": coastal},
        "model": {"id": main, "label": SPOT_MODELS[main]["label"], "name": SPOT_MODELS[main]["name"],
                  "read_from_open_meteo": fc.get("fetched_at"), "ends": fc["model"].get("ends"),
                  "steps": SPOT_MODELS[main]["steps"], "map_run": map_run(ctx, main, now)},
        "wind_unit": wind.unit, "from": label(start), "to": label(min(end, _hour(cols[keep[-1]]))),
        "hours": hours,
    }
    if len(rows) > len(hours):
        res["hours_note"] = f"{len(hours)} of {len(rows)} steps listed; the data_ref has every one"
    # The table's model is the weather's; its sea and air rows come from services of their own.
    if coastal and fc.get("sea"):
        res["sea_rows_from"] = (f"Open-Meteo's marine forecast at the sea cell {fc['sea']['km']:g} km out (Météo-France "
                                f"MFWAM and the wave models it blends), not {SPOT_MODELS[main]['label']}")
    if any(x.get("dust") is not None or x.get("uv") is not None for x in rows):
        res["air_rows_from"] = "CAMS (Copernicus) through Open-Meteo's air quality forecast"
    focus_row = rows[0]
    if a.get("at"):
        t = moment_of(a["at"], "at")
        focus_row = min(rows, key=lambda x: abs(row_t(x) - t))
        res["at_moment"] = compact_hour(focus_row, wind, coastal)
    # How far the models disagree, from the same cached answer (no further request).
    spread = model_spread(sc, place, fc, compare, start, end)
    res["days"] = days_summary(rows, wind, coastal, spread)
    res["models"] = spread.get("summary")
    # Each day's agreement by the table's own rule, the kite and the sea breeze, the tide.
    from chatbot.spotcast.chat import second_wave, spoken_extra

    extra = second_wave(fc, rows, sport_asked=bool(a.get("sport")), rider_kg=float(a.get("rider_kg") or 75),
                        unit=su, now=now)
    for item, date in zip(res["days"], dict.fromkeys(x["time"][:10] for x in rows)):
        item.update(extra["days"].get(date, {}))
    res.update({k: extra[k] for k in ("sport", "tide") if extra.get(k)})
    st = fc.get("station")
    if st:
        res["nearest_station"] = {"id": st["id"], "name": st["name"], "km": st["km"],
                                  "last_report_min_ago": st.get("age_min"), "stopped": st.get("stopped")}
    res["notes"] = fc.get("notes", []) + ["A forecast, not a measurement: forecast_vs_measured sets the nearest "
                                          "station's wind against it."]
    ctx_rows = spread.get("rows") or []
    feat = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [fc["lon"], fc["lat"]]},
            "properties": {"id": spot_id, "name": fc["name"], "label": fc["name"], "state": "forecast"}}
    src = ["open_meteo", "open_meteo_marine", "open_meteo_air", "cyprus_places", f"model_{SPOT_TO_FIELD[main]}"]
    res["layer_ref"] = ctx.store.add_layer("forecast_spot", [feat], geometry="point", title=f"Forecast for {fc['name']}",
                                           sources=src)
    res["data_ref"] = ctx.store.add_dataset("forecast_spot", rows, title=f"{fc['name']}: {SPOT_MODELS[main]['label']}",
                                            link={"key": "id"}, sources=src)
    if ctx_rows:
        res["models_data_ref"] = ctx.store.add_dataset("forecast_models", ctx_rows,
                                                       title=f"{fc['name']}: the models compared",
                                                       link={"key": "id"}, sources=src)
    if a.get("open", True):
        wide = a.get("wide", True)
        ctx.emit({"type": "ui", "action": "inspect", "id": extra["view_id"] if wide else spot_id,
                  "at": [fc["lon"], fc["lat"]], "fly": False})
        res["opened"] = (f"the spot table for {fc['name']} is open{' wide' if wide else ''} in the inspector"
                         + (", with the kite and sea breeze rows" if wide and "~sport" in extra["view_id"] else "")
                         + (", the models compared" if wide and extra["compare"] else ""))
    focus_day = focus_row["time"][:10]
    res["spoken"] = spoken_spot(fc["name"], focus_row, SPOT_MODELS[main]["label"], wind, now, spread,
                                agree=extra["days"].get(focus_day, {}).get("models")) + spoken_extra(extra, focus_day)
    res["_summary"] = f"{fc['name']}: {len(rows)} steps, {SPOT_MODELS[main]['label']}"
    return res


def snow_of_row(x: dict, height_m: float | None) -> float | None:
    """Fresh snow in the step by the snow rule (the wet bulb at the spot at or below 1 °C where
    precipitation falls), the same rule as get_snow and the flakes; None without the readings."""
    from chatbot.snow import rule

    t, td, mm = x.get("temp_c"), x.get("dew_c"), x.get("rain_mm")
    if t is None or td is None or mm is None:
        return None
    span = max(1, x.get("span_h") or 1)
    wb = rule.wet_bulb(t, td, rule.pressure_hpa(height_m or 0))
    return round(rule.rate_cm_h(mm / span, rule.snows(wb, mm / span)) * span, 1)


def row_t(x: dict) -> int:
    """A spot row's moment (its wall time is Nicosia's)."""
    return epoch(datetime.fromisoformat(x["time"]).replace(tzinfo=TZ))


def thin(rows: list[dict], most: int) -> list[dict]:
    if len(rows) <= most:
        return rows
    step = math.ceil(len(rows) / most)
    return rows[::step]


def compact_hour(x: dict, wind: Units, coastal: bool) -> dict:
    out = {"t": x["label"], "wind": wind.num(x["wind_ms"]), "gust": wind.num(x["gust_ms"]),
           "from": compass(x["wind_from_deg"]), "temp": x["temp_c"], "feels": x["feels_c"], "rain_mm": x["rain_mm"],
           "rain_chance": x["rain_chance_pct"], "cloud": x["cloud_pct"]}
    if coastal:
        out.update(wave_m=x["wave_m"], wave_s=x["wave_period_s"], swell_m=x["swell_m"])
    if x.get("dust") is not None:
        out["dust"] = x["dust"]
    if x.get("snow_cm"):
        out["snow_cm"] = x["snow_cm"]
    return {k: v for k, v in out.items() if v is not None}


def map_run(ctx: ToolContext, spot_model: str, now: datetime) -> str | None:
    """The map's run of the same model (the point forecast doesn't say which run it is)."""
    f = getattr(ctx, "fields", None)
    if f is None:
        return None
    try:
        v = open_view(f, "wind10m", SPOT_TO_FIELD[spot_model])
    except (NotReady, Unknown):
        return None
    return utc_label(v.init)


def model_spread(sc, place: dict, fc: dict, compare: list[str], start: int, end: int) -> dict:
    """Wind, temperature and rain from each model, hour by hour, and how far apart they are, from
    the spot's own cached answer (one request holds all four models)."""
    from chatbot.spotcast.table import MODELS as SPOT_MODELS
    from chatbot.weather_forecast import SPOT_MODELS as ALL

    try:
        edge = bool(fc.get("at_sea") or fc.get("shore"))
        hourly = sc.weather.spot(place["lat"], place["lon"], ALL, 1, sea=edge, budget=sc.budget, cache_dir=sc.cache_dir)
    except Exception:  # noqa: BLE001 - the table stands without the comparison
        return {}
    t_ms = hourly.get("t_ms") or []
    rows, per_hour = [], []
    for k, ms in enumerate(t_ms):
        if not (start * 1000 <= ms <= end * 1000):
            continue
        got = {}
        for m in compare:
            cols = (hourly["models"].get(m) or {}).get("cols") or {}

            def col(name):
                v = (cols.get(name) or [None] * (k + 1))
                return v[k] if k < len(v) else None
            w, g, tc, rn = col("wind_speed_10m"), col("wind_gusts_10m"), col("temperature_2m"), col("precipitation")
            if w is None and tc is None:
                continue
            got[m] = (w, tc, rn)
            rows.append({"id": fc["id"], "time": wall(ms), "model": SPOT_MODELS[m]["label"],
                         "wind_ms": w, "gust_ms": g, "temp_c": tc, "rain_mm": rn})
        if len(got) >= 2:
            ws = [v[0] for v in got.values() if v[0] is not None]
            ts = [v[1] for v in got.values() if v[1] is not None]
            per_hour.append({"time": wall(ms), "wind": (max(ws) - min(ws)) if len(ws) >= 2 else None,
                             "temp": (max(ts) - min(ts)) if len(ts) >= 2 else None,
                             "models": len(got)})
    if not per_hour:
        return {"rows": rows}
    winds = [h["wind"] for h in per_hour if h["wind"] is not None]
    temps = [h["temp"] for h in per_hour if h["temp"] is not None]
    rain = {}
    for m in compare:
        vals = [r["rain_mm"] for r in rows if r["model"] == SPOT_MODELS[m]["label"] and r["rain_mm"] is not None]
        if vals:
            rain[SPOT_MODELS[m]["label"]] = round(sum(vals), 1)
    summary = {"compared": [SPOT_MODELS[m]["label"] for m in compare],
               "wind_spread_ms": {"mean": round(statistics.fmean(winds), 1), "most": round(max(winds), 1)} if winds else None,
               "temp_spread_c": {"mean": round(statistics.fmean(temps), 1), "most": round(max(temps), 1)} if temps else None,
               "rain_added_up_mm": rain or None}
    summary["say"] = agreement_words(summary)
    return {"rows": rows, "hours": per_hour, "summary": summary}


def agreement_words(s: dict) -> str:
    w = (s.get("wind_spread_ms") or {}).get("mean")
    t = (s.get("temp_spread_c") or {}).get("mean")
    parts = []
    if w is not None:
        parts.append("agree on the wind" if w < 1.5 else f"differ by about {w:.0f} m/s on the wind" if w >= 2
                     else f"differ by about {w:.1f} m/s on the wind")
    if t is not None:
        parts.append("agree on the temperature" if t < 1.5 else f"differ by about {t:.0f} °C on the temperature")
    return "The models " + " and ".join(parts) if parts else "Only one model has these hours"


def days_summary(rows: list[dict], wind: Units, coastal: bool, spread: dict) -> list[dict]:
    by: dict[str, list[dict]] = {}
    for x in rows:
        by.setdefault(x["time"][:10], []).append(x)
    hours_spread = {h["time"][:13]: h for h in spread.get("hours") or []}
    out = []
    for day, xs in by.items():
        d = datetime.fromisoformat(day)
        w = [x for x in xs if x["wind_ms"] is not None]
        item: dict = {"day": f"{d:%a} {d.day} {d:%b}", "steps": len(xs)}
        if w:
            top = max(w, key=lambda x: x["wind_ms"])
            item["wind_most"] = wind.num(top["wind_ms"])
            item["windiest_at"] = top["time"][11:16]
            gs = [x["gust_ms"] for x in xs if x["gust_ms"] is not None]
            if gs:
                item["gust_most"] = wind.num(max(gs))
            item["wind_from"] = compass(statistics.fmean(x["wind_from_deg"] for x in w if x["wind_from_deg"] is not None)) \
                if any(x["wind_from_deg"] is not None for x in w) else None
            item["wind_least"] = wind.num(min(x["wind_ms"] for x in w))
        temps = [x["temp_c"] for x in xs if x["temp_c"] is not None]
        if temps:
            item["temp_high"], item["temp_low"] = max(temps), min(temps)
        rain = [x["rain_mm"] for x in xs if x["rain_mm"] is not None]
        if rain:
            item["rain_mm"] = round(sum(rain), 1)
        if coastal:
            waves = [x["wave_m"] for x in xs if x["wave_m"] is not None]
            if waves:
                item["wave_most_m"] = max(waves)
        dust = [x["dust"] for x in xs if x["dust"] is not None]
        if dust:
            item["dust_most"] = max(dust)
        snow = [x.get("snow_cm") or 0 for x in xs]
        if any(snow):
            item["snow_cm"] = round(sum(snow), 1)
        sp = [h for k, h in hours_spread.items() if k.startswith(day)]
        winds = [h["wind"] for h in sp if h["wind"] is not None]
        if winds:
            m = statistics.fmean(winds)
            item["models"] = "agree" if m < 1.5 else f"differ by {m:.0f} m/s" if m >= 2 else f"differ by {m:.1f} m/s"
        out.append({k: v for k, v in item.items() if v is not None})
    return out


def spoken_spot(name: str, row: dict, model_label: str, wind: Units, now: datetime, spread: dict,
                agree: str | None = None) -> str:
    who = model_label.split(" ")[0]
    if row.get("wind_ms") is None:
        return f"{who} has no wind forecast at {name} for that hour."
    line = f"{who} has the wind {at_name(name)} at about {wind.say(wind.num(row['wind_ms']))} {wind.words}"
    if compass(row.get("wind_from_deg")):
        line += f" from the {compass(row['wind_from_deg'])}"
    line += f" {spoken_when(row_t(row), now)}"
    if row.get("gust_ms") is not None:
        line += f", gusting {wind.say(wind.num(row['gust_ms']))}"
    if agree:  # the day's badge, by the spot table's rule
        return line + (", and the models agree." if agree == "agree" else f", though the models {agree}.")
    mean = ((spread.get("summary") or {}).get("wind_spread_ms") or {}).get("mean")
    if mean is not None:
        line += ", and the models agree" if mean < 1.5 else ", though the models differ"
    return line + "."


# -- forecast_vs_measured ----------------------------------------------------------------------------

METRICS = {"wind": ("wind", "wind", "m/s"), "temperature": ("temp", "temp", "°C")}


def find_station(ctx: ToolContext, sc, station: str | None, place: dict | None):
    m = sc.measured
    if m is None:
        raise ToolError("the weather stations aren't read on this server; say so plainly")
    if station:
        st = m.station(station)
        if st is None:
            allst = getattr(m, "island_stations", lambda: [])()
            from chatbot.geo import norm

            q = norm(station)
            st = next((s for s in allst if norm(s.name) == q), None) or \
                next((s for s in allst if q in norm(s.name)), None)
        if st is None or st.kind != "weather_station":
            raise ToolError(f"there is no weather station {station!r}; give a place to use the nearest one")
        return st, None
    if place is None:
        raise ToolError("give a station, or a place to use the nearest station")
    near = m.nearest_on_island(place["lat"], place["lon"], "wind_ms")
    if near is None:
        raise ToolError("no weather station has reported yet")
    return near[0], round(near[1] / 1000, 1)


@tool("forecast_vs_measured",
      "How the forecast is doing: a Department of Meteorology station's measured wind or temperature, "
      "hour by hour, against what a model forecast for it a day before (Open-Meteo's past runs), "
      "with the verdict in plain words and the numbers behind it (the mean error, which way, the "
      "typical miss, the worst hour, the hours compared). A station by id or name, or the nearest "
      "one to a place (the user's location, the open spot, or Nicosia when nothing else is given). "
      "It opens the station in the inspector, whose chart is the measured against forecast. The "
      "data_ref has one row per hour and series (id, time, series 'Measured' or the model's "
      "forecast, value, past) for a chart on the time line, linked to the station on the map.",
      obj({"station": {"type": "string", "description": "A station id (met-LCLK) or name (Larnaca airport)."},
           "place": {"type": "string", "description": "A place of Cyprus: its nearest station is used."},
           "lat": {"type": "number"}, "lon": {"type": "number"},
           "metric": {"type": "string", "enum": list(METRICS), "description": "Default wind."},
           "days": {"type": "integer", "minimum": 1, "maximum": 3, "description": "Days back (default 1)."},
           "model": {"type": "string", "enum": ["ecmwf", "icon", "arpege", "gfs"]},
           "open": {"type": "boolean", "description": "Open the station in the inspector (default true)."}}))
def h_forecast_vs_measured(ctx: ToolContext, a: dict) -> dict:
    from chatbot.spotcast import SpotError
    from chatbot.spotcast.table import MODELS as SPOT_MODELS

    now = now_of(ctx)
    sc = spot_of(ctx)
    place = find_place(ctx, a.get("place"), a.get("lat"), a.get("lon"))
    if place is None and not a.get("station"):
        place = find_place(ctx, "Nicosia", None, None)
    st, km = find_station(ctx, sc, a.get("station"), place)
    model = MODELS[a.get("model") or "ecmwf"][1]
    metric = a.get("metric") or "wind"
    key, _, unit = METRICS[metric]
    days = a.get("days") or 1
    hours: dict[int, dict] = {}
    forecast: dict[int, dict] = {}
    verdict = None
    stopped = None
    for k in range(days):
        end = now - timedelta(days=k)
        try:
            v = sc.verify(st.id, model, end if k else None)
        except SpotError as e:
            raise ToolError(f"{e} Say so plainly.") from None
        if k == 0:
            verdict, stopped = v["verdict"], v.get("stopped")
        for h in v["hours"]:
            hours.setdefault(h["ms"], h)
        for f in v["forecast"]:
            if f["past"] or k == 0:
                forecast.setdefault(f["ms"], f)
    label_model = SPOT_MODELS[model]["label"]
    rows, pairs = [], []
    for ms in sorted(set(hours) | set(forecast)):
        h, f = hours.get(ms), forecast.get(ms)
        t = wall(ms)
        if h and h.get(key) is not None:
            rows.append({"id": st.id, "time": t, "series": "Measured", "value": h[key], "past": True})
        if f and f.get(key) is not None:
            rows.append({"id": st.id, "time": t, "series": f"Forecast, {label_model}", "value": f[key],
                         "past": bool(f.get("past"))})
        if h and f and h.get(key) is not None and f.get(key) is not None and f.get("past"):
            pairs.append((ms, f[key], h[key]))
    res: dict = {"station": {"id": st.id, "name": st.name, **({"km_from_place": km} if km is not None else {}),
                             **({"place": place["name"]} if place and km is not None else {})},
                 "metric": metric, "unit": unit, "model": label_model, "days": days,
                 "judged": "what the model forecast a day before each hour, against the station's hourly mean"}
    if pairs:
        errs = [f - m for _, f, m in pairs]
        bias = statistics.fmean(errs)
        worst = max(pairs, key=lambda p: abs(p[1] - p[2]))
        res["numbers"] = {"hours_compared": len(pairs), "mean_error": round(bias, 1),
                          "typical_miss": round(statistics.fmean(abs(e) for e in errs), 1),
                          "worst": {"when": label(worst[0] // 1000), "forecast": round(worst[1], 1), "measured": round(worst[2], 1)},
                          "direction": "high" if bias > 0.05 else "low" if bias < -0.05 else "on the mark"}
        size = f"{abs(bias):.1f}" if abs(bias) < 2 else f"{abs(bias):.0f}"
        span = "today" if days == 1 else f"over the last {days} days"
        if metric == "wind":
            res["verdict"] = (verdict or {}).get("text") if days == 1 and verdict and verdict.get("bias_ms") is not None \
                else (f"The forecast is close {span}: within {max(abs(bias), 0.1):.1f} m/s of the wind measured at {st.name}."
                      if abs(bias) < 1 else f"The forecast is running {size} m/s {'high' if bias > 0 else 'low'} {span} against {st.name}.")
        else:
            res["verdict"] = (f"The forecast is close {span}: within {max(abs(bias), 0.1):.1f} °C of {st.name}'s thermometer."
                              if abs(bias) < 1 else f"The forecast is {size} °C too {'warm' if bias > 0 else 'cold'} {span} at {st.name}.")
    else:
        res["verdict"] = (verdict or {}).get("text") or f"Too few hours measured at {st.name} to say how the forecast is doing."
        res["numbers"] = {"hours_compared": 0}
    if stopped:
        res["stopped"] = stopped.get("text")
    res["notes"] = ["The station file has no gusts: the wind is the hour's mean of its 10 minute readings.",
                    "A forecast is judged by what it said a day ahead, not by its latest run."]
    feat = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [st.lon, st.lat]},
            "properties": {"id": st.id, "name": st.name, "label": st.name, "state": "measured"}}
    src = ["met_stations", "twin_memory", "open_meteo_previous_runs", f"model_{SPOT_TO_FIELD[model]}"]
    res["layer_ref"] = ctx.store.add_layer("forecast_vs_measured", [feat], geometry="point",
                                           title=f"{st.name}: measured against forecast", sources=src)
    res["data_ref"] = ctx.store.add_dataset("forecast_vs_measured", rows, title=f"{st.name}: {metric} measured and forecast",
                                            link={"key": "id"}, sources=src)
    if a.get("open", True):
        ctx.emit({"type": "ui", "action": "inspect", "id": st.id, "at": [st.lon, st.lat], "fly": False})
        res["opened"] = f"{st.name} is open in the inspector with its measured against forecast chart"
    res["spoken"] = spoken_verdict(res, st.name, metric, label_model)
    res["_summary"] = f"{st.name}: {res['numbers'].get('hours_compared', 0)} hours compared"
    return res


def spoken_verdict(res: dict, name: str, metric: str, model: str) -> str:
    n = res.get("numbers") or {}
    who = model.split(" ")[0]
    if not n.get("hours_compared"):
        return f"There aren't enough hours measured at {name} yet to say how the forecast is doing."
    bias = n["mean_error"]
    if metric == "wind":
        if abs(bias) < 1:
            return f"{who} is close today at {name}, within about a metre a second of the measured wind."
        return f"{who} is running about {abs(round(bias)):.0f} metres a second {'high' if bias > 0 else 'low'} at {name}."
    if abs(bias) < 1:
        return f"{who} is close today at {name}, within about a degree."
    return f"{who} is about {abs(round(bias)):.0f} degrees too {'warm' if bias > 0 else 'cold'} at {name}."


# -- the page's context ------------------------------------------------------------------------------


def context_line(value: object) -> str | None:
    """What the Weather workspace shows, from the page ({"field", "model", "overlays", "wind_unit",
    "spot"}), as one line of <context>, so a follow-up ("and tomorrow?", "what about gusts?")
    changes the same view. None when the workspace is closed or the page says nothing usable.
    Only known ids pass: the page's text never reaches the model as it is."""
    if not isinstance(value, dict):
        return None
    f = FIELD_BY_ID.get(value.get("field")) if isinstance(value.get("field"), str) else None
    if f is None:
        return None
    parts = [f"{f.id} ({f.label})"]
    model = value.get("model")
    if isinstance(model, str) and model in DATASETS:
        parts.append(f"from {DATASETS[model].short} (model {model})")
    overlays = [o for o in (value.get("overlays") or [])[:8] if isinstance(o, str) and o in OVERLAYS]
    parts.append("overlays " + ", ".join(overlays) if overlays else "no overlays")
    unit = value.get("wind_unit")
    if f.unit == "m/s" and isinstance(unit, str) and unit in SPEED and unit != "ms":
        parts.append(f"wind in {SPEED[unit][1]}")
    spot = value.get("spot")
    if isinstance(spot, str) and P.parse(spot.replace("fcw-", "fc-")):
        parts.append(f"spot {spot.replace('fcw-', 'fc-')} open")
    return "; ".join(parts)
