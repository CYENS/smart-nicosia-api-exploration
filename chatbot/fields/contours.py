"""Lines over the forecast fields: isobars with their pressure centres, and the freezing line.

Isolines are drawn here on the server, not in every browser
(docs/weather-research/rendering-and-fit.md, section 2.4), once per frame of a kept run, and kept
on disk beside the run's strips:

    <run>/lines-v<VERSION>/<domain>/<var>/<YYYYMMDDTHHMMZ>.json    one frame's lines, as GeoJSON
    <run>/lines-v<VERSION>/<domain>/<var>/index.json               the run's frames, each with its range

- **Isobars** (`mslp`): the model's own sea level pressure on the display lattice, lightly
  smoothed (two passes of a [1, 2, 1] filter each way, about a 5 km Gaussian, which irons out the
  creases a model's grid leaves on the 0.05 degree lattice), drawn four times finer by cubic
  interpolation so a line has no corners, at every whole hectopascal. The page shows every 2
  hPa, or every 1 when the view is flat. With them come the pressure centres, H and L: a local
  extreme of the smoothed field that stands at least CENTRE_PROMINENCE_HPA clear of the level
  where its basin spills over (into a deeper one, or out of the box), with the pressure there.
- **The freezing line** (`temp2m`): 0 °C of the temperature corrected for the height of the
  ground, on the 0.005 degree terrain lattice, exactly as a point is corrected (the point route
  and the page's probe): the lattice drawn bilinearly, then moved by 6.5 °C a kilometre from the
  model's ground to the real ground over land. So the line sits where the probe reads 0 °C, and
  it follows the valleys of Troodos rather than the model's 9 km cells.

A frame is worked out once: one lock per file, so many first requests make it once, written
under a temporary name and renamed, then read from disk. Nothing here calls upstream.
"""

from __future__ import annotations

import heapq
import json
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from contourpy import LineType, contour_generator

from chatbot.fields import cache
from chatbot.fields.domains import DOMAINS, Domain
from chatbot.fields.downscale import LAPSE_RATE_C_PER_M
from chatbot.fields.read import iso
from chatbot.fields.static import FINE_STEP

SMOOTH_PASSES = 2  # of [1, 2, 1] each way: a Gaussian of about one lattice step (5 km)
UPSAMPLE = 4  # cubic, before contouring
CENTRE_PROMINENCE_HPA = 1.5
CENTRES_MAX = 4  # of each kind, the most prominent first
MIN_LINE_DEG = 0.06  # pieces shorter than this (about 6 km) are noise at the box's edge
FREEZING_MIN_DEG = 0.04  # a loop of the freezing line shorter than this (about 4 km) is a speck on a summit
DECIMALS = 4  # about 10 m
URL = "/api/fields/{domain}/lines/{var}/{stamp}.json?model={model}&run={run}"
INDEX_URL = "/api/fields/{domain}/lines/{var}.json?model={model}&run={run}"
STAMP = "%Y%m%dT%H%MZ"
VERSION = 1  # of what a frame's file holds: a change to the drawing bumps it, so old files are left behind


@dataclass(frozen=True)
class LineSpec:
    var: str
    kind: str  # what the features are: "isobar" or "freezing"
    label: str
    levels: str  # how the levels are chosen, in words
    simplify_deg: float  # Douglas-Peucker tolerance


LINES: dict[str, LineSpec] = {
    "mslp": LineSpec("mslp", "isobar", "Isobars, with the pressure centres",
                     "every whole hPa; show every 2 hPa, or every 1 when the view is flat",
                     0.004),
    "temp2m": LineSpec("temp2m", "freezing", "The freezing line",
                       "0 °C of the temperature corrected for the ground's height", 0.0015),
}


def public() -> dict:
    """The catalogue's entry (GET /api/fields)."""
    return {
        "url": URL,
        "index": INDEX_URL,
        "stamp": "the frame's valid time in UTC as YYYYMMDDTHHMMZ, such as 20261204T1200Z",
        "variables": {v.var: {"kind": v.kind, "label": v.label, "levels": v.levels}
                      for v in LINES.values()},
        "smoothing": (f"pressure: {SMOOTH_PASSES} passes of a [1, 2, 1] filter each way, about a "
                      "5 km Gaussian, then cubic interpolation four times finer; the freezing line "
                      "is not smoothed"),
        "centres": f"local extremes standing at least {CENTRE_PROMINENCE_HPA:g} hPa clear of "
                   "where their basin spills over, the pressure there unsmoothed",
    }


