"""Describe recorded GETs to the collector's public feeds without saving credentials."""

from __future__ import annotations

import math
import re
import shlex
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlencode, urlsplit

from collector.config import Config

LOG_PARAMS = frozenset({
    "entityType", "entityName", "keys", "startTs", "endTs", "limit", "state", "va_ids",
    "group_by", "line_type", "start_date", "end_date",
})
NAP_ENDPOINT = "PredefinedLocationDataPublication"
_PUBLIC = Config()


def public_url(endpoint: str, url: str | None) -> str | None:
    """Only disclose the two public feeds and the collector's known query arguments."""
    if not isinstance(url, str) or len(url) > 8192 or not url.isascii():
        return None
    if any(ord(char) <= 32 or ord(char) == 127 for char in url):
        return None
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", endpoint):
        return None
    expected = _PUBLIC.nap_url if endpoint == NAP_ENDPOINT else f"{_PUBLIC.base_url}/{endpoint}"
    base, _, query = url.partition("?")
    if base != expected or "#" in url:
        return None
    try:
        params = parse_qsl(query, keep_blank_values=True, max_num_fields=32)
    except ValueError:
        return None
    if any(key not in LOG_PARAMS for key, _ in params):
        return None
    return url


@dataclass(frozen=True)
class RequestDetails:
    url: str | None
    accept: str
    timeout_s: float
    insecure: bool
    custom_ca: bool


def describe_call(call: dict, cfg: Config) -> dict | None:
    """Use the recorded request, or reconstruct older calls using today's settings."""
    endpoint = call["endpoint"]
    xml = endpoint == NAP_ENDPOINT
    expected_accept = "application/xml" if xml else "application/json"
    stored = call.get("request")
    reconstructed = stored is None
    if reconstructed:
        params = dict(call["params"])
        if params.get("entityType") == "TENANT":
            params.setdefault("entityName", cfg.tenant)
        base = cfg.nap_url if xml else f"{cfg.base_url}/{endpoint}"
        url = f"{base}?{urlencode(params)}" if params else base
        stored = {
            "url": url, "accept": expected_accept, "timeout_s": cfg.timeout_s,
            "insecure": cfg.insecure, "custom_ca": bool(cfg.cafile),
        }

    url = public_url(endpoint, stored["url"])
    timeout_s = stored["timeout_s"]
    if (url is None or stored["accept"] != expected_accept
            or not isinstance(timeout_s, (float, int))
            or not math.isfinite(timeout_s) or timeout_s <= 0):
        return None

    parts = urlsplit(url)
    args = ["curl", "--request", "GET", "--header", f"Accept: {expected_accept}",
            "--max-time", f"{timeout_s:g}"]
    if stored["insecure"]:
        args.append("--insecure")
    args.extend(["--url", url])
    return {
        "url": url,
        "website": f"{parts.scheme}://{parts.netloc}",
        "host": parts.hostname,
        "accept": expected_accept,
        "timeout_s": timeout_s,
        "custom_ca": stored["custom_ca"],
        "curl": shlex.join(args),
        "reconstructed": reconstructed,
    }
