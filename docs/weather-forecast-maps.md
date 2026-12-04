# Weather forecast maps: design brief

Status: brief, 4 Dec 2026. It is the shared reference for every pull request in the weather
stack. The research behind it is in [weather-research/](weather-research/):
[references.md](weather-research/references.md) (what windy.com, Ventusky, earth.nullschool and
windy.app do, and what to take from each),
[data-sources.md](weather-research/data-sources.md) (which forecast data covers Cyprus and how to
fetch it gently) and
[rendering-and-fit.md](weather-research/rendering-and-fit.md) (how to draw it on MapLibre and
where each piece plugs into this codebase). Where this brief and a research report disagree, the
brief wins; where the brief is silent, follow the report and say so in the pull request.

## What we are building

Forecast visuals for people who read the weather closely: sailors, kiters and windsurfers on the
south coast, hikers and skiers on Troodos, paragliders, farmers, photographers and stargazers,
people sensitive to Saharan dust, storm watchers and drone pilots. The subject is the whole island
and the sea around it, not only Nicosia. Three things, in this order of importance:

1. **The Weather workspace.** The map flies out to Cyprus and shows the forecast as animated
   fields: wind, rain, cloud, temperature, pressure, waves, air and dust, following the city clock
   into the future.
2. **The spot forecast.** For any place or point: a time by variable table in the manner of
   windy.app's, a meteogram, and the nearest station's measurements set against what was forecast.
3. **The chat chooses the visual.** A question such as "will it be windy at Lady's Mile on
   Saturday afternoon?" comes back as the right field on the map at the right moment, plus the
   table, with every number from a tool.

## Principles

1. **The map is the screen, and there is one clock.** No second timeline. The city clock, which
   already reaches into the forecast on main, is the only time control.
2. **Colour says how much, motion says which way, and the number is always printed.** Legend
   boxes, the probe, the table and the optional values on the map all carry figures. Colour never
   carries a value alone.
3. **Where nothing is happening, nothing is drawn.** The low end of every ramp is transparent, so
   calm air, dry sky and clean air show the night base map and the eye goes to the weather.
4. **Sodium and signal belong to the chrome.** `#ffae45` means live, now or selected and `#ff5a4e`
   means alarm. Neither appears as an ordinary data value, so a 25 knot cell never looks selected
   and a 35 °C cell never looks like an alarm. Signal is allowed only at real danger thresholds.
