"""Speakable text cleaning and streaming sentence buffering for server-side TTS (LiveKit).

Mirrors `chatbot/web/src/lib/voice/sentences.ts` so spoken responses strip markdown, links,
URLs, tables, arrows, emoji, and follow-up tags before reaching ElevenLabs Flash TTS.
"""

from __future__ import annotations

import re

HOLDING: dict[str, str] = {
    "en": "One moment, I'm checking.",
    "el": "Μια στιγμή, το ελέγχω.",
    "tr": "Bir saniye, bakıyorum.",
    "ru": "Минутку, проверяю.",
}

ABBREVIATIONS = frozenset({
    "e.g", "i.e", "etc", "vs", "approx", "ca", "cf", "st", "ave", "av", "rd", "blvd", "sq",
    "dr", "mr", "mrs", "ms", "prof", "no", "nos", "nr", "mt", "jan", "feb", "mar", "apr",
    "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "mon", "tue", "wed", "thu",
    "fri", "sat", "sun", "a.m", "p.m", "min", "max", "km", "fig", "inc", "ltd", "co", "dept",
    # Greek
    "π.χ", "κ.λπ", "κλπ", "κ.ά", "κ.α", "οδ", "λεωφ", "αγ", "δρ", "κ", "κα", "τηλ",
    "χλμ", "λ", "μ.μ", "π.μ", "αρ", "βλ",
})

_GREEK = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]")
_CLOSERS = "\"'”’»)]"
_MIN_CHARS = 14
_MAX_CHARS = 260

_MD_IMAGE_OR_LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
_URL = re.compile(r"https?://\S+")
_CODE_SPAN = re.compile(r"`+([^`]*)`+")
_BOLD = re.compile(r"(\*\*|__)(.+?)\1")
_ITALIC = re.compile(r"(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?;:]|$)")
_LINE_PREFIX = re.compile(r"^\s{0,3}(#{1,6}|>|[-*+•]|\d+[.)])\s+", re.MULTILINE)
_PIPE = re.compile(r"\s*\|\s*")
_SPACED_DASH = re.compile(r"\s+[–—]\s+")
_DASH = re.compile(r"[–—]")
_ARROW = re.compile(r"\s*(→|->|⇒)\s*")
_EMOJI = re.compile(r"[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200D]")
_STRAY_MD = re.compile(r"[*_#>~^]+")
_FOLLOW_UP_TAGS = re.compile(r"</?(?:next|choices|do)\b[^>]*>", re.IGNORECASE)
_WS = re.compile(r"\s+")
_SAYABLE = re.compile(r"[\w]", re.UNICODE)


def speakable(text: str) -> str:
    """Clean a sentence or answer chunk for TTS without changing its words or numbers."""
    out = _FOLLOW_UP_TAGS.sub(" ", text)
    out = _MD_IMAGE_OR_LINK.sub(r"\1", out)
    out = _URL.sub("", out)
    out = _CODE_SPAN.sub(r"\1", out)
    out = _BOLD.sub(r"\2", out)
    out = _ITALIC.sub(r"\1\2", out)
    out = _LINE_PREFIX.sub("", out)
    out = _PIPE.sub(", ", out)
    out = _SPACED_DASH.sub(", ", out)
    out = _DASH.sub(" to ", out)
    out = _ARROW.sub(" to ", out)
    out = _EMOJI.sub("", out)
    out = _STRAY_MD.sub(" ", out)
    return _WS.sub(" ", out).strip()


def sayable(text: str) -> bool:
    """Return True when cleaned text contains at least one letter or digit."""
    return bool(_SAYABLE.search(text))


def _word_before(text: str, i: int) -> str:
    j = i
    while j > 0 and (text[j - 1].isalnum() or text[j - 1] == "."):
        j -= 1
    return text[j:i].lower()


def _at_line_start(text: str, i: int) -> bool:
    j = i
    while j > 0 and text[j - 1].isdigit():
        j -= 1
    return j == 0 or text[j - 1] == "\n"


def _sentence_end(text: str) -> int | None:
    """Index just past the first complete sentence in `text`, -1 if none yet, or None if ambiguous."""
    for i, c in enumerate(text):
        if c == "\n":
            if text[:i].strip():
                return i + 1
            continue
        greek_q = c in (";", ";") and bool(_GREEK.search(text[max(0, i - 40):i]))
        if c not in ".!?…" and c != ";" and not greek_q:
            continue
        k = i + 1
        while k < len(text) and text[k] in ".!?…":
            k += 1
        while k < len(text) and text[k] in _CLOSERS:
            k += 1
        if k >= len(text):
            return None  # wait for following text or flush() so markdown/abbreviations stay intact
        if not text[k].isspace():
            continue
        if c == ".":
            word = _word_before(text, i)
            if word.rstrip(".") in ABBREVIATIONS:
                continue
            if len(word) == 1 and word.isalpha():
                continue
            if word.isdigit() and _at_line_start(text, i - len(word)):
                continue
            n = k
            while n < len(text) and text[n].isspace() and text[n] != "\n":
                n += 1
            if n >= len(text):
                return None
            if text[n].islower():
                continue
        while k < len(text) and text[k].isspace() and text[k] != "\n":
            k += 1
        return k
    return -1


def _comma_cut(text: str) -> int:
    cut = max(text.rfind(", ", 0, _MAX_CHARS), text.rfind("; ", 0, _MAX_CHARS))
    return cut + 2 if cut > 80 else _MAX_CHARS


class SpeakableBuffer:
    """Buffers streaming text deltas, cuts whole sentences, and yields TTS-ready strings."""

    def __init__(self) -> None:
        self._buf = ""
        self._carry = ""

    def push(self, chunk: str) -> list[str]:
        if not chunk:
            return []
        self._buf += chunk
        out: list[str] = []
        while True:
            # Don't cut inside an incomplete markdown link `[label](url)` if one is still open.
            end = _sentence_end(self._buf)
            if (end == -1 or end is None) and len(self._buf) > _MAX_CHARS:
                end = _comma_cut(self._buf)
            if end is None or end == -1:
                break
            piece = self._buf[:end].strip().lstrip("\"'”’»)]").lstrip()
            self._buf = self._buf[end:]
            if not piece:
                continue
            sentence = f"{self._carry}\n{piece}" if self._carry else piece
            if len(sentence) < _MIN_CHARS:
                self._carry = sentence
            else:
                self._carry = ""
                cleaned = speakable(sentence)
                if sayable(cleaned):
                    out.append(cleaned)
        return out

    def flush(self) -> list[str]:
        parts = [p for p in (self._carry, self._buf.strip()) if p]
        self._carry = ""
        self._buf = ""
        if not parts:
            return []
        cleaned = speakable("\n".join(parts))
        return [cleaned] if sayable(cleaned) else []
