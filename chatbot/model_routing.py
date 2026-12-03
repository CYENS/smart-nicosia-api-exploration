"""Deterministic per-turn model router: routes simple lookups to Haiku and complex turns to Sonnet."""

from __future__ import annotations

import re

from chatbot.settings import Settings

_COMPLEX_RE = re.compile(
    r"(?:"
    r"\b(?:compar\w*|vs\.?|versus|difference|usual|normal|typical|unusual|most often|busiest|"
    r"worst|tallest|highest|lowest|rank\w*|top\s+\d+)\b|"
    r"\b(?:history|replay|hour by hour|through the day|over the night|last week|this week|"
    r"this month|past \d+|trend|sql|database|table|average over|how did .+ change)\b|"
    r"\b(?:what if|scenario|dim\w*|retrofit|save if|policy|part-night|collection policy)\b|"
    r"\b(?:3d|lidar|2014|2019|knocked down|demolish\w*|heat exposure|15[- ]min\w*|step[- ]free|"
    r"wheelchair|population|geojson|kml|gpx|eclipse|chart|graph|plot|heatmap|sankey|radial|"
    r"dashboard|how is the city doing|what is going wrong|what caused|why did|explain|incident|"
    r"create.*watch|alert me|tell me when|let me know if|compare_with_reference|calibrated|bias)\b|"
    r"συγκρ|σύγκρ|συνήθ|ιστορ|επανάληψ|σενάρι"
    r")",
    re.IGNORECASE,
)


def choose_turn_model(
    text: str,
    context: dict | None,
    *,
    escalated: bool,
    has_images: bool,
    settings: Settings,
) -> tuple[str, bool, str]:
    """Return (model_name, is_fast_tier, reason) for the current turn."""
    if not settings.fast_model or settings.fast_model == settings.model:
        return settings.model, False, "routing_off"
    if escalated:
        return settings.model, False, "sticky_sonnet"
    if has_images:
        return settings.model, False, "images"
    if (context or {}).get("visual_errors"):
        return settings.model, False, "visual_error"
    stripped = text.strip()
    if len(stripped) > 180 or stripped.count("?") >= 2:
        return settings.model, False, "multi_part"
    if _COMPLEX_RE.search(stripped):
        return settings.model, False, "complex_intent"
    return settings.fast_model, True, "fast_lookup"
