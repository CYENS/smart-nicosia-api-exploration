"""Open-Meteo's open data bucket on AWS, read over HTTP ranges (CC BY 4.0, no account).

`omfiles`' async reader asks a file system object for byte ranges (`_cat_file`) and sizes
(`_size`). `HttpBucket` is that object, over the repo's own async HTTP client (httpx2) rather
than fsspec and aiohttp: the settings' user agent, at most `concurrency` requests in flight,
retries with back-off on timeouts, throttling and server errors, and a count of every request
and byte for the admin report and the budget (docs/forecast-fields.md). `MemoryBucket` serves
files from memory, for the tests and anything else that must stay offline.
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
import threading
from dataclasses import dataclass, field

log = logging.getLogger(__name__)
# A refresh makes thousands of range requests: keep httpx2's line per request out of the log.
if logging.getLogger("httpx2").level == logging.NOTSET:
    logging.getLogger("httpx2").setLevel(logging.WARNING)

BASE ="https://openmeteo.s3.amazonaws.com/"
CONCURRENCY = 32
RETRIES = 3
TIMEOUT_S = 30.0


class BucketError(Exception):
    """The bucket failed or doesn't have what was asked. The message is safe to show."""


@dataclass
class Stats:
    requests: int = 0
    bytes: int = 0
    retries: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def add(self, n: int) -> None:
        with self._lock:
            self.requests += 1
            self.bytes += n

    def retried(self) -> None:
        with self._lock:
            self.retries += 1

    def public(self) -> dict:
        return {"requests": self.requests, "bytes": self.bytes, "retries": self.retries}


class HttpBucket:
    """The bucket over HTTP. Use inside `async with`, one per refresh."""

    def __init__(self, user_agent: str, base: str = BASE, concurrency: int = CONCURRENCY,
                 retries: int = RETRIES, timeout_s: float = TIMEOUT_S):
        self.base = base if base.endswith("/") else base + "/"
        self.user_agent = user_agent
        self.concurrency = concurrency
        self.retries = retries
        self.timeout_s = timeout_s
        self.stats = Stats()
        self._sizes: dict[str, int] = {}
        self._client = None
        self._gate: asyncio.Semaphore | None = None

    async def __aenter__(self) -> HttpBucket:
        import httpx2 as httpx

        limits = httpx.Limits(max_connections=self.concurrency,
                              max_keepalive_connections=self.concurrency)
        self._client = httpx.AsyncClient(headers={"User-Agent": self.user_agent},
                                         timeout=self.timeout_s, limits=limits,
                                         follow_redirects=True)
        self._gate = asyncio.Semaphore(self.concurrency)
        return self

    async def __aexit__(self, *exc) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def url(self, key: str) -> str:
        return key if key.startswith("http") else self.base + key.lstrip("/")

    async def _request(self, method: str, key: str, headers: dict | None = None):
        import httpx2 as httpx

        assert self._client is not None and self._gate is not None, "use the bucket in async with"
        url = self.url(key)
        delay = 0.5
        for attempt in range(self.retries + 1):
            try:
                async with self._gate:
                    r = await self._client.request(method, url, headers=headers)
            except (httpx.TransportError, httpx.TimeoutException) as e:
                problem = f"unreachable: {type(e).__name__}"
            else:
                if r.status_code in (200, 206):
                    self.stats.add(len(r.content))
                    return r
                if r.status_code in (403, 404):
                    self.stats.add(0)
                    raise FileNotFoundError(key)
                problem = f"HTTP {r.status_code}"
                if r.status_code not in (408, 429, 500, 502, 503, 504):
                    self.stats.add(0)
                    raise BucketError(f"the open data bucket answered {problem} for {key}")
            if attempt == self.retries:
                raise BucketError(f"the open data bucket is {problem} ({key})")
            self.stats.retried()
            await asyncio.sleep(delay + random.uniform(0, delay / 2))
            delay *= 2
        raise BucketError(f"the open data bucket failed for {key}")  # not reached

    async def _cat_file(self, path: str, start: int | None = None, end: int | None = None,
                        **kw) -> bytes:
        headers = None
        if start is not None or end is not None:
            lo = start or 0
            if lo < 0 or (end is not None and end < 0):  # from the end of the file
                size = await self._size(path)
                lo = lo + size if lo < 0 else lo
                end = end + size if end is not None and end < 0 else end
            if end is not None and end <= lo:
                return b""
            headers = {"Range": f"bytes={lo}-{'' if end is None else end - 1}"}
        r = await self._request("GET", path, headers)
        return r.content

    async def _size(self, path: str, **kw) -> int:
        if path not in self._sizes:
            r = await self._request("HEAD", path)
            self._sizes[path] = int(r.headers["content-length"])
        return self._sizes[path]

    async def get_json(self, key: str) -> dict:
        body = await self._cat_file(key)
        try:
            return json.loads(body)
        except ValueError:
            raise BucketError(f"{key} in the open data bucket is not JSON") from None


class MemoryBucket:
    """The same interface, from a dict of key to bytes. `fail` makes every request fail, as a
    bucket that is down would; `requests` counts them."""

    def __init__(self, files: dict[str, bytes] | None = None):
        self.files: dict[str, bytes] = dict(files or {})
        self.fail = False
        self.stats = Stats()
        self.keys_read: list[str] = []

    async def __aenter__(self) -> MemoryBucket:
        return self

    async def __aexit__(self, *exc) -> None:
        return None

    def _check(self, key: str) -> bytes:
        if self.fail:
            raise BucketError("the open data bucket is unreachable (test)")
        self.keys_read.append(key)
        if key not in self.files:
            self.stats.add(0)
            raise FileNotFoundError(key)
        return self.files[key]

    async def _cat_file(self, path: str, start: int | None = None, end: int | None = None,
                        **kw) -> bytes:
        data = self._check(path)
        out = data[slice(start, end)]
        self.stats.add(len(out))
        return out

    async def _size(self, path: str, **kw) -> int:
        data = self._check(path)
        self.stats.add(0)
        return len(data)

    async def get_json(self, key: str) -> dict:
        return json.loads(await self._cat_file(key))
