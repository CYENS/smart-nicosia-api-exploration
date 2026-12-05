"""The Cyprus Department of Meteorology's own WRF forecast on the forecast map.

The Department runs WRF-ARW over the island at about 2.5 km and publishes it as WMO WIS2 core
data (free and unrestricted, attribution requested): four GRIB1 files, overwritten in place
with each run (docs/forecast-fields.md, "Cyprus Met WRF"):

    WRF_MSLP.grb           sea level pressure, Pa
    WRF_T2m.grb            temperature at 2 m, K
    WRF_Precipitation.grb  grid scale and convective rain, mm since the run began (DWD's table 201)
    WRF_W10m.grb           wind at 10 m, u and v along the grid (a Mercator grid's x and y are
                           east and north, so they are the earth's)

A Mercator grid of 153 by 119 points, 3,110 m apart where the projection is true (the equator),
about 2.5 km over Cyprus, from 33.53 to 36.24 N and 31.28 to 35.53 E, row 0 at the north; every
3 hours to 120 hours; two runs a day, 00 and 12 UTC, written at about 06:10 and 18:10 UTC (seen
on 5 Dec 2026: 06:09 and 18:10).

**Where the points are.** eccodes places this grid 2.6 degrees too far north, so the coordinates
are worked out here from the corner points: longitudes evenly spaced from the west corner to the
east, latitudes evenly spaced in the Mercator ordinate ln(tan(pi/4 + lat/2)) from the north
corner to the south. The corners and the file's own spacing agree to a metre (3,110.9 m a row
and 3,110.3 m a column on GRIB1's 6,367.47 km sphere), and the night's temperature contrast
between land and sea lines up with the twin's land mask best with no shift at all (the test
`test_dom_wrf_coast_sits_on_the_coast`).

**Being gentle.** One conditional request an hour per file at most (If-None-Match and
If-Modified-Since, the settings' user agent), across processes: the time of the last poll is in
the dataset's state.json, read and written under the dataset's fetch lock. The four files are
kept as they came (`raw/`), so a run is put together even when only some of them changed.

**When something is off.** A file cut short (being written, or a broken download), files of
different runs (the Department halfway through writing a new run), or a run that lists other
steps than its siblings: the run is not taken, the last good run stays up with its age, and the
next hour tries again. A model is never replaced by another.

**What is left out.** The run's first frame (its analysis) holds a sea level pressure that
departs from its own next frame by more than 10 hPa over 200 points and up to 78 hPa over the
Taurus: the model has not settled. That frame's pressure is left out, so isobars start at 3 hours;
its wind, temperature and rain are kept. Rain over a step is the difference of two accumulations,
so the first frame has none, and a difference below zero (packing noise) counts as no rain. No
ground height is published with the run, so its temperature is the model's own at its 2.5 km
ground and is never moved to the real ground's height.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from chatbot.fields import cache, grib1, grids
from chatbot.fields.datasets import Dataset
from chatbot.fields.domains import DOMAINS, Domain
from chatbot.fields.read import Cube, RunInfo, iso, run_id
from chatbot.settings import ROOT

log = logging.getLogger(__name__)

BASE_URL = ("https://www.dom.org.cy/wis2/data/core/weather/prediction/forecast/short-range/"
            "deterministic/limited-area/")
FILES = ("WRF_MSLP.grb", "WRF_T2m.grb", "WRF_Precipitation.grb", "WRF_W10m.grb")
POLL_EVERY_S = 3600  # one conditional request an hour per file, at most
POLL_SLACK_S = 120  # a poll due on the hour may come a little early (the collector's tick)
STEP_S = 3 * 3600
UPDATE_INTERVAL_S = 12 * 3600  # 00 and 12 UTC runs (state.json's `seen` lists every one)
SEEN_KEEP = 240  # Last-Modified changes kept in state.json, for "is there a 12 UTC run?"
PRESSURE_JUMP_HPA = 10.0  # the analysis's pressure departs this far from its next frame
PRESSURE_RANGE_HPA = (940.0, 1070.0)  # no sea level pressure outside this is believed
TIMEOUT_S = 60.0
POINTS_FILE = ROOT / "data" / "forecast_static" / "dom_wrf_points.json"
SPHERE_M = 6_367_470.0  # GRIB1's earth (resolution flags bit 2 off)

# (table, parameter) -> our name, and how to make it our unit.
PARAMS: dict[tuple[int, int], tuple[str, Callable[[np.ndarray], np.ndarray]]] = {
    (2, 2): ("mslp", lambda a: a / 100.0),  # Pa to hPa
    (2, 11): ("t2m", lambda a: a - 273.15),  # K to degrees C
    (2, 33): ("u10", lambda a: a),
    (2, 34): ("v10", lambda a: a),
    (201, 102): ("rain_gsp", lambda a: a),  # DWD table 201: grid scale rain, mm
    (201, 113): ("rain_con", lambda a: a),  # DWD table 201: convective rain, mm
    (2, 61): ("rain_total", lambda a: a),  # WMO: total precipitation, should they switch
}
NEEDED = ("mslp", "t2m", "u10", "v10")


class RunIncomplete(Exception):
    """The files don't make one whole run yet. The message is safe to show."""


