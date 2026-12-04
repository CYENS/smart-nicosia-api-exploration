"""Quantities the bucket doesn't store, computed as Open-Meteo's API computes them for a point,
so the map and the spot table agree. Every function takes and returns numpy arrays."""

from __future__ import annotations

import numpy as np

# Magnus coefficients over water (Alduchov and Eskridge 1996), as Open-Meteo uses them.
MAGNUS_A = 17.625
MAGNUS_B = 243.04


def speed(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    return np.hypot(u, v)


def direction_from(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Where the air (or the sea) comes from, in degrees clockwise from north: 270 is a westerly."""
    return (np.degrees(np.arctan2(-np.asarray(u), -np.asarray(v))) + 360.0) % 360.0


def toward(from_deg: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """A unit vector (u east, v north) pointing where something coming from `from_deg` goes."""
    a = np.radians(np.asarray(from_deg, dtype=np.float64))
    return (-np.sin(a)).astype(np.float32), (-np.cos(a)).astype(np.float32)


def dew_point(t_c: np.ndarray, rh_pct: np.ndarray) -> np.ndarray:
    rh = np.clip(np.asarray(rh_pct, dtype=np.float64), 0.1, 100.0)
    t = np.asarray(t_c, dtype=np.float64)
    g = np.log(rh / 100.0) + MAGNUS_A * t / (MAGNUS_B + t)
    return (MAGNUS_B * g / (MAGNUS_A - g)).astype(np.float32)


def relative_humidity(t_c: np.ndarray, td_c: np.ndarray) -> np.ndarray:
    t = np.asarray(t_c, dtype=np.float64)
    td = np.asarray(td_c, dtype=np.float64)
    rh = 100.0 * np.exp(MAGNUS_A * td / (MAGNUS_B + td) - MAGNUS_A * t / (MAGNUS_B + t))
    return np.clip(rh, 0.0, 100.0).astype(np.float32)


def apparent_temperature(t_c: np.ndarray, rh_pct: np.ndarray, wind_ms: np.ndarray,
                         shortwave_wm2: np.ndarray | None = None) -> np.ndarray:
    """The Australian apparent temperature (Steadman 1994), with sunshine where the model gives
    it: how warm the air feels from its temperature, humidity, the wind and the sun."""
    t = np.asarray(t_c, dtype=np.float64)
    ws = np.asarray(wind_ms, dtype=np.float64)
    e = np.asarray(rh_pct, dtype=np.float64) / 100.0 * 6.105 * np.exp(17.27 * t / (237.7 + t))
    if shortwave_wm2 is None:
        at = t + 0.33 * e - 0.70 * ws - 4.00
    else:
        q = np.nan_to_num(np.asarray(shortwave_wm2, dtype=np.float64), nan=0.0)
        at = t + 0.348 * e - 0.70 * ws + 0.70 * q / (ws + 10.0) - 4.25
    return at.astype(np.float32)


def mean_over_steps(series: np.ndarray, times: np.ndarray, frames: np.ndarray,
                    step_s: int) -> np.ndarray:
    """Each frame's mean of an hourly (or `step_s`) amount over the model's step ending at the
    frame: (cells, len(times)) to (cells, len(frames)). The first frame's step is one series step."""
    out = np.full((series.shape[0], frames.size), np.nan, dtype=np.float32)
    pos = np.searchsorted(times, frames)
    prev = None
    for k, f in enumerate(frames):
        hi = int(pos[k])
        if hi >= times.size or times[hi] != f:
            prev = f
            continue
        lo = hi if prev is None else int(np.searchsorted(times, prev, side="right"))
        lo = min(lo, hi)
        window = series[:, lo:hi + 1]
        with np.errstate(invalid="ignore"):
            out[:, k] = np.nanmean(window, axis=1) if window.shape[1] > 1 else window[:, 0]
        prev = f
    return out


def accumulated(series: np.ndarray, times: np.ndarray, frames: np.ndarray,
                start: int) -> np.ndarray:
    """The total of an hourly amount from `start` (the run's first hour, which counts nothing)
    up to each frame: (cells, len(frames)). Missing hours count as none."""
    after = times > start
    total = np.cumsum(np.where(after[None, :], np.nan_to_num(series, nan=0.0), 0.0), axis=1)
    pos = np.searchsorted(times, frames)
    out = np.full((series.shape[0], frames.size), np.nan, dtype=np.float32)
    for k, f in enumerate(frames):
        if pos[k] < times.size and times[pos[k]] == f:
            out[:, k] = 0.0 if f <= start else total[:, pos[k]]
    return out


def at_frames(series: np.ndarray, times: np.ndarray, frames: np.ndarray) -> np.ndarray:
    """The series' values at each frame's valid time (NaN where the series has no such time)."""
    pos = np.searchsorted(times, frames)
    out = np.full((series.shape[0], frames.size), np.nan, dtype=np.float32)
    ok = (pos < times.size)
    ok[ok] = times[pos[ok]] == frames[ok]
    out[:, ok] = series[:, pos[ok]]
    return out
