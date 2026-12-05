"""A forecast variable over the whole lattice, or at many points, at a moment or over a range,
read from the kept runs exactly as the map and `Fields.point` read them: two frames either side
of the moment blended (a rain rate is its step's), coverage under half left out, and
temperatures moved to the height of the ground over land. For the chat's answers about a field
(chatbot/tools/forecast.py), so its numbers are the map's.

No bucket call: a model with no run kept raises NotReady (and queues a fetch, as a strip does).
It sits in this package on purpose, beside the service whose kept runs it reads.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import cached_property

import numpy as np

from chatbot.fields.datasets import Dataset, models_for
from chatbot.fields.derive import direction_from
from chatbot.fields.domains import CYPRUS, Domain
from chatbot.fields.downscale import LAPSE_RATE_C_PER_M
from chatbot.fields.read import iso
from chatbot.fields.service import Fields, NotReady, Unknown
from chatbot.fields.static import HEIGHT_STEP_M, Static
from chatbot.fields.variables import BY_ID as VARIABLES
from chatbot.fields.variables import Variable

# The island with the sea around it, as the Weather workspace frames it (lib/forecast/workspace.ts):
# Cape Arnaoutis to Cape Apostolos Andreas, Cape Gata to Kormakitis. No other land falls inside.
ISLAND = (32.2, 34.52, 34.62, 35.72)  # west, south, east, north

__all__ = ["ISLAND", "NotReady", "Unknown", "View", "bilinear_many", "open_view", "views_for"]


def bilinear_many(a: np.ndarray, fy, fx) -> np.ndarray:
    """`service._bilinear` for many points at once: each point between its four nearest lattice
    points, corners without data left out and the rest weighted up (NaN if none has data)."""
    ny, nx = a.shape
    fy = np.atleast_1d(np.asarray(fy, dtype=np.float64))
    fx = np.atleast_1d(np.asarray(fx, dtype=np.float64))
    y0 = np.clip(np.floor(fy), 0, ny - 2).astype(int)
    x0 = np.clip(np.floor(fx), 0, nx - 2).astype(int)
    dy = np.clip(fy - y0, 0.0, 1.0)
    dx = np.clip(fx - x0, 0.0, 1.0)
    q = np.stack([a[y0, x0], a[y0, x0 + 1], a[y0 + 1, x0], a[y0 + 1, x0 + 1]]).astype(np.float64)
    w = np.stack([(1 - dy) * (1 - dx), (1 - dy) * dx, dy * (1 - dx), dy * dx])
    ok = ~np.isnan(q)
    s = (w * ok).sum(axis=0)
    total = (np.where(ok, q, 0.0) * w).sum(axis=0)
    return np.where(s > 1e-9, total / np.where(s > 1e-9, s, 1.0), np.nan)


_METRES: dict[int, tuple[np.ndarray, np.ndarray]] = {}  # each texture set's terrain in metres, once


def _ground_land(static: Static, lats: np.ndarray, lons: np.ndarray) -> tuple[np.ndarray | None, np.ndarray | None]:
    """The ground's height (m, bilinear as the shader samples it) and land or sea (nearest
    texel) at many points, from the committed textures; None where a texture is missing."""
    static._load()
    d, step = static.domain, static.fine.step
    fy = (d.north - lats) / step
    fx = (lons - d.west) / step
    ground = land = None
    if static._terrain is not None:
        metres = _METRES.get(id(static))
        if metres is None or metres[0] is not static._terrain:
            metres = _METRES[id(static)] = (static._terrain, static._terrain.astype(np.float32) * HEIGHT_STEP_M)
        ground = bilinear_many(metres[1], fy, fx)
    if static._land is not None:
        y = np.clip(np.rint(fy), 0, static.fine.ny - 1).astype(int)
        x = np.clip(np.rint(fx), 0, static.fine.nx - 1).astype(int)
        land = static._land[y, x] >= 128
    return ground, land


_LATTICE: dict[tuple[int, str], tuple[np.ndarray | None, np.ndarray | None]] = {}


def lattice_ground_land(static: Static, domain: Domain = CYPRUS):
    """The ground and land of every lattice point, (ny, nx) each, worked out once per texture set."""
    key = (id(static), domain.id)
    if key not in _LATTICE:
        lat, lon = domain.mesh
        g, land = _ground_land(static, lat.ravel(), lon.ravel())
        _LATTICE[key] = (None if g is None else g.reshape(lat.shape),
                         None if land is None else land.reshape(lat.shape))
    return _LATTICE[key]


@dataclass
class View:
    """One variable of one model run, as kept on disk."""

    fields: Fields
    var: Variable
    ds: Dataset
    run: str  # the run's id (2026120400)
    manifest: dict
    domain: Domain = CYPRUS
    _cache: dict = field(default_factory=dict, repr=False)

    @cached_property
    def frames(self) -> np.ndarray:
        """The run's valid times, epoch seconds, ascending."""
        return np.asarray(self.fields._array(self.ds.id, self.run, "frames"), dtype=np.int64)

    @property
    def first(self) -> int:
        return int(self.frames[0])

    @property
    def last(self) -> int:
        return int(self.frames[-1])

    @property
    def init(self) -> str:
        """The run's reference time, ISO UTC (2026-12-04T00:00Z)."""
        return self.manifest["run"]

    def covers(self, t: int) -> bool:
        return self.first <= t <= self.last

    def times(self, start: int, end: int) -> list[int]:
        """The model's own valid times inside [start, end]."""
        return [int(t) for t in self.frames if start <= t <= end]

    def _array(self, key: str) -> np.ndarray | None:
        if key not in self._cache:
            self._cache[key] = self.fields._array_on(self.ds.id, self.run, key, self.domain)
        return self._cache[key]

    def _blend(self, t: int) -> tuple[int, int, float]:
        f = self.frames
        if not self.covers(t):
            raise Unknown(f"{iso(t)} is outside the {self.ds.short} run of {self.init}, which covers "
                          f"{iso(self.first)} to {iso(self.last)}")
        i = min(int(np.searchsorted(f, t, side="right") - 1), f.size - 1)
        j = min(i + 1, f.size - 1)
        span = f[j] - f[i]
        wt = 0.0 if span == 0 else float((t - f[i]) / span)
        if self.var.time == "mean_over_step" and wt > 0:
            i, wt = j, 0.0  # a moment inside a step has that step's rate
        return i, j, wt

    def _mix(self, key: str, i: int, j: int, wt: float) -> np.ndarray | None:
        a = self._array(key)
        if a is None:
            return None
        return (1 - wt) * a[i].astype(np.float64) + wt * a[j].astype(np.float64)

    def raw(self, t: int) -> dict[str, np.ndarray]:
        """The model's own values on the lattice at `t` (no height correction): `value` (a
        vector's speed), and for a vector `u`, `v` and `from_deg`; NaN where under half covered."""
        i, j, wt = self._blend(t)
        cov = self._mix(f"{self.var.id}__cov", i, j, wt)
        out: dict[str, np.ndarray] = {}
        if self.var.kind == "vector":
            u, v = self._mix(f"{self.var.id}__u", i, j, wt), self._mix(f"{self.var.id}__v", i, j, wt)
            out.update(u=u, v=v, value=np.hypot(u, v), from_deg=direction_from(u, v))
        else:
            out["value"] = self._mix(self.var.id, i, j, wt)
        if cov is not None:
            hole = cov / 255 < 0.5
            for k in out:
                out[k] = np.where(hole, np.nan, out[k])
        return out

    def grid(self, t: int) -> np.ndarray:
        """The value on the lattice at `t`, temperatures moved to the ground's height over land
        (6.5 °C a kilometre between the model's ground and the real one), as the map draws it."""
        value = self.raw(t)["value"]
        if self.var.downscale:
            model_ground = self._array("height")
            ground, land = lattice_ground_land(self.fields.static, self.domain)
            if model_ground is not None and ground is not None and land is not None:
                value = np.where(land, value + LAPSE_RATE_C_PER_M * (model_ground - ground), value)
        return value

    def at(self, t: int, lats, lons) -> dict[str, np.ndarray]:
        """Values at points at `t`, as `Fields.point` gives them: the model's lattice between the
        four nearest points, then a temperature moved from the model's ground there to the
        point's own ground over land. `value`, and for a vector `from_deg`."""
        lats = np.atleast_1d(np.asarray(lats, dtype=np.float64))
        lons = np.atleast_1d(np.asarray(lons, dtype=np.float64))
        fy, fx = (self.domain.north - lats) / self.domain.step, (lons - self.domain.west) / self.domain.step
        r = self.raw(t)
        if self.var.kind == "vector":
            u, v = bilinear_many(r["u"], fy, fx), bilinear_many(r["v"], fy, fx)
            return {"value": np.hypot(u, v), "from_deg": direction_from(u, v)}
        value = bilinear_many(r["value"], fy, fx)
        if self.var.downscale:
            h = self._array("height")
            ground, land = _ground_land(self.fields.static, lats, lons)
            if h is not None and ground is not None and land is not None:
                model_ground = bilinear_many(h.astype(np.float64), fy, fx)
                ok = land & ~np.isnan(model_ground) & ~np.isnan(ground)
                value = np.where(ok, value + LAPSE_RATE_C_PER_M * (model_ground - ground), value)
        return {"value": value}

    def note(self) -> str | None:
        """The catalogue's line on the run ("ECMWF 9 km, run of 00:00 UTC 2026-12-04, 11 hours old")."""
        try:
            return self.fields.model_status(self.ds, trigger=False).get("note")
        except Exception:  # noqa: BLE001 - a missing note never stops an answer
            return None

    def status(self) -> str | None:
        try:
            return self.fields.model_status(self.ds, trigger=False).get("status")
        except Exception:  # noqa: BLE001
            return None


def open_view(fields: Fields, var: str, model: str | None = None,
              domain: Domain | None = None) -> View:
    """The newest kept run of `model` (or of the variable's preferred model) for `var`, on the
    lattice its run is kept on unless `domain` says otherwise. Raises Unknown (no such variable,
    or the model lacks it) and NotReady (no run kept yet: a fetch is queued, as for a strip)."""
    if var not in VARIABLES:
        raise Unknown(f"there is no forecast variable called {var}")
    ds = fields.model_for(var, model)
    try:
        run, m = fields._run(ds.id)
    except NotReady:
        fields.ensure(ds.id)
        raise
    if var not in m["variables"]:
        raise Unknown(f"the {ds.short} run {run} has no {VARIABLES[var].label.lower()}")
    return View(fields, VARIABLES[var], ds, run, m, domain or fields.lattice_of(ds))


def views_for(fields: Fields, var: str, domain: Domain | None = None) -> list[View]:
    """Every model with a kept run of `var`, the preferred first (the waves: EWAM, then MFWAM)."""
    out = []
    for m in models_for(var):
        if m not in fields.by_id:
            continue
        try:
            out.append(open_view(fields, var, m, domain))
        except (NotReady, Unknown):
            continue
    return out
