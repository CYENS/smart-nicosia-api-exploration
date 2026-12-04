"""The variables a forecast field can show, and how each is packed into 8 bits.

A value is stored as a byte: value = offset + scale * byte. Scale and offset are fixed per
variable, never per frame, so the page can blend two hours in its shader without unpacking each
differently. The quantum (one step of the byte) is fine enough for colour; precise numbers go to
the probe, the table and the chat as JSON, never from the texture.

`time` says what a frame's value means at its valid time:

- instant: the value at that moment (wind, temperature, cloud, pressure).
- mean_over_step: the mean rate over the model's step ending then (rain in mm an hour: a 3 hourly
  frame is the mean of its three hours, so the step's total is the rate times the step).
- since_run_start: the total from the run's first hour up to then (accumulated rain). The page
  draws the rain over a range as the difference of two frames.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Variable:
    id: str
    label: str
    unit: str
    kind: str  # scalar | vector (u and v; for a direction, a unit vector)
    group: str
    offset: float
    scale: float
    time: str = "instant"
    mask: str | None = None  # "sea": modelled over the sea only
    downscale: str | None = None  # "lapse_rate": corrected for the height of the ground
    note: str = ""

    @property
    def top(self) -> float:
        return self.offset + self.scale * 255

    def encode(self, values: np.ndarray) -> np.ndarray:
        """Bytes for values (NaN must be filled before), clipped to the variable's range."""
        b = np.rint((np.asarray(values, dtype=np.float64) - self.offset) / self.scale)
        return np.clip(np.nan_to_num(b, nan=0.0), 0, 255).astype(np.uint8)

    def decode(self, data: np.ndarray) -> np.ndarray:
        return self.offset + self.scale * np.asarray(data, dtype=np.float64)

    def public(self) -> dict:
        return {
            "id": self.id,
            "label": self.label,
            "unit": self.unit,
            "kind": self.kind,
            "group": self.group,
            "unscale": {"offset": self.offset, "scale": self.scale},
            "range": [self.offset, round(self.top, 6)],
            "time": self.time,
            "mask": self.mask,
            "downscale": self.downscale,
            "note": self.note or None,
            "channels": ("R u, G v, B coverage" if self.kind == "vector"
                         else "R value, G coverage, B unused"),
        }


WIND = dict(offset=-40.0, scale=0.3125)  # -40 to 39.7 m/s, byte 128 is exactly calm
TEMP = dict(offset=-25.0, scale=0.3)  # -25 to 51.5 degrees C
CLOUD = dict(offset=0.0, scale=0.4)  # 0 to 102 percent
DIRECTION = dict(offset=-1.0, scale=0.0078125)  # a unit vector, byte 128 is 0
TOWARD = ("A unit vector pointing where the waves travel (u east, v north), so directions "
          "blend smoothly; the probe gives the direction they come from in degrees")
HEIGHT_M = dict(offset=0.0, scale=0.05)  # 0 to 12.75 m
PERIOD_S = dict(offset=0.0, scale=0.1)  # 0 to 25.5 s

VARIABLES: tuple[Variable, ...] = (
    Variable("wind10m", "Wind at 10 m", "m/s", "vector", "wind", **WIND,
             note="u and v: the direction the air moves toward"),
    Variable("gust10m", "Gusts at 10 m", "m/s", "scalar", "wind", offset=0.0, scale=0.25,
             note="The strongest gust in the hour before the frame"),
    Variable("wind100m", "Wind at 100 m", "m/s", "vector", "wind", **WIND),
    Variable("temp2m", "Temperature", "°C", "scalar", "temperature", **TEMP,
             downscale="lapse_rate"),
    Variable("feels2m", "Feels like", "°C", "scalar", "temperature", **TEMP,
             downscale="lapse_rate",
             note="The Australian apparent temperature (Steadman 1994) from temperature, "
                  "humidity, wind and sunshine, as Open-Meteo computes it"),
    Variable("dew2m", "Dew point", "°C", "scalar", "temperature", **TEMP,
             downscale="lapse_rate"),
    Variable("precip", "Rain", "mm/h", "scalar", "rain", offset=0.0, scale=0.1,
             time="mean_over_step", note="Rain, snow and showers as water"),
    Variable("precip_accum", "Rain since the run began", "mm", "scalar", "rain",
             offset=0.0, scale=1.0, time="since_run_start",
             note="The rain over a range is the later frame minus the earlier one"),
    Variable("cloud", "Cloud", "%", "scalar", "cloud", **CLOUD),
    Variable("cloud_low", "Low cloud", "%", "scalar", "cloud", **CLOUD),
    Variable("cloud_mid", "Middle cloud", "%", "scalar", "cloud", **CLOUD),
    Variable("cloud_high", "High cloud", "%", "scalar", "cloud", **CLOUD),
    Variable("mslp", "Pressure at sea level", "hPa", "scalar", "pressure",
             offset=940.0, scale=0.4),
    Variable("wave_height", "Waves", "m", "scalar", "waves", **HEIGHT_M, mask="sea",
             note="Significant height of the wind waves and swell together"),
    Variable("wave_dir", "Wave direction", "", "vector", "waves", **DIRECTION, mask="sea",
             note=TOWARD),
    Variable("wave_period", "Wave period", "s", "scalar", "waves", **PERIOD_S, mask="sea"),
    Variable("swell_height", "Swell", "m", "scalar", "waves", **HEIGHT_M, mask="sea"),
    Variable("swell_dir", "Swell direction", "", "vector", "waves", **DIRECTION, mask="sea",
             note=TOWARD),
    Variable("swell_period", "Swell period", "s", "scalar", "waves", **PERIOD_S, mask="sea"),
    Variable("wind_wave_height", "Wind waves", "m", "scalar", "waves", **HEIGHT_M,
             mask="sea"),
    Variable("wind_wave_dir", "Wind wave direction", "", "vector", "waves", **DIRECTION,
             mask="sea", note=TOWARD),
    Variable("wind_wave_period", "Wind wave period", "s", "scalar", "waves", **PERIOD_S,
             mask="sea"),
    Variable("sst", "Sea temperature", "°C", "scalar", "sea", offset=10.0, scale=0.1,
             mask="sea"),
    Variable("pm2_5", "PM2.5", "µg/m³", "scalar", "air", offset=0.0, scale=2.0),
    Variable("pm10", "PM10", "µg/m³", "scalar", "air", offset=0.0, scale=4.0),
    Variable("dust", "Saharan dust", "µg/m³", "scalar", "air", offset=0.0, scale=8.0,
             note="Dust near the ground"),
    Variable("uv", "UV index", "", "scalar", "air", offset=0.0, scale=0.1),
    Variable("cape", "Thunderstorm energy (CAPE)", "J/kg", "scalar", "thunder",
             offset=0.0, scale=20.0),
    Variable("visibility", "Visibility", "m", "scalar", "visibility", offset=0.0, scale=100.0),
)

BY_ID: dict[str, Variable] = {v.id: v for v in VARIABLES}
