"""Frames as the map shows them, and the numbers read off them. Pure: bytes in, bytes or arrays out.

- Visible: the service's GeoColour picture as it is, its outer edge feathered so the frame never
  ends in a hard line on the map, kept as WebP (about a quarter of the PNG's size).
- Infrared: the service's grey image (the colder the cloud top, the brighter) drawn as white cloud
  whose opacity rises with the cold, clear where the ground or the sea shows warm, the same look
  as the forecast's own Clouds layer so the two compare. The service resamples its 2 km grid by
  nearest neighbour and gives only about 45 grey levels, so the grey is smoothed (a Gaussian of
  about 1 km) before it becomes cloud: no blocks, no stair steps. `ir_cloud` is that opacity, and
  the tools read the same number.
- Lightning: the service draws flash areas in a yellow to red ramp (more flashes, deeper colour)
  with no numbers behind it, so each pixel is read back to its place along that ramp (0 to 1,
  an order, not a count) and drawn again in the twin's own cyan, never sodium (live, selected) nor
  signal (alarm), as a faint smooth wash where flashes lit the cloud (graded by how fresh and how
  many, the cloud always showing through). The page puts a crisp mark on each 10 km cell where
  they were seen (`flash_marks`), which is what reads as lightning.
"""

from __future__ import annotations

import io

import numpy as np
from PIL import Image

from chatbot.satellite.layers import BOX, Box

FEATHER = 0.035  # the share of the frame's width over which its edge fades out
# Infrared: the service's grey levels (0 to 255, brighter is colder). Measured over Cyprus on
# 5 Dec 2026: the sea 33 to 37, the land 47 to 57 by day and 63 to 65 on a clear night, low and
# middle cloud 70 to 80, high cloud 85 and up. Below CLEAR nothing is drawn; from OVERCAST up the
# cloud is opaque.
CLEAR = 58
OVERCAST = 100
CLOUD_RGB = (238, 243, 250)
SMOOTH_PX = 1.3  # the infrared's smoothing, in pixels of the frame (about 1 km)
# Lightning: the twin's colours (never sodium #ffae45 nor signal #ff5a4e).
FLASH_FEW = (0, 200, 255)  # few flashes
FLASH_MANY = (120, 240, 255)  # many flashes: lighter, still cyan
CASING = (14, 24, 40)  # the night token, for the soft glow round it
FLASH_MAX_ALPHA = 0.4  # the wash: the cloud under it always shows through
WINDOW_S = 30 * 60  # lightning: the 30 minutes up to the moment
# The service's lightning ramp (the matplotlib YlOrRd steps), lowest first.
_YLORRD = np.array([(255, 255, 204), (255, 237, 160), (254, 217, 118), (254, 178, 76), (253, 141, 60),
                    (252, 78, 42), (227, 26, 28), (189, 0, 38), (128, 0, 38)], dtype=np.float32)


def _ramp(stops: np.ndarray, n: int = 256) -> np.ndarray:
    x = np.linspace(0, 1, len(stops))
    t = np.linspace(0, 1, n)
    return np.stack([np.interp(t, x, stops[:, k]) for k in range(3)], axis=1)


UPSTREAM_RAMP = _ramp(_YLORRD)


def decode(png: bytes, mode: str) -> np.ndarray:
    with Image.open(io.BytesIO(png)) as im:
        return np.asarray(im.convert(mode))


def is_png(body: bytes) -> bool:
    return body[:8] == b"\x89PNG\r\n\x1a\n"


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """A Gaussian blur, separable, edges held."""
    r = max(1, int(round(3 * sigma)))
    x = np.arange(-r, r + 1, dtype=np.float32)
    k = np.exp(-(x * x) / (2 * sigma * sigma))
    k /= k.sum()
    h, w = a.shape
    p = np.pad(a.astype(np.float32), r, mode="edge")
    rows = np.zeros((h + 2 * r, w), dtype=np.float32)
    for i in range(2 * r + 1):
        rows += k[i] * p[:, i:i + w]
    out = np.zeros((h, w), dtype=np.float32)
    for i in range(2 * r + 1):
        out += k[i] * rows[i:i + h, :]
    return out


