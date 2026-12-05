"""Per-conversation storage for map layers and datasets.

Data tools put big results here and hand the model a short reference (`layer_ref`, `data_ref`).
The browser fetches layers by reference, and `show_chart` fills a chart's data from a dataset,
so neither the GeoJSON nor the numbers pass through the model.
"""

from __future__ import annotations

import itertools
import re
import threading

from chatbot import sources as data_sources

# Colours per state, shared with the frontend legend. Chosen for contrast on light and dark maps.
STATE_COLORS: dict[str, str] = {
    "on": "#f5b700", "off": "#64748b", "offline": "#dc2626", "unknown": "#a3a3a3",
    "free": "#16a34a", "occupied": "#dc2626",
    "low": "#16a34a", "medium": "#eab308", "high": "#f97316", "full": "#b91c1c",
    "very_low": "#16a34a",  "very_high": "#7e22ce",
    "connected": "#2563eb", "disconnected": "#dc2626",
    "ok": "#16a34a", "no_heartbeat": "#f97316", "not_reported": "#dc2626",
    "place": "#7c3aed", "stop": "#0f766e", "route": "#3d8bff", "alarm": "#dc2626",
    "camera": "#0ea5e9",
    "dangerous": "#dc2626", "needs_repair": "#f59e0b", "you": "#3d8bff",
    "usual route": "#94a3b8",
    # Places found on the web (locate_web_places): at the door, or only on their street.
    "from the web": "#e046f0", "on its street": "#c9a3d6",
    # High places with a view (find_high_places).
    "viewpoint": "#22d3ee", "public lookout": "#c084fc", "high ground": "#a3e635",
    # Buildings as the 2019 flight found them against the 2014 survey (find_height_changes).
    "taller": "#34d399", "lower": "#fbbf24", "gone": "#f43f5e",
    # Tonight in Nicosia (whats_on_tonight).
    "on duty": "#10b981", "event": "#ec4899", "open now": "#f59e0b",
    # Accommodation price tiers (search_accommodation).
    "budget": "#22c55e", "midrange": "#38bdf8", "upscale": "#a855f7",
    "luxury": "#ffae45", "directory": "#94a3b8",
    # Snow on Cyprus (get_snow): where it falls, and the places where it doesn't.
    "snowing": "#dbe9ff", "dry": "#8798b0",
}


class SessionStore:
    def __init__(self) -> None:
        self.layers: dict[str, dict] = {}
        self.datasets: dict[str, dict] = {}
        self._ids = itertools.count(1)
        self._lock = threading.Lock()

    def _ref(self, prefix: str, hint: str) -> str:
        slug = re.sub(r"[^a-z0-9]+", "_", hint.lower()).strip("_")[:24] or "item"
        with self._lock:
            return f"{prefix}{next(self._ids)}_{slug}"

    def add_layer(self, hint: str, features: list[dict], *, geometry: str,
                  title: str, legend: dict[str, str] | None = None,
                  value_fields: list[str] | None = None, frames: dict | None = None,
                  count: int | None = None, street: dict | None = None,
                  sources: list[str] | None = None, geometry_details: dict | None = None,
                  playback: dict | None = None) -> str:
        """`frames` makes a time-lapse layer: per-frame states and values for each feature
        (and, optionally, `totals` per value field for the layer as a whole).
        `count` is what the legend counts, when that isn't one per feature (a building layer
        has a marker, a plot and footprints for each building).
        `street` ({"name", "coordinates": [[lon, lat], ...]}) is the street the layer is
        about: the map highlights it under the features.
        `sources` names where the data comes from (chatbot/sources.py); by default the sources
        of the tool that made the layer."""
        ref = self._ref("L", hint)
        layer = {
            "type": "FeatureCollection",
            "features": features,
            "meta": {"ref": ref, "title": title, "geometry": geometry,
                     "legend": legend or {}, "value_fields": value_fields or [],
                     "count": len(features) if count is None else count,
                     "frames": len(frames["times"]) if frames else 0,
                     "sources": data_sources.known(data_sources.current() if sources is None else sources)},
        }
        if frames:
            layer["frames"] = frames
        if street:
            layer["street"] = street
        if geometry_details is not None:
            layer["meta"]["geometry_details"] = geometry_details
            layer["bbox"] = geometry_details["bbox"]
        if playback is not None:
            layer["playback"] = playback
        self.layers[ref] = layer
        return ref

    def add_dataset(self, hint: str, rows: list[dict], *, title: str,
                    link: dict | None = None, sources: list[str] | None = None) -> str:
        """`link` names the field that ties a row to the map: {"key": "id"} matches feature ids,
        {"key": "frame", "layer": ref} matches a time-lapse frame. Charts use it for highlights.
        `sources` as for add_layer."""
        ref = self._ref("D", hint)
        self.datasets[ref] = {"title": title, "rows": rows, "link": link,
                              "sources": data_sources.known(data_sources.current() if sources is None else sources)}
        return ref


def point(lon: float, lat: float, props: dict) -> dict:
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": props}


def legend_for(states: list[str]) -> dict[str, str]:
    return {s: STATE_COLORS.get(s, STATE_COLORS["unknown"]) for s in dict.fromkeys(states)}
