"""Search and read packaged geodata exports without domain-specific tool code."""

from __future__ import annotations

import gzip
import json
import re
from functools import lru_cache
from pathlib import Path

from chatbot.geodata import MAX_BYTES, limit_error
from chatbot.tool_error import ToolError

PREFIX = "catalog:"
_EXPORTS = Path(__file__).with_name("geodata_exports")
_WORDS = re.compile(r"\w+(?:-\w+)*")
_STOP = set("a an and at by find for from in is next of on show the to want when with".split())


@lru_cache(maxsize=1)
def _entries() -> dict[str, dict]:
    return {item["id"]: item for item in json.loads((_EXPORTS / "index.json").read_text(encoding="utf-8"))}


def search(query: str) -> list[dict]:
    words = set(_WORDS.findall(query.casefold())) - _STOP
    hits = []
    for item in _entries().values():
        fields = " ".join(item.get(k, "") for k in ("title", "description", "date"))
        score = len(words.intersection(_WORDS.findall(fields.casefold())))
        if score and score >= (len(words) + 1) // 2:
            hits.append((score, item))
    hits.sort(key=lambda h: -h[0])
    return [
        {"url": PREFIX + item["id"], **{k: item[k] for k in ("title", "description", "source", "precision")},
         **({"date": item["date"]} if item.get("date") else {})}
        for _, item in hits[:8]
    ]


def read(ref: str) -> tuple[bytes, dict]:
    item = _entries().get(ref.removeprefix(PREFIX))
    if item is None:
        raise ToolError("Unknown catalog URL. Use fetch_geodata with query to find an available dataset.")
    with gzip.open(_EXPORTS / f"{item['id']}.geojson.gz", "rb") as export:
        body = export.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise limit_error("catalog export", "2 MiB of decoded data")
    return body, item
