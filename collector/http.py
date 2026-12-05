"""HTTP access for the collector, built on smart_nicosia_api (standard library only).

Adds what unattended polling needs: a minimum gap between requests, retries with backoff on
network errors and 5xx, a request counter for the daily budget, and detection of the Incoresoft
errors that come back as HTTP 200.
"""

from __future__ import annotations

import json
import logging
import socket
import ssl
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import smart_nicosia_api as sn
from smart_nicosia_api import IncoresoftError

from collector.config import Config
from collector.parse import count_json_entries
from collector.request_details import LOG_PARAMS, RequestDetails, public_url

log = logging.getLogger(__name__)

# fetch(url, accept, timeout) -> response body
Fetch = Callable[[str, str, float], str]
# fetch_file(url, headers, timeout) -> (status, headers in lower case, body): a GET of a binary
# file that may answer 304 Not Modified to a conditional request
FetchFile = Callable[[str, dict[str, str], float], tuple[int, dict[str, str], bytes]]


class ApiError(Exception):
    def __init__(self, endpoint: str, params: dict, message: str, kind: str = "http"):
        super().__init__(f"{endpoint}: {message}")
        self.endpoint = endpoint
        self.params = params
        self.message = message
        self.kind = kind


@dataclass
class RequestStats:
    requests: int = 0  # every HTTP attempt, including retries
    nokia_requests: int = 0
    errors: list[ApiError] = field(default_factory=list)


@dataclass
class ApiCall:
    endpoint: str
    params: dict[str, str]
    started: str
    duration_ms: int = 0
    outcomes: list[str] = field(default_factory=list)
    entries: int | None = None
    request: RequestDetails | None = None


