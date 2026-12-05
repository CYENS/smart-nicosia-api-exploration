# Smart Nicosia API Exploration

## Quick Start: Run in WSL2 (Windows)

1. **Prerequisites (one-time):**
   - Clone this repo on the **native WSL2 Linux filesystem** (e.g. `~/projects/smart-nicosia-api-exploration` or `~/smart-nicosia`, **not** under `/mnt/c/...`).
   - Enable systemd in `/etc/wsl.conf` (`[boot]\nsystemd=true`).
   - In **Docker Desktop for Windows**: enable **Use the WSL 2 based engine**, **Start Docker Desktop when you sign in to your computer**, and **Settings -> Resources -> WSL Integration** for your Ubuntu distro (e.g. `Ubuntu-26.04`).

2. **Configure `.env` (`chmod 600 .env`, never commit):**
   Copy [`.env.tunnel.example`](.env.tunnel.example) to `.env` and fill in `ANTHROPIC_API_KEY`, `CLOUDFLARE_TUNNEL_TOKEN`, optional `GOOGLE_MAPS_API_KEY` and `ELEVENLABS_API_KEY` (for voice/microphone), `CHATBOT_USERS`, `CHATBOT_SESSION_SECRET`, `CHATBOT_ADMIN_PASSWORD`, plus `COMPOSE_FILE=compose.tunnel.yaml`, `CHATBOT_COLLECT=1`, `CHATBOT_TRUST_PROXY=1`, and `CHATBOT_LOCAL_PORT=8000`.
   > **Important:** Single-quote `CHATBOT_USERS='user:scrypt$16384$8$1$...'` so neither Docker Compose nor `deploy/backup.sh` expands `$` signs.

3. **Run & manage in Ubuntu WSL2:**
   ```bash
   cd ~/projects/smart-nicosia-api-exploration   # or your WSL2 clone path
   bash deploy/setup-wsl.sh                     # build, start, and wait for /healthz
   docker compose ps                            # verify chatbot (healthy) + cloudflared (Up)
   docker compose logs -f chatbot cloudflared   # stream container logs
   docker compose down                          # stop stack
   docker compose up -d                         # start stack again
   curl -fsS http://127.0.0.1:8000/healthz      # local health check -> {"ok":true}
   bash deploy/backup.sh                        # hot-snapshot DuckDB memory
   ```

4. **Keep running across Windows sleep & reboots (PowerShell as Administrator):**
   ```powershell
   powercfg.exe /change standby-timeout-ac 0
   schtasks.exe /Create /TN "Start WSL2 for Nicosia Twin" /TR "wsl.exe -d Ubuntu-26.04 --exec /bin/true" /SC ONSTART /RL HIGHEST /F
   ```
   See [deploy/wsl-cloudflare.md](deploy/wsl-cloudflare.md) for the full setup and verification guide.

This repo contains a small Python helper (`smart_nicosia_api.py`) for querying the
Nokia Smart Nicosia API and saving example payloads for offline analysis. It also has a
data collector (below) and a digital-twin chatbot.
See [docs/digital-twin-research.md](docs/digital-twin-research.md) for the research and plan, and
[docs/digital-twin-roadmap.md](docs/digital-twin-roadmap.md) for the order the full twin is being built in.

## Chatbot: Nicosia digital twin

A web app with a live map and a chat panel, powered by Claude Sonnet 5.5 (`claude-sonnet-5-5`).
It answers questions for residents and visitors from the live city sensors. It reads street
lights, parking, bins, air and noise, traffic counts, city speed and alarms. It also finds places
from OpenStreetMap, plans walks, drives and tours with Valhalla, and checks the weather with
Open-Meteo. It draws its answers on the map (markers, pulsing highlights, heatmaps, 3D columns,
animated routes, reachable areas, callouts) and as Vega-Lite charts on a stage under the map.

The page is a control room for the city, built for showing it to people, and calm by default:
the map fills the screen and each thing has one place. Top left, four topic chips (Buses,
Parking, Traffic, Outside): pick one and its layer comes on, with a small card at the bottom
left that says in a sentence how that part of the city is now, its legend, a question to ask
about it and one way to go deeper. Top right, one quiet line with the weather, the air in words,
when it gets dark and the time; the city clock folds into it, and the map's controls sit under
it. The conversation floats on the left under the chips and shows the assistant's work as a
timed trace; hide it and an ask bar takes its place. Each answer ends with a few
suggested next questions to click (or, when a question is unclear, the options to pick from),
and with buttons for what only you can do on the page, such as sharing your location or picking
your spot on the map, after which the answer comes by itself; Stop ends an answer early, Retry and Edit redo the latest question, and Copy copies an answer as
markdown. Charts and custom visuals land on
the stage, with a filmstrip of earlier ones. For everything else, the Layers button opens one
sheet: the base map and the 3D view, the city's systems in three groups (sensors, buildings,
alerts, plus the environment) with a switch and a live summary each, the workspaces (Live,
Mobility and Environment, also on Alt and a number and in Ctrl K), what the answers drew with their legends, and your position. Search
everything with Ctrl K; press ? for the keyboard shortcuts.

