"""The boxes forecast fields are drawn over, and the display lattice of each.

A lattice is regular in latitude and longitude. Row 0 is the north edge and column 0 the west
edge, as in an image, and each pixel of a strip is centred on a lattice point: the box's edges
are the outermost points, and the image covers half a step more on every side (`extent`).
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property

import numpy as np


@dataclass(frozen=True)
class Domain:
    id: str
    label: str
    west: float
    south: float
    east: float
    north: float
    step: float

    @property
    def nx(self) -> int:
        return int(round((self.east - self.west) / self.step)) + 1

    @property
    def ny(self) -> int:
        return int(round((self.north - self.south) / self.step)) + 1

    @cached_property
    def lons(self) -> np.ndarray:
        return np.round(self.west + np.arange(self.nx) * self.step, 6)

    @cached_property
    def lats(self) -> np.ndarray:
        return np.round(self.north - np.arange(self.ny) * self.step, 6)

    @cached_property
    def mesh(self) -> tuple[np.ndarray, np.ndarray]:
        """(lat, lon) of every lattice point, each (ny, nx)."""
        lon, lat = np.meshgrid(self.lons, self.lats)
        return lat, lon

    def contains(self, lat: float, lon: float) -> bool:
        return self.south <= lat <= self.north and self.west <= lon <= self.east

    def index(self, lat: float, lon: float) -> tuple[float, float]:
        """Fractional (row, column) of a point on the lattice."""
        return (self.north - lat) / self.step, (lon - self.west) / self.step

    def public(self) -> dict:
        h = self.step / 2
        return {
            "id": self.id,
            "label": self.label,
            "bbox": [self.west, self.south, self.east, self.north],
            "extent": [round(self.west - h, 6), round(self.south - h, 6),
                       round(self.east + h, 6), round(self.north + h, 6)],
            "nx": self.nx,
            "ny": self.ny,
            "step_deg": self.step,
            "layout": "Row 0 is the north edge and column 0 the west edge. Each pixel is centred "
                      "on a lattice point: bbox holds the outermost points, extent the image's "
                      "edges.",
        }


# The island and the sea around it, the default map (docs/weather-forecast-maps.md).
CYPRUS = Domain("cyprus", "Cyprus and its seas", 31.5, 33.8, 35.2, 36.3, 0.05)
# The same box on a lattice two and a half times finer, for a model sharper than 5 km (the
# Department of Meteorology's 2.5 km WRF): finer than its own grid both ways, so drawing it here
# keeps every detail it has. The same box, so the land and terrain textures fit it unchanged, and
# every point of the 0.05 degree lattice is a point of this one's box.
CYPRUS_FINE = Domain("cyprus_2km", "Cyprus and its seas, 2 km", 31.5, 33.8, 35.2, 36.3, 0.02)

DOMAINS: dict[str, Domain] = {d.id: d for d in (CYPRUS, CYPRUS_FINE)}
