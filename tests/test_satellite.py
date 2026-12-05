"""The satellite and lightning frames (chatbot/satellite): read from fixtures recorded from
EUMETSAT's view service on 5 Dec 2026 (128 pixels wide over the same box), with a fake fetch and
a given clock. Nothing here reads the machine's clock or the network."""

from __future__ import annotations

import io
import os
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from chatbot.satellite import render as R
from chatbot.satellite.catalog import Times, read_times, times_of
from chatbot.satellite.layers import BOX, LAYERS, Box, getmap_url, parse_stamp, stamp
from chatbot.satellite.service import BadTime, Before, Capped, NotYet, Satellite, Unavailable
from chatbot.settings import Settings
from chatbot.web import WebError

FIX = Path(__file__).parent / "fixtures" / "satellite"
SMALL = Box(29.0, 32.0, 38.0, 38.0, 128)
NOW = parse_stamp("20261205T0715Z")
CAPS = {"rgb_geocolour": "caps_rgb_geocolour.xml", "ir105_hrfi": "caps_ir105_hrfi.xml", "li_afa": "caps_li_afa.xml"}


def empty_png(w: int = 128, h: int = 104) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", (w, h), (0, 0, 0, 0)).save(buf, "PNG")
    return buf.getvalue()


class FakeService:
    """Answers as the view service did: capabilities per layer, a frame per layer and time."""

    def __init__(self):
        self.calls: list[str] = []
        self.down = False
        self.garbage = False
        self.lock = threading.Lock()

    def __call__(self, url: str, *, user_agent: str, timeout: float = 30) -> bytes:
        assert user_agent
        with self.lock:
            self.calls.append(url)
        if self.down:
            raise WebError("view.eumetsat.int unreachable: timed out")
        if "GetCapabilities" in url:
            name = url.split("/geoserver/")[1].split("/")[1]
            return (FIX / CAPS[name]).read_bytes()
        if self.garbage:
            return b'<?xml version="1.0"?><ServiceExceptionReport>no</ServiceExceptionReport>'
        assert "request=GetMap" in url and "crs=EPSG%3A3857" in url
        time.sleep(0.01)
        t = url.split("time=")[1].split("&")[0].replace("%3A", ":")
        s = t[:4] + t[5:7] + t[8:10] + "T" + t[11:13] + t[14:16] + "Z"
        for layer in ("visible", "infrared", "lightning"):
            if f"layers={LAYERS[layer].wms.replace(':', '%3A')}" in url:
                p = FIX / f"{layer}_{s}.png"
                if p.is_file():
                    return p.read_bytes()
                if layer == "lightning":
                    return empty_png()
                return (FIX / ("visible_20261205T0650Z.png" if layer == "visible" else "infrared_20261205T0000Z.png")).read_bytes()
        raise AssertionError(url)

    def frames(self) -> list[str]:
        return [u for u in self.calls if "GetMap" in u]


@pytest.fixture
def clock():
    return {"t": float(NOW)}


@pytest.fixture
def fake():
    return FakeService()


@pytest.fixture
def sat(tmp_path, fake, clock):
    return Satellite(Settings(), fetch=fake, now=lambda: clock["t"], cache_dir=tmp_path, box=SMALL)


# -- times ------------------------------------------------------------------------------------------


def test_times_from_a_period_and_from_a_list():
    t = read_times((FIX / "caps_li_afa.xml").read_bytes(), "mtg_fd:li_afa")
    assert t.step_s == 300 and t.newest == parse_stamp("20261205T0705Z") and t.first == parse_stamp("20250530T1500Z")
    assert t.at_or_before(parse_stamp("20261205T0703Z")) == parse_stamp("20261205T0700Z")
    assert t.at_or_before(parse_stamp("20261205T0710Z")) == t.newest  # after it: the newest, never a guess
    assert t.at_or_before(parse_stamp("20250530T1459Z")) is None
    assert t.between(parse_stamp("20261205T0650Z"), parse_stamp("20261205T0720Z")) == [
        parse_stamp(s) for s in ("20261205T0650Z", "20261205T0655Z", "20261205T0700Z", "20261205T0705Z")]
    listed = times_of("2026-12-05T06:30:00Z,2026-12-05T06:40:00Z,2026-12-05T06:50:00Z")
    assert listed == Times(parse_stamp("20261205T0630Z"), parse_stamp("20261205T0650Z"), 600)


