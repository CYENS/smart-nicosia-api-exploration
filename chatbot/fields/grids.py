"""A model's own grid over a box: which of its cells to read, and how to draw them on a lattice.

Three kinds of grid, told apart by the dataset's `crs_wkt` (its `static/meta.json`):

- regular: latitude and longitude in even steps, the corners in the WKT's BBOX (CAMS Europe runs
  north to south). Read as one rectangle; drawn bilinearly.
- gaussian: ECMWF's reduced Gaussian O grids (O1280 is the 9 km IFS), one row of evenly spaced
  cells per latitude line, more cells near the equator. Read one range per line; drawn
  bilinearly along the two lines either side and between them.
- icon, and plain points: cells anywhere, their positions given (ICON's `static/coordinates.om`,
  or the points the public API returns). Read in runs of consecutive cells; drawn from the four
  nearest cells, each weighted by the inverse square of its distance.

`Weights` maps each lattice point to at most four source cells. Drawing skips cells without data
(waves over land), and the share of weight that had data is the lattice point's coverage.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

import numpy as np

from chatbot.fields.domains import Domain

MARGIN_DEG = 0.2  # read this far outside the box, so its edge is drawn between cells too


@dataclass(frozen=True)
class Read:
    """One selection on a file's spatial dimensions: a rectangle (regular) or a run of cells."""
    rows: tuple[int, int] | None  # regular: rows y0..y1 (end exclusive)
    cols: tuple[int, int] | None  # regular: columns x0..x1
    flat: tuple[int, int] | None  # gaussian, icon: cells a..b (end exclusive)

    @property
    def count(self) -> int:
        if self.flat is not None:
            return self.flat[1] - self.flat[0]
        assert self.rows and self.cols
        return (self.rows[1] - self.rows[0]) * (self.cols[1] - self.cols[0])

    def selection(self, shape: tuple[int, ...], time: slice | None) -> tuple:
        """The index for a file of `shape`: (ny, nx[, nt]) for regular, (1, n[, nt]), (n[, nt])."""
        t = (time,) if time is not None else ()
        if self.flat is not None:
            s = slice(*self.flat)
            lead = (slice(0, 1),) if len(shape) == len(t) + 2 else ()
            return (*lead, s, *t)
        assert self.rows and self.cols
        return (slice(*self.rows), slice(*self.cols), *t)


@dataclass
class Weights:
    idx: np.ndarray  # (points, k) int32, into the cells in read order
    w: np.ndarray  # (points, k) float32, each row summing to 1
    shape: tuple[int, int]  # the lattice (ny, nx)


@dataclass
class SourceGrid:
    kind: str
    lat: np.ndarray  # (n,) every selected cell, in read order
    lon: np.ndarray
    reads: list[Read]
    native_shape: tuple[int, ...]
    _weights: dict | None = None

    @property
    def n(self) -> int:
        return int(self.lat.size)

    def weights(self, domain: Domain) -> Weights:
        if self._weights is None:
            self._weights = {}
        if domain.id not in self._weights:
            self._weights[domain.id] = _WEIGHERS[self.kind](self, domain)
        return self._weights[domain.id]

    def nearest(self, lat: float, lon: float) -> tuple[int, float]:
        """The cell nearest a point, and how far it is in km."""
        d = _km(self.lat, self.lon, lat, lon)
        i = int(np.argmin(d))
        return i, float(d[i])


def wkt_kind(wkt: str) -> str:
    if "Gaussian" in wkt:
        return "gaussian"
    if "ICON" in wkt:
        return "icon"
    if wkt.lstrip().startswith(("GEOGCRS", "GEOGCS")):
        return "regular"
    raise ValueError("the dataset's grid is projected, which the fields can't read yet")


