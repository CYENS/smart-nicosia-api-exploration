"""Pluggable weather forecasting providers and admin-switchable configuration.

Supports free keyless models (Open-Meteo Best match, DWD ICON-EU, ECMWF IFS, Meteo-France ARPEGE,
NOAA GFS, MET Norway Locationforecast 2.0) and API-key services (OpenWeather One Call 3.0,
WeatherAPI.com, Tomorrow.io). Admins can switch the active service and forecast horizon on /admin
without a restart; changes are saved in `data/weather_settings.json` (not in git).
"""

from __future__ import annotations

import json
import logging
import math
import os
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from collector import sun
from collector.http import ApiError

from chatbot.context import SKY_FIELDS, WEATHER_CODES, WET_HOURS, _rain_mm, _rows, _wet, map_weather
from chatbot.settings import NICOSIA_CENTER, ROOT, TIMEZONE, Settings
from chatbot.web import WebError, get_json

log = logging.getLogger(__name__)
TZ = ZoneInfo(TIMEZONE)
PATH = ROOT / "data" / "weather_settings.json"
FORECAST_TTL_S = 1800
FAILED_RETRY_S = 60


@dataclass(frozen=True)
class ProviderSpec:
    id: str
    name: str
    short: str
    tier: str  # "free" | "freemium" | "paid"
    commercial: str
    requires_key: bool
    env_var: str | None
    horizon_days: int
    resolution: str
    update_cycle: str
    pricing: str
    description: str
    url: str
    licence: str | None
    source_id: str
    open_meteo_model: str | None = None
    # The map's whole grid, read from Open-Meteo's open data bucket by chatbot/fields
    # (docs/forecast-fields.md). None for a provider the map can't draw (spot only).
    grid_dataset: str | None = None  # the bucket's dataset id
    grid_kind: str | None = None  # regular | gaussian | icon (its native triangles)
    grid_label: str | None = None  # how the model picker names it: "ECMWF 9 km"
    native_res_km: float | None = None
    steps: tuple[tuple[int, int], ...] = ()  # the model's own steps: (until hour, every hours)
    runs_utc: tuple[int, ...] = ()  # the hours (UTC) its runs start
    credit: str | None = None  # the map corner's credit while its field is drawn

    def grid(self) -> dict | None:
        if not self.grid_dataset:
            return None
        return {
            "dataset": self.grid_dataset,
            "kind": self.grid_kind,
            "label": self.grid_label,
            "native_res_km": self.native_res_km,
            "steps": [{"until_h": u, "every_h": e} for u, e in self.steps],
            "runs_utc": list(self.runs_utc),
            "credit": self.credit,
        }

    def public(self, env: Mapping[str, str] | None = None) -> dict:
        environ = os.environ if env is None else env
        configured = True if not self.requires_key else bool(self.env_var and (environ.get(self.env_var) or "").strip())
        return {
            "id": self.id,
            "name": self.name,
            "short": self.short,
            "tier": self.tier,
            "commercial": self.commercial,
            "requires_key": self.requires_key,
            "env_var": self.env_var,
            "configured": configured,
            "horizon_days": self.horizon_days,
            "resolution": self.resolution,
            "update_cycle": self.update_cycle,
            "pricing": self.pricing,
            "description": self.description,
            "url": self.url,
            "licence": self.licence,
            "source_id": self.source_id,
            "grid": self.grid(),
        }


PROVIDERS: tuple[ProviderSpec, ...] = (
    ProviderSpec(
        id="open_meteo_best",
        name="Open-Meteo (Best match)",
        short="Open-Meteo",
        tier="free",
        commercial="Non-commercial free tier (paid plan from $29/mo for commercial use)",
        requires_key=False,
        env_var=None,
        horizon_days=16,
        resolution="Blends ICON-EU (~6.5 km) with ECMWF/GFS",
        update_cycle="Every 1 to 6 hours",
        pricing="Free up to 10,000 calls/day (non-commercial)",
        description="Automatically blends the sharpest regional European model with global models for Cyprus.",
        url="https://open-meteo.com/en/docs",
        licence="CC BY 4.0 (non-commercial free tier)",
        source_id="open_meteo",
    ),
    ProviderSpec(
        id="open_meteo_icon_eu",
        name="Open-Meteo (DWD ICON-EU)",
        short="ICON-EU",
        tier="free",
        commercial="Non-commercial free tier (via Open-Meteo)",
        requires_key=False,
        env_var=None,
        horizon_days=5,
        resolution="~6.5 km European grid",
        update_cycle="Every 3 hours",
        pricing="Free up to 10,000 calls/day (non-commercial)",
        description="German Weather Service regional model covering Cyprus sea breezes and Troodos terrain.",
        url="https://open-meteo.com/en/docs/dwd-api",
        licence="CC BY 4.0",
        source_id="open_meteo",
        open_meteo_model="icon_eu",
        # The native triangles: DWD retired the regular grid, and Open-Meteo's regular
        # dwd_icon_eu froze at the run of 30 Nov 2026 12:00 UTC.
        grid_dataset="dwd_icon_eu_native",
        grid_kind="icon",
        grid_label="ICON-EU 7 km",
        native_res_km=6.5,
        steps=((78, 1), (120, 3)),
        runs_utc=(0, 3, 6, 9, 12, 15, 18, 21),
        credit="DWD ICON-EU via Open-Meteo, CC BY 4.0",
    ),
    ProviderSpec(
        id="open_meteo_ecmwf",
        name="Open-Meteo (ECMWF IFS)",
        short="ECMWF IFS",
        tier="free",
        commercial="Non-commercial free tier (via Open-Meteo)",
        requires_key=False,
        env_var=None,
        horizon_days=15,
        resolution="~9 km open global grid",
        update_cycle="Every 6 hours",
        pricing="Free up to 10,000 calls/day (non-commercial)",
        description="European Centre for Medium-Range Weather Forecasts benchmark model up to 15 days ahead.",
        url="https://open-meteo.com/en/docs/ecmwf-api",
        licence="CC BY 4.0",
        source_id="open_meteo",
        # The 9 km HRES; ecmwf_ifs025 is the 0.25 degree (about 25 km) one.
        open_meteo_model="ecmwf_ifs",
        grid_dataset="ecmwf_ifs",
        grid_kind="gaussian",
        grid_label="ECMWF 9 km",
        native_res_km=9.0,
        steps=((90, 1), (144, 3), (360, 6)),
        runs_utc=(0, 6, 12, 18),
        credit="ECMWF IFS via Open-Meteo, CC BY 4.0",
    ),
    ProviderSpec(
        id="open_meteo_arpege",
        name="Open-Meteo (Meteo-France ARPEGE)",
        short="ARPEGE",
        tier="free",
        commercial="Non-commercial free tier (via Open-Meteo)",
        requires_key=False,
        env_var=None,
        horizon_days=4,
        resolution="~11 km Europe and Mediterranean",
        update_cycle="Every 6 hours",
        pricing="Free up to 10,000 calls/day (non-commercial)",
        description="Meteo-France stretched grid focused on Europe and the Mediterranean basin.",
        url="https://open-meteo.com/en/docs/meteofrance-api",
        licence="CC BY 4.0",
        source_id="open_meteo",
        open_meteo_model="arpege_europe",
        grid_dataset="meteofrance_arpege_europe",
        grid_kind="regular",
        grid_label="ARPEGE 10 km",
        native_res_km=11.0,
        steps=((102, 1),),
        runs_utc=(0, 6, 12, 18),
        credit="Météo-France ARPEGE via Open-Meteo, Licence Ouverte",
    ),
    ProviderSpec(
        id="open_meteo_gfs",
        name="Open-Meteo (NOAA GFS)",
        short="NOAA GFS",
        tier="free",
        commercial="Non-commercial free tier (via Open-Meteo)",
        requires_key=False,
        env_var=None,
        horizon_days=16,
        resolution="~13 km global grid",
        update_cycle="Every 6 hours",
        pricing="Free up to 10,000 calls/day (non-commercial)",
        description="US National Weather Service global forecast model up to 16 days ahead.",
        url="https://open-meteo.com/en/docs/gfs-api",
        licence="CC BY 4.0",
        source_id="open_meteo",
        open_meteo_model="gfs_seamless",
        grid_dataset="ncep_gfs013",
        grid_kind="regular",
        grid_label="GFS 13 km",
        native_res_km=13.0,
        steps=((120, 1), (384, 3)),
        runs_utc=(0, 6, 12, 18),
        credit="NOAA GFS via Open-Meteo, public domain",
    ),
    ProviderSpec(
        id="met_norway",
        name="MET Norway (Locationforecast 2.0)",
        short="MET Norway",
        tier="free",
        commercial="Commercial use permitted with attribution",
        requires_key=False,
        env_var=None,
        horizon_days=9,
        resolution="ECMWF global (~9 km), hourly then 6-hourly",
        update_cycle="Every 6 hours",
        pricing="Free and open data (keyless, User-Agent required)",
        description="Official Norwegian Meteorological Institute forecast powered by ECMWF, free for commercial use.",
        url="https://api.met.no/weatherapi/locationforecast/2.0/documentation",
        licence="CC BY 4.0",
        source_id="met_norway",
    ),
    ProviderSpec(
        id="openweather",
        name="OpenWeather (One Call 3.0)",
        short="OpenWeather",
        tier="freemium",
        commercial="Commercial use permitted",
        requires_key=True,
        env_var="OPENWEATHER_API_KEY",
        horizon_days=8,
        resolution="Blended global models + radar (48 h hourly, 8 d daily)",
        update_cycle="Every hour",
        pricing="1,000 calls/day free (card on file), then $0.0015/call",
        description="Commercial weather API with 48-hour hourly detail and 8-day daily outlook.",
        url="https://openweathermap.org/api/one-call-3",
        licence="OpenWeather API terms",
        source_id="openweather",
    ),
    ProviderSpec(
        id="weatherapi",
        name="WeatherAPI.com",
        short="WeatherAPI",
        tier="freemium",
        commercial="Commercial use on paid tiers",
        requires_key=True,
        env_var="WEATHERAPI_API_KEY",
        horizon_days=14,
        resolution="Global multi-model hourly forecast",
        update_cycle="Every 15 to 60 minutes",
        pricing="100,000 calls/mo free (3 days); paid plans from $7/mo (up to 14 days)",
        description="Fast hourly forecast API covering up to 14 days on paid plans (3 days free).",
        url="https://www.weatherapi.com/docs/",
        licence="WeatherAPI terms",
        source_id="weatherapi",
    ),
    ProviderSpec(
        id="tomorrow_io",
        name="Tomorrow.io",
        short="Tomorrow.io",
        tier="paid",
        commercial="Commercial enterprise plans",
        requires_key=True,
        env_var="TOMORROW_IO_API_KEY",
        horizon_days=14,
        resolution="Proprietary AI + satellite/radar assimilation",
        update_cycle="Every 15 minutes",
        pricing="500 calls/day dev sandbox (5 days); paid enterprise plans",
        description="Weather intelligence platform fusing radar, microwave sounder satellites and NWP.",
        url="https://docs.tomorrow.io/reference/weather-forecast",
        licence="Tomorrow.io terms",
        source_id="tomorrow_io",
    ),
)

