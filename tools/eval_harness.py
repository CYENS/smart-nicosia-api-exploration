"""A/B quantitative & qualitative evaluation script for two Nicosia chatbot servers.

Dry-runs the question suite and exits 0 unless `--spend` is passed, so it never spends
Anthropic API credit accidentally.

Usage:
  uv run python tools/eval_harness.py \\
    --a-url http://127.0.0.1:8110 --a-label main-baseline \\
    --b-url http://127.0.0.1:8120 --b-label slim-harness \\
    [--auth user:pass] [--only lamps-now,sun-shade] [--out data/eval_harness/run1] [--spend]
"""

from __future__ import annotations

import argparse
import base64
import http.cookiejar
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

CENTRE_CONTEXT = {
    "map_view": {"center": [33.3607, 35.1705], "zoom": 14.5},
    "user_location": {"lat": 35.1705, "lon": 33.3607, "source": "eval", "accuracy_m": 10},
}

MODEL_PRICES: dict[str, tuple[float, float, float, float, float]] = {
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50, 4.00),
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00, 8.00),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125, 0.20),
    "claude-fable-5-2": (8.00, 40.00, 0.20, 10.00, 16.00),
}

DASHES = ("\u2014", "\u2013")


@dataclass(frozen=True)
class EvalQuestion:
    id: str
    ask: str
    domain: str
    expect_tools_any: tuple[str, ...] = ()
    expect_layer: bool = False
    expect_layer_style: str | None = None
    expect_chart: bool = False
    no_chart: bool = False
    expect_ids: bool = False
    expect_regex: str | None = None
    spoken: bool = False
    follows: str | None = None


SUITE: tuple[EvalQuestion, ...] = (
    EvalQuestion(
        id="lamps-now",
        ask="How many street lights are on right now?",
        domain="city (core)",
        expect_tools_any=("city_overview", "find_devices"),
        no_chart=True,
        expect_regex=r"\d",
    ),
    EvalQuestion(
        id="parking-near-me",
        ask="Where can I park near Eleftheria Square?",
        domain="facilities / city",
        expect_tools_any=("find_parking", "find_devices"),
        expect_layer=True,
    ),
    EvalQuestion(
        id="traffic-compare",
        ask="Compare foot traffic on Ledras and Makariou today hour by hour.",
        domain="city (deferred)",
        expect_tools_any=("get_traffic",),
        expect_layer=True,
        expect_layer_style="columns_3d",
        expect_chart=True,
    ),
    EvalQuestion(
        id="dangerous-3d",
        ask="Show the five tallest dangerous buildings in Nicosia in 3D.",
        domain="buildings (deferred)",
        expect_tools_any=("find_dangerous_buildings",),
        expect_layer=True,
        expect_layer_style="buildings_3d",
        expect_ids=True,
    ),
    EvalQuestion(
        id="bus-departures",
        ask="Are the buses running on time right now?",
        domain="mobility (deferred)",
        expect_tools_any=("get_buses",),
        expect_layer=True,
    ),
    EvalQuestion(
        id="sun-shade",
        ask="Where is the shade around Eleftheria Square at 15:00 in July?",
        domain="environment (deferred)",
        expect_tools_any=("sun_and_shade",),
        expect_layer=True,
        expect_chart=True,
    ),
    EvalQuestion(
        id="history-usual",
        ask="How full is parking on Makariou on weekday evenings compared with usual?",
        domain="memory (deferred)",
        expect_tools_any=("query_history",),
        expect_chart=True,
    ),
    EvalQuestion(
        id="safer-walk",
        ask="Plan a safe walk from Eleftheria Square to Famagusta Gate avoiding dangerous buildings.",
        domain="routes (core)",
        expect_tools_any=("plan_route",),
        expect_layer=True,
    ),
    EvalQuestion(
        id="hazards-check",
        ask="Have there been any earthquakes near Nicosia this month?",
        domain="hazards (deferred)",
        expect_tools_any=("get_hazards",),
    ),
    EvalQuestion(
        id="tonight-pharmacies",
        ask="Which pharmacies are on overnight duty tonight in Nicosia?",
        domain="tonight (deferred)",
        expect_tools_any=("whats_on_tonight",),
        expect_regex=r"\d{2,}",
    ),
    EvalQuestion(
        id="spoken-air",
        ask="Is the air quality okay right now?",
        domain="spoken (voice)",
        expect_tools_any=("city_overview", "find_devices", "environment_surface", "measured_stations"),
        spoken=True,
    ),
    EvalQuestion(
        id="followup-walk",
        ask="Walk me from Eleftheria Square to the closest one.",
        domain="multi-turn warm cache",
        expect_tools_any=("plan_route",),
        expect_layer=True,
        follows="parking-near-me",
    ),
)


