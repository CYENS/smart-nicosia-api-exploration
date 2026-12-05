"""The sky from space over Cyprus: Meteosat's picture and infrared every ten minutes and the
Lightning Imager's flashes every five, from EUMETSAT's view service, fetched lazily and kept for
48 hours (docs/weather-satellite.md)."""

from chatbot.satellite.layers import BOX, IMAGERY, LAYERS
from chatbot.satellite.service import (CREDIT, BadTime, Before, Capped, NotYet, Satellite, SatelliteError,
                                       Unavailable, satellite_of)

__all__ = ["BOX", "IMAGERY", "LAYERS", "CREDIT", "BadTime", "Before", "Capped", "NotYet", "Satellite",
           "SatelliteError", "Unavailable", "satellite_of"]