def wkt_bbox(wkt: str) -> tuple[float, float, float, float]:
    """(lat0, lon0, lat1, lon1): the first and last cells' centres, as the WKT's BBOX gives."""
    m = re.search(r"BBOX\[([^\]]*)\]", wkt)
    if not m:
        raise ValueError("the dataset's grid has no BBOX")
    a = [float(x) for x in m.group(1).split(",")]
    return a[0], a[1], a[2], a[3]


def spatial_shape(shape: tuple[int, ...], kind: str, has_time: bool = True) -> tuple[int, ...]:
    s = shape[:-1] if has_time else shape
    if kind == "regular":
        return s[-2:]
    return (int(np.prod(s)),)


# -- regular --------------------------------------------------------------------------------------


def regular(wkt: str, shape: tuple[int, int], domain: Domain, margin: float = MARGIN_DEG) -> SourceGrid:
    lat0, lon0, lat1, lon1 = wkt_bbox(wkt)
    ny, nx = shape
    dlat, dlon = (lat1 - lat0) / (ny - 1), (lon1 - lon0) / (nx - 1)
    ia = sorted(((domain.south - margin - lat0) / dlat, (domain.north + margin - lat0) / dlat))
    ja = sorted(((domain.west - margin - lon0) / dlon, (domain.east + margin - lon0) / dlon))
    y0, y1 = max(0, math.floor(ia[0])), min(ny, math.ceil(ia[1]) + 1)
    x0, x1 = max(0, math.floor(ja[0])), min(nx, math.ceil(ja[1]) + 1)
    if y1 - y0 < 2 or x1 - x0 < 2:
        raise ValueError("the dataset doesn't cover the box")
    lat, lon = np.meshgrid(lat0 + np.arange(y0, y1) * dlat, lon0 + np.arange(x0, x1) * dlon,
                           indexing="ij")
    g = SourceGrid("regular", lat.ravel(), lon.ravel(), [Read((y0, y1), (x0, x1), None)], shape)
    g._meta = (lat0, lon0, dlat, dlon, y0, x0, y1 - y0, x1 - x0)  # type: ignore[attr-defined]
    return g


def _weigh_regular(g: SourceGrid, domain: Domain) -> Weights:
    lat0, lon0, dlat, dlon, y0, x0, wy, wx = g._meta  # type: ignore[attr-defined]
    la, lo = domain.mesh
    fi = (la.ravel() - lat0) / dlat - y0
    fj = (lo.ravel() - lon0) / dlon - x0
    i0 = np.clip(np.floor(fi).astype(int), 0, wy - 2)
    j0 = np.clip(np.floor(fj).astype(int), 0, wx - 2)
    di = np.clip(fi - i0, 0.0, 1.0)
    dj = np.clip(fj - j0, 0.0, 1.0)
    idx = np.stack([i0 * wx + j0, i0 * wx + j0 + 1, (i0 + 1) * wx + j0, (i0 + 1) * wx + j0 + 1], -1)
    w = np.stack([(1 - di) * (1 - dj), (1 - di) * dj, di * (1 - dj), di * dj], -1)
    return Weights(idx.astype(np.int32), w.astype(np.float32), (domain.ny, domain.nx))


# -- reduced Gaussian (ECMWF O grids) -------------------------------------------------------------


class Octahedral:
    """An O-N reduced Gaussian grid: 2N latitude lines from north to south, line y holding
    20 + 4y cells in the north (mirrored in the south), the first at longitude 0. Latitudes are
    spaced evenly here, as Open-Meteo places them (omfiles.grids.gaussian)."""

    def __init__(self, n: int):
        self.n = n
        self.dy = 180.0 / (2 * n + 0.5)
        y = np.arange(2 * n)
        self.counts = np.where(y < n, 20 + 4 * y, 20 + 4 * (2 * n - 1 - y))
        self.starts = np.concatenate([[0], np.cumsum(self.counts)[:-1]])
        self.total = int(self.counts.sum())

    @classmethod
    def from_wkt(cls, wkt: str, points: int) -> Octahedral:
        m = re.search(r"\bO(\d+)\b", wkt)
        if not m:
            raise ValueError("only octahedral (O) Gaussian grids are read")
        g = cls(int(m.group(1)))
        if g.total != points:
            raise ValueError(f"an O{g.n} grid has {g.total} cells, the file {points}")
        return g

    def lat(self, y: int | np.ndarray) -> np.ndarray:
        return (self.n - np.asarray(y) - 1) * self.dy + self.dy / 2

    def line_of(self, lat: float) -> float:
        """Fractional line index of a latitude (0 is the northernmost line)."""
        return self.n - 1 - (lat - self.dy / 2) / self.dy