@dataclass
class Response:
    status: int
    headers: dict[str, str]  # names in lower case
    body: bytes = b""


Fetch = Callable[[str, dict[str, str]], Response]


def http_fetch(user_agent: str, timeout: float = TIMEOUT_S) -> Fetch:
    """GET with the given headers, over the repo's HTTP client; the body only on a 200."""

    def get(url: str, headers: dict[str, str]) -> Response:
        import httpx2 as httpx

        with httpx.Client(headers={"User-Agent": user_agent}, timeout=timeout,
                          follow_redirects=True) as client:
            r = client.get(url, headers=headers)
            body = r.content if r.status_code == 200 else b""
            return Response(r.status_code, {k.lower(): v for k, v in r.headers.items()}, body)

    return get


# -- the grid ----------------------------------------------------------------------------------------


def mercator_y(lat: np.ndarray | float) -> np.ndarray:
    return np.log(np.tan(np.pi / 4 + np.radians(np.asarray(lat, dtype=np.float64)) / 2))


def mercator_lat(y: np.ndarray | float) -> np.ndarray:
    return np.degrees(2 * np.arctan(np.exp(np.asarray(y, dtype=np.float64))) - np.pi / 2)


@dataclass(frozen=True)
class Axes:
    """Where a grid's rows and columns are: row 0 north, column 0 west."""
    lats: np.ndarray  # (nj,)
    lons: np.ndarray  # (ni,)
    kind: str  # mercator | latlon

    def fractional(self, lat: np.ndarray, lon: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Fractional (row, column) of points; outside the grid they fall below 0 or past the
        last index."""
        lat = np.asarray(lat, dtype=np.float64)
        lon = np.asarray(lon, dtype=np.float64)
        nj, ni = self.lats.size, self.lons.size
        fx = (lon - self.lons[0]) / (self.lons[-1] - self.lons[0]) * (ni - 1)
        if self.kind == "mercator":
            yn, ys = mercator_y(self.lats[0]), mercator_y(self.lats[-1])
            fy = (yn - mercator_y(lat)) / (yn - ys) * (nj - 1)
        else:
            fy = (self.lats[0] - lat) / (self.lats[0] - self.lats[-1]) * (nj - 1)
        return fy, fx


def axes(g: grib1.Grid) -> Axes:
    """The rows' latitudes and the columns' longitudes from the corner points."""
    lons = g.west + np.arange(g.ni) * (g.east - g.west) / (g.ni - 1)
    if g.kind == "mercator":
        yn, ys = mercator_y(g.north), mercator_y(g.south)
        lats = mercator_lat(yn - np.arange(g.nj) * (yn - ys) / (g.nj - 1))
    else:
        lats = g.north - np.arange(g.nj) * (g.north - g.south) / (g.nj - 1)
    return Axes(lats, lons, g.kind)


def spacing_m(g: grib1.Grid) -> tuple[float, float]:
    """The metres between rows and between columns where the projection is true to scale, as
    the corners imply them: for this grid they agree with the file's own Di and Dj."""
    rows = float((mercator_y(g.north) - mercator_y(g.south)) * SPHERE_M / (g.nj - 1))
    cols = float(np.radians(g.east - g.west) * SPHERE_M / (g.ni - 1))
    return rows, cols


def weights(ax: Axes, domain: Domain) -> grids.Weights:
    """Each lattice point drawn bilinearly from the four grid points around it; a point outside
    the grid gets no weight at all, so it has no data (coverage 0) and the field ends there
    rather than smearing its edge outwards."""
    la, lo = domain.mesh
    fy, fx = ax.fractional(la.ravel(), lo.ravel())
    nj, ni = ax.lats.size, ax.lons.size
    inside = (fy >= 0) & (fy <= nj - 1) & (fx >= 0) & (fx <= ni - 1)
    i0 = np.clip(np.floor(fy).astype(int), 0, nj - 2)
    j0 = np.clip(np.floor(fx).astype(int), 0, ni - 2)
    di = np.clip(fy - i0, 0.0, 1.0)
    dj = np.clip(fx - j0, 0.0, 1.0)
    idx = np.stack([i0 * ni + j0, i0 * ni + j0 + 1, (i0 + 1) * ni + j0, (i0 + 1) * ni + j0 + 1], -1)
    w = np.stack([(1 - di) * (1 - dj), (1 - di) * dj, di * (1 - dj), di * dj], -1)
    w = np.where(inside[:, None], w, 0.0)
    return grids.Weights(idx.astype(np.int32), w.astype(np.float32), (domain.ny, domain.nx))


def at_point(a: np.ndarray, ax: Axes, lat: float, lon: float) -> np.ndarray | None:
    """(frames, nj, ni) at one point, bilinear: (frames,), or None outside the grid."""
    fy, fx = (float(v) for v in ax.fractional(np.array(lat), np.array(lon)))
    nj, ni = ax.lats.size, ax.lons.size
    if not (0 <= fy <= nj - 1 and 0 <= fx <= ni - 1):
        return None
    i0, j0 = min(int(fy), nj - 2), min(int(fx), ni - 2)
    dy, dx = fy - i0, fx - j0
    q = a[:, i0:i0 + 2, j0:j0 + 2].astype(np.float64)
    w = np.array([[(1 - dy) * (1 - dx), (1 - dy) * dx], [dy * (1 - dx), dy * dx]])
    ok = ~np.isnan(q)
    s = (w[None] * ok).sum(axis=(1, 2))
    with np.errstate(invalid="ignore", divide="ignore"):
        v = (np.where(ok, q, 0.0) * w[None]).sum(axis=(1, 2)) / s
    return np.where(s > 1e-9, v, np.nan)


# -- one run -------------------------------------------------------------------------------------------


@dataclass
class Run:
    """One run of the WRF on its own grid: each quantity (frames, nj, ni) in our units."""
    reference: int  # epoch seconds, UTC
    frames: np.ndarray  # valid times, epoch seconds
    grid: grib1.Grid
    axes: Axes
    fields: dict[str, np.ndarray] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)

    @property
    def id(self) -> str:
        return run_id(self.reference)

    def rain_total(self) -> np.ndarray:
        """Rain since the run began, mm: (frames, nj, ni), 0 at the first frame."""
        if "rain_total" in self.fields:
            return self.fields["rain_total"]
        return self.fields["rain_gsp"] + self.fields["rain_con"]

    def rain_step(self) -> np.ndarray:
        """The rain over the step ending at each frame, mm: the difference of two accumulations,
        none below zero (packing noise); none at the first frame."""
        total = self.rain_total().astype(np.float64)
        out = np.full(total.shape, np.nan, dtype=np.float32)
        if total.shape[0] > 1:
            out[1:] = np.clip(np.diff(total, axis=0), 0.0, None)
        return out

    def rain_rate(self) -> np.ndarray:
        """The mean rain over the step ending at each frame, mm an hour."""
        hours = np.concatenate([[np.nan], np.diff(self.frames) / 3600.0])
        return (self.rain_step() / hours[:, None, None]).astype(np.float32)