def test_stamps_and_the_box():
    t = parse_stamp("20261205T0650Z")
    assert stamp(t) == "20261205T0650Z" and parse_stamp("20261305T0650Z") is None
    # The box is the forecast's with a margin, about 0.8 km a pixel over Cyprus.
    assert BOX.west < 31.5 and BOX.east > 35.2 and BOX.south < 33.8 and BOX.north > 36.3
    assert 0.6 < BOX.pixel_km(35) < 1.0
    lon, lat = BOX.lonlat(*BOX.pixel(33.36, 35.17))
    assert abs(lon - 33.36) < 1e-6 and abs(lat - 35.17) < 1e-6
    url = getmap_url(LAYERS["infrared"], t)
    assert "styles=mtg_fd%3Amtg_fd_ir105_hrfi_grayscale" in url and "time=2026-12-05T06%3A50%3A00Z" in url


# -- the catalogue ------------------------------------------------------------------------------------


def test_the_catalogue_is_read_at_most_every_five_minutes(sat, fake, clock):
    c = sat.catalog()
    assert c["status"] == "ok" and c["credit"] == "Contains EUMETSAT Meteosat data"
    assert c["layers"]["visible"]["newest"] == parse_stamp("20261205T0650Z")
    assert c["layers"]["visible"]["age_s"] == 25 * 60
    assert c["layers"]["lightning"]["step_s"] == 300
    assert c["box"]["coordinates"][0] == [29.0, 38.0]
    n = len(fake.calls)
    assert n == 3  # one small document per layer, never the whole service's
    sat.catalog()
    assert len(fake.calls) == n
    clock["t"] += 301
    sat.catalog()
    assert len(fake.calls) == 2 * n


def test_when_the_service_is_down_the_last_times_and_the_held_frames_stand(sat, fake, clock, tmp_path):
    t = parse_stamp("20261205T0650Z")
    sat.frame("visible", t)
    fake.down = True
    clock["t"] += 600
    c = sat.catalog()
    assert c["status"] == "down" and c["layers"]["visible"]["status"] == "down"
    assert c["layers"]["visible"]["newest"] == t and c["layers"]["visible"]["newest_held"] == t
    assert sat.frame("visible", t).is_file()  # held: still served
    with pytest.raises(Unavailable):
        sat.frame("visible", t - 600)
    # A fresh server (nothing in memory) reads the last good times from disk.
    other = Satellite(Settings(), fetch=fake, now=lambda: clock["t"], cache_dir=tmp_path, box=SMALL)
    assert other.times("visible").newest == t


# -- frames -------------------------------------------------------------------------------------------


def test_a_frame_is_fetched_once_and_kept(sat, fake):
    t = parse_stamp("20261205T0650Z")
    p = sat.frame("visible", t)
    assert p.suffix == ".webp" and p.read_bytes()[:4] == b"RIFF"
    with Image.open(p) as im:
        assert im.size == (128, 104) and im.mode == "RGBA"
        a = np.asarray(im)
    assert a[52, 64, 3] == 255 and a[0, 0, 3] < 40  # feathered at its edge, whole inside
    sat.frame("visible", t)
    assert len(fake.frames()) == 1