def feather(h: int, w: int, frac: float = FEATHER) -> np.ndarray:
    """1 inside, falling smoothly to 0 at the frame's outer edge."""
    k = max(1.0, frac * w)
    x = np.minimum(np.arange(w), np.arange(w)[::-1]).astype(np.float32)
    y = np.minimum(np.arange(h), np.arange(h)[::-1]).astype(np.float32)
    fx = np.clip((x + 0.5) / k, 0, 1)
    fy = np.clip((y + 0.5) / k, 0, 1)
    f = np.minimum.outer(fy, fx)
    return f * f * (3 - 2 * f)  # smoothstep


def webp(rgba: np.ndarray, quality: int = 80) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "WEBP", quality=quality, alpha_quality=90, method=4)
    return buf.getvalue()


def png(rgba: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "PNG", optimize=True)
    return buf.getvalue()


# -- the picture ------------------------------------------------------------------------------------


def render_visible(raw: bytes) -> bytes:
    a = decode(raw, "RGBA").copy()
    alpha = a[..., 3].astype(np.float32) * feather(*a.shape[:2])
    a[..., 3] = np.round(alpha).astype(np.uint8)
    return webp(a, quality=80)


# -- the infrared ---------------------------------------------------------------------------------


def ir_grey(raw: bytes) -> np.ndarray:
    """The service's grey level (0 to 255, brighter is colder); 0 where it has nothing."""
    la = decode(raw, "LA")
    g = la[..., 0].copy()
    g[la[..., 1] == 0] = 0
    return g


def cloudiness(grey: np.ndarray) -> np.ndarray:
    """0 (clear: the warm ground or sea shows) to 1 (cold, high, thick cloud top)."""
    return np.clip((grey.astype(np.float32) - CLEAR) / (OVERCAST - CLEAR), 0, 1)


def ir_cloud(raw: bytes) -> np.ndarray:
    """The infrared's cloud as the map draws it: the grey smoothed, then 0 (clear) to 1."""
    return cloudiness(blur(ir_grey(raw), SMOOTH_PX))


def render_infrared(raw: bytes) -> bytes:
    c = ir_cloud(raw)
    h, w = c.shape
    out = np.empty((h, w, 4), dtype=np.uint8)
    out[..., :3] = CLOUD_RGB
    out[..., 3] = np.round(255 * np.power(c, 0.85) * feather(h, w)).astype(np.uint8)
    return webp(out, quality=85)


def cloud_at(cloud: np.ndarray, lon: float, lat: float, box: Box = BOX) -> float | None:
    """The cloud (an `ir_cloud` field) at a point, None outside the frame."""
    px, py = box.pixel(lon, lat)
    x, y = int(round(px)), int(round(py))
    h, w = cloud.shape
    if not (0 <= x < w and 0 <= y < h):
        return None
    return float(cloud[y, x])


# -- lightning --------------------------------------------------------------------------------------


def flash_levels(raw: bytes) -> np.ndarray:
    """Where flashes were seen: each pixel's place along the service's ramp (0 nothing, then
    above 0 to 1: the more flashes, the higher)."""
    a = decode(raw, "RGBA")
    seen = a[..., 3] > 0
    out = np.zeros(seen.shape, dtype=np.float32)
    if not seen.any():
        return out
    colours, inverse = np.unique(a[seen][:, :3].astype(np.float32), axis=0, return_inverse=True)
    d = ((colours[:, None, :] - UPSTREAM_RAMP[None, :, :]) ** 2).sum(axis=2)
    t = d.argmin(axis=1).astype(np.float32) / (len(UPSTREAM_RAMP) - 1)
    out[seen] = np.maximum(t[inverse.reshape(-1)], 1 / 255)
    return out


def strength(level):
    """How many flashes, 0 to 1, from a pixel's place on the service's ramp. Storms near Cyprus
    on 4 and 5 Dec 2026 sat between 0.04 and 0.23 of the ramp, nearly all under 0.13, so the scale
    spreads that stretch rather than the whole ramp."""
    return np.clip((np.asarray(level, dtype=np.float32) - 0.03) / 0.2, 0, 1)


def strength_word(level: float) -> str:
    s = float(strength(level))
    return "few flashes" if s < 0.25 else "more flashes" if s < 0.6 else "many flashes"


