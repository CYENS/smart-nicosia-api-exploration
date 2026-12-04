"""Forecast fields for the whole of Cyprus and its sea: whole model grids read from Open-Meteo's
open data bucket, drawn on a display lattice, and served to the page as PNG strips with a
catalogue (docs/forecast-fields.md, docs/weather-forecast-maps.md)."""

from chatbot.fields.service import Fields, NotReady, Unknown, fields_of

__all__ = ["Fields", "NotReady", "Unknown", "fields_of"]
