"""Lines over the forecast (chatbot/fields/contours.py): the smoothing and the finer drawing, the
isolines, the pressure centres and their prominence, the freezing line against the point's own
correction for the ground, and the routes. Offline: the bucket is tests/fields_fake.py, and every
moment comes from the fake run, never from the machine's clock."""

from __future__ import annotations

import json
import threading
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

import fields_fake
from chatbot.fields import contours
from chatbot.fields.contours import (
    centres, corrected, finer, freezing_lines, isolines, lines_of, parse_stamp, pressure_lines, simplify, smooth,
    stamp,
)
from chatbot.fields.domains import CYPRUS
from chatbot.fields.service import Fields, NotReady, Unknown
from chatbot.fields.static import Fine, Static
from chatbot.settings import Settings
from test_fields import app_for, ready

INIT = fields_fake.INIT
H = 3600


@pytest.fixture
def fields():
    return Fields(Settings(), background=False, now=lambda: INIT + 6 * H)


def lattice(fn) -> np.ndarray:
    lat, lon = CYPRUS.mesh
    return fn(lat, lon)


# -- the arithmetic ----------------------------------------------------------------------------------


def test_smoothing_keeps_a_plane_and_softens_a_spike():
    plane = lattice(lambda lat, lon: 1000 + 2 * lon - lat)
    assert np.allclose(smooth(plane)[2:-2, 2:-2], plane[2:-2, 2:-2])
    spike = np.zeros((11, 11))
    spike[5, 5] = 16.0
    s = smooth(spike)
    assert s[5, 5] < 6 and s.sum() == pytest.approx(16.0) and s[5, 4] > 0


@pytest.mark.parametrize("cubic", [True, False])
def test_drawing_finer_keeps_every_lattice_point(cubic):
    z = lattice(lambda lat, lon: np.sin(lon * 3) + np.cos(lat * 2))
    f = finer(z, 4, cubic)
    assert f.shape == ((CYPRUS.ny - 1) * 4 + 1, (CYPRUS.nx - 1) * 4 + 1)
    assert np.allclose(f[::4, ::4], z)
    if not cubic:  # halfway between two points is their mean
        assert f[0, 2] == pytest.approx((z[0, 0] + z[0, 1]) / 2)


def test_simplifying_keeps_the_corners_and_drops_the_points_in_between():
    line = np.array([[0, 0], [0.5, 0.0001], [1, 0], [1, 1]], dtype=float)
    assert simplify(line, 0.001).tolist() == [[0, 0], [1, 0], [1, 1]]


def test_isolines_of_a_slope_lie_where_the_field_has_their_value():
    z = lattice(lambda lat, lon: 1013 + (lat - 33.4) * 2)  # 2 hPa a degree, rising north
    got = isolines(z, CYPRUS.lons, CYPRUS.lats, [1014.0, 1015.0, 1016.0, 1030.0], 0.001)
    assert set(got) == {1014.0, 1015.0, 1016.0}  # 1030 is nowhere in the box
    for level, lines in got.items():
        lat = 33.4 + (level - 1013) / 2
        pts = np.array([p for line in lines for p in line])
        assert np.allclose(pts[:, 1], lat, atol=1e-6)
        assert pts[:, 0].min() == pytest.approx(CYPRUS.west) and pts[:, 0].max() == pytest.approx(CYPRUS.east)


def bowl(depth: float, lat0: float = 35.0, lon0: float = 33.4, width: float = 0.6, base: float = 1016.0):
    return lattice(lambda lat, lon: base - depth * np.exp(-((lat - lat0) ** 2 + (lon - lon0) ** 2) / width**2))