def gaussian(wkt: str, points: int, domain: Domain, margin: float = MARGIN_DEG) -> SourceGrid:
    o = Octahedral.from_wkt(wkt, points)
    y_n = max(0, math.floor(o.line_of(domain.north + margin)))
    y_s = min(2 * o.n - 1, math.ceil(o.line_of(domain.south - margin)))
    lats, lons, reads, lines = [], [], [], {}
    offset = 0
    for y in range(y_n, y_s + 1):
        count = int(o.counts[y])
        step = 360.0 / count
        x0 = math.floor((domain.west - margin) % 360 / step)
        x1 = math.ceil((domain.east + margin) % 360 / step) + 1
        start = int(o.starts[y])
        reads.append(Read(None, None, (start + x0, start + x1)))
        xs = np.arange(x0, x1)
        lats.append(np.full(xs.size, float(o.lat(y))))
        lons.append(np.where(xs * step >= 180, xs * step - 360, xs * step))
        lines[y] = (offset, x0, x1, step)
        offset += xs.size
    g = SourceGrid("gaussian", np.concatenate(lats), np.concatenate(lons), reads, (1, points))
    g._meta = (o, lines)  # type: ignore[attr-defined]
    return g


def _weigh_gaussian(g: SourceGrid, domain: Domain) -> Weights:
    o, lines = g._meta  # type: ignore[attr-defined]
    la, lo = domain.mesh
    la, lo = la.ravel(), lo.ravel()
    fy = o.line_of(la)
    yn = np.floor(fy).astype(int)
    ys = yn + 1
    first, last = min(lines), max(lines)
    yn = np.clip(yn, first, last - 1)
    ys = np.clip(ys, first + 1, last)
    ty = np.clip((fy - yn) / (ys - yn), 0.0, 1.0)
    idx = np.zeros((la.size, 4), dtype=np.int32)
    w = np.zeros((la.size, 4), dtype=np.float32)
    for k, (rows, wy) in enumerate(((yn, 1 - ty), (ys, ty))):
        for p in range(la.size):
            offset, x0, x1, step = lines[int(rows[p])]
            fx = (lo[p] % 360) / step - x0
            i0 = min(max(int(math.floor(fx)), 0), x1 - x0 - 2)
            tx = min(max(fx - i0, 0.0), 1.0)
            idx[p, 2 * k] = offset + i0
            idx[p, 2 * k + 1] = offset + i0 + 1
            w[p, 2 * k] = wy[p] * (1 - tx)
            w[p, 2 * k + 1] = wy[p] * tx
    return Weights(idx, w, (domain.ny, domain.nx))


# -- cells anywhere (ICON's triangles, the public API's points) ----------------------------------


def scattered(lat: np.ndarray, lon: np.ndarray, domain: Domain, kind: str = "icon",
              margin: float = MARGIN_DEG) -> SourceGrid:
    """The cells within the box, read in runs of consecutive indices."""
    lat = np.asarray(lat, dtype=np.float64).ravel()
    lon = np.asarray(lon, dtype=np.float64).ravel()
    lon = np.where(lon > 180, lon - 360, lon)
    inside = np.where((lat >= domain.south - margin) & (lat <= domain.north + margin)
                      & (lon >= domain.west - margin) & (lon <= domain.east + margin))[0]
    if inside.size < 4:
        raise ValueError("the dataset doesn't cover the box")
    runs = np.split(inside, np.where(np.diff(inside) > 1)[0] + 1)
    reads = [Read(None, None, (int(r[0]), int(r[-1]) + 1)) for r in runs]
    return SourceGrid(kind, lat[inside], lon[inside], reads, (lat.size,))


