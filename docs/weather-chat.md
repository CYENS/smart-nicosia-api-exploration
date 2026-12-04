# The chat chooses the forecast visual

The chatbot reads the weather forecast for the whole of Cyprus and its sea and answers with the
visual that fits the question: the right field in the Weather workspace at the right moment (or
played over a range), the spot table for a place, or a station's measured against forecast, with
words that name the model and its run and hold only numbers a tool returned. Wave 2 of the weather
stack; the brief is [weather-forecast-maps.md](weather-forecast-maps.md) ("The chat").

## Asking

| Question | What opens |
| --- | --- |
| "Will it be windy at Lady's Mile tomorrow afternoon?" | The wind at 10 m with streamlines at Saturday 15:00, the clock there, Lady's Mile marked and its spot card open; the answer gives the wind and gusts there, where it blows from, and how far the four models disagree |
| "Is the forecast right today?" | The nearest weather station (to the shared location, the open spot, else Nicosia) in the inspector with its measured against forecast chart; the verdict with its numbers |
| "When does the dust arrive and how bad?" | The dust field played over three days, and a PM10 chart at the place with the EU daily limit |
| "Will it snow on Troodos?" | The temperature with the 0 °C line played over the days, Mount Olympos marked, and its spot card with the meteogram |
| "How big are the waves at Paphos?" | The waves from EWAM (MFWAM past 78 hours) with wave ticks, and the Paphos card's sea rows |
| "Where is it coolest at 3 pm?" | The temperature at 15:00 with values on the map, the coolest and warmest named places marked |
| "Storms coming?" | Storm energy (CAPE) played over a day or two with the rain radar on, the rain at the place charted, and the weather warnings |

Follow-ups change the same view: "And on Sunday?", "what about gusts?", "in knots", "with ICON".
A moment past a model's run says so and shows its last hour, naming a model that reaches it; a
quantity no model maps (snow, fog, lightning) shows the nearest field and says so; a place outside
Cyprus gets a plain answer that these forecasts cover Cyprus, and the island's field.

## How it is built

**Server, `chatbot/tools/forecast.py`**, a tool domain appended at the end of `DOMAINS`:

- `forecast_map`: a field (every layer and option of the workspace, and pressure as isobars over
  the wind), a moment or a range, a model, overlays by id, a place. It reads the kept model runs
  through `chatbot/fields/summary.py` (the lattice and the named places at a moment, the two frames
  either side blended, rain a step's rate, temperatures moved to the ground's height, exactly as
  `GET /api/fields/point` and the map read them) and returns the range over the island (land for
  temperatures, sea for waves) with where the highest and lowest are, the value at the place, how
  it changes over the range, the model with its grid and run, `beyond` and `instead`. It sends the
  existing `show_layer` (a layer whose `meta.forecast` names the field, option, model, overlays and
  moment) and `clock` commands itself. Its `data_ref` is one row per model step with a column per
  field (`dust`, `pm10`, `pm10_highest`...), its `places_data_ref` the five highest and lowest named
  places, linked to the marks by id.
- `forecast_at`: the spot table of `chatbot/spotcast` at a place (the gazetteer's towns, villages,
  peaks, beaches, capes and harbours, or any place the twin knows, or a point), the hours asked,
  the days in brief, and how far ECMWF, ICON-EU, ARPEGE and GFS disagree, all from the spot's one
  cached answer. It sends `inspect` for the spot (`fcw-` wide when the place is the whole answer).
- `forecast_vs_measured`: a Met Department station by id or name, or the nearest one to a place,
  through `Spotcast.verify`: the verdict in plain words with the mean error, the typical miss, the
  worst hour and the hours compared, a day or up to three. It opens the station.
- Each result has a `spoken` line for a spoken turn. Every model has its own entry in
  `chatbot/sources.py` (`model_<dataset>`), so the data sources panel and the chart credits name it.

**The prompt** (`chatbot/prompt.py`, before the voice rules): which visual fits which question,
when to play a range, how to say how sure it is, `beyond`, `instead`, places outside Cyprus, and
that every number comes from the tools. **The context**: while the Weather workspace is open, the
page says which field, model and overlays are on show and which spot is open (`forecast_view` in
`<context>`), so a follow-up changes the same view.

**Page, `chatbot/web/src/lib/forecast/chat/`**, no new `ui` action:

- `answer.ts` (pure, tested in `tests/forecast-chat.test.ts`): `meta.forecast` read into the
  workspace's state. An overlay goes through its own registered rule (a choice equal to its default
  is dropped, so links stay short), one not registered yet is remembered on and shows once its
  module loads, and one that doesn't go over the layer is skipped. The group's model is chosen only
  when the workspace wouldn't show the answer's by itself.
- `index.ts`: the layer renderer `forecast` (the workspace's `ForecastKey` already gives its
  legend), which opens the workspace through its own store and marks the named places (a click
  opens their spot); leaving the answer (its layer taken off, a new chat, or a later answer drawing
  visuals of its own) puts the map back as the workspace does on leaving; the chat context; and the
  spot's wind as a ribbon under the clock's track while a spot forecast is open.
- `lib/registries/chat-context.ts`: what a feature adds to each question's context.
- `lib/clock.ts`: a moment asked for before the clock's track arrived no longer stops the range it
  was asked to play (a chat answer on a page just opened).

## Checking it

`uv run pytest tests/test_forecast_tools.py` (the fake bucket's run of 19 Oct 2026 and the spot
fixtures of 4 Dec 2026; every clock is given). `npm test` in `chatbot/web` for the mapping. The
seven questions were asked once on the lane, and the screenshots are in
[screenshots/weather-chat/](screenshots/weather-chat/).

## Known limits

- Overlays named by an answer before their wave 2 modules land (streamlines, wave ticks, isobars,
  the 0 °C line, values) are remembered and show once their modules are merged; until then the
  map has the field and the answer's own marks only.
- The spot card opens on the reader's own spot model; an answer read from another model says so in
  its words.
- The map's value at a place (the kept grid run) and the spot table's (Open-Meteo's point forecast,
  read hourly) are the same model read two ways and can differ by a little; the prompt quotes the
  spot's for the place.
