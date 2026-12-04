"""Forecast fields (chatbot/fields): the bucket reader, the cubes, the strips, the catalogue, a
point, the single flight and the fallback. Offline: the bucket is tests/fields_fake.py."""

from __future__ import annotations

import io
import json
import math
import threading
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

import fields_fake
from conftest import FIXTURES
from chatbot.fields import aio, cache, derive, grids, pack
from chatbot.fields.bucket import BucketError, MemoryBucket
from chatbot.fields.datasets import BY_ID, DATASETS, Dataset, Recipe, models_for
from chatbot.fields.domains import CYPRUS
from chatbot.fields.downscale import downscale
from chatbot.fields.fallback import FallbackRefused, cost
from chatbot.fields.read import frames_from_steps, iso, read_cube, run_info
from chatbot.fields.service import Fields, NotReady, Unknown
from chatbot.fields.static import FINE_STEP, Fine, Static, land_mask
from chatbot.fields.variables import BY_ID as VARS
from chatbot.fields.variables import VARIABLES
from chatbot.settings import Settings

INIT = fields_fake.INIT
H = 3600
NICOSIA = (35.1725, 33.3615)
SEA = (34.0, 32.0)


def temp(lat, lon, hours):
    return 10 + 2 * (lon - fields_fake.LON0) - (lat - fields_fake.LAT0) + 0.1 * hours


@pytest.fixture
def now():
    return {"t": INIT + 6 * H}


@pytest.fixture
def fields(now):
    return Fields(Settings(), background=False, now=lambda: now["t"])


def ready(f: Fields, *datasets: str) -> Fields:
    for d in datasets or [d.id for d in DATASETS]:
        assert f.refresh(d)["status"] == "fetched", d
    return f


# -- packing --------------------------------------------------------------------------------------


@pytest.mark.parametrize("var", ["temp2m", "mslp", "precip", "wave_height", "pm10"])
def test_a_scalar_strip_round_trips_within_its_quantum(var):
    v = VARS[var]
    rng = np.random.default_rng(1)
    values = (v.offset + rng.uniform(0, 255, (5, 7, 9)) * v.scale).astype(np.float32)
    data = pack.strip(v, [values], None)
    (back,), cov = pack.unpack(data, v, 7)
    assert back.shape == values.shape and (cov == 255).all()
    assert np.abs(back - values).max() <= v.scale / 2 + 1e-6


def test_a_vector_strip_holds_u_v_and_coverage_and_fills_holes():
    v = VARS["wind10m"]
    u = np.full((2, 4, 5), 4.0, dtype=np.float32)
    w = np.full((2, 4, 5), -3.0, dtype=np.float32)
    u[0, 0, 0] = np.nan
    cov = np.full((2, 4, 5), 255, dtype=np.uint8)
    cov[0, 0, 0] = 0
    img = np.asarray(Image.open(io.BytesIO(pack.strip(v, [u, w], cov))))
    assert img.shape == (8, 5, 3)  # two frames of four rows, stacked top to bottom
    (bu, bv), bc = pack.unpack(pack.strip(v, [u, w], cov), v, 4)
    assert abs(bu[0, 0, 0] - 4.0) <= v.scale / 2  # the hole took its neighbours' value
    assert np.allclose(bv, -3.0, atol=v.scale / 2) and bc[0, 0, 0] == 0 and bc[1, 0, 0] == 255
    assert VARS["wind10m"].decode(128) == 0.0  # byte 128 is calm, exactly


def test_bytes_clip_to_the_variables_range():
    v = VARS["temp2m"]
    assert v.encode(np.array([-99.0, 99.0])).tolist() == [0, 255]


# -- grids ----------------------------------------------------------------------------------------


def test_fill_nearest_grows_from_the_cells_with_data():
    a = np.full((1, 5, 5), np.nan, dtype=np.float32)
    a[0, 2, 2] = 7.0
    assert np.allclose(grids.fill_nearest(a), 7.0)
    assert np.isnan(grids.fill_nearest(np.full((1, 2, 2), np.nan))).all()  # nothing to grow from


