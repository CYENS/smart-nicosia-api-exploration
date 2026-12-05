"""The one rule for where snow falls: every answer about snow in the twin comes through here (the
flakes on the map, /api/snow, the chat's get_snow and the snow the spot forecast states).

Snow falls where precipitation falls and the wet bulb temperature on the ground is at or below
SNOW_WET_BULB_C. A falling flake cools as it evaporates, so the wet bulb (the temperature of a
wetted surface in the air) says more about whether it melts on the way down than the air
temperature alone does: in dry air snow reaches the ground at 3 or 4 °C. Wet bulb schemes
partition rain from snow better than air temperature schemes (Wang et al. 2019, Geophysical
Research Letters, doi 10.1029/2019GL085722; Behrangi et al. 2018), and the thresholds found for
the change from rain to snow by wet bulb sit around 0.5 to 1.5 °C (Cui et al. 2020, Journal of
Hydrometeorology, found 0.5 °C matched the snow line seen in snow depth in mountain basins). 1 °C
is the middle of that, a little generous, so a marginal snowfall on the summit isn't missed.

The wet bulb comes from the WMO's psychrometer formula for a ventilated (Assmann) psychrometer,
with the air's pressure at the height of the ground (WMO-No. 8, Guide to Instruments and Methods
of Observation, Volume I, Chapter 4, Annex 4.B):

    e = e_w(Tw) - 6.53e-4 * (1 + 0.000944 * Tw) * p * (T - Tw)

where e is the vapour pressure of the air (the saturation pressure at the dew point) and e_w the
saturation vapour pressure over water (Magnus, from the same annex). It is solved for Tw by
bisection between the dew point and the air temperature, where it always lies.

Temperature and dew point come from the forecast fields moved to the real ground by the lapse
rate (chatbot/fields/downscale.py: 6.5 °C for every 1,000 m), exactly as every other forecast
number in the twin is. The snow line is the height at which the wet bulb is SNOW_WET_BULB_C:
above it what falls is snow.

The rate is the precipitation as water turned into fresh snow by Open-Meteo's own ratio (7 cm of
snow for 10 mm of water), so the twin's snow agrees with the snowfall Open-Meteo states, which
is a cross check only: Open-Meteo's snowfall belongs to the model cell's mean height, hundreds
of metres below Olympos, so alone it misses the snow on the summit.

Measured: a station with precipitation in the last hour and the air at or below MEASURED_AIR_C is
measuring snow (or sleet). An unheated gauge catches snow badly, so a dry gauge in cold air never
says "not snowing" by itself.
"""

from __future__ import annotations

import math

import numpy as np

from chatbot.fields.downscale import LAPSE_RATE_C_PER_M

SNOW_WET_BULB_C = 1.0  # snow where the wet bulb on the ground is at or below this
MEASURED_AIR_C = 1.5  # a station measuring precipitation at or below this is measuring snow
PRECIP_MIN_MM_H = 0.1  # less than this is not falling at all (a model's drizzle of numbers)
GAUGE_MIN_MM = 0.1  # the smallest amount a Met gauge reports in an hour
SNOW_CM_PER_MM = 0.7  # Open-Meteo's ratio: 7 cm of fresh snow for 10 mm of water
TOO_WARM_MARGIN_C = 1.0  # a measured wet bulb this far above the threshold, moved to the top, rules snow out
LAPSE = LAPSE_RATE_C_PER_M
SNOW_LINE_RANGE_M = (-400.0, 4500.0)  # where the snow line is looked for


def pressure_hpa(z_m):
    """The standard atmosphere's pressure at a height (ICAO, hPa)."""
    z = np.asarray(z_m, dtype=np.float64)
    return 1013.25 * np.power(np.clip(1 - 2.25577e-5 * z, 0.05, None), 5.25588)


def saturation_hpa(t_c):
    """Saturation vapour pressure over water (Magnus, WMO-No. 8 Annex 4.B), hPa."""
    t = np.asarray(t_c, dtype=np.float64)
    return 6.112 * np.exp(17.62 * t / (243.12 + t))


def dew_point_from_humidity(t_c, rh_pct):
    """The dew point from the air temperature and relative humidity (Magnus inverted)."""
    t = np.asarray(t_c, dtype=np.float64)
    rh = np.clip(np.asarray(rh_pct, dtype=np.float64), 1.0, 100.0)
    g = np.log(rh / 100.0) + 17.62 * t / (243.12 + t)
    return 243.12 * g / (17.62 - g)