def _km(lat: np.ndarray, lon: np.ndarray, at_lat, at_lon) -> np.ndarray:
    k = 111.195
    c = np.cos(np.radians(np.asarray(at_lat, dtype=np.float64)))
    return np.hypot((np.asarray(lat) - at_lat) * k, (np.asarray(lon) - at_lon) * k * c)


def _weigh_scattered(g: SourceGrid, domain: Domain, k: int = 4) -> Weights:
    la, lo = domain.mesh
    la, lo = la.ravel(), lo.ravel()
    idx = np.zeros((la.size, k), dtype=np.int32)
    w = np.zeros((la.size, k), dtype=np.float32)
    for a in range(0, la.size, 512):
        b = min(la.size, a + 512)
        d = _km(g.lat[None, :], g.lon[None, :], la[a:b, None], lo[a:b, None])
        near = np.argpartition(d, k - 1, axis=1)[:, :k]
        dk = np.take_along_axis(d, near, 1)
        inv = 1.0 / (dk * dk + 1e-6)
        idx[a:b] = near
        w[a:b] = inv / inv.sum(1, keepdims=True)
    return Weights(idx, w, (domain.ny, domain.nx))


_WEIGHERS = {"regular": _weigh_regular, "gaussian": _weigh_gaussian, "icon": _weigh_scattered,
             "points": _weigh_scattered}


def regrid(values: np.ndarray, weights: Weights) -> tuple[np.ndarray, np.ndarray]:
    """Values on the source cells, (frames, n), drawn on the lattice: (frames, ny, nx) float32
    with NaN where no nearby cell has data, and the coverage, (frames, ny, nx) uint8, 255 where
    every cell drawn from had data."""
    v = np.asarray(values, dtype=np.float32)
    g = v[:, weights.idx]  # (frames, points, k)
    ok = ~np.isnan(g)
    wv = np.where(ok, weights.w[None], 0.0)
    s = wv.sum(-1)
    with np.errstate(invalid="ignore", divide="ignore"):
        out = (np.where(ok, g, 0.0) * wv).sum(-1) / s
    out = np.where(s > 1e-6, out, np.nan).astype(np.float32)
    cov = np.clip(np.rint(s * 255), 0, 255).astype(np.uint8)
    ny, nx = weights.shape
    return out.reshape(-1, ny, nx), cov.reshape(-1, ny, nx)


def fill_nearest(values: np.ndarray) -> np.ndarray:
    """Every NaN cell of each frame (frames, ny, nx) filled from the nearest cells with data,
    growing out a ring at a time, so smooth sampling never blends a value with a hole. A frame
    with no data at all stays NaN."""
    out = np.array(values, dtype=np.float32, copy=True)
    for _ in range(max(out.shape[1:]) * 2):
        hole = np.isnan(out)
        if not hole.any():
            break
        padded = np.pad(out, ((0, 0), (1, 1), (1, 1)), constant_values=np.nan)
        total = np.zeros_like(out)
        count = np.zeros_like(out)
        for dy in (0, 1, 2):
            for dx in (0, 1, 2):
                if dy == 1 and dx == 1:
                    continue
                n = padded[:, dy:dy + out.shape[1], dx:dx + out.shape[2]]
                good = ~np.isnan(n)
                total += np.where(good, n, 0.0)
                count += good
        grow = hole & (count > 0)
        if not grow.any():
            break
        out[grow] = total[grow] / count[grow]
    return out
