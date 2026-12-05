"""The Cyprus Department of Meteorology's WRF on the forecast map (chatbot/fields/dom_wrf.py),
offline: the run of 5 Dec 2026 00 UTC as the Department published it, cut down to every third
point and four steps, and its 03 UTC temperature as the Department wrote it
(tests/fixtures/dom_wrf, made by tests/dom_wrf_fake.py). Every clock is given."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

import dom_wrf_fake as fake
from chatbot.fields import cache, dom_wrf, grib1
from chatbot.fields.contours import lines_of
from chatbot.fields.domains import CYPRUS, CYPRUS_FINE
from chatbot.fields.service import Fields, resample
from chatbot.settings import Settings

H = 3600
INIT = int(datetime(2026, 12, 5, tzinfo=timezone.utc).timestamp())
NOW = INIT + 6 * H + 20 * 60  # 06:20 UTC, ten minutes after the Department wrote the run
LAND = Path(__file__).resolve().parent.parent / "data" / "forecast_static" / "cyprus_land.png"


class Clock:
    def __init__(self, t: float):
        self.t = t

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def server():
    return fake.Server()


@pytest.fixture
def clock():
    return Clock(NOW)


@pytest.fixture
def fields(tmp_path, server, clock):
    return Fields(Settings(), base=tmp_path / "grids", background=False, now=clock, dom_fetch=server)


# -- reading GRIB1 ------------------------------------------------------------------------------------


def test_the_departments_own_bytes_are_read():
    m, = grib1.messages(fake.fixture("WRF_T2m_f003.grb"))
    assert (m.table, m.centre, m.param, m.level_type, m.level) == (2, 255, 11, 105, 2)
    assert m.reference == datetime(2026, 12, 5, tzinfo=timezone.utc)
    assert m.time_unit == 10 and m.p1 == 1 and m.lead_s == 3 * H  # one step of 3 hours
    g = m.grid
    assert (g.kind, g.ni, g.nj, g.scan) == ("mercator", 153, 119, 0)
    assert (g.north, g.west, g.south, g.east) == (36.24, 31.279, 33.531, 35.533)
    assert m.values.shape == (119, 153)
    t = m.values - 273.15
    assert -3 < t.min() < 5 and 15 < t.max() < 20  # the mountains before dawn, and the sea


@pytest.mark.parametrize("scan", [0x00, 0x40, 0x80, 0xC0, 0x20, 0x60])
def test_every_scanning_mode_reads_back_with_row_0_north_and_column_0_west(scan):
    values = np.arange(12, dtype=np.float64).reshape(3, 4) * 10 + 1000  # row 0 north
    data = fake.encode(fake.Spec(values, 11, scan=scan, decimal=1, north=35.0, south=34.0,
                                 west=32.0, east=33.0, kind=0, di=333, dj=500))
    m, = grib1.messages(data)
    assert np.allclose(m.values, values, atol=0.05)
    assert (m.grid.north, m.grid.south, m.grid.west, m.grid.east) == (35.0, 34.0, 32.0, 33.0)


def test_a_file_cut_short_or_of_another_kind_is_refused_with_words():
    data = fake.fixture("WRF_MSLP.grb")
    with pytest.raises(grib1.GribError, match="cut short"):
        grib1.messages(data[: len(data) - 100])
    with pytest.raises(grib1.GribError, match="no GRIB"):
        grib1.messages(b"<html>Not Found</html>")


# -- the grid -----------------------------------------------------------------------------------------


def test_the_mercator_rows_come_from_the_corners_and_agree_with_the_files_spacing():
    m, = grib1.messages(fake.fixture("WRF_T2m_f003.grb"))
    ax = dom_wrf.axes(m.grid)
    assert ax.lats[0] == pytest.approx(36.24) and ax.lats[-1] == pytest.approx(33.531)
    assert ax.lons[0] == pytest.approx(31.279) and ax.lons[-1] == pytest.approx(35.533)
    rows, cols = dom_wrf.spacing_m(m.grid)
    assert rows == pytest.approx(m.grid.dj, abs=2) and cols == pytest.approx(m.grid.di, abs=2)
    # Rows are further apart in latitude in the south: equal steps of the Mercator ordinate.
    gaps = -np.diff(ax.lats)
    assert gaps[0] < gaps[-1] and gaps[0] == pytest.approx(0.02258, abs=1e-4)
    # eccodes put the last row at 38.86 N; the domain really ends at the south coast's sea.
    assert ax.lats.min() < 34 < ax.lats.max() < 36.3
    # A point and its fractional row and column agree both ways.
    fy, fx = ax.fractional(np.array([35.1725]), np.array([33.3615]))
    i, j = int(round(fy[0])), int(round(fx[0]))
    assert abs(ax.lats[i] - 35.1725) < 0.012 and abs(ax.lons[j] - 33.3615) < 0.014


def test_dom_wrf_coast_sits_on_the_coast():
    """Before dawn the land is colder than the sea. With the coordinates worked out from the
    corners, the night temperature lines up with the twin's land mask better than with the grid
    moved by any amount, so the coast is where it belongs (eccodes' rows would be 2.6 degrees off)."""
    from PIL import Image

    m, = grib1.messages(fake.fixture("WRF_T2m_f003.grb"))
    t = m.values - 273.15
    ax = dom_wrf.axes(m.grid)
    land = np.asarray(Image.open(LAND).convert("L")) >= 128

    def land_at(dlat: float, dlon: float) -> np.ndarray:
        la, lo = np.meshgrid(ax.lats + dlat, ax.lons + dlon, indexing="ij")
        fy, fx = (CYPRUS.north - la) / 0.005, (lo - CYPRUS.west) / 0.005
        ok = (fy >= 0) & (fy <= land.shape[0] - 1) & (fx >= 0) & (fx <= land.shape[1] - 1)
        out = np.full(la.shape, np.nan)
        out[ok] = land[np.rint(fy[ok]).astype(int), np.rint(fx[ok]).astype(int)]
        return out

    def fit(dlat: float, dlon: float) -> float:
        lm = land_at(dlat, dlon)
        ok = ~np.isnan(lm)
        return float(np.corrcoef(t[ok], lm[ok])[0, 1])

    here = fit(0, 0)
    assert here < -0.85  # land markedly colder
    for dlat, dlon in ((0.03, 0), (-0.03, 0), (0, 0.03), (0, -0.03), (0.1, 0.1), (-0.1, -0.1)):
        assert fit(dlat, dlon) > here, (dlat, dlon)
    lm = land_at(0, 0)
    assert np.nanmean(t[lm == 1]) < np.nanmean(t[lm == 0]) - 5


def test_the_lattice_ends_cleanly_where_the_model_does():
    run = dom_wrf.decode(fake.run_files())
    c = dom_wrf.cube(run, fake_ds(), INIT + 6 * H)
    assert c.domain is CYPRUS_FINE and c.fields["temp2m"].shape == (4, 126, 186)
    cov = c.coverage["temp2m"][1]
    north = CYPRUS_FINE.lats > run.axes.lats[0] + 1e-6  # the box reaches 36.30 N, the model 36.24
    assert north.sum() == 3
    assert (cov[north] == 0).all() and np.isnan(c.fields["temp2m"][1][north]).all()
    assert (cov[~north] == 255).all(), "everywhere else inside the model's box is covered"
    # A lattice point inside is the model's own grid drawn bilinearly there.
    i, j = 60, 90
    want = dom_wrf.at_point(run.fields["t2m"], run.axes, CYPRUS_FINE.lats[i], CYPRUS_FINE.lons[j])
    assert c.fields["temp2m"][:, i, j] == pytest.approx(want, abs=1e-4)


# -- one run --------------------------------------------------------------------------------------------


def fake_ds():
    from chatbot.fields.datasets import BY_ID

    return BY_ID["dom_wrf"]


def test_rain_over_a_step_is_the_difference_of_two_accumulations():
    files = fake.run_files()
    base = dom_wrf.decode(files)
    nj, ni = base.fields["t2m"].shape[1:]
    # Grid scale and convective rain since the run began: 0, 3, 3 (and 2 more), then 4.9 (a hair
    # less than before: packing noise, which counts as no rain).
    gsp = [0.0, 3.0, 3.0, 4.9]
    con = [0.0, 0.0, 2.0, 0.0]
    blobs = []
    for k, (g, c) in enumerate(zip(gsp, con)):
        for param, v in ((102, g), (113, c)):
            blobs.append(fake.encode(fake.Spec(np.full((nj, ni), v), param, table=201, level_type=1,
                                               level=0, unit=10 if k else 1, p1=0, p2=k, time_range=4,
                                               south=33.554, east=35.477, di=9330, dj=9330, decimal=3)))
    files["WRF_Precipitation.grb"] = b"".join(blobs)
    run = dom_wrf.decode(files)
    total = run.rain_total()[:, 5, 5]
    assert total == pytest.approx([0, 3, 5, 4.9], abs=0.01)
    step = run.rain_step()[:, 5, 5]
    assert np.isnan(step[0]) and step[1:] == pytest.approx([3, 2, 0], abs=0.01)
    assert run.rain_rate()[1:, 5, 5] == pytest.approx([1, 2 / 3, 0], abs=0.01)  # mm an hour


def test_the_first_frames_unsettled_pressure_is_left_out():
    run = dom_wrf.decode(fake.run_files())
    p = run.fields["mslp"]
    assert np.isnan(p[0]).all() and np.isfinite(p[1:]).all()
    assert 1010 < np.nanmin(p) and np.nanmax(p) < 1025
    assert any("first frame" in n for n in run.notes)
    # Wind, temperature and rain keep their first frame.
    assert np.isfinite(run.fields["t2m"][0]).all() and np.isfinite(run.fields["u10"][0]).all()


@pytest.mark.parametrize("change, says", [
    (lambda f: f.update({"WRF_T2m.grb": f["WRF_T2m.grb"][:-500]}), "cut short"),
    (lambda f: f.pop("WRF_W10m.grb"), "missing"),
    # Cut between two messages: whole messages, but fewer steps than its siblings.
    (lambda f: f.update({"WRF_MSLP.grb": f["WRF_MSLP.grb"][: len(f["WRF_MSLP.grb"]) // 2]}), "being written"),
])
def test_files_that_dont_make_a_whole_run_are_refused(change, says):
    files = fake.run_files()
    change(files)
    with pytest.raises(dom_wrf.RunIncomplete, match=says):
        dom_wrf.decode(files)


def test_files_of_two_runs_are_refused():
    files = fake.run_files()
    msgs = grib1.messages(files["WRF_MSLP.grb"])
    files["WRF_MSLP.grb"] = b"".join(fake.encode(fake.Spec(
        m.values, 2, level_type=102, level=0, reference=datetime(2026, 12, 6, tzinfo=timezone.utc),
        unit=m.time_unit, p1=m.p1, south=33.554, east=35.477, di=9330, dj=9330, decimal=-1))
        for m in msgs)
    with pytest.raises(dom_wrf.RunIncomplete, match="different runs"):
        dom_wrf.decode(files)


# -- fetching ---------------------------------------------------------------------------------------------


def test_a_run_is_fetched_once_and_then_asked_for_conditionally_once_an_hour(fields, server, clock):
    r = fields.refresh("dom_wrf")
    assert r["status"] == "fetched" and r["run"] == "2026120500" and r["requests"] == 4
    assert [n for n, _ in server.asked] == list(dom_wrf.FILES)
    assert all(h == {} for _, h in server.asked), "nothing kept yet: plain requests"
    server.asked.clear()
    clock.t += 20 * 60
    assert fields.refresh("dom_wrf")["status"] == "waiting" and server.asked == []
    clock.t += 45 * 60
    r = fields.refresh("dom_wrf")
    assert r["status"] == "current" and r["bytes"] == 0 and len(server.asked) == 4
    for name, h in server.asked:
        assert h["If-None-Match"] == server.etag(name) and h["If-Modified-Since"] == fake.LAST_MODIFIED
    # Another process (the collector) sharing the cache keeps to the same hour.
    server.asked.clear()
    other = Fields(Settings(), base=fields.base, background=False, now=clock, dom_fetch=server)
    assert other.refresh("dom_wrf")["status"] == "waiting" and server.asked == []
    state = cache.read_state("dom_wrf", fields.base)
    assert {s["file"] for s in state["seen"]} == set(dom_wrf.FILES)
    assert all(s["last_modified"] == fake.LAST_MODIFIED for s in state["seen"])


def test_the_catalogue_lists_it_on_its_own_lattice_with_its_run(fields):
    fields.refresh("dom_wrf")
    cat = fields.catalog(trigger=False)
    assert list(cat["domains"]) == ["cyprus", "cyprus_2km"]
    assert cat["domains"]["cyprus_2km"]["nx"] == 186 and cat["domains"]["cyprus_2km"]["ny"] == 126
    m = next(x for x in cat["models"] if x["id"] == "dom_wrf")
    assert m["short"] == "Cyprus Met WRF 2.5 km" and m["lattice"] == "cyprus_2km"
    assert m["kind"] == "atmosphere" and m["source"] == "model_dom_wrf"
    # Its wind is the value at each frame, not the hour's mean the legend says for the others.
    assert m["field_notes"] == {"wind10m": "The wind at the moment of each frame, 10 m above the ground."}
    assert next(x for x in cat["models"] if x["id"] == "ecmwf_ifs")["field_notes"] is None
    assert m["status"] == "live" and m["note"].startswith("Cyprus Met WRF 2.5 km, run of 00:00 UTC 2026-12-05")
    run = m["run"]
    assert run["init"] == "2026-12-05T00:00Z" and run["fetched"] and run["source"] == "dom"
    assert run["steps"] == [{"from": "2026-12-05T00:00Z", "every_h": 3}]
    assert run["available"] == "2026-12-05T06:09Z"
    assert set(run["variables"]) == {"wind10m", "temp2m", "precip", "precip_accum", "mslp"}
    temp = next(v for v in cat["variables"] if v["id"] == "temp2m")
    assert "dom_wrf" in temp["models"] and temp["models"][0] == "ecmwf_ifs", "ECMWF stays the default"


def test_strips_come_sharp_on_its_lattice_and_on_the_islands_for_anyone_else(fields):
    from PIL import Image
    import io

    fields.refresh("dom_wrf")
    fine, model, run = fields.strip("cyprus_2km", "wind10m", "2026-12-05", "dom_wrf")
    assert (model, run) == ("dom_wrf", "2026120500")
    assert Image.open(io.BytesIO(fine)).size == (186, 4 * 126)
    coarse, _, _ = fields.strip("cyprus", "wind10m", "2026-12-05", "dom_wrf")
    assert Image.open(io.BytesIO(coarse)).size == (75, 4 * 51)
    # The island's lattice is the fine one drawn at its points: every 0.05 degree point there is
    # (inside the model's box) between the same four 2 km points.
    a = fields._array("dom_wrf", run, "temp2m")
    b = fields._array_on("dom_wrf", run, "temp2m", CYPRUS)
    assert b.shape == (4, 51, 75)
    assert b[1, 10, 10] == pytest.approx(resample(a, CYPRUS_FINE, CYPRUS)[1, 10, 10])
    assert b[1, 10, 10] == pytest.approx(a[1, 25, 25], abs=1e-4)  # 35.8 N, 32.0 E on both


def test_the_probe_reads_it_and_names_it(fields, clock):
    fields.refresh("dom_wrf")
    p = fields.point(34.9364, 32.8633, at=INIT + 4 * H, model="dom_wrf")  # Olympos
    got = {v["var"]: v for v in p["values"]}
    assert set(got) == {"wind10m", "temp2m", "precip", "precip_accum", "mslp"}
    t = got["temp2m"]
    assert t["model_label"] == "Cyprus Met WRF 2.5 km" and t["run"] == "2026-12-05T00:00Z"
    assert t["frames"] == ["2026-12-05T03:00Z", "2026-12-05T06:00Z"]
    assert "adjusted_for_height" not in t or t["adjusted_for_height"] is False
    assert -5 < t["value"] < 8  # the top of the island before dawn
    assert {u["var"] for u in p["unknown"]} >= {"gust10m", "cloud", "cape"}
    assert all("Cyprus Met WRF" in u["reason"] for u in p["unknown"] if u["var"] == "cloud")
    s = dom_wrf.series_at(fields, 34.9364, 32.8633)
    assert s["times"][0] == "2026-12-05T00:00Z" and len(s["temp_c"]) == 4
    assert s["mslp_hpa"][0] is None and s["mslp_hpa"][1] is not None
    assert s["temp_c"][1] == pytest.approx(fields.point(34.9364, 32.8633, at=INIT + 3 * H,
                                                         model="dom_wrf")["values"][1]["value"], abs=0.02)


def test_isobars_come_from_its_own_pressure_and_not_at_the_unsettled_first_frame(fields):
    fields.refresh("dom_wrf")
    lines = lines_of(fields)
    first = json.loads(lines.frame("cyprus", "mslp", "20261205T0000Z", model="dom_wrf")[0])
    assert first["features"] == [] and first["min"] is None and "no pressure" in first["note"]
    later = json.loads(lines.frame("cyprus", "mslp", "20261205T0600Z", model="dom_wrf")[0])
    assert later["model"] == "dom_wrf" and later["domain"] == "cyprus_2km"
    assert any(f["properties"]["kind"] == "isobar" for f in later["features"])
    assert 1010 < later["min"] < later["max"] < 1025
    index = json.loads(lines.index("cyprus", "mslp", model="dom_wrf")[0])
    assert index["frames"][0]["min"] is None and index["frames"][1]["min"] is not None


def test_when_the_server_is_down_the_last_good_run_stays_with_its_age(fields, server, clock):
    assert fields.refresh("dom_wrf")["status"] == "fetched"
    server.fail = 503
    clock.t += 2 * H
    r = fields.refresh("dom_wrf")
    assert r["status"] == "failed" or r["status"] == "incomplete"
    m = fields.model_status(fields.by_id["dom_wrf"], trigger=False)
    assert m["status"] == "live" and m["run"]["init"] == "2026-12-05T00:00Z"
    assert "8 hours old" in m["note"] and "503" in m["note"]
    clock.t = INIT + 31 * H  # a day after it was written with no new run, where two a day are due
    m = fields.model_status(fields.by_id["dom_wrf"], trigger=False)
    assert m["status"] == "stale" and "no newer run" in m["note"]
    # It is never replaced by another model: the probe asked for it says what it lacks.
    p = fields.point(35.17, 33.36, at=INIT + 60 * H, model="dom_wrf")
    assert p["values"] == [] and all("Cyprus Met WRF" in u["reason"] for u in p["unknown"])


def test_a_run_that_never_arrives_says_so(fields, server):
    server.fail = 404
    r = fields.refresh("dom_wrf")
    assert r["status"] in ("failed", "incomplete")
    m = fields.model_status(fields.by_id["dom_wrf"], trigger=False)
    assert m["status"] == "unavailable" and "404" in m["note"] and m["run"] is None


def test_a_file_that_changes_mid_fetch_is_not_taken_and_the_next_hour_tries_again(fields, server, clock):
    assert fields.refresh("dom_wrf")["status"] == "fetched"
    kept = cache.runs("dom_wrf", fields.base)
    # The Department starts writing the next run: the temperature is cut short as it is read.
    server.etag_salt = "b"
    server.cut = "WRF_T2m.grb"
    clock.t += 2 * H
    r = fields.refresh("dom_wrf")
    assert r["status"] == "incomplete" and ("cut short" in r["error"] or "being written" in r["error"])
    assert cache.runs("dom_wrf", fields.base) == kept
    # The next hour it is whole again.
    server.cut = None
    clock.t += H
    assert fields.refresh("dom_wrf")["status"] in ("current", "fetched")


def test_files_of_two_runs_wait_for_the_rest(fields, server, clock):
    newer = fake.run_files()
    msgs = grib1.messages(newer["WRF_T2m.grb"])
    newer["WRF_T2m.grb"] = b"".join(fake.encode(fake.Spec(
        m.values, 11, reference=datetime(2026, 12, 6, tzinfo=timezone.utc), unit=m.time_unit,
        p1=m.p1, south=33.554, east=35.477, di=9330, dj=9330)) for m in msgs)
    server.files = newer
    r = fields.refresh("dom_wrf")
    assert r["status"] == "incomplete" and "different runs" in r["error"]
    assert cache.runs("dom_wrf", fields.base) == []


# -- the twin's memory ----------------------------------------------------------------------------------


def test_the_run_is_kept_at_every_station_and_airfield(fields):
    fields.refresh("dom_wrf")
    rows = dom_wrf.kept_points("dom_wrf", "2026120500", fields.base)
    points = dom_wrf.points()
    assert len(points) == 56 and {"airport-LCRA", "airport-LCEN", "met-LCLK", "met-TROODOS"} <= {p["id"] for p in points}
    assert len(rows) == len(points) * 4  # the fixture's four steps; a whole run is 41, about 2,300 rows
    troodos = [r for r in rows if r["point"] == "met-TROODOS"]
    assert [r["lead_h"] for r in troodos] == [0, 3, 6, 9]
    assert troodos[0]["mslp_hpa"] is None and troodos[0]["rain_mm"] is None
    assert troodos[0]["rain_total_mm"] == 0 and troodos[1]["temp_c"] < 8


def test_the_collector_archives_each_run_once(tmp_path, monkeypatch):
    from collector import db, scheduler
    from collector.config import Config
    from collector.http import Client
    from conftest import FakeApi

    api = FakeApi()
    for name in fake.FILES:
        api.on(name, lambda h, n=name: fake.fixture(n))
    cfg = Config(db_path=tmp_path / "t.duckdb", log_file=None, camera_csv=tmp_path / "c.csv",
                 request_delay_s=0.0, max_retries=0)
    client = Client(cfg, fetch=api.fetch, fetch_file=api.fetch_file, sleep=lambda s: None)
    at = datetime.fromtimestamp(NOW, tz=timezone.utc)
    ran = scheduler.run_pass(cfg, client=client, now_fn=lambda: at, only=["dom_wrf"], force=True)
    assert [s.status for s in ran] == ["ok"], ran
    assert "run 2026120500 read" in ran[0].message
    with db.session(cfg.db_path, read_only=True) as con:
        assert con.execute("SELECT count(*), count(DISTINCT point) FROM wrf_points").fetchone() == (224, 56)
        assert con.execute("SELECT source, frames FROM forecast_runs WHERE dataset = 'dom_wrf'").fetchall() == [("dom", 4)]
        t = con.execute("SELECT temp_c FROM wrf_points WHERE point = 'met-LEFKOSIA' AND lead_h = 3").fetchone()[0]
        assert 2 < t < 15
    # An hour later nothing has changed: four "not modified" answers, nothing archived twice.
    api.calls.clear()
    later = datetime.fromtimestamp(NOW + H, tz=timezone.utc)
    ran = scheduler.run_pass(cfg, client=client, now_fn=lambda: later, only=["dom_wrf"], force=True)
    assert [s.status for s in ran] == ["ok"] and "no new run" in ran[0].message
    with db.session(cfg.db_path, read_only=True) as con:
        assert con.execute("SELECT count(*) FROM wrf_points").fetchone()[0] == 224


# -- the chat ---------------------------------------------------------------------------------------------


def test_forecast_map_shows_the_departments_model(fields):
    from chatbot.store import SessionStore
    from chatbot.tools import ToolContext, run_tool

    fields.refresh("dom_wrf")
    events: list = []
    clock = SimpleNamespace(now=lambda: datetime.fromtimestamp(NOW, tz=timezone.utc))
    ctx = ToolContext(Settings(), clock, None, None, SessionStore(), events.append, "c1", fields=fields)
    res, err = run_tool(ctx, "forecast_map", {"field": "temperature", "model": "wrf", "place": "Troodos",
                                              "at": "2026-12-05T11:00"})
    assert not err, res
    assert res["model"]["name"].startswith("Cyprus Met WRF 2.5 km")
    assert any("not adjusted for the height" in n for n in res.get("notes", [])), res.get("notes")
    meta = ctx.store.layers[res["layer_ref"]]["meta"]
    assert "model_dom_wrf" in meta["sources"] and "open_meteo_bucket" not in meta["sources"]
    forecast = meta["forecast"]
    assert forecast["model"] == "dom_wrf" and forecast["model_label"] == "Cyprus Met WRF 2.5 km"
    assert forecast["link"].startswith("wx-temperature.air~dom_wrf")


def test_the_collector_never_retries_the_departments_server(tmp_path):
    import urllib.error
    from email.message import Message

    from collector import scheduler
    from collector.config import Config
    from collector.http import Client
    from conftest import FakeApi

    api = FakeApi()
    for name in fake.FILES:
        api.on(name, lambda h, n=name: urllib.error.HTTPError(n, 503, "Service Unavailable", Message(), None))
    cfg = Config(db_path=tmp_path / "t.duckdb", log_file=None, camera_csv=tmp_path / "c.csv",
                 request_delay_s=0.0, max_retries=2)
    client = Client(cfg, fetch=api.fetch, fetch_file=api.fetch_file, sleep=lambda s: None)
    at = datetime.fromtimestamp(NOW, tz=timezone.utc)
    ran = scheduler.run_pass(cfg, client=client, now_fn=lambda: at, only=["dom_wrf"], force=True)
    assert [e for e, _ in api.calls] == ["WRF_MSLP.grb"], "one ask, no retry, and the rest wait for the hour"
    assert "503" in ran[0].message
