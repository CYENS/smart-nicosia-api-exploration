"""The Department of Meteorology's WRF files for offline tests (chatbot/fields/dom_wrf.py).

- `encode` writes a GRIB1 message (simple packing, a Mercator or latitude and longitude grid, any
  scanning mode), so a test can make a run with values it knows.
- `Server` answers the four files as the Department's server does: 200 with an ETag and a
  Last-Modified, or 304 to a conditional request that names them; it can be told to fail, to cut
  a file short, or to serve files of different runs.
- tests/fixtures/dom_wrf/ holds the run of 5 Dec 2026 00 UTC as the Department published it, cut
  down to every third point and the first four steps (MSLP, T2m, Precipitation, W10m, 75 KB), and
  its 03 UTC temperature uncut (WRF_T2m_f003.grb, 27 KB, the Department's own bytes). They were
  made from the real files with

      python tests/dom_wrf_fake.py <folder with the four .grb files>
"""

from __future__ import annotations

import math
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "dom_wrf"
FILES = ("WRF_MSLP.grb", "WRF_T2m.grb", "WRF_Precipitation.grb", "WRF_W10m.grb")
LAST_MODIFIED = "Sat, 05 Dec 2026 06:09:06 GMT"


def _s(v: int, n: int) -> bytes:
    """A GRIB1 signed integer: a sign bit and the magnitude."""
    return ((abs(v) | (1 << (8 * n - 1))) if v < 0 else v).to_bytes(n, "big")


def _ibm(x: float) -> bytes:
    if x == 0:
        return b"\0\0\0\0"
    sign = 0x80 if x < 0 else 0
    x = abs(x)
    e = math.ceil(math.log(x, 16)) if x > 0 else 0
    m = x / 16.0 ** e
    if m >= 1:
        m /= 16
        e += 1
    mant = int(round(m * (1 << 24)))
    if mant >= 1 << 24:
        mant >>= 4
        e += 1
    return bytes([sign | (e + 64)]) + mant.to_bytes(3, "big")


def _from_ibm(b: bytes) -> float:
    v = int.from_bytes(b[1:4], "big") * 16.0 ** ((b[0] & 0x7F) - 64 - 6)
    return -v if b[0] & 0x80 else v


@dataclass
class Spec:
    values: np.ndarray  # (nj, ni) row 0 north, column 0 west
    param: int
    table: int = 2
    level_type: int = 105
    level: int = 2
    reference: datetime = datetime(2026, 12, 5, tzinfo=timezone.utc)
    unit: int = 1
    p1: int = 0
    p2: int = 0
    time_range: int = 0
    north: float = 36.24
    west: float = 31.279
    south: float = 33.531
    east: float = 35.533
    kind: int = 1  # 1 Mercator, 0 latitude and longitude
    scan: int = 0
    decimal: int = 2
    bits: int = 12
    di: int = 3110
    dj: int = 3110
    extra: dict = field(default_factory=dict)


def encode(s: Spec) -> bytes:
    a = np.asarray(s.values, dtype=np.float64)
    nj, ni = a.shape
    # The file's order for its scanning mode.
    if s.scan & 0x40:
        a = a[::-1]
    if s.scan & 0x80:
        a = a[:, ::-1]
    flat = (a.T if s.scan & 0x20 else a).ravel()
    lat1, lat2 = (s.south, s.north) if s.scan & 0x40 else (s.north, s.south)
    lon1, lon2 = (s.east, s.west) if s.scan & 0x80 else (s.west, s.east)
    r = s.reference
    pds = bytearray(28)
    pds[0:3] = (28).to_bytes(3, "big")
    pds[3], pds[4], pds[5], pds[6], pds[7] = s.table, 255, 255, 255, 0x80
    pds[8], pds[9] = s.param, s.level_type
    pds[10:12] = s.level.to_bytes(2, "big")
    century = (r.year - 1) // 100 + 1
    pds[12] = r.year - (century - 1) * 100
    pds[13], pds[14], pds[15], pds[16] = r.month, r.day, r.hour, r.minute
    pds[17], pds[18], pds[19], pds[20] = s.unit, s.p1, s.p2, s.time_range
    pds[24], pds[25] = century, 255
    pds[26:28] = _s(s.decimal, 2)
    gds = bytearray(42)
    gds[0:3] = (42).to_bytes(3, "big")
    gds[3], gds[4], gds[5] = 0, 255, s.kind
    gds[6:8] = ni.to_bytes(2, "big")
    gds[8:10] = nj.to_bytes(2, "big")
    gds[10:13] = _s(round(lat1 * 1000), 3)
    gds[13:16] = _s(round(lon1 * 1000), 3)
    gds[16] = 0x80 | s.extra.get("res", 0)
    gds[17:20] = _s(round(lat2 * 1000), 3)
    gds[20:23] = _s(round(lon2 * 1000), 3)
    if s.kind == 1:
        gds[27] = s.scan
        gds[28:31] = s.di.to_bytes(3, "big")
        gds[31:34] = s.dj.to_bytes(3, "big")
    else:
        gds[23:25] = int(s.di).to_bytes(2, "big")
        gds[25:27] = int(s.dj).to_bytes(2, "big")
        gds[27] = s.scan
    scaled = flat * 10.0 ** s.decimal
    ref_bytes = _ibm(float(scaled.min()))
    ref = _from_ibm(ref_bytes)
    span = float(scaled.max() - ref)
    top = (1 << s.bits) - 1
    e = 0 if span <= 0 else math.ceil(math.log2(span / top))
    packed = np.clip(np.rint((scaled - ref) / 2.0 ** e), 0, top).astype(np.uint64)
    bits = ((packed[:, None] >> np.arange(s.bits - 1, -1, -1, dtype=np.uint64)) & 1).astype(np.uint8)
    data = np.packbits(bits.ravel()).tobytes()
    unused = (8 - (packed.size * s.bits) % 8) % 8
    bds = bytearray(11)
    length = 11 + len(data)
    if length % 2:
        data += b"\0"
        length += 1
        unused += 8
    bds[0:3] = length.to_bytes(3, "big")
    bds[3] = unused & 0x0F
    bds[4:6] = _s(e, 2)
    bds[6:10] = ref_bytes
    bds[10] = s.bits
    body = bytes(pds) + bytes(gds) + bytes(bds) + data + b"7777"
    return b"GRIB" + (len(body) + 8).to_bytes(3, "big") + b"\x01" + body


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def run_files() -> dict[str, bytes]:
    return {n: fixture(n) for n in FILES}