PROVIDERS_BY_ID: dict[str, ProviderSpec] = {p.id: p for p in PROVIDERS}


@dataclass(frozen=True)
class ForecastConfig:
    provider: str = "open_meteo_best"
    horizon_days: int = 7

    def public(self) -> dict:
        return asdict(self)


class ForecastConfigError(ValueError):
    pass


def changed(config: ForecastConfig, patch: object, env: Mapping[str, str] | None = None) -> ForecastConfig:
    """Return `config` with validated changes, or raise ForecastConfigError."""
    if not isinstance(patch, dict) or not patch:
        raise ForecastConfigError("send the weather settings to change as a JSON object")
    known = {"provider", "horizon_days"}
    unknown = sorted(set(patch) - known)
    if unknown:
        raise ForecastConfigError(f"there is no weather setting called {unknown[0]}")
    environ = os.environ if env is None else env
    next_provider = config.provider
    if "provider" in patch:
        p = patch["provider"]
        if not isinstance(p, str) or p not in PROVIDERS_BY_ID:
            raise ForecastConfigError(f"provider must be one of {', '.join(PROVIDERS_BY_ID)}")
        spec = PROVIDERS_BY_ID[p]
        if spec.requires_key and not (spec.env_var and (environ.get(spec.env_var) or "").strip()):
            raise ForecastConfigError(f"{spec.name} needs {spec.env_var} set on the server")
        next_provider = p
    spec = PROVIDERS_BY_ID[next_provider]
    if "horizon_days" in patch:
        h = patch["horizon_days"]
        if type(h) is not int or not 1 <= h <= spec.horizon_days:
            raise ForecastConfigError(
                f"horizon_days for {spec.name} must be a whole number from 1 to {spec.horizon_days}"
            )
        next_horizon = h
    else:
        next_horizon = min(config.horizon_days, spec.horizon_days)
    return replace(config, provider=next_provider, horizon_days=next_horizon)


class ForecastConfigStore:
    """Persist admin weather forecast overrides as a compact diff from defaults."""

    def __init__(self, defaults: ForecastConfig, path: Path = PATH):
        self.defaults = defaults
        self.path = path

    def load(self, env: Mapping[str, str] | None = None) -> ForecastConfig:
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return self.defaults
        except (OSError, ValueError) as e:
            log.warning("weather settings unreadable, using defaults: %s", e)
            return self.defaults
        try:
            return changed(self.defaults, saved, env=env) if saved else self.defaults
        except ForecastConfigError as e:
            log.warning("weather settings ignored: %s", e)
            return self.defaults

    def save(self, config: ForecastConfig) -> None:
        base, now = asdict(self.defaults), asdict(config)
        diff = {k: v for k, v in now.items() if base[k] != v}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(diff, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.path)


# -- WMO weather code helpers --------------------------------------------------------------------

def _sky_word(code: int | None) -> str | None:
    if code is None:
        return None
    return WEATHER_CODES.get(code, str(code))


def _is_daylight(ts: datetime, lat: float, lon: float) -> bool:
    return not sun.is_night(ts, lat, lon)


def _wmo_from_met_symbol(symbol: str | None) -> int:
    if not symbol:
        return 2
    s = symbol.split("_", 1)[0].lower()
    if "thunder" in s:
        return 95
    if "heavyrain" in s or "heavyrainshowers" in s:
        return 65 if "showers" not in s else 82
    if "lightrain" in s:
        return 61 if "showers" not in s else 80
    if "rain" in s or "sleet" in s:
        return 63 if "showers" not in s else 81
    if "heavysnow" in s:
        return 75
    if "lightsnow" in s:
        return 71
    if "snow" in s:
        return 73
    if "fog" in s:
        return 45
    if "cloudy" == s:
        return 3
    if "partlycloudy" in s:
        return 2
    if "fair" in s:
        return 1
    if "clearsky" in s:
        return 0
    return 2


