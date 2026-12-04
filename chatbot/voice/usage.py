"""What talking costs: speech counted per exchange, and a daily cap on the whole server.

An exchange is a spoken turn: the seconds heard before it (the question), Claude's tokens for it,
and the characters said for it (the answer, a sentence at a time, mostly after the turn itself
has ended). The chat route's "chat turn" log line carries all three, so for a spoken turn it is
written once the answer has been said: when the next turn on the conversation starts, or once no
sentence for it has come for SETTLE_S seconds.

The daily cap is for the owner's bill, on top of the per-request caps and the hourly budgets per
person: so many characters said and seconds heard per local day (CHATBOT_VOICE_CHARS_PER_DAY,
CHATBOT_VOICE_SECONDS_PER_DAY; 0 turns a cap off). When one is reached the talk carries on as text,
with a message saying why.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import Callable
from datetime import datetime
from zoneinfo import ZoneInfo

from chatbot.ratelimit import _float_env, _int_env
from chatbot.settings import TIMEZONE
from chatbot.voice.provider import VoiceError

log = logging.getLogger("chatbot")
TZ = ZoneInfo(TIMEZONE)
SETTLE_S = 45.0
MAX_RUNS = 500


class DailyCap:
    def __init__(self, *, chars: int | None = None, seconds: float | None = None,
                 today: Callable[[], str] | None = None):
        self.chars = chars if chars is not None else _int_env("CHATBOT_VOICE_CHARS_PER_DAY", 100_000)
        self.seconds = seconds if seconds is not None else _float_env("CHATBOT_VOICE_SECONDS_PER_DAY", 7200.0)
        self._today = today or (lambda: f"{datetime.now(TZ):%Y-%m-%d}")
        self._day = ""
        self.used_chars = 0
        self.used_seconds = 0.0
        self._lock = threading.Lock()

    def _roll(self) -> None:
        day = self._today()
        if day != self._day:
            self._day, self.used_chars, self.used_seconds = day, 0, 0.0

    def take_seconds(self, seconds: float) -> None:
        with self._lock:
            self._roll()
            if self.seconds > 0 and self.used_seconds + seconds > self.seconds:
                raise VoiceError("limit", "Today's allowance for listening is used up, so the twin "
                                 "can't hear questions until midnight. Type them instead.", 429)
            self.used_seconds += seconds

    def add_seconds(self, seconds: float) -> None:
        """Seconds heard that were streamed already (realtime listening): counted, never refused."""
        with self._lock:
            self._roll()
            self.used_seconds += max(0.0, seconds)

    def add_chars(self, chars: int) -> None:
        """Characters already said (LiveKit session): counted, never refused mid-turn."""
        with self._lock:
            self._roll()
            self.used_chars += max(0, int(chars))

    def seconds_left(self) -> bool:
        with self._lock:
            self._roll()
            return self.seconds <= 0 or self.used_seconds < self.seconds

    def take_chars(self, chars: int) -> None:
        with self._lock:
            self._roll()
            if self.chars > 0 and self.used_chars + chars > self.chars:
                raise VoiceError("speech_limit", "Today's allowance for spoken answers is used up, "
                                 "so answers appear as text until midnight.", 429)
            self.used_chars += chars

    def public(self) -> dict:
        with self._lock:
            self._roll()
            return {"chars_per_day": self.chars, "seconds_per_day": self.seconds,
                    "chars_today": self.used_chars, "seconds_today": round(self.used_seconds, 1)}


class Ledger:
    """Speech counted per spoken turn (by its run id), for the "chat turn" log line."""

    def __init__(self, settle_s: float = SETTLE_S, write: Callable[[str], None] | None = None):
        self.settle_s = settle_s
        self.write = write or log.info
        self.heard: dict[str, float] = {}  # seconds heard per person, waiting for their turn
        self.runs: dict[str, dict] = {}  # run id -> counts, and the line once the turn has ended
        self._lock = threading.Lock()

    def add_heard(self, who: str, seconds: float) -> None:
        with self._lock:
            self.heard[who] = self.heard.get(who, 0.0) + seconds
            if len(self.heard) > 10_000:
                self.heard.clear()

    def start(self, run: str, who: str, conv: str) -> None:
        """A spoken turn began: it owns what that person said since their last one."""
        for old in [r for r, x in self.runs.items() if x["conv"] == conv]:
            self.flush(old)  # the conversation moved on: the last answer is over
        with self._lock:
            if len(self.runs) >= MAX_RUNS:
                for old in list(self.runs)[: MAX_RUNS // 2]:
                    self.runs.pop(old, None)
            self.runs[run] = {"conv": conv, "heard_s": self.heard.pop(who, 0.0), "said": 0,
                              "credits": 0, "line": None, "timer": None}

    def add_said(self, run: str | None, chars: int, billed: int | None) -> None:
        with self._lock:
            x = self.runs.get(run or "")
            if x is None:
                return
            x["said"] += chars
            x["credits"] += billed if billed is not None else chars
            line = x["line"]
        if line is not None:
            self._settle(run)  # more of the answer is being said: wait for the rest

    def end(self, run: str, line: str) -> None:
        """The turn's own work is done; its line waits for the rest of the answer to be said."""
        with self._lock:
            x = self.runs.get(run)
            if x is None:
                self.write(line)
                return
            x["line"] = line
        self._settle(run)

    def _settle(self, run: str) -> None:
        x = self.runs.get(run)
        if x is None:
            return
        if x["timer"] is not None:
            x["timer"].cancel()
        try:
            x["timer"] = asyncio.get_running_loop().call_later(self.settle_s, self.flush, run)
        except RuntimeError:  # no loop (a test): written when flushed
            x["timer"] = None

    def flush(self, run: str) -> None:
        with self._lock:
            x = self.runs.pop(run, None)
        if x is None:
            return
        if x["timer"] is not None:
            x["timer"].cancel()
        if x["line"] is not None:
            self.write(f"{x['line']} heard_s={x['heard_s']:.1f} said_chars={x['said']} "
                       f"credits={x['credits']}")