It also has:

- **Talking.** Tap the microphone beside the question field and talk: the twin answers aloud in
  a natural voice (English, Greek and more) while the map and charts show the answer, then
  listens again. Talk over it to interrupt, hold Space to push to talk, Esc to stop the voice.
  ElevenLabs hears and speaks; Claude still answers, with its tools. Settings, Voice for the
  voice, speed and language; `/admin`, Talking for how it listens and what it may spend. See
  [docs/voice-conversation.md](docs/voice-conversation.md).

- **The inspector.** Click anything on the map (a lamp, even one glowing at night, a parking
  bay, a bin, an air station, a camera, a register building, any building of the 3D city, a
  place, a route) and it opens beside the map: its status, its live readings with their age, a
  sparkline of the last 24 hours (it follows the time line like the charts, and the arrow keys
  read it out), what it is, and what is around it (its street, the nearest device of each other
  kind, the register entry on a building, the buildings on a plot), each one a click away.
  "Ask about this" puts it in the composer as a chip; the assistant also sees what is open.
  Every id the assistant names (YL1015, NIC-409, B255563) is a chip that opens the inspector.
- **Search everything** from Ctrl K (Cmd K): devices by id, name or street, register buildings
  by address or file number, places, streets, commands (the 3D city, the base map, the
  registers, locate me) and the prepared questions.
- **The environment.** Terrain lit by the sun, the shadows of every DLS 3D building at the
  clock's moment, the hours of direct sun of a square on any date, air, noise and temperature
  as surfaces that fade where no station is near, the wind as moving streaks (still arrows with
  reduced motion) and the rain radar: in the Layers sheet's Environment group, on the Outside
  card, and in the Environment workspace (Alt 3). "What's it like here?" opens any point in the
  inspector: sun or shade, its hours of sun that day, the air and noise with how sure they are,
  the temperature and the wind. Walks can keep to the shade at the time of the walk. See
  [docs/environment-twin.md](docs/environment-twin.md).
- **The city as measured in 2019.** Every DLS building measured on the open surface model of
  the 2019 LiDAR flight: its top and eave beside the heights surveyed in 2014, on its card.
  "What was knocked down around Eleftheria Square since 2014?" shows the buildings that grew a
  floor or more, lost height, or are gone, in 3D with a linked chart; the same layer is the
  "Changed since 2014" row of the Layers sheet. See [docs/lidar-2019.md](docs/lidar-2019.md).
- **Links to a view.** The address keeps the camera and the open thing
  (`#/e/YL1015/@35.16680,33.36082,17z`), so a view can be shared and survives a reload.

- **The real sky.** The map follows the sun and moon over Nicosia (SunCalc): the Night base map
  from civil dusk to civil dawn, so the switch moves through the year; 3D buildings lit from where
  the sun (or, at night, the moon, as bright as its phase) really is; and after dark the city's
  street lamps glow, live from the sensors. During a time-lapse the sky follows the replay's
  clock, so lamps come on at dusk in the replay too. Night or Day can also be pinned. The two
  base maps share their tiles and fonts, so changing from one to the other only swaps layers,
  once the new ones are ready to draw: nothing is downloaded and the map never goes blank.

- **Time-lapses.** It can replay lamps, parking, bins or air on the map, with a time slider,
  play/pause and speed controls: the last 3 days from the city API, and up to a month from the
  twin's memory. A day of traffic replays too: every camera's count hour by hour, as 3D
  columns with the number at their foot.
- **The twin's memory.** Weeks of readings in the collector's DuckDB file, filled by the
  chatbot itself (whatever it fetches is kept, at no extra cost to the city API), by the
  collector, or by `collector backfill`. Ask "how full is parking on Makariou on weekday
  evenings compared with usual?" or "which bins were full most often this month?": the answer
  comes from the store in about a second, as a line against the typical day, an hour by
  weekday grid, a calendar or a ranking linked to the map. See
  [docs/twin-memory.md](docs/twin-memory.md).