@dataclass
class Server:
    """The four files behind conditional GETs, as the Department's server answers them."""
    files: dict[str, bytes] = field(default_factory=run_files)
    last_modified: str = LAST_MODIFIED
    etag_salt: str = "a"
    fail: int | None = None  # answer this status to everything
    cut: str | None = None  # cut this file short
    asked: list[tuple[str, dict]] = field(default_factory=list)

    def etag(self, name: str) -> str:
        return f'"{len(self.files[name]):x}-{self.etag_salt}"'

    def headers(self, name: str) -> dict[str, str]:
        return {"etag": self.etag(name), "last-modified": self.last_modified,
                "content-length": str(len(self.files[name]))}

    def __call__(self, url: str, headers: dict[str, str]):
        from chatbot.fields.dom_wrf import Response

        name = url.rsplit("/", 1)[-1]
        self.asked.append((name, dict(headers)))
        if self.fail:
            return Response(self.fail, {})
        if headers.get("If-None-Match") == self.etag(name):
            return Response(304, {"etag": self.etag(name), "last-modified": self.last_modified})
        body = self.files[name]
        h = self.headers(name)
        if self.cut == name:
            body = body[: len(body) // 2]
            h["content-length"] = str(len(body))
        return Response(200, h, body)


# -- making the fixtures from the real files ---------------------------------------------------------


def crop(src: Path, out: Path, stride: int = 3, steps: int = 4) -> None:
    """Every `stride`-th point and the first `steps` steps of each file, written again with the
    same parameters, steps and corners (the south and east corners moved to the last point kept,
    worked out on the same Mercator rows)."""
    from chatbot.fields import dom_wrf, grib1

    out.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        msgs = grib1.messages((src / name).read_bytes())
        keep = sorted({m.lead_s for m in msgs})[:steps]
        blobs = []
        for m in msgs:
            if m.lead_s not in keep:
                continue
            g = m.grid
            ax = dom_wrf.axes(g)
            v = m.values[::stride, ::stride]
            south = float(ax.lats[(v.shape[0] - 1) * stride])
            east = float(ax.lons[(v.shape[1] - 1) * stride])
            blobs.append(encode(Spec(v, m.param, m.table, m.level_type, m.level, m.reference,
                                     m.time_unit, m.p1, m.p2, m.time_range, g.north, g.west,
                                     round(south, 3), round(east, 3), decimal=0,
                                     di=int(g.di * stride), dj=int(g.dj * stride),
                                     extra={"res": 0x08 if g.uv_grid_relative else 0})))
        (out / name).write_bytes(b"".join(blobs))
        print(name, sum(len(b) for b in blobs), "bytes,", len(blobs), "messages")
    # The real 03 UTC temperature, as the Department wrote it.
    data = (src / "WRF_T2m.grb").read_bytes()
    o = 0
    while True:
        i = data.find(b"GRIB", o)
        total = int.from_bytes(data[i + 4:i + 7], "big")
        m = grib1.read_message(data[i:i + total])
        if m.lead_s == 3 * 3600:
            (out / "WRF_T2m_f003.grb").write_bytes(data[i:i + total])
            print("WRF_T2m_f003.grb", total, "bytes")
            break
        o = i + total


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    crop(Path(sys.argv[1]), FIXTURES)
