"""An hour of snow on Troodos for the snow tests (chatbot/snow), offline.

The model frames are strips in the fields' pack format (chatbot/fields/pack.py), two hourly frames
on 6 Dec 2026 at 12:00 and 13:00 UTC, kept in tests/fixtures/snow/ and read back through
pack.unpack, as the page reads a strip. The air is one air mass: 10.55 °C at sea level falling
6.5 °C a kilometre, the dew point a degree under it, so on the real ground the wet bulb is 1 °C
near 1,400 m. Precipitation is 2 mm an hour within 35 km of Olympos (none past 45 km) and 1 mm an
hour over Nicosia, where it is rain. The wind blows from the west-south-west at about 4 m/s. The
model's ground is ECMWF's own (data/forecast_static/cyprus_height_ecmwf_ifs.png).

    uv run python tests/snow_fake.py    # writes the strips again (they are committed)
"""

from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from chatbot.fields import cache, pack  # noqa: E402
from chatbot.fields.domains import CYPRUS  # noqa: E402
from chatbot.fields.read import iso  # noqa: E402
from chatbot.fields.static import HEIGHT_STEP_M, STATIC_DIR  # noqa: E402
from chatbot.fields.variables import BY_ID  # noqa: E402

FIX = Path(__file__).resolve().parent / "fixtures" / "snow"
RUN_INIT = int(datetime(2026, 12, 6, 0, tzinfo=timezone.utc).timestamp())
FRAMES = [RUN_INIT + 12 * 3600, RUN_INIT + 13 * 3600]  # the hour of snow
SEA_LEVEL_C = 10.55
DEW_DEPRESSION_C = 1.0
OLYMPOS = (34.9364, 32.8636)
NICOSIA = (35.1700, 33.3600)


def model_ground() -> np.ndarray:
    a = np.asarray(Image.open(STATIC_DIR / "cyprus_height_ecmwf_ifs.png").convert("L"), dtype=np.float32)
    return a * HEIGHT_STEP_M


def _km(lat, lon, p):
    return np.hypot((lat - p[0]) * 111.2, (lon - p[1]) * 111.2 * math.cos(math.radians(p[0])))


def layers() -> dict[str, list[np.ndarray]]:
    """Each variable's two frames on the display lattice, as formulas."""
    lat, lon = CYPRUS.mesh
    h = model_ground()
    t = SEA_LEVEL_C - 0.0065 * h
    d = _km(lat, lon, OLYMPOS)
    precip = 2.0 * np.clip((45 - d) / 10, 0, 1)
    precip = np.maximum(precip, 1.0 * (_km(lat, lon, NICOSIA) < 12))
    out = {}
    for name, a in (("temp2m", t), ("dew2m", t - DEW_DEPRESSION_C), ("precip", precip)):
        out[name] = [np.stack([a, a]).astype(np.float32)]
    out["wind10m"] = [np.full((2, *lat.shape), 3.8, np.float32), np.full((2, *lat.shape), 1.4, np.float32)]
    return out


def write_strips() -> list[Path]:
    FIX.mkdir(parents=True, exist_ok=True)
    written = []
    for name, ls in layers().items():
        p = FIX / f"{name}.png"
        p.write_bytes(pack.strip(BY_ID[name], ls, None, {"variable": name, "frames": [iso(f) for f in FRAMES]}))
        written.append(p)
    return written


def read_strips() -> dict[str, list[np.ndarray]]:
    out = {}
    for name in ("temp2m", "dew2m", "precip", "wind10m"):
        ls, _ = pack.unpack((FIX / f"{name}.png").read_bytes(), BY_ID[name], CYPRUS.ny)
        out[name] = ls
    return out


