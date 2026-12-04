"""Reading one run of a dataset from the bucket, drawn on a domain's lattice.

The bucket's time series files (`data/<dataset>/<variable>/chunk_<n>.om`) hold every cell for
a block of `chunk_time_length` steps, the newest run merged in, and Open-Meteo fills the hours
between a model's 3 and 6 hourly steps on write. So the frames are taken from the run's own
valid times (`data_spatial/<dataset>/latest.json`, when it describes the same run as
`static/meta.json`; else the model's step table), and every other hour is used only to make
rain over a step and since the run began.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from chatbot.fields import derive, grids
from chatbot.fields.datasets import Dataset, sources_of
from chatbot.fields.domains import Domain
from chatbot.fields.variables import BY_ID as VARIABLES

log = logging.getLogger(__name__)


def epoch(iso: str) -> int:
    s = iso.strip().replace("Z", "+00:00")
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def iso(t: int | float) -> str:
    return datetime.fromtimestamp(int(t), tz=timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def run_id(t: int) -> str:
    return datetime.fromtimestamp(int(t), tz=timezone.utc).strftime("%Y%m%d%H")


@dataclass
class RunInfo:
    dataset: str
    init: int
    available: int
    update_interval_s: int
    step_s: int
    chunk_len: int
    data_end: int
    frames: list[int]
    frames_from: str  # "latest.json" or "the model's steps"
    wkt: str

    @property
    def id(self) -> str:
        return run_id(self.init)


def frames_from_steps(init: int, steps: tuple[tuple[int, int], ...], end: int) -> list[int]:
    """The valid times of a model's step table: ((90, 1), (144, 3)) is every hour to 90 hours,
    then 93, 96 and on every 3 hours to 144."""
    out: list[int] = []
    last: int | None = None
    for until, every in steps:
        lead = 0 if last is None else last + every
        while lead <= until:
            t = init + lead * 3600
            if t >= end:
                return out
            out.append(t)
            last = lead
            lead += every
    return out


def run_info(ds: Dataset, meta: dict, latest: dict | None) -> RunInfo:
    init = int(meta["last_run_initialisation_time"])
    step = int(meta["temporal_resolution_seconds"])
    end = int(meta.get("data_end_time") or init + 400 * 3600)
    frames: list[int] = []
    origin = "the model's steps"
    if latest and latest.get("valid_times") and epoch(latest.get("reference_time", "1970-01-01")) == init:
        frames = sorted(epoch(t) for t in latest["valid_times"])
        origin = "latest.json"
    if not frames:
        frames = frames_from_steps(init, ds.steps, end)
    frames = [t for t in frames if t < end and t % step == 0]
    return RunInfo(ds.id, init, int(meta.get("last_run_availability_time") or init),
                   int(meta.get("update_interval_seconds") or 21600), step,
                   int(meta["chunk_time_length"]), end, frames, origin, meta.get("crs_wkt", ""))


@dataclass
class Cube:
    """One run on one lattice. A scalar is fields[var] (frames, ny, nx); a vector is
    fields[var + "__u"] and fields[var + "__v"]. coverage[var] is (frames, ny, nx) uint8, absent
    where every cell had data."""

    dataset: str
    run: RunInfo
    domain: Domain
    frames: np.ndarray
    fields: dict[str, np.ndarray] = field(default_factory=dict)
    coverage: dict[str, np.ndarray] = field(default_factory=dict)
    variables: list[str] = field(default_factory=list)
    height: np.ndarray | None = None  # the model's ground on the lattice, metres
    grid: dict = field(default_factory=dict)
    stats: dict = field(default_factory=dict)
    source: str = "bucket"


async def _open(bucket, key: str):
    from omfiles import OmFileReaderAsync

    try:
        return await OmFileReaderAsync.from_fsspec(bucket, key)
    except FileNotFoundError:
        raise
    except OSError as e:  # omfiles wraps the bucket's errors
        if "FileNotFound" in str(e) or "No such file" in str(e) or key in str(e):
            raise FileNotFoundError(key) from None
        raise


async def _read_cells(reader, g: grids.SourceGrid, time: slice | None) -> np.ndarray:
    shape = tuple(reader.shape)
    parts = await asyncio.gather(*(reader.read_array(r.selection(shape, time)) for r in g.reads))
    nt = (time.stop - time.start) if time is not None else 1
    return np.concatenate([np.asarray(p, dtype=np.float32).reshape(r.count, nt)
                           for p, r in zip(parts, g.reads)], axis=0)


async def source_grid(bucket, ds: Dataset, domain: Domain, info: RunInfo, sample_key: str,
                      coords: tuple[np.ndarray, np.ndarray] | None = None) -> grids.SourceGrid:
    kind = grids.wkt_kind(info.wkt) if info.wkt else ds.grid_kind
    if kind == "icon":
        if coords is None:
            raise ValueError("an ICON grid needs its cells' coordinates")
        return grids.scattered(coords[0], coords[1], domain, "icon")
    reader = await _open(bucket, sample_key)
    shape = tuple(reader.shape)
    if kind == "gaussian":
        return grids.gaussian(info.wkt, int(np.prod(shape[:-1])), domain)
    return grids.regular(info.wkt, shape[:2], domain)


async def icon_coordinates(bucket, ds: Dataset, keep: Path | None = None
                           ) -> tuple[np.ndarray, np.ndarray]:
    """Every ICON cell's latitude and longitude, from the dataset's static/coordinates.om (a
    group of `lat` and `lon`, each (1, cells)). Its 400 cell chunks would take two thousand
    range requests, so the file (4.7 MB) is fetched whole, once, and kept in `keep`."""
    from omfiles import OmFileReader

    local = keep / "coordinates.om" if keep else None
    if local is None or not local.is_file():
        data = await bucket._cat_file(f"data/{ds.id}/static/coordinates.om")
        if local is None:
            import tempfile

            local = Path(tempfile.mkdtemp()) / "coordinates.om"
        local.parent.mkdir(parents=True, exist_ok=True)
        tmp = local.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(local)
    r = OmFileReader(str(local))
    try:
        names = {r.get_child_by_index(i).name: i for i in range(r.num_children)}
        out = []
        for want in (("lat", "latitude"), ("lon", "longitude")):
            name = next((n for n in want if n in names), None)
            if name is None:
                raise ValueError(f"ICON coordinates have no {want[0]} (children: {sorted(names)})")
            c = r.get_child_by_name(name)
            out.append(np.asarray(c.read_array(tuple(slice(0, n) for n in c.shape))).ravel())
        return out[0], out[1]
    finally:
        r.close()


async def read_series(bucket, ds: Dataset, name: str, g: grids.SourceGrid, info: RunInfo,
                      times: np.ndarray) -> np.ndarray:
    """One of the dataset's variables at every cell and series time: (cells, len(times))."""
    out = np.full((g.n, times.size), np.nan, dtype=np.float32)
    span = info.chunk_len * info.step_s
    first, last = int(times[0]), int(times[-1])

    async def chunk(c: int) -> None:
        lo, hi = max(first, c * span), min(last, (c + 1) * span - info.step_s)
        if hi < lo:
            return
        key = f"data/{ds.id}/{name}/chunk_{c}.om"
        try:
            reader = await _open(bucket, key)
        except FileNotFoundError:
            log.info("%s is not in the bucket yet", key)
            return
        t0, t1 = (lo - c * span) // info.step_s, (hi - c * span) // info.step_s + 1
        nt = int(reader.shape[-1])
        t1 = min(t1, nt)
        if t1 <= t0:
            return
        cells = await _read_cells(reader, g, slice(int(t0), int(t1)))
        a = (lo - first) // info.step_s
        out[:, a:a + cells.shape[1]] = cells

    await asyncio.gather(*(chunk(c) for c in range(first // span, last // span + 1)))
    return out


async def read_heights(bucket, ds: Dataset, g: grids.SourceGrid, domain: Domain) -> np.ndarray | None:
    """The model's ground height (static/HSURF.om) drawn on the lattice, or None."""
    try:
        reader = await _open(bucket, f"data/{ds.id}/static/HSURF.om")
    except FileNotFoundError:
        return None
    cells = await _read_cells(reader, g, None)
    cells = np.where(cells < -500, 0.0, cells)  # ECMWF marks the sea -999: its ground is the sea
    lattice, _ = grids.regrid(cells.T, g.weights(domain))
    return grids.fill_nearest(lattice)[0]


async def model_ground(bucket, ds: Dataset, domain: Domain,
                       coords: tuple[np.ndarray, np.ndarray] | None = None) -> np.ndarray:
    """The model's ground on the lattice, read on its own (for `python -m chatbot.fields.static
    build`): the grid from its meta.json and the shape of HSURF.om itself."""
    meta = await bucket.get_json(f"data/{ds.id}/static/meta.json")
    wkt = meta.get("crs_wkt", "")
    kind = grids.wkt_kind(wkt)
    if kind == "icon":
        lat, lon = coords or await icon_coordinates(bucket, ds)
        g = grids.scattered(lat, lon, domain, "icon")
    else:
        reader = await _open(bucket, f"data/{ds.id}/static/HSURF.om")
        shape = tuple(reader.shape)
        g = (grids.gaussian(wkt, int(np.prod(shape)), domain) if kind == "gaussian"
             else grids.regular(wkt, shape[-2:], domain))
    h = await read_heights(bucket, ds, g, domain)
    if h is None:
        raise FileNotFoundError(f"data/{ds.id}/static/HSURF.om")
    return h


def in_units(name: str, a: np.ndarray) -> np.ndarray:
    """A source variable in the unit our variable has: the bucket keeps sea level pressure in
    pascals (the API serves hectopascals), so a pressure above 2,000 is divided by 100."""
    if name == "pressure_msl" and a.size and np.nanmedian(a) > 2000:
        return (a / 100.0).astype(np.float32)
    return a


def _recipe(ds: Dataset, var: str, series: dict[str, np.ndarray], times: np.ndarray,
            frames: np.ndarray, info: RunInfo) -> list[np.ndarray]:
    r = ds.recipes[var]
    at = lambda name: in_units(name, derive.at_frames(series[name], times, frames))  # noqa: E731
    if r.how == "direct":
        return [at(r.sources[0])]
    if r.how == "vector":
        return [at(r.sources[0]), at(r.sources[1])]
    if r.how == "toward":
        u, v = derive.toward(at(r.sources[0]))
        return [u, v]
    if r.how == "dew_from_rh":
        return [derive.dew_point(at(r.sources[0]), at(r.sources[1]))]
    if r.how == "feels":
        t, hum, u, v = (at(s) for s in r.sources[:4])
        rh = derive.relative_humidity(t, hum) if r.sources[1].startswith("dew") else hum
        sw = at(r.sources[4]) if len(r.sources) > 4 else None
        return [derive.apparent_temperature(t, rh, derive.speed(u, v), sw)]
    if r.how == "rate":
        return [derive.mean_over_steps(series[r.sources[0]], times, frames, info.step_s)]
    if r.how == "accum":
        return [derive.accumulated(series[r.sources[0]], times, frames, info.init)]
    raise ValueError(f"unknown recipe {r.how}")


async def read_cube(bucket, ds: Dataset, domain: Domain, info: RunInfo,
                    variables: list[str] | None = None,
                    coords: tuple[np.ndarray, np.ndarray] | None = None,
                    heights: np.ndarray | None = None) -> Cube:
    started = time.monotonic()
    want = [v for v in (variables or list(ds.recipes)) if v in ds.recipes]
    names = sources_of(ds, want)
    frames = np.asarray(info.frames, dtype=np.int64)
    if frames.size == 0:
        raise ValueError(f"the {ds.short} run of {iso(info.init)} lists no valid times")
    first = min(int(frames[0]), info.init)
    times = np.arange(first, int(frames[-1]) + info.step_s, info.step_s, dtype=np.int64)
    chunk = first // (info.chunk_len * info.step_s)
    g = await source_grid(bucket, ds, domain, info, f"data/{ds.id}/{names[0]}/chunk_{chunk}.om",
                          coords)
    tasks = [read_series(bucket, ds, n, g, info, times) for n in names]
    if heights is None and ds.heights:
        tasks.append(read_heights(bucket, ds, g, domain))
    got = await asyncio.gather(*tasks)
    series = dict(zip(names, got[:len(names)]))
    if heights is None and ds.heights:
        heights = got[-1]
    w = g.weights(domain)
    cube = Cube(ds.id, info, domain, frames, height=heights,
                grid={"kind": g.kind, "cells": g.n, "native_res_km": ds.native_res_km})
    for var in want:
        parts = _recipe(ds, var, series, times, frames, info)
        lattices = [grids.regrid(p.T, w) for p in parts]
        if all(np.isnan(lat).all() for lat, _ in lattices):
            log.info("%s has no %s in the box for the run of %s", ds.id, var, iso(info.init))
            continue
        keys = [var] if len(parts) == 1 else [f"{var}__u", f"{var}__v"]
        for k, (lat, _) in zip(keys, lattices):
            cube.fields[k] = lat
        cov = lattices[0][1]
        if (cov < 255).any():
            cube.coverage[var] = cov
        cube.variables.append(var)
    cube.stats = {"seconds": round(time.monotonic() - started, 2), "source_variables": len(names)}
    return cube


def variable_ok(var: str) -> bool:
    return var in VARIABLES
