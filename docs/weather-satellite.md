# Satellite and lightning over the forecast

What the sky over Cyprus looked like from space, measured: Meteosat's picture and its infrared
every 10 minutes, and the flashes its Lightning Imager saw every 5, in the Weather workspace,
following the city clock through the past. Wave 3 of the weather stack
([weather-forecast-maps.md](weather-forecast-maps.md)); the research is
[weather-research/data-sources.md](weather-research/data-sources.md), section 6.

![The newest visible picture over Cyprus](screenshots/weather-satellite/visible-live.png)

## Using it

- **Satellite** is a layer in the workspace's "On the map" list, after Clouds, with two options:
  **Visible** (by day as the eye would see it from space, by night the city lights with the cloud
  the infrared sees) and **Infrared** (cloud by the cold of its top, day and night alike: white
  whose opacity rises with the cold, clear where the warm ground or sea shows, grey on the Day
  base map, smooth at every zoom). The two are a toggle under the row: Tab reaches it, Left and
  Right move between them, Enter or Space shows one. It opens from the list, the Layers sheet's Forecast group ("Satellite pictures"),
  Ctrl K ("Show the satellite", "Show the infrared satellite", "Play the last 3 hours from
  space", "Show lightning") and links: `#/e/wx-satellite.visible`, `wx-satellite.infrared+lightning`.
- **Time.** The satellite is measured, so it exists only up to its newest picture. While it is on
  show the clock's grain is 10 minutes and the span 6 hours, so the hours just past fill the track.
  Left and Right on the clock's track go a picture at a time: from live, Left shows the picture
  before the newest, and each press another; Right past the newest is live again (and from live
  steps on into the forecast). At a past moment the map
  shows the picture at or just before it; live, the newest, about 20 minutes old. The panel's
  "From space" section says which picture is on show, of when and how old, through `aria-live`.
- **Ahead of now** nothing is drawn and nothing is guessed. Where the reader is looking, beside the
  legend's "No picture ahead of now" (in the strip on a phone), it says "The satellite shows only
  what has happened" with **Show the forecast clouds** for that moment in one action (the keyboard
  lands on the Clouds row); the panel's section says the same and also offers **Go to the newest
  picture**.
- **Play the last 3 hours** sets the clock's range over the last three hours up to the newest
  picture (starting on the half hour), fetches every picture first while a progress bar counts
  them ("Getting the pictures, 7 of 21"), then plays them: each step cross fades in 320 ms with
  nothing blank between, a plain swap under reduced motion. At the end the clock is live again.
- **Lightning** is an overlay (`lightning`) over any layer: Satellite, any forecast field, and on
  by default over Thunder (storm energy). It shows where flashes were seen in the 30 minutes up to
  the clock's moment: a crisp mark on each 10 km cell where they were seen, larger for more
  flashes and fading as they age (the newest bright cyan, the oldest nearly gone), with a night
  ring, over a faint smooth wash where they lit the cloud, which always shows through. Cyan is its
  own colour: it reads over the satellite, every field and both base maps and never looks like
  sodium or signal. The legend gains a line ("Lightning seen from space, 08:40 to 09:10: a mark
  where flashes were seen, larger for more, fainter as they age"); the switch's hint says how near
  the nearest was ("the nearest 207 km from Nicosia"), or "No lightning seen in the 30 minutes to
  09:10", or ahead of now "Lightning is measured: nothing is seen ahead of now".
- **Over the satellite** the forecast's overlays still draw: streamlines (off by default here,
  one switch away, so the picture stays readable), isobars, wind barbs and the stations. Values on
  the map don't apply (a picture has no numbers). The rain radar, when on, sits over the satellite
  and under the place names.
- **A click** on the map reads the point: the cloud the infrared sees there in words and as a
  number (0 clear to 1 thick, cold cloud: the opacity the map draws), the nearest flashes in the
  30 minutes up to the moment, and the spot forecast one action away. Esc closes it.