def decode(files: dict[str, bytes]) -> Run:
    """The four files as one run. RunIncomplete when they don't make one: a file cut short, files
    of different runs, quantities with different steps, or a quantity missing."""
    series: dict[str, dict[int, np.ndarray]] = {}
    reference: dict[str, int] = {}
    grid: grib1.Grid | None = None
    for name in FILES:
        data = files.get(name)
        if not data:
            raise RunIncomplete(f"{name} is missing")
        try:
            msgs = grib1.messages(data)
        except grib1.GribError as e:
            raise RunIncomplete(f"{name}: {e}") from None
        for m in msgs:
            what = PARAMS.get((m.table, m.param))
            if what is None:
                continue
            key, unit = what
            ref = int(m.reference.timestamp())
            if reference.setdefault(name, ref) != ref:
                raise RunIncomplete(f"{name} holds two runs ({iso(reference[name])} and "
                                    f"{iso(ref)}): it is being written")
            if grid is None:
                grid = m.grid
            elif not grid.same_as(m.grid):
                raise RunIncomplete(f"{name} is on another grid than the other files")
            valid = ref + m.lead_s
            series.setdefault(key, {})[valid] = unit(m.values.astype(np.float64)).astype(np.float32)
    if grid is None:
        raise RunIncomplete("the files hold none of the quantities the map draws")
    refs = set(reference.values())
    if len(refs) > 1:
        said = ", ".join(f"{n.removeprefix('WRF_').removesuffix('.grb')} {iso(r)}"
                         for n, r in reference.items())
        raise RunIncomplete(f"the files are of different runs ({said}): the Department is writing "
                            "a new one")
    for key in NEEDED:
        if key not in series:
            raise RunIncomplete(f"the run has no {key}")
    if "rain_total" not in series and not {"rain_gsp", "rain_con"} <= series.keys():
        raise RunIncomplete("the run has no rain")
    steps = {k: tuple(sorted(v)) for k, v in series.items()}
    first = steps["t2m"]
    for k, s in steps.items():
        if s != first:
            raise RunIncomplete(f"{k} has {len(s)} steps and the temperature {len(first)}: a file "
                                "is being written")
    if len(first) < 2:
        raise RunIncomplete("the run has fewer than two steps")
    run = Run(refs.pop(), np.array(first, dtype=np.int64), grid, axes(grid))
    for k, v in series.items():
        run.fields[k] = np.stack([v[t] for t in first])
    _check_pressure(run)
    return run


