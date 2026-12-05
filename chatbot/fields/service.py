"""The fields service: the catalogue, the strips and values at a point, from the cubes on disk.

The collector's `forecast_grids` job keeps the cubes fresh (it asks each dataset's meta.json
every 15 minutes and reads a run when one lands). A server running without the collector
(previews, a fresh worktree: CHATBOT_COLLECT=0) fetches for itself: a request that finds a
dataset with no run, or one overdue for a newer run, starts one fetch in the background, behind
a single flight lock shared with the collector, and the catalogue says "fetching" meanwhile.
Asking for strips and points never calls the bucket; it reads what is on disk.

When a source is down, the last good run stays up with its age, and after twice its update
interval it is marked stale. A model is never replaced by another without saying so: the
catalogue lists, per variable, which models have it, and the point names the model of every
value. A moment no run covers is unknown.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from pathlib import Path

import numpy as np

from chatbot.fields import aio, cache, grids, pack
from chatbot.fields.bucket import BASE as BUCKET_BASE
from chatbot.fields.bucket import BucketError, HttpBucket
from chatbot.fields.contours import public as lines_public
from chatbot.fields.datasets import BY_ID as DATASETS_BY_ID
from chatbot.fields.datasets import DATASETS, DEFAULT_MODEL, Dataset, models_for
from chatbot.fields.domains import CYPRUS, DOMAINS, Domain
from chatbot.fields.downscale import LAPSE_RATE_C_PER_M, downscale
from chatbot.fields.read import Cube, epoch, iso, read_cube, run_id, run_info
from chatbot.fields.variables import BY_ID as VARIABLES_BY_ID
from chatbot.fields.variables import VARIABLES, Variable
from chatbot.settings import Settings

log = logging.getLogger(__name__)

POLL_EVERY_S = 15 * 60  # the request path asks a dataset's meta.json this often at most
OVERDUE_GRACE_S = 45 * 60  # a new run is expected this long after the update interval
RETRY_AFTER_FAILURE_S = 120
STALE_AFTER_INTERVALS = 2
CREDIT = "Weather data by Open-Meteo.com, CC BY 4.0"
STRIP_URL = "/api/fields/{domain}/{var}/{day}.png?model={model}&run={run}"


def make_bucket(user_agent: str, base: str = BUCKET_BASE):
    """The bucket reader every fetch uses (the tests put an offline one here)."""
    return HttpBucket(user_agent, base)


class NotReady(Exception):
    """No run of the model is kept yet (one may be on its way)."""


class Unknown(LookupError):
    """What was asked for doesn't exist: a domain, a variable, a model, a run or a day."""