def stamp(t: int | float) -> str:
    return datetime.fromtimestamp(int(t), tz=timezone.utc).strftime(STAMP)


def parse_stamp(s: str) -> int | None:
    try:
        return int(datetime.strptime(s, STAMP).replace(tzinfo=timezone.utc).timestamp())
    except ValueError:
        return None


# -- the arithmetic ------------------------------------------------------------------------------


def smooth(z: np.ndarray, passes: int = SMOOTH_PASSES) -> np.ndarray:
    """A [1, 2, 1] / 4 filter along each axis, `passes` times, the edges repeated."""
    out = np.asarray(z, dtype=np.float64)
    for _ in range(passes):
        p = np.pad(out, ((1, 1), (0, 0)), mode="edge")
        out = (p[:-2] + 2 * p[1:-1] + p[2:]) / 4
        p = np.pad(out, ((0, 0), (1, 1)), mode="edge")
        out = (p[:, :-2] + 2 * p[:, 1:-1] + p[:, 2:]) / 4
    return out


def _weights(n: int, k: int, cubic: bool) -> np.ndarray:
    """The (m, n) matrix that draws n lattice points k times finer (m = (n - 1) * k + 1), each
    new point between its neighbours: linear, or cubic (Catmull-Rom, passing through every
    lattice point), the edge points repeated."""
    m = (n - 1) * k + 1
    t = np.arange(m) / k
    j = np.minimum(np.floor(t).astype(int), max(n - 2, 0))
    f = t - j
    rows = np.arange(m)
    w = np.zeros((m, n))
    if cubic:
        taps = ((-1, (-f**3 + 2 * f**2 - f) / 2), (0, (3 * f**3 - 5 * f**2 + 2) / 2),
                (1, (-3 * f**3 + 4 * f**2 + f) / 2), (2, (f**3 - f**2) / 2))
    else:
        taps = ((0, 1 - f), (1, f))
    for offset, weight in taps:
        np.add.at(w, (rows, np.clip(j + offset, 0, n - 1)), weight)
    return w


def finer(z: np.ndarray, k: int, cubic: bool) -> np.ndarray:
    """A lattice drawn k times finer, its own points kept where they were."""
    ny, nx = z.shape
    return _weights(ny, k, cubic) @ np.asarray(z, dtype=np.float64) @ _weights(nx, k, cubic).T


def _filled(z: np.ndarray) -> np.ndarray:
    z = np.asarray(z, dtype=np.float64)
    if np.isfinite(z).all():
        return z
    from chatbot.fields.grids import fill_nearest

    return fill_nearest(z[None].astype(np.float32))[0].astype(np.float64)