def _check_pressure(run: Run) -> None:
    """Leave out sea level pressure nobody should believe: the analysis frame when it departs
    from the next frame by PRESSURE_JUMP_HPA over more than a few points (the model has not
    settled), and any value outside PRESSURE_RANGE_HPA."""
    p = run.fields["mslp"]
    lo, hi = PRESSURE_RANGE_HPA
    bad = (p < lo) | (p > hi)
    if bad.any():
        run.notes.append(f"{int(bad.sum())} sea level pressures outside {lo:g} to {hi:g} hPa "
                         "left out")
        p = np.where(bad, np.nan, p)
    if p.shape[0] > 1 and int(run.frames[0]) == run.reference:
        jump = np.abs(p[0] - p[1]) > PRESSURE_JUMP_HPA
        if jump.sum() > 10:
            p = p.copy()
            p[0] = np.nan
            run.notes.append(f"the first frame's sea level pressure left out: it departs from the "
                             f"next by more than {PRESSURE_JUMP_HPA:g} hPa at {int(jump.sum())} "
                             "points")
    run.fields["mslp"] = p.astype(np.float32)


# -- on the lattice ------------------------------------------------------------------------------------


def lattice_of(ds: Dataset) -> Domain:
    return DOMAINS[ds.lattice or "cyprus"]