def test_a_deep_low_is_found_where_it_is_with_its_pressure():
    z = bowl(4.0, lat0=35.02, lon0=33.37)
    got = centres(z, CYPRUS.lons, CYPRUS.lats)
    assert [c["mark"] for c in got] == ["L"]
    c = got[0]
    assert c["lat"] == pytest.approx(35.02, abs=0.01) and c["lon"] == pytest.approx(33.37, abs=0.01)
    assert c["value"] == pytest.approx(1012.0, abs=0.05) and c["prominence"] >= 3.5
    high = centres(2 * 1016.0 - z, CYPRUS.lons, CYPRUS.lats)
    assert [h["mark"] for h in high] == ["H"] and high[0]["value"] == pytest.approx(1020.0, abs=0.05)


def test_a_shallow_dip_or_one_open_to_the_edge_is_not_a_centre():
    assert centres(bowl(0.8), CYPRUS.lons, CYPRUS.lats) == []
    # A low on the box's edge, and one whose basin spills out over the edge 1 hPa above it.
    assert centres(bowl(4.0, lat0=CYPRUS.north, lon0=33.4), CYPRUS.lons, CYPRUS.lats) == []
    tilted = bowl(1.0, lon0=31.9, width=0.4) + lattice(lambda lat, lon: (lon - 31.5) * 3)
    assert [c for c in centres(tilted, CYPRUS.lons, CYPRUS.lats) if c["mark"] == "L"] == []


def test_two_lows_the_shallow_one_stands_only_as_far_as_the_col():
    z = bowl(6.0, lat0=35.0, lon0=32.6, width=0.5) + bowl(3.0, lat0=35.0, lon0=34.2, width=0.5, base=0)
    got = {round(c["lon"], 1): c for c in centres(z, CYPRUS.lons, CYPRUS.lats, prominence=0.1)}
    assert set(got) == {32.6, 34.2}
    col = z[CYPRUS.lats.tolist().index(35.0), np.argmin(np.abs(CYPRUS.lons - 33.4))]
    shallow = got[34.2]
    assert shallow["prominence"] < 3.0 and shallow["prominence"] == pytest.approx(col - shallow["value"], abs=0.3)


def test_the_temperature_is_corrected_on_the_fine_lattice_as_a_point_is():
    temp = lattice(lambda lat, lon: 5 + (lon - 31.5))
    height = np.full(temp.shape, 500.0)
    fine = Fine(CYPRUS)
    land = np.zeros((fine.ny, fine.nx), dtype=bool)
    land[200:300, 300:400] = True
    terrain = np.where(land, 1500.0, 0.0)
    t = corrected(temp, height, land, terrain, 10)
    assert t.shape == land.shape
    assert t[250, 350] == pytest.approx(5 + 350 * 0.005 + 0.0065 * (500 - 1500))
    assert t[0, 350] == pytest.approx(5 + 350 * 0.005)  # at sea it is left alone


def test_the_freezing_line_runs_where_the_corrected_temperature_is_zero():
    fine = Fine(CYPRUS)
    lon = CYPRUS.west + np.arange(fine.nx) * 0.005
    field = np.tile(lon - 33.0, (fine.ny, 1))  # 0 °C along 33 E
    feats = freezing_lines(field, CYPRUS, 10, 0.0015)
    assert len(feats) == 1 and feats[0]["properties"] == {"kind": "freezing", "level": 0}
    pts = np.array([p for line in feats[0]["geometry"]["coordinates"] for p in line])
    assert np.allclose(pts[:, 0], 33.0, atol=1e-6)
    assert freezing_lines(field + 40, CYPRUS, 10, 0.0015) == []


def test_a_frames_pressure_lines_come_with_their_range_and_centres():
    feats, lo, hi = pressure_lines(bowl(4.0) + lattice(lambda lat, lon: 0.0), CYPRUS, 0.004)
    levels = sorted(f["properties"]["level"] for f in feats if f["properties"]["kind"] == "isobar")
    assert levels == list(range(1013, 1016)) and lo > 1012 and hi == pytest.approx(1016, abs=0.01)
    low = next(f for f in feats if f["properties"]["kind"] == "low")
    assert low["properties"]["mark"] == "L" and low["geometry"]["coordinates"] == pytest.approx([33.4, 35.0], abs=0.01)
    closed = next(f for f in feats if f["properties"].get("level") == 1013)["geometry"]["coordinates"][0]
    assert closed[0] == closed[-1]  # a closed isobar around the low