def _wmo_from_openweather(ow_id: int | None) -> int:
    if ow_id is None:
        return 2
    if 200 <= ow_id < 300:
        return 95
    if 300 <= ow_id < 400:
        return 51 if ow_id < 310 else 53
    if 500 <= ow_id < 600:
        if ow_id in (500, 520):
            return 61
        if ow_id in (502, 503, 504, 522):
            return 65
        return 63
    if 600 <= ow_id < 700:
        if ow_id in (600, 620):
            return 71
        if ow_id in (602, 622):
            return 75
        return 73
    if 700 <= ow_id < 800:
        return 45
    if ow_id == 800:
        return 0
    if ow_id == 801:
        return 1
    if ow_id == 802:
        return 2
    return 3


def _wmo_from_weatherapi(code: int | None) -> int:
    if code is None:
        return 2
    if code == 1000:
        return 0
    if code == 1003:
        return 2
    if code in (1006, 1009):
        return 3
    if code in (1030, 1135, 1147):
        return 45
    if code in (1063, 1150, 1153, 1168):
        return 51
    if code in (1180, 1183, 1240):
        return 61
    if code in (1186, 1189, 1243):
        return 63
    if code in (1192, 1195, 1246):
        return 65
    if code in (1066, 1210, 1213, 1255):
        return 71
    if code in (1216, 1219):
        return 73
    if code in (1222, 1225, 1258):
        return 75
    if code in (1087, 1273, 1276, 1279, 1282):
        return 95
    return 3


def _wmo_from_tomorrow(code: int | None) -> int:
    if code is None:
        return 2
    mapping = {
        1000: 0,
        1100: 1,
        1101: 2,
        1102: 3,
        1001: 3,
        2000: 45,
        2100: 45,
        4000: 51,
        4200: 61,
        4001: 63,
        4201: 65,
        5000: 71,
        5001: 71,
        5100: 73,
        5101: 75,
        6000: 61,
        6200: 61,
        6001: 63,
        6201: 65,
        7000: 96,
        7101: 99,
        7102: 96,
        8000: 95,
    }
    return mapping.get(int(code), 2)


def _hour_utc(ts: datetime) -> datetime:
    return ts.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)


def _apply_wet_hours(buckets: list[dict]) -> None:
    """Fill `wet_mm` over a 3-hour rolling window when not already calculated."""
    by_ts = {b["_ts"]: b for b in buckets}
    for b in buckets:
        ts = b["_ts"]
        wet = 0.0
        for i in range(WET_HOURS):
            prev = by_ts.get(ts - timedelta(hours=i))
            if prev and isinstance(prev.get("rain_mm"), (int, float)):
                wet += float(prev["rain_mm"])
        b["wet_mm"] = round(max(wet, float(b.get("rain_mm") or 0.0)), 2)


def _parse_iso_utc(raw: str) -> datetime:
    s = raw.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TZ)
    return dt.astimezone(timezone.utc)


def _round_opt(v: object, digits: int = 1) -> float | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return round(float(v), digits)
    return None


def _int_opt(v: object) -> int | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return round(float(v))
    return None


# -- provider adapters ---------------------------------------------------------------------------

def call_weight(days: int, variables: int, models: int = 1) -> float:
    """How many calls Open-Meteo counts a request for one point as: one per model, per two weeks
    and per ten variables, never less than one a model (its `X-RateLimit-Cost`)."""
    return max(1, models) * max(1.0, days / 14) * max(1.0, variables / 10)


class ForecastBusy(Exception):
    """Over the shared hourly budget of Open-Meteo calls: ask again later."""


class CallBudget:
    """One hourly cap on the calls the twin's point forecasts spend from Open-Meteo's free
    allowance (600 a minute and 10,000 a day for the machine, shared with everything else), as
    Open-Meteo weighs them. `spend` raises ForecastBusy past the cap and spends nothing."""

    def __init__(self, per_hour: float, clock: Callable[[], float] = time.time):
        self.per_hour = per_hour
        self._clock = clock
        self._lock = threading.Lock()
        self._spent: list[tuple[float, float]] = []  # (when, weight)

    def _trim(self, now: float) -> None:
        while self._spent and now - self._spent[0][0] >= 3600:
            self._spent.pop(0)

    def used(self) -> float:
        with self._lock:
            self._trim(self._clock())
            return round(sum(w for _, w in self._spent), 1)

    def spend(self, weight: float) -> None:
        with self._lock:
            now = self._clock()
            self._trim(now)
            if sum(w for _, w in self._spent) + weight > self.per_hour:
                raise ForecastBusy("too many forecast requests to Open-Meteo this hour; try again later")
            self._spent.append((now, weight))


SPOT_BUDGET = CallBudget(300.0)  # point forecasts, the sea, the air and past runs: one cap
SPOT_TTL_S = 3600
SPOT_DAYS = 7
SPOT_CELL_DEG = 0.05
SPOT_MODELS = ("ecmwf_ifs", "icon_eu", "arpege_europe", "gfs_seamless")
# What a spot's table reads from each model (Open-Meteo's names), hour by hour.
SPOT_HOURLY = ("temperature_2m", "apparent_temperature", "dew_point_2m", "relative_humidity_2m",
               "pressure_msl", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m",
               "cloud_cover", "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high",
               "precipitation", "precipitation_probability", "snowfall", "weather_code", "visibility",
               "wind_speed_850hPa", "wind_direction_850hPa")  # the wind aloft, for the sea breeze (not in ECMWF 9 km)
SPOT_DIR = ROOT / "data" / "chatbot_cache" / "spotcast"


def spot_cell(lat: float, lon: float, deg: float = SPOT_CELL_DEG) -> tuple[str, float, float]:
    """The 0.05 degree cell holding a point: (key, centre lat, centre lon)."""
    i, j = int(math.floor(lat / deg)), int(math.floor(lon / deg))
    return f"{i}_{j}", round((i + 0.5) * deg, 4), round((j + 0.5) * deg, 4)


def open_meteo_point(url: str, settings: Settings, fetch: Callable[..., dict], lat: float, lon: float,
                     *, models: tuple[str, ...] | list[str] = (), hourly: tuple[str, ...] | list[str] = (),
                     daily: tuple[str, ...] | list[str] = (), days: int = 7,
                     budget: CallBudget | None = None, **params: object) -> dict:
    """One Open-Meteo request for one point and any number of models (`models=a,b,c`: the
    columns come back as `<variable>_<model>` when there are several), spending its weight from
    `budget` first."""
    q: dict[str, object] = {"latitude": f"{lat:.4f}", "longitude": f"{lon:.4f}", "timezone": TIMEZONE,
                            "forecast_days": days}
    if hourly:
        q["hourly"] = ",".join(hourly)
    if daily:
        q["daily"] = ",".join(daily)
    if models:
        q["models"] = ",".join(models)
    q.update({k: v for k, v in params.items() if v is not None})
    if "start_date" in q:  # a range of dates instead of days from today
        q.pop("forecast_days")
    if budget is not None:
        budget.spend(call_weight(days + int(params.get("past_days") or 0), len(hourly) + len(daily),
                                 len(models) or 1))
    return fetch(url, user_agent=settings.user_agent, params=q, timeout=20)


