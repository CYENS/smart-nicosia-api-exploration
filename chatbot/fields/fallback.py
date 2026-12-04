"""When the bucket fails: the default model from Open-Meteo's public API, under a daily cap.

The public API is charged per cell: `bounding_box` returns every native cell in a box, each
costing max(1, variables / 10 * max(1, days / 14)) calls. So the fallback asks for the island
box only (about 490 of ECMWF's 9 km cells), ten variables and seven days: about 490 calls, under
the API's 600 a minute, and at most `cap` a day (1,500 unless CHATBOT_FIELDS_FALLBACK_CAP says
otherwise), counted in a small file shared by every process. It runs only for the default model,
only when the bucket failed and the kept run is overdue, and its run is labelled as estimated:
the API doesn't say which run it served. Never the 0.05 degree lattice through the public API:
that would spend the whole free day (docs/weather-research/data-sources.md, 3.3).
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from chatbot.fields import derive, grids
from chatbot.fields.datasets import Dataset
from chatbot.fields.domains import Domain
from chatbot.fields.read import Cube, RunInfo, frames_from_steps, iso
from chatbot.settings import Settings

ISLAND = Domain("island", "The island", 32.0, 34.4, 34.8, 35.8, 0.05)
DAILY_CAP = 1500
DAYS = 7
HOURLY = ("temperature_2m", "dew_point_2m", "wind_speed_10m", "wind_direction_10m",
          "wind_gusts_10m", "precipitation", "cloud_cover", "pressure_msl", "cape", "visibility")
LATENCY_S = 7 * 3600  # a run is served about this long after it starts (ECMWF: 6.5 hours)
_lock = threading.Lock()


class FallbackRefused(Exception):
    """The fallback would spend more than the day's cap."""


def api_model(ds: Dataset) -> str:
    """The public API's name for the dataset's model (the provider's `open_meteo_model`)."""
    from chatbot.weather_forecast import PROVIDERS_BY_ID

    spec = PROVIDERS_BY_ID.get(ds.provider or "")
    return (spec.open_meteo_model if spec and spec.open_meteo_model else ds.id)


def cost(cells: int, variables: int = len(HOURLY), days: int = DAYS) -> float:
    """What a bounding_box request costs in calls (Open-Meteo's docs/api-rate-limiting.md)."""
    return cells * max(1.0, variables / 10 * max(1.0, days / 14))