@dataclass
class TurnOutcome:
    question_id: str
    server_label: str
    conversation_id: str | None = None
    model: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read: int = 0
    cache_write: int = 0
    cache_write_1h: int = 0
    cache_write_5m: int = 0
    estimated_usd: float = 0.0
    ttft_ms: int | None = None
    total_ms: int = 0
    steps: int = 0
    tools_called: list[str] = field(default_factory=list)
    tool_searches: int = 0
    tool_errors: list[str] = field(default_factory=list)
    layers: list[dict[str, Any]] = field(default_factory=list)
    charts: list[str] = field(default_factory=list)
    follow_ups: dict[str, Any] = field(default_factory=dict)
    text: str = ""
    errors: list[str] = field(default_factory=list)
    checks_passed: bool = False
    check_failures: list[str] = field(default_factory=list)


def estimate_usd(
    model: str,
    *,
    input_tokens: int,
    output_tokens: int,
    cache_read: int,
    cache_write: int,
    cache_write_1h: int = 0,
    cache_write_5m: int = 0,
) -> float:
    prices = next((p for prefix, p in MODEL_PRICES.items() if model.startswith(prefix)),
                  MODEL_PRICES["claude-sonnet-5-5"])
    in_p, out_p, read_p, w5_p, w1h_p = prices
    if cache_write_1h == 0 and cache_write_5m == 0 and cache_write > 0:
        cache_write_5m = cache_write
    return (
        input_tokens * in_p
        + output_tokens * out_p
        + cache_read * read_p
        + cache_write_5m * w5_p
        + cache_write_1h * w1h_p
    ) / 1_000_000.0


def parse_sse_events(lines: list[str]) -> list[dict[str, Any]]:
    """Parse SSE `data: ...` lines into event dicts."""
    events: list[dict[str, Any]] = []
    for raw in lines:
        line = raw.rstrip("\r\n")
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if not payload:
            continue
        try:
            obj = json.loads(payload)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            events.append(obj)
    return events


def evaluate_checks(q: EvalQuestion, outcome: TurnOutcome) -> tuple[bool, list[str]]:
    """Run automated qualitative & behavioral checks on a turn outcome."""
    failures: list[str] = []
    if outcome.errors:
        failures.append(f"stream_errors={outcome.errors}")
    if outcome.tool_errors:
        failures.append(f"tool_errors={outcome.tool_errors}")
    if q.expect_tools_any and not any(t in outcome.tools_called for t in q.expect_tools_any):
        failures.append(f"missing_tool_any={list(q.expect_tools_any)} got={outcome.tools_called}")
    if q.expect_layer and not outcome.layers:
        failures.append("missing_map_layer")
    if q.expect_layer_style and not any(l.get("style") == q.expect_layer_style for l in outcome.layers):
        failures.append(
            f"missing_layer_style={q.expect_layer_style} got={[l.get('style') for l in outcome.layers]}"
        )
    if q.expect_chart and not outcome.charts:
        failures.append("missing_chart")
    if q.no_chart and outcome.charts:
        failures.append(f"unexpected_chart={outcome.charts}")
    if q.expect_ids and not re.search(r"\b[A-Z]{1,4}-?\d+\b", outcome.text):
        failures.append("missing_entity_id")
    if q.expect_regex and not re.search(q.expect_regex, outcome.text, re.IGNORECASE):
        failures.append(f"missing_regex={q.expect_regex!r}")
    for dash in DASHES:
        if dash in outcome.text:
            failures.append("contains_em_or_en_dash")
            break
    if q.spoken:
        if any(m in outcome.text for m in ("**", "##", "```", "| ")):
            failures.append("spoken_contains_markdown")
        sentences = [s for s in re.split(r"[.!?]+(?:\s|$)", outcome.text.strip()) if s.strip()]
        if len(sentences) > 4:
            failures.append(f"spoken_too_long_sentences={len(sentences)}")
    if not outcome.text.strip():
        failures.append("empty_text")
    return len(failures) == 0, failures