- **The weather's history.** The twin keeps the weather over the centre hour by hour, and the
  admin page backfills past years from Open-Meteo (its forecast archive from April 2021, the ERA5
  reanalysis back to 1940). The city clock replays the weather of any hour it holds, years back
  too: "Go to a day" on the clock jumps there. See [docs/weather-history.md](docs/weather-history.md).
- **The street in question.** Ask about one street's traffic (Ledras, Kyriakou Matsi) and the
  street itself is drawn on the map as a line of light, brighter and wider in its busier hours.
- **Linked charts.** Hovering a bar or point in a chart highlights that device on the map, and
  the other way round.
- **A moving time line.** Every chart with a time axis (lamps, parking, speed, traffic,
  weather) shows a dashed line at the time-lapse's moment, so they all move together. Hovering
  a chart moves the line to the moment under the pointer and takes the map's time-lapse there.
  A chart of one series also gets a dot on its line and a flag with the time and the value.
  With no time-lapse playing, the line marks the current time.
- **Custom visuals.** For charts Vega-Lite can't draw (radial clocks, sankeys, networks, 3D),
  Claude writes JavaScript using d3, Observable Plot, ECharts or three.js. The code runs in a
  sandboxed iframe with no network access.
- **Dangerous buildings.** The public registers of the Nicosia, Limassol, Larnaca and Famagusta
  district organisations (ΕΟΑ), about 1,000 buildings, each tied to its land parcel and to the 3D
  buildings on it. Claude can filter them by district, status, area, urban or rural zone,
  street, file number, plot or distance, chart them, and extrude them on the map at their real
  heights (red dangerous, amber needing repair).
