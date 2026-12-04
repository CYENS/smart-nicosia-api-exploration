"""Static textures for a domain, so the page can mask the sea and correct temperature for the
height of the ground, and the server can do the same for every number it states.

    python -m chatbot.fields.static build

writes, into data/forecast_static/ (small, committed):

- cyprus_land.png: 0.005 degree, 255 on land and 0 at sea: inside the island's outline
  (data/cyprus_areas.json, geoBoundaries) or where the terrain is above sea level;
- cyprus_terrain.png: 0.005 degree, the ground's height at 8 m a step (0 to 2,040 m), from the
  terrain tiles the twin already reads (chatbot/terrain.py: DLS LiDAR, Copernicus GLO-30 in the
  north);
- cyprus_height_<model>.png: on the 0.05 degree display lattice, each weather model's own ground
  (its static/HSURF.om in the open data bucket) at 8 m a step;
- cyprus_static.json: how to read them.

Every texture has row 0 at the north edge and pixels centred on lattice points, as the strips.
"""

from __future__ import annotations

import io
import json
import logging
import sys
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from chatbot.fields.domains import CYPRUS, Domain
from chatbot.settings import ROOT

log = logging.getLogger(__name__)

STATIC_DIR = ROOT / "data" / "forecast_static"
FINE_STEP = 0.005
HEIGHT_STEP_M = 8.0
URL = "/api/fields/static/"


@dataclass(frozen=True)
class Fine:
    """A finer lattice over a domain's box."""
    domain: Domain
    step: float = FINE_STEP

    @property
    def nx(self) -> int:
        return int(round((self.domain.east - self.domain.west) / self.step)) + 1

    @property
    def ny(self) -> int:
        return int(round((self.domain.north - self.domain.south) / self.step)) + 1

    def lons(self) -> np.ndarray:
        return self.domain.west + np.arange(self.nx) * self.step

    def lats(self) -> np.ndarray:
        return self.domain.north - np.arange(self.ny) * self.step

    def public(self) -> dict:
        d = self.domain
        return {"bbox": [d.west, d.south, d.east, d.north], "nx": self.nx, "ny": self.ny,
                "step_deg": self.step}


def encode_heights(h: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(np.nan_to_num(h, nan=0.0) / HEIGHT_STEP_M), 0, 255).astype(np.uint8)


