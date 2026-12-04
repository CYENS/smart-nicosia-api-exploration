"""An offline open data bucket for the tests (chatbot/fields).

Every dataset sits on one small regular grid (0.2 degree over the Cyprus box and a little more),
its files written with omfiles' own OmFileWriter when first asked for, with values from simple
formulas, so what the fields draw can be checked against them. Waves and the sea temperature
have no data over a block of "land", as the real models have none over the island.

The run starts at INIT (19 Oct 2026, the collector tests' day), with frames hourly to 24 hours
and three hourly to 36, and chunks of 24 hours, so a run spans two chunk files as real ones do.
"""

from __future__ import annotations

import json
import re
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from chatbot.fields.bucket import MemoryBucket

LAT0, LON0, LAT1, LON1 = 33.4, 31.2, 36.6, 35.6
NY, NX = 17, 23  # 0.2 degree
CHUNK = 24
STEP_S = 3600
INIT = int(datetime(2026, 10, 19, tzinfo=timezone.utc).timestamp())
LEADS = [*range(0, 25), 27, 30, 33, 36]
LAND = (34.6, 35.6, 32.2, 34.6)  # south, north, west, east: no waves or sea temperature here
WKT = ('GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,'
       '298.257223563]],CS[ellipsoidal,2],AXIS["latitude",north],AXIS["longitude",east],'
       f'ANGLEUNIT["degree",0.0174532925199433],USAGE[SCOPE["grid"],BBOX[{LAT0},{LON0},{LAT1},{LON1}]]]')


def iso(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def grid() -> tuple[np.ndarray, np.ndarray]:
    lat = LAT0 + np.arange(NY) * (LAT1 - LAT0) / (NY - 1)
    lon = LON0 + np.arange(NX) * (LON1 - LON0) / (NX - 1)
    return np.meshgrid(lat, lon, indexing="ij")


def on_land(lat, lon):
    s, n, w, e = LAND
    return (lat >= s) & (lat <= n) & (lon >= w) & (lon <= e)


def value(name: str, lat: np.ndarray, lon: np.ndarray, hours: float) -> np.ndarray:
    """What the fake bucket holds for one of a dataset's variables at a moment."""
    z = np.zeros_like(lat)
    if name == "temperature_2m":
        return 10 + 2 * (lon - LON0) - (lat - LAT0) + 0.1 * hours
    if name == "dew_point_2m":
        return value("temperature_2m", lat, lon, hours) - 8
    constants = {
        "relative_humidity_2m": 60.0, "wind_u_component_10m": 4.0, "wind_v_component_10m": -3.0,
        "wind_u_component_100m": 6.0, "wind_v_component_100m": -4.5, "wind_gusts_10m": 9.0,
        "precipitation": 0.5, "cloud_cover": 50.0, "cloud_cover_low": 20.0,
        "cloud_cover_mid": 30.0, "cloud_cover_high": 40.0, "cape": 300.0, "visibility": 20000.0,
        "shortwave_radiation": 0.0, "pm2_5": 12.0, "pm10": 30.0, "dust": 40.0, "uv_index": 3.0,
    }
    if name == "pressure_msl":  # pascals, as the bucket keeps it
        return 101300 + 100 * (lat - LAT0) + z
    if name in constants:
        return constants[name] + z
    sea = {"wave_height": 1.0, "wave_direction": 270.0, "wave_period": 7.0,
           "swell_wave_height": 0.8, "swell_wave_direction": 300.0, "swell_wave_period": 9.0,
           "wind_wave_height": 0.4, "wind_wave_direction": 250.0, "wind_wave_period": 3.0,
           "sea_surface_temperature": 21.0}
    if name in sea:
        return np.where(on_land(lat, lon), np.nan, sea[name] + z)
    return 1.0 + z


def meta(init: int = INIT) -> dict:
    return {"chunk_time_length": CHUNK, "data_end_time": init + (LEADS[-1] + 1) * 3600,
            "last_run_availability_time": init + 5 * 3600, "last_run_initialisation_time": init,
            "last_run_modification_time": init + 5 * 3600, "temporal_resolution_seconds": STEP_S,
            "update_interval_seconds": 21600, "crs_wkt": WKT}


def latest(init: int = INIT) -> dict:
    return {"completed": True, "crs_wkt": WKT, "reference_time": iso(init).replace("Z", ":00Z"),
            "valid_times": [iso(init + h * 3600) for h in LEADS], "variables": []}


def om(array: np.ndarray, chunks: list[int]) -> bytes:
    from omfiles import OmFileWriter

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "x.om"
        w = OmFileWriter(str(p))
        v = w.write_array(np.ascontiguousarray(array, dtype=np.float32), chunks=chunks,
                          compression="fpx_xor_2d", name="data")
        w.close(v)
        return p.read_bytes()


_files: dict[str, bytes] = {}
_lock = threading.Lock()
CHUNK_KEY = re.compile(r"^data/([^/]+)/([^/]+)/chunk_(\d+)\.om$")


class SyntheticBucket(MemoryBucket):
    """A MemoryBucket that writes each file the first time it is asked for."""

    def __init__(self, init: int = INIT):
        super().__init__()
        self.init = init
        self.files = _files

    def _make(self, key: str) -> bytes | None:
        if key.endswith("/static/meta.json"):
            return json.dumps(meta(self.init)).encode()
        if key.startswith("data_spatial/") and key.endswith("/latest.json"):
            return json.dumps(latest(self.init)).encode()
        lat, lon = grid()
        if key.endswith("/static/HSURF.om"):
            return om(np.where(on_land(lat, lon), 500.0, 0.0), [NY, NX])
        m = CHUNK_KEY.match(key)
        if not m:
            return None
        name, chunk = m.group(2), int(m.group(3))
        start = chunk * CHUNK * STEP_S
        a = np.stack([value(name, lat, lon, (start + k * STEP_S - INIT) / 3600)
                      for k in range(CHUNK)], axis=-1)
        return om(a, [8, 8, CHUNK])

    def _check(self, key: str) -> bytes:
        if self.fail:
            return super()._check(key)
        if key.endswith(("/static/meta.json", "/latest.json")):  # this bucket's own run
            self.keys_read.append(key)
            return self._make(key)
        with _lock:
            if key not in self.files:
                made = self._make(key)
                if made is not None:
                    self.files[key] = made
        return super()._check(key)


def bucket(init: int = INIT) -> SyntheticBucket:
    return SyntheticBucket(init)