class Client:
    def __init__(
        self,
        cfg: Config,
        *,
        fetch: Fetch | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        timeout_s: float | None = None,
        request_delay_s: float | None = None,
        fetch_file: FetchFile | None = None,
    ):
        self.cfg = cfg
        self.timeout_s = timeout_s if timeout_s is not None else cfg.timeout_s
        self.request_delay_s = (
            request_delay_s if request_delay_s is not None else cfg.request_delay_s
        )
        self._fetch = fetch or self._default_fetch
        self._fetch_file = fetch_file or self._default_fetch_file
        self._sleep = sleep
        self._clock = clock
        self._lock = threading.Lock()
        self._next_slot = 0.0
        self.stats = RequestStats()
        self._calls: list[ApiCall] | None = None

    @contextmanager
    def capture_calls(self) -> Iterator[list[ApiCall]]:
        """Collect calls for one run, including requests from its worker threads."""
        calls: list[ApiCall] = []
        self._calls = calls
        try:
            yield calls
        finally:
            self._calls = None

    @contextmanager
    def _capture_call(self, url: str, endpoint: str, params: dict,
                      accept: str) -> Iterator[ApiCall | None]:
        calls = self._calls
        if calls is None:
            yield None
            return
        safe_url = public_url(endpoint, url)
        args = {k: v for k, v in params.items() if k in LOG_PARAMS and k != "entityName"}
        if "entityName" in params and (safe_url or params.get("entityType") == "DEVICE"):
            args["entityName"] = params["entityName"]
        call = ApiCall(endpoint, sn.normalize_params(args),
                       datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                       request=RequestDetails(safe_url, accept, self.timeout_s,
                                              self.cfg.insecure, bool(self.cfg.cafile)))
        start = self._clock()
        with self._lock:
            calls.append(call)
        try:
            yield call
        finally:
            call.duration_ms = round((self._clock() - start) * 1000)

    def _default_fetch(self, url: str, accept: str, timeout: float) -> str:
        if url.startswith(self.cfg.base_url):
            return sn.fetch(url, accept, timeout, self.cfg.insecure, self.cfg.cafile)
        # Any other public service is told who is asking (Open-Meteo, the national feeds).
        context = (ssl._create_unverified_context() if self.cfg.insecure
                   else ssl.create_default_context(cafile=self.cfg.cafile))
        req = urllib.request.Request(url, method="GET", headers={
            "accept": accept, "user-agent": self.cfg.user_agent})
        with urllib.request.urlopen(req, timeout=timeout, context=context) as resp:
            return resp.read().decode("utf-8")

    def _default_fetch_file(self, url: str, headers: dict[str, str],
                            timeout: float) -> tuple[int, dict[str, str], bytes]:
        context = (ssl._create_unverified_context() if self.cfg.insecure
                   else ssl.create_default_context(cafile=self.cfg.cafile))
        req = urllib.request.Request(url, method="GET", headers={
            **headers, "accept": "*/*", "user-agent": self.cfg.user_agent})
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=context) as resp:
                return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
        except urllib.error.HTTPError as e:
            if e.code == 304:  # not modified: what the conditional request hoped for
                return 304, {k.lower(): v for k, v in e.headers.items()}, b""
            raise

    def _wait_turn(self) -> None:
        """Space request starts at least request_delay_s apart, across threads."""
        with self._lock:
            now = self._clock()
            start = max(now, self._next_slot)
            self._next_slot = start + self.request_delay_s
        if start > now:
            self._sleep(start - now)

    def _get(self, url: str, endpoint: str, params: dict, accept: str, nokia: bool,
             call: ApiCall | None, do: Callable[[], Any] | None = None,
             max_retries: int | None = None) -> Any:
        retries = self.cfg.max_retries if max_retries is None else max_retries
        attempt = 0
        while True:
            self._wait_turn()
            with self._lock:
                self.stats.requests += 1
                if nokia:
                    self.stats.nokia_requests += 1
            try:
                body = do() if do is not None else self._fetch(url, accept, self.timeout_s)
            except urllib.error.HTTPError as e:
                retryable = e.code >= 500 or e.code == 429
                message = f"HTTP {e.code} {e.reason}" + _said(e)
                outcome = f"HTTP {e.code}"
            except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionError) as e:
                retryable = True
                message = f"{type(e).__name__}: {getattr(e, 'reason', e)}"
                outcome = "Network error"
            except Exception:
                if call is not None:
                    call.outcomes.append("Request error")
                raise
            else:
                if call is not None:
                    call.outcomes.append("OK")
                return body
            if call is not None:
                call.outcomes.append(outcome)
            if not retryable or attempt >= retries:
                raise ApiError(endpoint, params, message)
            attempt += 1
            backoff = 2.0 * 2 ** (attempt - 1)
            log.warning("%s failed (%s); retry %d in %.0fs", endpoint, message, attempt, backoff)
            self._sleep(backoff)

    def get_json(self, endpoint: str, **params: Any) -> Any:
        """GET a Smart Nicosia endpoint and return parsed JSON. Raises ApiError."""
        url = sn.build_url(f"{self.cfg.base_url}/{endpoint}", sn.normalize_params(params))
        with self._capture_call(url, endpoint, params, "application/json") as call:
            body = self._get(url, endpoint, params, "application/json", True, call)
            try:
                data = json.loads(body)
            except ValueError as e:
                if call is not None:
                    call.outcomes[-1] = "Invalid JSON"
                raise ApiError(endpoint, params, f"invalid JSON: {e}", kind="parse") from e
            try:
                sn.raise_for_incoresoft_error(data)
            except IncoresoftError as e:
                if call is not None:
                    call.outcomes[-1] = "API error"
                raise ApiError(endpoint, params, str(e), kind="incoresoft") from e
            if call is not None:
                call.entries = count_json_entries(endpoint, data)
            return data

    def get_text(self, url: str, name: str, accept: str = "application/xml", *,
                 count_entries: Callable[[str], int | None] | None = None) -> str:
        """GET a non-Nicosia URL (the national traffic feed). Raises ApiError."""
        with self._capture_call(url, name, {}, accept) as call:
            body = self._get(url, name, {}, accept, False, call)
            if call is not None and count_entries is not None:
                call.entries = count_entries(body)
                if call.entries is None:
                    call.outcomes[-1] = "Invalid XML"
            return body

    def get_file(self, url: str, name: str,
                 headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
        """GET a binary file from a public service that isn't the city's (the Department of
        Meteorology's forecast files), conditionally when `headers` say so: a 304 comes back as
        it is, with no body. Never retried: a service asked at most once an hour per file waits
        for the next hour rather than asking again. Raises ApiError."""
        with self._capture_call(url, name, {}, "*/*") as call:
            status, got, body = self._get(
                url, name, {}, "*/*", False, call,
                do=lambda: self._fetch_file(url, dict(headers or {}), self.timeout_s), max_retries=0)
            if call is not None and status == 304:
                call.outcomes[-1] = "Not modified"
            return status, got, body

    def get_public_json(self, url: str, name: str, **params: Any) -> Any:
        """GET a public JSON API that isn't the city's (Open-Meteo), with query parameters.
        Raises ApiError, with the service's own reason when it gives one."""
        full = sn.build_url(url, sn.normalize_params(params))
        with self._capture_call(full, name, params, "application/json") as call:
            body = self._get(full, name, params, "application/json", False, call)
            try:
                data = json.loads(body)
            except ValueError as e:
                if call is not None:
                    call.outcomes[-1] = "Invalid JSON"
                raise ApiError(name, params,
                               f"invalid JSON: {e}; body starts {body[:120]!r}") from None
            if isinstance(data, dict) and data.get("error"):
                if call is not None:
                    call.outcomes[-1] = "API error"
                raise ApiError(name, params, str(data.get("reason") or "the service refused"))
            return data

    # -- endpoint helpers ----------------------------------------------------------------------

    def latest_telemetry(self, device: str, keys: tuple[str, ...] | None = None) -> list[dict]:
        return self.get_json(
            "getLatestTelemetry",
            entityType="DEVICE",
            entityName=device,
            keys=",".join(keys) if keys else None,
        )

    def latest_attributes(self, device: str) -> list[dict]:
        return self.get_json("getLatestAttribute", entityType="DEVICE", entityName=device)

    def telemetry_range(
        self, entity_type: str, entity_name: str, keys: tuple[str, ...], start_ms: int, end_ms: int
    ) -> list[dict]:
        return self.get_json(
            "getTelemetryRange",
            entityType=entity_type,
            entityName=entity_name,
            keys=",".join(keys),
            startTs=start_ms,
            endTs=end_ms,
        )

    def range_pages(
        self,
        entity_type: str,
        entity_name: str,
        keys: tuple[str, ...],
        start_ms: int,
        end_ms: int,
        *,
        max_pages: int | None = None,
        stop: Callable[[], bool] | None = None,
    ) -> Iterator[list[dict]]:
        """Page getTelemetryRange backwards from end_ms to start_ms (newest records first)."""
        yield from page_backwards(
            lambda s, e: self.telemetry_range(entity_type, entity_name, keys, s, e),
            start_ms,
            end_ms,
            cap=self.cfg.range_cap,
            max_pages=max_pages,
            stop=stop,
        )


def _said(e: urllib.error.HTTPError) -> str:
    """What a refusal's body says, briefly (Open-Meteo explains a 400 or 429 in JSON)."""
    try:
        body = e.read(400).decode("utf-8", "replace")
    except Exception:  # noqa: BLE001 - the status line is enough
        return ""
    try:
        reason = json.loads(body).get("reason")
    except (ValueError, AttributeError):
        reason = None
    text = (reason or body).strip().splitlines()[0][:200] if (reason or body).strip() else ""
    return f": {text}" if text else ""


def page_backwards(
    fetch_page: Callable[[int, int], list[dict]],
    start_ms: int,
    end_ms: int,
    *,
    cap: int = 1000,
    max_pages: int | None = None,
    stop: Callable[[], bool] | None = None,
) -> Iterator[list[dict]]:
    """Yield pages of a newest-first, capped range query until the range is exhausted.

    The API returns at most `cap` records, shared across keys, newest first, and both startTs and
    endTs are inclusive. The next page ends at the oldest timestamp seen (not oldest - 1): a full
    page can cut a timestamp's records in half, and asking for that timestamp again (duplicates are
    dropped on insert) keeps the rest. If a whole page has one timestamp we step past it.
    """
    end = end_ms
    pages = 0
    while end >= start_ms:
        if stop is not None and stop():
            return
        records = fetch_page(start_ms, end)
        pages += 1
        yield records
        if len(records) < cap:
            return
        stamps = [int(r["timestamp"]) for r in records]
        oldest = min(stamps)
        end = oldest if max(stamps) > oldest and oldest < end else oldest - 1
        if max_pages is not None and pages >= max_pages:
            return