def write_run(base: Path | None = None, dataset: str = "ecmwf_ifs") -> str:
    """The hour of snow as a kept run of `dataset` in the fields' cache, as the fields service
    keeps one (cube.npz and manifest.json). Returns the run id."""
    s = read_strips()
    run_id = datetime.fromtimestamp(RUN_INIT, tz=timezone.utc).strftime("%Y%m%d%H")
    folder = cache.dataset_dir(dataset, base) / run_id
    folder.mkdir(parents=True, exist_ok=True)
    arrays = {"temp2m": s["temp2m"][0], "dew2m": s["dew2m"][0], "precip": s["precip"][0],
              "wind10m__u": s["wind10m"][0], "wind10m__v": s["wind10m"][1],
              "frames": np.array(FRAMES, dtype=np.int64), "height": model_ground()}
    np.savez_compressed(folder / "cube.npz", **arrays)
    manifest = {"dataset": dataset, "label": "ECMWF IFS", "run": iso(RUN_INIT), "run_id": run_id,
                "available_at": iso(RUN_INIT + 6 * 3600), "fetched_at": iso(RUN_INIT + 6 * 3600),
                "update_interval_s": 21600, "source": "bucket", "frames": [iso(f) for f in FRAMES],
                "days": {"2026-12-06": [iso(f) for f in FRAMES]}, "steps": [{"from": iso(FRAMES[0]), "every_h": 1}],
                "domain": CYPRUS.public(), "variables": ["temp2m", "dew2m", "precip", "wind10m"]}
    (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    return run_id


# -- the stations, in the Met file's shape ------------------------------------------------------------

STATIONS = {  # code: (lat, lon), as the Met file places them
    "TROODOS": (34.924542, 32.881496), "CHROMIO": (34.9429611, 32.8655306),
    "PRODROMOS": (34.949912, 32.830595), "LEFKOSIA": (35.1643667, 33.3560722),
}


def met_xml(hour_end_local: str, readings: dict[str, tuple[float, float, list[float]]]) -> str:
    """A Met file (CyDoM.xml's shape) with six ten-minute observations a station up to the hour's
    end: {code: (air °C, humidity %, [rain of each ten minutes, mm])}."""
    end = datetime.fromisoformat(hour_end_local)
    st = "".join(f"<station><station_code>{c}</station_code><station_latitude>{la}</station_latitude>"
                 f"<station_longitude>{lo}</station_longitude></station>" for c, (la, lo) in STATIONS.items())
    obs = []
    for code, (air, rh, rain) in readings.items():
        for k, mm in enumerate(rain):
            when = (end - timedelta(minutes=10 * (len(rain) - 1 - k))).strftime("%Y-%m-%d %H:%M")
            obs.append(
                f"<observations><station_code>{code}</station_code><date_time>{when} (Local Time)</date_time>"
                f"<observation><observation_name>Air Temperature (1.2m)</observation_name>"
                f"<observation_value>{air}</observation_value><observation_unit>Celcius</observation_unit></observation>"
                f"<observation><observation_name>Relative Humidity (1.2m)</observation_name>"
                f"<observation_value>{rh}</observation_value><observation_unit>%</observation_unit></observation>"
                f"<observation><observation_name>Accumulated Rainfall (10 min.)</observation_name>"
                f"<observation_value>{mm}</observation_value><observation_unit>mm</observation_unit></observation>"
                f"</observations>")
    return (f"<meteorology><copyright>Weather Data Copyright The Cyprus Department of Meteorology.</copyright>"
            f"<stations>{st}</stations>{''.join(obs)}</meteorology>")


# The hour of snow at 12:00 UTC is 14:00 in Nicosia. Wet: the square's gauge has 0.8 mm in the
# hour at -1.2 °C. Dry: the same cold air with every gauge at 0 (snow an unheated gauge missed).
COLD_WET = {"TROODOS": (-1.2, 96, [0.1, 0.2, 0.1, 0.2, 0.1, 0.1]), "CHROMIO": (-2.4, 97, [0.0] * 6),
            "PRODROMOS": (0.6, 98, [0.1] * 6), "LEFKOSIA": (9.4, 88, [0.2] * 6)}
COLD_DRY = {"TROODOS": (-1.0, 93, [0.0] * 6), "CHROMIO": (-2.2, 95, [0.0] * 6),
            "PRODROMOS": (0.4, 95, [0.0] * 6), "LEFKOSIA": (9.6, 85, [0.0] * 6)}
HOUR_END_LOCAL = "2026-12-06T14:00"


def write_met() -> list[Path]:
    out = []
    for name, readings in (("met_cold_wet.xml", COLD_WET), ("met_cold_dry.xml", COLD_DRY)):
        p = FIX / name
        p.write_text(met_xml(HOUR_END_LOCAL, readings), encoding="utf-8")
        out.append(p)
    return out


if __name__ == "__main__":
    for p in [*write_strips(), *write_met()]:
        print(p.relative_to(ROOT), p.stat().st_size, "bytes")