def test_asked_at_once_it_is_fetched_once(sat, fake):
    t = parse_stamp("20261205T0640Z")
    out = []
    threads = [threading.Thread(target=lambda: out.append(sat.frame("visible", t))) for _ in range(6)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert len(out) == 6 and len(fake.frames()) == 1


def test_never_a_frame_ahead_of_now_nor_off_its_step(sat):
    with pytest.raises(NotYet):
        sat.frame("visible", parse_stamp("20261205T0700Z"))  # newer than the newest frame
    with pytest.raises(NotYet):
        sat.frame("visible", parse_stamp("20261205T0900Z"))  # the future
    with pytest.raises(BadTime):
        sat.frame("visible", parse_stamp("20261205T0645Z"))
    with pytest.raises(Before):
        sat.frame("lightning", parse_stamp("20250101T0000Z"))
    assert sat.at_or_before("visible", parse_stamp("20261205T0659Z")) == parse_stamp("20261205T0650Z")
    assert sat.at_or_before("visible", parse_stamp("20261205T0714Z")) == parse_stamp("20261205T0650Z")
    assert sat.at_or_before("visible", parse_stamp("20261205T0800Z")) is None  # ahead of now


def test_a_daily_allowance(tmp_path, fake, clock):
    sat = Satellite(Settings(), fetch=fake, now=lambda: clock["t"], cache_dir=tmp_path, box=SMALL, daily_cap=2)
    sat.frame("visible", parse_stamp("20261205T0650Z"))
    sat.frame("visible", parse_stamp("20261205T0640Z"))
    with pytest.raises(Capped):
        sat.frame("visible", parse_stamp("20261205T0630Z"))
    assert sat.frame("visible", parse_stamp("20261205T0650Z")).is_file()  # held frames still show
    assert sat.catalog()["allowance"] == {"per_day": 2, "used_today": 2}
    clock["t"] += 86400  # a new UTC day
    sat.frame("visible", parse_stamp("20261205T0630Z"))
    assert len(fake.frames()) == 3


def test_frames_fetched_over_48_hours_ago_are_pruned(sat, clock):
    old = sat.frame("visible", parse_stamp("20261205T0650Z"))
    new = sat.frame("visible", parse_stamp("20261205T0640Z"))
    os.utime(old, (clock["t"] - 49 * 3600, clock["t"] - 49 * 3600))
    assert sat.prune(force=True) == 1
    assert not old.exists() and new.exists()


def test_an_answer_that_is_not_a_frame_is_not_kept(sat, fake):
    fake.garbage = True
    with pytest.raises(Unavailable):
        sat.frame("visible", parse_stamp("20261205T0650Z"))
    assert sat.held("visible") == []


# -- the infrared ---------------------------------------------------------------------------------------


def test_infrared_is_cloud_whose_opacity_rises_with_the_cold(sat):
    t = parse_stamp("20261205T0000Z")
    with Image.open(sat.frame("infrared", t)) as im:
        a = np.asarray(im)
    assert (np.abs(a[..., :3].astype(int) - R.CLOUD_RGB) <= 4).all()  # white cloud only (WebP is lossy)
    raw = (FIX / "infrared_20261205T0000Z.png").read_bytes()
    c = R.ir_cloud(raw)
    assert c.min() == 0 and c.max() > 0.9
    assert a[..., 3][c == 0].max() <= 6  # where it is warm, nothing
    # No blocks: the service's grid and its few grey levels are smoothed before they become cloud.
    rough = R.cloudiness(R.ir_grey(raw))
    assert np.abs(np.diff(c, axis=1)).max() < 0.6 * np.abs(np.diff(rough, axis=1)).max()
    assert np.mean(np.diff(c, axis=1) == 0) < np.mean(np.diff(rough, axis=1) == 0)
    # The numbers the tools read are the opacity the map draws.
    pts = [{"name": "Nicosia", "lat": 35.17, "lon": 33.36}, {"name": "Far east", "lat": 35.0, "lon": 40.0}]
    out = sat.clouds(parse_stamp("20261205T0005Z"), pts)
    assert out["at"] == t and [r["name"] for r in out["rows"]] == ["Nicosia"]
    assert 0 <= out["rows"][0]["cloud"] <= 1


# -- lightning ---------------------------------------------------------------------------------------


def test_lightning_over_the_last_30_minutes(sat, fake):
    t = parse_stamp("20261205T0005Z")
    out = sat.lightning(parse_stamp("20261205T0008Z"))
    assert out["at"] == t and out["from"] == parse_stamp("20261204T2340Z")
    assert len(out["frames"]) == 6 and out["seen"] and not out["missing"]
    assert {c["t"] for c in out["cells"]} == {t, t - 300}  # only those two frames saw any
    for c in out["cells"]:
        assert 35.0 < c["lon"] < 36.6 and 33.7 < c["lat"] < 36.7 and c["area_km2"] > 0
        assert c["strength"] in ("few flashes", "more flashes", "many flashes")
    n = len(fake.frames())
    sat.lightning(parse_stamp("20261205T0005Z"))  # whole and past: kept
    assert len(fake.frames()) == n
    img = sat.lightning_image(t)
    with Image.open(img) as im:
        a = np.asarray(im.convert("RGBA"))
    seen = a[..., 3] > 0
    assert seen.any()
    # The twin's own colours, cyan and the night's glow: blue over red, never sodium or signal.
    rgb = a[seen][:, :3].astype(int)
    assert (rgb[:, 2] > rgb[:, 0]).all()
    for bad in ((0xff, 0xae, 0x45), (0xff, 0x5a, 0x4e)):
        assert np.sqrt(((rgb - bad) ** 2).sum(axis=1)).min() > 120
    # The cloud under it always shows through.
    assert a[..., 3].max() <= round(255 * R.FLASH_MAX_ALPHA) + 1


def test_lightning_is_graded_by_how_fresh_and_its_edges_are_soft():
    new, old = np.zeros((60, 60), np.float32), np.zeros((60, 60), np.float32)
    new[10:20, 10:20] = 0.3
    old[40:50, 40:50] = 0.3
    with Image.open(io.BytesIO(R.render_lightning([(0, new), (1500, old)], (60, 60)))) as im:
        a = np.asarray(im.convert("RGBA")).astype(int)
    assert a[15, 15, 3] > 80  # the newest stands out (a wash: the cloud always shows through)
    assert 0 < a[45, 45, 3] < 20  # 25 minutes old: nearly gone
    row = a[15, 5:25, 3]
    assert np.abs(np.diff(row)).max() < 100  # no hard step at the cell's edge
    assert a[15, 21, 3] > 0 and a[15, 23, 3] > 0  # a soft glow just outside it


def test_no_lightning_ahead_of_now(sat):
    with pytest.raises(NotYet):
        sat.lightning(parse_stamp("20261205T0800Z"))


def test_the_flash_colours_stay_clear_of_sodium_and_signal():
    def dist(a, b):
        return float(np.sqrt(((np.array(a, float) - np.array(b, float)) ** 2).sum()))
    for c in (R.FLASH_FEW, R.FLASH_MANY):
        assert dist(c, (0xff, 0xae, 0x45)) > 150 and dist(c, (0xff, 0x5a, 0x4e)) > 150


def test_flash_levels_read_the_services_ramp_in_order():
    lv = R.flash_levels((FIX / "lightning_20261205T0000Z.png").read_bytes())
    assert (lv > 0).sum() == 120 and 0 < lv[lv > 0].min() <= lv.max() <= 1


def test_one_mark_a_cell_with_its_freshest_time_and_most_flashes():
    cells = [{"t": 100, "lat": 35.01, "lon": 33.01, "level": 0.3}, {"t": 400, "lat": 35.04, "lon": 33.03, "level": 0.05},
             {"t": 400, "lat": 35.21, "lon": 33.01, "level": 0.05}]
    marks = R.flash_marks(cells)
    assert len(marks) == 2 and marks[-1]["t"] == 400  # the newest drawn last, on top
    first = next(m for m in marks if m["lat"] < 35.1)
    assert first["t"] == 400 and first["level"] == 0.3 and first["strength"] == "many flashes"
