import json
import urllib.parse
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

import pytest

from collector.config import Config
from collector.http import Client

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures"
SAMPLES = ROOT / "sample_payloads"  # captured Jan 2026


def load(name: str):
    """A captured payload from tests/fixtures (captured 19 Oct 2026)."""
    path = FIXTURES / name
    if path.suffix == ".json":
        return json.loads(path.read_text(encoding="utf-8"))
    return path.read_text(encoding="utf-8")


def sample(name: str):
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


def utc(*args) -> datetime:
    return datetime(*args, tzinfo=timezone.utc)


def ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


class FakeApi:
    """Stands in for the network: routes request URLs to handlers that return payloads."""

    def __init__(self):
        self.handlers: dict[str, Callable[[dict], object]] = {}
        self.calls: list[tuple[str, dict]] = []

    def on(self, endpoint: str, handler):
        self.handlers[endpoint] = handler if callable(handler) else (lambda p, v=handler: v)
        return self

    def fetch(self, url: str, accept: str, timeout: float) -> str:
        parsed = urllib.parse.urlsplit(url)
        endpoint = parsed.path.rsplit("/", 1)[-1]
        params = dict(urllib.parse.parse_qsl(parsed.query))
        self.calls.append((endpoint, params))
        if endpoint not in self.handlers:
            raise AssertionError(f"unexpected request {endpoint} {params}")
        result = self.handlers[endpoint](params)
        if isinstance(result, Exception):
            raise result
        return result if isinstance(result, str) else json.dumps(result)

    def fetch_file(self, url: str, headers: dict, timeout: float):
        """A binary GET (the Department of Meteorology's forecast files): the handler gets the
        request's headers and returns bytes, or (status, headers, bytes)."""
        endpoint = urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1]
        self.calls.append((endpoint, {}))
        if endpoint not in self.handlers:
            raise AssertionError(f"unexpected request {endpoint}")
        result = self.handlers[endpoint](dict(headers))
        if isinstance(result, Exception):
            raise result
        if isinstance(result, tuple):
            return result
        return 200, {"content-length": str(len(result))}, result

    def count(self, endpoint: str) -> int:
        return sum(1 for e, _ in self.calls if e == endpoint)


@pytest.fixture
def cfg(tmp_path) -> Config:
    return Config(
        db_path=tmp_path / "test.duckdb",
        log_file=None,
        camera_csv=tmp_path / "camera_locations.csv",
        request_delay_s=0.0,
        max_retries=1,
    )


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


@pytest.fixture
def client(cfg, api) -> Client:
    return Client(cfg, fetch=api.fetch, fetch_file=api.fetch_file, sleep=lambda s: None)


@pytest.fixture(autouse=True)
def offline_forecast_fields(tmp_path, monkeypatch):
    """Every test keeps its own forecast grid cache, and the fields read an offline bucket
    (tests/fields_fake.py), never Open-Meteo's open data."""
    import dom_wrf_fake
    import fields_fake
    from chatbot.fields import cache, dom_wrf, service

    monkeypatch.setattr(cache, "ROOT", tmp_path / "forecast_grids")
    monkeypatch.setattr(service, "make_bucket", lambda user_agent, base=None: fields_fake.bucket())
    # The Department of Meteorology's WRF files (tests/dom_wrf_fake.py), never its server.
    monkeypatch.setattr(dom_wrf, "http_fetch", lambda user_agent, timeout=None: dom_wrf_fake.Server())


@pytest.fixture(autouse=True)
def offline_webcams(monkeypatch):
    """No test reads the terrain tiles for the webcams' heights in the background, and each
    test starts without another's Webcams bound."""
    from chatbot import webcams
    from chatbot.webcams import service

    monkeypatch.setattr(service, "BACKGROUND_HEIGHTS", False)
    webcams.use(None)
    yield
    webcams.use(None)


@pytest.fixture(autouse=True)
def isolated_traffic_register(tmp_path, monkeypatch):
    """Every test reads and writes its own counting-lines register, never the repo's."""
    from chatbot import traffic_lines
    monkeypatch.setattr(traffic_lines, "REGISTER", tmp_path / "traffic_lines.csv")
