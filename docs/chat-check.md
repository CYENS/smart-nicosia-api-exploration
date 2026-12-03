# The chat check

Status: 28 November and 3 December 2026. Does every feature of the twin work well with the chat?

"Works well" means: for a natural question about a feature the agent picks the right tool; the
tool returns a compact result with a `layer_ref` and a `data_ref` where the feature has them; the
right visual reaches the page (a map layer, a chart, a card, the clock, the inspector); every
number in the answer comes from a tool; the sources are named; ids in the answer become chips
that open the map; the trace names each tool in plain words; it follows the city clock; and when
the data is missing or frozen, the answer says so plainly.

Two instruments check it, one offline and free, one live and paid.

## The contract tests (offline, every run of `uv run pytest`)

`tests/test_tool_contracts.py` reads the whole registry, so a tool in a new domain module is
covered without being listed. For every tool:

- a name, a description of a sensible length with no em or en dash, and a strict schema
  (`additionalProperties: false`, a type on every property) that accepts an example and that
  `run_tool` uses to turn bad input away before the handler runs (an unknown field, a missing
  one, a wrong type);
- a label in `TOOL_LABELS` (`lib/chat.ts`) in plain words, and no label for a tool that doesn't
  exist;
- a `TOOL_SOURCES` entry, or an exemption with its reason (`NO_SOURCES`, `OWN_SOURCES` in
  `tests/tool_contracts.py`);
- every `ui` command the server sends is one the page handles (`lib/chat.ts`, the map engine's
  `applyMapUi`, or a registered turn card);
- some test runs it through `run_tool`;
- the system prompt is byte-for-byte stable (reloaded and rebuilt, no placeholders, not today's
  date), the domains keep their order (new ones at the end), the prompt names no tool that
  doesn't exist and gives every tool some guidance.

`tests/tool_contracts.py` is also a pytest plugin (`tests/conftest.py` loads it). It wraps every
handler in the registry, so every tool any test runs is checked as it returns:

- the result is compact (12,000 characters of JSON; wider for `run_sql`, `get_entity`,
  `explain_incident` and `list_scenarios`), and a successful one carries no `error`;
- every `layer_ref` and `data_ref` (and `layer_refs`, `data_refs`) is in the session store and
  names its sources (drawn geometry may say its provenance in words instead);
- rows that carry an `id` are linked to the map (rows that are moments of a series link through
  the time line instead), and a dataset linked by id shares ids with the layer the same call made;
- every `ui` command is one the page handles, a layer it shows is in the store, a chart has rows;
- the short summary the trace shows is plain words.

`tests/test_tool_runs.py` runs, on fixtures, the tools no other test ran through `run_tool`.

## The chat check (live, opt-in, spends API credit)

`tools/chat_check/chat_check.py` asks a running backend the questions in
`tools/chat_check/questions.toml` through `/api/chat`, as the page does (map view, the city
clock, a shared location, an open or attached thing, a spoken turn), records the stream, and
checks each answer. It asks nothing without `--spend`.

```bash
# The backend, with each tool's input and result added to the stream (off by default), and an
# hourly chat limit big enough for a check:
CHATBOT_PORT=8350 CHATBOT_TRACE_RESULTS=1 CHATBOT_CHAT_RATE_LIMIT=2000 uv run chatbot

uv run tools/chat_check/chat_check.py --base http://127.0.0.1:8350             # list only
uv run tools/chat_check/chat_check.py --base http://127.0.0.1:8350 --spend     # the core set
uv run tools/chat_check/chat_check.py --base ... --spend --only roads-slow,bus-where
uv run tools/chat_check/chat_check.py --base ... --spend --feature buses,roads
uv run tools/chat_check/chat_check.py --base ... --spend --failed-from data/chat_check/<run>
uv run tools/chat_check/chat_check.py --base ... --recheck data/chat_check/<run>  # no asking
uv run tools/chat_check/prompt_size.py    # the prompt and the tools in tokens (free)
```

Each run writes `data/chat_check/<run>/`: `results.jsonl` (one line per question), `results.md`
(a table), and `traces.jsonl` (the tools' full results, for `--recheck`).

What it checks, besides each question's own expectations (the tools, the visual, what the answer
must and must not say, the ids, the inputs a tool must get, such as `at` at a past moment):

- the turn ended without an error, and every tool has a label for the trace;
- every layer loads from `/api/layers` and names its sources; every chart arrives with rows and
  its sources; every `ui` command is one the page handles;
- no em or en dash; an id from a tool's result that appears in the answer is one the page turns
  into a chip (read from `ID_KINDS` in `lib/entities.ts`);
- every number in the answer is found in a tool's result or input, the tools' descriptions or the
  prompt's own rules (to the decimals said, in some unit, or as a rounded form of 100 or more);
  what isn't found is a warning to read by hand (a share or a difference is fine);
- a spoken turn stays under about 60 words, with no lists, tables, bold or ids;
- the tokens, the cache writes, the model that answered, and the cost.

`feeds_down.toml` asks a backend whose feeds are all down: every outside address goes to a dead
proxy except the Claude API, and it has its own copy of the memory:

```bash
COLLECTOR_DB=<a copy of the memory> CHATBOT_RECORD=0 CHATBOT_CITY_FILL=0 CHATBOT_PORT=8360 \
HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 \
NO_PROXY=api.anthropic.com,127.0.0.1,localhost uv run chatbot
```
