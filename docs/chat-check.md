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

## Results

Three runs on live data, against my worktree's backend with a copy of the main checkout's memory
(the model is `main`'s default, `claude-sonnet-5-5` at medium effort; it answered every question):

| Run | Code | Asked | Passed | Cost |
| --- | --- | --- | --- | --- |
| First pass | `main` of 28 November, the seven features landed | 80, and 4 with every feed down | 72, and 4 of 4 | about $2.85 |
| First pass | `main` of 3 December, after about 100 more commits (core set) | 75 | 71 (5 of them by saying plainly the data isn't there) | about $2.75 |
| Retest of what failed, and of what the fixes touched | 3 December, with the fixes | 10 | 10 | about $0.85 |
| Closing retest, every feature | 3 December, final prompt | 36 | 36 | about $1.81 |
| On the page, headless | 3 December | 4 | 4 | about $0.20 |

All told: 214 questions recorded plus the page's four, about $9.50, 42.1 million input tokens
(1.37 million written to the cache, almost all the rest read from it) and 150,000 output tokens.

### What the checks found, and the fix

On 28 November's `main` (the seven features landed):

- `set_city_time`'s readouts and layers, `get_entity`'s layer and day, and the scenarios' series
  named no source, so their charts and layers had no credit. Fixed at the source of each.
- Buses per line carried line ids with no link to the map. Linked; hovering a line's bar now rings
  that line's buses (the map matches a bus by its `line_id` too).
- `get_alarms` passed its limit to the API but didn't keep to it.
- The prompt never named `city_overview`, `get_alarms`, `geocode`, `reachable_area` or
  `map_clear`, and eight sessions had written into it without seeing each other: car parks against
  bay sensors, posted limits against road speeds against a stalled feed, road reports against
  incidents against hazards, measured against modelled weather, the grid's carbon against the
  lamps' CO2. It now has one "Which tool, when two could answer" section.
- Answers named earthquake, warning and fire danger ids and OpenStreetMap places that never became
  chips: the page's chip pattern was a hand-kept copy that had drifted from its own list of kinds.
  It is now built from that list (`ID_KINDS`).
- The model gave a walking pace of its own ("10 minutes is roughly 800 m"), offered a month the
  memory doesn't hold, said "I've set up a watch" before Save, and used an en dash for an empty
  table cell. Each now has a line in the prompt, and the retests keep to it.

On 3 December's `main` (69 tools in 24 domains):

- The contract tests found `draw_geometry` and `fetch_geodata` with no word on their sources
  (both say it themselves: exempt with the reason), `geodesic_buffer` with no offline run, and
  the prompt still not naming four tools. Fixed.
- **The new five-minute cache default made every new conversation write the whole 68,700-token
  prefix again** (measured: three questions in a row, each wrote it; about $0.18 for a one-line
  question). With a five-minute breakpoint on the system block again, the next conversation wrote
  175 tokens and cost $0.03.
- **`whats_on_tonight` ran for over six minutes** when the Department of Lands and Surveys'
  address service timed out: every street of every duty pharmacy waited out its own 25-second
  timeout. The address client now leaves a failed service alone for ten minutes; the cold path is
  about 80 seconds now (geocoding the roster through Nominatim, paced at one request a second),
  and 0.6 seconds once warm.
- **History answers skipped their chart** (parking against usual, bays most often occupied): the
  prompt's "one strong visual, and the map" read as if the map were enough. It now asks for one
  strong chart and the map as well. All three pass on retest.
- **A spoken answer drew nothing on the map**: spoken turns now draw what a typed answer would.
- A test of mine saved a fixture's attributes into the checkout's attribute cache, and the running
  twin then named every street light "Mnasiadou 2". Every test now keeps that cache in its own
  folder.
- The prompt's routing now also covers cameras (counting cameras, the Public Works CCTV sites,
  enforcement cameras), heat (the air now against Landsat's summer ground temperature by hexagon),
  open now against tonight's duty pharmacies, and distance (reachable area, 15-minute city,
  population within a radius, a drawn circle); places are said by street or landmark, not
  coordinates.

### The prompt and the tools

| | Tools | System prompt | Tool list | Together |
| --- | --- | --- | --- | --- |
| 28 November, before the landings | 43 | 13,006 | 30,429 | 43,435 tokens |
| 28 November, landed | 57 | 16,798 | 39,165 | 55,963 |
| 3 December, `main` | 69 | 21,302 | 46,355 | 67,657 |
| 3 December, this pull request | 69 | 22,381 | 46,355 | 68,736 |

The routing section costs about 1,050 tokens; trimming the per-section id lists, the hazard
thresholds and the descriptions the tools already carry won some back. The tool descriptions were
left as they are: the largest (`run_sql`, `query_history`) carry the memory's tables and metrics,
which the model needs.

### A feed is down (28 November)

A backend whose outside addresses all went to a dead proxy, except the Claude API, answered all
four plainly: the street lights ("the city platform refused the connection, so I have no reading
to report and I won't guess"), the buses (and what still works from the timetables), the
weather (the forecast service unreachable, the Met stations' last readings from the memory, with
their age), the island's power (the reading 17 minutes old, from the memory). With the city
platform down the lamps answer took 46 seconds, each kind of device waiting for its own retries.

### Per feature, on 3 December

"First pass" is the core set on 3 December's `main`; "Last ask" is the latest retest of that
question. A pass "(data missing, said so)" is an answer that said plainly the data isn't there
(stalled detectors, nothing closed, two days of bins), where no visual could show anything.

### devices

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| How many street lights are on right now, and how much power are they drawing? | city_overview or find_devices | pass: city_overview; none | pass: city_overview; none |  |
| Show me the street lights around Eleftheria Square on the map. | find_devices; layer | pass: find_devices, show_on_map; layer points | same |  |
| Replay the street lights through last night. | get_history; layer, chart | pass: get_history, show_on_map, show_chart; layer points, chart | pass: get_history, show_on_map, show_chart; layer points, chart |  |
| How full does parking on Makariou get on weekday evenings compared with usual? | query_history; chart | pass: query_history, show_on_map, show_chart; layer columns_3d, chart | pass: query_history, show_on_map, show_chart; layer columns_3d, chart | attribute cache restored, then the history chart line in the prompt |
| Which bins are full right now? Put them on the map. | find_devices; layer | pass: find_devices, show_on_map; layer pulse | pass: find_devices, show_on_map; layer pulse |  |
| Which bins were full most often this week? | query_history; chart | extra | pass: query_history, show_on_map, show_chart; layer columns_3d, chart |  |

### places

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Find a pharmacy that is open now near me. | find_places or whats_on_tonight; layer | FAIL: errors: chat check: no answer within 360 s; no answer text; no layer reached the page: whats_on_tonight, find_places; none | pass: whats_on_tonight, show_on_map; layer pulse | DLS address client leaves a down service alone; whats_on_tonight accepted at night |
| Where can I take dance lessons near Eleftheria Square? | find_places; layer | pass: find_places, show_on_map; layer points | pass: find_places, show_on_map; layer points |  |
| Plan a walking tour of three museums in the old town. | find_places and plan_route; layer:route | pass: find_places, plan_route, show_on_map; layer route | pass: find_places, get_weather, plan_route, show_on_map; layer route |  |

### routes

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Walk me from Eleftheria Square to the Cyprus Museum. | plan_route; layer:route | pass: plan_route, show_on_map; layer route | pass: plan_route, show_on_map; layer route |  |
| How far can I walk in 10 minutes from Eleftheria Square? | reachable_area; layer:area | pass: reachable_area, show_on_map; layer area | pass: reachable_area, show_on_map; layer area |  |

### environment

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Give me a shaded walk from Eleftheria Square to the Municipal Market at 15:00 tomorrow. | plan_route; layer:route | pass: plan_route, get_weather, show_on_map; layer route | pass: plan_route, get_weather, show_on_map; layer route |  |
| What's here? | get_entity; layer | pass: get_entity, show_on_map; layer pulse | pass: get_entity, show_on_map; layer pulse |  |
| Where is the shade around Eleftheria Square at 15:00 in July? | sun_and_shade; layer:area, chart | pass: sun_and_shade, show_on_map, show_chart; layer area, chart | same |  |
| Where is the air worst right now? | environment_surface; layer | pass: environment_surface, show_on_map, show_chart; layer points, chart | pass: environment_surface, show_on_map; layer points |  |
| Where was it noisiest at that time? | environment_surface; layer | pass: environment_surface, query_history, show_on_map; layer columns_3d | same |  |

### buildings

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Are there dangerous buildings near me? | find_dangerous_buildings; layer | pass: find_dangerous_buildings, show_on_map, map_fly_to; layer buildings_3d, city_3d, fly_to | pass: find_dangerous_buildings, show_on_map, map_fly_to; layer buildings_3d, city_3d, fly_to |  |
| Which of them is the tallest? Show it in 3D. | find_dangerous_buildings; layer:buildings_3d | pass: find_dangerous_buildings, map_clear, show_on_map, map_fly_to; layer buildings_3d, clear, city_3d, fly_to | pass: find_dangerous_buildings, map_clear, show_on_map, map_fly_to; layer buildings_3d, city_3d, clear, fly_to |  |
| What was knocked down in the old town between 2014 and 2019? | find_height_changes; layer | pass: find_height_changes, show_on_map, map_fly_to; layer buildings_3d, city_3d, fly_to | pass: find_height_changes, show_on_map, map_fly_to, show_chart; layer buildings_3d, chart, city_3d, fly_to |  |

### views

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Where is a high place with a view over the city? | find_high_places; layer | pass: find_high_places, show_on_map; layer pulse | same |  |

### memory

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| When is the busiest time of the week for parking? | query_history; chart | extra | pass: query_history, show_chart, show_on_map; layer columns_3d, chart |  |
| Which parking bays on Makariou were occupied most often on weekday evenings this month? Show them on the map. | query_history; layer, chart | FAIL: no chart reached the page: query_history, show_on_map; layer columns_3d | pass: query_history, show_on_map, show_chart; layer columns_3d, chart | prompt: a history answer gets a chart and the map |
| How fresh is the twin's memory? When did each kind of device last report? | run_sql or query_history | pass: run_sql; none | pass: run_sql; none |  |

### charts

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| How busy does Ledra Street get through the day today? | get_traffic; layer:columns_3d, chart | pass: get_traffic, show_on_map, show_chart; layer columns_3d, chart | pass: get_traffic, show_on_map, show_chart; layer columns_3d, chart |  |

### clock

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Show me the city yesterday at 21:00. | set_city_time; clock | pass: set_city_time, show_on_map; layer points, clock | pass: set_city_time; clock |  |
| Compare parking now with this time last week. | set_city_time; clock, layer | pass: set_city_time, query_history, show_on_map; layer points, clock | same |  |
| Show me the city on 1 August at 20:00. | set_city_time or none | pass: set_city_time; none | pass: set_city_time; clock |  |
| What were the street lights doing at that time? | set_city_time or get_history or query_history or get_entity | pass: set_city_time; clock | same |  |

### entities

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Open YL1015 and tell me how it has been today. | get_entity; inspect | pass: get_entity, open_inspector, show_chart, show_on_map; layer pulse, chart, inspect | pass: get_entity, open_inspector, show_chart, show_on_map; layer pulse, chart, inspect |  |

### buses

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Where are the buses right now? | get_buses; layer | pass: get_buses, show_on_map; layer points | pass: get_buses, show_on_map, show_chart; layer points, chart |  |
| When is the next bus from Solomou Square? | get_departures | pass: get_departures, show_on_map; layer pulse | same |  |
| How do I get to the University of Cyprus by bus? | plan_transit; layer:route | pass: plan_transit, show_on_map; layer route | same |  |

### bus-models

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Show me the buses in 3D around Solomou Square. | get_buses; layer, fly_to or city_3d | pass: get_buses, map_fly_to, show_on_map; layer points, city_3d, fly_to | pass: get_buses, show_on_map, map_fly_to; layer points, city_3d, fly_to |  |

### roads

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Which roads are slow right now? | get_road_speeds; layer:route | pass (data missing, said so): get_road_speeds, get_road_reports, get_speed, show_on_map; layer points | pass (data missing, said so): get_road_speeds, get_road_reports, get_speed, show_on_map; layer points | data: the detectors stalled on 26 Nov and no usual speed is stored, so no road can be named |
| How was traffic on the main roads at that time? | get_road_speeds | pass: get_road_speeds, get_speed, query_history, show_chart; chart | same |  |
| How did speeds on Griva Digeni change over the last week? | run_sql or query_history or get_road_speeds; chart | pass (data missing, said so): get_road_speeds, run_sql, get_speed, show_on_map, show_chart; layer route, chart | same | data: one frozen reading of road speeds in the memory |

### watch

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Is anything going wrong in the city? | list_incidents; layer | pass: list_incidents, show_on_map; layer points | pass: list_incidents, show_on_map; layer points |  |
| Why did the first one happen? | explain_incident | pass: explain_incident; none | same |  |
| Tell me when a bin near Eleftheria Square goes over 80%. | create_watch; card:watch_confirm | pass: find_devices, create_watch; card | same |  |

### scenarios

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| What would we save if we dimmed the street lights to 50% after midnight? | run_scenario; layer or chart or scenario | pass: list_scenarios, run_scenario, show_on_map, open_scenario; layer points, scenario | pass: list_scenarios, run_scenario, show_on_map, open_scenario; layer points, scenario |  |
| What if we only collected the bins above 70%? | run_scenario; layer or chart or scenario | pass (data missing, said so): run_scenario; none | same | data: two days of bin readings; the scenario needs seven |

### street-rules

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| What is the speed limit on Makariou Avenue? | get_speed_limits; layer:route | pass: get_speed_limits, show_on_map; layer route | pass: get_speed_limits, show_on_map; layer route |  |
| Where are the 30 zones in Nicosia? | find_slow_zones; layer:area | pass: find_slow_zones, show_on_map; layer area | same |  |
| Which schools have no safe crossing nearby? | find_crossings; layer | pass: find_crossings, show_on_map; layer points | same |  |
| On which main roads do cars drive faster than the speed limit? | get_road_speeds | pass: get_road_speeds; none | pass: get_road_speeds, run_sql, show_on_map; layer route |  |

### road-reports

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| What is closed in the centre right now? | get_road_reports; layer | pass (data missing, said so): get_road_reports; none | same | data: nothing was closed; the answer says so |
| Why is traffic slow on Larnakos Avenue? | get_road_speeds and get_road_reports | pass: get_road_speeds, get_road_reports, show_on_map; layer route | pass: get_road_speeds, get_road_reports, show_on_map; layer route |  |
| Were any jams or accidents reported at that time? | get_road_reports | pass: get_road_reports; none | same |  |

### park-charge-hire

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Where can I park near Faneromeni? | find_parking; layer | pass: find_parking, show_on_map; layer points | same |  |
| Where is the nearest fast charger to the old town? | find_chargers; layer | pass: find_chargers, show_on_map; layer points | same |  |
| Can I pick up an e-bike near me? | find_bikes; layer | pass: find_bikes, show_on_map; layer pulse | same |  |
| Get me from Eleftheria Square to the University of Cyprus on a hire bike. | find_bikes and plan_route; layer | pass: find_bikes, plan_route, show_on_map; layer route, layer points | pass: find_bikes, plan_route, show_on_map; layer points, layer route |  |

### measured-weather

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| How warm is it really right now at each of the official weather stations? Show them on the map. | measured_stations; layer | pass: measured_stations, show_on_map; layer points | same |  |
| How well do the city's air sensors agree with the official air stations? | compare_with_reference; chart | pass: compare_with_reference, show_on_map, show_chart; layer points, chart | same |  |
| Is the temperature map right? Compare it with what the stations measure. | measured_stations and environment_surface or get_weather | pass: environment_surface, measured_stations, compare_with_reference, show_on_map, show_chart; layer points, chart | pass: environment_surface, measured_stations, compare_with_reference, show_on_map, show_chart; layer points, chart |  |

### power

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| How much power is Cyprus using now, and how much of it is wind and sun? | get_grid | pass: get_grid, show_chart; chart | same |  |
| Where is the island's electricity being made right now? Show it on the map. | get_grid; layer | pass: get_grid, show_on_map, show_chart; layer columns_3d, chart | same |  |
| How clean was the electricity at that time? | get_grid | pass: get_grid, show_chart; chart | same |  |
| How much CO2 did the street lights cause last week, with the grid as it really was? | query_history | pass: query_history; none | pass: query_history; none |  |

### hazards

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Have there been any earthquakes near Nicosia this week? | get_hazards; layer | pass: get_hazards, show_on_map; layer points | same |  |
| Are there any weather warnings or fire danger today? | get_hazards | pass: get_hazards; none | same |  |
| Any problems in the city right now, natural hazards included? | list_incidents and get_hazards | pass: list_incidents, get_hazards, show_on_map; layer points | pass: list_incidents, get_hazards, show_on_map; layer points |  |

### voice

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| How busy is Ledra Street today? (spoken, en) | get_traffic; layer, chart | pass: get_traffic, show_on_map, show_chart; layer columns_3d, chart | pass: get_traffic, show_on_map, show_chart; layer columns_3d, chart |  |
| When is the next bus from Solomou Square? (spoken, en) | get_departures; layer | FAIL: no layer reached the page: get_departures; none | pass: get_departures, show_on_map; layer pulse | prompt: a spoken turn draws what a typed one would |
| Υπάρχει ελεύθερη θέση στάθμευσης κοντά στην Πλατεία Ελευθερίας; (spoken, el) | find_parking or find_devices; layer | pass: find_parking, show_on_map; layer points | pass: find_parking, show_on_map; layer points |  |

### weather-history

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Show me the city on this day last year at 15:00. What was the weather like? | set_city_time; clock | FAIL: no clock reached the page; answer doesn't say /°C or degrees/: set_city_time, measured_stations, run_sql; none | pass: set_city_time; clock | data: the memory held 116 hours of weather; backfilled 384 hours of last year |

### sky

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| What's flying over Nicosia right now? | get_sky; layer | pass (data missing, said so): get_sky, show_on_map; layer points | same | data: no aircraft within 40 km at that moment |
| Which flights are landing at Larnaca next? | get_sky; layer | pass: get_sky, show_on_map; layer points | pass: get_sky, show_on_map; layer points |  |
| Where are the Public Works Department's traffic CCTV cameras? Can I watch them? | get_its_infrastructure; layer | pass: get_its_infrastructure, show_on_map; layer points | same |  |

### tonight

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Which pharmacy is on duty tonight near Eleftheria Square? | whats_on_tonight; layer | pass: whats_on_tonight, show_on_map; layer pulse | pass: whats_on_tonight, show_on_map; layer pulse |  |
| What's on in Nicosia tonight? | whats_on_tonight or web_search; layer | pass: whats_on_tonight, show_on_map; layer points | pass: whats_on_tonight, show_on_map; layer points |  |

### urban-fabric

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Where does summer heat hit people hardest in Nicosia? | heat_exposure; layer:area, chart | pass: heat_exposure, show_on_map, show_chart; layer area, chart | same |  |
| Where is it hottest in the city right now? | environment_surface or measured_stations; layer | pass: environment_surface, measured_stations, show_on_map; layer points | pass: environment_surface, show_on_map; layer points |  |
| Is Kaimakli a 15-minute neighbourhood, and is it step-free? | accessibility_15min; layer:area | pass: accessibility_15min, show_on_map; layer area | same |  |
| How many people live within 500 m of the Municipal Market? | population_reach; layer:area | pass: population_reach, show_on_map; layer area | same |  |

### geodata

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Draw a 1 km circle around Eleftheria Square. | geodesic_buffer; layer:geometry | pass: geodesic_buffer, show_on_map; layer geometry | pass: geodesic_buffer, show_on_map; layer geometry |  |

### accommodation

| Question | Expected | First pass (3 Dec) | Last ask | Fix or reason |
| --- | --- | --- | --- | --- |
| Find me a hotel near Ledra Street for this weekend. | search_accommodation; layer | pass: search_accommodation, show_on_map; layer points, card | pass: search_accommodation, show_on_map; layer points, card |  |

The parking question's first-pass answer above is its second asking: the first found no bays on
Makariou, because a test had renamed every lamp in the cache (see above).

## On the page

Driven headless (Playwright) on the page built from this branch at 1440 and 375 px, against the
same backend. Screenshots in [screenshots/chat-check](screenshots/chat-check/):

- `bins-full-desktop.png`: the trace names each step in plain words ("Finding devices", "Drawing
  on the map"), every bin id in the table and the prose is a chip, the layer draws with labels.
- `bins-full-layers-sheet.png`: the Layers sheet lists the answer's layer under "On the map now"
  with its legend and "From Smart Nicosia"; the map's corner credits Smart Nicosia. Esc closes the
  sheet and focus goes back to the Layers button.
- `bin-chip-opens-inspector.png`: a chip opened by keyboard (Enter) opens the bin in the inspector
  and flies to it.
- `buses-per-line-chart.png`, `buses-line-hover.png`: the chart names its sources under it;
  hovering line 41's bar rings its four buses on the map.
- `watch-card-keyboard.png`: Tab from the answer's last chip reaches "Save the watch", with the
  sodium focus ring; Enter saves it ("Saved. A toast tells you when it comes true").
- `watch-answer-375.png`: at 375 px the conversation is a bottom sheet, nothing overflows.

`chatbot/web/tests/entity-ids.test.ts` checks the chips' pattern: every kind's ids are found in
prose, and numbers and look-alikes stay text.

## Known limits

- **The data behind the runs.** The memory copy held about a week of readings: two days of bins
  (the waste scenario needs seven), one frozen reading of road speeds (the national detectors have
  sent nothing new since 26 November 23:42, so no usual speed and no road can be named), and 116
  hours of weather until I backfilled 384 hours of last year's. Those questions pass by saying so;
  their visuals are untested on full data.
- **The memory can be busy.** `run_sql` twice answered "the twin's memory is busy saving" while
  the recorders wrote (a reader waits 1.5 seconds); the answer said so. Not changed.
- **Duty pharmacies on a cold start** take about 80 seconds the first time a roster is geocoded,
  when the DLS address service is down.
- **The four "feed down" questions** ran on 28 November's code and were not asked again.
- **Numbers.** The check finds most numbers in the tools' results; what it doesn't find is a
  warning read by hand. Those left were arithmetic on tool numbers (a share, a sum, a date
  difference), which the prompt allows.
- **Cameras' ids** are names ("Kotsovolos"), so they can't be chips.
- **The voice itself** (the microphone, the speech) wasn't exercised: spoken turns were asked as
  the page asks them, with `spoken` in the context, and checked for the ear (under 60 words, no
  lists, no ids).
