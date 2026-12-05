"""A small GRIB edition 1 reader, in numpy, for the Cyprus Department of Meteorology's WRF files.

The Department publishes its forecast as GRIB1 (docs/forecast-fields.md, "Cyprus Met WRF"):
grid point data, simple packing at 12 bits, a Mercator grid, no bitmap. That is the plainest
corner of GRIB1, so it is read here in a hundred lines rather than through eccodes, whose
native library would be the twin's heaviest dependency and which, for these files, works out
the latitudes wrongly (it places the domain 2.6 degrees too far north). The coordinates are
worked out from the corner points instead (`chatbot/fields/dom_wrf.py`).

What is read: section 1 (the parameter, level, reference time and step), section 2 for a
Mercator (type 1) or a plain latitude and longitude (type 0) grid, section 3's bitmap when there
is one, and section 4 with simple packing. Anything else (spectral data, second order packing,
another projection) is refused with a message that says what was found, never guessed at.

Every array comes out with row 0 at the north edge and column 0 at the west edge, whatever the
file's scanning mode.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import numpy as np

# Section 1's unit of time (octet 18) in seconds. Months and years are refused.
TIME_UNITS_S = {0: 60, 1: 3600, 2: 86400, 10: 3 * 3600, 11: 6 * 3600, 12: 12 * 3600,
                13: 15 * 60, 14: 30 * 60, 254: 1}


class GribError(ValueError):
    """The bytes aren't GRIB1 this reader can read. The message says what was found."""


@dataclass(frozen=True)
class Grid:
    kind: str  # mercator | latlon
    ni: int  # points along a row (west to east once read)
    nj: int  # rows (north to south once read)
    lat1: float  # the first point as the file gives it
    lon1: float
    lat2: float  # the last point
    lon2: float
    latin: float  # Mercator: where the projection is true to scale
    di: float  # Mercator: metres between points at latin; lat-lon: degrees
    dj: float
    scan: int  # the file's scanning mode (octet 28)
    uv_grid_relative: bool  # winds along the grid's own x and y, not east and north

    @property
    def north(self) -> float:
        return max(self.lat1, self.lat2)

    @property
    def south(self) -> float:
        return min(self.lat1, self.lat2)

    @property
    def west(self) -> float:
        return min(self.lon1, self.lon2)

    @property
    def east(self) -> float:
        return max(self.lon1, self.lon2)

    def same_as(self, other: Grid) -> bool:
        return (self.kind, self.ni, self.nj, self.lat1, self.lon1, self.lat2, self.lon2) == (
            other.kind, other.ni, other.nj, other.lat1, other.lon1, other.lat2, other.lon2)


@dataclass
class Message:
    table: int  # the parameter table's version (2 is WMO's; 201 is DWD's, for the two rains)
    centre: int
    param: int
    level_type: int
    level: int
    reference: datetime  # the run's start, UTC
    time_unit: int
    p1: int
    p2: int
    time_range: int  # 0 or 1: at P1; 4: accumulated from P1 to P2; 2, 3, 5: over P1 to P2
    grid: Grid
    values: np.ndarray  # (nj, ni) float32, row 0 north, column 0 west, NaN where the bitmap says

    @property
    def lead_s(self) -> int:
        """Seconds from the reference time to the moment the value is for (the end of an
        accumulation or average)."""
        unit = TIME_UNITS_S[self.time_unit]
        if self.time_range in (2, 3, 4, 5):
            return self.p2 * unit
        if self.time_range == 10:
            return ((self.p1 << 8) | self.p2) * unit
        return self.p1 * unit

    @property
    def valid(self) -> datetime:
        return self.reference + timedelta(seconds=self.lead_s)


def _u16(b: bytes, o: int) -> int:
    return (b[o] << 8) | b[o + 1]


def _u24(b: bytes, o: int) -> int:
    return (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]


def _s16(b: bytes, o: int) -> int:
    """GRIB1's signed integers are a sign bit and a magnitude, not two's complement."""
    v = _u16(b, o)
    return -(v & 0x7FFF) if v & 0x8000 else v


def _s24(b: bytes, o: int) -> int:
    v = _u24(b, o)
    return -(v & 0x7FFFFF) if v & 0x800000 else v


def _ibm(b: bytes, o: int) -> float:
    """An IBM single precision float: sign, a base 16 exponent biased by 64, 24 bits of fraction."""
    exponent = (b[o] & 0x7F) - 64
    value = _u24(b, o + 1) * 16.0 ** (exponent - 6)
    return -value if b[o] & 0x80 else value


def _grid(g: bytes) -> Grid:
    kind = g[5]
    if kind not in (0, 1):
        raise GribError(f"the grid is of type {kind}; only Mercator (1) and latitude and "
                        "longitude (0) grids are read")
    ni, nj = _u16(g, 6), _u16(g, 8)
    if ni in (0, 0xFFFF) or nj in (0, 0xFFFF):
        raise GribError("the grid has rows of different lengths, which this reader doesn't read")
    lat1, lon1 = _s24(g, 10) / 1000, _s24(g, 13) / 1000
    res = g[16]
    lat2, lon2 = _s24(g, 17) / 1000, _s24(g, 20) / 1000
    if kind == 1:
        latin = _s24(g, 23) / 1000
        scan = g[27]
        di, dj = float(_u24(g, 28)), float(_u24(g, 31))
    else:
        latin = 0.0
        di, dj = _u16(g, 23) / 1000, _u16(g, 25) / 1000
        scan = g[27]
    return Grid("mercator" if kind == 1 else "latlon", ni, nj, lat1, lon1, lat2, lon2, latin,
                di, dj, scan, bool(res & 0x08))