def test_a_stamp_is_the_frames_utc_time():
    assert stamp(INIT + 12 * H) == "20261019T1200Z"
    assert parse_stamp("20261019T1200Z") == INIT + 12 * H
    assert parse_stamp("2026-10-19") is None


# -- the service and its routes ----------------------------------------------------------------------


def test_isobars_of_a_run_lie_on_the_pressure_the_point_reads(fields):
    ready(fields, "ecmwf_ifs")
    data, model, run = lines_of(fields).frame("cyprus", "mslp", stamp(INIT + 6 * H), "ecmwf_ifs")
    g = json.loads(data)
    assert (model, run, g["model"], g["run_id"], g["valid"]) == ("ecmwf_ifs", "2026101900", "ecmwf_ifs", "2026101900", "2026-10-19T06:00Z")
    assert g["type"] == "FeatureCollection" and g["unit"] == "hPa" and g["model_label"]
    isobars = {f["properties"]["level"]: f for f in g["features"] if f["properties"]["kind"] == "isobar"}
    assert set(isobars) == {1014, 1015}  # the fake pressure: 1013 hPa at 33.4 N, 1 hPa more a degree north
    for level, f in isobars.items():
        for lon, lat in [p for line in f["geometry"]["coordinates"] for p in line][::3]:
            p = fields.point(lat, lon, INIT + 6 * H, "ecmwf_ifs")
            v = next(x for x in p["values"] if x["var"] == "mslp")
            assert v["value"] == pytest.approx(level, abs=0.05)
    assert not [f for f in g["features"] if f["properties"]["kind"] in ("high", "low")]