def png(a: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(a, "L").save(buf, "PNG", optimize=True)
    return buf.getvalue()


# -- the land -------------------------------------------------------------------------------------


def outline(path: Path | None = None) -> list[list[tuple[float, float]]]:
    """The island's rings as (lon, lat) lists, from geoBoundaries' outline."""
    data = json.loads((path or ROOT / "data" / "cyprus_areas.json").read_text("utf-8"))
    island = next(f for f in data["features"] if f["properties"].get("level") == "island")
    g = island["geometry"]
    polygons = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    return [[(float(x), float(y)) for x, y in ring] for poly in polygons for ring in poly]


def land_mask(fine: Fine, rings: list[list[tuple[float, float]]]) -> np.ndarray:
    """255 where a lattice point is inside the outline (even-odd rule, a scanline per row)."""
    lons, lats = fine.lons(), fine.lats()
    edges = []
    for ring in rings:
        a = np.asarray(ring, dtype=np.float64)
        b = np.roll(a, -1, axis=0)
        edges.append(np.concatenate([a, b], axis=1))
    e = np.concatenate(edges)  # x0, y0, x1, y1
    out = np.zeros((lats.size, lons.size), dtype=np.uint8)
    for r, y in enumerate(lats):
        cross = (e[:, 1] > y) != (e[:, 3] > y)
        if not cross.any():
            continue
        c = e[cross]
        xs = np.sort(c[:, 0] + (y - c[:, 1]) * (c[:, 2] - c[:, 0]) / (c[:, 3] - c[:, 1]))
        inside = (np.searchsorted(xs, lons) % 2) == 1
        out[r, inside] = 255
    return out


# -- what the server reads ------------------------------------------------------------------------


class Static:
    """The committed textures, read once, for the catalogue and the server's own numbers."""

    def __init__(self, folder: Path | None = None, domain: Domain = CYPRUS):
        self.folder = folder or STATIC_DIR
        self.domain = domain
        self.fine = Fine(domain)
        self._lock = threading.Lock()
        self._land: np.ndarray | None = None
        self._terrain: np.ndarray | None = None
        self._loaded = False

    def _load(self) -> None:
        with self._lock:
            if self._loaded:
                return
            self._loaded = True
            for name, attr in (("land", "_land"), ("terrain", "_terrain")):
                p = self.folder / f"{self.domain.id}_{name}.png"
                try:
                    a = np.asarray(Image.open(p).convert("L"))
                except OSError:
                    continue
                if a.shape != (self.fine.ny, self.fine.nx):
                    log.warning("%s is %s, not %s by %s", p, a.shape, self.fine.ny, self.fine.nx)
                    continue
                setattr(self, attr, a)

    def _fine_index(self, lat: float, lon: float) -> tuple[float, float]:
        return (self.domain.north - lat) / self.fine.step, (lon - self.domain.west) / self.fine.step

    def is_land(self, lat: float, lon: float) -> bool | None:
        self._load()
        if self._land is None:
            return None
        fy, fx = self._fine_index(lat, lon)
        y = int(min(max(round(fy), 0), self.fine.ny - 1))
        x = int(min(max(round(fx), 0), self.fine.nx - 1))
        return bool(self._land[y, x] >= 128)

    def ground(self, lat: float, lon: float) -> float | None:
        """The ground's height at a point (m), between the four nearest texels, as the shader
        samples it; 0 at sea."""
        self._load()
        if self._terrain is None:
            return None
        from chatbot.fields.service import _bilinear

        fy, fx = self._fine_index(lat, lon)
        return round(_bilinear(self._terrain.astype(np.float32) * HEIGHT_STEP_M, fy, fx), 1)

    def fine_arrays(self) -> tuple[np.ndarray | None, np.ndarray | None]:
        """The whole fine lattice: land (True on land) and the ground's height in metres (0 at
        sea), row 0 at the north edge; None for a texture that isn't there. For lines drawn on
        the ground's own lattice (the freezing line, chatbot/fields/contours.py)."""
        self._load()
        land = None if self._land is None else self._land >= 128
        terrain = None if self._terrain is None else self._terrain.astype(np.float32) * HEIGHT_STEP_M
        return land, terrain

    def files(self) -> dict[str, Path]:
        if not self.folder.is_dir():
            return {}
        return {p.name: p for p in self.folder.iterdir()
                if p.suffix in (".png", ".json") and p.name.startswith(self.domain.id + "_")}

    def public(self) -> dict:
        names = self.files()
        d = self.domain.id
        fine = {**self.fine.public(), "layout": "Row 0 is the north edge; each pixel is centred "
                                                "on a lattice point"}
        out: dict = {"description": URL + f"{d}_static.json" if f"{d}_static.json" in names else None}
        if f"{d}_land.png" in names:
            out["land"] = {"url": URL + f"{d}_land.png", **fine, "encoding": "255 land, 0 sea"}
        if f"{d}_terrain.png" in names:
            out["terrain"] = {"url": URL + f"{d}_terrain.png", **fine,
                              "encoding": f"height = {HEIGHT_STEP_M:g} m * byte, 0 at sea"}
        heights = {n[len(d) + 8:-4]: URL + n for n in sorted(names)
                   if n.startswith(f"{d}_height_") and n.endswith(".png")}
        if heights:
            out["model_ground"] = {"urls": heights, "grid": "the domain's display lattice",
                                   "encoding": f"height = {HEIGHT_STEP_M:g} m * byte"}
        return out


# -- building -------------------------------------------------------------------------------------


def build_terrain(fine: Fine, zoom: int = 8) -> np.ndarray:
    """The ground's height at every fine lattice point (0 at sea), sampled between the four
    nearest pixels of the terrain tiles, a tile at a time."""
    from chatbot.settings import load_settings
    from chatbot.terrain import SIZE, Terrain

    t = Terrain(load_settings())
    lat, lon = np.meshgrid(fine.lats(), fine.lons(), indexing="ij")
    n = 2 ** zoom
    px = (lon + 180) / 360 * n * SIZE - 0.5
    py = (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * n * SIZE - 0.5
    x0, y0 = np.floor(px).astype(int), np.floor(py).astype(int)
    tx, ty = px - x0, py - y0
    tiles: dict[tuple[int, int], np.ndarray] = {}

    def heights(gx: np.ndarray, gy: np.ndarray) -> np.ndarray:
        out = np.zeros(gx.shape, dtype=np.float32)
        keys = (gx // SIZE) * 100000 + gy // SIZE
        for k in np.unique(keys):
            tile = (int(k // 100000), int(k % 100000))
            if tile not in tiles:
                tiles[tile] = np.frombuffer(t.tile(tile[0], tile[1], zoom), dtype=np.float32
                                            ).reshape(SIZE, SIZE)
            m = keys == k
            out[m] = tiles[tile][gy[m] % SIZE, gx[m] % SIZE]
        return out

    top = heights(x0, y0) * (1 - tx) + heights(x0 + 1, y0) * tx
    bottom = heights(x0, y0 + 1) * (1 - tx) + heights(x0 + 1, y0 + 1) * tx
    log.info("terrain: %d tiles at zoom %d", len(tiles), zoom)
    return np.maximum(top * (1 - ty) + bottom * ty, 0.0).astype(np.float32)


def build_model_ground(domain: Domain) -> dict[str, np.ndarray]:
    from chatbot.fields import aio, cache
    from chatbot.fields.bucket import HttpBucket
    from chatbot.fields.datasets import DATASETS
    from chatbot.fields.read import model_ground
    from chatbot.settings import load_settings

    async def run() -> dict[str, np.ndarray]:
        out = {}
        async with HttpBucket(load_settings().user_agent) as b:
            for ds in DATASETS:
                if not ds.heights:
                    continue
                kept = cache.heights(ds.id, domain.id)
                if kept is not None:  # read with the dataset's first run
                    out[ds.id] = kept
                    continue
                try:
                    coords = None
                    if ds.grid_kind == "icon":
                        from chatbot.fields.read import icon_coordinates

                        coords = await icon_coordinates(b, ds, cache.dataset_dir(ds.id))
                    out[ds.id] = await model_ground(b, ds, domain, coords)
                except Exception as e:  # noqa: BLE001
                    log.warning("no ground heights for %s: %s", ds.id, e)
            log.info("model ground: %s", b.stats.public())
        return out

    return aio.run(run())


def build(folder: Path | None = None, domain: Domain = CYPRUS) -> list[Path]:
    folder = folder or STATIC_DIR
    folder.mkdir(parents=True, exist_ok=True)
    fine = Fine(domain)
    written = []
    terrain = build_terrain(fine)
    # geoBoundaries' outline is the Republic's: it leaves out the British bases at Akrotiri and
    # Dhekelia, and the box's north edge holds the Turkish coast. Ground above sea level is land.
    land = np.where((land_mask(fine, outline()) >= 128) | (terrain > 0.5), 255, 0).astype(np.uint8)
    for name, a in (("land", land), ("terrain", encode_heights(np.where(land >= 128, terrain, 0)))):
        p = folder / f"{domain.id}_{name}.png"
        p.write_bytes(png(a))
        written.append(p)
    grounds = build_model_ground(domain)
    for ds_id, h in grounds.items():
        p = folder / f"{domain.id}_height_{ds_id}.png"
        p.write_bytes(png(encode_heights(h)))
        written.append(p)
    desc = {
        "domain": domain.public(),
        "fine": fine.public(),
        "land": {"file": f"{domain.id}_land.png", "encoding": "255 land, 0 sea",
                 "from": "the island's outline (geoBoundaries, data/cyprus_areas.json), and "
                         "wherever the terrain is above sea level (the British bases, Turkey)"},
        "terrain": {"file": f"{domain.id}_terrain.png",
                    "encoding": f"height = {HEIGHT_STEP_M:g} m * byte, 0 at sea",
                    "from": "the terrain tiles of chatbot/terrain.py at zoom 8: DLS LiDAR 2019, "
                            "Copernicus GLO-30 north of the buffer zone"},
        "model_ground": {ds: {"file": f"{domain.id}_height_{ds}.png",
                              "encoding": f"height = {HEIGHT_STEP_M:g} m * byte",
                              "grid": "the display lattice",
                              "from": f"data/{ds}/static/HSURF.om in Open-Meteo's open data"}
                         for ds in grounds},
        "max_terrain_m": float(terrain.max()),
    }
    p = folder / f"{domain.id}_static.json"
    p.write_text(json.dumps(desc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    written.append(p)
    return written


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv != ["build"]:
        print("usage: python -m chatbot.fields.static build")
        return 2
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    for p in build():
        print(p.relative_to(ROOT), p.stat().st_size, "bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