def simplify(line: np.ndarray, tolerance: float) -> np.ndarray:
    """Douglas-Peucker: the fewest points that stay within `tolerance` of the line."""
    n = len(line)
    if n < 3 or tolerance <= 0:
        return line
    keep = np.zeros(n, dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        p, q = line[a], line[b]
        seg = q - p
        pts = line[a + 1:b] - p
        length = float(np.hypot(*seg))
        if length < 1e-12:
            d = np.hypot(pts[:, 0], pts[:, 1])
        else:
            d = np.abs(seg[0] * pts[:, 1] - seg[1] * pts[:, 0]) / length
        i = int(np.argmax(d))
        if d[i] > tolerance:
            keep[a + 1 + i] = True
            stack.append((a, a + 1 + i))
            stack.append((a + 1 + i, b))
    return line[keep]


def _length(line: np.ndarray) -> float:
    return float(np.hypot(*np.diff(line, axis=0).T).sum()) if len(line) > 1 else 0.0


def isolines(z: np.ndarray, lons: np.ndarray, lats: np.ndarray, levels: list[float],
             tolerance: float, min_length: float = MIN_LINE_DEG) -> dict[float, list[list[list[float]]]]:
    """Each level's lines as lists of [lon, lat], for a field whose rows run north to south.
    Closed lines end where they began."""
    if not levels:
        return {}
    gen = contour_generator(x=np.asarray(lons, dtype=np.float64), y=np.asarray(lats, dtype=np.float64)[::-1],
                            z=np.ascontiguousarray(z[::-1], dtype=np.float64), line_type=LineType.Separate)
    out: dict[float, list[list[list[float]]]] = {}
    for level, lines in zip(levels, gen.multi_lines(levels)):
        parts = []
        for line in lines:
            line = np.asarray(line, dtype=np.float64)
            if len(line) < 2 or _length(line) < min_length:
                continue
            parts.append(np.round(simplify(line, tolerance), DECIMALS).tolist())
        if parts:
            out[level] = parts
    return out


def _bilinear(a: np.ndarray, fy: float, fx: float) -> float:
    from chatbot.fields.service import _bilinear as bilinear

    return bilinear(a, fy, fx)


def _prominence(s: np.ndarray, y0: int, x0: int) -> float:
    """How far a peak of `s` stands above the level at which its basin spills: into a higher
    peak, or out over the edge of the box (what lies beyond is unknown, so the edge counts as a
    way out). A priority flood from the peak, highest cells first."""
    ny, nx = s.shape
    top = s[y0, x0]
    seen = np.zeros(s.shape, dtype=bool)
    seen[y0, x0] = True
    heap = [(-top, y0, x0)]
    level = top
    while heap:
        neg, y, x = heapq.heappop(heap)
        v = -neg
        if v > top:
            return float(top - level)
        level = min(level, v)
        if y in (0, ny - 1) or x in (0, nx - 1):
            return float(top - level)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            yy, xx = y + dy, x + dx
            if not seen[yy, xx]:
                seen[yy, xx] = True
                heapq.heappush(heap, (-s[yy, xx], yy, xx))
    return float(top - level)


def _peak_offset(a: float, b: float, c: float) -> float:
    """Where a parabola through three equally spaced values peaks, from the middle one (-0.5 to 0.5)."""
    d = a - 2 * b + c
    return 0.0 if abs(d) < 1e-12 else float(np.clip((a - c) / (2 * d), -0.5, 0.5))


def centres(z: np.ndarray, lons: np.ndarray, lats: np.ndarray, raw: np.ndarray | None = None,
            prominence: float = CENTRE_PROMINENCE_HPA, limit: int = CENTRES_MAX) -> list[dict]:
    """The pressure centres of a smoothed field (rows north to south): highs and lows standing
    at least `prominence` clear of where their basin spills, never on the box's edge, each with
    its position refined between lattice points and the pressure there (from `raw`, the field
    as the point route reads it, when given)."""
    ny, nx = z.shape
    if ny < 3 or nx < 3:
        return []
    step_x = float(lons[1] - lons[0])
    step_y = float(lats[0] - lats[1])
    out = []
    for kind, mark, sign in (("high", "H", 1.0), ("low", "L", -1.0)):
        s = sign * z
        inner = s[1:-1, 1:-1]
        peak = np.ones(inner.shape, dtype=bool)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy or dx:
                    peak &= inner > s[1 + dy:ny - 1 + dy, 1 + dx:nx - 1 + dx]
        found = []
        for y, x in zip(*np.nonzero(peak)):
            y, x = int(y) + 1, int(x) + 1
            p = _prominence(s, y, x)
            if p < prominence:
                continue
            fy = y + _peak_offset(s[y - 1, x], s[y, x], s[y + 1, x])
            fx = x + _peak_offset(s[y, x - 1], s[y, x], s[y, x + 1])
            value = _bilinear(raw if raw is not None else z, fy, fx)
            found.append({"kind": kind, "mark": mark, "value": round(value, 1),
                          "prominence": round(p, 1),
                          "lon": round(float(lons[0] + fx * step_x), DECIMALS),
                          "lat": round(float(lats[0] - fy * step_y), DECIMALS)})
        found.sort(key=lambda c: -c["prominence"])
        out.extend(found[:limit])
    return out


def corrected(temp: np.ndarray, height: np.ndarray | None, land: np.ndarray | None,
              terrain: np.ndarray | None, k: int, lapse: float = LAPSE_RATE_C_PER_M) -> np.ndarray:
    """The temperature on a lattice k times finer (the terrain's), drawn bilinearly and moved by
    the lapse rate from the model's ground to the real ground over land, as a point is."""
    t = finer(_filled(temp), k, cubic=False)
    if height is None or land is None or terrain is None or land.shape != t.shape or terrain.shape != t.shape:
        return t
    h = finer(_filled(height), k, cubic=False)
    return np.where(land, t + lapse * (h - terrain), t)


def scaled(domain: Domain) -> tuple[int, int]:
    """The smoothing passes and the upsampling for a lattice, so that a finer lattice is smoothed
    over the same distance (about 5 km) and contoured at about the same fineness as the 0.05
    degree one: a pass of [1, 2, 1] adds half a step squared to the variance."""
    r = 0.05 / domain.step
    return max(1, int(round(SMOOTH_PASSES * r * r))), max(1, int(round(UPSAMPLE / r)))


def pressure_lines(raw: np.ndarray, domain: Domain, simplify_deg: float) -> tuple[list[dict], float, float]:
    """A frame's isobars (every whole hPa) and centres as GeoJSON features, with the smoothed
    field's lowest and highest pressure."""
    passes, up = scaled(domain)
    z = smooth(_filled(raw), passes)
    fine = finer(z, up, cubic=True)
    step = domain.step / up
    lons = domain.west + np.arange(fine.shape[1]) * step
    lats = domain.north - np.arange(fine.shape[0]) * step
    lo, hi = float(z.min()), float(z.max())
    levels = [float(v) for v in range(int(np.ceil(lo)), int(np.floor(hi)) + 1)]
    feats = [{"type": "Feature", "properties": {"kind": "isobar", "level": int(level)},
              "geometry": {"type": "MultiLineString", "coordinates": lines}}
             for level, lines in isolines(fine, lons, lats, levels, simplify_deg).items()]
    for c in centres(z, domain.lons, domain.lats, raw=_filled(raw)):
        feats.append({"type": "Feature",
                      "properties": {"kind": c["kind"], "mark": c["mark"], "value": c["value"],
                                     "prominence": c["prominence"]},
                      "geometry": {"type": "Point", "coordinates": [c["lon"], c["lat"]]}})
    return feats, lo, hi


def freezing_lines(field: np.ndarray, domain: Domain, k: int, simplify_deg: float) -> list[dict]:
    """The 0 °C line of a corrected temperature on the fine lattice, as GeoJSON features."""
    step = domain.step / k
    lons = domain.west + np.arange(field.shape[1]) * step
    lats = domain.north - np.arange(field.shape[0]) * step
    lines = isolines(field, lons, lats, [0.0], simplify_deg, min_length=FREEZING_MIN_DEG)
    return [{"type": "Feature", "properties": {"kind": "freezing", "level": 0},
             "geometry": {"type": "MultiLineString", "coordinates": lines[0.0]}}] if lines else []


# -- the service -----------------------------------------------------------------------------------


class Lines:
    """The lines of the kept runs, each frame worked out once and kept with its run."""

    def __init__(self, fields):
        self.f = fields
        self._guard = threading.Lock()
        self._locks: dict[str, threading.Lock] = {}

    def _model(self, domain: str, var: str, model: str | None, run: str | None):
        from chatbot.fields.service import NotReady, Unknown

        if domain not in DOMAINS:
            raise Unknown(f"there is no domain called {domain}")
        if var not in LINES:
            raise Unknown(f"there are no lines for {var}; lines are drawn for {', '.join(LINES)}")
        ds = self.f.model_for(var, model)
        try:
            run, m = self.f._run(ds.id, run)
        except NotReady:
            self.f.ensure(ds.id)
            raise
        if var not in m["variables"]:
            raise Unknown(f"the {ds.short} run {run} has no {var}")
        return ds, run, m

    def _folder(self, ds_id: str, run: str, domain: str, var: str) -> Path:
        return cache.dataset_dir(ds_id, self.f.base) / run / f"lines-v{VERSION}" / domain / var

    def _once(self, path: Path, make) -> bytes:
        try:
            return path.read_bytes()
        except OSError:
            pass
        with self._guard:
            lock = self._locks.setdefault(str(path), threading.Lock())
        with lock:
            try:
                return path.read_bytes()
            except OSError:
                pass
            data = json.dumps(make(), separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
            tmp.write_bytes(data)
            tmp.replace(path)
            return data

    def _statics(self, ds_id: str, run: str):
        """The model's ground on the lattice, and the land and the ground on the fine lattice."""
        land, terrain = self.f.static.fine_arrays()
        height = self.f._array(ds_id, run, "height")
        return height, land, terrain

    def _field(self, ds_id: str, run: str, var: str, domain: Domain, i: int
               ) -> tuple[list[dict], float | None, float | None]:
        raw = self.f._array(ds_id, run, var)[i]
        spec = LINES[var]
        if not np.isfinite(raw).any():  # a frame the model gave nothing for (the WRF's first pressure)
            return [], None, None
        if var == "mslp":
            return pressure_lines(raw, domain, spec.simplify_deg)
        height, land, terrain = self._statics(ds_id, run)
        k = int(round(domain.step / FINE_STEP))
        t = corrected(raw, height, land, terrain, k)
        return freezing_lines(t, domain, k, spec.simplify_deg), float(np.min(t)), float(np.max(t))

    def _head(self, ds, run: str, m: dict, var: str, domain: Domain) -> dict:
        from chatbot.fields.variables import BY_ID

        v = BY_ID[var]
        spec = LINES[var]
        return {"variable": var, "kind": spec.kind, "label": spec.label, "unit": v.unit,
                "levels": spec.levels, "model": ds.id, "model_label": ds.short, "run": m["run"],
                "run_id": run, "domain": domain.id, "credit": ds.credit,
                "corrected_for_height": var == "temp2m" and self.f.static.fine_arrays()[1] is not None}

    def frame(self, domain: str, var: str, frame: str, model: str | None = None,
              run: str | None = None) -> tuple[bytes, str, str]:
        """One frame's lines as GeoJSON bytes, with the model and run they are of."""
        from chatbot.fields.service import Unknown

        ds, run, m = self._model(domain, var, model, run)
        t = parse_stamp(frame)
        frames = self.f._array(ds.id, run, "frames")
        hits = np.nonzero(frames == t)[0] if t is not None and frames is not None else []
        if not len(hits):
            raise Unknown(f"the {ds.short} run {run} has no frame at {frame}; its frames run from "
                          f"{stamp(frames[0])} to {stamp(frames[-1])}" if frames is not None and len(frames)
                          else f"the {ds.short} run {run} has no frames")
        i = int(hits[0])
        d = self.f.lattice_of(ds)  # drawn on the model's own lattice, whichever box was named

        def make() -> dict:
            feats, lo, hi = self._field(ds.id, run, var, d, i)
            out = {"type": "FeatureCollection", **self._head(ds, run, m, var, d), "valid": iso(int(frames[i])),
                   "stamp": stamp(int(frames[i])), "min": None if lo is None else round(lo, 1),
                   "max": None if hi is None else round(hi, 1), "features": feats}
            if lo is None:
                from chatbot.fields.variables import BY_ID

                out["note"] = f"{ds.short} gives no {BY_ID[var].label.lower()} at this frame"
            return out

        data = self._once(self._folder(ds.id, run, d.id, var) / f"{stamp(int(frames[i]))}.json", make)
        return data, ds.id, run

    def index(self, domain: str, var: str, model: str | None = None,
              run: str | None = None) -> tuple[bytes, str, str]:
        """The run's frames with the range of the field each line is drawn from (the smoothed
        pressure; the corrected temperature), and for the freezing line whether the run goes
        below 0 °C anywhere in the box."""
        ds, run, m = self._model(domain, var, model, run)
        d = self.f.lattice_of(ds)

        def make() -> dict:
            frames = self.f._array(ds.id, run, "frames")
            cube = self.f._array(ds.id, run, var)
            statics = self._statics(ds.id, run) if var == "temp2m" else None
            k = int(round(d.step / FINE_STEP))
            passes, _ = scaled(d)
            rows = []
            for i, t in enumerate(frames):
                if not np.isfinite(cube[i]).any():
                    rows.append({"valid": iso(int(t)), "stamp": stamp(int(t)), "min": None, "max": None})
                    continue
                if var == "mslp":
                    z = smooth(_filled(cube[i]), passes)
                else:
                    z = corrected(cube[i], *statics, k)
                rows.append({"valid": iso(int(t)), "stamp": stamp(int(t)),
                             "min": round(float(z.min()), 1), "max": round(float(z.max()), 1)})
            out = {**self._head(ds, run, m, var, d), "frames": rows}
            if var == "temp2m":
                crossing = [r for r in rows if r["min"] is not None and r["min"] <= 0 <= r["max"]]
                out["crosses_zero"] = bool(crossing)
                out["frames_crossing"] = len(crossing)
            return out

        data = self._once(self._folder(ds.id, run, d.id, var) / "index.json", make)
        return data, ds.id, run


def lines_of(fields) -> Lines:
    """The fields service's lines (made on first use)."""
    lines = getattr(fields, "lines_service", None)
    if lines is None:
        lines = Lines(fields)
        fields.lines_service = lines
    return lines
