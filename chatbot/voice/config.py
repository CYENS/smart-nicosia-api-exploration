"""The voice settings an admin can change on /admin, without a restart: whether talking is on, how
the twin listens, the default voice, the speaking and listening models, and what it may spend (per day for the whole
server, per hour for each person). The environment gives the defaults; the admin's changes are
kept in voice_settings.json beside the twin's memory (not in git) and win over them. Beside the
memory, because that is what a deploy keeps: in Docker it is the data/memory volume, so a new
image no longer forgets them; run from a checkout it is data/, as before."""

from __future__ import annotations

import json
import logging
import re
from dataclasses import asdict, dataclass, fields, replace
from pathlib import Path

from chatbot.settings import memory_path

log = logging.getLogger(__name__)
FILE_NAME = "voice_settings.json"


def settings_path() -> Path:
    """Where the admin's changes are kept: beside the twin's memory, as the collector's controls are."""
    return memory_path().with_name(FILE_NAME)


# The models the adapter can drive over plain HTTP, in the words the admin page shows. Eleven v4
# Turbo needs the streaming WebSocket transport, so it is not offered yet.
SPEAKING_MODELS = {
    "eleven_flash_v2_5": "Flash v2.5: the quickest and cheapest, 32 languages",
    "eleven_multilingual_v2": "Multilingual v2: richer, slower, twice the price",
}
LISTENING_MODES = {
    "realtime": "Live: the microphone streams to ElevenLabs while a conversation is on. Words "
                "appear as people speak and a pause mid-sentence is waited out. Billed by the "
                "minute while a conversation is open, quiet included (it stops after a quiet minute).",
    "clips": "On this device: the browser finds each question and only that is sent. Nothing "
             "leaves between questions and every second is counted, but a pause of 0.7 s ends a "
             "question, and the first use loads a 17 MB listening model.",
    "livekit": "LiveKit (WebRTC): full-duplex WebRTC audio with server-side Krisp background "
               "voice cancellation, automatic reconnection, and adaptive interruption handling. "
               "Needs a LiveKit server and the local agent worker.",
}
LISTENING_MODELS = {
    "scribe_v3": "Scribe v3: the most accurate",
    "scribe_v2": "Scribe v2: the one before",
}
LIMITS = {  # each one's bounds, so a typo can't open the tap
    "chars_per_day": (0, 5_000_000), "seconds_per_day": (0, 86_400),
    "clips_per_hour": (0, 2000), "chars_per_hour": (0, 1_000_000),
}
VOICE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@dataclass(frozen=True)
class VoiceConfig:
    enabled: bool
    listening: str  # "realtime", "clips", or "livekit"
    voice_id: str
    speaking_model: str
    listening_model: str
    chars_per_day: int  # characters said on the whole server per local day; 0: no cap
    seconds_per_day: int  # seconds heard on the whole server per local day; 0: no cap
    clips_per_hour: int  # questions heard per person per hour
    chars_per_hour: int  # characters said per person per hour

    def public(self) -> dict:
        return asdict(self)


class ConfigError(ValueError):
    pass


def changed(config: VoiceConfig, patch: object) -> VoiceConfig:
    """`config` with an admin's changes, each checked, or ConfigError saying what is wrong."""
    if not isinstance(patch, dict) or not patch:
        raise ConfigError("send the settings to change as a JSON object")
    known = {f.name for f in fields(VoiceConfig)}
    unknown = sorted(set(patch) - known)
    if unknown:
        raise ConfigError(f"there is no voice setting called {unknown[0]}")
    out = {}
    for key, value in patch.items():
        if key == "enabled":
            if not isinstance(value, bool):
                raise ConfigError("talking is on or off: send true or false")
        elif key == "listening":
            if value not in LISTENING_MODES:
                raise ConfigError(f"listening is one of {', '.join(LISTENING_MODES)}")
        elif key == "voice_id":
            if not isinstance(value, str) or not VOICE_ID.match(value):
                raise ConfigError("that isn't a voice id")
        elif key == "speaking_model":
            if value not in SPEAKING_MODELS:
                raise ConfigError(f"the speaking model is one of {', '.join(SPEAKING_MODELS)}")
        elif key == "listening_model":
            if value not in LISTENING_MODELS:
                raise ConfigError(f"the listening model is one of {', '.join(LISTENING_MODELS)}")
        else:
            low, high = LIMITS[key]
            if type(value) is not int or not low <= value <= high:
                raise ConfigError(f"{key.replace('_', ' ')} is a whole number from {low} to {high:,}")
        out[key] = value
    return replace(config, **out)


class ConfigStore:
    """The admin's changes on disk: only what differs from the defaults is kept."""

    def __init__(self, defaults: VoiceConfig, path: Path):
        self.defaults = defaults
        self.path = path

    def load(self) -> VoiceConfig:
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return self.defaults
        except (OSError, ValueError) as e:
            log.warning("voice settings unreadable, using the defaults: %s", e)
            return self.defaults
        try:
            return changed(self.defaults, saved) if saved else self.defaults
        except ConfigError as e:
            log.warning("voice settings ignored: %s", e)
            return self.defaults

    def save(self, config: VoiceConfig) -> None:
        base, now = asdict(self.defaults), asdict(config)
        diff = {k: v for k, v in now.items() if base[k] != v}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(diff, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.path)
