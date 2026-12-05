"""Chatbot settings, from environment variables (a .env file in the project root is loaded first)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "data" / "chatbot_cache"
STATIC_DIR = Path(__file__).resolve().parent / "static"

TIMEZONE = "Asia/Nicosia"
# Greater Nicosia (south), as lon_min, lat_min, lon_max, lat_max.
NICOSIA_BBOX = (33.28, 35.10, 33.45, 35.22)
NICOSIA_CENTER = (35.1725, 33.3615)


@dataclass(frozen=True)
class Settings:
    model: str = "claude-sonnet-5-5"
    effort: str = "medium"
    max_tokens: int = 32000
    max_steps: int = 14  # model calls per user message
    web_search: bool = True
    cache_ttl: str = "5m"  # static prefix cache TTL: "5m" (default) or "1h" (opt-in)

    host: str = "127.0.0.1"
    port: int = 8000

    user_agent: str = (
        "smart-nicosia-chatbot/0.1 (+https://github.com/CYENS/smart-nicosia-api-exploration)"
    )
    valhalla_url: str = "https://valhalla1.openstreetmap.de"
    nominatim_url: str = "https://nominatim.openstreetmap.org"
    photon_url: str = "https://photon.komoot.io"
    overpass_url: str = "https://overpass-api.de/api/interpreter"
    open_meteo_url: str = "https://api.open-meteo.com/v1/forecast"
    air_quality_url: str = "https://air-quality-api.open-meteo.com/v1/air-quality"
    weather_provider: str = "open_meteo_best"  # CHATBOT_WEATHER_PROVIDER
    weather_horizon_days: int = 7  # CHATBOT_WEATHER_HORIZON_DAYS

    snapshot_ttl_s: float = 300.0  # how long a device type's latest readings are reused
    fetch_concurrency: int = 8  # parallel Smart Nicosia requests when refreshing a device type

    # The twin's memory: the collector's DuckDB file (docs/twin-memory.md).
    memory_path: Path = field(default_factory=lambda: ROOT / "data" / "smart_nicosia.duckdb")
    record: bool = True  # keep what the chatbot fetches in the memory (CHATBOT_RECORD)
    collect: bool = False  # also run the full collector in this process (CHATBOT_COLLECT)
    # Read greater Nicosia's 3D buildings in the background, for the map (CHATBOT_CITY_FILL).
    city_fill: bool = True
    # Read live flights from Flightradar24's web feed (unofficial, against its terms; adsb.lol
    # takes over when it fails). CHATBOT_FLIGHTRADAR24=0 switches it off.
    flightradar24: bool = True
    # Airports whose every flight is read wherever it is (CHATBOT_FLIGHTRADAR24_AIRPORTS, comma
    # separated IATA codes; empty for the island's box only).
    flightradar24_airports: tuple[str, ...] = ("LCA", "PFO")

    # Talking with the twin (chatbot/voice, docs/voice-conversation.md): "elevenlabs", "fake"
    # (tests and browser checks, no key, no cost) or "off". CHATBOT_VOICE; when it is unset,
    # ElevenLabs if ELEVENLABS_API_KEY is set, else off. The key itself stays in the environment.
    voice: str = "off"
    # ELEVENLABS_VOICE_ID: the voice answers start in, a premade voice every account has ("Alice",
    # clear and engaging; chosen from the account's list, 1 December 2026). Admins change it on /admin.
    voice_id: str = "Xb7hH8MSUJpSbSDYk0k2"
    voice_tts_model: str = "eleven_flash_v2_5"  # ELEVENLABS_TTS_MODEL
    voice_stt_model: str = "scribe_v3"  # ELEVENLABS_STT_MODEL
    # How the twin listens (CHATBOT_VOICE_LISTENING): "realtime" streams the microphone to Scribe
    # v3 Live while a conversation is on; "clips" endpoints on the device and sends each question;
    # "livekit" runs full-duplex WebRTC through LiveKit Agents.
    voice_listening: str = "realtime"
    # Effort for spoken turns (CHATBOT_SPOKEN_EFFORT: low, medium, high; unset: the same as
    # every turn). Set per turn with a per-message effort message, which keeps the prompt cache.
    # An experiment: off until the chat check shows quality holds (docs/voice-conversation.md).
    spoken_effort: str = ""
    # LiveKit Agents (WebRTC) transport settings (optional; needed only for listening="livekit").
    livekit_url: str = ""
    livekit_api_key: str = ""
    livekit_api_secret: str = ""
    livekit_krisp_enabled: bool | None = None
    livekit_agent_name: str = "nicosia-twin"

    # Webcams around Cyprus (chatbot/webcams, docs/webcams.md): "windy" (Windy's API, with
    # WINDY_WEBCAMS_API_KEY), "curated" (the committed inventory, Windy's own player and links) or
    # "fake" (generated pictures, for tests and browser checks). CHATBOT_WEBCAMS; when unset,
    # windy if the key is set, else curated. The key itself stays in the environment.
    webcams: str = "curated"

    # Accommodation MCP search (Nicosia-first, worldwide-capable).
    accommodation: bool = True
    accommodation_trivago_url: str = "https://mcp.trivago.com/mcp"
    accommodation_stayker_url: str = "https://mcp.stayker.com/mcp"
    booking_mcp_url: str = "https://demandapi-mcp.booking.com/v1/sp/mcp/"
    booking_mcp_affiliate_id: str = ""
    booking_mcp_api_key: str = ""
    airbnb_mcp_enabled: bool = False
    airbnb_mcp_command: str = "npx -y @openbnb/mcp-server-airbnb"
    airbnb_mcp_ignore_robots: bool = False


def _flag(value: str | None, default: bool) -> bool:
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() not in ("0", "false", "no", "off")


def _cache_ttl(value: str | None, default: str = "5m") -> str:
    chosen = (value or "").strip().lower()
    return chosen if chosen in ("1h", "5m") else default


def voice_provider(env) -> str:
    """Which speech provider: CHATBOT_VOICE, else ElevenLabs when its key is set, else off."""
    chosen = (env.get("CHATBOT_VOICE") or "").strip().lower()
    if chosen in ("elevenlabs", "fake", "off"):
        return chosen
    if chosen in ("0", "false", "no"):
        return "off"
    return "elevenlabs" if (env.get("ELEVENLABS_API_KEY") or "").strip() else "off"


def webcams_provider(env) -> str:
    """Which webcam provider: CHATBOT_WEBCAMS, else Windy's API when its key is set, else the
    committed inventory."""
    chosen = (env.get("CHATBOT_WEBCAMS") or "").strip().lower()
    if chosen in ("windy", "curated", "fake"):
        return chosen
    keyed = any((env.get(name) or "").strip() for name in ("WINDY_WEBCAMS_API_KEY", "WINDY_WEBCAMS_KEY"))
    return "windy" if keyed else "curated"


def livekit_krisp(url: str, raw: str | None) -> bool:
    """Whether Krisp server-side noise cancellation is active for LiveKit rooms."""
    if raw is not None and raw.strip() != "":
        return _flag(raw, True)
    return ".livekit.cloud" in (url or "").strip().lower()


def memory_path() -> Path:
    """The collector's database: COLLECTOR_DB, else collector.toml's db_path, else the default,
    relative to the project root."""
    from collector.config import load_config

    path = load_config().db_path
    return path if path.is_absolute() else ROOT / path


def load_settings() -> Settings:
    env = os.environ
    return Settings(
        model=env.get("CHATBOT_MODEL", Settings.model),
        effort=env.get("CHATBOT_EFFORT", Settings.effort),
        host=env.get("CHATBOT_HOST", Settings.host),
        port=int(env.get("CHATBOT_PORT") or env.get("PORT") or Settings.port),
        web_search=_flag(env.get("CHATBOT_WEB_SEARCH"), True),
        cache_ttl=_cache_ttl(env.get("CHATBOT_CACHE_TTL"), Settings.cache_ttl),
        open_meteo_url=env.get("OPEN_METEO_URL", Settings.open_meteo_url),
        air_quality_url=env.get("AIR_QUALITY_URL", Settings.air_quality_url),
        weather_provider=(env.get("CHATBOT_WEATHER_PROVIDER") or Settings.weather_provider).strip() or Settings.weather_provider,
        weather_horizon_days=max(1, min(16, int(env.get("CHATBOT_WEATHER_HORIZON_DAYS") or Settings.weather_horizon_days))),
        snapshot_ttl_s=Settings.snapshot_ttl_s,
        memory_path=memory_path(),
        record=_flag(env.get("CHATBOT_RECORD"), True),
        collect=_flag(env.get("CHATBOT_COLLECT"), False),
        city_fill=_flag(env.get("CHATBOT_CITY_FILL"), True),
        flightradar24=_flag(env.get("CHATBOT_FLIGHTRADAR24"), True),
        voice=voice_provider(env),
        voice_id=env.get("ELEVENLABS_VOICE_ID") or Settings.voice_id,
        voice_tts_model=env.get("ELEVENLABS_TTS_MODEL") or Settings.voice_tts_model,
        voice_stt_model=env.get("ELEVENLABS_STT_MODEL") or Settings.voice_stt_model,
        voice_listening=env.get("CHATBOT_VOICE_LISTENING") or Settings.voice_listening,
        spoken_effort=(env.get("CHATBOT_SPOKEN_EFFORT") or "").strip().lower()
        if (env.get("CHATBOT_SPOKEN_EFFORT") or "").strip().lower() in ("low", "medium", "high") else "",
        livekit_url=(env.get("LIVEKIT_URL") or "").strip(),
        livekit_api_key=(env.get("LIVEKIT_API_KEY") or "").strip(),
        livekit_api_secret=(env.get("LIVEKIT_API_SECRET") or "").strip(),
        livekit_krisp_enabled=(
            _flag(env.get("LIVEKIT_KRISP_ENABLED"), True)
            if (env.get("LIVEKIT_KRISP_ENABLED") or "").strip() != ""
            else None
        ),
        livekit_agent_name=(env.get("LIVEKIT_AGENT_NAME") or Settings.livekit_agent_name).strip() or Settings.livekit_agent_name,
        flightradar24_airports=tuple(
            c.strip().upper() for c in env.get("CHATBOT_FLIGHTRADAR24_AIRPORTS", "LCA,PFO").split(",") if c.strip()
        ),
        webcams=webcams_provider(env),
        accommodation=_flag(env.get("CHATBOT_ACCOMMODATION"), True),
        accommodation_trivago_url=env.get("ACCOMMODATION_TRIVAGO_URL", Settings.accommodation_trivago_url),
        accommodation_stayker_url=env.get("ACCOMMODATION_STAYKER_URL", Settings.accommodation_stayker_url),
        booking_mcp_url=env.get("BOOKING_MCP_URL", Settings.booking_mcp_url),
        booking_mcp_affiliate_id=env.get("BOOKING_MCP_AFFILIATE_ID", ""),
        booking_mcp_api_key=env.get("BOOKING_MCP_API_KEY", ""),
        airbnb_mcp_enabled=_flag(env.get("AIRBNB_MCP_ENABLED"), False),
        airbnb_mcp_command=env.get("AIRBNB_MCP_COMMAND", Settings.airbnb_mcp_command),
        airbnb_mcp_ignore_robots=_flag(env.get("AIRBNB_MCP_IGNORE_ROBOTS"), False),
    )