5. **Say what it is.** Every field names its model with its grid size and run ("ECMWF IFS 9 km,
   run of 06:00 UTC"), says it is drawn smooth between the model's points, and never stretches a
   model past its last hour. A moment no source covers is unknown, never a guess. Measured values
   sit beside forecast ones wherever a station is near.
6. **Standard, obvious, reachable.** Every control is a shadcn component with the WAI-ARIA
   keyboard pattern, visible focus and sodium for selected. Everything works at 375 px, by
   keyboard alone and with `prefers-reduced-motion` (still arrows or barbs, no autoplay, jumps
   instead of glides). None of the reference products manages this; we do.
7. **The default screen stays calm.** The weather lives in its workspace, in Layers sheet rows and
   in the Outside card, never across the top.
8. **Gentle on public services.** Whole grids come from open data read in the background, never
   from one request per map view. Point forecasts are cached per cell.
9. **The state is in the URL.** Layer, model, moment and the open spot survive a reload and can be
   shared.
10. **No clutter borrowed from the references.** No upsell, no consent wall, no white panels on a
    dark map, no legend whose unit changes only by a hidden click, no rainbow for every quantity.

## The Weather workspace

Opened from the rail, the Layers sheet, Ctrl K and Alt 7 (1 to 6 are taken).

**On entering:** fit the camera to the island inside the panels' padding, set the clock's span to
a week and expand it, keep terrain off, and quiet the city effects that show one place's weather
over the whole view (the rain, lightning, thunder, cloud shadows and the environment's own wind).
Suppress them by reason, never by writing the user's saved switches, and put everything back on
leaving.

**Right column (the workspace's `Side`; a sheet on a phone):**

- A list of layers with roving focus, one colour field on at a time. The active layer shows its
  sub option inline beneath it: Wind (10 m, gusts, 100 m), Rain (rate, accumulated over the
  clock's range), Clouds (total, low, middle, high), Temperature (air, feels like), Waves (all,
  swell, wind waves), Sea temperature, Air (PM2.5, PM10, dust, UV), Thunder (CAPE).
- Overlays as switches, usable over any layer: Streamlines, Isobars, Values on the map, Stations.
- The model, as a select that names the grid ("ECMWF 9 km", "ARPEGE 10 km", "ICON-EU 6 km",
  "GFS 13 km", later "Cyprus Met WRF 2.5 km"). A layer the chosen model lacks says so and offers
  the nearest model that has it; it never switches silently.
- Units for the open layer (m/s, knots, Beaufort, km/h for wind; °C; mm; hPa; m), remembered.

**Legend:** a vertical stack of labelled boxes at the map's right edge, inside the camera padding:
the unit on top with a visible unit menu, each box with its number in Sofia Sans Condensed tabular
figures. Under it, one quiet line with the model, grid and run, and a footnote where honesty needs
one ("Drawn smooth between the model's points", "Adjusted for the height of the ground", "Waves
are modelled offshore; bays and harbours are calmer"). On a phone it becomes a horizontal strip
above the clock. It is never dropped.

**Probe:** a click or tap on the map shows the active layer's value at that point, the wind, and
the nearest station with its distance and age ("Larnaca airport, 6 km, 10 minutes ago"), with one
action: open the spot forecast. The readout is offset so it does not cover place names.

**The clock in this workspace:** day names along the forecast, a 1 hour or 3 hour step, Left and
Right arrows stepping it, play with speed. Marks on the track show the model's run time, where its
steps become 3 hourly or 6 hourly, and where it ends. When a spot is open, a thin ribbon under the
track is coloured by the forecast wind (or the open layer) at that spot, so the windy afternoons
are visible before scrubbing. The forecast part of the clock keeps the look it has on main.

**Under the field:** a very low contrast hillshade in night tones so relief reads through, the
field at 70 to 85 percent opacity under the base map's labels, a crisp coastline on top, and the
field fading out between zoom 11 and 14, where the twin's city takes over.

## Layers

First wave, in the order they appear in the list. Encodings follow the research
([references.md](weather-research/references.md), sections 4 and 5).

| Layer | How it reads | Data |
| --- | --- | --- |
| Wind 10 m and gusts | Colour field with transparent calm, white streamlines; still arrows or barbs under reduced motion. Gusts use the wind ramp so the two compare | ECMWF IFS 9 km by default |
| Temperature and feels like | Colour field corrected for ground height, optional values on the map, the 0 °C line in winter | as the model |
| Rain rate, and rain accumulated over the clock's range | Colour field, transparent when dry; steps at 1, 5, 10, 25, 50, 100 mm for accumulation | as the model |
| Cloud: total, low, middle, high | White whose opacity rises with cover | as the model |
| Pressure | Isobars every 2 hPa with value pills and H and L marks. Never a colour field at island scale | as the model |
| Waves: height, direction, period; swell; wind waves | Colour field over the sea only, short white ticks moving along the mean direction | DWD EWAM to 78 hours, then Météo-France MFWAM |
| Sea temperature | A narrow ramp from 14 to 30 °C, values on the map | Météo-France |
| Air: PM2.5, PM10 | Colour field in the European Air Quality Index bands, transparent when good | CAMS Europe |
| Dust and UV | Dust in an ochre to wine family that stays clear of sodium; UV in the WHO bands | CAMS global |
| Thunder: CAPE | Colour field, transparent below 250 J/kg | as the model |

Later waves: wind aloft, visibility and fog, freezing level and snow, humidity, currents, satellite
and lightning from EUMETSAT, the Department of Meteorology's own 2.5 km WRF as a model, the wide
Eastern Mediterranean view for dust plumes and fronts, model disagreement.

## Colour ramps

Ramps are our own, defined once as value stops in `chatbot/web/src/lib/forecast/ramps.ts` and
used by the field, the legend, the spot table and the charts alike. Rules, each with a test:

- The low end is transparent for everything that is mostly absent.
- Lightness rises or falls steadily within a ramp, so magnitude survives colour blindness and
  greyscale. Hue may turn, as weather readers expect.
- No stop sits near sodium `#ffae45` or signal `#ff5a4e`, except signal at a stated danger
  threshold.
- Legend and table use steps; the field may interpolate.
- Wind stops at 0, 2, 4, 6, 8, 10, 12, 14, 17, 20, 25 and 30 m/s, with the kiteable 6 to 12 m/s
  in the most distinguishable greens and yellows. Temperature gives most of its stops to 5 to 40
  °C with a crisp step at 0 °C.
- A "colour blind friendly ramps" setting swaps in perceptually uniform ramps.

## The spot forecast

A spot is any place (a town, a beach, a peak) or any point: an entity of kind `forecast` with an
id such as `fc-34.93500-32.86300`, opened in the inspector and, from the chat, on the stage. The
full anatomy is in [references.md](weather-research/references.md), section 6. In short:

- **Header:** the place, the height of the spot and of the model's ground there (it matters on
  Troodos), the nearest station, the model picker and the 1 hour or 3 hour step.
- **Table:** a WAI-ARIA grid with sticky day and hour headers and a sticky label column. Rows in
  collapsible groups: wind (direction arrow pointing downwind, speed and gusts in ribbon cells
  from the wind ramp), air (temperature, feels like, water temperature), sky (icon, three thin
  cloud bars, rain as a bar with its figure), sea at coastal spots (waves as bars with direction,
  height and period, swell), sun and moon. Night columns sit on a darker tint.
- **Now and selected:** now is a sodium rule, the clock's moment is a sodium outline around its
  column. Enter on a column sets the city clock there and the map follows.
- **Meteogram:** temperature and dew point lines, rain bars, wind with direction marks, on the
  clock's time line.
- **Measured against forecast:** for the nearest station, the measured wind as a filled line with
  gust marks, the forecast dashed and starting a day in the past so today's error shows, the
  temperature beneath, and a one line verdict in plain words ("The forecast is running 2 m/s low
  today").
- **Second wave:** compare models as stacked blocks, a per day "Models agree" or "Models differ by
  4 m/s" badge from the spread, kite size and sea breeze rows on spots tagged for them, a small
  tide line on harbour spots (the tide in Cyprus is about 0.3 m).

Loading shows skeleton rows with the labels already there; empty and error states say what
happened and what to try.

## Models and data

Summarised from [data-sources.md](weather-research/data-sources.md); read it before fetching
anything.

- **Whole grids** come from Open-Meteo's open data on AWS (CC BY 4.0), read over HTTP ranges with
  the `omfiles` reader. That spends nothing from the public API's daily allowance and is the same
  data the API serves, so the map and the spot table agree. A collector job refreshes a model
  when its run lands. Because previews and fresh worktrees run without the collector, a first
  request with an empty cache also fetches, once, behind a single flight lock.
- **Fallback:** the public API's `bounding_box` for the default model only, under a daily cap.
  Never the 0.05 degree lattice through the public API: it would spend the whole free day.
- **Default map model:** ECMWF IFS 9 km (`ecmwf_ifs`), hourly to 90 hours and 15 days in all.
  ARPEGE Europe, ICON-EU (the native grid dataset; the regular one froze on 30 Nov 2026) and GFS
  are the alternatives.
- **One registry of models.** Extend `PROVIDERS` and `WeatherForecastService` in
  `chatbot/weather_forecast.py` (grid fields on `ProviderSpec`, a point and several models in the
  Open-Meteo fetch, `spot()`), rather than adding a second forecast client. Fix on the way: the
  provider labelled "ECMWF ~9 km" asks for `ecmwf_ifs025`, which is 25 km.
- **Spots** stay on the public API: about 14 calls for a spot with four models, marine and air,
  cached an hour per 0.05 degree cell, under one shared hourly cap.
- **Domains:** `cyprus` is 31.5 to 35.2 E, 33.8 to 36.3 N on a 0.05 degree display lattice. A
  coarser `east_med` box comes later.
- **What the page receives** (the contract between the server and the page; detail in
  [rendering-and-fit.md](weather-research/rendering-and-fit.md), section 2.1):
  - `GET /api/fields`: the catalogue of domains, variables (unit, scale and offset, mask, which
    models have it) and, per model, the run, when it was fetched and its valid times.
  - `GET /api/fields/{domain}/{var}/{day}.png?model=&run=`: one PNG per variable, model run and
    UTC day, the day's frames stacked top to bottom, 8 bits a channel (a scalar in R with coverage
    in G; a vector as u in R and v in G with coverage in B), immutable once the run is in the URL.
    Frames are the model's real valid times; the catalogue lists them, and nothing invents an hour
    the model did not produce.
  - Precise numbers (the probe, the table, the chat) come from JSON, never from the texture.
- **When a source is down** the last good run stays up with its age, a stale model is marked as
  such, and a model is never silently replaced by another.
- Every source gets its entry in `chatbot/sources.py` with its licence and credit, and its
  fixtures for offline tests.

## Drawing

Hand written WebGL2 on the existing MapLibre map, with no new page dependency: a custom layer
that samples a texture array smoothly, blends the two frames either side of the clock's moment,
colours through a ramp texture and masks sea only layers to the sea; GPU particles positioned
geographically so they survive pans, their count set by screen area and capped on small screens;
isolines computed on the server. The reasons, the shader contract and the measurements are in
[rendering-and-fit.md](weather-research/rendering-and-fit.md), part 2.

## The chat

Answers use what the page already understands: a `layer_ref` whose `meta.forecast` names the
field, flow, lines, model and moment (claimed by a registered layer renderer), the existing
`clock` action to move time, and the existing `inspect` action to open a spot. No new `ui` action.

| Question | Visual |
| --- | --- |
| "Will it be windy at Lady's Mile tomorrow afternoon?" | The wind field and streamlines at that moment, and the spot table |
| "Is the forecast right today?" | Measured against forecast for the nearest station |
| "When does the dust arrive and how bad?" | The dust field played over the next three days, and a PM10 chart with the limit line |
| "Will it snow on Troodos?" | Temperature with the 0 °C line and the Olympos meteogram |
| "How big are the waves at Paphos?" | The wave field with the sea rows of the spot table |
| "Where is it coolest at 3 pm?" | The temperature field with values on the map |
| "Storms coming?" | CAPE with the radar, the warnings, and rain over time at the place asked about |

Tools: `forecast_map` (variable, moment, model, overlays), `forecast_at` (a place or a point,
hours, models) and `forecast_vs_measured` (a station, a metric, days), in a new `forecast` domain
appended to `DOMAINS`, each returning a `layer_ref` and a `data_ref`, each listed in
`TOOL_SOURCES` and `TOOL_LABELS`, with a prompt section on which visual fits which question.

## The stack

One stack of pull requests on top of this brief, one Opus 5.5 extra high session each. Sessions in
the same wave run at the same time and keep to their own files.

| Wave | Pull request | Owns |
| --- | --- | --- |
| 0 | This brief and the research | `docs/weather-forecast-maps.md`, `docs/weather-research/` |
| 1 | Forecast fields on the server | `chatbot/fields/`, `chatbot/routes/fields.py`, the grid half of `chatbot/weather_forecast.py`, `collector/` job, static land and terrain textures |
| 1 | The Weather workspace and colour fields | `chatbot/web/src/lib/forecast/` (except `spot/`), `components/forecast/` (except `spot/`), the suppression hook in `lib/weather/map.ts` |
| 1 | The spot forecast | `chatbot/spotcast/`, `chatbot/routes/spotcast.py`, the `spot()` half of `chatbot/weather_forecast.py`, `chatbot/gazetteer.py`, `lib/forecast/spot/`, `components/forecast/spot/` |
| 2 | Streamlines, wave ticks, barbs and arrows | `lib/forecast/gl/particles.ts` and the reduced motion symbols |
| 2 | Isobars, H and L, values on the map | `chatbot/fields/contours.py`, `lib/forecast/lines.ts`, `lib/forecast/labels.ts` |
| 2 | The chat chooses the visual | `chatbot/tools/forecast.py`, the prompt section, the layer renderer for `meta.forecast` |
| 3 | Proposed after review: Cyprus Met WRF, satellite and lightning, the wide dust view, compare models, sport rows | |

Shared files that more than one pull request must touch (`chatbot/routes/__init__.py`,
`chatbot/sources.py`, `chatbot/web/src/App.tsx`, `pyproject.toml`, `uv.lock`,
`chatbot/static/`): add one line or one entry, in the middle of a list rather than at its end, and
resolve by keeping both sides. `chatbot/static/` is rebuilt, never merged by hand.

## For the owner, none of it blocking

- EUMETSAT's view service needs no key, but its credit wording was not confirmed; settle it before
  the satellite layer ships.
- RainViewer's free tier is for personal and educational use; ask whether a research centre's
  public demo fits.
- Copernicus Marine's 4.2 km Mediterranean waves are readable, but the licence expects a
  registered user: registering (free) unlocks the best coastal waves.
- The Department of Meteorology publishes its 2.5 km WRF as open WMO data. A short email would
  confirm its run times, grid and the attribution it wants.
- The Cyprus Institute's WRF-Chem may be the best local air forecast; no public feed was found.
