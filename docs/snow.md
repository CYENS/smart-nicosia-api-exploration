# Snow falling on Troodos

When it snows on Troodos, flakes fall on the map over the ground where the snow is falling, at
the city clock's moment, and the twin says how it knows. The server's rule is `chatbot/snow/`
(the rule in `rule.py`, the answer in `service.py`), its routes `chatbot/routes/snow.py`, the
chat's tool `chatbot/tools/snow.py` (`get_snow`). The page side is `chatbot/web/src/lib/snow/`
and `components/snow/`.

## The rule

**Snow falls where precipitation falls and the wet bulb temperature on the real ground is at or
below 1 °C.** A falling flake cools as it evaporates, so the wet bulb (the temperature of a
wetted surface in the air) says more about whether it melts on the way down than the air
temperature does: in dry air snow reaches the ground at 3 or 4 °C. Wet bulb schemes partition rain
from snow better than air temperature schemes (Wang et al. 2019, *Geophysical Research Letters*,
doi 10.1029/2019GL085722; Behrangi et al. 2018), and the thresholds found for the change by wet
bulb sit around 0.5 to 1.5 °C (Cui et al. 2020, *Journal of Hydrometeorology*, found 0.5 °C
matched the snow line seen in snow depth in mountain basins). 1 °C is the middle of that, a
little generous, so a marginal snowfall on the summit isn't missed.

- **The wet bulb** is the WMO's psychrometer formula for a ventilated (Assmann) psychrometer, with
  the air's pressure at the ground's height (WMO-No. 8, Volume I, Chapter 4, Annex 4.B):
  `e = e_w(Tw) - 6.53e-4 (1 + 0.000944 Tw) p (T - Tw)`, solved by bisection between the dew point
  and the air temperature. Saturation pressure by Magnus, from the same annex. 20 °C at 50 % gives
  13.8 °C (Stull's fit at sea level says 13.7).
- **Temperature and dew point** come from the forecast fields moved to the real ground by the
  lapse rate, 6.5 °C for every 1,000 m (`chatbot/fields/downscale.py`), exactly as every other
  forecast number of the twin. Without a dew point the rule would fall back to the air
  temperature; every weather model the twin reads has one.
- **"Falling"** is at least 0.1 mm an hour of water. **The rate** in cm of fresh snow an hour is
  that water times 0.7, Open-Meteo's own ratio (7 cm of snow for 10 mm of water), so the twin's
  numbers agree with the snowfall Open-Meteo states.
- **The snow line** is the height at which the wet bulb is 1 °C: above it, what falls is snow.
- **Where**: the rule is worked out on the island's terrain lattice (0.005 degree, about 500 m,
  `data/forecast_static/cyprus_terrain.png`) from the model's 0.05 degree lattice drawn
  bilinearly, the same way the freezing line is (`chatbot/fields/contours.py`), so the edge follows
  the valleys rather than the model's 9 km cells. The island only: the Turkish coast in the top
  of the forecast box is left out.

Open-Meteo's own `snowfall` belongs to the model cell's mean height. ECMWF's cell over Olympos sits
near 1,000 m, so alone it misses the snow on the summit (1,952 m). It is a cross check only: the
evidence names the cell's height and temperature, and `get_snow` quotes Open-Meteo's snowfall at
the summit from the spot forecast's cached answer beside its own.

`tests/test_snow.py` holds the rule's tables (wet bulbs, and snow or rain for given air, dew point,
height and precipitation).

## The ladder of evidence

