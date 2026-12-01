"""Rate limiting, concurrency guard, and proxy-aware client IP resolution."""

from __future__ import annotations

import os
import threading
import time
from collections import deque
from collections.abc import Mapping


def trust_proxy() -> bool:
    """Whether CF-Connecting-IP / X-Real-IP / X-Forwarded-For headers from a reverse proxy are trusted."""
    val = (os.environ.get("CHATBOT_TRUST_PROXY") or "").strip().lower()
    return val in ("1", "true", "yes", "on")


def _header_value(headers: Mapping, name: str) -> str:
    target = name.lower()
    for k, v in headers.items():
        key = k.decode("latin-1") if isinstance(k, (bytes, bytearray)) else str(k)
        if key.lower() == target:
            return v.decode("latin-1") if isinstance(v, (bytes, bytearray)) else str(v)
    return ""


def client_ip_from_headers(headers: Mapping | None, peer_host: str | None) -> str:
    """Resolve client IP from request headers when CHATBOT_TRUST_PROXY is enabled."""
    if headers is not None and trust_proxy():
        cf_ip = _header_value(headers, "cf-connecting-ip").strip()
        if cf_ip:
            return cf_ip
        real_ip = _header_value(headers, "x-real-ip").strip()
        if real_ip:
            return real_ip
        forwarded = _header_value(headers, "x-forwarded-for").strip()
        if forwarded:
            first = forwarded.split(",", 1)[0].strip()
            if first:
                return first
    return peer_host or "local"


def client_ip(request: object) -> str:
    """Resolve client IP safely from a FastAPI Request or minimal test stub."""
    headers = getattr(request, "headers", None)
    client = getattr(request, "client", None)
    peer_host = getattr(client, "host", None) if client is not None else None
    return client_ip_from_headers(headers, peer_host)


class SlidingWindowLimiter:
    """Thread-safe per-key sliding-window rate limiter with bounded key storage."""

    def __init__(self, *, max_keys: int = 10_000) -> None:
        self._max_keys = max(1, max_keys)
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}

    def _prune_key(self, key: str, cutoff: float) -> deque[float] | None:
        q = self._hits.get(key)
        if q is None:
            return None
        while q and q[0] <= cutoff:
            q.popleft()
        if not q:
            self._hits.pop(key, None)
            return None
        return q

    def _evict_if_full(self, cutoff: float) -> None:
        if len(self._hits) < self._max_keys:
            return
        stale = [k for k, q in self._hits.items() if not q or q[-1] <= cutoff]
        for k in stale:
            self._hits.pop(k, None)
        while len(self._hits) >= self._max_keys:
            oldest_key = min(self._hits, key=lambda k: self._hits[k][-1])
            self._hits.pop(oldest_key, None)

    def check(self, key: str, limit: int, window_s: float, *, now: float | None = None) -> tuple[bool, int]:
        """Return (allowed, retry_after_s) without recording a hit."""
        if limit <= 0 or window_s <= 0:
            return True, 0
        ts = time.monotonic() if now is None else now
        cutoff = ts - window_s
        with self._lock:
            q = self._prune_key(key, cutoff)
            if q is None or len(q) < limit:
                return True, 0
            retry_after = max(1, int(q[0] + window_s - ts) + 1)
            return False, retry_after

    def record(self, key: str, window_s: float, *, now: float | None = None) -> None:
        """Record one event for `key` within `window_s`."""
        if window_s <= 0:
            return
        ts = time.monotonic() if now is None else now
        cutoff = ts - window_s
        with self._lock:
            q = self._prune_key(key, cutoff)
            if q is None:
                self._evict_if_full(cutoff)
                q = deque()
                self._hits[key] = q
            q.append(ts)

    def clear(self, key: str) -> None:
        """Forget recorded hits for `key`."""
        with self._lock:
            self._hits.pop(key, None)

    def consume(self, key: str, limit: int, window_s: float, *, now: float | None = None) -> tuple[bool, int]:
        """Atomically check `limit` over `window_s` and record a hit if allowed."""
        if limit <= 0 or window_s <= 0:
            return True, 0
        ts = time.monotonic() if now is None else now
        cutoff = ts - window_s
        with self._lock:
            q = self._prune_key(key, cutoff)
            if q is not None and len(q) >= limit:
                retry_after = max(1, int(q[0] + window_s - ts) + 1)
                return False, retry_after
            if q is None:
                self._evict_if_full(cutoff)
                q = deque()
                self._hits[key] = q
            q.append(ts)
            return True, 0


def _int_env(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        return max(0, int(raw.strip()))
    except ValueError:
        return default


def _float_env(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        return max(0.0, float(raw.strip()))
    except ValueError:
        return default


class ChatLimiter:
    """Guards POST /api/chat with a global concurrency cap and per-client hourly limit."""

    def __init__(
        self,
        *,
        rate_limit: int | None = None,
        window_s: float | None = None,
        max_concurrent: int | None = None,
    ) -> None:
        self._rate_limit = rate_limit
        self._window_s = window_s
        self._max_concurrent = max_concurrent
        self._lock = threading.Lock()
        self._active = 0
        self._window = SlidingWindowLimiter()

    def _limits(self) -> tuple[int, float, int]:
        rate = self._rate_limit if self._rate_limit is not None else _int_env("CHATBOT_CHAT_RATE_LIMIT", 30)
        win = self._window_s if self._window_s is not None else _float_env("CHATBOT_CHAT_RATE_WINDOW_S", 3600.0)
        conc = self._max_concurrent if self._max_concurrent is not None else _int_env("CHATBOT_MAX_CONCURRENT_CHATS", 3)
        return rate, win, conc

    def acquire(self, key: str, *, now: float | None = None) -> tuple[bool, str | None, int]:
        """Try to reserve a chat slot and consume one rate-limit token."""
        rate, win, max_conc = self._limits()
        with self._lock:
            if max_conc > 0 and self._active >= max_conc:
                return False, "The assistant is busy with other questions right now. Try again in a moment.", 10
            allowed, retry_after = self._window.consume(key, rate, win, now=now)
            if not allowed:
                return False, "You have reached the hourly chat limit. Try again in a few minutes.", retry_after
            self._active += 1
            return True, None, 0

    def release(self) -> None:
        """Release an active chat slot."""
        with self._lock:
            if self._active > 0:
                self._active -= 1
