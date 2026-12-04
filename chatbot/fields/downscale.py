"""Temperatures corrected for the height of the ground.

A model's cell is 5 to 25 km across and its ground is the cell's mean height, so on Troodos's
slopes it can be several hundred metres off the real ground. Air cools about 6.5 °C for every
1,000 m up, so a temperature (and a dew point, and how warm it feels) is moved by that rate from
the model's ground to the real one. Over land only: the sea is at sea level in every model.

The page does the same in its shader (the terrain texture and each model's ground texture), and
both are tested against tests/fixtures/forecast_downscale.json, so the map and the chat agree.
Rain, wind and cloud are never adjusted: a lapse rate says nothing about them.

Honest wording for the legend: "Adjusted for the height of the ground (6.5 °C for every
1,000 m). On calm, clear nights cold air settles in valleys, and there it can be several degrees
colder than shown."
"""

from __future__ import annotations

LAPSE_RATE_C_PER_M = 0.0065


def downscale(temp_c: float, model_ground_m: float | None, ground_m: float | None,
              land: bool = True, lapse: float = LAPSE_RATE_C_PER_M) -> float:
    """`temp_c` moved from the model's ground to the real ground, or as it is when either
    height is unknown or the point is at sea."""
    if not land or model_ground_m is None or ground_m is None:
        return temp_c
    return temp_c + lapse * (model_ground_m - ground_m)