def build_opener(base_url: str, auth: str | None) -> tuple[urllib.request.OpenerDirector, dict[str, str]]:
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    headers: dict[str, str] = {}
    if auth:
        token = base64.b64encode(auth.encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {token}"
        if ":" in auth:
            user, _, pw = auth.partition(":")
            body = urllib.parse.urlencode({"username": user, "password": pw, "next": "/"}).encode("utf-8")
            req = urllib.request.Request(
                f"{base_url.rstrip('/')}/login",
                data=body,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                method="POST",
            )
            try:
                with opener.open(req, timeout=15):
                    pass
            except urllib.error.HTTPError:
                pass
    return opener, headers


def check_health(base_url: str, opener: urllib.request.OpenerDirector, headers: dict[str, str]) -> dict[str, Any]:
    req = urllib.request.Request(f"{base_url.rstrip('/')}/healthz", headers=headers)
    with opener.open(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_question(
    base_url: str,
    label: str,
    q: EvalQuestion,
    opener: urllib.request.OpenerDirector,
    headers: dict[str, str],
    conversation_id: str | None = None,
    timeout_s: float = 180.0,
) -> TurnOutcome:
    ctx = dict(CENTRE_CONTEXT)
    if q.spoken:
        ctx["spoken"] = {"language": "en"}
    payload = {
        "message": q.ask,
        "conversation_id": conversation_id,
        "context": ctx,
    }
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={**headers, "Content-Type": "application/json", "Accept": "text/event-stream"},
        method="POST",
    )
    outcome = TurnOutcome(question_id=q.id, server_label=label, conversation_id=conversation_id)
    t0 = time.monotonic()
    text_parts: list[str] = []
    with opener.open(req, timeout=timeout_s) as resp:
        for raw in resp:
            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if not data_str:
                continue
            ev = json.loads(data_str)
            etype = ev.get("type")
            if etype == "conversation":
                outcome.conversation_id = ev.get("id")
            elif etype == "text":
                if outcome.ttft_ms is None:
                    outcome.ttft_ms = int((time.monotonic() - t0) * 1000)
                text_parts.append(ev.get("text") or "")
            elif etype == "tool_start":
                name = ev.get("name") or ""
                if name == "tool_search_tool_bm25":
                    outcome.tool_searches += 1
                else:
                    outcome.tools_called.append(name)
            elif etype == "tool_end":
                if ev.get("ok") is False:
                    outcome.tool_errors.append(f"{ev.get('name')}: {ev.get('summary')}")
            elif etype == "ui":
                action = ev.get("action")
                if action == "show_layer" and isinstance(ev.get("layer"), dict):
                    outcome.layers.append({
                        "ref": ev["layer"].get("ref"),
                        "style": ev["layer"].get("style"),
                        "count": ev["layer"].get("count"),
                    })
                elif action in ("chart", "visual"):
                    outcome.charts.append(str(ev.get("title") or action))
            elif etype == "follow_ups":
                outcome.follow_ups = {k: v for k, v in ev.items() if k != "type"}
            elif etype == "usage":
                outcome.steps += 1
                outcome.input_tokens += int(ev.get("input") or 0)
                outcome.output_tokens += int(ev.get("output") or 0)
                outcome.cache_read += int(ev.get("cache_read") or 0)
                outcome.cache_write += int(ev.get("cache_write") or 0)
                outcome.cache_write_1h += int(ev.get("cache_write_1h") or 0)
                outcome.cache_write_5m += int(ev.get("cache_write_5m") or 0)
                if ev.get("model"):
                    outcome.model = str(ev["model"])
            elif etype == "error":
                outcome.errors.append(str(ev.get("message") or "error"))
            elif etype == "done":
                break
    outcome.total_ms = int((time.monotonic() - t0) * 1000)
    outcome.text = "".join(text_parts)
    outcome.estimated_usd = estimate_usd(
        outcome.model,
        input_tokens=outcome.input_tokens,
        output_tokens=outcome.output_tokens,
        cache_read=outcome.cache_read,
        cache_write=outcome.cache_write,
        cache_write_1h=outcome.cache_write_1h,
        cache_write_5m=outcome.cache_write_5m,
    )
    outcome.checks_passed, outcome.check_failures = evaluate_checks(q, outcome)
    return outcome


def run_suite(
    base_url: str,
    label: str,
    questions: list[EvalQuestion],
    auth: str | None,
) -> list[TurnOutcome]:
    opener, headers = build_opener(base_url, auth)
    health = check_health(base_url, opener, headers)
    if not health.get("ok"):
        raise RuntimeError(f"{label} /healthz failed: {health}")
    conv_by_qid: dict[str, str] = {}
    outcomes: list[TurnOutcome] = []
    for q in questions:
        cid = conv_by_qid.get(q.follows) if q.follows else None
        out = run_question(base_url, label, q, opener, headers, conversation_id=cid)
        if out.conversation_id:
            conv_by_qid[q.id] = out.conversation_id
        outcomes.append(out)
        status = "PASS" if out.checks_passed else f"FAIL ({'; '.join(out.check_failures)})"
        print(
            f"[{label}] {q.id:20s} {status} | ${out.estimated_usd:.4f} | "
            f"in={out.input_tokens} cr={out.cache_read} cw={out.cache_write} out={out.output_tokens} | "
            f"{out.total_ms}ms | tools={out.tools_called}",
            flush=True,
        )
    return outcomes


def _pct_delta(a: float, b: float) -> str:
    if a == 0:
        return "n/a"
    return f"{((b - a) / a) * 100:+.1f}%"


def render_markdown(
    a_label: str,
    a_url: str,
    a_outcomes: list[TurnOutcome],
    b_label: str,
    b_url: str,
    b_outcomes: list[TurnOutcome],
) -> str:
    def agg(rows: list[TurnOutcome]) -> dict[str, Any]:
        n = max(1, len(rows))
        ttfts = [r.ttft_ms for r in rows if r.ttft_ms is not None]
        return {
            "pass": sum(1 for r in rows if r.checks_passed),
            "total": len(rows),
            "usd": sum(r.estimated_usd for r in rows),
            "in": sum(r.input_tokens for r in rows),
            "out": sum(r.output_tokens for r in rows),
            "cr": sum(r.cache_read for r in rows),
            "cw": sum(r.cache_write for r in rows),
            "cw1h": sum(r.cache_write_1h for r in rows),
            "cw5m": sum(r.cache_write_5m for r in rows),
            "ms_avg": sum(r.total_ms for r in rows) / n,
            "ttft_avg": (sum(ttfts) / len(ttfts)) if ttfts else 0.0,
            "steps": sum(r.steps for r in rows),
            "searches": sum(r.tool_searches for r in rows),
        }

    aa = agg(a_outcomes)
    bb = agg(b_outcomes)
    lines = [
        f"# Harness A/B Evaluation: `{a_label}` vs `{b_label}`",
        "",
        f"- **Generated:** {datetime.now().isoformat(timespec='seconds')}",
        f"- **A (`{a_label}`):** `{a_url}`",
        f"- **B (`{b_label}`):** `{b_url}`",
        "",
        "## Aggregate Summary",
        "",
        f"| Metric | {a_label} | {b_label} | Delta |",
        "| --- | ---: | ---: | ---: |",
        f"| Behavioral checks passed | {aa['pass']}/{aa['total']} | {bb['pass']}/{bb['total']} | {bb['pass'] - aa['pass']:+d} |",
        f"| Total estimated USD | ${aa['usd']:.4f} | ${bb['usd']:.4f} | {_pct_delta(aa['usd'], bb['usd'])} |",
        f"| Avg USD per turn | ${aa['usd']/max(1, aa['total']):.4f} | ${bb['usd']/max(1, bb['total']):.4f} | {_pct_delta(aa['usd'], bb['usd'])} |",
        f"| Uncached input tokens | {aa['in']:,} | {bb['in']:,} | {_pct_delta(aa['in'], bb['in'])} |",
        f"| Cache write tokens | {aa['cw']:,} | {bb['cw']:,} (1h: {bb['cw1h']:,}, 5m: {bb['cw5m']:,}) | {_pct_delta(aa['cw'], bb['cw'])} |",
        f"| Cache read tokens | {aa['cr']:,} | {bb['cr']:,} | {_pct_delta(aa['cr'], bb['cr'])} |",
        f"| Output tokens | {aa['out']:,} | {bb['out']:,} | {_pct_delta(aa['out'], bb['out'])} |",
        f"| Avg TTFT (ms) | {aa['ttft_avg']:.0f} | {bb['ttft_avg']:.0f} | {_pct_delta(aa['ttft_avg'], bb['ttft_avg'])} |",
        f"| Avg turn latency (ms) | {aa['ms_avg']:.0f} | {bb['ms_avg']:.0f} | {_pct_delta(aa['ms_avg'], bb['ms_avg'])} |",
        f"| Total LLM steps | {aa['steps']} | {bb['steps']} | {bb['steps'] - aa['steps']:+d} |",
        f"| BM25 tool searches | {aa['searches']} | {bb['searches']} | {bb['searches'] - aa['searches']:+d} |",
        "",
        "## Per-Question Quantitative Comparison",
        "",
        f"| Question | {a_label} Model | {b_label} Model | {a_label} Status | {b_label} Status | {a_label} USD | {b_label} USD | Cost Δ | {a_label} ms | {b_label} ms |",
        "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    b_map = {r.question_id: r for r in b_outcomes}
    for a in a_outcomes:
        b = b_map[a.question_id]
        lines.append(
            f"| `{a.question_id}` | `{a.model or '-'}` | `{b.model or '-'}` | "
            f"{'PASS' if a.checks_passed else 'FAIL'} | "
            f"{'PASS' if b.checks_passed else 'FAIL'} | ${a.estimated_usd:.4f} | "
            f"${b.estimated_usd:.4f} | {_pct_delta(a.estimated_usd, b.estimated_usd)} | "
            f"{a.total_ms} | {b.total_ms} |"
        )
    lines += ["", "## Qualitative Side-by-Side Comparison", ""]
    q_map = {q.id: q for q in SUITE}
    for a in a_outcomes:
        b = b_map[a.question_id]
        q = q_map[a.question_id]
        lines += [
            f"### `{a.question_id}` ({q.domain})",
            f"> {q.ask}",
            "",
            f"- **{a_label}:** {'PASS' if a.checks_passed else 'FAIL ' + str(a.check_failures)} | "
            f"tools=`{a.tools_called}` | layers=`{a.layers}` | charts=`{a.charts}` | "
            f"USD=`${a.estimated_usd:.4f}` | `{a.total_ms}ms`",
            f"- **{b_label}:** {'PASS' if b.checks_passed else 'FAIL ' + str(b.check_failures)} | "
            f"tools=`{b.tools_called}` (searches={b.tool_searches}) | layers=`{b.layers}` | "
            f"charts=`{b.charts}` | USD=`${b.estimated_usd:.4f}` | `{b.total_ms}ms`",
            "",
            f"**{a_label} answer:**",
            "",
            a.text.strip() or "_(empty)_",
            "",
            f"**{b_label} answer:**",
            "",
            b.text.strip() or "_(empty)_",
            "",
        ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="A/B evaluate two chatbot servers.")
    parser.add_argument("--a-url", default="http://127.0.0.1:8110")
    parser.add_argument("--a-label", default="main-baseline")
    parser.add_argument("--b-url", default="http://127.0.0.1:8120")
    parser.add_argument("--b-label", default="slim-harness")
    parser.add_argument("--auth", default=None, help="Optional user:password for guarded servers.")
    parser.add_argument("--only", default=None, help="Comma-separated question IDs to run.")
    parser.add_argument("--out", default=None, help="Output directory (default data/eval_harness/<ts>).")
    parser.add_argument("--spend", action="store_true", help="Actually call /api/chat and spend API credit.")
    args = parser.parse_args(argv)

    selected = list(SUITE)
    if args.only:
        want = {x.strip() for x in args.only.split(",") if x.strip()}
        needed_parents = {q.follows for q in SUITE if q.id in want and q.follows}
        want |= needed_parents
        selected = [q for q in SUITE if q.id in want]
        if not selected:
            print(f"No matching question IDs in {sorted(want)}", file=sys.stderr)
            return 2

    if not args.spend:
        print(f"Dry run ({len(selected)} questions). Pass --spend to call {args.a_url} and {args.b_url}:")
        for q in selected:
            follow = f" (follows {q.follows})" if q.follows else ""
            print(f"  - {q.id:20s} [{q.domain}]{follow}: {q.ask}")
        return 0

    out_dir = Path(args.out or f"data/eval_harness/{datetime.now():%Y%m%d_%H%M%S}")
    out_dir.mkdir(parents=True, exist_ok=True)
    a_outcomes = run_suite(args.a_url, args.a_label, selected, args.auth)
    b_outcomes = run_suite(args.b_url, args.b_label, selected, args.auth)

    payload = {
        "a": {"label": args.a_label, "url": args.a_url, "outcomes": [o.__dict__ for o in a_outcomes]},
        "b": {"label": args.b_label, "url": args.b_url, "outcomes": [o.__dict__ for o in b_outcomes]},
    }
    (out_dir / "results.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    report = render_markdown(args.a_label, args.a_url, a_outcomes, args.b_label, args.b_url, b_outcomes)
    (out_dir / "report.md").write_text(report, encoding="utf-8")
    print(f"\nWrote {out_dir / 'results.json'} and {out_dir / 'report.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