For a moment (now, the clock's `?at=`, or a forecast moment):

1. **Measured.** A Department of Meteorology station at least 900 m up (on the twin's terrain:
   Chromio below the summit, Troodos square, Prodromos, Kyperounta, Tripylos, Platania,
   Polystypos, Agros, Kilani) with precipitation in the last hour (its six ten-minute gauge
   readings, from the twin's memory) and the air at or below 1.5 °C is measuring snow. The
   station's own ground then counts as snowing, whatever its wet bulb says, and the flakes fall
   within 12 km of it from its snow line up.
2. **Modelled** (or **forecast**, ahead of now): the rule above on the kept model run that covers
   the moment, the default model (ECMWF 9 km) or the one asked for.
3. **A measurement can overrule the model the other way.** The stations near the snowy top (within
   15 km, no more than 600 m below it) whose air, moved up to the top, leaves the wet bulb more than
   1 °C above the threshold say it is too warm for snow there. Only when all of them say so is the
   answer "not snowing", measured. A low station far off says nothing about the summit.
4. **A dry gauge never says "not snowing".** An unheated gauge catches snow badly, so cold air,
   a precipitating model and an empty gauge is said as "the model says snow; the gauge may not
   catch it" (`basis_words`).
5. **Unknown.** A moment no kept run covers and the memory holds no station readings for is
   unknown, never a guess.

States: `snowing` (basis `measured` or `modelled`), `not_snowing`, `unknown`. A future moment is
labelled `forecast` ("Snow forecast on Troodos above 1,900 m").

## The routes

- `GET /api/snow?at=&model=&trial=`: `{"at", "now", "forecast", "trial", "state", "basis",
  "snow_line_m", "where", "summary", "basis_words", "places": [{"id", "name", "lat", "lon",
  "elevation_m", "snowing", "rate_cm_h", "basis", "temperature_c", ...}], "evidence": [...],
  "sources": [...], "model", "mask"}`. The mask is what the page puts the flakes on: the terrain
  lattice cropped to the snow, with what falls as cm of snow an hour (times 100), the height above
  the snow line (snow where it is 0 or more, so the page draws the edge between points), the ground,
  and the wind at 10 m. `trial=troodos` lays snow over Troodos above 1,400 m, marked a trial.
  `max-age=60` for now, 300 otherwise.
- `GET /api/snow/at?lat=&lon=&at=&model=`: `{"snowing": true | false | null, "rate_cm_h", "basis",
  "snow_line_m"}` at a point. The webcams' inspector asks this of a camera's place. A station
  within 5 km and 200 m of the point's height speaks for it when it reads; the model otherwise.
- `GET /api/snow/run?model=&run=`: every frame of a kept run with whether snow falls anywhere on
  the island, the most that falls and the snow line over Troodos; worked out once a run (about
  3 seconds for 145 frames) and kept beside it (`<run>/snow-v1/index.json`).

Nothing here calls a public service.

## The flakes

`lib/snow/flakes.ts`, a canvas of its own over the map's (as the rain's), so the flakes move
without making the map draw again. Each flake belongs to a place: it is born over a point of the
snowing ground, falls from above to that ground (the raised ground with the 3D terrain on, the
flat map's otherwise), carried by the wind there and tumbling, then melts away and is born again.

- **Where they are born**: a point of the screen inside the snow's box is followed down to the
  ground and kept as often as it snows there (`flakeShare` in `lib/snow/mask.ts`: none below the
  snow line or where nothing falls, a few in a trace of snow, all in a heavy fall, thinning over
  the first 45 m above the snow line). So the flakes on screen stay as thick wherever the camera
  is: a pale veil over the massif from the island's height, flakes over the slopes closer in.
- **Near the eye**: when the camera stands low over snowing ground (a view from Troodos), part of
  the flakes are born around the eye, a few within arm's reach, and fall past it, large and soft.
  The map's own near plane sits tens of metres out, so the flakes' canvas keeps no depth.
- **Speed**: near flakes fall at a flake's own speed (about 1 m/s); far ones are quickened, as the
  rain's are, so the veil still moves from the island's height, and their drift is capped.
- **Look**: white soft discs; a fine far flake is a pale point, a near one an out of focus blur,
  and the ones between carry a faint rim so they read on the pale day map. Dimmer at night.
- **What turns them off**: "Weather on the map" off (everywhere, the workspace included: its switch
  says so), the map's weather held back (the Weather workspace without its overlay). Reduced
  motion: one still frame, drawn again when the map moves. A hidden tab pauses them (the frame loop
  stops). A lost WebGL context is built again when the context comes back. A slow machine (median
  frame over 25 ms twice in a row) draws half the flakes at one pixel ratio.
- **The clock**: the page asks `/api/snow` for the clock's moment (a quarter hour), keeps the
  answers, and asks again every five minutes while live. A new moment's mask takes over as each
  flake is reborn, so the snow changes over a few seconds rather than at once.

The Weather workspace has the overlay **Falling snow** ("Flakes where snow is falling",
`lib/snow/overlay.ts`), on by default while the run on show snows somewhere (`/api/snow/run`), the
way the freezing line starts on. It follows the workspace's moment and the field's model when that
is a weather model, and says "Snow falls above 1,900 m, from ECMWF 9 km" under the legend.

Nicosia's own weather look (`lib/weather/`) is unchanged; `lib/weather/map.ts` only gained two
hooks, `onWeatherCamera` and `onWeatherPlace`, that hand the snow the weather layer's camera and a
place for its canvas.

## Saying it

- **The Outside card**: when snow falls anywhere on the island, its first section says "Snowing on
  Troodos above 1,700 m" with its basis on the next line ("Measured at Chromio, below the summit:
  1.4 °C, 0.2 mm in the last hour", or the model and its run), `aria-live` polite, and **Go there**:
  a view from 450 m above the slopes south-east of the snowiest place, looking at it, with the
  ground raised (a view, `lib/view.ts`, so "Back to the map" and the keys come with it). The now
  line gains a snowflake and "Troodos" (the snowflake alone on a phone).
- **The trial**: "Snow on Troodos" in the weather settings' "Try it with", beside the rain and the
  storm. Unlike those, it stays on when the settings close, so Troodos can be visited with it; it
  ends from the same control, from its line ("End the trial") or Ctrl K, and is never remembered.
  The card's line says it is a trial. `window.__snow` (`state`, `trial(on)`, `census()`, `go()`)
  is for browser checks.
- **The webcams' seam**: when `GET /api/webcams?near=<lat>,<lon>&km=15&limit=3` answers, the line
  offers **See it on a webcam**, which opens the nearest camera by its id in the inspector. Any
  failure (the route isn't there: 404) hides it quietly. The route belongs to the "Webcams around
  Cyprus" feature; this one never imports its code.
- **The chat**: `get_snow` (see the prompt's "Snow on Cyprus"). `forecast_map` for snow shows the
  temperature with the freezing line and Falling snow; `forecast_at`'s hours carry `snow_cm` by the
  same rule.

## Limits

- **The 500 m terrain lattice** flattens the peaks: it has Olympos at 1,880 m. The places use
  Olympos's real height (1,952 m); the flakes use the lattice, so with the snow line between those
  heights the summit's place says snow while few flakes fall.
- **The lapse rate** is the standard 6.5 °C a kilometre for both the air and the dew point. On
  calm clear nights cold air pools in valleys; an inversion can put snow lower than the rule says.
- **One wet bulb threshold** for everywhere. The real change from rain to snow is a band (sleet
  between), and depends on the air above the ground the models' surface fields don't carry.
- **Stations' rain gauges** are unheated in the main: measured snow needs a gauge that caught some.
- Out of scope: **snow lying on the ground** (whitening the terrain by depth), ski lifts, road
  closures.
