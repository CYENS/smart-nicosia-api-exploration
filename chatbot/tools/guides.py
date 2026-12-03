"""On-demand domain guide tool: lets the agent fetch a domain's full visual & honesty rules upfront."""

from __future__ import annotations

from chatbot.prompt import DOMAIN_GUIDES
from chatbot.tools.base import ToolContext, ToolError, ToolSet, obj

TOOLS = ToolSet()

GUIDE_DOMAINS = tuple(sorted(k for k in DOMAIN_GUIDES if k != "spoken"))


@TOOLS.tool(
    "get_domain_guide",
    "Load the full data, visual, ID-formatting and honesty rules for a specific twin domain "
    "upfront. Not needed before calling a domain tool (the first call in a domain already "
    "attaches `_domain_guide`), but useful when planning a multi-domain answer or checking rules "
    "before calling tools.",
    obj(
        {
            "domain": {
                "type": "string",
                "enum": list(GUIDE_DOMAINS),
                "description": "The twin domain whose rules to load.",
            }
        },
        required=["domain"],
    ),
)
def get_domain_guide(ctx: ToolContext, args: dict) -> dict:
    domain = args["domain"]
    guide = DOMAIN_GUIDES.get(domain)
    if not guide:
        raise ToolError(f"unknown guide domain {domain!r}")
    return {"domain": domain, "guide": guide, "_summary": f"Loaded {domain} rules"}
