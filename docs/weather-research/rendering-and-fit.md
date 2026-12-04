# 03 Rendering and fit: drawing island-wide forecast fields in the Nicosia twin

Research piece 3 of 3: how to draw Windy, Ventusky and earth.nullschool style forecast visuals
(colour fields, particles, isolines, value grids, barbs, spot tables and meteograms) for the whole
of Cyprus and its seas, and exactly where each piece plugs into this codebase.

Read from `origin/main` at `663ce7b` ("Add future timeline weather forecasts and admin provider
switcher", 2026-12-04 11:36), which is also the main checkout's `HEAD`. Library facts checked with
Context7 (MapLibre GL JS 5.24, Vega-Lite, contourpy), the npm and PyPI registries, bundlephobia,
GitHub and the vendors' pages on 2026-12-04. Nothing in the repo was changed.

---

## 0. The recommendation in one page

1. **Transport.** The server sends each variable as a **PNG strip**: 24 hourly frames of the grid
   stacked vertically (one file per UTC day, per model run), 8 bits per channel, the value scale
   and offset in a small JSON catalogue. Scalars use R (and G as a coverage mask), vectors use
   R and G (u, v) with B as the mask. The page uploads a strip straight into a WebGL2
   `TEXTURE_2D_ARRAY`, one layer per hour. A prototype proved every byte arrives exact (section
   2.1). Sizes are tiny: the island at 0.05 degree is 18 KB a day for a scalar and 41 KB for wind
   (upper bounds), 1.7 MB of GPU memory for a whole week as RGBA8, a quarter of that as R8.
   No tiles: even the wide Eastern Mediterranean box at 0.1 degree is one 141 x 81 image.
2. **Colour fields.** One hand-written MapLibre custom layer (WebGL2, GLSL ES 3.00 with MapLibre's
   `shaderData.vertexShaderPrelude` and `projectTile`, so it is ready for globe and for MapLibre
   6): bicubic B-spline sampling (four bilinear taps), a blend between the two hours either side
   of the clock's moment, a 256-entry colour ramp texture, a static high resolution land and sea
   mask for sea-only variables, and the lapse-rate correction of temperature against a static
   terrain texture done in the shader. Drawn under the base map's labels, over its roads, with a
   crisp coastline line layer on top, fading out from zoom 11 to 14 so the city reads again.
3. **Particles.** GPU particles in the webgl-wind manner, ported by hand: positions in geographic
   coordinates (so they survive pans), advected in a WebGL2 pass, with a screen-space trail
   texture that fades and is cleared while the camera moves. Count scales with screen area (about
   one per 90 CSS px, 1,500 to 24,000), speed in screen pixels is independent of zoom, respawn only
   inside the visible part of the field. Same code for wind, waves (sea only, speed from the wave
   period) and currents. Reduced motion: a still barb or arrow symbol layer instead.
4. **Isolines and labels.** Isobars, isotherms and the snow line computed on the server with
   **contourpy** (BSD-3, numpy only) on a bicubic-upsampled grid and sent as GeoJSON per hour;
   H and L marks found on the server. The Ventusky value grid and the wind barbs are computed in
   the browser from the decoded field, on a lattice snapped to whole degrees so they pan with
   the map, and drawn as ordinary MapLibre symbol layers.
5. **Libraries.** Hand-roll the GL (about 1,000 lines, no new page dependency). Do not adopt
   weatherlayers-gl or deck.gl (a second renderer of about 335 KB gzip on top of MapLibre's 264
   KB, sharing the GL context with the twin's own custom layers), nor MapTiler's weather SDK
   (proprietary, needs a key and their data). Add `contourpy` on the server. `d3-contour` (3 KB) is
   the fallback if isolines must ever follow the blended time in the browser.
6. **Fit.** Every visual reaches the page through an existing registry: an answer is a
   `layer_ref` claimed by `registerLayerRenderer` (as the environment surfaces already are), the
   clock moves through the existing `clock` ui action, the spot table is a new entity kind with an
   inspector section, the Weather workspace is `registerWorkspace` (Alt 7). No new `ui` action is
   needed and `lib/map/engine.ts`, `lib/clock.ts`, `components/shell/*`, `lib/deeplink.ts` and the
   settings window need no edits. The shared files that must change are few and listed in Part 3.
7. **Order.** Six stacked pull requests: server fields; colour fields and the Weather workspace;
   particles and barbs; isolines and value grid; spot forecast table, meteogram and measured
   against forecast; chat tools and prompt. After the first, a page lane (2, 3, 5) and a server
   and chat lane (4 server half, 6) can run at the same time without touching the same files.

---

## Part 1. What is there

### 1.1 Where things stand (main and in flight)

| What | Where | State |
| --- | --- | --- |
| Point forecast for central Nicosia with switchable providers (6 keyless Open-Meteo and MET Norway models, 3 keyed), admin page section, clock into the future | `origin/main` 663ce7b | On main. The base every session starts from. |
| Voice and LiveKit work | main checkout, uncommitted | Touches `lib/chat.ts` (a `buildChatContext` refactor), `pyproject.toml`, `uv.lock`, `chatbot/settings.py`, `package.json`. Not weather, but it shares two files the forecast feature needs (`lib/chat.ts`, `uv.lock`). |
| The weather where you look | worktree `.claude/worktrees/local-weather-d0be03`, uncommitted, based on `f1981a9` (52 commits behind main) | Not on main. See 1.7. |
| PR 65 `claude/weather-settings` | open | Its rain look and settings window already reached main; what is left in its diff is parking bay symbols. See 1.7. |

### 1.2 The map engine (`chatbot/web/src/lib/map/engine.ts`, 2,951 lines)

- **One MapLibre map**, made by `initMap` (line 259) with no style; `firstBasemap` loads the first
  base map with `setStyle`, and after that Night and Day swap by layers alone (`swapBasemap`, 451):
  each showing gets a new prefix (`night.3/water`), so base layers are recognised by
  `/^(night|day)\.\d+\//`. `baseLayers` (`lib/map/basemap.ts` 132) puts every symbol layer last,
  so "under the labels" is one place: `firstLabelLayer()` (513). Night is OpenFreeMap's dark style
  recoloured to the console palette (`NIGHT` in basemap.ts), Day is OpenFreeMap Liberty as
  published. Auto follows the real sun over Nicosia (`showSky`, 590).
- **Answers' layers.** `applyMapUi` (2724) handles the `show_layer`, `fly_to`, `callouts`,
  `city_3d` and `clear` commands. `addToMap` (1083) draws a layer by its `style`; a feature that
  draws a layer its own way registers a renderer with `registerLayerRenderer({id, claims, add,
  remove})` (80): `claims(data)` looks at the layer's GeoJSON (usually `data.meta`), `add(ref, src,
  data, ids)` adds its own MapLibre layers and pushes their ids so clearing removes them. The
  environment surfaces use exactly this (`lib/environment/map.ts` 894, claims `meta.environment`).
  `publishLayers` feeds the Layers sheet's "On the map now", where `registerLayerKey(rendererId,
  Key)` (`lib/registries/layer-keys.ts`) gives a renderer's layer its own legend.
- **Following the clock.** `setClockView(at, compare)` (2113) is called by `lib/clock.ts`; it moves
  the sky, re-renders every answer layer with device kinds or frames (`renderClock`, 2063), and
  posts the time to charts and visuals. A layer with no device kinds and no frames is left as
  drawn, so a forecast renderer must follow `useClock` itself (as the environment module does).
- **Hooks for the weather.** `weatherHooks` and `onWeather` (622 to 631): `light`, `sky` and
  `place`; `place` is run after every base map swap and style load, so modules keep their layers in
  order. `onStyleReady(fn)` (228) runs code once the style exists.
- **Camera padding.** `setInsets` (794) sets `map.setPadding` from `useGeometry()` in
  `lib/geometry.ts` (the floating panels, the clock's height `CLOCK_H` 86, `SIDE_W` 344 from
  `lib/layout.ts`); a fit is redone when panels open (`framed`). Anything that fits or spawns
  particles should use the padded area (`map.getPadding()`), as `lightning.area` does.
- **Terrain.** `lib/map/terrain.ts`: Mapterhorn Terrarium WebP tiles (DLS 1 m LiDAR model, GLO-30
  north of the buffer zone), off on the everyday map because it costs "83 ms against 52 ms" a frame
  on integrated graphics; `setTerrain(map, on)`. `chatbot/terrain.py` reads the same tiles on the
  server (`Terrain.elevation(lat, lon)`), which is what a static island terrain grid would be built
  from.
- **Context for the chat.** `mapContext()` (2836) gives the view, the layers on the map and the
  visible markers; `enabledSystemLayers()` (`lib/registries/layers.ts`) gives the labels of every
  Layers sheet row that is on, and `format_context` in `chatbot/agent.py` (209) writes both, plus
  `app_view.workspace`, into the turn's `<context>`. So a forecast layer registered as a system
  layer is announced to the model with no edit to `lib/chat.ts` or `agent.py`.

### 1.3 The weather already drawn

**The environment twin** (`lib/environment/map.ts`, 1,029 lines; `lib/environment/store.ts`;
`components/environment/*`; server `chatbot/environment/*`):

- `place()` (86): hillshade under the first street layer; the rasters (surface, answers' grids,
  sun hours, shadows, radar) in that order just under the first label layer. Re-run on base map
  change (subscribes to `useMapUi` basemap, 994).
- **Surfaces** (`paintSurface`, 323): the server's grid (`Grid`: bbox, nx, ny, values, confidence)
  is painted on the CPU into a canvas at 4 px per cell, bilinear, coloured by bands, alpha from the
  confidence, then shown as a MapLibre `canvas` source and `raster` layer. The air model lattice is
  3 x 3 points over Greater Nicosia (`AIR_LATS`, `AIR_LONS` in `chatbot/environment/weather.py`).
- **Wind** (`class WindOverlay`, 513 to 709): a **2D canvas** appended to the map's canvas container
  (above every map layer including labels, under markers). Particles: `(W*H)/1700` clamped to
  **250 to 1,400**, life 50 to 140 frames, drawn at about 30 fps with a `destination-out` fade of
  0.1 per frame. The velocity field is a **14 x 10 screen lattice** recomputed 120 ms after the
  camera moves (pitch and bearing handled by projecting a small east and north step at each
  lattice point), sampled from the model's **5 x 5 lattice about 55 km across** (`WIND_LATS`
  34.92 to 35.42, `WIND_LONS` 33.06 to 33.66), speed drawn as `6 + 9 px/s per m/s`. The trails are
  cleared on every move. Reduced motion draws still arrows every 72 px (`drawArrows`).
- **Rain radar** (`syncRadar`, 763): RainViewer raster tiles of the frame nearest the clock's
  moment, `maxzoom` 7, last two hours only.
- **Shadows** (`drawShadows`, 226): DLS buildings swept away from the sun into a canvas source.

**The weather look** (`lib/weather/*`): the strip's weather for the clock's moment (central
Nicosia, or the active forecast provider for future moments) turned into `Conditions`
(`look.ts`) and eased; drives the light and sky hooks, the `GroundLayer` custom layer (`ground.ts`:
a full-screen WebGL pass under the labels with cloud shadows, wash, haze and sky clouds, using
`args.defaultProjectionData.mainMatrix`), the `RainOverlay` (`rain.ts`: its own WebGL canvas over
the map, up to 14,000 drops, "so animating it never makes the map draw again"), the
`LightningOverlay` (`lightning.ts`, its own canvas, strikes inside the padded area), the sound and
the lamps' halo. A quality governor (`map.ts` 312) drops to "lite" when the rain's median frame
exceeds 25 ms. `components/weather-field.tsx` is the "Weather on the map" switch with its sound
toggle and settings cog (the settings window is on main: `components/settings/sections.tsx`).

**What breaks when the view is the whole island** (zoom 7 to 9):

| Thing | Why it breaks |
| --- | --- |
| Wind particles | The 5 x 5 lattice covers 0.5 x 0.6 degree around Nicosia; `lattice()` clamps to its edge, so the whole island and the sea get Nicosia's edge winds. A 14 x 10 screen lattice is too coarse for an island; 1,400 particles are too few; trails are lost on every pan; drawn over labels. |
| Surfaces | 3 x 3 CAMS points and seven stations, all in Nicosia: nothing to show beyond it. |
| `spot` kind | `chatbot/environment/spot.py` `parse()` refuses points outside Greater Nicosia plus 0.15 degree. |
| Rain, lightning, cloud shadows, wash | One weather for the whole view (Nicosia's, or with the local-weather worktree the view centre's): rain streaks fall over the whole island and lightning strikes anywhere in view, contradicting a field that shows rain in the west only. Cloud shadows already fade out beyond 25 to 60 km camera distance. |
| Radar | Fine at zoom 7 (its native maximum); coverage of Cyprus by RainViewer is a data question for piece 1. |
| Sky, base map day and night | Fine: the sun over Nicosia is within a minute of the sun over Paphos. |

### 1.4 Time (`lib/clock.ts`, `lib/clock-time.ts`, `components/clock/*`, `chatbot/moments.py`, `chatbot/routes/clock.py`)

- One clock for the whole twin: `useClock` with `at` (null is live), `range`, `playing`, `speed`
  (1, 2, 4, 8), `compare`, `span` ("6h", "day", "week", "month"), `strip`. Moments snap to
  **quarter hours** (`STEP_MS`). Play steps every `FRAME_MS` 650 ms divided by speed (404): by 15
  minutes in the 6 h and day spans, by an hour in the week span, so a week plays in 109 s at 1x and
  14 s at 8x. `tick` waits for the moment's data (`settled`) before the next step.
- **The future is on main.** `latest()` (185) is `track.forecastTo` when it is ahead of now;
  `loadTrack` (541) reads `/api/clock`'s `forecast.to`, which `routes/clock.py` takes from
  `WeatherForecastService.horizon(now)` (now plus the admin's `horizon_days`). `play()` from live
  goes forward into the forecast (351). `loadMoment` (454) for a future moment reads only the strip
  (`/api/overview?at=`, whose weather comes from the active point provider) and marks every device
  kind unknown ("not predicted yet"). `isFutureAt` is in `lib/clock-time.ts`; `moments.is_future`
  and `parse_at(..., allow_future=True)` bound the server side.
- `clockContext()` (688) tells the model `at`, `range`, `playing`, `compare` and `forecast: true`.
- How a layer follows the clock: subscribe to `useClock` and read `at ?? now`. Ranges with `times`
  step through a layer's own frames; `applyClockCommand` (667) is what the `clock` ui action runs
  (`at`, `range` with `play`, `speed`, `compare`, `live`), and it is already used by `set_city_time`.
- Marks on the track: `setTrackMarks(set, marks)` (`lib/registries/track-marks.ts`); `[` and `]`
  stop at them.
- What the forecast view needs from the clock that it does not give: between the clock's quarter
  hour steps the field should glide. The layer does that itself by tweening its blend weight over
  the 650 ms between steps (section 2.2). The clock's ceiling is the point provider's horizon; a
  field with a shorter horizon (ICON-EU 5 days, CAMS 4 to 5 days, marine about 7) must say so past
  its end rather than stretch.

### 1.5 The shell and the registries (all in `chatbot/web/src/lib/registries/`)

| Registry | Function | What the forecast feature uses it for |
| --- | --- | --- |
| `workspaces.ts` | `registerWorkspace({id, label, description, icon, order, key, Panels, Side, onEnter, onLeave})` | The Weather workspace. Keys 1 to 6 are taken (Live, Mobility, Environment, Incidents, Scenario lab, Cameras): use **7**. `Side` is the right column (344 px, a sheet on a phone), `Panels` float over the map. |
| `topics.ts` | `registerTopic`, `registerTopicSection` | Only four chips (`MAX_CHIPS`); Outside is the fourth. Add a section to the Outside card ("The week over Cyprus", a one-line island summary and "Open the forecast") rather than a fifth topic. |
| `layers.ts` | `registerLayerGroup`, `registerSystemLayer({id, group, order, label, useOn, getOn, setOn, Summary, Legend})`, `layerToggle` | A "Forecast" group in the Layers sheet with one row per layer; the labels reach `<context>` as `enabled_system_layers`. |
| `layer-keys.ts` | `registerLayerKey(rendererId, Key)` | The legend of an answer's forecast layer in "On the map now". |
| `inspector-sections.ts` | `registerInspectorSection({id, order, kinds, when, Component})` | The spot forecast table and meteogram (kinds `forecast`, `spot`), and "measured against forecast" (kind `weather_station`). |
| `search.ts` | `registerSearchProvider({id, heading, order, search, remote})`, `matches` | "Forecast for Troodos" from an island gazetteer; commands "Show the wind over Cyprus", "Show the waves". |
| `map-clicks.ts` | `registerClickHandler`, `registerEmptyClickHandler({id, priority, handle})` | In the Weather workspace an empty-map click opens the forecast for that point (above "What's here?"). |
| `inspect-routes.ts` | `registerInspectRoute({id, match, open, current, subscribe})` | Deep links without touching `lib/deeplink.ts`: an id such as `wx-temp+wind` opens the Weather workspace with those layers, and `current()` puts it in the hash. |
| `track-marks.ts` | `setTrackMarks` | The model run's time, where the steps become 3-hourly, where the forecast ends. |
| `turn-cards.ts` | `registerTurnCard(action, Card)` | Not needed (section 2.8). |

Other shell pieces: `components/shell/layers-sheet.tsx` (the sheet, with `WeatherField` in its
Map section and `OnTheMap` using `layerKeyFor`), `lib/layers-sheet.ts` (`openLayers`,
`setLayersGroup`), `components/stage.tsx` and `lib/charts.ts` (`drawChart`, Vega-Lite with the
console theme, `registerChart` and `registerTimeChart` link charts to the map and to the clock:
a temporal x axis gets the clock's line and hovering it scrubs the clock), `lib/visual.ts`
(`show_visual` sandbox), `lib/deeplink.ts` (`#/@lat,lon,zoomz`, `#/e/<id>`, `#/t/<wall time>`,
`#/r/`, `#/vs/`, `#/v/`, `#/s/`), `lib/inspector.ts` (`inspect` checks `routeFor(id)` first),
`lib/entities.ts` (`KINDS`, which a feature extends, as `KINDS.spot` in
`lib/environment/index.ts`). Feature modules are imported for their side effects in
`chatbot/web/src/App.tsx` (lines 36 to 53).

### 1.6 The chat

- **Tools.** `chatbot/tools/base.py`: `ToolContext` (a dataclass with one optional field per
  service; main added `weather_forecast` and `accommodation`), `ToolSet.tool(name, description,
  schema)`, `obj()`, `resolve_place` (Nicosia-bounded: `Places.geocode` searches "inside
  Nicosia"). `chatbot/tools/registry.py`: `DOMAINS` is a fixed tuple, new domains appended at the
  end (the tool list is part of the prompt cache key); `run_tool` validates against the schema and
  wraps the handler in `sources.during(name)`.
- **Store.** `chatbot/store.py`: `SessionStore.add_layer(hint, features, geometry=, title=,
  legend=, value_fields=, frames=, ...)` returns a `layer_ref`, `add_dataset(hint, rows, title=,
  link=)` a `data_ref`; `meta` carries extra keys a renderer claims (the environment tools set
  `layers[ref]["meta"]["environment"] = {...}`). `STATE_COLORS` are for states, not ramps.
- **Map and charts tools.** `show_on_map` (`tools/maps.py`) checks the style against the layer's
  `geometry` (`STYLES_FOR`) and emits `show_layer` with the layer's URL; `show_chart`
  (`tools/charts.py`) fills a Vega-Lite spec from a `data_ref` on the server; `open_inspector`
  emits `inspect`.
- **Weather tools on main.** `get_weather` (`tools/city.py`): Nicosia only; uses the active point
  provider when it is not `open_meteo_best`, adds `measured` from the Met stations.
  `set_city_time` (`tools/clock.py`): past and future moments, ranges, compare; future moments
  return the forecast weather. `environment_surface` with `wind` draws the old 5 x 5 wind.
- **Prompt.** `chatbot/prompt.py` is one string that must stay byte for byte stable within a
  deployment. Weather lives in "## Sun, shade, air and weather" (from line 497), which currently
  says "Rain is on the map as a radar layer the user turns on; you can't read it". "## Choosing
  the visual" (332) is where the visual rules go. "## Spoken conversations" must stay last.
- **Sources.** `chatbot/sources.py`: `Source(id, name, short, publisher, gives, group, url,
  licence, licence_url, refresh, credit)` in `SOURCES`, the "Weather" group, and `TOOL_SOURCES`
  (596) per tool; live feeds get a freshness probe in `chatbot/routes/sources.py`; the page
  credits active sources through `registerActiveSources(ids, subscribe)` (`lib/sources.ts` 84).
- **The page side.** `lib/chat.ts`: `TOOL_LABELS` (27) names every tool in the trace; `ui`
  events (226): `chart` and `visual` go to the stage, `clock` to `applyClockCommand`, `view`,
  `inspect`, `scenario`, then registered turn cards, then everything else to `applyMapUi`.
  A tool makes the page show something with `ctx.emit({"type": "ui", "action": ..., ...})`.

### 1.7 Work in flight and its conflict surface

**(a) On main since 663ce7b** (the base): `chatbot/weather_forecast.py` (`WeatherForecastService`
with `PROVIDERS`, `ForecastConfigStore` in `data/weather_settings.json`, `at()`, `hours()`,
`horizon()`, `admin_report()`), `chatbot/routes/weather.py` (the **admin** API:
`/api/admin/weather`, `PUT`, `/api/admin/weather/test`), `chatbot/overview.py` `forecast_of(agent)`,
the clock's future (above), `components/admin/weather-forecast-section.tsx`, `lib/weather/admin.ts`,
`tests` `clock-future.test.ts`. It gives one point (central Nicosia); fields are a separate,
gridded service. The forecast feature reads `forecast_of(agent).active_spec()` only to name the
point provider beside the fields' own model. Files a forecast feature would touch here:
`chatbot/routes/clock.py` only if the clock's ceiling should become the fields' horizon (do not,
at first).

**(b) The local-weather worktree** (`.claude/worktrees/local-weather-d0be03`, uncommitted, base
`f1981a9`, 52 commits behind main). It makes the map's weather look (light, rain, shadows) the
weather at the centre of the view anywhere on the island: `chatbot/local_weather.py`
(`LocalWeather`, cells of 0.05 degree, `ISLAND` 34.4 to 35.8 N, 32.0 to 34.7 E, Open-Meteo per
cell and day, disk cache, 300 calls an hour cap), `chatbot/gazetteer.py` with
`data/cyprus_places.json` (510 towns and villages from OSM, `nearest`, `named`, `where`), a new
**`chatbot/routes/weather.py` with `GET /api/weather/at`**, `lib/weather/where.ts` and
`lib/weather/here.ts`, `get_weather` gaining `place`, `lat`, `lon`, docs, fixtures, tests and
screenshots. It looks finished. Conflicts it already has with main: its `routes/weather.py`
collides by file name with main's admin `routes/weather.py` (rename it, for example
`routes/local_weather.py`, or merge its endpoint into main's module); its edits to
`chatbot/agent.py` and `tools/base.py` append after `weather_memory=`, where main appended
`weather_forecast=` and `accommodation=`; `tools/city.py` `get_weather` is edited by both;
`now-line.tsx` was changed by main too. Files the forecast feature would also touch:
`chatbot/agent.py`, `chatbot/tools/base.py`, `chatbot/routes/__init__.py`, `chatbot/prompt.py`,
`chatbot/sources.py`, `lib/weather/map.ts`. Its gazetteer is what island-wide place search and
`forecast_at(place=...)` need, so the forecast feature should depend on it rather than duplicate it.

**(c) PR 65 `claude/weather-settings`** (open, not draft, last updated 2026-11-30, merge base
`d6f3c29`). Its first commits (light rain made visible, the rain's look tuned, the settings window
from the weather cog) are already in main's content. Its remaining diff against main is parking
bays drawn as kerb bay badges: `lib/map/bays.ts` (new), `lib/map/engine.ts` (`Entry.bays`,
`LayerSummary.bays`, the circle and bay layers in `addToMap`), `components/shell/layers-sheet.tsx`
(`Keys`), `components/settings/sections.tsx` (`BaySymbolRow`), `components/bay-icon.tsx`,
`lib/facilities/map.ts`, `components/topics/builtin.tsx`, `components/layers/system-rows.tsx`,
`components/search-providers.ts`. The forecast feature can avoid every one of these files (it
uses a renderer and registries rather than editing `engine.ts` or the sheet, and keeps its units
picker inside its own workspace rather than the settings window).

---

## Part 2. How to draw forecast fields in this stack

### 2.1 Field transport

**Grids and boxes.**

| Domain | Box | 0.05 degree | 0.1 degree | 0.25 degree |
| --- | --- | --- | --- | --- |
| `cyprus`: the island and its seas | 34.0 to 36.0 N, 31.8 to 35.0 E | 65 x 41 = 2,665 cells | 33 x 21 = 693 | |
| `east_med`: Eastern Mediterranean | 30 to 38 N, 24 to 38 E | | 141 x 81 = 11,421 | 57 x 33 = 1,881 |
| `cyprus_fine`: terrain-corrected temperature, if done on the server | 34.5 to 35.75 N, 32.2 to 34.65 E | 0.01 degree: 246 x 126 = 30,996 | | |

How dense the source grid can be is a data budget question for piece 1: Open-Meteo's free tier is
600 calls a minute, 5,000 an hour, 10,000 a day, with fractional weighting for more than 10
variables or more than two weeks (open-meteo.com/en/pricing); how many calls a multi-coordinate
request costs is not stated on the pricing page and must be confirmed. A 2,665-point lattice
refreshed several times a day could exhaust the day if each point counts. The pack format below
does not care where the grid came from (multi-point JSON, or GRIB from DWD ICON-EU, ECMWF open
data or NOAA GFS cut to the box).

**Measured sizes.** `proto/field_sizes.py` (numpy 2.5.5, Pillow 13.0 from the project's own
environment) encodes model-like synthetic fields (smooth blobs drifting hour by hour plus 2 % grid
noise, so these are upper bounds; real interpolated model fields compress better):

| Grid | Scalar PNG (L) per day | Wind u, v PNG (RGB) per day | Wind WebP lossless | Scalar int16 gzip | GPU, a week, RGBA8 | Encode 3 PNGs |
| --- | --- | --- | --- | --- | --- | --- |
| Island 0.05 | 17.7 KB (124 KB a week) | 41.0 KB (287 KB a week) | 28.5 KB | 88.9 KB | 1.71 MB | 114 ms |
| Island 0.1 | 5.5 KB | 12.9 KB | 9.7 KB | 24.0 KB | 0.44 MB | 15 ms |
| East Med 0.1 | 60.0 KB | 161.6 KB (1.1 MB a week) | 106.4 KB | 349.9 KB | 7.32 MB | 453 ms |
| East Med 0.25 | 13.4 KB | 28.1 KB | 21.2 KB | 63.5 KB | 1.21 MB | 63 ms |
| Island 0.01 (fine T) | 159.5 KB | | | 953 KB | 19.86 MB | 1.25 s |

PNG of 8-bit values is 4 to 5 times smaller than gzipped int16 and 12 times smaller than gzipped
float32. Lossless WebP saves another 15 to 30 % but adds a decode path for no real gain at these
sizes: use PNG (what Pillow writes natively, what `chatbot/terrain.py` already reads).

**The format: a PNG strip per variable, model run and UTC day.**

- 24 frames of `nx x ny` stacked top to bottom (frame 0 at the top): an image `nx` wide and
  `24 * ny` tall. UTC days, not local days, so no 23 or 25 hour days at the clock changes; the
  clock works in instants anyway.
- Channels: a scalar is `R = value`, `G = coverage` (255 where the model has data, 0 where it does
  not); a vector is `R = u`, `G = v`, `B = coverage`. Alpha stays 255 (never put data in alpha:
  premultiplication would wipe it). The server fills cells without data from their nearest
  neighbour before encoding, so bilinear and bicubic sampling never blend a value with a nodata
  sentinel, and the filtered coverage channel gives a soft edge.
- Value from byte: `value = offset + scale * byte`, fixed per variable (not per frame, so two
  hours can be blended in the shader without unscaling both differently). Examples: temperature
  `offset -20, scale 0.25` (-20 to 43.75 degrees C in 0.25 steps), wind `offset -40, scale
  0.3137` (plus or minus 40 m/s in 0.31 m/s steps), pressure `offset 950, scale 0.4` hPa. The
  quantum is shown in readouts only when it matters (it never does for colour).
- 16-bit PNG is not an option for data: browsers decode PNGs to 8 bits per channel for canvas,
  `ImageBitmap` and WebGL uploads. Where precision matters (spot tables, chat answers) the numbers
  come from the server as JSON, never from the texture.

**Endpoints** (a new `chatbot/routes/fields.py`; not under `/api/weather`, which main uses for
the admin API and the local-weather worktree for `/api/weather/at`):

```
GET /api/fields                         catalogue: domains, variables, models, runs (short cache)
GET /api/fields/{domain}/{var}/{day}.png?model=icon_eu&run=2026120400
                                        the strip; immutable once the run is in the URL
GET /api/fields/{domain}/{var}/lines?at=...&model=...
                                        isolines, H and L for one hour, GeoJSON (Part 2.4)
GET /api/fields/point?lat=&lon=&hours=48&model=...
                                        the spot forecast at full precision, JSON rows
GET /api/fields/places?q=troodos        gazetteer search for Ctrl K (needs data/cyprus_places.json)
```

The catalogue, in the shape the page needs:

```json
{
  "domains": {"cyprus": {"bbox": [31.8, 34.0, 35.0, 36.0], "nx": 65, "ny": 41, "step_deg": 0.05}},
  "variables": [
    {"id": "temp2m", "label": "Temperature", "unit": "°C", "kind": "scalar",
     "unscale": {"offset": -20, "scale": 0.25}, "ramp": "temperature", "mask": null,
     "downscale": "lapse_rate", "lines": "isotherms", "models": ["icon_eu", "ecmwf_ifs025", "gfs025"],
     "sources": ["open_meteo"]},
    {"id": "wind10m", "label": "Wind", "unit": "m/s", "kind": "vector",
     "unscale": {"offset": -40, "scale": 0.3137}, "ramp": "wind", "flow": true, "mask": null},
    {"id": "waves", "label": "Waves", "unit": "m", "kind": "scalar+direction", "mask": "sea"}
  ],
  "runs": {"icon_eu": {"run": "2026-12-04T00:00Z", "fetched": "2026-12-04T05:12+02:00",
                        "first": "2026-12-04T00:00Z", "last": "2026-12-09T00:00Z",
                        "steps": [{"from": "2026-12-04T00:00Z", "every_h": 1}]}},
  "static": {"terrain": "/api/fields/static/cyprus_terrain.png", "land": "/api/fields/static/cyprus_land.png"}
}
```

**One image per hour or an atlas?** A strip per day: 24 requests saved per day, still small enough
to fetch the day around the clock's moment first and the rest of the week in idle time, and past
days of a run never change (`Cache-Control: public, max-age=31536000, immutable` once `run` is in
the URL; the catalogue itself `max-age=300`). A whole-week strip would be 41 x 168 = 6,888 px
tall for the island, past the 4,096 px some devices allow; a day stays under 2,000 px even for the
East Med box.

**Prototype result** (`proto/strip-texture.html`, `proto/make_strip.py`, run in my own headless
Chrome with SwiftShader): Pillow PNG strips of 65 x 984 (24 frames), as `L` and as `RGB`, fetched,
decoded with `createImageBitmap(blob, {colorSpaceConversion: "none", premultiplyAlpha: "none"})`
and uploaded with one `texImage3D(TEXTURE_2D_ARRAY, 0, internal, 65, 41, 24, 0, format,
UNSIGNED_BYTE, bitmap)`:

```
L as RGBA8:   sum 8154304 want 8154304; probes bad 0; bilinear max off 0.50 -> EXACT
L as R8:      sum 8154304 want 8154304; probes bad 0; bilinear max off 0.50 -> EXACT
RGB as RGBA8: sums 8154844 / 8154668 as wanted; probes bad 0; bilinear max off 0.50 -> EXACT
RGB as RG8:   sums 8154844 / 8154668 as wanted; probes bad 0; bilinear max off 0.50 -> EXACT
```

So: a tall image becomes 24 layers in one call, every byte survives, R8 and RG8 internal formats
work from the same bitmap (a quarter and half the memory of RGBA8), and hardware bilinear
filtering works within a layer (no bleeding between hours, which a 2D atlas would need gutters
for). Because the source is an `ImageBitmap`, WebGL's `UNPACK_*` pixel store flags are ignored, so
the upload does not disturb the state MapLibre caches. This settles transport. It does not measure
speed (SwiftShader is software).

**Decoding on the page.** `fetch` then `createImageBitmap` in the main thread (or a worker, then
transfer the bitmap), upload to GL, and keep a `Uint8Array` copy for hover readouts, value labels
and barbs (draw the bitmap once into an `OffscreenCanvas` with `willReadFrequently` and read it
with `getImageData`; alpha is 255 so canvas premultiplication cannot alter it).

### 2.2 Colour fields

**One custom layer, `forecast-field`** (`lib/forecast/gl/field-layer.ts`), `type: "custom"`,
`renderingMode: "2d"`:

- **Geometry.** The domain's bbox as a quad subdivided 32 x 32 in Web Mercator coordinates
  (0 to 1), projected with `projectTile(a_pos)` from `args.shaderData.vertexShaderPrelude` and
  `shaderData.define`, with the five `u_projection_*` uniforms from `args.defaultProjectionData`
  (the MapLibre 5.24 "custom layer on a globe" pattern, checked in Context7). Today the map is
  Mercator; writing it this way costs nothing and keeps globe and MapLibre 6 open. Compile one
  program per `shaderData.variantName`.
- **Mercator to grid.** The model grid is regular in latitude and longitude, not in Mercator y, so
  the fragment shader computes latitude from the Mercator varying
  (`lat = degrees(atan(sinh(PI * (1.0 - 2.0 * my))))`). Over 2 degrees of latitude, skipping this
  would misplace values by up to about a cell.
- **Sampling.** Bicubic, not bilinear. At zoom 10 a 0.05 degree cell is about 36 px, at zoom 12
  about 145 px: bilinear shows the grid as creased diamonds in every gradient, and banded ramps make
  the creases obvious. Use the cubic B-spline built from four bilinear taps (Sigg and Hadwiger,
  GPU Gems 2, chapter 20): smooth, never overshoots (Catmull-Rom would ring around a sharp front
  and needs clamping to the neighbours' range), four taps per hour. The B-spline softens extremes
  slightly; the legend's footnote covers it ("drawn smooth between the model's points").
- **Time.** Two layers of the array, `a = floor(h)` and `b = a + 1`, mixed by `w = fract(h)` where
  `h` is the clock's moment in hours from the strip's first frame. While playing, tween `w` from
  the previous step to the new one over `FRAME_MS / speed` (650 ms at 1x) with
  `requestAnimationFrame` and `triggerRepaint`, so motion glides between the clock's quarter-hour
  steps; with reduced motion, jump. Vectors are blended as u and v (never as speed and direction).
  Where a model's steps become 3-hourly or 6-hourly, blend across the real step and say so on the
  track (`setTrackMarks`).
- **Colour.** A 256 x 1 RGBA ramp texture per variable, built from stops in value space
  (`lib/forecast/ramps.ts`, pure and testable), sampled with `LINEAR` for continuous ramps or
  `NEAREST` for banded ones. Output premultiplied (MapLibre sets
  `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)` for custom layers). Precipitation and cloud ramps carry
  alpha (no rain is transparent), most others are opaque at the layer's opacity.
- **Masks.** A static land mask texture (`data/cyprus_land_0005.png`, about 640 x 400 for the
  island box at 0.005 degree, R8, rasterised once with Pillow `ImageDraw` from the island polygon
  in `data/cyprus_areas.json`, geoBoundaries ADM0 on main), sampled `LINEAR` for a soft coast.
  Sea-only variables (waves, swell, sea temperature, currents) multiply alpha by
  `1 - smoothstep(0.35, 0.65, land)`. Marine models give no data on land and coarse coasts; the
  server's nearest-neighbour fill plus this mask gives a clean coastline at any zoom. The East Med
  box needs a coarser regional land mask (Natural Earth 10 m land, public domain) for Turkey,
  Syria, Lebanon and Israel; a data question for piece 1.
- **Resolution.** The field is smooth, so draw it into a half-resolution framebuffer in
  `prerender` (only when the camera, the time or the variable changed) and composite it in `render`
  with one tap. That cuts the texture work about four times (a quarter of the pixels at eight
  taps, plus one tap per screen pixel to composite), and between changes it costs one tap a pixel,
  which matters on integrated graphics at device pixel ratio 2.

**Where it sits.** Under `firstLabelLayer()` and over the roads and boundaries, as the environment
rasters already sit (`place()` in `lib/environment/map.ts`), re-placed on every base map swap (its
module subscribes to `useMapUi`'s `basemap` and to `style.load`, like the environment module). On
top of it, a thin coastline line layer from the base source's `water` layer
(`source: "openmaptiles", "source-layer": "water"`, ink `#e4ebf4` at about 0.5), so the island's
outline stays crisp under any colour. The base map's place labels stay on top.

- **Opacity by zoom**: about 0.85 at zoom 9 and below, 0.6 at 11, 0.3 at 13, gone at 14, where the
  twin's city takes over. Slightly lower on the Day base map. Keep the same ramps on both bases.
- **3D buildings**: the DLS city draws from zoom 12.5 and the base map's from 14, where the field
  is fading out. A 2D custom layer draws without depth; placed under the extrusion layers it is
  simply drawn first, so buildings stand over it.
- **The `GroundLayer`** (`ground.ts` `placeWeather`) moves itself under the first layer that is not
  base scenery; `forecast-field` is not in its `SCENERY` pattern, so the ground layer stays under
  the field. In the forecast view it is suppressed anyway (2.7).
- **Terrain**: MapLibre 5.24's custom layers cannot drape over 3D terrain. `renderToTerrainTile`
  and `terrainTileRevision` arrived as experimental in **MapLibre 6.13** (the changelog, entry
  for PR 8588); 6.x is current (6.20.0, 2026-11-27) and removes `map.transform`, the UMD bundle
  and WebGL1. So: the Weather workspace keeps terrain off (as the everyday map does) and may show
  the hillshade raster, which works without terrain. Write the layer to use only `args` and public
  map methods, never `map.transform`, so a later MapLibre 6 upgrade can add `renderToTerrainTile`.
- **No WebGL2** (MapLibre 5 can still fall back to WebGL1): draw a pre-coloured canvas per hour
  through a `canvas` source, as `paintSurface` does today, and say in the Weather panel that this
  browser draws a simpler forecast.

A sketch of the fragment shader, to fix the contract between the server's encoding and the page:

```glsl
#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_field;   // R8 (scalar + coverage in RG8) or RGBA8, one layer an hour
uniform sampler2D u_ramp;         // 256 x 1, premultiplied
uniform sampler2D u_land;         // static land mask
uniform sampler2D u_terrain;      // static ground height, metres = byte * 8
uniform vec4 u_bbox;              // lon0, lat0, lon1, lat1 of the grid's cell centres
uniform vec2 u_size;              // nx, ny
uniform vec3 u_time;              // layer a, layer b, mix
uniform vec2 u_unscale;           // offset, scale
uniform vec2 u_range;             // ramp start and end, in the variable's units
uniform float u_lapse;            // 0.0065 for temperature, 0 otherwise
uniform float u_seaOnly, u_opacity;
in vec2 v_merc;
out vec4 fragColor;

vec4 bspline(sampler2DArray t, vec2 uv, float layer) {   // 4 bilinear taps
  vec2 p = uv * u_size - 0.5, f = fract(p), i = floor(p);
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 s0 = w0 + w1, s1 = w2 + w3, o0 = i - 0.5 + w1 / s0, o1 = i + 1.5 + w3 / s1;
  vec2 a = o0 / u_size, b = o1 / u_size;   // texel centres sit at k + 0.5, so no further offset
  return s0.y * (s0.x * texture(t, vec3(a, layer)) + s1.x * texture(t, vec3(b.x, a.y, layer)))
       + s1.y * (s0.x * texture(t, vec3(a.x, b.y, layer)) + s1.x * texture(t, vec3(b, layer)));
}
// main(): lat from v_merc; uv from u_bbox; v = mix(bspline(a), bspline(b), mix);
// value = u_unscale.x + u_unscale.y * v.r * 255.0; coverage = v.g;
// value += u_lapse * (gridHeight(uv) - texture(u_terrain, uvT).r * 255.0 * 8.0) on land;
// colour = texture(u_ramp, vec2((value - u_range.x) / (u_range.y - u_range.x), 0.5));
// alpha *= coverage * u_opacity * (sea-only ? 1 - land : 1); fragColor = premultiplied colour.
```

### 2.3 Particles

**GPU or CPU.** The twin's wind today is CPU particles on a 2D canvas (up to 1,400). The open
references: earth.nullschool (CPU canvas, `PARTICLE_MULTIPLIER = 7` per pixel of width, so about
11,000 at 1,600 px, `FRAME_RATE = 40` ms, `MAX_PARTICLE_AGE = 100`, trails faded with
`destination-in` at 0.97, the animation stopped and the canvas cleared on every move, started
afresh with new particles when the move ends); mapbox/webgl-wind (ISC, about 300 lines of WebGL,
65,536 particles by default: positions in an RGBA texture, two bytes per coordinate, updated in a
fragment shader with ping-pong framebuffers, drawn as points into a screen texture that is drawn
again each frame at a fade opacity near 0.996). For an island view at 1080p on integrated graphics,
CPU particles top out around 5,000 to 10,000 at 25 fps with the main thread busy; GPU particles
reach tens of thousands at well under 2 ms a frame. **Use GPU particles**, and keep the CPU path
only as the fallback where WebGL2 is missing.

**Design** (`lib/forecast/gl/particles.ts`, host-agnostic: it takes a GL context, the field
textures and a camera matrix):

- **State.** Per particle: position in the field's normalised lon and lat (0 to 1, so particles
  stay put on the map when it pans), age, and a seed. WebGL2 transform feedback (no float render
  target needed) or an `RG32F` texture when `EXT_color_buffer_float` is present.
- **Update pass.** Sample u and v (bilinear is enough for advection; blend the two hours with the
  same `w` as the colour field), convert m/s to a step in normalised coordinates, and scale the
  step so that the screen speed is the same at every zoom: `screen px/s = 4 + 6 * |v|` (the
  existing overlay uses `6 + 9`), converted with Mercator units per CSS pixel `1 / (512 * 2^zoom)`.
  Respawn when the age passes its life (60 to 100 frames, randomised), with a small random drop
  rate that grows with speed (webgl-wind's `dropRate 0.003 + dropRateBump * speed`), or when the
  particle leaves the field or the visible area.
- **Constant density.** Respawn only inside the visible part of the field (the padded view
  intersected with the bbox), and fix the count by screen area, not by field area:
  `N = clamp(round(cssW * cssH / 90), 1500, 24000)` gives about 23,000 at 1920 x 1080, 11,600 at
  1366 x 768 and 3,400 at 375 x 812. Never multiply by the device pixel ratio.
- **Trails.** Draw each particle's segment from its previous to its new position, projected with
  the current camera matrix, into a screen-space trail texture that is first faded (multiply by
  about 0.92 at 30 fps); composite the trail texture over the map. While the camera moves
  (`movestart` to `moveend`), skip the accumulation and draw only the current segments, then
  accumulate again: trails rebuild in under a second, particles never jump, and no reprojection
  of an old screen texture is needed (it would smear under pitch and rotation anyway).
- **Look.** White to pale ink at 0.5 to 0.85 alpha by speed on the Night base, darker ink on Day,
  1 px lines at DPR 1 and 2 (WebGL lines are 1 px; widen to quads only if a design needs it).
  Colour by speed is not needed when the colour field shows the speed.
- **Frame rate.** 30 to 40 fps through a governor, as `lib/weather/map.ts` does for rain: measure
  the median frame, drop to half the particles and shorter lives when it passes 25 ms. Stop when
  the page is hidden, outside the forecast view, or above zoom 12 (where barbs replace particles).

**In the map or over it?** A custom layer that animates makes MapLibre redraw the whole map every
frame; that is why the rain and lightning live on canvases of their own. At island zooms the base
map is cheap (few tiles, no 3D), and particles under the labels read best. Recommendation: host
the particles in the `forecast-field` custom layer (update and trail work in `prerender`, the
composite in `render`) with the 30 to 40 fps governor and the zoom 12 cut-off; before merging,
take a chrome-devtools performance trace at zoom 8 on the owner's integrated GPU. If a full map
frame there exceeds about 8 ms, move the same particle code to its own WebGL2 canvas over the map,
taking the camera from the field layer's `render` (the way `GroundLayer.onCamera` hands it to the
rain), and accept particles over labels.

**Waves and currents.** The same particle system with a different vector field: waves move along
the mean wave direction plus 180 degrees, at a display speed from the period (deep-water phase
speed `1.56 * T` m/s is an honest mapping), longer lives and a third of the density, masked to the
sea by the land texture; currents (0.1 to 0.5 m/s) exaggerated by a stated factor in the legend
("moving 50 times faster than the water").

**Reduced motion.** No particles. A still symbol layer of barbs or arrows on a lattice snapped to
whole fractions of a degree (spacing by zoom so they sit about 70 px apart), the colour field as
usual, time changes that jump instead of gliding. Hover is not needed for any of it.

### 2.4 Isolines and labels

**Isobars, isotherms, freezing level: on the server.** contourpy 1.4.0 (BSD-3-Clause, requires
only numpy 2.0 or later, wheels for CPython 3.13 on Windows 234 KB and Linux 385 KB):
`contour_generator(x=lons, y=lats, z=grid, line_type=LineType.Separate).multi_lines(levels)`
returns joined line arrays per level (checked in Context7). Steps:

1. Upsample the grid four times with Pillow's float mode (`Image.fromarray(z.astype(np.float32),
   "F").resize((4 * nx, 4 * ny), Image.BICUBIC)`), so 0.1 degree isobars are not angular; then two
   passes of Chaikin smoothing on each line.
2. Levels every 2 hPa with `major` every 4 hPa (the page shows majors only when zoomed out);
   isotherms every 5 degrees C plus 0; the freezing level drawn as the snow line: the zero contour
   of `terrain height minus freezing level height` on the fine terrain grid (where snow can lie
   over Troodos).
3. H and L: local extrema over a 9 x 9 window (`numpy.lib.stride_tricks.sliding_window_view` max
   and min) with at least 1.5 hPa prominence, as Point features `{kind: "H" | "L", value}`.
4. Per hour and run, GeoJSON LineStrings `{level, major}`; a few KB for the island, 10 to 30 KB for
   the East Med box; cached immutable with the run in the URL.

On the page: a `line` layer (ink at 0.55, 0.8 px, majors 1.4 px), a `symbol` layer with
`symbol-placement: "line"`, `text-field` the level, `symbol-spacing` about 400 px, the base map's
fonts (Noto Sans: the base map's glyphs do not include Sofia Sans), and a symbol layer for H and L.
Show the nearest hour's lines (lines do not blend; changing them each clock step is fine).

**Why not the browser.** `d3-contour` (ISC, about 3 KB gzip) computes isobands (MultiPolygons),
not lines: their rings include the domain's edges and must be cut, and it would run per hour on
every client. Keep it as the fallback if lines must ever follow the blended time.
`maplibre-contour` (BSD-3, 10 KB gzip) makes contour vector tiles from `raster-dem` tiles through
`addProtocol`; good for terrain contours in a mountain view, not for weather fields.

**The value grid** (Ventusky's numbers on the map): in the browser, from the decoded `Uint8Array`
of the hour pair on show (blended, terrain-corrected for temperature): at `moveend` and on clock
change (debounced 100 ms), sample a lattice snapped to geographic steps chosen by zoom (0.5 degree
at zoom 6, 0.25 at 7, 0.1 at 8 to 9, 0.05 at 10 and above) so the numbers sit about 90 to 110 px
apart and pan with the map, write a GeoJSON source, and draw a `symbol` layer
(`text-allow-overlap: false`, a `symbol-sort-key` favouring land, halo in night `#0e1828`).

**Barbs and arrows**: the same lattice, a `symbol` layer with icons drawn once on a canvas and
added with `map.addImage(id, image, {sdf: true})` (so `icon-color` themes them for Night and Day),
one per 5 knot bucket from calm to 65 knots and over, `icon-rotate` the direction the wind comes
from, `icon-rotation-alignment: "map"`. Barbs in knots for sailors and pilots, arrows in the
chosen unit for everyone else (a toggle in the Weather panel). Images survive base map swaps,
which only move layers.

### 2.5 Libraries

| Library | Licence | Key | Size (min+gzip) | MapLibre 5 | Maintained | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| weatherlayers-gl 2026.9.1 | MPL-2.0 or the vendor's terms of use | No key for the library; WeatherLayers Cloud data needs one | 64 KB, plus deck.gl core 214 KB and layers 57 KB as peers (deck.gl 9.4, luma.gl 9.4) | Through `@deck.gl/mapbox` `MapboxOverlay` (deck.gl's peer range is MapLibre 4.5, 5 or 6) | Yes (September 2026). Depends on `@scarf/scarf` (install analytics) | The most complete (particles, raster, contours, high and low, fronts, grid, controls; PNG data in R or RG with `imageUnscale`, the same format as here). But a second renderer of about 335 KB sharing the GL context with `GroundLayer`, rain and the environment layers, and a dependency on a vendor for the core visual. Not adopted; a good reference for features. |
| deck.gl 9.4.2 | MIT | No | About 270 KB core and layers | Yes, interleaved overlay | Yes | Only worth it with weatherlayers-gl; on its own it still needs a particle layer written by hand. |
| @sakitam-gis/maplibre-wind 2.0.5 | MIT | No | 89 KB | Peer `maplibre-gl >= 3`; globe not documented | Yes (November 2026) | Particles, colourise, arrows over tile or image sources. Its own engine (`@sakitam-gis/vis-engine`), docs mainly in Chinese, little control over placement, blending or masks. Not adopted. |
| wind-layer 0.1.2 | MIT | No | Large | No (OpenLayers and maptalks, 2020) | No | Not usable. |
| maplibre-gl-particle | | | | | Not on npm | Not found. |
| windgl (astrosat) | ISC | No | Small | Mapbox GL v1 era | Last push January 2023 | Reference only. |
| mapbox/webgl-wind | ISC | No | About 300 lines | n/a (plain WebGL) | 1.1k stars | The algorithm to port. |
| MapTiler Weather SDK (@maptiler/weather 4.0.1) | Proprietary (`See LICENSE.md`) | Yes, MapTiler key | 1 MB unpacked, plus `@maptiler/sdk` 5 (its own MapLibre build) | Through MapTiler SDK | Yes | Their data, their key, their map build. Not adopted. |
| maplibre-contour 0.2.0 | BSD-3-Clause | No | 10 KB | Yes (`addProtocol`) | Yes (November 2026) | Terrain contours only. |
| d3-contour 4.0.3 | ISC | No | 3 KB | n/a | Yes (November 2026) | Fallback for browser isolines. |
| contourpy 1.4.0 (Python) | BSD-3-Clause | No | 234 to 385 KB wheel | n/a | Yes | Adopt on the server. |

**Hand-rolled estimate**: `field-layer.ts` 350 lines, `particles.ts` 350, `programs.ts`
(compile, the prelude, shared GLSL) 150, `ramps.ts` 150, `decode.ts` and `fields.ts` (fetch,
cache, CPU copy) 200. About 1,200 lines with no new page dependency, written in the same style as
`lib/weather/ground.ts` and `rain.ts`, which already handle MapLibre 5's matrices.

### 2.6 Downscaling

The models are 7 to 25 km; Troodos rises to 1,952 m within a few kilometres of valleys at 600 to
900 m. Open-Meteo already corrects each requested point's temperature to that point's height from
a 90 m DEM (its `elevation` parameter: "a 90 meter digital elevation model is used" by default;
`elevation=nan` turns it off). So the grid points are right for their own heights, but between
points 5 km apart a smooth interpolation ignores the ridges and valleys between them: on Troodos's
slopes that is easily 3 to 5 degrees C off (6.5 degrees C per 1,000 m times several hundred metres).

**Worth doing, and cheaply on the GPU.** Ship once: a static terrain texture of the island
(0.005 degree, about 640 x 400, R8 at 8 m a step, built from `chatbot/terrain.py`'s Terrain or
GLO-90, a few hundred KB) and the grid points' own heights (Open-Meteo returns `elevation` per
point; a tiny R8 grid, constant). The shader adds `0.0065 * (interpolated grid height minus
terrain height)` over land for temperature, dew point and feels-like. The server applies the same
function (`chatbot/fields/downscale.py`) to every number it states (`forecast_at`, the value grid
it sends to the chat), so the map and the chat agree; a shared JSON fixture tested from Python and
from `node --test` keeps them identical. Do not downscale precipitation, wind or cloud (orographic
rain is in the model; a lapse rate says nothing about it).

Honest wording, in the legend's footnote and in the inspector:

- "Forecast from ICON-EU (7 km grid), run of 06:00. Drawn smooth between the model's points: it
  shows the pattern, not what one street will feel."
- For temperature: "Adjusted for the height of the ground (6.5 °C for every 1,000 m). On calm,
  clear nights cold air settles in valleys, and there it can be several degrees colder than shown."
- For the snow line: "Where the ground is above the freezing level the model forecasts. Snow also
  needs precipitation."
- For waves near the coast: "Waves are modelled offshore; bays and harbours are calmer."

### 2.7 Performance and limits

**Frame budget** on integrated graphics (the owner's Intel class GPU, where the repo already
measured 15.6 ms a frame for a whole-city 3D view and 52 ms with terrain): keep the forecast's own
GPU work under about 4 ms a frame at 1080p. The colour field costs only when the camera, the time
or the variable changes (half resolution, cached); the particles' update and trails cost under 2
ms for 24,000 particles; the map's own redraw at zoom 8 on Night is the unknown to measure in the
particles pull request (section 2.3). Terrain stays off in the forecast view; the 3D city does not
draw below zoom 12.5.

**Memory for 168 hourly frames per variable**: island at 0.05 degree 1.71 MB as RGBA8, 0.43 MB as
R8 and 0.86 MB as RG8; East Med at 0.1 degree 7.3 MB as RGBA8, 1.8 MB as R8. Plus the CPU copy of
the same size. Use R8, RG8 and RGBA8 as the channels need; ten variables loaded at once stays
under 20 MB even for the wide box.

**What to load lazily**: the catalogue at workspace entry; then only the variables on show; the
UTC day holding the clock's moment and the next one first; the rest of the run's days when the
browser is idle (`requestIdleCallback`), stopping when the workspace closes; free a variable's
textures five minutes after it was last shown; isolines per hour as the clock reaches them, one
hour ahead while playing. A new model run swaps in only when all its needed days have arrived.

**At 375 px**: particles about 3,400 (by area); the Weather panel is the workspace's `Side`, which
the shell already turns into a sheet on a phone; the layer picker as a horizontal toggle group or
a select; the legend one line above the clock with a ramp and its unit; the value grid sparser
(spacing from 90 to 120 px); the spot table scrolls sideways with the hour on show pinned; the
meteogram the stage's width. Hover readouts become a tap (the empty-click handler opens the
point's forecast).

**Rain and lightning while the forecast view is open.** The `RainOverlay`, `LightningOverlay`,
thunder and rain sounds, cloud shadows and wash in `GroundLayer`, and the wet roads all show one
place's weather over the whole view, which contradicts an island-wide field. While the Weather
workspace is open, or an answer's forecast layer is on below zoom 11, suppress them: add
`setWeatherSuppressed(reason: string, on: boolean)` to `lib/weather/map.ts` (a set of reasons,
never written to `localStorage`, so the user's "Weather on the map" switch is untouched; `retarget`
uses `CLEAR` while the set is non-empty, and the now line keeps saying the real weather). Keep
the base map's day and night. The environment's own wind (`WindOverlay`) is turned off on entry
with the existing `setWindOn(false)` and restored on leave, so there is one wind on the map. The
RainViewer radar may stay as "observed in the last two hours" beside forecast precipitation.

### 2.8 How an answer reaches the map without a new ui action

The environment surfaces already show the pattern. A forecast tool stores a small GeoJSON layer
(the notable points: the hottest and coldest place on land, the windiest point, the wettest
district, each with a forecast point id such as `fc-34.93500-32.86300`) with `geometry="point"` and
`meta["forecast"] = {"color": "temp2m", "flow": "wind10m", "lines": "mslp", "model": "icon_eu",
"domain": "cyprus", "at": "2026-12-06T15:00"}`. The model calls `show_on_map(layer_ref, "points")`
as for every other layer. On the page, `registerLayerRenderer({id: "forecast", claims: (d) =>
!!d.meta?.forecast, add, remove})` turns the field, the particles and the lines on as the meta
says, and draws the points; `registerLayerKey("forecast", ForecastKey)` gives it the ramp legend in
"On the map now"; `map_clear` removes it; the layer follows the clock because the renderer
subscribes to `useClock`. The tool moves the clock with the existing `clock` ui action
(`ctx.emit({"type": "ui", "action": "clock", "at": ...})`, which `applyClockCommand` runs), and
opens a spot with the existing `inspect` action. So `lib/chat.ts` changes only for `TOOL_LABELS`.

---

## Part 3. The integration map

### 3.1 Where each piece plugs in (on `origin/main`)

| Piece | New files | Plugs into (registry, function, type) | Shared files it must edit (conflict points) |
| --- | --- | --- | --- |
| Fields service | `chatbot/fields/__init__.py`, `domains.py` (boxes, lattices), `fetch.py` (Open-Meteo multi-point, marine, air; throttle, `settings.user_agent`), `pack.py` (strip encode, catalogue), `downscale.py`, `static.py` (terrain and land textures, built by `python -m chatbot.fields.static build`), `service.py` (`class Fields`: `catalog()`, `strip(domain, var, day, model)`, `point(lat, lon, hours, model)`, `lines(...)`, cache in `data/chatbot_cache/fields/`) | A lazy accessor `fields_of(agent)` like `overview.forecast_of`, so routes need no `agent.py` edit | None for the service itself. Static outputs `data/cyprus_terrain_0005.png`, `data/cyprus_land_0005.png` (small, committed like `data/cyprus_areas.json`) |
| Field API routes | `chatbot/routes/fields.py` (`/api/fields`, `/api/fields/{domain}/{var}/{day}.png`, `/lines`, `/point`, `/places`, `/static/*`) | `routers()` | `chatbot/routes/__init__.py` (import and list: also edited by the local-weather worktree) |
| The service on the Agent and in tools | | `Agent.__init__` (`self.fields = Fields(settings, terrain=self.terrain)`), `ToolContext.fields` | `chatbot/agent.py`, `chatbot/tools/base.py` (both edited by the local-weather worktree at the end of the same lists: insert beside `environment=` instead of at the end, to avoid adjacent-line conflicts) |
| Forecast layers on the page | `lib/forecast/index.ts` (registrations), `store.ts` (Zustand: on layers, model, units, status), `fields.ts` and `decode.ts` (fetch, `createImageBitmap`, `texImage3D`, CPU copies), `ramps.ts`, `units.ts`, `gl/field-layer.ts`, `gl/particles.ts`, `gl/programs.ts`, `labels.ts` (value grid and barbs), `lines.ts` (isolines) | `onStyleReady`, `firstLabelLayer`, `getMap`, `useMapUi` (base map), `useClock`, `registerLayerRenderer`, `registerLayerKey`, `registerActiveSources` | `chatbot/web/src/App.tsx` (one `import "@/lib/forecast"` line; insert mid-list) |
| Weather workspace | `components/forecast/panel.tsx` (Side: layer picker, model, units, the spot list), `components/forecast/legend.tsx` (Panels: ramp, unit, model and run, footnote) | `registerWorkspace({id: "weather", label: "Weather", key: "7", order: 25, Side, Panels, onEnter, onLeave})`; `onEnter` sets `setSpan("week")`, `setExpanded(true)`, a fit to the island, terrain off, `setWindOn(false)`, weather effects suppressed | None |
| Layer picker and Layers sheet rows | | `registerLayerGroup({id: "forecast", label: "Forecast", order: 6})`, `registerSystemLayer` per layer with `layerToggle(useForecast, ...)`; the labels reach `<context>` | None |
| Legend | `components/forecast/legend.tsx` | `registerLayerKey("forecast", ...)`, the system layer `Legend` | None |
| Time control | | The existing city clock: `latest()`, `play`, `setSpan`, `setExpanded`; `setTrackMarks("forecast", ...)` for the run, the step change and the end; the layer tweens its blend between steps | None (`routes/clock.py` only if the clock's ceiling should follow the fields' horizon) |
| Weather effects suppressed | | `setWeatherSuppressed(reason, on)` | `lib/weather/map.ts` (small; also edited by the local-weather worktree) |
| Spot forecast table and meteogram | Server: `chatbot/fields/kind.py` (`E.register_kind(E.Kind("forecast", lambda i: i.lower().startswith("fc-"), build, ttl_s=...))`, `E.register_series`), imported by `chatbot/fields/__init__.py`. Page: `components/forecast/table.tsx` (hours as columns, the clock's hour in sodium, a click or Enter on a column calls `setAt`; roving keys from `lib/roving.ts`), `components/forecast/meteogram.tsx` (Vega-Lite through `drawChart`: temperature and dew point lines, precipitation bars with probability, wind as `point` marks with `shape: "wedge"` and `angle`, linked to the clock by `registerTimeChart`) | `KINDS.forecast` (in `lib/forecast/index.ts`), `registerInspectorSection({id: "forecast-table", kinds: ["forecast", "spot"], order: 14})`, `registerEmptyClickHandler({id: "forecast-point", priority: above here})` active in the Weather workspace | Add shadcn `table` (and `scroll-area`) with `npx shadcn@latest add` (new files only) |
| Measured against forecast | `components/forecast/verify.tsx`; server `Fields.verify(station, metric, days)` reading `station_readings` from the memory and the model's earlier runs (Open-Meteo previous runs, or the twin's own archive of fetched runs: a data decision for piece 1) | `registerInspectorSection({kinds: ["weather_station"]})` (the kind is in `chatbot/environment/station_kinds.py` on main) | None, unless the twin archives its own runs in a new memory table |
| Chat tools | `chatbot/tools/forecast.py`: `forecast_map` (variable, at, area, flow, lines, model; returns summary, `layer_ref` of notable points with `meta.forecast`, `data_ref` of districts and sea areas, emits `clock`), `forecast_at` (place or lat and lon, hours, variables, model; returns the hourly `data_ref` for a meteogram, a `layer_ref` of the point, the `fc-` id), `forecast_vs_measured` (station, metric, days) | `DOMAINS += (forecast,)` at the end | `chatbot/tools/registry.py`; `lib/chat.ts` `TOOL_LABELS` (the main checkout's uncommitted voice work edits `lib/chat.ts` elsewhere); leave `get_weather` in `tools/city.py` alone (edited by main and by the local-weather worktree) |
| ui commands | None new: `show_on_map` with the renderer, the existing `clock` and `inspect` actions | `registerLayerRenderer`, `applyClockCommand`, `inspectId` | None |
| Prompt lines | | A new section "## Weather forecasts over Cyprus" after "## Sun, shade, air and weather" and before "## Living sky", one line in "## Choosing the visual", and the radar sentence updated | `chatbot/prompt.py` (also edited by the local-weather worktree) |
| Sources and credits | | `Source(...)` entries for the field models, marine and air (if not covered by `open_meteo`), Natural Earth or geoBoundaries for the coast, `terrain_tiles` reused; `TOOL_SOURCES` for the three tools; a probe `_fields(agent)` in `routes/sources.py`; `registerActiveSources` on the page | `chatbot/sources.py`, `chatbot/routes/sources.py`, `tests/test_sources.py` (all also touched by the local-weather worktree) |
| Deep links | | `registerInspectRoute({id: "forecast-view", match: (id) => id.startsWith("wx-"), open, current, subscribe})`, giving links like `#/e/wx-temp+wind/@34.95,33.20,8.2z/t/2026-12-06T15:00`; forecast points are ordinary entity ids (`#/e/fc-34.93500-32.86300`) | None (`lib/deeplink.ts` untouched) |
| Search in Ctrl K | | `registerSearchProvider({id: "forecast-places", heading: "Forecast", order: 13, remote: true})` over `/api/fields/places`, and `forecast-commands` ("Show the wind over Cyprus", "Forecast at the map's centre", "Show the waves") | Needs `chatbot/gazetteer.py` and `data/cyprus_places.json` from the local-weather worktree |
| Outside card | `components/forecast/outside.tsx` | `registerTopicSection({id: "forecast", topic: "outside", order: 20})` | None |
| Tests and fixtures | `tests/test_fields.py` (pack round trip within the quantum, nearest-neighbour fill, catalogue, immutable headers via the test client, contours, H and L, downscale against the shared fixture), `tests/test_tools_forecast.py`, `tests/fixtures/open_meteo_grid_*.json` (a small lattice), `tests/fixtures/forecast_downscale.json` (shared with the page); page `chatbot/web/tests/forecast-ramps.test.ts`, `forecast-decode.test.ts`, `forecast-time.test.ts` (blend weights, step changes, DST-free UTC days), `forecast-lattice.test.ts` (snapping, barb buckets, particle counts) | `uv run pytest` and `npm test`, offline | `pyproject.toml` and `uv.lock` for contourpy (also changed, uncommitted, by the voice work in the main checkout) |
| Built page | | `npm run build` | `chatbot/static/` as each branch's last commit, "Rebuild the page" |

### 3.2 Recommended order: six stacked pull requests

Each leaves the page working, each is reviewable on its own lane's ports.

1. **Forecast fields on the server.** `chatbot/fields/*` (no contours yet), `chatbot/routes/fields.py`
   registered in `routers()`, the static terrain and land textures and their build command,
   sources entries, fixtures and tests. No page change. Review: `curl` the catalogue, a strip (open
   it as an image: 24 grey frames), a point, and check the headers.
2. **Colour fields and the Weather workspace.** `lib/forecast/*` (store, decode, ramps,
   `field-layer.ts`), the workspace (Alt 7), the Layers sheet group, the legend, track marks, the
   Outside card section, the inspect route for links, Ctrl K commands, `setWeatherSuppressed` in
   `lib/weather/map.ts`, the `App.tsx` import. Temperature, rain, cloud, wind speed colour, pressure
   colour, waves and sea temperature with the mask, terrain-corrected temperature.
3. **Wind, wave and current particles, barbs and arrows.** `gl/particles.ts`, the reduced-motion
   barbs and arrows, the governor, the hand-over from the environment's `WindOverlay`. Includes the
   performance trace and the in-map or overlay decision of section 2.3.
4. **Isolines, H and L, the value grid.** Server half: `chatbot/fields/contours.py` with contourpy
   (`pyproject.toml`, `uv.lock`), the `/lines` endpoint. Page half: `lines.ts` and the value grid
   in `labels.ts`.
5. **The spot forecast.** The `forecast` kind on the server, the table and meteogram inspector
   sections, the empty-click handler in the Weather workspace, Ctrl K places (after the gazetteer
   lands), and "measured against forecast" for weather stations.
6. **The chat chooses the visual.** `chatbot/tools/forecast.py` appended to `DOMAINS`,
   `ToolContext.fields` and the `Agent` wiring, the `forecast` layer renderer reading
   `meta.forecast`, `TOOL_LABELS`, `TOOL_SOURCES`, the prompt section, tool tests. Check with a
   handful of questions only (they spend the owner's credit).

**What can be built at the same time.** After PR 1 (it fixes the API both sides read):

- **Lane A, page**: PR 2, then PR 3 and PR 5's page half, stacked. Files: `lib/forecast/*`,
  `components/forecast/*`, `App.tsx`, `lib/weather/map.ts`.
- **Lane B, server and chat**: PR 4's server half and PR 6's server half (tools, `ToolContext`,
  `agent.py`, `registry.py`, `prompt.py`, `sources.py`, `pyproject.toml`, `uv.lock`, tests), stacked.

The two lanes share no file except `chatbot/static/` (rebuilt last on each branch, by the house
rule) and, at the very end, the page renderer for `meta.forecast` and `TOOL_LABELS` in
`lib/chat.ts`, which belong to Lane B's last commit after it merges Lane A in. PR 4's page half and
PR 6's renderer then go on top of Lane A.

**Before either lane starts**, the local-weather worktree should land first (its route renamed off
`chatbot/routes/weather.py`, rebased or merged onto main), because it owns the gazetteer the
forecast needs and edits six of the same shared files (`agent.py`, `tools/base.py`,
`routes/__init__.py`, `prompt.py`, `sources.py`, `lib/weather/map.ts`); landing it after would put
every conflict on the forecast branches. Later, `/api/weather/at` can read its answer from the
fields service instead of one Open-Meteo request per cell. PR 65's remaining parking bay changes
and the voice work's `lib/chat.ts` and `uv.lock` changes do not overlap with Lane A at all, and
with Lane B only on `uv.lock` (regenerate it with `uv lock` on a conflict) and `TOOL_LABELS`
(a different hunk from the voice refactor).

---

## Appendix: files written for this report

- `proto/field_sizes.py` and `proto/field_sizes.out`: the size measurements of 2.1.
- `proto/make_strip.py`, `proto/strips.js`, `proto/strip-texture.html`: the texture array
  prototype of 2.1 (served from the scratchpad on `127.0.0.1:8791` for the run, then stopped).
- `changelog-maplibre.md`: MapLibre GL JS's changelog as fetched from GitHub, for the 6.x facts.
- Incidental: one attempt to use the shared Playwright browser wrote a page snapshot and a console
  log into the main checkout's `.playwright-mcp/` folder (git-excluded through `.git/info/exclude`):
  `page-2026-12-04T09-50-32-469Z.yml` and `console-2026-12-04T09-50-32-217Z.log`. They were not
  deleted (the rules forbid deleting under the repo). That browser was being driven by another
  agent at the same time (it moved to earth.nullschool.net), so I stopped using it and ran my own
  headless Chrome with a profile in the scratchpad instead.
