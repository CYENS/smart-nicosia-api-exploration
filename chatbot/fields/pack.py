"""The fields as the page receives them: one PNG strip per variable, model run and UTC day, and
the catalogue that says how to read them (docs/weather-research/rendering-and-fit.md, 2.1).

A strip stacks the day's frames top to bottom, frame 0 at the top, each `nx` by `ny`, so an
image is `nx` wide and `frames * ny` tall. 8 bits a channel, alpha always 255:

- a scalar: R the value, G the coverage (255 where the model has data), B unused;
- a vector: R the u component, G v, B the coverage.

value = offset + scale * byte, with the variable's fixed offset and scale. Cells without data
are filled from their nearest neighbours first, so smooth sampling never blends a value with a
hole, and the coverage channel says where they were. Frames are the model's own valid times,
listed in the catalogue; no hour is made up.
"""

from __future__ import annotations

import io
import json
from datetime import datetime, timezone

import numpy as np
from PIL import Image, PngImagePlugin

from chatbot.fields.grids import fill_nearest
from chatbot.fields.variables import Variable


def day_of(t: int) -> str:
    return datetime.fromtimestamp(int(t), tz=timezone.utc).strftime("%Y-%m-%d")


def days(frames: list[int] | np.ndarray) -> dict[str, list[int]]:
    """The run's frames grouped by UTC day, in order."""
    out: dict[str, list[int]] = {}
    for t in frames:
        out.setdefault(day_of(int(t)), []).append(int(t))
    return out


def steps(frames: list[int]) -> list[dict]:
    """Where the step between frames changes: [{"from": iso, "every_h": 1}, ...]."""
    from chatbot.fields.read import iso

    out: list[dict] = []
    for a, b in zip(frames, frames[1:]):
        every = round((b - a) / 3600, 3)
        every = int(every) if float(every).is_integer() else every
        if not out or out[-1]["every_h"] != every:
            out.append({"from": iso(a), "every_h": every})
    return out


def strip(var: Variable, layers: list[np.ndarray], coverage: np.ndarray | None,
          meta: dict | None = None) -> bytes:
    """The PNG for one day: `layers` holds one (frames, ny, nx) array for a scalar, two (u, v)
    for a vector; `coverage` is (frames, ny, nx) uint8, or None where it is full."""
    shape = layers[0].shape
    if coverage is None:
        coverage = np.full(shape, 255, dtype=np.uint8)
    channels = [var.encode(fill_nearest(a)) for a in layers]
    nf, ny, nx = shape
    channels.append(coverage.astype(np.uint8))
    if var.kind != "vector":
        channels.append(np.zeros(shape, dtype=np.uint8))
    rgb = np.stack([c.reshape(nf * ny, nx) for c in channels], axis=-1)
    info = PngImagePlugin.PngInfo()
    if meta:
        info.add_text("fields", json.dumps(meta, separators=(",", ":")))
    buf = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buf, "PNG", optimize=True, pnginfo=info)
    return buf.getvalue()


def unpack(data: bytes, var: Variable, ny: int) -> tuple[list[np.ndarray], np.ndarray]:
    """A strip read back: the values (one or two arrays of (frames, ny, nx)) and the coverage."""
    img = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))
    nf = img.shape[0] // ny
    cube = img.reshape(nf, ny, img.shape[1], 3)
    if var.kind == "vector":
        return [var.decode(cube[..., 0]), var.decode(cube[..., 1])], cube[..., 2]
    return [var.decode(cube[..., 0])], cube[..., 1]