def test_a_frame_is_worked_out_once_however_many_ask(fields, monkeypatch):
    ready(fields, "ecmwf_ifs")
    calls = []
    real = contours.pressure_lines

    def counted(*a, **k):
        calls.append(1)
        return real(*a, **k)

    monkeypatch.setattr(contours, "pressure_lines", counted)
    lines = lines_of(fields)
    s = stamp(INIT + 3 * H)
    out = []
    threads = [threading.Thread(target=lambda: out.append(lines.frame("cyprus", "mslp", s)[0])) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(calls) == 1 and len(set(out)) == 1
    assert (fields.base / "ecmwf_ifs" / "2026101900" / f"lines-v{contours.VERSION}" / "cyprus" / "mslp" / f"{s}.json").is_file()
    lines.frame("cyprus", "mslp", s)
    assert len(calls) == 1


def test_what_has_no_lines_says_why(fields):
    lines = lines_of(fields)
    with pytest.raises(NotReady):
        lines.frame("cyprus", "mslp", stamp(INIT))
    ready(fields, "ecmwf_ifs", "ncep_gfs013")
    with pytest.raises(Unknown, match="GFS"):
        lines.frame("cyprus", "mslp", stamp(INIT), "ncep_gfs013")
    with pytest.raises(Unknown, match="no frame at 20261019T0030Z"):
        lines.frame("cyprus", "mslp", "20261019T0030Z")
    with pytest.raises(Unknown, match="lines are drawn for mslp, temp2m"):
        lines.frame("cyprus", "cloud", stamp(INIT))


def cold_static(tmp_path: Path) -> Path:
    """Land as the fake bucket has it, its ground rising from 0 m in the west to 2,040 m in the east."""
    fine = Fine(CYPRUS)
    lat, lon = np.meshgrid(fine.lats(), fine.lons(), indexing="ij")
    land = fields_fake.on_land(lat, lon)
    ramp = np.clip((lon - 32.2) / (34.6 - 32.2), 0, 1) * 255
    for name, a in (("land", np.where(land, 255, 0)), ("terrain", np.where(land, np.rint(ramp), 0))):
        Image.fromarray(a.astype(np.uint8), "L").save(tmp_path / f"cyprus_{name}.png")
    return tmp_path


def test_the_freezing_line_sits_where_the_point_reads_zero(tmp_path, monkeypatch):
    real = fields_fake.value

    def colder(name, lat, lon, hours):
        v = real(name, lat, lon, hours)
        return v - 12 if name == "temperature_2m" else v

    monkeypatch.setattr(fields_fake, "value", colder)

    def own_bucket():
        b = fields_fake.bucket()
        b.files = {}  # not the files other tests made with the warmer air
        return b

    f = Fields(Settings(), background=False, now=lambda: INIT + 6 * H, bucket_factory=own_bucket,
               static=Static(cold_static(tmp_path)))
    ready(f, "ecmwf_ifs")
    t = INIT + 6 * H
    g = json.loads(lines_of(f).frame("cyprus", "temp2m", stamp(t))[0])
    assert g["corrected_for_height"] and g["min"] < 0 < g["max"]
    pts = [p for feat in g["features"] for line in feat["geometry"]["coordinates"] for p in line]
    s, n, w, e = fields_fake.LAND
    inland = [(lon, lat) for lon, lat in pts if s + 0.06 < lat < n - 0.06 and w + 0.06 < lon < e - 0.06]
    assert len(inland) >= 5
    for lon, lat in inland[:: max(1, len(inland) // 8)]:
        v = next(x for x in f.point(lat, lon, t, "ecmwf_ifs")["values"] if x["var"] == "temp2m")
        assert v["adjusted_for_height"] and v["value"] == pytest.approx(0.0, abs=0.06), (lon, lat)
    index = json.loads(lines_of(f).index("cyprus", "temp2m")[0])
    assert index["crosses_zero"] and index["frames_crossing"] == len(index["frames"]) == 29


def test_the_lines_routes_answer_and_are_immutable_with_their_run(fields):
    client = app_for(fields)
    s = stamp(INIT + 6 * H)
    r = client.get(f"/api/fields/cyprus/lines/mslp/{s}.json")
    assert r.status_code == 503 and r.headers["retry-after"]
    ready(fields, "ecmwf_ifs")
    r = client.get(f"/api/fields/cyprus/lines/mslp/{s}.json?model=ecmwf_ifs&run=2026101900")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/geo+json")
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert r.headers["x-forecast-run"] == "2026101900" and r.json()["features"]
    assert client.get(f"/api/fields/cyprus/lines/mslp/{s}.json").headers["cache-control"] == "public, max-age=300"
    r = client.get("/api/fields/cyprus/lines/temp2m.json?model=ecmwf_ifs&run=2026101900")
    body = r.json()
    assert r.status_code == 200 and len(body["frames"]) == 29
    assert body["crosses_zero"] == any(f["min"] <= 0 <= f["max"] for f in body["frames"])
    frames = client.get("/api/fields/cyprus/lines/mslp.json").json()["frames"]
    assert frames[6]["stamp"] == s and frames[6]["min"] < frames[6]["max"]
    assert client.get(f"/api/fields/cyprus/lines/mslp/{s}.json?model=ncep_gfs013").status_code == 404
    assert client.get("/api/fields/cyprus/lines/mslp/2026-10-19T06.json").status_code == 404
    assert client.get(f"/api/fields/cyprus/lines/mslp/{s}.json?run=soon").status_code == 404
    assert client.get(f"/api/fields/mars/lines/mslp/{s}.json").status_code == 404
    cat = client.get("/api/fields").json()
    assert cat["lines"]["url"] == "/api/fields/{domain}/lines/{var}/{stamp}.json?model={model}&run={run}"
    assert set(cat["lines"]["variables"]) == {"mslp", "temp2m"}
    for text in (json.dumps(cat["lines"]), r.text):
        assert "—" not in text and "–" not in text
