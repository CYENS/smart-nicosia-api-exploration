"""What the twin reads from EUMETSAT's view service, and over which box.

Three layers of the Meteosat Third Generation imager (MTG-I, over 0 degrees), each a WMS layer
with a time dimension: the GeoColour picture (true colour by day, the city lights and the
infrared's cloud by night), the infrared window at 10.5 micrometres (cloud tops by their
warmth, day and night alike) and the Lightning Imager's accumulated flash area. A frame is one
time of one layer, drawn over the box below as a PNG in Web Mercator, so the page lays it on
the map with four corners and nothing is stretched.

The box is the forecast's own (31.5 to 35.2 E, 33.8 to 36.3 N) with a margin, so the island's
view never shows a frame's edge, at about 0.8 km a pixel: finer than the imager itself over
Cyprus (about 1 km for the picture, 2 km for the infrared and the flashes).
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import urlencode

SERVICE = "https://view.eumetsat.int/geoserver"
R = 6378137.0  # Web Mercator's sphere


@dataclass(frozen=True)
class Layer:
    id: str  # the twin's name: visible | infrared | lightning
    wms: str  # the service's layer: mtg_fd:rgb_geocolour
    style: str  # the service's style ("" for its own default)
    step_s: int  # how often a frame is made
    label: str
    title: str  # what it is, in the legend's words

    @property
    def caps_url(self) -> str:
        """The layer's own capabilities: about 2 KB, against 280 KB for the whole service."""
        ns, name = self.wms.split(":", 1)
        return f"{SERVICE}/{ns}/{name}/ows?service=WMS&version=1.3.0&request=GetCapabilities"


LAYERS: dict[str, Layer] = {
    "visible": Layer("visible", "mtg_fd:rgb_geocolour", "", 600, "Visible",
                     "The sky from space: by day as the eye would see it, by night the city lights "
                     "with the cloud the infrared sees"),
    "infrared": Layer("infrared", "mtg_fd:ir105_hrfi", "mtg_fd:mtg_fd_ir105_hrfi_grayscale", 600, "Infrared",
                      "Cloud by the cold of its top, day and night alike: the colder and higher, the whiter"),
    "lightning": Layer("lightning", "mtg_fd:li_afa", "", 300, "Lightning",
                       "Where lightning flashed, seen from space by the Lightning Imager"),
}
IMAGERY = ("visible", "infrared")  # the satellite layer's options; lightning is the overlay


@dataclass(frozen=True)
class Box:
    west: float
    south: float
    east: float
    north: float
    width: int

    @property
    def mercator(self) -> tuple[float, float, float, float]:
        return (merc_x(self.west), merc_y(self.south), merc_x(self.east), merc_y(self.north))

    @property
    def height(self) -> int:
        x0, y0, x1, y1 = self.mercator
        return int(round(self.width * (y1 - y0) / (x1 - x0)))

    def lonlat(self, px: float, py: float) -> tuple[float, float]:
        """The point at a pixel's centre (column, row from the north edge)."""
        x0, y0, x1, y1 = self.mercator
        x = x0 + (px + 0.5) / self.width * (x1 - x0)
        y = y1 - (py + 0.5) / self.height * (y1 - y0)
        return lon_of(x), lat_of(y)

    def pixel(self, lon: float, lat: float) -> tuple[float, float]:
        """Fractional (column, row) of a point."""
        x0, y0, x1, y1 = self.mercator
        return ((merc_x(lon) - x0) / (x1 - x0) * self.width - 0.5,
                (y1 - merc_y(lat)) / (y1 - y0) * self.height - 0.5)

    def pixel_km(self, lat: float) -> float:
        """A pixel's side on the ground at a latitude, in km."""
        x0, _, x1, _ = self.mercator
        return (x1 - x0) / self.width * math.cos(math.radians(lat)) / 1000

    def public(self) -> dict:
        return {"bbox": [self.west, self.south, self.east, self.north], "width": self.width,
                "height": self.height,
                # The image's corners for a map: top left, top right, bottom right, bottom left.
                "coordinates": [[self.west, self.north], [self.east, self.north],
                                [self.east, self.south], [self.west, self.south]],
                "crs": "EPSG:3857"}


BOX = Box(29.0, 32.0, 38.0, 38.0, 1024)


def merc_x(lon: float) -> float:
    return R * math.radians(lon)


def merc_y(lat: float) -> float:
    return R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def lon_of(x: float) -> float:
    return math.degrees(x / R)


def lat_of(y: float) -> float:
    return math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2)


def getmap_url(layer: Layer, t: int, box: Box = BOX) -> str:
    x0, y0, x1, y1 = box.mercator
    q = {"service": "WMS", "version": "1.3.0", "request": "GetMap", "layers": layer.wms, "styles": layer.style,
         "crs": "EPSG:3857", "bbox": f"{x0:.1f},{y0:.1f},{x1:.1f},{y1:.1f}", "width": box.width,
         "height": box.height, "format": "image/png", "transparent": "true", "time": iso(t)}
    return f"{SERVICE}/ows?{urlencode(q)}"


# -- times ------------------------------------------------------------------------------------------

STAMP = re.compile(r"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z$")


def stamp(t: int) -> str:
    """A frame's time in a URL or a file name: 20261205T0650Z."""
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y%m%dT%H%MZ")


def parse_stamp(s: str) -> int | None:
    m = STAMP.match(s)
    if not m:
        return None
    y, mo, d, h, mi = (int(x) for x in m.groups())
    try:
        return int(datetime(y, mo, d, h, mi, tzinfo=timezone.utc).timestamp())
    except ValueError:
        return None


def iso(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> int:
    return int(datetime.fromisoformat(s.strip().replace("Z", "+00:00")).timestamp())


def floor_to(t: int, step: int) -> int:
    return t - t % step