def render_lightning(frames: list[tuple[int, np.ndarray]], shape: tuple[int, int] | None = None) -> bytes:
    """The flashes of several frames as one faint wash, from (age in seconds, levels) pairs. Each
    pixel takes its strongest frame: freshness (1 now, 0.12 at 25 minutes) times how many
    flashes. Cyan, at most 40 % opaque, edges smoothed, with a faint dark glow round it."""
    h, w = shape or (frames[0][1].shape if frames else (BOX.height, BOX.width))
    inten = np.zeros((h, w), dtype=np.float32)
    many = np.zeros((h, w), dtype=np.float32)
    for age, lv in frames:
        seen = lv > 0
        if not seen.any():
            continue
        fresh = 1.0 - 0.88 * min(1.0, max(0.0, age / (WINDOW_S - 300)))
        strong = strength(lv)
        v = np.where(seen, fresh * (0.3 + 0.7 * strong), 0).astype(np.float32)
        better = v > inten
        inten = np.where(better, v, inten)
        many = np.where(better, strong, many)
    core = np.clip(blur(inten, 2.0), 0, 1)
    glow = np.clip(blur(inten, 4.0), 0, 1)
    a_core = np.clip(core * FLASH_MAX_ALPHA, 0, FLASH_MAX_ALPHA)
    a_glow = np.clip((glow * 1.5 - core) * 0.35, 0, 0.18)
    t = np.clip(blur(many, 2.0), 0, 1)[..., None]
    rgb = np.array(FLASH_FEW, np.float32) * (1 - t) + np.array(FLASH_MANY, np.float32) * t
    alpha = a_core + a_glow * (1 - a_core)
    mix = (rgb * a_core[..., None] + np.array(CASING, np.float32) * (a_glow * (1 - a_core))[..., None]) / np.maximum(alpha, 1e-6)[..., None]
    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.round(np.clip(mix, 0, 255)).astype(np.uint8)
    rgba[..., 3] = np.round(np.clip(alpha, 0, 1) * 255).astype(np.uint8)
    rgba[rgba[..., 3] < 3] = 0
    return png(rgba)


def flash_marks(cells: list[dict], cell_deg: float = 0.1) -> list[dict]:
    """One mark a cell where flashes were seen over several frames: its freshest time and the
    most flashes it saw, at the freshest frame's centre of the flashes."""
    out: dict[tuple[int, int], dict] = {}
    for c in cells:
        key = (int(np.floor(c["lat"] / cell_deg)), int(np.floor(c["lon"] / cell_deg)))
        m = out.get(key)
        if m is None or c["t"] > m["t"]:
            out[key] = {"t": c["t"], "lat": c["lat"], "lon": c["lon"], "level": max(c["level"], m["level"] if m else 0)}
        else:
            m["level"] = max(m["level"], c["level"])
    marks = sorted(out.values(), key=lambda m: m["t"])  # oldest first: the newest drawn on top
    for m in marks:
        m["strength"] = strength_word(m["level"])
    return marks


def flash_cells(levels: np.ndarray, box: Box = BOX, cell_deg: float = 0.1) -> list[dict]:
    """Where flashes were seen in one frame, gathered into cells of about 10 km: the centre of
    the flashes in each, the area they covered and how many there were (by the ramp)."""
    ys, xs = np.nonzero(levels > 0)
    if not len(xs):
        return []
    x0, y0, x1, y1 = box.mercator
    mx = x0 + (xs + 0.5) / box.width * (x1 - x0)
    my = y1 - (ys + 0.5) / box.height * (y1 - y0)
    lon = np.degrees(mx / 6378137.0)
    lat = np.degrees(2 * np.arctan(np.exp(my / 6378137.0)) - np.pi / 2)
    side = (x1 - x0) / box.width / 1000 * np.cos(np.radians(lat))  # km
    keys = np.floor(lat / cell_deg).astype(np.int64) * 100000 + np.floor(lon / cell_deg).astype(np.int64)
    lv = levels[ys, xs]
    cells = []
    for k in np.unique(keys):
        m = keys == k
        cells.append({"lat": round(float(lat[m].mean()), 3), "lon": round(float(lon[m].mean()), 3),
                      "area_km2": round(float((side[m] ** 2).sum()), 1), "level": round(float(lv[m].max()), 2)})
    cells.sort(key=lambda c: -c["area_km2"])
    return cells