- **The 3D city.** The Department of Lands and Surveys (DLS) 3D model of every building in
  Cyprus, with roof heights, floors, use and volume. It streams in as the map moves, coloured by
  height, and Claude can describe the buildings around any place ("how tall is it around
  Eleftheria Square?"). Both work without an API key from the switches in the Layers sheet.
  See [docs/dangerous-buildings-and-3d.md](docs/dangerous-buildings-and-3d.md).
- **Where am I, and safer walks.** Share your position with "Locate me" in the Layers sheet (or the
  locate button in the map's controls), or by right-clicking the map and choosing "I'm here";
  then "me" and "here" work in any question.
  Walking routes report the register buildings they pass, and can avoid them: the map shows the
  safer route beside the usual one, with the buildings marked.
- **Where the data comes from.** Every source the twin reads is named quietly where its data
  appears: a "From ..." line under each layer in the Layers sheet, under each chart and on each
  topic card, the map's credits for what it draws now, and the
  inspector's "Where this comes from". Each of them, the conversation's "Data sources" link and
  "Where the data comes from" in Ctrl K open one panel: every source with its publisher,
  licence, what it gives the twin, how fresh its feed is, and a link to read more.

### Run it

1. Copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY` (create a key at
   https://platform.claude.com under API keys). `.env` is in `.gitignore`.
2. Start it:

   ```bash
   uv run chatbot
   ```

3. Open http://127.0.0.1:8000 (set `CHATBOT_PORT` to use another port).

The map and the "no key" notice work without a key; questions need one. Optional settings
are in `.env.example`: `CHATBOT_MODEL`, `CHATBOT_EFFORT` (default `medium`),
`CHATBOT_WEB_SEARCH`, and for the twin's memory `CHATBOT_RECORD` (default on),
`CHATBOT_COLLECT` (run the full collector in the chatbot, default off) and `COLLECTOR_DB`.
`WINDY_WEBCAMS_API_KEY` (a free Windy Webcams API key from https://api.windy.com/keys) puts the
webcams' live pictures in the twin; without it they play in Windy's own player
([docs/webcams.md](docs/webcams.md)). `CHATBOT_WEBCAMS=fake` shows generated pictures instead,
for tests and browser checks.

The collectors have an admin page at `/admin`: what each job records and from where, how it is
collected (from the code itself), and its controls. Changing anything there needs
`CHATBOT_ADMIN_PASSWORD`; without it the page is read only.

Open **Collection history** at `/admin?view=history` to browse past polling jobs and backfills
that write to the database. Filter by collector or outcome, then open a run to see its API
endpoints, request timing, retry outcomes, entries returned and rows added by table. Entries
include repeated results from the API. Rows added count new records in the job's primary tables
after deduplication. Older runs show the summaries already stored in the database.

Open **Request details** on a call to see the source website, the public request URL and a
copyable cURL command. Calls logged before URL capture use the saved arguments and the current
feed settings. **Replay request** sends a single fresh GET to the public feed after you unlock
the admin page. The response preview is for inspection, separate from collection and storage.

To host it (Docker and Caddy on a free Oracle Cloud VM, with HTTPS and a shared password set by
`CHATBOT_PASSWORD`), see [deploy/README.md](deploy/README.md).

To record the three minute showcase video of a running copy (captioned, on live data), see
[tools/tour/README.md](tools/tour/README.md).

### How it works

- [chatbot/agent.py](chatbot/agent.py) streams each turn from Claude. It runs the requested tools
  in parallel and loops until Claude answers. History is append-only. The system prompt and
  tool list are fixed, so prompt caching works. Refused requests retry on a fallback model
  (`fallbacks: "default"`).
- [chatbot/voice/](chatbot/voice/) is talking: a provider seam with an ElevenLabs adapter and a
  fake, the routes the page hears and speaks through, what it may spend (per request, person and
  day) and the admin's settings. The page side is `chatbot/web/src/lib/voice/` (the conversation
  as a tested state machine, the listeners, sentence cutting and gapless playback).
- [chatbot/tools/](chatbot/tools/) defines 25 tools plus Claude's web search, one module per
  domain, in the order [registry.py](chatbot/tools/registry.py) sets. Every input is validated
  against its JSON schema.
  - **Memory.** The two over the twin's memory come from
    [chatbot/memory_tools.py](chatbot/memory_tools.py): `query_history` (a metric over hours,
    days and weeks, per device or all together, with the typical day) and `run_sql` (one
    read-only SELECT over the collector's tables).
  - **Entities.** `get_entity` reads any one thing by its id (any kind, a superset of
    `get_device`) from [chatbot/entities.py](chatbot/entities.py), with a 24-hour series as a
    data_ref (read from the twin's memory first); `open_inspector` opens it on the page. The
    page's inspector reads the same model from `/api/entities/{id}` and
    `/api/entities/search`, built from what is already cached (the inventory, the last
    snapshot of each device type, the places index, the registers, DLS tiles), so a click
    asks the city's API for that one device only.
  - **Data tools** return compact JSON. They store big results (map GeoJSON, chart rows) in the
    session and pass Claude a `layer_ref` or `data_ref`.
  - **Sources.** [chatbot/sources.py](chatbot/sources.py) lists every source the twin reads
    (publisher, licence, link, what it gives, how often it is read, a short map credit), and
    `TOOL_SOURCES` says which sources each tool reads. `run_tool` runs each handler inside
    `sources.during(tool)`, so every layer and dataset it stores carries those sources (a
    handler can pass `sources=` itself), and `show_on_map`, `show_chart` and `show_visual` send
    them to the page. `/api/sources` serves the list with how fresh each live feed is, read
    from what the twin already fetched (it never asks a source).
  - **Map and chart tools** push commands to the browser. The server fills each chart from a
    `data_ref` and validates the spec against the Vega-Lite schema, so every number comes from
    a tool.
  - **Linking.** Each dataset records the field that ties its rows to the map: a device `id`, a
    `camera` or a time-lapse `frame`. `show_chart` adds a `_hl` param to linked charts, so the
    page can fade the other marks. Charts with a temporal x axis get a rule layer at a `_t`
    param (epoch ms). The page sets `_t` to the current frame's time, to the moment under the
    pointer while a chart is hovered, or to Nicosia's current time when no time-lapse is
    playing, and to null when that moment is outside the chart. One plain series over time
    also gets a dot and a flag layer on the row at `_t`. A `timeUnit` that only hides the date
    of one day's hours is undone first, since such an axis has no real moments to follow.
    `show_chart` also colours a `state` field with the map's colours. The page reads chart
    hovers from Vega's pointer events.
  - **Traffic replays.** `get_traffic` by hour for one day asks each camera for its own hours
    (one small request per camera, in parallel) and returns a time-lapse layer: a frame per
    hour, a value per object type, and the answer's own rows as the frames' `totals`. With a
    camera filter, the layer also carries a `street`: the walk through the cameras from one
    end to the other (Valhalla), kept only when it stays close to the straight line, so
    cameras on different streets get no line. The map draws it under the layer and scales
    its glow by each frame's share of the busiest hour.
  - **`show_visual`** sends model-written JavaScript and its datasets to the page. The page runs
    it in an iframe with `sandbox="allow-scripts"` (an opaque origin). Its CSP allows only the
    pinned library URLs and the page's two inline scripts (by hash), with `connect-src 'none'`.
    Runtime errors go back to Claude in the next turn's context.
- [chatbot/history.py](chatbot/history.py) is the one history reader. It reads past readings
  from the twin's memory and fills real gaps in the last 72 hours with `getTelemetryRange`, one
  request per device. It then interprets them at each frame with `collector/interpret.py`, so
  past frames follow the same rules as live readings; moments the store holds nothing for are
  unknown. It also turns frames into metrics, buckets and typical-day baselines.
- [chatbot/memory.py](chatbot/memory.py) is the twin's memory: a recorder that writes what the
  chatbot fetched into the collector's tables from a background thread, and the read-only
  side (coverage, readings, traffic, speed, health, SQL). The chatbot and a separate collector
  share the file by taking turns; see [docs/twin-memory.md](docs/twin-memory.md).
  `/api/history/{id}` serves a device's series with its usual band, and `/api/health/data`
  the freshness of every source.
- [chatbot/city.py](chatbot/city.py) reads the Smart Nicosia API on demand, at most every 5
  minutes per device type. It interprets readings with the collector's `collector/interpret.py`,
  so a lamp is "on" only if it reported in the last 70 minutes.
- [chatbot/dls.py](chatbot/dls.py) reads the DLS cadastre and 3D buildings (public ArcGIS
  services, throttled). The map gets the 3D buildings as z16 tiles from `/api/buildings3d`,
  cached on disk for 30 days.
- [chatbot/eoa.py](chatbot/eoa.py) reads the four EOA registers once a day, links each building
  to its parcel and its 3D buildings, and caches the result. If a register is unreachable (or
  asks for a CAPTCHA, which Nicosia's does after a few quick requests) it uses the last good
  copy, then the seed in `data/eoa_registers_seed.json`. The first build takes about 2 minutes.
- [chatbot/web/](chatbot/web/) is the page's source: React, Vite, Tailwind and shadcn/ui, with
  MapLibre GL (OpenFreeMap tiles), Vega-Lite and SunCalc. Its build is committed in
  [chatbot/static/](chatbot/static/), so running the chatbot needs no Node; after changing the
  page, run `npm install` and `npm run build` in `chatbot/web` (see its README for live editing).
- [chatbot/overview.py](chatbot/overview.py) feeds the live strip (`/api/overview`) and the
  street lamps that glow on the map at night (`/api/lamps`), cached for a minute.
- Caches (device attributes, the OSM places index, the Vega-Lite schema) live in
  `data/chatbot_cache/`. The places index takes about a minute to build from Overpass on first
  start; until then place search falls back to Photon.
- [chatbot/overture.py](chatbot/overture.py) is the second places index: Overture Maps' places
  in Nicosia (about 9,500 businesses and services OSM lacks, pinned at the door), cut with
  DuckDB from Overture's latest monthly release and kept in
  `data/chatbot_cache/overture_places.json` (about 3.5 MB). The first copy takes a minute or two
  in the background; a newer release is looked for at most monthly, and a failed refresh keeps
  the last copy. Its docstring explains the quality rules.

## What the Smart Nicosia API provides

API Docs URL: https://nokia.smartnicosia.eu/api-docs

Base URL: https://nokia.smartnicosia.eu/backend/openapi

The API exposes device inventory, telemetry, attributes, alarms, and traffic
analytics endpoints. All endpoints in this repo are simple GET requests that
return JSON.

Inventory and device data:
- `getTenantDevices`: list devices associated with a tenant (device name/type and
  key/value metadata).
- `getLatestTelemetry`: latest telemetry values for a device (optionally filter
  by keys).
- `getLatestAttribute`: latest attributes for a device.
- `getTelemetryRange`: telemetry values for a device within a time range; the
  API limits records without credentials.
- `getAlarms`: alarms for a device or tenant; supports limit and state filters.

Traffic analytics:
- `object_types`: supported traffic object types (for example people, car, bus).
- `analytics`: camera list and analytics configuration data.
- `getTrafficReports`: traffic statistics by camera IDs and time grouping.
- `generalReports`: averaged speed or speed-per-mile over time windows.
- `hourlyReports`: hourly summaries for a given ISO week/year.

Observed response shapes (from `sample_payloads`):

- `getTenantDevices`: JSON list of devices; each item has
  `device_name` (str), `device_type` (str), `device_key_type` (list of
  `{key: str, value: str}`), and `device_label` (null in sample).
- `getLatestTelemetry`: JSON list of `{key: str, timestamp: str, value: str}`.
- `getLatestAttribute`: JSON list of `{key: str, timestamp: str, value: str}`.
- `getTelemetryRange`: JSON list of `{key: str, timestamp: str, value: str}`.
- `getAlarms`: JSON list of alarm objects with keys
  `id`, `created_time`, `ack_ts`, `clear_ts`, `additional_info`, `end_ts`,
  `originator_type`, `severity`, `start_ts`, `status`, `type`. In the sample,
  timestamps are strings and `additional_info` is a JSON string.
- `object_types`: JSON object mapping numeric string keys to object type labels
  (for example `"0": "people"`).
- `analytics`: JSON object with keys `analytics` (list), `groups` (list),
  `id`, `name`, `parent_id`. Each item in `analytics` includes fields like
  `module`, `stream`, `status`, and URLs.
- `getTrafficReports`: JSON object with `status` and `data`. `data.group_by` is
  a list of buckets like `{key: "DD-MM-YYYY", data: {<id>: {1: n, 2: n, total: n}}}`.
- `generalReports`: JSON list of `{label: str, time: int, value: str}`.
- `hourlyReports`: JSON object keyed by weekday names (`MONDAY`, `TUESDAY`, ...)
  mapping to per-day report objects (empty objects in the sample).

## Response examples and meaning

Examples below are taken directly from `sample_payloads` and reflect the exact
inputs used to generate those files.

### getTenantDevices

Input used: `entityType=TENANT`, `entityName=CYTA`

Example response item:
```json
{
  "device_name": "YW1394",
  "device_type": "Wastebin",
  "device_key_type": [
    {
      "key": "latitude",
      "value": "35.167214"
    },
    {
      "key": "longitude",
      "value": "33.379694"
    }
  ],
  "device_label": null
}
```
Meaning: one device linked to tenant CYTA, with location metadata stored as
key/value pairs.

### getLatestTelemetry

Input used: `entityType=DEVICE`, `entityName=YL1015`

Example response item:
```json
{
  "key": "isAlert",
  "timestamp": "1767412779000",
  "value": "false"
}
```
Meaning: the latest telemetry point for key `isAlert` on device YL1015.

### getLatestAttribute

Input used: `entityType=DEVICE`, `entityName=YL1015`

Example response item:
```json
{
  "key": "active",
  "timestamp": "1767860388175",
  "value": "false"
}
```
Meaning: the latest attribute value for key `active` on device YL1015.

### getTelemetryRange

Input used: `entityType=DEVICE`, `entityName=YL1015`,
`startTs=<utc_now_minus_24h_ms>`, `endTs=<utc_now_ms>`

Example response item:
```json
{
  "key": "active",
  "timestamp": "1767860388175",
  "value": "false"
}
```
Meaning: one telemetry reading within the requested time range.

### getAlarms

Input used: `entityType=DEVICE`, `entityName=YW1394`, `limit=10`

Example response item:
```json
{
  "id": "b5d8a6d0-db95-11f0-a254-0f02858f45da",
  "created_time": "1766009649597",
  "ack_ts": "0",
  "clear_ts": "1766045281338",
  "additional_info": "{\"devicename\":\"YW1394\",\"devicetype\":\"Wastebin\",\"forensic_info\":{}}",
  "end_ts": "1766009649595",
  "originator_type": 5,
  "severity": "MAJOR",
  "start_ts": "1766009649595",
  "status": "CLEARED_UNACK",
  "type": "Lost connection"
}
```
Meaning: a cleared but unacknowledged alarm of type "Lost connection" for device
YW1394. `additional_info` is a JSON string with device metadata.

### object_types

Input used: no parameters

Example response:
```json
{
  "0": "people",
  "1": "bike",
  "2": "car",
  "3": "motorcycle",
  "4": "bus",
  "5": "truck"
}
```
Meaning: mapping of numeric type IDs to labels used by the traffic analytics
endpoints.

### analytics

Input used: no parameters

Example response item (excerpt):
```json
{
  "id": 117,
  "name": "Stasikratous (Mnasiadou crosspoint)",
  "type": "traffic",
  "status": "started",
  "h264_url": "http://172.22.2.33:3020/h264/117",
  "stream": {
    "id": 70,
    "name": "Stasikratous (Mnasiadou crosspoint)",
    "location": {
      "latitude": 49.2330829,
      "longitude": 28.4682169
    }
  }
}
```
Meaning: one analytics configuration entry for a traffic camera, including
stream metadata and playback URLs.

### getTrafficReports

Input used: `va_ids=[]`, `group_by=day`,
`start_date=<utc_now_minus_24h_ms>`, `end_date=<utc_now_ms>`

Example response item (excerpt):
```json
{
  "key": "07-01-2026",
  "data": {
    "0": {
      "1": 13414,
      "2": 13016,
      "total": 26430
    }
  }
}
```
Meaning: one daily bucket (`key`) with counts per numeric type ID and a `total`.

### generalReports

Input used: `group_by=ONE_HOUR`, `line_type=AVERAGE_SPEED`,
`start_date=<utc_now_minus_24h_ms>`, `end_date=<utc_now_ms>`

Example response item:
```json
{
  "label": "01/07/2026 - 15:00",
  "time": 1767792868000,
  "value": "29.8"
}
```
Meaning: one aggregated time bucket with an average speed value.

### hourlyReports

Input used: `week=<iso_week_utc>`, `year=<iso_year_utc>`

Example response item (excerpt):
```json
{
  "WEDNESDAY": {
    "0": {
      "average_speed": "47.4",
      "average_speed_miles": "29.4",
      "cars": 11
    }
  }
}
```
Meaning: per-weekday buckets with per-time-slot aggregates such as
`average_speed` and `cars`.

## Script overview

The script provides reusable functions for these endpoints:

- `getTenantDevices`
- `getLatestTelemetry`
- `getLatestAttribute`
- `getTelemetryRange`
- `getAlarms`
- `object_types`
- `analytics`
- `getTrafficReports`
- `generalReports`
- `hourlyReports`

It also includes helpers:

- `get_example_payloads(...)` to fetch all endpoints in one call.
- `save_example_payloads(...)` to write those results as JSON files.

## CLI usage

Fetch tenant devices (original curl equivalent):

```bash
python smart_nicosia_api.py --entity-type TENANT --entity-name CYTA --pretty
```

Write sample payloads to disk:

```bash
python smart_nicosia_api.py --save-examples sample_payloads --insecure
```

If you need TLS verification, pass a CA bundle:

```bash
python smart_nicosia_api.py --save-examples sample_payloads --cafile C:\path\to\ca-bundle.pem
```

## Jupyter usage

```python
from smart_nicosia_api import get_example_payloads, get_alarms

examples = get_example_payloads(insecure=True)
alarms = get_alarms(entity_name="YW1394", limit=10, insecure=True)
```

## How sample_payloads were created

The `sample_payloads` directory was generated by calling:

```bash
python smart_nicosia_api.py --save-examples sample_payloads --insecure
```

Defaults used by `get_example_payloads(...)`:

- `tenant_name="CYTA"`
- `device_name="YL1015"`
- `alarm_device_name="YW1394"`
- `traffic_group_by="day"`
- `line_type="AVERAGE_SPEED"`
- `start_ts/end_ts`: last 24 hours in UTC (milliseconds)
- `hourlyReports`: ISO week/year from current UTC time

Each file is named after its endpoint (for example, `sample_payloads/getAlarms.json`).

Exact requests used for each sample payload:

- `sample_payloads/getTenantDevices.json`
  - `GET /getTenantDevices?entityType=TENANT&entityName=CYTA`
- `sample_payloads/getLatestTelemetry.json`
  - `GET /getLatestTelemetry?entityType=DEVICE&entityName=YL1015`
- `sample_payloads/getLatestAttribute.json`
  - `GET /getLatestAttribute?entityType=DEVICE&entityName=YL1015`
- `sample_payloads/getTelemetryRange.json`
  - `GET /getTelemetryRange?entityType=DEVICE&entityName=YL1015&startTs=<utc_now_minus_24h_ms>&endTs=<utc_now_ms>`
- `sample_payloads/getAlarms.json`
  - `GET /getAlarms?entityType=DEVICE&entityName=YW1394&limit=10`
- `sample_payloads/object_types.json`
  - `GET /object_types`
- `sample_payloads/analytics.json`
  - `GET /analytics`
- `sample_payloads/getTrafficReports.json`
  - `GET /getTrafficReports?va_ids=[]&group_by=day&start_date=<utc_now_minus_24h_ms>&end_date=<utc_now_ms>`
- `sample_payloads/generalReports.json`
  - `GET /generalReports?group_by=ONE_HOUR&line_type=AVERAGE_SPEED&start_date=<utc_now_minus_24h_ms>&end_date=<utc_now_ms>`
- `sample_payloads/hourlyReports.json`
  - `GET /hourlyReports?week=<iso_week_utc>&year=<iso_year_utc>`


## Collector: building history in DuckDB

`collector/` polls the Smart Nicosia API (and the national Bluetooth travel-time feed) into a
local DuckDB file, so the chatbot has weeks of history to work with. It is Phase 0 of the
digital-twin plan (`docs/digital-twin-research.md`, sections 2, 7 and 8). The chatbot reads and
writes the same file (the twin's memory); the two take turns, so a collector can run next to it,
or inside it with `CHATBOT_COLLECT=1`. See [docs/twin-memory.md](docs/twin-memory.md).

```bash
uv sync
uv run collector run --once      # one pass over the jobs that are due, then exit
uv run collector status          # last runs, row counts, freshness, device health, errors
uv run collector budget          # requests per day at the configured cadences
uv run collector backfill        # gentle one-off history fetch (default: last 30 days)
uv run collector weather-backfill --from 2021-04-01   # past weather from Open-Meteo, a month at a time
uv run pytest
```

Data goes to `data/smart_nicosia.duckdb` and the log to `data/collector.log`. Copy
`collector.example.toml` to `collector.toml` to change cadences or paths.

### What it stores

| Table | Contents |
|---|---|
| `devices`, `attributes` | Inventory (740 devices) with street names, metadata, `lastActivityTime` |
| `telemetry` | `(device, key, ts, value, value_num, source)`, deduplicated on `(device, key, ts)` |
| `state_changes` | Parking occupied/free, lamp lit/dark, bin fill band, CAQI band, camera and screen state |
| `coverage` | Stretches of time the store holds every reading for, per device type or device |
| `events`, `alarms` | The city's alarm log (TENANT `toastDesc`) and `getAlarms` (`ACTIVE_UNACK`) |
| `traffic_counts` | Daily counts per camera, counting line and object type; hourly city-wide counts |
| `speeds` | City-wide average speed, 5-minute buckets |
| `travel_times` | Cyprus NAP Bluetooth travel time and speed per road segment, every 5 minutes |
| `weather_hours` | The modelled weather over the centre, hour by hour (Open-Meteo, ERA5 before April 2021), with Saharan dust |
| `traffic_cameras` | 68 analytics feeds: 29 linked to Camera devices by exact name, the rest from `data/camera_locations.csv` |
| `job_runs`, `api_errors` | What ran, how many requests, what failed |

`collector/interpret.py` is the one place that turns raw values into meaning (a lamp is on only if
it reported in the last 70 minutes; parking `status` 1 = occupied; bin and CAQI bands; online or
offline from `lastActivityTime`), always with a staleness flag.

### Polling volume

The defaults come to about 23,500 Smart Nicosia requests a day (`collector budget`), below the
25,000 we aim for until the polling agreement with the API owners is in place. The `stream` job
makes that possible: the TENANT time series repeats every device message (`deviceName` plus
`status`/`level`/`state` at the message's timestamp), so a few hundred requests a day record every
parking, lamp and bin change. That is why parking is polled per sensor only hourly (every 5 minutes
would be 87,000 requests a day on its own). This TENANT behaviour isn't documented, so confirm it
with the API owners too.

Hand-geocode the 39 camera feeds without coordinates by filling `lat`/`lon` in
`data/camera_locations.csv`. The next `cameras_map` run (daily) picks them up.

### Running unattended on Windows (Task Scheduler)

Run one pass every 5 minutes. Each pass runs only the jobs that are due, and a lock stops passes
from overlapping. In PowerShell (adjust `$repo`):

```powershell
$repo = "C:\Users\<you>\projects\smart-nicosia-api-exploration"
$uv = "$env:USERPROFILE\.local\bin\uv.exe"
$action = New-ScheduledTaskAction -Execute $uv -Argument "run collector run --once" -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U
Register-ScheduledTask -TaskName "SmartNicosiaCollector" -Action $action -Trigger $trigger -Settings $settings -Principal $principal
```

The S4U principal runs the task in the background, whether or not you are logged on, without a
console window popping up. If Windows refuses to register it, run PowerShell as administrator,
or leave out `-Principal` (the task then runs only while you are logged on). Keep the PC awake, or
let `-StartWhenAvailable` catch up after sleep. Check on it with `uv run collector status`, and
remove it with `Unregister-ScheduledTask SmartNicosiaCollector`.

### Running in Docker

The container runs `collector run`, which loops and runs each job when it is due:

```bash
docker build -t smart-nicosia-collector .
docker run -d --name collector --restart unless-stopped -v "$PWD/data:/app/data" smart-nicosia-collector
docker exec collector uv run --no-sync collector status
```

Mount the repo's `data/` folder so the database outlives the container and the camera CSV is
used. Don't point Task Scheduler and Docker at the same database.

### Backfill

`collector backfill` pages `getTelemetryRange` backwards for each device (1,000 records per
page, shared across keys), with at most 2 requests in flight and 0.5 s between requests. It saves
its progress, so you can stop it and run it again later:

```bash
uv run collector backfill --since 30d                    # events, speed, traffic, then telemetry
uv run collector backfill --since 2026-01-01 --what traffic,speed
uv run collector backfill --types Parking --max-requests 2000 --concurrency 2
```

Traffic requests never span more than 30 days, because longer ranges take 30–60 s or time out.
The API's `endTs` is inclusive, so each page ends at the previous page's oldest timestamp, not one
millisecond before it. That way records split across a page boundary aren't lost.