TO_MS = {"m/s": 1.0, "ms": 1.0, "kn": 0.514444, "km/h": 1 / 3.6, "mp/h": 0.44704, "mph": 0.44704}
SUMMED = ("precipitation", "snowfall")  # what fell in the hour before each time
HIGHEST = ("wind_gusts_10m", "precipitation_probability", "weather_code")


def instants(raw: dict) -> list[int]:
    """Epoch ms of an Open-Meteo answer's hourly times: Unix seconds (`timeformat=unixtime`), or
    ISO times at the answer's one fixed UTC offset (which ignores a change to or from summer
    time inside the range, so spots ask for Unix seconds)."""
    offset = int(raw.get("utc_offset_seconds") or 0)
    out = []
    for t in (raw.get("hourly") or {}).get("time") or []:
        if isinstance(t, (int, float)):
            out.append(int(t) * 1000)
        else:
            out.append(int((datetime.fromisoformat(str(t)[:16]).replace(tzinfo=timezone.utc).timestamp() - offset) * 1000))
    return out


def wall(ms: int) -> str:
    """Epoch ms -> Nicosia wall time, '2026-12-04T13:00'."""
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).astimezone(TZ).strftime("%Y-%m-%dT%H:%M")


def _spot_payload(raw: dict, models: tuple[str, ...], centre: tuple[float, float], cell: str) -> dict:
    """Open-Meteo's multi-model answer as one column per variable per model, wind in m/s, with
    where each model ends."""
    h = raw["hourly"]
    units = raw.get("hourly_units") or {}
    t_ms = instants(raw)
    times = [wall(t) for t in t_ms]
    out_models: dict[str, dict] = {}
    for m in models:
        cols: dict[str, list] = {}
        for var in SPOT_HOURLY:
            k = f"{var}_{m}" if len(models) > 1 else var
            col = list(h.get(k) or [None] * len(times))
            if var.startswith("wind_") and var != "wind_direction_10m":
                f = TO_MS.get(str(units.get(k, "m/s")).strip(), 1.0)
                col = [round(v * f, 2) if isinstance(v, (int, float)) else None for v in col]
            cols[var] = col
        wind = cols["wind_speed_10m"]
        last = max((i for i, v in enumerate(wind) if v is not None), default=None)
        out_models[m] = {"cols": cols, "ends": times[last] if last is not None else None,
                         "hours": sum(v is not None for v in wind)}
    return {"cell": cell, "centre": list(centre), "grid": [raw.get("latitude"), raw.get("longitude")],
            "elevation_m": raw.get("elevation"), "times": times, "t_ms": t_ms,
            "models": out_models, "step": 1,
            "fetched_at": datetime.now(timezone.utc).astimezone(TZ).isoformat(timespec="seconds")}