def cube(run: Run, ds: Dataset, available: int, domain: Domain | None = None) -> Cube:
    """The run drawn on the dataset's lattice, as every other model's cube."""
    domain = domain or lattice_of(ds)
    w = weights(run.axes, domain)
    frames = run.frames
    info = RunInfo(ds.id, run.reference, available, UPDATE_INTERVAL_S, STEP_S, 0,
                   int(frames[-1]) + STEP_S, [int(t) for t in frames], "the Department's files", "")
    rows, cols = spacing_m(run.grid)
    out = Cube(ds.id, info, domain, frames,
               grid={"kind": run.grid.kind, "cells": run.grid.ni * run.grid.nj,
                     "native_res_km": ds.native_res_km, "shape": [run.grid.nj, run.grid.ni],
                     "corners": [run.grid.north, run.grid.west, run.grid.south, run.grid.east],
                     "spacing_m": [round(rows, 1), round(cols, 1)], "lattice": domain.id,
                     "step_deg": domain.step, "notes": run.notes},
               source="dom")
    parts = {
        "wind10m": [run.fields["u10"], run.fields["v10"]],
        "temp2m": [run.fields["t2m"]],
        "precip": [run.rain_rate()],
        "precip_accum": [run.rain_total()],
        "mslp": [run.fields["mslp"]],
    }
    flat = lambda a: a.reshape(a.shape[0], -1)  # noqa: E731
    for var in ds.recipes:
        lattices = [grids.regrid(flat(p), w) for p in parts[var]]
        keys = [var] if len(lattices) == 1 else [f"{var}__u", f"{var}__v"]
        for k, (lat, _) in zip(keys, lattices):
            out.fields[k] = lat
        cov = lattices[0][1]
        if (cov < 255).any():
            out.coverage[var] = cov
        out.variables.append(var)
    return out


# -- the stations and airports, for the twin's memory ----------------------------------------------


AIRPORTS = (  # the island's airfields that aren't Department stations (LCLK and LCPH are)
    {"id": "airport-LCRA", "code": "LCRA", "name": "RAF Akrotiri", "lat": 34.5904, "lon": 32.9879},
    {"id": "airport-LCEN", "code": "LCEN", "name": "Ercan", "lat": 35.1547, "lon": 33.4961},
)


def points() -> list[dict]:
    """The points the run is kept at: every Department station, and the airfields."""
    try:
        return json.loads(POINTS_FILE.read_text("utf-8"))["points"]
    except (OSError, ValueError, KeyError):
        log.warning("no %s; the run is kept at the airfields only", POINTS_FILE)
        return [dict(p) for p in AIRPORTS]


def build_points(xml_path: Path) -> dict:
    """The points file from the Department's station XML (CyDoM.xml)."""
    from chatbot.environment.stations import met_id, parse_met

    stations, _ = parse_met(Path(xml_path).read_bytes(), reach_m=float("inf"))
    pts = [{"id": met_id(s.code), "code": s.code, "name": s.name, "lat": round(s.lat, 6),
            "lon": round(s.lon, 6)} for s in sorted(stations.values(), key=lambda s: s.code)]
    pts += [dict(p) for p in AIRPORTS]
    return {"about": "Where the Department of Meteorology's WRF run is kept in the twin's memory "
                     "(wrf_points): its weather stations, from CyDoM.xml, and the airfields. "
                     "Rebuild with python -m chatbot.fields.dom_wrf points <CyDoM.xml>.",
            "points": pts}