class Fallback:
    def __init__(self, settings: Settings, base: Path, fetch: Callable[..., object] | None = None,
                 now: Callable[[], float] = time.time, cap: int | None = None):
        from chatbot.web import get_json

        self.s = settings
        self.base = base
        self.fetch = fetch or get_json
        self.now = now
        self.cap = cap if cap is not None else int(os.environ.get("CHATBOT_FIELDS_FALLBACK_CAP")
                                                   or DAILY_CAP)

    @property
    def path(self) -> Path:
        return self.base / "fallback_budget.json"

    def budget(self) -> dict:
        today = datetime.fromtimestamp(self.now(), tz=timezone.utc).strftime("%Y-%m-%d")
        try:
            b = json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            b = {}
        if b.get("day") != today:
            b = {"day": today, "spent": 0.0, "requests": 0}
        return {**b, "cap": self.cap}

    def _spend(self, calls: float) -> dict:
        with _lock:
            b = self.budget()
            b["spent"] = round(float(b["spent"]) + calls, 1)
            b["requests"] = int(b.get("requests", 0)) + 1
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(f".{os.getpid()}.tmp")
            tmp.write_text(json.dumps({k: b[k] for k in ("day", "spent", "requests")}) + "\n",
                           encoding="utf-8")
            os.replace(tmp, self.path)
            return b

    def cells(self, ds: Dataset) -> int:
        """How many of the model's cells the island box holds (what the request will cost)."""
        if ds.grid_kind == "gaussian":
            return grids.gaussian('REMARK["Reduced Gaussian Grid O1280"]', 6599680, ISLAND,
                                  margin=0.0).n
        return int(((ISLAND.north - ISLAND.south) / 0.1 + 1) * ((ISLAND.east - ISLAND.west) / 0.1 + 1))

    def cube(self, ds: Dataset, domain: Domain) -> Cube:
        n = self.cells(ds)
        calls = cost(n)
        with _lock:
            b = self.budget()
            if b["spent"] + calls > self.cap:
                raise FallbackRefused(
                    f"the public API fallback would spend {calls:.0f} calls; {b['spent']:.0f} of "
                    f"today's {self.cap} are spent")
        self._spend(calls)  # charged whether or not it answers
        started = time.monotonic()
        raw = self.fetch(self.s.open_meteo_url, user_agent=self.s.user_agent, timeout=60, params={
            "bounding_box": f"{ISLAND.south},{ISLAND.west},{ISLAND.north},{ISLAND.east}",
            "hourly": ",".join(HOURLY),
            "models": api_model(ds),
            "forecast_days": DAYS,
            "timeformat": "unixtime",
            "wind_speed_unit": "ms",
            "timezone": "GMT",
        })
        return self._cube(ds, domain, raw, time.monotonic() - started, calls)

    def _cube(self, ds: Dataset, domain: Domain, raw, seconds: float, calls: float) -> Cube:
        rows = raw if isinstance(raw, list) else [raw]
        rows = [r for r in rows if isinstance(r, dict) and r.get("hourly")]
        if not rows:
            raise ValueError("the public API returned no cells")
        times = np.asarray(rows[0]["hourly"]["time"], dtype=np.int64)
        lat = np.array([float(r["latitude"]) for r in rows])
        lon = np.array([float(r["longitude"]) for r in rows])
        elev = np.array([float(r.get("elevation") or 0.0) for r in rows], dtype=np.float32)

        def series(name: str) -> np.ndarray:
            return np.array([[np.nan if x is None else x for x in r["hourly"].get(name) or
                              [None] * times.size] for r in rows], dtype=np.float32)

        now = self.now()
        init = int((now - LATENCY_S) // 21600 * 21600)
        frames = [t for t in frames_from_steps(init, ds.steps, int(times[-1]) + 3600)
                  if t in set(times.tolist())]
        f = np.asarray(frames, dtype=np.int64)
        info = RunInfo(ds.id, init, init + LATENCY_S, 21600, 3600, 0, int(times[-1]) + 3600,
                       frames, "the model's steps (run estimated by the public API fallback)", "")
        g = grids.scattered(lat, lon, domain, "points")
        w = g.weights(domain)
        keep = np.isin(np.arange(lat.size), np.concatenate([np.arange(*r.flat) for r in g.reads]))
        sel = np.where(keep)[0]
        at = lambda a: derive.at_frames(a[sel], times, f)  # noqa: E731
        s = {name: series(name) for name in HOURLY}
        spd, frm = at(s["wind_speed_10m"]), at(s["wind_direction_10m"])
        tu, tv = derive.toward(frm)
        t2, td = at(s["temperature_2m"]), at(s["dew_point_2m"])
        parts = {
            "wind10m": [tu * spd, tv * spd],
            "gust10m": [at(s["wind_gusts_10m"])],
            "temp2m": [t2],
            "dew2m": [td],
            "feels2m": [derive.apparent_temperature(t2, derive.relative_humidity(t2, td), spd)],
            "visibility": [at(s["visibility"])],
            "precip": [derive.mean_over_steps(s["precipitation"][sel], times, f, 3600)],
            "precip_accum": [derive.accumulated(s["precipitation"][sel], times, f, init)],
            "cloud": [at(s["cloud_cover"])],
            "mslp": [at(s["pressure_msl"])],
            "cape": [at(s["cape"])],
        }
        cube = Cube(ds.id, info, domain, f, source="api",
                    grid={"kind": "points", "cells": int(sel.size), "native_res_km": ds.native_res_km,
                          "box": [ISLAND.west, ISLAND.south, ISLAND.east, ISLAND.north]})
        for var, arrays in parts.items():
            lattices = [grids.regrid(a.T, w) for a in arrays]
            keys = [var] if len(arrays) == 1 else [f"{var}__u", f"{var}__v"]
            for k, (lat_a, _) in zip(keys, lattices):
                cube.fields[k] = lat_a
            if (lattices[0][1] < 255).any():
                cube.coverage[var] = lattices[0][1]
            cube.variables.append(var)
        h, _ = grids.regrid(elev[sel][None, :], w)
        cube.height = grids.fill_nearest(h)[0]
        cube.stats = {"seconds": round(seconds, 2), "requests": 1, "calls": round(calls, 1),
                      "fetched": iso(now)}
        return cube
