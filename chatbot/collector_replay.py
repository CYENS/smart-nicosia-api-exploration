"""Replay one recorded public GET for an administrator's inspection."""

from __future__ import annotations

import json
import math
import threading
import time
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from collector.jobs import JOBS
from collector.parse import count_json_entries, count_nap_entries
from collector.request_details import NAP_ENDPOINT, public_url
from smart_nicosia_api import IncoresoftError, raise_for_incoresoft_error

_ENDPOINTS = {endpoint for job in JOBS.values() for endpoint in job.calls}
_COOLDOWN_S = 5
_TIMEOUT_S = 45
_PREVIEW_BYTES = 12_000
_RESPONSE_BYTES = 4 * 1024 * 1024


class ReplayBusy(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class CollectorReplay:
    def __init__(self):
        self._lock = threading.Lock()
        self._started = time.monotonic() - _COOLDOWN_S

    def run(self, endpoint: str, request: dict) -> dict:
        if endpoint not in _ENDPOINTS or public_url(endpoint, request["url"]) is None:
            raise ValueError("this endpoint is unavailable for replay")
        if not self._lock.acquire(blocking=False):
            raise ReplayBusy(_COOLDOWN_S)
        try:
            now = time.monotonic()
            retry_after = math.ceil(self._started + _COOLDOWN_S - now)
            if retry_after > 0:
                raise ReplayBusy(retry_after)
            self._started = now
            return fetch_response(endpoint, request)
        finally:
            self._lock.release()


def _json_preview(payload: object) -> tuple[str, bool]:
    """Indent before clipping so a long JSON response still has a readable preview."""
    preview = bytearray()
    encoder = json.JSONEncoder(indent=2, ensure_ascii=False)
    for part in encoder.iterencode(payload):
        remaining = _PREVIEW_BYTES + 1 - len(preview)
        preview.extend(part.encode("utf-8", errors="backslashreplace")[:remaining])
        if len(preview) > _PREVIEW_BYTES:
            break
    return preview[:_PREVIEW_BYTES].decode("utf-8", errors="ignore"), len(preview) > _PREVIEW_BYTES


def fetch_response(endpoint: str, request: dict) -> dict:
    """Fetch with standard certificate verification and a bounded response preview."""
    start = time.monotonic()
    req = Request(request["url"], headers={"Accept": request["accept"]}, method="GET")
    timeout = min(_TIMEOUT_S, request["timeout_s"])
    try:
        response = build_opener(NoRedirects()).open(req, timeout=timeout)
    except HTTPError as e:
        response = e
    with response:
        body = bytearray()
        while len(body) <= _RESPONSE_BYTES:
            if time.monotonic() - start >= timeout:
                raise TimeoutError
            chunk = response.read1(min(64 * 1024, _RESPONSE_BYTES + 1 - len(body)))
            if not chunk:
                break
            body.extend(chunk)
        status = response.code
        content_type = response.headers.get_content_type()
    preview = body[:_PREVIEW_BYTES].decode("utf-8", errors="replace")
    preview_truncated = len(body) > _PREVIEW_BYTES
    preview_format = "text"
    entries = None
    success = 200 <= status < 300
    if len(body) <= _RESPONSE_BYTES:
        if endpoint == NAP_ENDPOINT and success:
            entries = count_nap_entries(body.decode("utf-8", errors="replace"))
        if request["accept"] == "application/json" or content_type.endswith(("/json", "+json")):
            try:
                payload = json.loads(body)
                preview, preview_truncated = _json_preview(payload)
            except (ValueError, RecursionError):
                pass
            else:
                preview_format = "json"
                if success and endpoint != NAP_ENDPOINT:
                    try:
                        entries = count_json_entries(endpoint, raise_for_incoresoft_error(payload))
                    except IncoresoftError:
                        pass
    return {
        "status": status,
        "duration_ms": round((time.monotonic() - start) * 1000),
        "content_type": content_type,
        "entries": entries,
        "preview": preview,
        "preview_format": preview_format,
        "preview_truncated": preview_truncated,
    }