def _unpack(data: bytes, n: int, bits: int) -> np.ndarray:
    """n unsigned integers of `bits` bits each, packed big end first."""
    if bits == 0:
        return np.zeros(n, dtype=np.float64)
    need = (n * bits + 7) // 8
    if len(data) < need:
        raise GribError(f"the data section holds {len(data)} bytes, {need} were expected: the "
                        "file was cut short")
    raw = np.frombuffer(data, dtype=np.uint8, count=need)
    if bits == 8:
        return raw.astype(np.float64)
    if bits == 16:
        return (raw[0::2].astype(np.uint32) << 8 | raw[1::2]).astype(np.float64)[:n]
    if bits == 12 and n % 2 == 0:
        t = raw[: n // 2 * 3].reshape(-1, 3).astype(np.uint32)
        a = (t[:, 0] << 4) | (t[:, 1] >> 4)
        c = ((t[:, 1] & 0x0F) << 8) | t[:, 2]
        return np.stack([a, c], axis=1).ravel().astype(np.float64)
    allbits = np.unpackbits(raw)[: n * bits].reshape(n, bits).astype(np.uint64)
    powers = (np.uint64(1) << np.arange(bits - 1, -1, -1, dtype=np.uint64))
    return (allbits * powers).sum(axis=1).astype(np.float64)


def _orient(values: np.ndarray, grid: Grid) -> np.ndarray:
    """The points in the file's scanning order to (nj, ni), row 0 north and column 0 west."""
    if grid.scan & 0x20:  # adjacent points run along a column
        a = values.reshape(grid.ni, grid.nj).T
    else:
        a = values.reshape(grid.nj, grid.ni)
    if grid.scan & 0x80:  # points run east to west
        a = a[:, ::-1]
    if grid.scan & 0x40:  # rows run south to north
        a = a[::-1, :]
    return np.ascontiguousarray(a)


def read_message(m: bytes) -> Message:
    """One message, from "GRIB" to "7777"."""
    if m[:4] != b"GRIB" or m[7] != 1:
        raise GribError("not a GRIB edition 1 message")
    if m[-4:] != b"7777":
        raise GribError("the message doesn't end in 7777: the file was cut short or is being "
                        "written")
    o = 8
    pds = m[o:o + _u24(m, o)]
    o += len(pds)
    flag = pds[7]
    century = pds[24] or 21
    year = (century - 1) * 100 + pds[12]
    reference = datetime(year, pds[13], pds[14], pds[15], pds[16], tzinfo=timezone.utc)
    time_unit = pds[17]
    if time_unit not in TIME_UNITS_S:
        raise GribError(f"the step is in a unit ({time_unit}) this reader doesn't know")
    decimal = _s16(pds, 26) if len(pds) >= 28 else 0
    if not flag & 0x80:
        raise GribError("the message has no grid description")
    gds = m[o:o + _u24(m, o)]
    o += len(gds)
    grid = _grid(gds)
    n = grid.ni * grid.nj
    present = None
    if flag & 0x40:
        bms = m[o:o + _u24(m, o)]
        o += len(bms)
        if _u16(bms, 4) != 0:
            raise GribError("the message refers to a predefined bitmap, which this reader "
                            "doesn't have")
        present = np.unpackbits(np.frombuffer(bms[6:], dtype=np.uint8))[:n].astype(bool)
    bds = m[o:o + _u24(m, o)]
    if len(bds) < 11:
        raise GribError("the data section is cut short")
    if bds[3] & 0xF0:
        raise GribError(f"the data are packed in a way this reader doesn't read (flags "
                        f"{bds[3] >> 4:04b}); only grid point data in simple packing")
    binary = _s16(bds, 4)
    ref = _ibm(bds, 6)
    bits = bds[10]
    count = int(present.sum()) if present is not None else n
    packed = _unpack(bds[11:], count, bits)
    vals = (ref + packed * 2.0 ** binary) / 10.0 ** decimal
    if present is not None:
        full = np.full(n, np.nan)
        full[present] = vals
        vals = full
    return Message(pds[3], pds[4], pds[8], pds[9], _u16(pds, 10), reference, time_unit,
                   pds[18], pds[19], pds[20], grid,
                   _orient(vals.astype(np.float32), grid))


def messages(data: bytes) -> list[Message]:
    """Every message in a file, in order. A file that ends inside a message (one being written,
    or a download cut short) raises GribError rather than giving fewer messages."""
    out: list[Message] = []
    o = 0
    while True:
        i = data.find(b"GRIB", o)
        if i < 0:
            break
        if i + 8 > len(data):
            raise GribError("the file ends inside a message header")
        total = _u24(data, i + 4)
        if data[i + 7] != 1:
            raise GribError(f"a message of GRIB edition {data[i + 7]}; only edition 1 is read")
        if i + total > len(data):
            raise GribError(f"the file ends inside message {len(out) + 1}: it was cut short or "
                            "is being written")
        out.append(read_message(data[i:i + total]))
        o = i + total
    if not out:
        raise GribError("no GRIB messages in the file")
    return out
