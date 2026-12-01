"""What speech may spend, because every clip heard and every character said costs the owner money.
Hard caps per request (a clip's length, a piece of text's length), and per person (user and IP)
an hourly budget of clips and of characters, plus a cap on requests in flight, in the spirit of
chatbot/ratelimit.py. Each is an environment variable; 0 switches a budget off."""

from __future__ import annotations

import threading
import time
from collections import deque

from chatbot.ratelimit import SlidingWindowLimiter, _float_env, _int_env
from chatbot.voice.provider import VoiceError

WINDOW_S = 3600.0


class VoiceLimits:
    def __init__(self, *, max_clip_s: float | None = None, max_text: int | None = None,
                 clips_per_hour: int | None = None, chars_per_hour: int | None = None,
                 max_concurrent: int | None = None):
        self.max_clip_s = max_clip_s if max_clip_s is not None else _float_env("CHATBOT_VOICE_MAX_CLIP_S", 30.0)
        self.min_clip_s = 0.2
        self.max_text = max_text if max_text is not None else _int_env("CHATBOT_VOICE_MAX_TEXT", 600)
        self.clips_per_hour = clips_per_hour if clips_per_hour is not None else _int_env("CHATBOT_VOICE_CLIPS_PER_HOUR", 120)
        self.chars_per_hour = chars_per_hour if chars_per_hour is not None else _int_env("CHATBOT_VOICE_CHARS_PER_HOUR", 15000)
        self.max_concurrent = max_concurrent if max_concurrent is not None else _int_env("CHATBOT_VOICE_MAX_CONCURRENT", 6)
        self._clips = SlidingWindowLimiter()
        self._chars: dict[str, deque[tuple[float, int]]] = {}
        self._lock = threading.Lock()
        self._active = 0

    def public(self) -> dict:
        return {"max_clip_s": self.max_clip_s, "max_text": self.max_text,
                "clips_per_hour": self.clips_per_hour, "chars_per_hour": self.chars_per_hour}

    def take_clip(self, key: str, seconds: float) -> None:
        if seconds > self.max_clip_s:
            raise VoiceError("too_long", f"That was longer than {self.max_clip_s:.0f} seconds. "
                             "Ask in shorter pieces.", 413)
        ok, retry = self._clips.consume(key, self.clips_per_hour, WINDOW_S)
        if not ok:
            raise VoiceError("limit", "You have reached the hourly limit for spoken questions. "
                             f"Type instead, or try again in {max(1, retry // 60)} minutes.", 429)

    def take_chars(self, key: str, n: int, *, now: float | None = None) -> None:
        if n > self.max_text:
            raise VoiceError("too_long", f"Text to say is limited to {self.max_text} characters a piece.", 413)
        if self.chars_per_hour <= 0:
            return
        ts = time.monotonic() if now is None else now
        with self._lock:
            q = self._chars.setdefault(key, deque())
            while q and q[0][0] <= ts - WINDOW_S:
                q.popleft()
            if sum(c for _, c in q) + n > self.chars_per_hour:
                raise VoiceError("limit", "The hourly allowance for spoken answers is used up. "
                                 "Answers still appear as text.", 429)
            q.append((ts, n))
            if len(self._chars) > 10_000:  # forget people who have gone quiet
                for k in [k for k, v in self._chars.items() if not v][:5000]:
                    self._chars.pop(k, None)

    def enter(self) -> None:
        with self._lock:
            if self.max_concurrent > 0 and self._active >= self.max_concurrent:
                raise VoiceError("limit", "The speech service is busy with other people right now. "
                                 "Try again in a moment.", 429)
            self._active += 1

    def leave(self) -> None:
        with self._lock:
            self._active = max(0, self._active - 1)