def test_drawing_skips_cells_without_data_and_says_how_much_was_missing():
    g = grids.scattered(np.array([35.0, 35.0, 35.1, 35.1]), np.array([33.0, 33.1, 33.0, 33.1]),
                        CYPRUS, margin=0.5)
    w = g.weights(CYPRUS)
    full, cov = grids.regrid(np.array([[1.0, 1.0, 1.0, 1.0]]), w)
    assert np.allclose(full, 1.0) and (cov == 255).all()
    _, cov = grids.regrid(np.array([[1.0, np.nan, 1.0, 1.0]]), w)
    assert cov.min() < 255 and cov.max() == 255


def test_an_octahedral_grid_is_read_line_by_line_and_drawn_between_lines():
    o = grids.Octahedral(1280)
    assert o.total == 6599680 and o.counts[0] == 20 and o.counts[1279] == 20 + 4 * 1279
    wkt = 'GEOGCRS["Reduced Gaussian Grid",REMARK["Reduced Gaussian Grid O32"]]'
    g = grids.gaussian(wkt, grids.Octahedral(32).total, CYPRUS)
    assert g.kind == "gaussian" and all(r.flat for r in g.reads)
    field = 2 * g.lon + 0.5 * g.lat  # linear: bilinear drawing reproduces it
    out, cov = grids.regrid(field[None, :], g.weights(CYPRUS))
    la, lo = CYPRUS.mesh
    assert np.allclose(out[0], 2 * lo + 0.5 * la, atol=1e-3) and (cov == 255).all()
    with pytest.raises(ValueError):
        grids.gaussian(wkt, 1234, CYPRUS)


def test_icon_coordinates_come_from_the_group_of_lat_and_lon(tmp_path):
    from omfiles import OmFileWriter

    rng = np.random.default_rng(3)
    lat = rng.uniform(33.0, 37.0, 4000).astype(np.float32)[None, :]
    lon = rng.uniform(31.0, 36.0, 4000).astype(np.float32)[None, :]
    p = tmp_path / "coordinates.om"
    w = OmFileWriter(str(p))
    root = w.write_group("", [
        w.write_array(lat, chunks=[1, 400], name="lat", compression="fpx_xor_2d"),
        w.write_array(lon, chunks=[1, 400], name="lon", compression="fpx_xor_2d")])
    w.close(root)
    b = MemoryBucket({"data/dwd_icon_eu_native/static/coordinates.om": p.read_bytes()})
    from chatbot.fields.read import icon_coordinates

    got_lat, got_lon = aio.run(icon_coordinates(b, BY_ID["dwd_icon_eu_native"], tmp_path / "keep"))
    assert np.allclose(got_lat, lat.ravel()) and (tmp_path / "keep" / "coordinates.om").is_file()
    g = grids.scattered(got_lat, got_lon, CYPRUS)
    out, _ = grids.regrid((2 * g.lon)[None, :], g.weights(CYPRUS))
    assert np.abs(out[0] - 2 * CYPRUS.mesh[1]).max() < 0.2  # four nearest, inverse distance


# -- reading a run --------------------------------------------------------------------------------