class Fields:
    def __init__(self, settings: Settings, *, base: Path | None = None,
                 bucket_factory: Callable[[], object] | None = None,
                 api_fetch: Callable[..., object] | None = None,
                 now: Callable[[], float] = time.time, background: bool = True,
                 datasets: tuple[Dataset, ...] = DATASETS, static=None,
                 dom_fetch: Callable[..., object] | None = None, dom_url: str | None = None):
        from chatbot.fields.fallback import Fallback
        from chatbot.fields.static import Static

        self.s = settings
        self._base = base
        self.bucket_factory = bucket_factory or (lambda: make_bucket(settings.user_agent))
        self.dom_fetch = dom_fetch  # the Department's files (dom_wrf.http_fetch when None)
        self.dom_url = dom_url  # where they are (dom_wrf.BASE_URL when None)
        self.now = now
        self.background = background
        self.datasets = datasets
        self.by_id = {d.id: d for d in datasets}
        self.arrays = cache.Arrays()
        self.fallback = Fallback(settings, self.base, fetch=api_fetch, now=now)
        self.static = static if static is not None else Static()
        self._lock = threading.Lock()
        self._queue: list[str] = []  # datasets waiting for the background fetcher, in order
        self._current: str | None = None
        self._worker: threading.Thread | None = None
        self._tried: dict[str, float] = {}
        self._resampled: dict[tuple, np.ndarray] = {}
        self.last_results: dict[str, dict] = {}

    @property
    def base(self) -> Path:
        return self._base or cache.root()

    # -- refreshing -------------------------------------------------------------------------------

    def refresh(self, dataset: str, *, force: bool = False,
                meta_fetch: Callable[[Dataset], dict] | None = None) -> dict:
        """Ask the bucket for the dataset's newest run and read it if it isn't kept yet
        (blocking). Returns what happened: current, fetched, fallback, busy or failed."""
        ds = self.by_id[dataset]
        lock = cache.Lock(ds.id, self.base)
        if not lock.acquire():
            return {"dataset": ds.id, "status": "busy"}
        started = self.now()
        try:
            cache.write_state(ds.id, self.base, fetching_since=started)
            try:
                if ds.fetcher == "dom":
                    result = self._refresh_dom(ds, force)
                else:
                    result = aio.run(self._refresh(ds, force, meta_fetch))
            except Exception as e:  # noqa: BLE001 - a failed fetch keeps the last good run
                log.warning("forecast fields: %s failed: %s", ds.id, e)
                result = {"dataset": ds.id, "status": "failed", "error": _words(e)}
                cache.write_state(ds.id, self.base, last_error=_words(e), last_error_at=started)
                if ds.id == DEFAULT_MODEL and isinstance(e, (BucketError, OSError)):
                    result = self._try_fallback(ds, result)
            else:
                if result["status"] in ("fetched", "current"):
                    cache.write_state(ds.id, self.base, last_error=None)
        finally:
            cache.write_state(ds.id, self.base, fetching_since=None)
            lock.release()
        self.last_results[ds.id] = result
        return result

    def _refresh_dom(self, ds: Dataset, force: bool) -> dict:
        """The Department of Meteorology's WRF (chatbot/fields/dom_wrf.py): its four files asked
        for conditionally, at most once an hour. Files that don't make a whole run yet leave the
        last good run up and say why."""
        from chatbot.fields import dom_wrf

        try:
            return dom_wrf.refresh(self, ds, force=force, fetch=self.dom_fetch,
                                   base_url=self.dom_url or dom_wrf.BASE_URL)
        except dom_wrf.RunIncomplete as e:
            log.info("forecast fields: %s not taken: %s", ds.id, e)
            cache.write_state(ds.id, self.base, last_error=_words(e), last_error_at=self.now())
            return {"dataset": ds.id, "status": "incomplete", "error": _words(e)}

    async def _refresh(self, ds: Dataset, force: bool,
                       meta_fetch: Callable[[Dataset], dict] | None) -> dict:
        async with self.bucket_factory() as bucket:
            meta = meta_fetch(ds) if meta_fetch else await bucket.get_json(
                f"data/{ds.id}/static/meta.json")
            init = int(meta["last_run_initialisation_time"])
            cache.write_state(ds.id, self.base, polled_at=self.now(), bucket_run=iso(init),
                              bucket_available=iso(int(meta.get("last_run_availability_time") or init)),
                              update_interval_s=int(meta.get("update_interval_seconds") or 21600))
            kept = cache.runs(ds.id, self.base)
            newest = cache.manifest(ds.id, kept[0], self.base) if kept else None
            if (not force and newest and kept[0] >= run_id(init)
                    and newest.get("source") == "bucket"):
                return {"dataset": ds.id, "status": "current", "run": kept[0]}
            try:
                latest = await bucket.get_json(f"data_spatial/{ds.id}/latest.json")
            except (FileNotFoundError, BucketError):
                latest = None
            info = run_info(ds, meta, latest)
            icon = grids.wkt_kind(info.wkt) == "icon" if info.wkt else ds.grid_kind == "icon"
            coords = await self._icon_coords(bucket, ds) if icon else None
            domain = CYPRUS
            heights = cache.heights(ds.id, domain.id, self.base) if ds.heights else None
            cube = await read_cube(bucket, ds, domain, info, coords=coords, heights=heights)
            if ds.heights and heights is None and cube.height is not None:
                cache.keep_heights(ds.id, domain.id, cube.height, self.base)
            stats = {**cube.stats, **bucket.stats.public()}
            cube.stats = stats
            cache.write(cube, self._manifest(ds, cube, "bucket"), self.base)
            log.info("forecast fields: %s run %s, %d frames, %d requests, %.0f KB in %.1f s",
                     ds.id, info.id, len(info.frames), stats["requests"], stats["bytes"] / 1024,
                     stats["seconds"])
            return {"dataset": ds.id, "status": "fetched", "run": info.id, **stats}

    async def _icon_coords(self, bucket, ds: Dataset):
        from chatbot.fields.read import icon_coordinates

        return await icon_coordinates(bucket, ds, cache.dataset_dir(ds.id, self.base))

    def _try_fallback(self, ds: Dataset, failed: dict) -> dict:
        kept = cache.runs(ds.id, self.base)
        newest = cache.manifest(ds.id, kept[0], self.base) if kept else None
        if newest and not self._overdue(newest):
            return {**failed, "fallback": "not needed: the kept run is not overdue yet"}
        try:
            cube = self.fallback.cube(ds, CYPRUS)
        except Exception as e:  # noqa: BLE001
            log.warning("forecast fields: the fallback for %s failed: %s", ds.id, e)
            return {**failed, "fallback": _words(e)}
        if newest and kept[0] > cube.run.id:
            return {**failed, "fallback": "the kept run is newer than the fallback's"}
        cache.write(cube, self._manifest(ds, cube, "api"), self.base)
        return {"dataset": ds.id, "status": "fallback", "run": cube.run.id, **cube.stats}

    def _manifest(self, ds: Dataset, cube: Cube, source: str) -> dict:
        frames = [int(t) for t in cube.frames]
        return {
            "dataset": ds.id,
            "label": ds.label,
            "run": iso(cube.run.init),
            "run_id": cube.run.id,
            "available_at": iso(cube.run.available),
            "fetched_at": iso(self.now()),
            "update_interval_s": cube.run.update_interval_s,
            "source": source,
            "run_estimated": source == "api",
            "frames": [iso(t) for t in frames],
            "frames_from": cube.run.frames_from,
            "days": {d: [iso(t) for t in ts] for d, ts in pack.days(frames).items()},
            "steps": pack.steps(frames),
            "domain": cube.domain.public(),
            "grid": cube.grid,
            "variables": cube.variables,
            "credit": ds.credit,
            "licence": ds.licence,
            "stats": cube.stats,
        }

    def _overdue(self, m: dict) -> bool:
        return self.now() > epoch(m["available_at"]) + int(m.get("update_interval_s") or 21600) \
            + OVERDUE_GRACE_S

    def fetching(self, dataset: str) -> bool:
        with self._lock:
            if dataset == self._current or dataset in self._queue:
                return True
        return cache.Lock(dataset, self.base).busy()

    def ensure(self, dataset: str) -> bool:
        """Queue a background fetch if the dataset has no run, or is overdue for a newer one and
        nobody asked the bucket lately. One background fetcher reads the queue a dataset at a
        time, in the catalogue's order (the default model first), so a first request never sets
        off every dataset at once. True while the dataset is queued or being fetched."""
        if self.fetching(dataset):
            return True
        kept = cache.runs(dataset, self.base)
        now = self.now()
        state = cache.read_state(dataset, self.base)
        ds = self.by_id.get(dataset)
        if ds is not None and ds.fetcher == "dom":
            # The Department's files: asked for at most once an hour, run or no run (a run that
            # comes at 12 UTC, if there is one, is seen within the hour).
            from chatbot.fields.dom_wrf import POLL_EVERY_S as DOM_POLL_S

            due = now - float(state.get("polled_at") or 0) > DOM_POLL_S
        elif kept:
            m = cache.manifest(dataset, kept[0], self.base) or {}
            due = (m.get("source") != "bucket" or self._overdue(m)) and \
                now - float(state.get("polled_at") or 0) > POLL_EVERY_S
        else:
            due = True
        with self._lock:
            if due and now - self._tried.get(dataset, 0) < RETRY_AFTER_FAILURE_S:
                due = False
            if not due or not self.background:
                return False
            self._tried[dataset] = now
            self._queue.append(dataset)
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._work, name="forecast-fields",
                                                daemon=True)
                self._worker.start()
        return True

    def _work(self) -> None:
        while True:
            with self._lock:
                if not self._queue:
                    self._current = None
                    return
                self._current = self._queue.pop(0)
                dataset = self._current
            try:
                self.refresh(dataset)
            except Exception:  # noqa: BLE001 - refresh records its own failures
                log.exception("forecast fields: %s", dataset)
            finally:
                with self._lock:
                    self._current = None

    # -- reading ----------------------------------------------------------------------------------

    def _run(self, dataset: str, run: str | None = None) -> tuple[str, dict]:
        kept = cache.runs(dataset, self.base)
        if not kept:
            raise NotReady(dataset)
        if run is None:
            run = kept[0]
        if run not in kept:
            raise Unknown(f"run {run} of {dataset} is not kept; kept: {', '.join(kept)}")
        m = cache.manifest(dataset, run, self.base)
        if m is None:
            raise Unknown(f"run {run} of {dataset} is unreadable")
        return run, m

    def _array(self, dataset: str, run: str, key: str) -> np.ndarray | None:
        return self.arrays.get(cache.dataset_dir(dataset, self.base) / run / "cube.npz", key)

    def lattice_of(self, ds: Dataset) -> Domain:
        """The lattice a dataset's cubes are kept on: the island's 0.05 degree one, or a finer one
        over the same box for a sharper model (the Department's 2.5 km WRF)."""
        return DOMAINS.get(ds.lattice or "", CYPRUS)

    def _array_on(self, dataset: str, run: str, key: str, domain: Domain) -> np.ndarray | None:
        """A cube's array on another lattice than its own (the WRF's 0.02 degree cube asked for
        on the 0.05 degree lattice), drawn bilinearly, points without data left out."""
        a = self._array(dataset, run, key)
        src = self.lattice_of(self.by_id[dataset])
        if a is None or key in ("frames",) or src.id == domain.id:
            return a
        path = cache.dataset_dir(dataset, self.base) / run / "cube.npz"
        try:
            stamp = path.stat().st_mtime_ns
        except OSError:
            return None
        k = (str(path), stamp, key, domain.id)
        with self._lock:
            hit = self._resampled.get(k)
        if hit is not None:
            return hit
        out = resample(a, src, domain)
        with self._lock:
            if len(self._resampled) > 64:
                self._resampled.clear()
            self._resampled[k] = out
        return out

    def model_for(self, var: str, model: str | None) -> Dataset:
        if var not in VARIABLES_BY_ID:
            raise Unknown(f"there is no forecast variable called {var}")
        if model:
            ds = self.by_id.get(model)
            if ds is None:
                raise Unknown(f"there is no forecast model called {model}")
            if var not in ds.recipes:
                have = [m for m in models_for(var) if m in self.by_id]
                raise Unknown(f"{ds.short} has no {VARIABLES_BY_ID[var].label.lower()}; "
                              f"it comes from {', '.join(self.by_id[m].short for m in have)}")
            return ds
        return self.by_id[next(m for m in models_for(var) if m in self.by_id)]

    def strip(self, domain: str, var: str, day: str, model: str | None = None,
              run: str | None = None) -> tuple[bytes, str, str]:
        """The PNG strip, with the model and run it is of."""
        if domain not in DOMAINS:
            raise Unknown(f"there is no domain called {domain}")
        ds = self.model_for(var, model)
        try:
            run, m = self._run(ds.id, run)
        except NotReady:
            self.ensure(ds.id)
            raise
        if var not in m["variables"]:
            raise Unknown(f"the {ds.short} run {run} has no {var}")
        frames = m["days"].get(day)
        if not frames:
            raise Unknown(f"the {ds.short} run {run} has no frames on {day}; it covers "
                          f"{m['frames'][0]} to {m['frames'][-1]}")
        path = cache.dataset_dir(ds.id, self.base) / run / "strips" / domain / var / f"{day}.png"
        try:
            return path.read_bytes(), ds.id, run
        except OSError:
            pass
        v = VARIABLES_BY_ID[var]
        d = DOMAINS[domain]
        all_frames = [iso(t) for t in self._array(ds.id, run, "frames")]
        pick = np.array([all_frames.index(f) for f in frames])
        keys = [f"{var}__u", f"{var}__v"] if v.kind == "vector" else [var]
        layers = [self._array_on(ds.id, run, k, d)[pick] for k in keys]
        cov = self._array_on(ds.id, run, f"{var}__cov", d)
        data = pack.strip(v, layers, None if cov is None else cov[pick], {
            "model": ds.id, "run": m["run"], "variable": var, "day": day, "frames": frames,
            "unscale": {"offset": v.offset, "scale": v.scale}})
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
        return data, ds.id, run

    # -- the catalogue ----------------------------------------------------------------------------

    def model_status(self, ds: Dataset, trigger: bool = True) -> dict:
        kept = cache.runs(ds.id, self.base)
        fetching = self.ensure(ds.id) if trigger else self.fetching(ds.id)
        state = cache.read_state(ds.id, self.base)
        out = {**ds.public(), "status": "waiting", "note": None, "fetching": fetching,
               "run": None, "previous": None}
        if not kept:
            if fetching:
                where = ("the Department of Meteorology" if ds.fetcher == "dom"
                         else "the open data bucket")
                out.update(status="fetching", note=f"Reading the newest run from {where}; ask "
                                                   "again in a minute")
            elif state.get("last_error"):
                out.update(status="unavailable", note=f"No run yet: {state['last_error']}")
            else:
                out.update(note="Not read yet")
            return out
        m = cache.manifest(ds.id, kept[0], self.base) or {}
        age_h = (self.now() - epoch(m["run"])) / 3600
        stale = self.now() - epoch(m["available_at"]) > STALE_AFTER_INTERVALS * int(
            m.get("update_interval_s") or 21600)
        out["status"] = "stale" if stale else "live"
        when = m["run"][11:16]
        out["note"] = (f"{ds.short}, run of {when} UTC {m['run'][:10]}, {age_h:.0f} hours old"
                       + (": no newer run has come" if stale else "")
                       + ("; read from the public API while the bucket was down" if m.get("source") == "api" else "")
                       + (f"; the last fetch failed: {state['last_error']}" if state.get("last_error") else ""))
        out["run"] = self._run_public(ds, m, age_h)
        if len(kept) > 1:
            p = cache.manifest(ds.id, kept[1], self.base) or {}
            out["previous"] = {"id": p.get("run_id"), "init": p.get("run"),
                               "first": (p.get("frames") or [None])[0],
                               "last": (p.get("frames") or [None])[-1],
                               "days": [{"day": d, "frames": f} for d, f in (p.get("days") or {}).items()]}
        return out

    def _run_public(self, ds: Dataset, m: dict, age_h: float) -> dict:
        return {
            "id": m["run_id"],
            "init": m["run"],
            "available": m["available_at"],
            "fetched": m["fetched_at"],
            "age_h": round(age_h, 1),
            "source": m.get("source"),
            "estimated": bool(m.get("run_estimated")),
            "first": m["frames"][0],
            "last": m["frames"][-1],
            "frames_count": len(m["frames"]),
            "frames_from": m.get("frames_from"),
            "steps": m.get("steps"),
            "days": [{"day": d, "frames": f} for d, f in m["days"].items()],
            "variables": m["variables"],
            "grid": m.get("grid"),
        }

    def catalog(self, trigger: bool = True) -> dict:
        models = [self.model_status(ds, trigger) for ds in self.datasets]
        return {
            "version": 1,
            "generated": iso(self.now()),
            "credit": CREDIT,
            "domains": {d.id: d.public() for d in DOMAINS.values()},
            "variables": [{**v.public(), "models": [m for m in models_for(v.id) if m in self.by_id]}
                          for v in VARIABLES],
            "models": models,
            "default_model": DEFAULT_MODEL,
            "strip": STRIP_URL,
            "lines": lines_public(),
            "static": self.static.public(),
            "downscale": {"lapse_rate_c_per_m": LAPSE_RATE_C_PER_M, "over": "land",
                          "variables": [v.id for v in VARIABLES if v.downscale],
                          "rule": "value + lapse_rate * (model ground - ground), over land only"},
            "fetching": any(m["fetching"] for m in models),
        }

    # -- a point ----------------------------------------------------------------------------------

    def point(self, lat: float, lon: float, at: int | None = None,
              model: str | None = None, domain: Domain = CYPRUS) -> dict:
        """Every variable at a point and moment, from the kept cubes: each value names its
        model and run, is drawn between the two frames either side as the map draws it, and
        temperatures are corrected for the height of the ground. No bucket call."""
        if not domain.contains(lat, lon):
            raise Unknown(f"{lat:.4f}, {lon:.4f} is outside the {domain.label} box "
                          f"({domain.south} to {domain.north} N, {domain.west} to {domain.east} E)")
        t = int(at if at is not None else self.now())
        ground = self.static.ground(lat, lon)
        land = self.static.is_land(lat, lon)
        values, unknown = [], []
        for v in VARIABLES:
            try:
                candidates = [self.model_for(v.id, model)] if model else [
                    self.by_id[m] for m in models_for(v.id) if m in self.by_id]
            except Unknown as e:  # the model asked for lacks it: say so, never use another
                unknown.append({"var": v.id, "label": v.label, "reason": str(e)})
                continue
            got, reasons = None, []
            for ds in candidates:
                got, why = self._value_at(ds, v, lat, lon, t, domain, ground, land)
                if got is not None:
                    break
                reasons.append(why)
            if got is None:
                why = reasons[0] if reasons else "no model has it"
                if v.mask == "sea" and land:
                    why = f"{v.label}: modelled over the sea only, and this point is on land"
                unknown.append({"var": v.id, "label": v.label, "reason": why})
            else:
                values.append(got)
        return {"lat": lat, "lon": lon, "at": iso(t), "ground_m": ground, "land": land,
                "values": values, "unknown": unknown}

    def _value_at(self, ds: Dataset, v: Variable, lat: float, lon: float, t: int,
                  domain: Domain, ground: float | None, land: bool | None):
        try:
            run, m = self._run(ds.id)
        except NotReady:
            return None, f"no {ds.short} run is kept yet"
        if v.id not in m["variables"]:
            return None, f"the {ds.short} run has no {v.label.lower()}"
        frames = self._array(ds.id, run, "frames")
        if frames is None or not (frames[0] <= t <= frames[-1]):
            return None, (f"{iso(t)} is outside the {ds.short} run of {m['run']}, which covers "
                          f"{m['frames'][0]} to {m['frames'][-1]}")
        i = int(np.searchsorted(frames, t, side="right") - 1)
        i = min(i, frames.size - 1)
        j = min(i + 1, frames.size - 1)
        span = frames[j] - frames[i]
        wt = 0.0 if span == 0 else (t - frames[i]) / span
        if v.time == "mean_over_step" and wt > 0:
            i, wt = j, 0.0  # a moment inside a step has that step's rate
        fy, fx = self.lattice_of(ds).index(lat, lon)

        def sample(key: str) -> float | None:
            a = self._array(ds.id, run, key)
            if a is None:
                return None
            return float((1 - wt) * _bilinear(a[i], fy, fx) + wt * _bilinear(a[j], fy, fx))

        cov_a = self._array(ds.id, run, f"{v.id}__cov")
        coverage = 1.0 if cov_a is None else float(
            ((1 - wt) * _bilinear(cov_a[i].astype(np.float32), fy, fx)
             + wt * _bilinear(cov_a[j].astype(np.float32), fy, fx)) / 255)
        if coverage < 0.5:
            return None, f"{ds.short} has no {v.label.lower()} here"
        out = {"var": v.id, "label": v.label, "unit": v.unit, "model": ds.id,
               "model_label": ds.short, "run": m["run"], "run_id": run,
               "frames": [iso(frames[i]), iso(frames[j])] if wt else [iso(frames[i])],
               "between": round(wt, 3), "coverage": round(coverage, 2)}
        if v.kind == "vector":
            u, w = sample(f"{v.id}__u"), sample(f"{v.id}__v")
            if u is None or w is None or np.isnan(u) or np.isnan(w):
                return None, f"{ds.short} has no {v.label.lower()} here"
            from chatbot.fields.derive import direction_from, speed

            out.update(u=round(u, 3), v=round(w, 3),
                       from_deg=round(float(direction_from(np.array(u), np.array(w))), 0))
            if v.unit:
                out["value"] = round(float(speed(np.array(u), np.array(w))), 2)
            return out, None
        value = sample(v.id)
        if value is None or np.isnan(value):
            return None, f"{ds.short} has no {v.label.lower()} here"
        if v.downscale:
            h = self._array(ds.id, run, "height")
            model_ground = None if h is None else float(_bilinear(h, fy, fx))
            adjusted = downscale(value, model_ground, ground, land=bool(land))
            out.update(model_value=round(value, 2), model_ground_m=None if model_ground is None
                       else round(model_ground), adjusted_for_height=adjusted != value)
            value = adjusted
        out["value"] = round(value, 2)
        return out, None

    # -- freshness, for the admin page and the data sources panel ---------------------------------

    def freshness(self) -> list[dict]:
        out = []
        for ds in self.datasets:
            st = self.model_status(ds, trigger=False)
            state = cache.read_state(ds.id, self.base)
            run = st.get("run") or {}
            out.append({"dataset": ds.id, "label": ds.short, "fetcher": ds.fetcher,
                        "status": st["status"],
                        "note": st["note"], "run": run.get("init"), "available": run.get("available"),
                        "fetched": run.get("fetched"), "last": run.get("last"),
                        "source": run.get("source"), "polled": iso(state["polled_at"]) if state.get("polled_at") else None,
                        "error": state.get("last_error")})
        return out


