"""Where it is snowing on Cyprus at a moment, and how the twin knows (docs/snow.md).

One answer for a moment (now, a past moment or a forecast one), built from a ladder of evidence:

1. Measured: a mountain station of the Department of Meteorology with precipitation in the last
   hour and the air at or below 1.5 °C (rule.measured_snow). Its readings are the twin's memory
   (`station_readings`), so a past moment replays what the stations said then.
2. Modelled: the forecast fields (chatbot/fields): precipitation where the wet bulb on the real
   ground is at or below 1 °C (rule.py), worked out on the 0.005 degree terrain lattice so the
   edge follows the snow line up the valleys rather than the model's 9 km cells. A moment ahead
   is the forecast, and is labelled so.
3. A measurement can overrule the model the other way: a mountain station whose air, moved up to
   the highest snowy ground, leaves the wet bulb well above the threshold says it is too warm for
   snow there, whatever the model says. A dry gauge in cold air never does: an unheated gauge
   catches snow badly, so that is said as "the gauge may not catch it".
4. A moment the twin holds neither a model run nor station readings for is unknown, never a guess.

Nothing here calls a public service: the model runs are the ones chatbot/fields keeps on disk and
the stations' readings come from the twin's memory and the poller's latest.
"""

from __future__ import annotations

import json
import logging
import math
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone

import numpy as np

from chatbot.fields import cache
from chatbot.fields.datasets import DEFAULT_MODEL, models_for
from chatbot.fields.domains import CYPRUS
from chatbot.fields.read import iso
from chatbot.fields.service import NotReady, Unknown, _bilinear
from chatbot.fields.static import FINE_STEP
from chatbot.snow import rule

log = logging.getLogger(__name__)

NEEDS = ("temp2m", "dew2m", "precip")
# The island, without the Turkish coast at the top of the forecast box.
ISLAND = (34.45, 32.20, 35.75, 34.65)  # south, west, north, east
MOUNTAIN_M = 900  # a station this high (on the twin's terrain) can measure snow
STATION_REACH_KM = 2.5  # a station this close to a place, and
STATION_DZ_M = 200  # this close in height, speaks for it
NOW_SLACK_S = 10 * 60  # a moment this close to now is now
VETO_KM = 15  # stations this close to the snowy top, and
VETO_BELOW_M = 600  # no further below it than this, can say it is too warm there
MASK_MARGIN = 3  # fine cells around the snow in the mask the page gets
ABOVE_FLOOR_M = -999  # "far below the snow line" in the mask
CELL_KM2 = (FINE_STEP * 111.2) ** 2 * math.cos(math.radians(35))  # a terrain cell, about 0.25 km²
MASK_VERSION = 1
INDEX_VERSION = 1
SOURCES_MODEL = ["open_meteo_bucket", "terrain_tiles"]
SOURCES_MEASURED = ["met_stations", "twin_memory"]

# The places the answer names, from the gazetteer (chatbot/gazetteer.py and its landmarks).
PLACES: tuple[tuple[str, str, float, float], ...] = (
    ("olympos", "Mount Olympos", 34.9364, 32.8636),
    ("troodos_square", "Troodos square", 34.92391, 32.88173),
    ("prodromos", "Prodromos", 34.94995, 32.83249),
    ("kyperounta", "Kyperounta", 34.94119, 32.97425),
    ("pano_platres", "Pano Platres", 34.88862, 32.86486),
    ("pedoulas", "Pedoulas", 34.96739, 32.82877),
    ("agros", "Agros", 34.91764, 33.01841),
    ("kakopetria", "Kakopetria", 34.98955, 32.90324),
)
PLACE_BY_ID = {p[0]: p for p in PLACES}
# Heights the 500 m terrain lattice flattens: the summit is 1,952 m, the lattice's 1,880 m.
ELEVATION_M = {"olympos": 1952.0}
OLYMPOS = PLACE_BY_ID["olympos"]
TROODOS_KM = 30  # snow within this of the summit is "on Troodos"
# How the mountain stations are called in words (the Met file gives codes).
STATION_WORDS = {"TROODOS": "Troodos square", "CHROMIO": "Chromio, below the summit"}


def _km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot((lat2 - lat1) * 111.2, (lon2 - lon1) * 111.2 * k)


def _r(v, d: int = 1):
    if v is None:
        return None
    v = float(v)
    if not math.isfinite(v):
        return None
    return int(round(v)) if d == 0 else round(v, d)


def _fill(a: np.ndarray) -> np.ndarray:
    from chatbot.fields.contours import _filled

    return _filled(a)


# -- what the model says at a moment --------------------------------------------------------------


@dataclass
class ModelMoment:
    """The fields of one run at one moment, on the display lattice."""
    dataset: str
    label: str
    run: str  # run id
    run_iso: str
    t: int
    frames: list[int]  # the frames drawn from
    temp: np.ndarray
    dew: np.ndarray
    precip: np.ndarray  # the step's rate, mm/h
    u: np.ndarray | None
    v: np.ndarray | None
    height: np.ndarray | None  # the model's ground


@dataclass
class Fine:
    """The rule worked out on the fine (terrain) lattice over the island."""
    rows: slice
    cols: slice
    lat: np.ndarray  # (ny,)
    lon: np.ndarray  # (nx,)
    ground: np.ndarray  # (ny, nx) m
    land: np.ndarray  # bool
    precip: np.ndarray  # mm/h
    wet_bulb: np.ndarray  # °C, NaN where nothing falls
    above: np.ndarray  # metres above the snow line (snow where >= 0), ABOVE_FLOOR_M far below
    rate: np.ndarray  # cm/h of snow
    u: np.ndarray
    v: np.ndarray
    snowing: np.ndarray = field(default=None)  # bool

    def __post_init__(self):
        if self.snowing is None:
            self.snowing = (self.rate > 0) & self.land


