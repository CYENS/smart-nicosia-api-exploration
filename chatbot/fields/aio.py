"""One event loop for every bucket read in the process, on its own thread.

`omfiles`' async reader drives the bucket's coroutines from Rust, and it ties them to an event
loop; two `asyncio.run` loops on two threads at once (the collector's job and a request's
background fetch) made it fail with "bound to a different event loop". So every read runs here,
on one loop that lives as long as the process, whoever asks.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Coroutine
from typing import Any, TypeVar

T = TypeVar("T")

_lock = threading.Lock()
_loop: asyncio.AbstractEventLoop | None = None
_thread: threading.Thread | None = None


def loop() -> asyncio.AbstractEventLoop:
    global _loop, _thread
    with _lock:
        if _loop is None or _thread is None or not _thread.is_alive():
            _loop = asyncio.new_event_loop()
            _thread = threading.Thread(target=_loop.run_forever, name="forecast-fields-io",
                                       daemon=True)
            _thread.start()
        return _loop


def run(coro: Coroutine[Any, Any, T], timeout: float | None = None) -> T:
    """Run a coroutine on the fields' loop and wait for its result (never from that loop)."""
    lp = loop()
    if threading.current_thread() is _thread:
        raise RuntimeError("aio.run called from the fields' own loop")
    return asyncio.run_coroutine_threadsafe(coro, lp).result(timeout)
