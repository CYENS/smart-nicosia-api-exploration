"""Webcams around Cyprus: live pictures from public webcams on the map, in the inspector, in a
gallery and in the chat. See docs/webcams.md.

`Webcams` (service.py) is the one service; the Agent makes it with the twin's terrain and binds
it with `use()`, so the routes, the `webcam` entity kind and the `find_webcams` tool share its
list, its pictures and its one fetch.
"""

from __future__ import annotations

import threading

from chatbot.webcams.service import PROVIDERS, Webcams

__all__ = ["PROVIDERS", "Webcams", "of_agent", "shared", "use"]

_SHARED: Webcams | None = None
_LOCK = threading.Lock()


def use(wc: Webcams | None) -> None:
    """Set the process's Webcams (the Agent's, or a test's)."""
    global _SHARED
    with _LOCK:
        _SHARED = wc


def shared() -> Webcams:
    """The process's Webcams, made from the settings on first use when no Agent bound one."""
    global _SHARED
    with _LOCK:
        if _SHARED is None:
            from chatbot.settings import load_settings

            _SHARED = Webcams(load_settings())
        return _SHARED


def of_agent(agent) -> Webcams:
    wc = getattr(agent, "webcams", None)
    return wc if wc is not None else shared()


from chatbot.webcams import kind as _kind  # noqa: E402,F401 - registers the webcam kind and its search