- **The legend** (a strip on a phone) names the layer, the picture's time and age, the infrared's
  look from "Warm, clear" to "Cold cloud", the overlays' lines and the credit, "Contains EUMETSAT
  Meteosat data", which also shows in the panel, the map's credits and the data sources panel
  (with the newest picture's age).
- **When the service is down** the pictures the twin holds keep showing with their time and age,
  and the panel says the service isn't answering; a picture it can't get says what happened and
  keeps the last one on the map.

| Infrared at night, with the lightning east of Cyprus | Ahead of now: the forecast's clouds, one action away |
| --- | --- |
| ![Infrared at 02:00 with lightning](screenshots/weather-satellite/after-lightning-island.png) | ![The future](screenshots/weather-satellite/future-legend-action.png) |

| Getting the pictures before a play | A reading where the map is clicked |
| --- | --- |
| ![Progress](screenshots/weather-satellite/play-getting-the-pictures.png) | ![The reading](screenshots/weather-satellite/reading-a-point.png) |

## The chat

`satellite_map` (`chatbot/tools/satellite.py`, a domain of its own at the end of `DOMAINS`):

| Question | What it does |
| --- | --- |
| "Show me the satellite" | Plays the last three hours (`hours_back` 3) up to the newest picture; says its time and age |
| "Where are the clouds now?" | The newest picture (infrared at night); answers from the cloud the infrared sees at the island's named places: how many are under cloud, the cloudiest and the clearest |
| "Any lightning near Cyprus?" | The satellite with lightning; answers from its rows: whether any was seen, the nearest with when, where ("280 km south-east of Cape Gata") and how far |
| "Storms coming?" | The forecast's storm energy as before, plus `satellite_map` with lightning and `show` false: the map keeps the storm energy (Lightning is on over it by default) and the answer says whether lightning was seen in the last 30 minutes |

It returns a `layer_ref` whose `meta.satellite` the page claims (`lib/forecast/satellite/index.ts`)
to open the workspace on the satellite, and a `data_ref`: with lightning, one row a flash cell a
picture (time, minutes ago, lat, lon, where, km from the place, area in km², strength); without,
one row a named place with its cloud. A moment ahead of now is a `ToolError` that says to use
`forecast_map`'s cloud and call it a forecast. While the workspace shows the satellite or the
lightning, `<context>` carries `satellite_view` so "and an hour ago?" changes the same view.

![The chat's answer to "Show me the satellite"](screenshots/weather-satellite/chat-show-me-the-satellite.png)

## How it is built

**Server, `chatbot/satellite/`.** EUMETSAT's view service is a GeoServer WMS at
`https://view.eumetsat.int/geoserver/ows`, with no key; its capabilities state `Fees: none` and
`AccessConstraints: none`. Layers read: `mtg_fd:rgb_geocolour` and `mtg_fd:ir105_hrfi` (the
grayscale style) every 10 minutes, `mtg_fd:li_afa` every 5.

- **The catalogue** comes from each layer's own capabilities document
  (`/geoserver/mtg_fd/rgb_geocolour/ows?...GetCapabilities`, about 2 KB, against 280 KB for the
  whole service), whose time dimension is a period, `first/newest/PT10M`. It is read at most every
  five minutes, only when asked, and its last good copy is kept on disk, so a server started while
  the service is down still knows the times.
- **The box** is the forecast's (31.5 to 35.2 E, 33.8 to 36.3 N) with a margin, 29 to 38 E and
  32 to 38 N, so the island's view never shows a frame's edge, drawn in Web Mercator at 1024 by 834
  pixels (about 0.8 km a pixel, finer than the imager over Cyprus). The edge is feathered.
- **Frames** are fetched only when a page or a tool asks for that time: once, behind a lock (asked
  at once, fetched once), at most two at a time, with the settings' user agent, and kept under
  `data/chatbot_cache/eumetview/` (the picture as WebP, about 100 KB; the infrared and lightning
  also as the service's PNG, for the numbers). An answer that is not a PNG is not kept. Frames
  fetched more than 48 hours ago are pruned. Every frame request counts against a daily allowance
  of 432 (the research's budget: three layers every 10 minutes), kept in `allowance.json`; once
  spent, what is held still shows and the page says new pictures come after midnight UTC.
- **The infrared** is the service's grey level (brighter is colder; 0 is no data) read as cloud
  from 58 (clear) to 100 (opaque); measured over Cyprus on 5 Dec 2026: the sea 33 to 37, the land
  47 to 57 by day and 63 to 65 on a clear night, low and middle cloud 70 to 80, high cloud 85 and
  up. The service resamples its 2 km grid by nearest neighbour and sends only about 45 grey levels
  (a palette), which drew as blocks with stair-stepped edges; asking it for bilinear barely helps
  (65 % of neighbouring pixels still equal, against 70 %) at four times the bytes. So the grey is
  smoothed here, a Gaussian of 1.3 pixels (about 1 km), before it becomes cloud. The same number
  is the map's opacity and the tools' `cloud`.
- **Lightning.** The service draws flash areas pre-coloured in a yellow to red ramp, with no counts
  behind it (GetFeatureInfo returns the colour). Each pixel is read back to its place along that
  ramp (an order, not a count: few, more, many flashes; its steps of 0.043 look like one flash
  each, and storms near Cyprus reached 0.04 to 0.23 of it, so strength is spread over that
  stretch). The six frames of the 30 minutes up to the moment become one faint PNG wash (each
  pixel its strongest frame: freshness, 1 now to 0.12 at 25 minutes, times strength; smoothed; at
  most 40 % opaque) and one mark a 0.1 degree cell (`marks` in the window's JSON: its freshest
  time and most flashes), which the page draws as circles. A time range in one request does not
  merge frames (GeoServer returns the first), so each 5 minute frame is fetched once and shared
  by the windows that cover it. Flash cells are gathered into 0.1 degree cells per frame for the
  rows.
- **Drawings are versioned** (`DRAWING`, now `v4`, in the catalogue and in every picture's URL
  as `?d=v4`): a picture's URL is immutable, so a new way of drawing it needs a new address. The
  infrared and the lightning are redrawn from the service's frames the twin keeps, so a new
  drawing fetches nothing again.
- **Routes** (`chatbot/routes/satellite.py`): `GET /api/satellite` (the catalogue),
  `/api/satellite/{visible|infrared}/{stamp}.webp`, `/api/satellite/lightning/{stamp}.png` and
  `.json`, `/api/satellite/point?lat=&lon=&at=`. Ahead of now is 404 with the reason, a frame off
  the layer's step 400, the allowance spent 429, the service failing 503.
- **Sources**: `eumetsat_view` in `chatbot/sources.py` with its credit and a freshness probe (the
  newest picture's age); `TOOL_SOURCES["satellite_map"]`.

**Page, `chatbot/web/src/lib/forecast/satellite/`.**

- `lib/forecast/measured.ts`: a measured layer (`ForecastLayer.measured: { stepMs }`) brings its
  own panel section, legend, Layers sheet row and click reading through `registerMeasuredLayer`;
  `lib/forecast/map.ts` stands the colour field aside for it and sets the clock's grain.
- `lib/clock.ts` gains `grain` (`setClockGrain`, `grainMs`): moments, steps, plays and the track's
  slider fall on it instead of the quarter hour while a measured layer is on show; a moment asked
  for just before the grain arrives (a link's 09:10) lands where it was asked. `setClockStepper`
  lets the layer on show step the clock a frame at a time (`stepPicture` in `rules.ts`).
- `optionAvailable` in `layers.ts`: a measured layer's options can always be chosen (a forecast
  option needs a model with its variable).
- `rules.ts` (pure, tested in `tests/forecast-satellite.test.ts`): the frame at a moment, the
  frames ahead, the last hours, stamps and URLs, ages in words, the opacity by zoom, the
  catalogue and the lightning window read from seconds into ms, the lightning's words.
- `map.ts`: two MapLibre image sources over the box take turns. The next picture is fetched (or
  comes from the HTTP cache: the server marks frames immutable), loaded into the source not on
  show, which keeps its old picture until the new one is in, then faded in over the other with a
  `raster-opacity` transition; four pictures are fetched ahead while the clock plays, and a range
  set on the clock is fetched in the background. They sit right under the forecast's field (so
  above the roads and the hillshade, under the overlays, the radar, the coastline and the labels)
  and put themselves back there whenever the style changes. Opacity fades from zoom 11 to 14.
- `lightning.ts`: the overlay, registered with `registerForecastOverlay` (order 20): the wash as an
  image source and the marks as a circle layer (radius by flashes and zoom, colour and opacity by
  age, a night ring).
- `index.ts`: the registrations, the chat's layer renderer, `satellite_view` in the chat's
  context, Ctrl K and the map's credits. `components/forecast/satellite/`: the panel section, the
  legend, the sheet row and the reading.

## Measured

Playing the last three hours (21 pictures) on 5 Dec 2026, Vite dev build, headless Chromium:

| Where | GPU | Frame intervals while playing (median; 95th; 99th percentile) |
| --- | --- | --- |
| 1440 by 900 | Default (discrete) | 17.6 ms; 18.1 ms; max 18.8 ms |
| 1440 by 900 | AMD Radeon integrated (`--use-angle=d3d11 --force_low_power_gpu`) | 16.7 ms; 16.8 ms; 83.3 ms |
| 375 by 812 | AMD Radeon integrated | 16.7 ms; 16.7 ms; 16.8 ms |

The first play of a stretch fetched 21 pictures from EUMETSAT in about 18 seconds (the progress
bar counts them); plays after that start at once. A picture was a step every 650 ms, each cross
fading in 320 ms. A GeoColour picture is about 100 KB, an infrared one about 75 KB, a lightning
window a few KB.

## Tests

`uv run pytest tests/test_satellite.py tests/test_satellite_tools.py` (fixtures in
`tests/fixtures/satellite/`: three trimmed capabilities documents and four 128 pixel frames over
the same box, recorded on 5 Dec 2026, with lightning east of Cyprus at 00:00 and 00:05 UTC; a fake
fetch and a given clock), and `npm test` in `chatbot/web`.

## Known limits

- The credit wording is the research's proposal, not yet confirmed by EUMETSAT (risk R6).
- The infrared's thresholds are read from the service's grey levels, not from calibrated
  temperatures, so the twin prints no temperatures for cloud tops; on a clear winter night the cold
  ground of the island and Troodos shows as a faint veil.
- Lightning strength is an order along the service's ramp, never a flash count.
- Where a storm fills the cells, the lightning's marks sit on the 0.1 degree lattice they are
  gathered on.
- Rapidly developing thunderstorms (`msg_fes:rdt`) are not shown: the service draws their cells as
  red outlines labelled in a font of its own, which would read as an alarm in this design; reading
  the cells as features is a later step.
- A base map swap during a play (the Night map turning to Day at dawn) reloads the pictures once.
- The page asks EUMETSAT nothing itself; with the allowance spent or the service down, only the
  pictures already held can show.
