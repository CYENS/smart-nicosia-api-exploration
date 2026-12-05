"""Which frames a layer has, from its WMS capabilities.

The service states a layer's times as one period, `2024-09-23T00:00:00.000Z/2026-12-05T06:50:00.000Z/PT10M`
(first, newest, step), and may state a list of single times instead; both are read. Nothing
here invents a time: a frame exists from the first to the newest, on the step.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass

from chatbot.satellite.layers import parse_iso

DURATION = re.compile(r"^P(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)$")


class CapabilitiesError(ValueError):
    """The capabilities didn't say which times the layer has."""


@dataclass(frozen=True)
class Times:
    first: int
    newest: int
    step_s: int

    def at_or_before(self, t: int) -> int | None:
        """The frame at or just before a moment (the newest for any moment after it: whether that
        moment has come is for the caller, who knows the time); None before the first."""
        if t < self.first:
            return None
        if t >= self.newest:
            return self.newest
        return self.first + (t - self.first) // self.step_s * self.step_s

    def between(self, start: int, end: int) -> list[int]:
        """The frames from start to end, both included, never past the newest."""
        a = self.at_or_before(max(start, self.first))
        if a is None:
            return []
        if a < start:
            a += self.step_s
        out = []
        t = a
        while t <= min(end, self.newest):
            out.append(t)
            t += self.step_s
        return out

    def public(self) -> dict:
        return {"first": self.first, "newest": self.newest, "step_s": self.step_s}


def duration_s(text: str) -> int:
    m = DURATION.match(text.strip())
    if not m or not any(m.groups()):
        raise CapabilitiesError(f"can't read the step {text!r}")
    h, mi, s = (int(x) if x else 0 for x in m.groups())
    return h * 3600 + mi * 60 + s


def read_times(xml: str | bytes, wms_name: str | None = None) -> Times:
    """The time dimension of the (first) layer in a capabilities document, or of the layer named."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as e:
        raise CapabilitiesError(f"the capabilities are not XML: {e}") from None
    dims = []
    for layer in root.iter():
        if not layer.tag.endswith("Layer"):
            continue
        name = next((c.text for c in layer if c.tag.endswith("Name")), None)
        for c in layer:
            if c.tag.endswith("Dimension") and c.get("name") == "time" and (c.text or "").strip():
                dims.append((name, c.text.strip()))
    if not dims:
        raise CapabilitiesError("the capabilities have no time dimension")
    short = wms_name.split(":", 1)[-1] if wms_name else None
    text = next((d for n, d in dims if wms_name and n in (wms_name, short)), dims[-1][1])
    return times_of(text)


def times_of(text: str) -> Times:
    """A time dimension's value: a period (first/newest/step) or a list of times."""
    parts = [p.strip() for p in text.split(",") if p.strip()]
    if len(parts) == 1 and parts[0].count("/") == 2:
        a, b, step = parts[0].split("/")
        first, newest = parse_iso(a), parse_iso(b)
        return Times(first, newest, duration_s(step))
    try:
        ts = sorted({parse_iso(p.split("/")[0]) for p in parts})
    except ValueError:
        raise CapabilitiesError(f"can't read the times {text[:80]!r}") from None
    if not ts:
        raise CapabilitiesError("the time dimension is empty")
    gaps = [b - a for a, b in zip(ts, ts[1:]) if b > a]
    return Times(ts[0], ts[-1], min(gaps) if gaps else 600)