def _bilinear(a: np.ndarray, fy: float, fx: float) -> float:
    """A lattice sampled between its four nearest points, as the page samples a texture; corners
    without data are left out and the rest weighted up (NaN if none has data)."""
    ny, nx = a.shape
    y0 = int(min(max(np.floor(fy), 0), ny - 2))
    x0 = int(min(max(np.floor(fx), 0), nx - 2))
    dy = min(max(fy - y0, 0.0), 1.0)
    dx = min(max(fx - x0, 0.0), 1.0)
    q = a[y0:y0 + 2, x0:x0 + 2].astype(np.float64)
    w = np.array([[(1 - dy) * (1 - dx), (1 - dy) * dx], [dy * (1 - dx), dy * dx]])
    ok = ~np.isnan(q)
    s = float(w[ok].sum())
    if s <= 1e-9:
        return float("nan")
    return float((np.where(ok, q, 0.0) * w).sum() / s)


def resample(a: np.ndarray, src: Domain, dst: Domain) -> np.ndarray:
    """An array on one lattice, (ny, nx) or (frames, ny, nx), drawn on another bilinearly, as
    `_bilinear` samples one point: corners without data left out, NaN where none has data or
    the point is outside the source's box. A coverage array (uint8) stays uint8."""
    la, lo = dst.mesh
    fy = (src.north - la) / src.step
    fx = (lo - src.west) / src.step
    inside = (fy >= -1e-6) & (fy <= src.ny - 1 + 1e-6) & (fx >= -1e-6) & (fx <= src.nx - 1 + 1e-6)
    y0 = np.clip(np.floor(fy).astype(int), 0, src.ny - 2)
    x0 = np.clip(np.floor(fx).astype(int), 0, src.nx - 2)
    dy = np.clip(fy - y0, 0.0, 1.0)
    dx = np.clip(fx - x0, 0.0, 1.0)
    flat = a.ndim == 2
    b = (a[None] if flat else a).astype(np.float64)
    total = np.zeros((b.shape[0],) + la.shape)
    weight = np.zeros_like(total)
    for oy, ox, w in ((0, 0, (1 - dy) * (1 - dx)), (0, 1, (1 - dy) * dx),
                      (1, 0, dy * (1 - dx)), (1, 1, dy * dx)):
        q = b[:, y0 + oy, x0 + ox]
        ok = ~np.isnan(q)
        total += np.where(ok, q, 0.0) * w
        weight += ok * w
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where((weight > 1e-9) & inside, total / weight, np.nan)
    if a.dtype == np.uint8:
        out = np.clip(np.rint(np.nan_to_num(out, nan=0.0)), 0, 255).astype(np.uint8)
    else:
        out = out.astype(np.float32)
    return out[0] if flat else out


def _words(e: BaseException) -> str:
    s = str(e) or type(e).__name__
    return s if len(s) < 300 else s[:297] + "..."


def freshness(settings: Settings) -> list[dict]:
    """Each dataset's freshness from what is on disk, for a caller without the agent's service."""
    return Fields(settings, background=False).freshness()


def fields_of(agent) -> Fields:
    """The agent's fields service (created on first use), whose freshness the weather registry
    reports (chatbot/weather_forecast.py `grid_freshness`)."""
    f = getattr(agent, "fields", None)
    if f is None:
        f = Fields(agent.settings)
        agent.fields = f
        wf = getattr(agent, "weather_forecast", None)
        if wf is not None:
            wf.grids = f.freshness
    return f