@dataclass
class Station:
    id: str
    code: str
    name: str
    lat: float
    lon: float
    ground_m: float
    air_c: float | None
    humidity_pct: float | None
    precip_1h_mm: float | None
    as_of: str | None
    says: bool | None  # rule.measured_snow
    dew_c: float | None = None
    wet_bulb_c: float | None = None


class Snow:
    """Where snow falls at a moment, from the kept forecast runs and the stations' readings."""

    def __init__(self, fields, measured=None, now=None):
        self.f = fields
        self.measured = measured
        self.now = now or fields.now
        self._lock = threading.Lock()
        self._fine_geo: dict | None = None
        self._evals: OrderedDict = OrderedDict()
        self._index_lock = threading.Lock()

    # -- the model ---------------------------------------------------------------------------------

    def dataset(self, model: str | None = None):
        """The model to read: the one asked for (it must have temperature, dew point and rain),
        else the default, else the first that has all three."""
        if model:
            ds = self.f.model_for("temp2m", model)
            missing = [v for v in NEEDS if v not in ds.recipes]
            if missing:
                raise Unknown(f"{ds.short} has no {', '.join(missing)}, which the snow rule needs")
            return ds
        order = [DEFAULT_MODEL, *[m for m in models_for("temp2m") if m != DEFAULT_MODEL]]
        for m in order:
            ds = self.f.by_id.get(m)
            if ds and all(v in ds.recipes for v in NEEDS):
                return ds
        raise Unknown("no forecast model has what the snow rule needs")

    def _covering_run(self, ds, t: int) -> tuple[str, dict, np.ndarray] | None:
        for run in cache.runs(ds.id, self.f.base):
            m = cache.manifest(ds.id, run, self.f.base)
            if not m or not all(v in m["variables"] for v in NEEDS):
                continue
            frames = self.f._array(ds.id, run, "frames")
            if frames is not None and len(frames) and frames[0] <= t <= frames[-1]:
                return run, m, frames
        return None

    def model_at(self, t: int, model: str | None = None) -> ModelMoment | None:
        """The run's fields at the moment, drawn between the frames either side as the map and
        the point route draw them (a rate is its step's). None when no kept run covers it."""
        ds = self.dataset(model)
        got = self._covering_run(ds, t)
        if got is None:
            if not cache.runs(ds.id, self.f.base):
                self.f.ensure(ds.id)
            return None
        run, m, frames = got
        i = int(np.searchsorted(frames, t, side="right") - 1)
        i = min(max(i, 0), frames.size - 1)
        j = min(i + 1, frames.size - 1)
        span = frames[j] - frames[i]
        wt = 0.0 if span == 0 else (t - frames[i]) / span

        def inst(key: str) -> np.ndarray | None:
            a = self.f._array(ds.id, run, key)
            if a is None:
                return None
            return _fill((1 - wt) * a[i] + wt * a[j]) if wt else _fill(a[i])

        k = j if wt > 0 else i
        p = self.f._array(ds.id, run, "precip")
        used = [int(frames[i])] + ([int(frames[j])] if wt else [])
        return ModelMoment(ds.id, ds.short, run, m["run"], int(t), used, inst("temp2m"), inst("dew2m"),
                           np.maximum(_fill(p[k]), 0.0), inst("wind10m__u"), inst("wind10m__v"),
                           self.f._array(ds.id, run, "height"))

    # -- the fine lattice --------------------------------------------------------------------------

    def _geo(self) -> dict:
        """The island's part of the terrain lattice, and where each of its points falls on the
        display lattice (worked out once)."""
        if self._fine_geo is not None:
            return self._fine_geo
        with self._lock:
            if self._fine_geo is not None:
                return self._fine_geo
            d = CYPRUS
            land, terrain = self.f.static.fine_arrays()
            ny = int(round((d.north - d.south) / FINE_STEP)) + 1
            nx = int(round((d.east - d.west) / FINE_STEP)) + 1
            lats = d.north - np.arange(ny) * FINE_STEP
            lons = d.west + np.arange(nx) * FINE_STEP
            s, w, n, e = ISLAND
            r = np.nonzero((lats >= s - 1e-9) & (lats <= n + 1e-9))[0]
            c = np.nonzero((lons >= w - 1e-9) & (lons <= e + 1e-9))[0]
            rows, cols = slice(int(r[0]), int(r[-1]) + 1), slice(int(c[0]), int(c[-1]) + 1)
            lat, lon = lats[rows], lons[cols]
            if terrain is None:
                g = np.zeros((lat.size, lon.size))
                lm = np.ones((lat.size, lon.size), dtype=bool)
            else:
                g = terrain[rows, cols].astype(np.float64)
                lm = land[rows, cols] if land is not None else g > 0
            fy = (d.north - lat) / d.step
            fx = (lon - d.west) / d.step
            y0 = np.clip(np.floor(fy).astype(int), 0, d.ny - 2)
            x0 = np.clip(np.floor(fx).astype(int), 0, d.nx - 2)
            dy = np.clip(fy - y0, 0, 1)
            dx = np.clip(fx - x0, 0, 1)
            self._fine_geo = {"rows": rows, "cols": cols, "lat": lat, "lon": lon, "ground": g, "land": lm,
                              "y0": y0, "x0": x0, "dy": dy, "dx": dx}
            return self._fine_geo

    def _to_fine(self, a: np.ndarray) -> np.ndarray:
        """A display lattice field drawn bilinearly at the island's terrain points."""
        g = self._geo()
        y0, x0, dy, dx = g["y0"][:, None], g["x0"][None, :], g["dy"][:, None], g["dx"][None, :]
        a = np.asarray(a, dtype=np.float64)
        return (a[y0, x0] * (1 - dy) * (1 - dx) + a[y0, x0 + 1] * (1 - dy) * dx
                + a[y0 + 1, x0] * dy * (1 - dx) + a[y0 + 1, x0 + 1] * dy * dx)

    def evaluate(self, mm: ModelMoment) -> Fine:
        """The rule on the island's terrain lattice for one model moment (cached)."""
        key = (mm.dataset, mm.run, mm.t)
        with self._lock:
            hit = self._evals.get(key)
            if hit is not None:
                self._evals.move_to_end(key)
                return hit
        g = self._geo()
        ground, land = g["ground"], g["land"]
        t = self._to_fine(mm.temp)
        td = self._to_fine(mm.dew)
        if mm.height is not None:
            h = self._to_fine(_fill(mm.height))
            corr = np.where(land, rule.LAPSE * (h - ground), 0.0)
            t, td = t + corr, td + corr
        precip = self._to_fine(mm.precip)
        falls = land & (precip >= rule.PRECIP_MIN_MM_H)
        # Only where it could be within reach of snow: the wet bulb lies between the dew point
        # and the air temperature, so a dew point far above the threshold rules snow out.
        near = falls & (td <= rule.SNOW_WET_BULB_C + 8)
        wb = np.full(ground.shape, np.nan)
        above = np.full(ground.shape, float(ABOVE_FLOOR_M))
        if near.any():
            z = ground[near]
            p0 = rule.pressure_hpa(z)
            w0 = rule.wet_bulb(t[near], td[near], p0)
            t1, td1 = rule.at_height(t[near], td[near], z, z + 100)
            w1 = rule.wet_bulb(t1, td1, rule.pressure_hpa(z + 100))
            slope = np.maximum((np.asarray(w0) - np.asarray(w1)) / 100.0, 1e-4)  # °C a metre, falling
            wb[near] = w0
            above[near] = np.clip((rule.SNOW_WET_BULB_C - np.asarray(w0)) / slope, ABOVE_FLOOR_M, 4000)
        snowing = falls & (np.nan_to_num(wb, nan=99.0) <= rule.SNOW_WET_BULB_C)
        rate = np.where(snowing, precip * rule.SNOW_CM_PER_MM, 0.0)
        u = self._to_fine(mm.u) if mm.u is not None else np.zeros_like(ground)
        v = self._to_fine(mm.v) if mm.v is not None else np.zeros_like(ground)
        out = Fine(g["rows"], g["cols"], g["lat"], g["lon"], ground, land, precip, wb, above, rate, u, v, snowing)
        with self._lock:
            self._evals[key] = out
            while len(self._evals) > 48:
                self._evals.popitem(last=False)
        return out

    # -- one point ---------------------------------------------------------------------------------

    def point_model(self, mm: ModelMoment, lat: float, lon: float, ground: float | None = None) -> dict:
        """The rule at a point from one model moment, as the point route reads the fields (the
        lattice drawn bilinearly, temperatures moved to the twin's ground over land, or to
        `ground` when the place's own height is known)."""
        d = CYPRUS
        fy, fx = d.index(lat, lon)
        if ground is None:
            ground = self.f.static.ground(lat, lon)
        land = bool(self.f.static.is_land(lat, lon))
        t = _bilinear(mm.temp, fy, fx)
        td = _bilinear(mm.dew, fy, fx)
        z0 = ground if ground is not None else 0.0
        if mm.height is not None and ground is not None and land:
            h = _bilinear(_fill(mm.height), fy, fx)
            t, td = t + rule.LAPSE * (h - ground), td + rule.LAPSE * (h - ground)
        precip = max(0.0, _bilinear(mm.precip, fy, fx))
        wb = rule.wet_bulb(t, td, rule.pressure_hpa(z0))
        snowing = land and rule.snows(wb, precip)
        line = rule.snow_line(t, td, z0)
        out = {"ground_m": _r(ground, 0), "temperature_c": _r(t), "dew_point_c": _r(td), "wet_bulb_c": _r(wb),
               "precip_mm_h": _r(precip, 2), "snowing": bool(snowing),
               "rate_cm_h": _r(rule.rate_cm_h(precip, snowing), 2), "snow_line_m": _r(line, 0)}
        if mm.u is not None and mm.v is not None:
            out["wind_ms"] = [_r(_bilinear(mm.u, fy, fx), 1), _r(_bilinear(mm.v, fy, fx), 1)]
        return out

    # -- the stations ------------------------------------------------------------------------------

    def stations_at(self, t: int | None) -> list[Station]:
        """The mountain stations with what they read at the moment (None: now), from the
        poller's latest or the twin's memory. Empty when the twin has no stations."""
        m = self.measured
        if m is None:
            return []
        try:
            infos = [s for s in m.island_stations()
                     if (self.f.static.ground(s.lat, s.lon) or 0) >= MOUNTAIN_M]
        except Exception as e:  # noqa: BLE001 - say less, not wrong
            log.info("snow: the stations couldn't be listed: %s", e)
            return []
        if not infos:
            return []
        when = None if t is None else datetime.fromtimestamp(t, tz=timezone.utc)
        try:
            rows = {r["id"]: r for r in m.readings_at(when, only=infos)}
            rain = m.rain_last_hour(when, [s.id for s in infos])
        except Exception as e:  # noqa: BLE001
            log.info("snow: the stations couldn't be read: %s", e)
            return []
        out = []
        for s in infos:
            r = rows.get(s.id) or {}
            rd = r.get("readings") or {}
            air = (rd.get("temperature_c") or {}).get("value")
            hum = (rd.get("humidity_pct") or {}).get("value")
            # A station's hour of rain needs its gauge to have reported in the hour.
            p1 = rain.get(s.id) if "rain_10min_mm" in rd else None
            ground = float(self.f.static.ground(s.lat, s.lon) or 0)
            st = Station(s.id, s.code, STATION_WORDS.get(s.code, s.name), s.lat, s.lon, ground,
                         air, hum, p1, (rd.get("temperature_c") or {}).get("as_of") or r.get("as_of"),
                         rule.measured_snow(air, p1))
            if air is not None and hum is not None:
                st.dew_c = float(rule.dew_point_from_humidity(air, hum))
                st.wet_bulb_c = rule.wet_bulb(air, st.dew_c, rule.pressure_hpa(ground))
            out.append(st)
        return out

    # -- the answer --------------------------------------------------------------------------------

    def answer(self, t: int | None = None, model: str | None = None, *, trial: str | None = None,
               mask: bool = True) -> dict:
        """GET /api/snow: the state with its basis, the snow line, the places, the evidence and
        (with `mask`) what the page needs to put the flakes where snow falls."""
        now = int(self.now())
        when = now if t is None else int(t)
        is_now = abs(when - now) <= NOW_SLACK_S
        future = when > now + NOW_SLACK_S
        if trial:
            return self._trial(when, is_now, future, mask)
        try:
            mm = self.model_at(when, model)
        except (NotReady, Unknown) as e:
            if model:
                raise
            log.info("snow: no model: %s", e)
            mm = None
        stations = [] if future else self.stations_at(None if is_now else when)
        known_st = [s for s in stations if s.air_c is not None]
        fine = self.evaluate(mm) if mm is not None else None
        out: dict = {"at": iso(when), "now": is_now, "forecast": future, "trial": False,
                     "state": "unknown", "basis": None, "snow_line_m": None, "where": None,
                     "summary": None, "basis_words": None, "places": [], "evidence": [], "sources": [],
                     "model": None, "mask": None}
        if mm is not None:
            out["model"] = {"id": mm.dataset, "label": mm.label, "run": mm.run_iso, "run_id": mm.run,
                            "frames": [iso(f) for f in mm.frames]}
            out["sources"] += [*SOURCES_MODEL, f"model_{mm.dataset}"]
            line = self.point_model(mm, OLYMPOS[2], OLYMPOS[3])["snow_line_m"]
            out["snow_line_m"] = None if line is None else int(round(line / 50) * 50)
        if known_st:
            out["sources"] += SOURCES_MEASURED
        out["places"] = self._places(mm, stations)
        measured = [s for s in known_st if s.says]
        snowy = fine is not None and bool(fine.snowing.any())
        top = self._top_snowy(fine) if snowy else None
        judges, warm = self._too_warm(known_st, top)
        # Without the model's snow, the summit is the top that snow could reach.
        summit_judges, summit_warm = self._too_warm(known_st, self._summit())
        cold_dry = [s for s in known_st if s.says is None and s.air_c <= rule.MEASURED_AIR_C]
        ev = out["evidence"]
        for s in known_st:
            ev.append(self._station_evidence(s))
        if mm is not None:
            ev.append(self._model_evidence(mm, fine, future))
            cross = self._cross_check(mm)
            if cross:
                ev.append(cross)

        def lead(s: Station) -> str:
            p = "" if s.precip_1h_mm is None else f", {s.precip_1h_mm:g} mm in the last hour"
            return f"{s.name}: {s.air_c:.1f} °C{p}"

        if measured:
            s = max(measured, key=lambda x: x.ground_m)
            out.update(state="snowing", basis="measured",
                       basis_words=f"measured at {lead(s)}")
            if out["snow_line_m"] is None and s.wet_bulb_c is not None:
                out["snow_line_m"] = int(round(self._station_line(s) / 50) * 50)
        elif snowy and warm and len(warm) == len(judges):
            s = max(warm, key=lambda x: x.ground_m)
            out.update(state="not_snowing", basis="measured",
                       basis_words=(f"{s.name} measures {s.air_c:.1f} °C: too warm for snow even at the top, "
                                    f"though {mm.label} had snow there"))
        elif snowy:
            words = f"{'forecast' if future else 'modelled'} by {mm.label}, run of {_run_words(mm.run_iso)}"
            if cold_dry and not future:
                s = max(cold_dry, key=lambda x: x.ground_m)
                words += f"; {s.name} measures {s.air_c:.1f} °C with a dry gauge, which may not catch snow"
            out.update(state="snowing", basis="modelled", basis_words=words)
        elif mm is not None:
            if summit_warm and len(summit_warm) == len(summit_judges) and not future:
                s = max(summit_warm, key=lambda x: x.ground_m)
                out.update(state="not_snowing", basis="measured",
                           basis_words=f"{s.name} measures {s.air_c:.1f} °C: too warm for snow even at the summit")
            else:
                top_st = max(known_st, key=lambda x: x.ground_m) if known_st else None
                out.update(state="not_snowing", basis="modelled",
                           basis_words=(f"{mm.label} has no snow over the island at this hour"
                                        + (f"; {lead(top_st)}" if top_st else "")))
        elif known_st:
            if summit_warm and len(summit_warm) == len(summit_judges):
                s = max(summit_warm, key=lambda x: x.ground_m)
                out.update(state="not_snowing", basis="measured",
                           basis_words=f"{s.name} measures {s.air_c:.1f} °C: too warm for snow even at the summit")
            else:
                why = (f"; {cold_dry[0].name} measures {cold_dry[0].air_c:.1f} °C with a dry gauge, which may not "
                       "catch snow") if cold_dry else ""
                out.update(basis_words=f"no forecast run covers this moment and the stations can't tell{why}")
        else:
            out["basis_words"] = ("no forecast run covers this moment and the twin's memory holds no station "
                                  "readings for it")
        out["sources"] = list(dict.fromkeys(out["sources"]))
        if out["state"] == "snowing":
            out["where"] = self._where(fine, measured)
            line = out["snow_line_m"]
            out["summary"] = (f"{'Snow forecast' if future else 'Snowing'} on {out['where']}"
                              + (f" above {line:,} m" if line else ""))
            for p in out["places"]:
                st = next((s for s in measured if p.get("station") == s.id), None)
                if st:
                    p.update(snowing=True, basis="measured",
                             rate_cm_h=_r((st.precip_1h_mm or 0) * rule.SNOW_CM_PER_MM, 2))
        elif out["state"] == "not_snowing":
            out["summary"] = "No snow forecast on the island" if future else "Not snowing on the island"
            if out["basis"] == "measured":
                for p in out["places"]:
                    p.update(snowing=False, rate_cm_h=0.0)
        else:
            out["summary"] = "Whether it snows is unknown for this moment"
        if mask and out["state"] == "snowing":
            out["mask"] = self._mask(fine, measured)
        return out

    def at_point(self, lat: float, lon: float, t: int | None = None, model: str | None = None) -> dict:
        """GET /api/snow/at: {"snowing": true | false | null, "rate_cm_h", "basis", "snow_line_m"}
        at a point, for the webcam inspector and anything else that asks of one place."""
        now = int(self.now())
        when = now if t is None else int(t)
        future = when > now + NOW_SLACK_S
        if not CYPRUS.contains(lat, lon):
            raise Unknown(f"{lat:.4f}, {lon:.4f} is outside the forecast box over Cyprus")
        out = {"at": iso(when), "snowing": None, "rate_cm_h": None, "basis": None, "snow_line_m": None}
        mm = None
        try:
            mm = self.model_at(when, model)
        except (NotReady, Unknown) as e:
            if model:
                raise
            log.info("snow: no model: %s", e)
        if mm is not None:
            p = self.point_model(mm, lat, lon)
            out.update(snowing=p["snowing"], rate_cm_h=p["rate_cm_h"], basis="modelled",
                       snow_line_m=None if p["snow_line_m"] is None else int(round(p["snow_line_m"] / 10) * 10))
        if not future:
            g = self.f.static.ground(lat, lon) or 0
            near = [s for s in self.stations_at(None if abs(when - now) <= NOW_SLACK_S else when)
                    if _km(lat, lon, s.lat, s.lon) <= STATION_REACH_KM * 2 and abs(s.ground_m - g) <= STATION_DZ_M]
            said = [s for s in near if s.says is not None]
            if said:
                s = said[0]
                out.update(snowing=bool(s.says), basis="measured",
                           rate_cm_h=_r((s.precip_1h_mm or 0) * rule.SNOW_CM_PER_MM, 2) if s.says else 0.0)
                if out["snow_line_m"] is None and s.wet_bulb_c is not None:
                    out["snow_line_m"] = int(round(self._station_line(s) / 10) * 10)
            elif mm is None and near:
                s = near[0]
                if s.dew_c is not None and rule.too_warm_at(s.air_c, s.dew_c, s.ground_m, g):
                    out.update(snowing=False, basis="measured", rate_cm_h=0.0)
        return out

    # -- the run, frame by frame -------------------------------------------------------------------

    def run_index(self, model: str | None = None, run: str | None = None) -> dict:
        """Every frame of a kept run: whether snow falls anywhere on the island, the most that
        falls and the snow line over Troodos. Worked out once a run and kept beside it."""
        ds = self.dataset(model)
        kept = cache.runs(ds.id, self.f.base)
        if not kept:
            self.f.ensure(ds.id)
            raise NotReady(ds.id)
        run = run or kept[0]
        if run not in kept:
            raise Unknown(f"run {run} of {ds.id} is not kept; kept: {', '.join(kept)}")
        path = cache.dataset_dir(ds.id, self.f.base) / run / f"snow-v{INDEX_VERSION}" / "index.json"
        try:
            return json.loads(path.read_text("utf-8"))
        except (OSError, ValueError):
            pass
        with self._index_lock:
            try:
                return json.loads(path.read_text("utf-8"))
            except (OSError, ValueError):
                pass
            m = cache.manifest(ds.id, run, self.f.base) or {}
            frames = self.f._array(ds.id, run, "frames")
            rows = []
            for t in frames:
                mm = self._moment_of_run(ds, run, m, frames, int(t))
                fine = self.evaluate(mm)
                pt = self.point_model(mm, OLYMPOS[2], OLYMPOS[3])
                any_snow = bool(fine.snowing.any())
                rows.append({"valid": iso(int(t)), "snowing": any_snow,
                             "max_rate_cm_h": _r(float(fine.rate.max()) if any_snow else 0.0, 2),
                             "snow_line_m": pt["snow_line_m"]})
            out = {"model": ds.id, "model_label": ds.short, "run": m.get("run"), "run_id": run,
                   "frames": rows, "snows": any(r["snowing"] for r in rows),
                   "frames_snowing": sum(r["snowing"] for r in rows)}
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
            tmp.write_text(json.dumps(out, separators=(",", ":")), "utf-8")
            tmp.replace(path)
            return out

    def _moment_of_run(self, ds, run: str, m: dict, frames: np.ndarray, t: int) -> ModelMoment:
        i = int(np.nonzero(frames == t)[0][0])

        def at(key: str):
            a = self.f._array(ds.id, run, key)
            return None if a is None else _fill(a[i])

        return ModelMoment(ds.id, ds.short, run, m.get("run", ""), t, [t], at("temp2m"), at("dew2m"),
                           np.maximum(at("precip"), 0.0), at("wind10m__u"), at("wind10m__v"),
                           self.f._array(ds.id, run, "height"))

    def series(self, places: list[tuple[str, str, float, float]], start: int, hours: int,
               model: str | None = None) -> list[dict]:
        """The rule at each place, frame by frame, from `start` for `hours` (the kept runs'
        frames, the newest run first), for the chat's chart."""
        ds = self.dataset(model)
        rows: list[dict] = []
        end = start + hours * 3600
        got = self._covering_run(ds, start) or self._covering_run(ds, end)
        if got is None:
            return rows
        run, m, frames = got
        for t in frames:
            t = int(t)
            if t < start - 3600 or t > end:
                continue
            mm = self._moment_of_run(ds, run, m, frames, t)
            for pid, name, lat, lon in places:
                p = self.point_model(mm, lat, lon, ELEVATION_M.get(pid))
                rows.append({"id": f"snow-{pid}", "place": name, "time": _local(t), "snowing": p["snowing"],
                             "snow_cm_h": p["rate_cm_h"], "temp_c": p["temperature_c"],
                             "wet_bulb_c": p["wet_bulb_c"], "snow_line_m": p["snow_line_m"],
                             "precip_mm_h": p["precip_mm_h"], "model": ds.short})
        return rows

    # -- pieces ------------------------------------------------------------------------------------

    def _summit(self) -> tuple[float, float, float]:
        """The summit as the twin's terrain has it: height, latitude, longitude."""
        g = self.f.static.ground(OLYMPOS[2], OLYMPOS[3])
        return (float(g) if g is not None else 1900.0), OLYMPOS[2], OLYMPOS[3]

    def _too_warm(self, stations: list[Station], top: tuple[float, float, float] | None
                  ) -> tuple[list[Station], list[Station]]:
        """The stations that speak for a top (near it and not far below it), and those of them
        whose air, moved up to it, is too warm for snow there. A low station far off says nothing
        about the summit: only these may overrule a model or say "not snowing"."""
        if top is None:
            return [], []
        judges = [s for s in stations if s.dew_c is not None
                  and _km(s.lat, s.lon, top[1], top[2]) <= VETO_KM and s.ground_m >= top[0] - VETO_BELOW_M]
        return judges, [s for s in judges if rule.too_warm_at(s.air_c, s.dew_c, s.ground_m, top[0])]

    def _top_snowy(self, fine: Fine) -> tuple[float, float, float]:
        """The highest snowy ground: its height, latitude and longitude."""
        g = np.where(fine.snowing, fine.ground, -1.0)
        r, c = np.unravel_index(int(np.argmax(g)), g.shape)
        return float(g[r, c]), float(fine.lat[r]), float(fine.lon[c])

    def _station_line(self, s: Station) -> float:
        return rule.snow_line(s.air_c, s.dew_c, s.ground_m)

    def _places(self, mm: ModelMoment | None, stations: list[Station]) -> list[dict]:
        out = []
        for pid, name, lat, lon in PLACES:
            g = ELEVATION_M.get(pid) or self.f.static.ground(lat, lon)
            item = {"id": pid, "name": name, "lat": lat, "lon": lon, "elevation_m": _r(g, 0),
                    "snowing": None, "rate_cm_h": None, "basis": None, "temperature_c": None}
            if mm is not None:
                p = self.point_model(mm, lat, lon, g)
                item.update(snowing=p["snowing"], rate_cm_h=p["rate_cm_h"], basis="modelled",
                            temperature_c=p["temperature_c"], wet_bulb_c=p["wet_bulb_c"])
            st = next((s for s in stations if s.air_c is not None and _km(lat, lon, s.lat, s.lon) <= STATION_REACH_KM
                       and g is not None and abs(s.ground_m - g) <= STATION_DZ_M), None)
            if st is not None:
                item.update(station=st.id, station_name=st.name, temperature_c=_r(st.air_c),
                            measured_temperature=True)
                if st.wet_bulb_c is not None:
                    item["wet_bulb_c"] = _r(st.wet_bulb_c)
                if st.says is not None:
                    item.update(snowing=bool(st.says), basis="measured",
                                rate_cm_h=_r((st.precip_1h_mm or 0) * rule.SNOW_CM_PER_MM, 2) if st.says else 0.0)
            out.append(item)
        return out

    def _station_evidence(self, s: Station) -> dict:
        p = "no rain gauge reading" if s.precip_1h_mm is None else f"{s.precip_1h_mm:g} mm in the last hour"
        if s.says:
            says = "measuring snow: precipitation with the air at or below 1.5 °C"
        elif s.says is False:
            says = "measuring rain: the air is too warm for snow"
        elif s.air_c is not None and s.air_c <= rule.MEASURED_AIR_C:
            says = "cold enough for snow, with a dry gauge: an unheated gauge may not catch snow"
        else:
            says = "dry, and too warm for snow here"
        return {"kind": "station", "id": s.id, "name": s.name, "lat": s.lat, "lon": s.lon,
                "ground_m": _r(s.ground_m, 0), "temperature_c": _r(s.air_c), "humidity_pct": _r(s.humidity_pct, 0),
                "wet_bulb_c": _r(s.wet_bulb_c), "precip_1h_mm": _r(s.precip_1h_mm), "as_of": s.as_of,
                "says": s.says, "text": f"{s.name} ({s.ground_m:,.0f} m): {s.air_c:.1f} °C, {p}; {says}"}

    def _model_evidence(self, mm: ModelMoment, fine: Fine | None, future: bool) -> dict:
        if fine is not None and fine.snowing.any():
            g = fine.ground[fine.snowing]
            km2 = fine.snowing.sum() * CELL_KM2
            area = "under 1 km²" if km2 < 1 else f"{km2:,.0f} km²"
            text = (f"{mm.label} ({'forecast' if future else 'model'}, run of {_run_words(mm.run_iso)}): snow over "
                    f"{area} of ground from {g.min():,.0f} m up, at most {fine.rate.max():.1f} cm an hour")
        elif fine is not None and (fine.land & (fine.precip >= rule.PRECIP_MIN_MM_H)).any():
            text = f"{mm.label}: rain over the island at this hour, nowhere cold enough for snow"
        else:
            text = f"{mm.label}: nothing falling over the island at this hour"
        return {"kind": "model", "model": mm.dataset, "run": mm.run_iso, "forecast": future, "text": text}

    def _cross_check(self, mm: ModelMoment) -> dict | None:
        """Open-Meteo's own snowfall at the summit's model cell, for comparison only: it belongs
        to the cell's mean height, so it misses snow above it."""
        try:
            fy, fx = CYPRUS.index(OLYMPOS[2], OLYMPOS[3])
            t = _bilinear(mm.temp, fy, fx)
            p = _bilinear(mm.precip, fy, fx)
            h = _bilinear(_fill(mm.height), fy, fx) if mm.height is not None else None
        except Exception:  # noqa: BLE001
            return None
        if h is None or p < rule.PRECIP_MIN_MM_H:
            return None
        return {"kind": "cross_check", "model_ground_m": _r(h, 0), "model_temperature_c": _r(t),
                "text": (f"The model's own cell over the summit sits at {h:,.0f} m, at {t:.1f} °C there: the snow "
                         f"on the summit ({ELEVATION_M['olympos']:,.0f} m) comes from moving the air up to the real "
                         "ground, which a model's own snowfall at its cell's height misses")}

    def _where(self, fine: Fine | None, measured: list[Station]) -> str:
        pts = []
        if fine is not None and fine.snowing.any():
            yy, xx = np.nonzero(fine.snowing)
            pts = list(zip(fine.lat[yy], fine.lon[xx]))
        pts += [(s.lat, s.lon) for s in measured]
        if not pts:
            return "the island"
        if any(_km(la, lo, OLYMPOS[2], OLYMPOS[3]) <= TROODOS_KM for la, lo in pts):
            return "Troodos"
        if any(la >= 35.2 for la, _ in pts):
            return "the Kyrenia range"
        return "the hills"

    def _mask(self, fine: Fine | None, measured: list[Station]) -> dict | None:
        """The snowing ground for the flakes, on the terrain lattice, cropped to where snow falls:
        what falls as cm of snow an hour (times 100; snow only at or above the snow line), the
        height above the snow line (m; snow where it is 0 or more, so the page draws the edge
        between points along the terrain), the ground (m) and the wind at 10 m (m/s, times 10,
        east and north). Rows run north to south."""
        if fine is None:
            g = self._geo()
            shape = g["ground"].shape
            rate = np.zeros(shape)
            above = np.full(shape, float(ABOVE_FLOOR_M))
            u = np.zeros(shape)
            v = np.zeros(shape)
            lat, lon, ground, land = g["lat"], g["lon"], g["ground"], g["land"]
        else:
            # What falls, as snow: the edge is the snow line's (above), not where the rate stops.
            falls = fine.land & (fine.precip >= rule.PRECIP_MIN_MM_H)
            rate, above = np.where(falls, fine.precip * rule.SNOW_CM_PER_MM, 0.0), fine.above.copy()
            u, v, lat, lon, ground, land = fine.u, fine.v, fine.lat, fine.lon, fine.ground, fine.land
        # A station measuring snow brings it to the ground around it, up from its own snow line,
        # where the model has none.
        for s in measured:
            if s.dew_c is None:
                continue
            # The station measures snow on its own ground, whatever its wet bulb says.
            line = min(self._station_line(s), s.ground_m - 10)
            la, lo = np.meshgrid(lat, lon, indexing="ij")
            d = np.hypot((la - s.lat) * 111.2, (lo - s.lon) * 111.2 * math.cos(math.radians(s.lat)))
            near = (d <= 12) & land
            r = (s.precip_1h_mm or 0) * rule.SNOW_CM_PER_MM * np.clip((12 - d) / 4, 0, 1)
            rate = np.where(near, np.maximum(rate, r), rate)
            above = np.where(near, np.maximum(above, ground - line), above)
        on = (rate > 0) & (above >= 0) & land
        if not on.any():
            return None
        on = (rate > 0) & (above > -250) & land
        if not on.any():
            return None
        yy, xx = np.nonzero(on)
        r0, r1 = max(0, int(yy.min()) - MASK_MARGIN), min(on.shape[0], int(yy.max()) + MASK_MARGIN + 1)
        c0, c1 = max(0, int(xx.min()) - MASK_MARGIN), min(on.shape[1], int(xx.max()) + MASK_MARGIN + 1)
        sl = (slice(r0, r1), slice(c0, c1))
        keep = land[sl]

        def ints(a, k, lo, hi):
            return np.clip(np.rint(np.where(keep, a[sl], 0) * k), lo, hi).astype(int).ravel().tolist()

        return {
            "version": MASK_VERSION,
            "bbox": [round(float(lon[c0]), 4), round(float(lat[r1 - 1]), 4), round(float(lon[c1 - 1]), 4),
                     round(float(lat[r0]), 4)],
            "step": FINE_STEP, "nx": int(c1 - c0), "ny": int(r1 - r0),
            "layout": "row 0 is the north edge; each value is at a lattice point (bbox holds the outermost points)",
            "rate_cm_h_x100": ints(rate, 100, 0, 2000),
            "above_m": np.clip(np.rint(np.where(keep, above[sl], ABOVE_FLOOR_M)), ABOVE_FLOOR_M, 4000).astype(int).ravel().tolist(),
            "ground_m": ints(ground, 1, 0, 3000),
            "wind_ms_x10": {"u": ints(u, 10, -600, 600), "v": ints(v, 10, -600, 600)},
            "snow_where": "rate > 0 and above_m >= 0",
        }

    def _trial(self, when: int, is_now: bool, future: bool, mask: bool) -> dict:
        """Snow laid over Troodos above 1,400 m, to see the flakes on a day without snow: the
        same shape as an answer, marked as a trial and never as the weather."""
        g = self._geo()
        lat, lon, ground, land = g["lat"], g["lon"], g["ground"], g["land"]
        la, lo = np.meshgrid(lat, lon, indexing="ij")
        d = np.hypot((la - OLYMPOS[2]) * 111.2, (lo - OLYMPOS[3]) * 111.2 * math.cos(math.radians(OLYMPOS[2])))
        line = 1400.0
        fall = np.clip((26 - d) / 10, 0, 1) * land
        rate = 1.6 * fall
        above = np.where(fall > 0, ground - line, float(ABOVE_FLOOR_M))
        u = np.full(ground.shape, 3.5)  # from the west-south-west, as winter snow comes
        v = np.full(ground.shape, 1.5)
        snowing = (rate > 0) & (above >= 0) & land
        fine = Fine(g["rows"], g["cols"], lat, lon, ground, land, rate / rule.SNOW_CM_PER_MM,
                    np.where(fall > 0, 1.0 - above * 0.0055, np.nan), above, np.where(snowing, rate, 0.0), u, v, snowing)
        places = []
        for pid, name, plat, plon in PLACES:
            pg = self.f.static.ground(plat, plon) or 0
            pd = _km(plat, plon, OLYMPOS[2], OLYMPOS[3])
            s = pg >= line and pd < 26
            places.append({"id": pid, "name": name, "lat": plat, "lon": plon, "elevation_m": _r(pg, 0),
                           "snowing": bool(s), "rate_cm_h": 1.6 if s else 0.0, "basis": "trial", "temperature_c": None})
        out = {"at": iso(when), "now": is_now, "forecast": future, "trial": True, "state": "snowing", "basis": "trial",
               "snow_line_m": int(line), "where": "Troodos", "summary": "Trying snow on Troodos above 1,400 m",
               "basis_words": "a trial to see the flakes, not the weather", "places": places,
               "evidence": [{"kind": "trial", "text": "A trial: snow laid over Troodos above 1,400 m at 1.6 cm an "
                                                      "hour. The weather itself is unchanged."}],
               "sources": ["terrain_tiles"], "model": None, "mask": None}
        if mask:
            out["mask"] = self._mask(fine, [])
        return out


def _run_words(run_iso: str) -> str:
    """'2026-12-05T06:00Z' -> '06:00 UTC on 5 Dec'."""
    try:
        d = datetime.fromisoformat(run_iso.replace("Z", "+00:00"))
    except ValueError:
        return run_iso
    return f"{d:%H:%M} UTC on {d.day} {d:%b}"


def _local(t: int) -> str:
    from chatbot.weather_forecast import TZ

    return datetime.fromtimestamp(t, tz=timezone.utc).astimezone(TZ).strftime("%Y-%m-%dT%H:%M")


def snow_of(fields, measured=None) -> Snow:
    """The fields service's snow (made on first use), with the stations when there are some."""
    s = getattr(fields, "snow_service", None)
    if s is None:
        s = Snow(fields, measured)
        fields.snow_service = s
    elif measured is not None and s.measured is None:
        s.measured = measured
    return s