def test_frames_are_the_runs_own_valid_times():
    ds = BY_ID["ecmwf_ifs"]
    info = run_info(ds, fields_fake.meta(), fields_fake.latest())
    assert info.frames_from == "latest.json"
    assert [(t - INIT) // H for t in info.frames] == fields_fake.LEADS
    other = fields_fake.latest(INIT - 6 * H)  # describes another run: the model's steps instead
    info = run_info(ds, fields_fake.meta(), other)
    assert info.frames_from == "the model's steps"
    assert [(t - INIT) // H for t in info.frames] == list(range(0, 37))  # hourly to 90 h, cut at the end
    leads = [(t - INIT) // H for t in frames_from_steps(INIT, ((90, 1), (144, 3), (360, 6)), INIT + 400 * H)]
    assert leads[89:93] == [89, 90, 93, 96] and leads[-2:] == [354, 360] and len(leads) == 145


def test_a_cube_holds_every_variable_derived_as_the_api_would(fields):
    ready(fields, "ecmwf_ifs", "meteofrance_arpege_europe", "dwd_ewam")
    t = INIT + 12 * H
    p = fields.point(*NICOSIA, t)
    v = {x["var"]: x for x in p["values"]}
    assert set(BY_ID["ecmwf_ifs"].recipes) <= set(v)
    assert v["wind10m"]["value"] == pytest.approx(5.0, abs=1e-3)
    assert v["wind10m"]["from_deg"] == 307  # u 4 east, v 3 south: from the north west
    assert v["mslp"]["value"] == pytest.approx(1013 + NICOSIA[0] - 33.4, abs=1e-2)  # pascals to hPa
    assert v["precip"]["value"] == pytest.approx(0.5) and v["precip_accum"]["value"] == pytest.approx(6.0)
    assert v["dew2m"]["model_value"] == pytest.approx(v["temp2m"]["model_value"] - 8, abs=1e-3)
    rh = derive.relative_humidity(np.array(v["temp2m"]["model_value"]), np.array(v["dew2m"]["model_value"]))
    shade = derive.apparent_temperature(np.array(v["temp2m"]["model_value"]), rh, np.array(5.0))
    assert v["feels2m"]["model_value"] == pytest.approx(float(shade), abs=1e-3)
    arpege = {x["var"]: x for x in fields.point(*NICOSIA, t, model="meteofrance_arpege_europe")["values"]}
    tm = arpege["temp2m"]["model_value"]
    assert arpege["dew2m"]["model_value"] == pytest.approx(float(derive.dew_point(np.array(tm), np.array(60.0))), abs=1e-3)


def test_accumulated_rain_counts_every_hour_of_three_hourly_steps(fields):
    ready(fields, "ecmwf_ifs")
    run, m = fields._run("ecmwf_ifs")
    acc = fields._array("ecmwf_ifs", run, "precip_accum")
    rate = fields._array("ecmwf_ifs", run, "precip")
    frames = fields._array("ecmwf_ifs", run, "frames")
    k = int(np.where(frames == INIT + 36 * H)[0][0])
    assert acc[0].max() == 0.0 and np.allclose(acc[k], 18.0)  # 36 hours of 0.5 mm
    assert np.allclose(rate[k], 0.5)  # a three hourly step's mean rate
    assert m["steps"] == [{"from": iso(INIT), "every_h": 1}, {"from": iso(INIT + 24 * H), "every_h": 3}]


def test_waves_are_drawn_over_the_sea_with_coverage_and_a_direction_of_travel(fields):
    ready(fields, "dwd_ewam")
    data, model, run = fields.strip("cyprus", "wave_dir", "2026-10-19")
    (u, v), cov = pack.unpack(data, VARS["wave_dir"], CYPRUS.ny)
    row, col = (int(round(x)) for x in CYPRUS.index(*SEA))
    assert cov[0, row, col] == 255 and abs(u[0, row, col] - 1.0) < 0.01 and abs(v[0, row, col]) < 0.01
    inland = tuple(int(round(x)) for x in CYPRUS.index(35.1, 33.4))
    assert cov[0][inland] == 0  # no waves on the "land", filled from the sea around it
    assert abs(u[0][inland] - 1.0) < 0.01


# -- the catalogue and the routes -----------------------------------------------------------------


def test_the_catalogue_lists_the_domain_every_variable_and_each_models_run(fields):
    ready(fields)
    c = fields.catalog(trigger=False)
    assert c["domains"]["cyprus"]["bbox"] == [31.5, 33.8, 35.2, 36.3]
    assert (c["domains"]["cyprus"]["nx"], c["domains"]["cyprus"]["ny"]) == (75, 51)
    assert [v["id"] for v in c["variables"]] == [v.id for v in VARIABLES]
    by = {m["id"]: m for m in c["models"]}
    ecmwf = by["ecmwf_ifs"]
    assert ecmwf["status"] == "live" and ecmwf["run"]["id"] == "2026101900"
    assert ecmwf["run"]["days"][0] == {"day": "2026-10-19",
                                       "frames": [iso(INIT + h * H) for h in range(24)]}
    assert ecmwf["run"]["days"][1]["frames"] == [iso(INIT + h * H) for h in (24, 27, 30, 33, 36)]
    waves = next(v for v in c["variables"] if v["id"] == "wave_height")
    assert waves["models"] == ["dwd_ewam", "meteofrance_wave"] and waves["mask"] == "sea"
    assert next(v for v in c["variables"] if v["id"] == "temp2m")["downscale"] == "lapse_rate"
    assert "mslp" not in by["ncep_gfs013"]["variables"]
    for text in (json.dumps(c),):
        assert "—" not in text and "–" not in text


def app_for(f: Fields) -> TestClient:
    from chatbot.routes import fields as route

    app = FastAPI()
    app.include_router(route.router)
    app.state.agent = SimpleNamespace(settings=Settings(), fields=f)
    return TestClient(app)


def test_a_strip_with_its_run_in_the_url_is_immutable(fields):
    client = app_for(fields)
    r = client.get("/api/fields/cyprus/temp2m/2026-10-19.png")
    assert r.status_code == 503 and r.headers["retry-after"]  # nothing kept yet
    ready(fields, "ecmwf_ifs")
    r = client.get("/api/fields/cyprus/temp2m/2026-10-19.png?model=ecmwf_ifs&run=2026101900")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert r.headers["x-forecast-run"] == "2026101900"
    img = np.asarray(Image.open(io.BytesIO(r.content)))
    assert img.shape == (24 * 51, 75, 3)
    v = VARS["temp2m"]
    row, col = (int(round(x)) for x in CYPRUS.index(*NICOSIA))
    lat, lon = CYPRUS.lats[row], CYPRUS.lons[col]
    assert abs(v.decode(img[12 * 51 + row, col, 0]) - temp(lat, lon, 12)) <= v.scale / 2 + 1e-4
    assert client.get("/api/fields/cyprus/temp2m/2026-10-19.png").headers["cache-control"] == "public, max-age=300"
    assert client.get("/api/fields/cyprus/temp2m/2026-12-25.png").status_code == 404
    assert "EWAM" in client.get("/api/fields/cyprus/wave_height/2026-10-19.png?model=ecmwf_ifs").json()["error"]
    assert client.get("/api/fields/cyprus/temp2m/2026-10-19.png?run=2025010100").status_code == 404
    assert client.get("/api/fields/mars/temp2m/2026-10-19.png").status_code == 404
    cat = client.get("/api/fields")
    assert cat.status_code == 200 and cat.json()["models"][0]["id"] == "ecmwf_ifs"


def test_the_point_route_answers_and_checks_its_input(fields):
    client = app_for(ready(fields, "ecmwf_ifs"))
    r = client.get(f"/api/fields/point?lat={NICOSIA[0]}&lon={NICOSIA[1]}&at=2026-10-19T12:00Z")
    assert r.status_code == 200 and any(v["var"] == "temp2m" for v in r.json()["values"])
    assert client.get("/api/fields/point?lat=40&lon=20").status_code == 400
    assert client.get("/api/fields/point?lat=35&lon=33&at=soon").status_code == 400


# -- fetching: once, and only when needed ---------------------------------------------------------


def test_a_second_refresh_of_the_same_run_reads_only_its_meta(fields, monkeypatch):
    seen = []
    from chatbot.fields import service

    def counting(user_agent, base=None):
        b = fields_fake.bucket()
        seen.append(b)
        return b

    monkeypatch.setattr(service, "make_bucket", counting)
    assert fields.refresh("ecmwf_ifs")["status"] == "fetched"
    assert fields.refresh("ecmwf_ifs")["status"] == "current"
    assert seen[1].keys_read == ["data/ecmwf_ifs/static/meta.json"]
    fields.strip("cyprus", "wind10m", "2026-10-19")
    fields.point(*NICOSIA, INIT + 3 * H)
    fields.catalog(trigger=False)
    assert len(seen) == 2  # strips, points and the catalogue never touch the bucket


def test_many_first_requests_start_one_fetch(now):
    f = Fields(Settings(), background=True, now=lambda: now["t"])
    calls, gate = [], threading.Event()
    real = f.refresh

    def slow(d, **kw):
        calls.append(d)
        gate.wait(5)
        return real(d, **kw)

    f.refresh = slow
    threads = [threading.Thread(target=f.ensure, args=("ecmwf_ifs",)) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert f.fetching("ecmwf_ifs")
    status = f.model_status(BY_ID["ecmwf_ifs"], trigger=True)
    assert status["status"] == "fetching" and "ask again" in status["note"]
    gate.set()
    f._worker.join(10)
    assert calls == ["ecmwf_ifs"] and cache.runs("ecmwf_ifs") == ["2026101900"]


def exited_pid() -> int:
    """The id of a process that has just ended (no fixed number: low ids are kernel threads
    on Linux, which are alive, and System on Windows)."""
    import subprocess
    import sys

    p = subprocess.Popen([sys.executable, "-c", "pass"])
    p.wait()
    return p.pid


def test_a_fetch_another_process_holds_is_left_to_it(fields):
    import os
    import time

    lock = cache.dataset_dir("ecmwf_ifs") / ".fetching"
    lock.parent.mkdir(parents=True)
    lock.write_text(f"{exited_pid()} {cache.host()} 2026-10-19T00:00Z\n")  # its holder is gone
    assert not cache.Lock("ecmwf_ifs").busy()
    assert fields.refresh("ecmwf_ifs")["status"] == "fetched" and not lock.exists()

    lock.write_text(f"{os.getpid()} {cache.host()} now\n")  # held here, by another fetch
    assert not cache.Lock("ecmwf_ifs").acquire() and fields.refresh("ecmwf_ifs")["status"] == "busy"

    lock.write_text(f"{exited_pid()} another-container now\n")  # can't be checked: wait it out
    assert cache.Lock("ecmwf_ifs").busy() and fields.refresh("ecmwf_ifs")["status"] == "busy"
    old = time.time() - cache.LOCK_STALE_S - 1
    os.utime(lock, (old, old))
    assert not cache.Lock("ecmwf_ifs").busy() and fields.refresh("ecmwf_ifs")["status"] == "current"


def test_the_last_two_runs_are_kept_and_an_old_one_is_stale(fields, now, monkeypatch):
    from chatbot.fields import service

    for k, init in enumerate((INIT - 12 * H, INIT - 6 * H, INIT)):
        monkeypatch.setattr(service, "make_bucket", lambda ua, base=None, i=init: fields_fake.bucket(i))
        assert fields.refresh("ecmwf_ifs")["status"] == "fetched"
    assert cache.runs("ecmwf_ifs") == ["2026101900", "2026101818"]
    c = {m["id"]: m for m in fields.catalog(trigger=False)["models"]}["ecmwf_ifs"]
    assert c["previous"]["id"] == "2026101818" and c["status"] == "live"
    data, _, _ = fields.strip("cyprus", "temp2m", "2026-10-18", run="2026101818")
    assert data[:4] == b"\x89PNG"
    now["t"] = INIT + 5 * H + 13 * H  # twice the six hour interval since it was available
    st = fields.model_status(BY_ID["ecmwf_ifs"], trigger=False)
    assert st["status"] == "stale" and "no newer run" in st["note"]


def test_a_moment_no_run_covers_is_unknown_and_a_model_is_never_swapped(fields):
    ready(fields, "ecmwf_ifs", "ncep_gfs013")
    p = fields.point(*NICOSIA, INIT + 40 * H)
    assert not any(v["var"] == "temp2m" for v in p["values"])
    assert "outside" in next(u for u in p["unknown"] if u["var"] == "temp2m")["reason"]
    gfs = fields.point(*NICOSIA, INIT + 3 * H, model="ncep_gfs013")
    assert all(v["model"] == "ncep_gfs013" for v in gfs["values"])
    assert "GFS 13 km has no pressure" in next(u for u in gfs["unknown"] if u["var"] == "mslp")["reason"]
    with pytest.raises(Unknown):
        fields.strip("cyprus", "mslp", "2026-10-19", model="ncep_gfs013")
    with pytest.raises(NotReady):
        fields.strip("cyprus", "sst", "2026-10-19")


# -- the fallback ---------------------------------------------------------------------------------


def api_answer(now: float) -> list[dict]:
    """A bounding_box answer as the public API gives it (tests/fixtures/forecast_grids has a
    recorded one), on a 0.1 degree lattice over the island, a week of hours."""
    init = int((now - 7 * H) // (6 * H) * (6 * H))
    times = list(range(init, init + 7 * 24 * H, H))
    out = []
    for la in np.arange(34.4, 35.81, 0.1):
        for lo in np.arange(32.0, 34.81, 0.1):
            out.append({"latitude": float(la), "longitude": float(lo), "elevation": 100.0,
                        "hourly": {"time": times,
                                   "temperature_2m": [temp(la, lo, (t - init) / H) for t in times],
                                   "dew_point_2m": [5.0] * len(times),
                                   "wind_speed_10m": [5.0] * len(times),
                                   "wind_direction_10m": [270.0] * len(times),
                                   "wind_gusts_10m": [9.0] * len(times),
                                   "precipitation": [0.2] * len(times),
                                   "cloud_cover": [10.0] * len(times),
                                   "pressure_msl": [1012.0] * len(times),
                                   "cape": [0.0] * len(times), "visibility": [24000.0] * len(times)}})
    return out


def test_the_recorded_bounding_box_answer_has_the_shape_the_fallback_reads():
    rows = json.loads((FIXTURES / "forecast_grids" / "api_bbox_ecmwf_ifs_small.json").read_text("utf-8"))
    assert all({"latitude", "longitude", "elevation", "hourly"} <= set(r) for r in rows)


def test_when_the_bucket_fails_the_default_model_comes_from_the_api_under_a_cap(now, monkeypatch):
    from chatbot.fields import service

    down = MemoryBucket()
    down.fail = True
    monkeypatch.setattr(service, "make_bucket", lambda ua, base=None: down)
    asked = []

    def fetch(url, **kw):
        asked.append(kw["params"])
        return api_answer(now["t"])

    f = Fields(Settings(), background=False, now=lambda: now["t"], api_fetch=fetch)
    f.fallback.cap = 600
    assert f.refresh("meteofrance_arpege_europe")["status"] == "failed"  # only the default model
    assert asked == []
    r = f.refresh("ecmwf_ifs")
    assert r["status"] == "fallback" and len(asked) == 1
    p = asked[0]
    assert p["models"] == "ecmwf_ifs" and p["bounding_box"] == "34.4,32.0,35.8,34.8"
    assert len(p["hourly"].split(",")) == 10 and p["forecast_days"] == 7
    st = {m["id"]: m for m in f.catalog(trigger=False)["models"]}["ecmwf_ifs"]
    assert st["run"]["source"] == "api" and st["run"]["estimated"] and "public API" in st["note"]
    v = {x["var"]: x for x in f.point(*NICOSIA, now["t"])["values"]}
    assert v["wind10m"]["from_deg"] == 270 and v["mslp"]["value"] == pytest.approx(1012.0)
    spent = f.fallback.budget()
    assert spent["spent"] == pytest.approx(cost(f.fallback.cells(BY_ID["ecmwf_ifs"])))
    assert 400 < spent["spent"] < 600  # about 490 of ECMWF's cells, ten variables, a week
    with pytest.raises(FallbackRefused):
        f.fallback.cube(BY_ID["ecmwf_ifs"], CYPRUS)
    assert len(asked) == 1  # refused before asking


# -- the ground -----------------------------------------------------------------------------------


def test_the_downscale_fixture_the_page_shares():
    fx = json.loads((FIXTURES / "forecast_downscale.json").read_text("utf-8"))
    for c in fx["cases"]:
        got = downscale(c["temp_c"], c["model_ground_m"], c["ground_m"], land=c["land"],
                        lapse=fx["lapse_rate_c_per_m"])
        assert got == pytest.approx(c["expected_c"], abs=fx["tolerance_c"]), c["name"]


def static_folder(tmp_path: Path) -> Path:
    fine = Fine(CYPRUS)
    lat, lon = np.meshgrid(fine.lats(), fine.lons(), indexing="ij")
    land = np.where(fields_fake.on_land(lat, lon), 255, 0).astype(np.uint8)
    terrain = np.where(land > 0, 125, 0).astype(np.uint8)  # 1,000 m
    for name, a in (("land", land), ("terrain", terrain)):
        Image.fromarray(a, "L").save(tmp_path / f"cyprus_{name}.png")
    return tmp_path


def test_a_points_temperature_is_moved_to_the_ground_over_land_only(tmp_path, now):
    f = Fields(Settings(), background=False, now=lambda: now["t"], static=Static(static_folder(tmp_path)))
    ready(f, "ecmwf_ifs", "dwd_ewam")
    t = INIT + 6 * H
    p = f.point(*NICOSIA, t)
    v = {x["var"]: x for x in p["values"]}
    assert p["land"] is True and p["ground_m"] == pytest.approx(1000.0)
    assert v["temp2m"]["model_value"] == pytest.approx(temp(*NICOSIA, 6), abs=1e-3)
    assert v["temp2m"]["model_ground_m"] == 500
    assert v["temp2m"]["value"] == pytest.approx(temp(*NICOSIA, 6) + 0.0065 * (500 - 1000), abs=1e-3)
    assert "Waves" in next(u for u in p["unknown"] if u["var"] == "wave_height")["reason"]
    sea = {x["var"]: x for x in f.point(*SEA, t)["values"]}
    assert sea["temp2m"]["value"] == sea["temp2m"]["model_value"]  # never at sea
    assert sea["wave_height"]["value"] == pytest.approx(1.0) and sea["wave_height"]["model"] == "dwd_ewam"


def test_the_land_mask_fills_the_islands_outline():
    fine = Fine(CYPRUS)
    square = [[(33.0, 35.0), (33.5, 35.0), (33.5, 35.4), (33.0, 35.4), (33.0, 35.0)]]
    m = land_mask(fine, square)
    lat, lon = np.meshgrid(fine.lats(), fine.lons(), indexing="ij")
    inside = (lat > 35.0 + FINE_STEP) & (lat < 35.4 - FINE_STEP) & (lon > 33.0 + FINE_STEP) & (lon < 33.5 - FINE_STEP)
    assert (m[inside] == 255).all() and (m[(lat < 34.9) | (lon > 33.6)] == 0).all()


def test_the_committed_textures_cover_the_island_and_its_mountains():
    s = Static()
    assert s.is_land(*NICOSIA) and not s.is_land(*SEA)
    assert s.is_land(34.60, 32.98) and s.is_land(35.00, 33.75)  # Akrotiri and Dhekelia
    assert 1800 < s.ground(34.9364, 32.8633) < 2000  # Olympos, 1,952 m
    pub = s.public()
    assert pub["land"]["url"].endswith("cyprus_land.png") and "ecmwf_ifs" in pub["model_ground"]["urls"]


def test_the_registry_reports_each_grids_freshness(fields, tmp_path):
    from chatbot.weather_forecast import (PROVIDERS_BY_ID, ForecastConfig, ForecastConfigStore,
                                          WeatherForecastService)

    wf = WeatherForecastService(Settings(), store=ForecastConfigStore(ForecastConfig(), tmp_path / "w.json"),
                                env={})
    assert wf.status_of("open_meteo_bucket")["state"] == "waiting"
    wf.grids = ready(fields, "ecmwf_ifs").freshness
    st = wf.status_of("open_meteo_bucket")
    assert st["state"] == "live" and st["note"].startswith("1 of 9 models kept") and st["as_of"]
    report = wf.admin_report()
    ecmwf = next(g for g in report["grids"] if g["dataset"] == "ecmwf_ifs")
    assert ecmwf["run"] == iso(INIT) and ecmwf["status"] == "live" and report["grids_status"]["state"] == "live"
    spec = PROVIDERS_BY_ID["open_meteo_ecmwf"]
    assert spec.open_meteo_model == "ecmwf_ifs" and spec.grid()["dataset"] == "ecmwf_ifs"
    assert next(p for p in report["providers"] if p["id"] == "open_meteo_ecmwf")["grid"]["label"] == "ECMWF 9 km"


def test_every_dataset_names_a_known_source_and_a_credit():
    from chatbot.sources import BY_ID as SOURCES

    for ds in DATASETS:
        assert ds.source_id in SOURCES and ds.credit and ds.licence, ds.id
        for v in ds.recipes:
            assert v in VARS, (ds.id, v)
    for v in VARIABLES:
        assert models_for(v.id), v.id
        for text in (v.label, v.note):
            assert "—" not in text and "–" not in text and "--" not in text
