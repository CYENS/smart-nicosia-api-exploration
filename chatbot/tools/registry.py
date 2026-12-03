"""Every tool, in the order the model sees them, and the one way they are run.

Each domain module keeps a `TOOLS` list, filled by `@tool(...)` on its handlers in the order they
are written. DOMAINS puts the modules in order. The tool list is part of the prompt cache key,
so it must come out the same on every request: it is fixed here, never by import order or by
whatever registers first. To add a tool, write it in its domain's module; to add a domain, add
its module to the end of DOMAINS.
"""

from __future__ import annotations

import logging

import jsonschema

from collector.http import ApiError

from chatbot import sources
from chatbot.settings import TIMEZONE
from chatbot.tools import (buildings, charts, city, clock, entities, environment, fabric, geodata, maps,
                           memory, mobility, places, routes, scenarios, views, watch)
from chatbot.tools import streets
from chatbot.tools import facilities
from chatbot.tools import energy
from chatbot.tools import hazards
from chatbot.tools import tonight
from chatbot.tools import sky
from chatbot.tools import accommodation
from chatbot.tools import guides
from chatbot.tools.base import Handler, LocationNotShared, Tool, ToolContext, ToolError
from chatbot.web import WebError

log = logging.getLogger(__name__)

DOMAINS = (city, places, routes, buildings, maps, charts, memory, entities, clock, mobility,
           watch, environment, views, scenarios, streets)
# Road reports (closures, jams, roadworks): a domain of its own, at the end.
from chatbot.tools import roadreports  # noqa: E402
DOMAINS += (roadreports,)
# Park, charge and hire (car parks, chargers, bikes and scooters), after it.
DOMAINS += (facilities,)
# The island's power (demand, wind, solar and the grid's carbon), after that.
DOMAINS += (energy,)
# Hazards (earthquakes, weather warnings and fire danger), after that.
DOMAINS += (hazards,)
# Tonight in Nicosia (duty pharmacies, Visit Cyprus events, open-now places), after that.
DOMAINS += (tonight,)
# The living sky (aircraft, the ISS) and the PWD's ITS sites.
DOMAINS += (sky,)
# Urban fabric (heat exposure, 15-min access, Kontur 2022 population reach), appended at the end.
DOMAINS += (fabric,)
# Geodata imports, drawn geometry, and geodesic buffers.
DOMAINS += (geodata,)
# Accommodation search, room rates, and price trends (Nicosia and worldwide).
DOMAINS += (accommodation,)
# On-demand domain playbook loader (appended at the end for prompt-cache stability).
DOMAINS += (guides,)

TOOLS: list[Tool] = [t for domain in DOMAINS for t in domain.TOOLS]
TOOL_DEFS: list[dict] = [t.definition for t in TOOLS]
HANDLERS: dict[str, Handler] = {t.name: t.handler for t in TOOLS}
SCHEMAS: dict[str, dict] = {t.name: t.definition["input_schema"] for t in TOOLS}
if len(HANDLERS) != len(TOOLS):
    raise RuntimeError("two tools share a name")

TOOL_SEARCH_BM25: dict = {
    "type": "tool_search_tool_bm25_20251119",
    "name": "tool_search_tool_bm25",
}

CORE_TOOL_NAMES: frozenset[str] = frozenset({
    "city_overview",
    "find_devices",
    "find_places",
    "plan_route",
    "get_entity",
    "open_inspector",
    "show_on_map",
    "map_fly_to",
    "map_clear",
    "show_chart",
    "get_domain_guide",
})

_DOMAIN_ALIASES: dict[str, str] = {
    "roadreports": "mobility",
    "maps": "",
    "charts": "",
    "entities": "",
    "guides": "",
}

TOOL_DOMAIN: dict[str, str] = {
    t.name: _DOMAIN_ALIASES.get(
        domain.__name__.rsplit(".", 1)[-1],
        domain.__name__.rsplit(".", 1)[-1],
    )
    for domain in DOMAINS
    for t in domain.TOOLS
}

WEB_SEARCH = {
    "type": "web_search_20260209", "name": "web_search", "max_uses": 3,
    # No "country": the API rejects "CY" as an unsupported country code for web search.
    "user_location": {"type": "approximate", "city": "Nicosia", "timezone": TIMEZONE},
}


def build_tools(*, web_search: bool = True, deferred: bool = True) -> list[dict]:
    """Return the tool list sent to Claude, either with deferred BM25 search or all upfront."""
    if not deferred:
        defs = [t.definition for t in TOOLS if t.name != "get_domain_guide"]
    else:
        core = [t.definition for t in TOOLS if t.name in CORE_TOOL_NAMES]
        rest = [{**t.definition, "defer_loading": True} for t in TOOLS if t.name not in CORE_TOOL_NAMES]
        defs = [TOOL_SEARCH_BM25, *core, *rest]
    return defs + ([WEB_SEARCH] if web_search else [])

_LOWER = {name.lower(): name for name in HANDLERS}


def run_tool(ctx: ToolContext, name: str, args: object) -> tuple[dict, bool]:
    """Validate and run one tool. Returns (result, is_error)."""
    real = HANDLERS.get(name) and name or _LOWER.get(name.lower())
    if real is None:
        return {"error": f"unknown tool {name!r}; tools: {sorted(HANDLERS)}"}, True
    if not isinstance(args, dict):
        return {"error": "INVALID_JSON: tool input must be a JSON object"}, True
    try:
        jsonschema.validate(args, SCHEMAS[real])
    except jsonschema.ValidationError as e:
        where = "/".join(map(str, e.path)) or "input"
        return {"error": f"invalid input at {where}: {e.message[:300]}"}, True
    try:
        with sources.during(real):  # what it stores says where it comes from
            return HANDLERS[real](ctx, args), False
    except LocationNotShared as e:  # the page offers what only the user can do
        return {"error": str(e), "_actions": list(e.ACTIONS),
                "_summary": "Your location isn't shared yet"}, True
    except ToolError as e:
        return {"error": str(e)}, True
    except (ApiError, WebError) as e:
        return {"error": f"data source failed: {e}. Say so plainly; don't guess values."}, True
    except Exception as e:  # noqa: BLE001 - report, don't crash the conversation
        log.exception("tool %s failed", real)
        return {"error": f"internal error in {real}: {type(e).__name__}: {e}"}, True