def point_rows(run: Run, pts: list[dict]) -> list[dict]:
    """The run at each point and frame, read bilinearly on its own grid: about 2,300 rows. Rain
    is the step's (the three hours before the frame) and the run's total so far."""
    step = run.rain_step()
    total = run.rain_total()
    out = []
    for p in pts:
        got = {k: at_point(a, run.axes, p["lat"], p["lon"]) for k, a in (
            ("temp_c", run.fields["t2m"]), ("wind_u_ms", run.fields["u10"]),
            ("wind_v_ms", run.fields["v10"]), ("mslp_hpa", run.fields["mslp"]),
            ("rain_mm", step), ("rain_total_mm", total))}
        if got["temp_c"] is None:
            continue
        for i, t in enumerate(run.frames):
            row = {"run": run.reference, "point": p["id"], "valid": int(t),
                   "lead_h": int((t - run.reference) // 3600), "lat": p["lat"], "lon": p["lon"]}
            for k, a in got.items():
                v = float(a[i])
                row[k] = None if np.isnan(v) else round(v, 2)
            out.append(row)
    return out


# -- fetching ------------------------------------------------------------------------------------------


def _raw_dir(ds: Dataset, base: Path) -> Path:
    return cache.dataset_dir(ds.id, base) / "raw"


def _write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


def refresh(fields, ds: Dataset, *, force: bool = False, fetch: Fetch | None = None,
            base_url: str = BASE_URL) -> dict:
    """Ask for the four files, conditionally, and keep a new run when they make one. The caller
    holds the dataset's fetch lock. Returns what happened: waiting (polled within the hour),
    current, fetched or incomplete; a failed request raises."""
    base = fields.base
    now = fields.now()
    state = cache.read_state(ds.id, base)
    since = now - float(state.get("polled_at") or 0)
    if not force and since < POLL_EVERY_S - POLL_SLACK_S:
        return {"dataset": ds.id, "status": "waiting",
                "note": f"asked {since / 60:.0f} minutes ago; once an hour at most"}
    fetch = fetch or http_fetch(fields.s.user_agent)
    raw = _raw_dir(ds, base)
    known: dict[str, dict] = dict(state.get("files") or {})
    started = time.monotonic()
    got: dict[str, bytes] = {}
    fresh: dict[str, dict] = {}
    requests = 0
    nbytes = 0
    seen = list(state.get("seen") or [])
    try:
        for name in FILES:
            kept = raw / name
            headers: dict[str, str] = {}
            k = known.get(name) or {}
            if kept.is_file() and not force:
                if k.get("etag"):
                    headers["If-None-Match"] = k["etag"]
                if k.get("last_modified"):
                    headers["If-Modified-Since"] = k["last_modified"]
            r = fetch(base_url + name, headers)
            requests += 1
            if r.status == 304 and kept.is_file():
                got[name] = kept.read_bytes()
                continue
            if r.status != 200:
                raise RunIncomplete(f"{name}: the Department's server answered {r.status}")
            nbytes += len(r.body)
            length = r.headers.get("content-length")
            plain = not r.headers.get("content-encoding")  # a compressed body is longer once read
            if plain and length and length.isdigit() and int(length) != len(r.body):
                raise RunIncomplete(f"{name} came {len(r.body)} bytes of {length}: cut short")
            got[name] = r.body
            info = {"etag": r.headers.get("etag"), "last_modified": r.headers.get("last-modified"),
                    "bytes": len(r.body), "at": iso(now)}
            fresh[name] = info
            if info["last_modified"] != k.get("last_modified"):
                seen.append({"file": name, "last_modified": info["last_modified"], "at": iso(now)})
                log.info("Cyprus Met WRF: %s Last-Modified %s", name, info["last_modified"])
    finally:
        cache.write_state(ds.id, base, polled_at=now, seen=seen[-SEEN_KEEP:])
    stats = {"requests": requests, "bytes": nbytes, "seconds": round(time.monotonic() - started, 2)}
    kept_runs = cache.runs(ds.id, base)
    if not fresh and kept_runs and not force:
        return {"dataset": ds.id, "status": "current", "run": kept_runs[0], **stats}
    run = decode(got)  # RunIncomplete keeps the last good run
    # Each new file that makes up a whole run is kept, with its ETag for the next hour's ask.
    for name, info in fresh.items():
        _write(raw / name, got[name])
        known[name] = info
    cache.write_state(ds.id, base, files=known)
    if kept_runs and kept_runs[0] >= run.id and not force:
        return {"dataset": ds.id, "status": "current", "run": kept_runs[0], **stats}
    available = _available(known, run.reference, now)
    c = cube(run, ds, available)
    c.stats = {**stats, "seconds": round(time.monotonic() - started, 2)}
    folder = cache.write(c, {**fields._manifest(ds, c, "dom"),
                             "files": {n: known.get(n) for n in FILES}, "notes": run.notes}, base)
    rows = point_rows(run, points())
    (folder / "points.json").write_text(json.dumps({"run": iso(run.reference), "rows": rows},
                                                   separators=(",", ":")), encoding="utf-8")
    log.info("Cyprus Met WRF: run %s, %d frames, %d requests, %.0f KB", run.id, len(run.frames),
             requests, nbytes / 1024)
    return {"dataset": ds.id, "status": "fetched", "run": run.id, **c.stats}


def _available(files: dict[str, dict], reference: int, now: float) -> int:
    """When the run was complete on the Department's server: its newest file's Last-Modified."""
    from email.utils import parsedate_to_datetime

    times = []
    for info in files.values():
        try:
            times.append(int(parsedate_to_datetime(info["last_modified"]).timestamp()))
        except (TypeError, ValueError, KeyError):
            pass
    return max(times) if times else int(now)


def kept_points(dataset: str, run: str, base: Path | None = None) -> list[dict]:
    """The point rows written with a kept run (for the collector's archive)."""
    try:
        data = json.loads((cache.dataset_dir(dataset, base) / run / "points.json")
                          .read_text("utf-8"))
        return data.get("rows") or []
    except (OSError, ValueError):
        return []


# -- a point, for the spot table later ----------------------------------------------------------------


def series_at(fields, lat: float, lon: float, model: str = "dom_wrf") -> dict:
    """Every frame of the kept run at a point, as the map draws it (bilinear on the lattice):
    temperature, wind, rain over each step and pressure. For a WRF column in the spot table;
    nothing calls the Department."""
    from chatbot.fields.derive import direction_from, speed
    from chatbot.fields.service import Unknown

    ds = fields.by_id[model]
    run, m = fields._run(ds.id)
    d = lattice_of(ds)
    if not d.contains(lat, lon):
        raise Unknown(f"{lat:.4f}, {lon:.4f} is outside the {ds.short} box")
    fy, fx = d.index(lat, lon)
    frames = fields._array(ds.id, run, "frames")

    def col(key: str) -> list[float | None]:
        a = fields._array(ds.id, run, key)
        if a is None:
            return [None] * len(frames)
        from chatbot.fields.service import _bilinear

        out = []
        for i in range(len(frames)):
            v = _bilinear(a[i], fy, fx)
            out.append(None if np.isnan(v) else round(float(v), 2))
        return out

    u, v = col("wind10m__u"), col("wind10m__v")
    wind = [None if a is None or b is None else round(float(speed(np.array(a), np.array(b))), 2)
            for a, b in zip(u, v)]
    frm = [None if a is None or b is None else round(float(direction_from(np.array(a), np.array(b))))
           for a, b in zip(u, v)]
    return {"model": ds.id, "model_label": ds.short, "run": m["run"], "lat": lat, "lon": lon,
            "times": [iso(int(t)) for t in frames], "temp_c": col("temp2m"),
            "wind_ms": wind, "wind_from_deg": frm, "rain_mm_h": col("precip"),
            "rain_total_mm": col("precip_accum"), "mslp_hpa": col("mslp"),
            "credit": ds.credit}


def main(argv: list[str] | None = None) -> int:
    import sys

    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) == 2 and args[0] == "points":
        POINTS_FILE.write_text(json.dumps(build_points(Path(args[1])), indent=1,
                                          ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"wrote {POINTS_FILE}")
        return 0
    if args[:1] == ["poll"]:
        from chatbot.fields.datasets import BY_ID
        from chatbot.fields.service import Fields
        from chatbot.settings import load_settings

        r = Fields(load_settings(), background=False).refresh(BY_ID["dom_wrf"].id)
        print(json.dumps(r, indent=1))
        return 0
    print("usage: python -m chatbot.fields.dom_wrf points <CyDoM.xml> | poll")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