def _thin(hourly: dict, step: int) -> dict:
    """Every `step`th hour on the models' UTC steps (00, 03, 06 UTC for 3): rain and snow summed
    over the hours each column covers, gusts, rain chance and the weather code the highest of
    them, the rest as at the column's hour."""
    t_ms = hourly["t_ms"]
    keep = [i for i, t in enumerate(t_ms) if (t // 3_600_000) % step == 0]
    models = {}
    for m, data in hourly["models"].items():
        cols = {}
        for var, col in data["cols"].items():
            vals = []
            for i in keep:
                span = [v for v in col[max(0, i - step + 1):i + 1] if isinstance(v, (int, float))]
                if var in SUMMED:
                    vals.append(round(sum(span), 2) if span and col[i] is not None else None)
                elif var in HIGHEST:
                    vals.append(max(span) if span and col[i] is not None else None)
                else:
                    vals.append(col[i])
            cols[var] = vals
        models[m] = {**data, "cols": cols}
    return {"times": [hourly["times"][i] for i in keep], "t_ms": [t_ms[i] for i in keep], "models": models}


def _read_saved(path: Path | None, ttl: float) -> dict | None:
    if path is None:
        return None
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return saved if time.time() - float(saved.get("read_at", 0)) < ttl and "value" in saved else None


def _write_saved(path: Path | None, now: float, value: dict) -> None:
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"read_at": now, "value": value}, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    except OSError as e:
        log.info("spot forecast not kept on disk: %s", e)


def _fetch_open_meteo(spec: ProviderSpec, settings: Settings, horizon_days: int,
                      fetch: Callable[..., dict], point: tuple[float, float] | None = None) -> dict:
    lat, lon = point or NICOSIA_CENTER
    days = max(1, min(spec.horizon_days, horizon_days))
    f = open_meteo_point(
        settings.open_meteo_url, settings, fetch, lat, lon,
        models=(spec.open_meteo_model,) if spec.open_meteo_model else (),
        hourly=("temperature_2m", "apparent_temperature", "relative_humidity_2m",
                "precipitation_probability", "uv_index", "is_day", *SKY_FIELDS.split(",")),
        daily=("sunrise", "sunset", "temperature_2m_max", "temperature_2m_min", "uv_index_max"),
        days=days, past_days=1)
    air_by_time: dict[str, dict] = {}
    air_current: dict = {}
    try:
        a = fetch(settings.air_quality_url, user_agent=settings.user_agent, params={
            "latitude": lat,
            "longitude": lon,
            "timezone": TIMEZONE,
            "forecast_days": min(5, days),
            "current": "european_aqi,pm10,pm2_5,dust,aerosol_optical_depth,ozone,nitrogen_dioxide",
            "hourly": "dust,aerosol_optical_depth,european_aqi",
        }, timeout=20)
        air_current = a.get("current") or {}
        ah = a.get("hourly") or {}
        for i, t in enumerate(ah.get("time") or []):
            air_by_time[t[:16]] = {
                "dust_ugm3": (ah.get("dust") or [None] * len(ah["time"]))[i],
                "aod": (ah.get("aerosol_optical_depth") or [None] * len(ah["time"]))[i],
            }
    except Exception:  # noqa: BLE001 - air quality is optional beside the forecast
        log.debug("air quality forecast unavailable for %s", spec.id, exc_info=True)

    rows = _rows(f["hourly"])
    buckets: list[dict] = []
    for i, r in enumerate(rows):
        if r.get("temperature_2m") is None:
            continue
        ts_utc = _hour_utc(_parse_iso_utc(r["time"]))
        key = r["time"][:16]
        sky = map_weather(r, _wet(rows, i))
        code = _int_opt(r.get("weather_code"))
        air = air_by_time.get(key, {})
        buckets.append({
            "_ts": ts_utc,
            "time": key,
            "temp_c": r.get("temperature_2m"),
            "feels_like_c": r.get("apparent_temperature"),
            "humidity_pct": r.get("relative_humidity_2m"),
            "uv": r.get("uv_index"),
            "rain_chance_pct": r.get("precipitation_probability"),
            "sky": _sky_word(code),
            "daylight": bool(r.get("is_day")) if r.get("is_day") is not None else _is_daylight(ts_utc, lat, lon),
            **sky,
            "dust_ugm3": air.get("dust_ugm3"),
            "aod": air.get("aod"),
            "source": spec.id,
            "provider": spec.id,
            "provider_name": spec.name,
            "forecast": True,
            "step_hours": 1,
        })
    d = f.get("daily") or {}
    daily = [
        {
            "date": d["time"][i],
            "sunrise": d["sunrise"][i][11:] if d.get("sunrise") else None,
            "sunset": d["sunset"][i][11:] if d.get("sunset") else None,
            "max_c": d["temperature_2m_max"][i] if d.get("temperature_2m_max") else None,
            "min_c": d["temperature_2m_min"][i] if d.get("temperature_2m_min") else None,
            "uv_max": d["uv_index_max"][i] if d.get("uv_index_max") else None,
        }
        for i in range(len(d.get("time") or []))
    ]
    return {"buckets": buckets, "daily": daily, "air_current": air_current}


def _fetch_met_norway(spec: ProviderSpec, settings: Settings, horizon_days: int,
                      fetch: Callable[..., dict]) -> dict:
    lat, lon = NICOSIA_CENTER
    raw = fetch(
        "https://api.met.no/weatherapi/locationforecast/2.0/complete",
        user_agent=settings.user_agent,
        params={"lat": f"{lat:.4f}", "lon": f"{lon:.4f}"},
        timeout=20,
    )
    series = raw.get("properties", {}).get("timeseries", [])
    buckets: list[dict] = []
    for idx, entry in enumerate(series):
        ts_utc = _hour_utc(_parse_iso_utc(entry["time"]))
        data = entry.get("data") or {}
        inst = data.get("instant", {}).get("details", {})
        next1 = data.get("next_1_hours")
        next6 = data.get("next_6_hours")
        nxt = next1 or next6 or {}
        summary = nxt.get("summary") or {}
        det = nxt.get("details") or {}
        symbol = summary.get("symbol_code")
        code = _wmo_from_met_symbol(symbol)
        rain = _round_opt(det.get("precipitation_amount"), 2) or 0.0
        if next1 is None and next6 is not None:
            rain = round(rain / 6.0, 2)
        wind_ms = _round_opt(inst.get("wind_speed"), 2)
        fog = _round_opt(inst.get("fog_area_fraction"), 1) or 0.0
        vis = 600 if fog >= 60 else 2500 if fog >= 25 else 10000
        step_h = 1 if next1 is not None else 6
        if idx + 1 < len(series):
            dt_h = max(1, round((_hour_utc(_parse_iso_utc(series[idx + 1]["time"])) - ts_utc).total_seconds() / 3600))
            step_h = min(6, dt_h)
        buckets.append({
            "_ts": ts_utc,
            "time": ts_utc.astimezone(TZ).strftime("%Y-%m-%dT%H:%M"),
            "temp_c": _round_opt(inst.get("air_temperature"), 1),
            "feels_like_c": _round_opt(inst.get("air_temperature"), 1),
            "humidity_pct": _int_opt(inst.get("relative_humidity")),
            "uv": _round_opt(inst.get("ultraviolet_index_clear_sky"), 1),
            "rain_chance_pct": _int_opt(det.get("probability_of_precipitation")),
            "sky": _sky_word(code),
            "daylight": _is_daylight(ts_utc, lat, lon),
            "cloud_pct": _int_opt(inst.get("cloud_area_fraction")),
            "cloud_low_pct": _int_opt(inst.get("cloud_area_fraction_low")),
            "cloud_mid_pct": _int_opt(inst.get("cloud_area_fraction_medium")),
            "cloud_high_pct": _int_opt(inst.get("cloud_area_fraction_high")),
            "visibility_m": vis,
            "rain_mm": rain if code not in (71, 73, 75) else 0.0,
            "snow_cm": round(rain * 0.1, 2) if code in (71, 73, 75) else 0.0,
            "wet_mm": rain,
            "wind_kmh": round(wind_ms * 3.6, 1) if wind_ms is not None else None,
            "wind_from_deg": _int_opt(inst.get("wind_from_direction")),
            "code": code,
            "dust_ugm3": None,
            "aod": None,
            "source": spec.id,
            "provider": spec.id,
            "provider_name": spec.name,
            "forecast": True,
            "step_hours": step_h,
        })
    _apply_wet_hours(buckets)
    return {"buckets": buckets, "daily": [], "air_current": {}}


def _fetch_openweather(spec: ProviderSpec, settings: Settings, horizon_days: int,
                       fetch: Callable[..., dict], api_key: str) -> dict:
    lat, lon = NICOSIA_CENTER
    raw = fetch(
        "https://api.openweathermap.org/data/3.0/onecall",
        user_agent=settings.user_agent,
        params={
            "lat": lat,
            "lon": lon,
            "units": "metric",
            "exclude": "minutely,alerts",
            "appid": api_key,
        },
        timeout=20,
    )
    buckets: list[dict] = []
    seen_ts: set[datetime] = set()
    for h in raw.get("hourly") or []:
        ts_utc = _hour_utc(datetime.fromtimestamp(int(h["dt"]), tz=timezone.utc))
        seen_ts.add(ts_utc)
        w0 = (h.get("weather") or [{}])[0]
        code = _wmo_from_openweather(w0.get("id"))
        rain_obj = h.get("rain") or {}
        snow_obj = h.get("snow") or {}
        rain = _round_opt(rain_obj.get("1h"), 2) or 0.0
        snow = _round_opt(snow_obj.get("1h"), 2) or 0.0
        wind_ms = _round_opt(h.get("wind_speed"), 2)
        buckets.append({
            "_ts": ts_utc,
            "time": ts_utc.astimezone(TZ).strftime("%Y-%m-%dT%H:%M"),
            "temp_c": _round_opt(h.get("temp"), 1),
            "feels_like_c": _round_opt(h.get("feels_like"), 1),
            "humidity_pct": _int_opt(h.get("humidity")),
            "uv": _round_opt(h.get("uvi"), 1),
            "rain_chance_pct": _int_opt((h.get("pop") or 0) * 100),
            "sky": _sky_word(code),
            "daylight": _is_daylight(ts_utc, lat, lon),
            "cloud_pct": _int_opt(h.get("clouds")),
            "cloud_low_pct": None,
            "cloud_mid_pct": None,
            "cloud_high_pct": None,
            "visibility_m": _int_opt(h.get("visibility")),
            "rain_mm": rain,
            "snow_cm": round(snow * 0.1, 2),
            "wet_mm": rain,
            "wind_kmh": round(wind_ms * 3.6, 1) if wind_ms is not None else None,
            "wind_from_deg": _int_opt(h.get("wind_deg")),
            "code": code,
            "dust_ugm3": None,
            "aod": None,
            "source": spec.id,
            "provider": spec.id,
            "provider_name": spec.name,
            "forecast": True,
            "step_hours": 1,
        })
    daily_out: list[dict] = []
    for d in raw.get("daily") or []:
        dt_local = datetime.fromtimestamp(int(d["dt"]), tz=timezone.utc).astimezone(TZ)
        sr = datetime.fromtimestamp(int(d["sunrise"]), tz=timezone.utc).astimezone(TZ).strftime("%H:%M") if d.get("sunrise") else None
        ss = datetime.fromtimestamp(int(d["sunset"]), tz=timezone.utc).astimezone(TZ).strftime("%H:%M") if d.get("sunset") else None
        temp_obj = d.get("temp") or {}
        daily_out.append({
            "date": dt_local.date().isoformat(),
            "sunrise": sr,
            "sunset": ss,
            "max_c": _round_opt(temp_obj.get("max"), 1),
            "min_c": _round_opt(temp_obj.get("min"), 1),
            "uv_max": _round_opt(d.get("uvi"), 1),
        })
        mid_utc = _hour_utc(dt_local.replace(hour=12, minute=0, second=0, microsecond=0))
        if mid_utc not in seen_ts:
            w0 = (d.get("weather") or [{}])[0]
            code = _wmo_from_openweather(w0.get("id"))
            rain = _round_opt(d.get("rain"), 2) or 0.0
            wind_ms = _round_opt(d.get("wind_speed"), 2)
            buckets.append({
                "_ts": mid_utc,
                "time": mid_utc.astimezone(TZ).strftime("%Y-%m-%dT%H:%M"),
                "temp_c": _round_opt(temp_obj.get("day"), 1),
                "feels_like_c": _round_opt((d.get("feels_like") or {}).get("day"), 1),
                "humidity_pct": _int_opt(d.get("humidity")),
                "uv": _round_opt(d.get("uvi"), 1),
                "rain_chance_pct": _int_opt((d.get("pop") or 0) * 100),
                "sky": _sky_word(code),
                "daylight": _is_daylight(mid_utc, lat, lon),
                "cloud_pct": _int_opt(d.get("clouds")),
                "cloud_low_pct": None,
                "cloud_mid_pct": None,
                "cloud_high_pct": None,
                "visibility_m": 10000,
                "rain_mm": round(rain / 24.0, 2) if rain else 0.0,
                "snow_cm": 0.0,
                "wet_mm": rain,
                "wind_kmh": round(wind_ms * 3.6, 1) if wind_ms is not None else None,
                "wind_from_deg": _int_opt(d.get("wind_deg")),
                "code": code,
                "dust_ugm3": None,
                "aod": None,
                "source": spec.id,
                "provider": spec.id,
                "provider_name": spec.name,
                "forecast": True,
                "step_hours": 24,
            })
    buckets.sort(key=lambda b: b["_ts"])
    _apply_wet_hours(buckets)
    return {"buckets": buckets, "daily": daily_out, "air_current": {}}


def _fetch_weatherapi(spec: ProviderSpec, settings: Settings, horizon_days: int,
                      fetch: Callable[..., dict], api_key: str) -> dict:
    lat, lon = NICOSIA_CENTER
    days = max(1, min(spec.horizon_days, horizon_days))
    raw = fetch(
        "https://api.weatherapi.com/v1/forecast.json",
        user_agent=settings.user_agent,
        params={
            "key": api_key,
            "q": f"{lat:.4f},{lon:.4f}",
            "days": days,
            "aqi": "no",
            "alerts": "no",
        },
        timeout=20,
    )
    buckets: list[dict] = []
    daily_out: list[dict] = []
    for day in (raw.get("forecast") or {}).get("forecastday") or []:
        dd = day.get("day") or {}
        astro = day.get("astro") or {}
        daily_out.append({
            "date": day.get("date"),
            "sunrise": astro.get("sunrise"),
            "sunset": astro.get("sunset"),
            "max_c": _round_opt(dd.get("maxtemp_c"), 1),
            "min_c": _round_opt(dd.get("mintemp_c"), 1),
            "uv_max": _round_opt(dd.get("uv"), 1),
        })
        for h in day.get("hour") or []:
            ts_utc = _hour_utc(_parse_iso_utc(h["time"].replace(" ", "T")))
            cond = h.get("condition") or {}
            code = _wmo_from_weatherapi(cond.get("code"))
            rain = _round_opt(h.get("precip_mm"), 2) or 0.0
            vis_km = _round_opt(h.get("vis_km"), 2)
            buckets.append({
                "_ts": ts_utc,
                "time": ts_utc.astimezone(TZ).strftime("%Y-%m-%dT%H:%M"),
                "temp_c": _round_opt(h.get("temp_c"), 1),
                "feels_like_c": _round_opt(h.get("feelslike_c"), 1),
                "humidity_pct": _int_opt(h.get("humidity")),
                "uv": _round_opt(h.get("uv"), 1),
                "rain_chance_pct": _int_opt(h.get("chance_of_rain")),
                "sky": _sky_word(code),
                "daylight": bool(h.get("is_day")) if h.get("is_day") is not None else _is_daylight(ts_utc, lat, lon),
                "cloud_pct": _int_opt(h.get("cloud")),
                "cloud_low_pct": None,
                "cloud_mid_pct": None,
                "cloud_high_pct": None,
                "visibility_m": round(vis_km * 1000) if vis_km is not None else None,
                "rain_mm": rain,
                "snow_cm": _round_opt(h.get("snow_cm"), 2) or 0.0,
                "wet_mm": rain,
                "wind_kmh": _round_opt(h.get("wind_kph"), 1),
                "wind_from_deg": _int_opt(h.get("wind_degree")),
                "code": code,
                "dust_ugm3": None,
                "aod": None,
                "source": spec.id,
                "provider": spec.id,
                "provider_name": spec.name,
                "forecast": True,
                "step_hours": 1,
            })
    _apply_wet_hours(buckets)
    return {"buckets": buckets, "daily": daily_out, "air_current": {}}


def _fetch_tomorrow_io(spec: ProviderSpec, settings: Settings, horizon_days: int,
                       fetch: Callable[..., dict], api_key: str) -> dict:
    lat, lon = NICOSIA_CENTER
    raw = fetch(
        "https://api.tomorrow.io/v4/weather/forecast",
        user_agent=settings.user_agent,
        params={
            "location": f"{lat:.4f},{lon:.4f}",
            "timesteps": "1h",
            "units": "metric",
            "apikey": api_key,
        },
        timeout=20,
    )
    buckets: list[dict] = []
    for entry in (raw.get("timelines") or {}).get("hourly") or []:
        ts_utc = _hour_utc(_parse_iso_utc(entry["time"]))
        v = entry.get("values") or {}
        code = _wmo_from_tomorrow(v.get("weatherCode"))
        rain = _round_opt(v.get("rainAccumulation") or v.get("precipitationIntensity"), 2) or 0.0
        snow = _round_opt(v.get("snowAccumulation"), 2) or 0.0
        wind_ms = _round_opt(v.get("windSpeed"), 2)
        vis_km = _round_opt(v.get("visibility"), 2)
        buckets.append({
            "_ts": ts_utc,
            "time": ts_utc.astimezone(TZ).strftime("%Y-%m-%dT%H:%M"),
            "temp_c": _round_opt(v.get("temperature"), 1),
            "feels_like_c": _round_opt(v.get("temperatureApparent"), 1),
            "humidity_pct": _int_opt(v.get("humidity")),
            "uv": _round_opt(v.get("uvIndex"), 1),
            "rain_chance_pct": _int_opt(v.get("precipitationProbability")),
            "sky": _sky_word(code),
            "daylight": _is_daylight(ts_utc, lat, lon),
            "cloud_pct": _int_opt(v.get("cloudCover")),
            "cloud_low_pct": None,
            "cloud_mid_pct": None,
            "cloud_high_pct": None,
            "visibility_m": round(vis_km * 1000) if vis_km is not None else None,
            "rain_mm": rain,
            "snow_cm": snow,
            "wet_mm": rain,
            "wind_kmh": round(wind_ms * 3.6, 1) if wind_ms is not None else None,
            "wind_from_deg": _int_opt(v.get("windDirection")),
            "code": code,
            "dust_ugm3": None,
            "aod": None,
            "source": spec.id,
            "provider": spec.id,
            "provider_name": spec.name,
            "forecast": True,
            "step_hours": 1,
        })
    _apply_wet_hours(buckets)
    return {"buckets": buckets, "daily": [], "air_current": {}}


# -- service -------------------------------------------------------------------------------------

class WeatherForecastService:
    """Thread-safe weather forecast cache + admin-switchable provider selector."""

    def __init__(self, settings: Settings, store: ForecastConfigStore | None = None,
                 fetch: Callable[..., dict] = get_json,
                 env: Mapping[str, str] | None = None,
                 on_change: Callable[[], None] | None = None):
        self.s = settings
        self._env = env
        self.on_change = on_change
        self._fetch = fetch
        default_provider = settings.weather_provider if settings.weather_provider in PROVIDERS_BY_ID else "open_meteo_best"
        default_spec = PROVIDERS_BY_ID[default_provider]
        default_horizon = max(1, min(default_spec.horizon_days, settings.weather_horizon_days))
        self.defaults = ForecastConfig(provider=default_provider, horizon_days=default_horizon)
        self.store = store or ForecastConfigStore(self.defaults)
        self._config = self.store.load(env=self._env)
        self._spots: dict[tuple, tuple[float, dict | None, str | None]] = {}  # spot(): (cell, models, sea, step)
        self._spot_flight: dict[tuple, threading.Lock] = {}
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[float, dict | None, str | None]] = {}

    def config(self) -> ForecastConfig:
        with self._lock:
            return self._config

    def active_spec(self) -> ProviderSpec:
        return PROVIDERS_BY_ID[self.config().provider]

    def horizon(self, now: datetime) -> datetime:
        """Newest future instant the active forecast provider/setting covers."""
        cfg = self.config()
        return _hour_utc(now) + timedelta(days=cfg.horizon_days)

    def change(self, patch: object) -> ForecastConfig:
        with self._lock:
            nxt = changed(self._config, patch, env=self._env)
            self.store.save(nxt)
            self._config = nxt
            self._cache.clear()
        if self.on_change is not None:
            self.on_change()
        return nxt

    def _environ(self) -> Mapping[str, str]:
        return os.environ if self._env is None else self._env

    def _run_fetch(self, spec: ProviderSpec, horizon_days: int) -> dict:
        environ = self._environ()
        if spec.id.startswith("open_meteo"):
            return _fetch_open_meteo(spec, self.s, horizon_days, self._fetch)
        if spec.id == "met_norway":
            return _fetch_met_norway(spec, self.s, horizon_days, self._fetch)
        key = (environ.get(spec.env_var) or "").strip() if spec.env_var else ""
        if not key:
            raise ForecastConfigError(f"{spec.name} needs {spec.env_var} set on the server")
        if spec.id == "openweather":
            return _fetch_openweather(spec, self.s, horizon_days, self._fetch, key)
        if spec.id == "weatherapi":
            return _fetch_weatherapi(spec, self.s, horizon_days, self._fetch, key)
        if spec.id == "tomorrow_io":
            return _fetch_tomorrow_io(spec, self.s, horizon_days, self._fetch, key)
        raise ForecastConfigError(f"unknown provider {spec.id}")

    def _dataset(self, provider_id: str | None = None, *, force: bool = False) -> tuple[dict | None, str | None]:
        cfg = self.config()
        pid = provider_id or cfg.provider
        spec = PROVIDERS_BY_ID[pid]
        horizon_days = cfg.horizon_days if pid == cfg.provider else spec.horizon_days
        if not force:
            with self._lock:
                hit = self._cache.get(pid)
                if hit:
                    fetched_at, payload, err = hit
                    ttl = FORECAST_TTL_S if payload is not None else FAILED_RETRY_S
                    if time.time() - fetched_at < ttl:
                        return payload, err
        try:
            payload = self._run_fetch(spec, horizon_days)
            err = None
        except (WebError, ApiError, ForecastConfigError, KeyError, TypeError, ValueError, OSError) as e:
            log.warning("weather forecast %s failed: %s", pid, e)
            payload = None
            err = str(e)
        with self._lock:
            self._cache[pid] = (time.time(), payload, err)
        return payload, err

    # -- spots: any point of the island, several models at once ----------------------------------

    def spot(self, lat: float, lon: float, models: tuple[str, ...] = SPOT_MODELS, step: int = 1, *,
             sea: bool = False, budget: CallBudget | None = None, cache_dir: Path | None = SPOT_DIR) -> dict:
        """The forecast at the 0.05 degree cell holding (lat, lon) from several models in one
        request: hour by hour (`step` 1) or every third hour on the models' own UTC steps (3,
        thinned here from the hourly answer, rain summed and gusts the highest of the three
        hours, so one upstream call feeds both). `sea` asks for the model's sea cell, for a
        point off the coast or on the water's edge (the model's nearest cell, land or sea). Cached an hour per cell, models and step (on disk too, so a restart
        spends nothing), one request per key however many ask at once, a failure tried again
        after a minute. Raises ForecastBusy over the shared hourly cap and WebError when
        Open-Meteo fails."""
        models = tuple(models)
        cell, clat, clon = spot_cell(lat, lon)
        key = (cell, models, sea, step)
        hit = self._spot_hit(key)
        if hit is not None:
            return hit
        with self._lock:
            flight = self._spot_flight.setdefault(key, threading.Lock())
        with flight:
            hit = self._spot_hit(key)
            if hit is not None:
                return hit
            if step != 1:
                hourly = self.spot(lat, lon, models, 1, sea=sea, budget=budget, cache_dir=cache_dir)
                out = {**hourly, **_thin(hourly, step), "step": step}
                with self._lock:  # it ages with the hourly answer it was thinned from
                    base = self._spots.get((cell, models, sea, 1))
                    self._spots[key] = (base[0] if base else time.time(), out, None)
                return out
            path = cache_dir / f"om_{cell}_{'-'.join(models)}{'_sea' if sea else ''}.json" if cache_dir else None
            saved = _read_saved(path, SPOT_TTL_S)
            if saved is not None:
                with self._lock:
                    self._spots[key] = (saved["read_at"], {**saved["value"], "cached": True}, None)
                return {**saved["value"], "cached": True}
            try:
                raw = open_meteo_point(
                    self.s.open_meteo_url, self.s, self._fetch, clat, clon, models=models, hourly=SPOT_HOURLY,
                    days=SPOT_DAYS, budget=budget or SPOT_BUDGET, wind_speed_unit="ms", timeformat="unixtime",
                    cell_selection="nearest" if sea else None)
                out = _spot_payload(raw, models, (clat, clon), cell)
            except ForecastBusy:
                raise
            except (WebError, ApiError, KeyError, TypeError, ValueError, OSError) as e:
                log.warning("spot forecast %s failed: %s", cell, e)
                with self._lock:
                    self._spots[key] = (time.time(), None, str(e))
                raise WebError(str(e)) from None
            now = time.time()
            with self._lock:
                self._spots[key] = (now, out, None)
            _write_saved(path, now, out)
            return {**out, "cached": False}

    def _spot_hit(self, key: tuple) -> dict | None:
        with self._lock:
            hit = self._spots.get(key)
        if not hit:
            return None
        fetched_at, payload, err = hit
        if time.time() - fetched_at >= (SPOT_TTL_S if payload is not None else FAILED_RETRY_S):
            return None
        if payload is None:
            raise WebError(err or "the forecast could not be read")
        return {**payload, "cached": True}

    def at(self, at: datetime, now: datetime | None = None) -> dict | None:
        """The forecast weather at the hour holding `at`, matching the map & strip shape."""
        ref = now or datetime.now(timezone.utc)
        if at > self.horizon(ref) + timedelta(minutes=30):
            return None
        payload, _ = self._dataset()
        if not payload or not payload.get("buckets"):
            return None
        target = _hour_utc(at)
        buckets: list[dict] = payload["buckets"]
        exact = next((b for b in buckets if b["_ts"] == target), None)
        if exact is not None:
            return {k: v for k, v in exact.items() if k != "_ts"}
        # Coarse tail (e.g. 6-hourly MET Norway or 24-hourly OpenWeather daily tail): pick nearest
        # bucket if `target` falls within its step window.
        best = min(buckets, key=lambda b: abs((b["_ts"] - target).total_seconds()))
        step_s = max(1, int(best.get("step_hours") or 1)) * 3600
        if abs((best["_ts"] - target).total_seconds()) <= step_s / 2 + 1800:
            return {k: v for k, v in best.items() if k != "_ts"}
        return None

    def hours(self, now: datetime | None = None, limit_hours: int = 48) -> dict:
        cfg = self.config()
        spec = self.active_spec()
        payload, err = self._dataset()
        ref = _hour_utc(now or datetime.now(timezone.utc))
        horizon = self.horizon(ref)
        rows = []
        if payload:
            for b in payload.get("buckets") or []:
                if ref <= b["_ts"] <= horizon:
                    rows.append({k: v for k, v in b.items() if k != "_ts"})
                if len(rows) >= limit_hours:
                    break
        return {
            "provider": spec.id,
            "provider_name": spec.name,
            "short": spec.short,
            "tier": spec.tier,
            "horizon_days": cfg.horizon_days,
            "error": err,
            "hours": rows,
            "daily": (payload or {}).get("daily") or [],
            "air_current": (payload or {}).get("air_current") or {},
        }

    def grid_freshness(self) -> list[dict]:
        """Each map grid's newest run, when it landed and how fresh it is (chatbot/fields), read
        from what is on disk: never a request."""
        fn = getattr(self, "grids", None)  # set by chatbot.fields.fields_of
        if fn is None:
            from chatbot.fields.service import freshness

            return freshness(self.s)
        return fn()

    def status_of(self, source_id: str) -> dict | None:
        """Passive freshness status for /api/sources without issuing network requests."""
        if source_id == "open_meteo_bucket":  # the bucket's models, not the Department's WRF
            return grid_status([g for g in self.grid_freshness()
                                if g.get("fetcher", "bucket") == "bucket"])
        cfg = self.config()
        active_spec = PROVIDERS_BY_ID[cfg.provider]
        with self._lock:
            hit = self._cache.get(cfg.provider) if active_spec.source_id == source_id else None
        if active_spec.source_id != source_id:
            matching = [p for p in PROVIDERS if p.source_id == source_id]
            if matching and matching[0].requires_key:
                env_var = matching[0].env_var
                configured = bool(env_var and (self._environ().get(env_var) or "").strip())
                if not configured:
                    return {"state": "waiting", "as_of": None,
                            "note": f"inactive: set {env_var} and select in /admin"}
            return {"state": "waiting", "as_of": None,
                    "note": f"standby: active weather source is {active_spec.name}"}
        if hit is None:
            return {"state": "waiting", "as_of": None,
                    "note": f"active ({active_spec.short}); fetched when a forecast is viewed"}
        fetched_at, payload, err = hit
        iso = datetime.fromtimestamp(fetched_at, tz=timezone.utc).astimezone(TZ).isoformat(timespec="seconds")
        if payload is None:
            return {"state": "unavailable", "as_of": iso, "note": err or "last forecast read failed"}
        n = len(payload.get("buckets") or [])
        return {"state": "live", "as_of": iso,
                "note": f"active ({active_spec.short}), {n} forecast steps up to {cfg.horizon_days} days"}

    def test_provider(self, provider_id: str | None = None) -> dict:
        pid = provider_id or self.config().provider
        if pid not in PROVIDERS_BY_ID:
            raise ForecastConfigError(f"provider must be one of {', '.join(PROVIDERS_BY_ID)}")
        spec = PROVIDERS_BY_ID[pid]
        payload, err = self._dataset(pid, force=True)
        if payload is None:
            return {"ok": False, "provider": spec.id, "provider_name": spec.name,
                    "error": err or "the provider didn't return a readable forecast"}
        buckets = payload.get("buckets") or []
        first = buckets[0] if buckets else None
        last = buckets[-1] if buckets else None
        return {
            "ok": bool(buckets),
            "provider": spec.id,
            "provider_name": spec.name,
            "hours_count": len(buckets),
            "first_hour": first["time"] if first else None,
            "last_hour": last["time"] if last else None,
            "sample": {
                "time": first["time"],
                "temp_c": first.get("temp_c"),
                "sky": first.get("sky"),
                "wind_kmh": first.get("wind_kmh"),
            } if first else None,
            "error": None if buckets else "no forecast hours returned",
        }

    def admin_report(self) -> dict:
        cfg = self.config()
        environ = self._environ()
        with self._lock:
            hit = self._cache.get(cfg.provider)
        status: dict
        if hit is None:
            status = {"provider": cfg.provider, "ok": None, "fetched_at": None,
                      "hours_count": 0, "from": None, "to": None, "error": None}
        else:
            fetched_at, payload, err = hit
            buckets = (payload or {}).get("buckets") or []
            status = {
                "provider": cfg.provider,
                "ok": payload is not None,
                "fetched_at": datetime.fromtimestamp(fetched_at, tz=timezone.utc).astimezone(TZ).isoformat(timespec="seconds"),
                "hours_count": len(buckets),
                "from": buckets[0]["time"] if buckets else None,
                "to": buckets[-1]["time"] if buckets else None,
                "error": err,
            }
        try:
            grids = self.grid_freshness()
        except Exception as e:  # noqa: BLE001 - the point forecast's report stands without it
            log.info("no grid freshness: %s", e)
            grids = []
        return {
            "config": cfg.public(),
            "defaults": self.defaults.public(),
            "providers": [{**p.public(environ), "active": p.id == cfg.provider} for p in PROVIDERS],
            "status": status,
            "grids": grids,
            "grids_status": grid_status(grids),
        }


def grid_status(grids: list[dict]) -> dict:
    """The map grids' freshness as one data sources status: live while every model kept is
    fresh, stale when one has had no new run for twice its update interval."""
    kept = [g for g in grids if g.get("run")]
    if not kept:
        busy = any(g.get("status") == "fetching" for g in grids)
        return {"state": "waiting", "as_of": None,
                "note": "reading the first runs" if busy else "read when the map or the collector asks"}
    stale = [g for g in kept if g.get("status") == "stale"]
    newest = max(kept, key=lambda g: g.get("fetched") or "")
    as_of = None
    if newest.get("fetched"):
        as_of = _parse_iso_utc(newest["fetched"]).astimezone(TZ).isoformat(timespec="seconds")
    note = f"{len(kept)} of {len(grids)} models kept"
    if stale:
        note += "; no new run lately for " + ", ".join(g["label"] for g in stale)
    return {"state": "stale" if stale else "live", "as_of": as_of, "note": note}