def wet_bulb(t_c, td_c, p_hpa=1013.25, iterations: int = 26):
    """The psychrometric wet bulb temperature (°C) from the air temperature, the dew point and
    the pressure, by bisection between the dew point and the air temperature. Works on numbers
    and on arrays alike; a dew point above the air temperature is taken as saturated air."""
    t = np.asarray(t_c, dtype=np.float64)
    td = np.minimum(np.asarray(td_c, dtype=np.float64), t)
    p = np.asarray(p_hpa, dtype=np.float64)
    e = saturation_hpa(td)
    lo, hi = np.array(td, copy=True), np.array(t, copy=True)
    lo, hi = np.broadcast_arrays(lo, hi)
    lo, hi = lo.copy(), hi.copy()
    for _ in range(iterations):
        mid = (lo + hi) / 2
        # Too warm a guess gives more vapour than the air holds: f > 0.
        f = saturation_hpa(mid) - 6.53e-4 * (1 + 0.000944 * mid) * p * (t - mid) - e
        hot = f > 0
        hi = np.where(hot, mid, hi)
        lo = np.where(hot, lo, mid)
    out = (lo + hi) / 2
    return float(out) if out.ndim == 0 else out


def at_height(t0_c, td0_c, z0_m, z_m, lapse: float = LAPSE):
    """The temperature and dew point at height z, from their values at z0, moved by the lapse
    rate as the forecast fields move them (both by the same rate, as downscale.py does)."""
    dz = np.asarray(z0_m, dtype=np.float64) - np.asarray(z_m, dtype=np.float64)
    return np.asarray(t0_c) + lapse * dz, np.asarray(td0_c) + lapse * dz


def wet_bulb_at(t0_c, td0_c, z0_m, z_m):
    """The wet bulb at height z from the temperature and dew point at z0."""
    t, td = at_height(t0_c, td0_c, z0_m, z_m)
    return wet_bulb(t, td, pressure_hpa(z_m))


def snow_line(t0_c, td0_c, z0_m, threshold: float = SNOW_WET_BULB_C, iterations: int = 22):
    """The height (m above sea level) at which the wet bulb is `threshold`, given the
    temperature and dew point at z0: above it, what falls is snow. The wet bulb falls steadily
    with height, so the line is found by bisection over SNOW_LINE_RANGE_M. Below the range's
    floor (snow to the sea) it is the floor's value clipped to 0; above its top, NaN."""
    t0 = np.asarray(t0_c, dtype=np.float64)
    td0 = np.asarray(td0_c, dtype=np.float64)
    z0 = np.asarray(z0_m, dtype=np.float64)
    t0, td0, z0 = np.broadcast_arrays(t0, td0, z0)
    lo = np.full(t0.shape, SNOW_LINE_RANGE_M[0])
    hi = np.full(t0.shape, SNOW_LINE_RANGE_M[1])
    w_lo = wet_bulb_at(t0, td0, z0, lo)
    w_hi = wet_bulb_at(t0, td0, z0, hi)
    for _ in range(iterations):
        mid = (lo + hi) / 2
        warm = wet_bulb_at(t0, td0, z0, mid) > threshold
        lo = np.where(warm, mid, lo)
        hi = np.where(warm, hi, mid)
    z = (lo + hi) / 2
    z = np.where(w_lo <= threshold, 0.0, z)  # snow down to the sea
    z = np.where(w_hi > threshold, np.nan, z)  # no snow anywhere a mountain could reach
    z = np.maximum(z, 0.0)
    return float(z) if z.ndim == 0 else z


def snows(wet_bulb_c, precip_mm_h) -> np.ndarray | bool:
    """Whether what falls is snow, by the rule."""
    s = (np.asarray(wet_bulb_c) <= SNOW_WET_BULB_C) & (np.asarray(precip_mm_h) >= PRECIP_MIN_MM_H)
    return bool(s) if np.ndim(s) == 0 else s


def rate_cm_h(precip_mm_h, snowing) -> np.ndarray | float:
    """Fresh snow in cm an hour from precipitation as water, where it is snow."""
    r = np.where(np.asarray(snowing), np.asarray(precip_mm_h, dtype=np.float64) * SNOW_CM_PER_MM, 0.0)
    return float(r) if np.ndim(r) == 0 else r


def measured_snow(air_c: float | None, precip_1h_mm: float | None) -> bool | None:
    """What one station says: True when its gauge has precipitation in the last hour with the air
    at or below MEASURED_AIR_C; False when its gauge has precipitation in air too warm for snow;
    None when the gauge is dry (snow may be falling that an unheated gauge doesn't catch) or the
    readings are missing."""
    if air_c is None or precip_1h_mm is None or not math.isfinite(air_c):
        return None
    if precip_1h_mm >= GAUGE_MIN_MM:
        return air_c <= MEASURED_AIR_C
    return None


def too_warm_at(t_c: float, td_c: float, z_m: float, top_m: float) -> bool:
    """Whether a measured air temperature and dew point, moved up to `top_m` (the highest ground
    the snow could fall on), leave the wet bulb there more than TOO_WARM_MARGIN_C above the
    threshold: then it can't be snowing on that ground, whatever a model says."""
    return wet_bulb_at(t_c, td_c, z_m, max(top_m, z_m)) > SNOW_WET_BULB_C + TOO_WARM_MARGIN_C
