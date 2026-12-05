# The Weather workspace and its colour fields

The forecast over the whole of Cyprus and its sea, drawn as colour fields on the map and moved
through the days by the city clock. Pull request 2 of the weather stack's first wave; the design
is [weather-forecast-maps.md](weather-forecast-maps.md), the server it reads is
`chatbot/fields/` (`/api/fields`).

## Using it

- **Open it** with Alt 7, from the Layers sheet (its Workspaces list, or any row of its Forecast
  group), from Ctrl K ("Show the wind over Cyprus", "Show the waves", "Show the dust"...) or from
  the Outside card's "Open the forecast".
- **On entering** the camera flies out to the island, flat and north up, inside the panels'
  padding; the clock shows a week and opens; terrain stays off; and the city effects that show one
  place's weather over the whole view (the rain, the lightning and thunder, the cloud shadows, the
  environment's own wind) are held back. Leaving puts all of it back, the camera included. The
  reader's own switches are never written: the weather is held back by a reason
  (`setWeatherSuppressed("forecast", true)` in `lib/weather/map.ts`), the clock is opened without
  remembering it, and the environment's wind and terrain are switched back on if they were on.
- **The right column** (a sheet on a phone) lists the layers, one colour field at a time; the open
  one shows its sub options inline: Wind (10 m, gusts, 100 m), Temperature (air, feels like), Rain
  (rate, added up over the clock's range), Clouds (all, low, middle, high), Waves (all, swell,
  wind waves), Sea temperature, Air (PM2.5, PM10, dust, UV), Thunder (CAPE). Up and Down move
  between the layers, Enter or Space turns one on (or off again), Tab goes into its options.
- **The model** select names the grid ("ECMWF 9 km", "ARPEGE 10 km", "ICON-EU 7 km", "GFS 13
  km"; "EWAM 5 km" and "MFWAM 9 km" for waves; "CAMS Europe 10 km" and "CAMS global 40 km" for the
  air; "Cyprus Met WRF 2.5 km" for the Department's own model). Until a reader chooses, each
  layer uses the server's preferred model for it. A chosen model that lacks the layer says so and
  offers the nearest model that has it; it never switches by itself. It says so where the reader
  is looking: in the legend's place on the map (the phone's strip), with what the model gives
  ("It gives wind, temperature, rain and isobars") and "Show it from" the nearest model; under the
  layer's row, one Tab from it; and in the Model section. The words are announced, and after
  "Show it from" the keyboard is on the model select. While a model is chosen, the rows of the
  layers it has none of say "Not in" it, and its missing options are muted, before they are
  picked. A model's own words for a field replace the legend's usual ones (the WRF's wind is the
  value at each frame, not the hour's mean). A moment past the model's last hour draws nothing and says so, with "Go to its last
  hour" and, when another model reaches that moment, "Show it from" that model.
- **The clock** steps by 1 or 3 hours on the model's grid (Left and Right on its track, Shift for 6
  hours, Space plays), names the days across the track, and carries marks for the model's run,
  where its steps become 3 or 6 hourly, and its last hour (`[` and `]` stop at them).
- **The legend** is a stack of labelled boxes at the map's right edge (a strip above the sheet on a
  phone): the layer, its unit (a menu for the wind: m/s, knots, Beaufort, km/h), a box per step
  with its number, then the model, grid and run and the footnotes that honesty needs ("Drawn
  smooth between the model's points", "Adjusted for the height of the ground", "Waves are
  modelled offshore; bays and harbours are calmer"). The boxes are coloured as the field shows them
  over the dark map; the transparent low end is a hatched box.
- **The probe**: a click or tap on the map shows the layer's value there at the clock's moment
  (from `/api/fields/point`, the server's own numbers), the wind, and the nearest weather station
  with its distance and age, beside the point rather than over its name. "Open the forecast" opens
  the spot forecast (`fc-<lat>-<lon>`) when that kind is on the page. Esc closes it.
- **Colour blind friendly ramps** swap every ramp for viridis (and one blue for rain added up), at
  the same values, so the legend keeps its numbers.
- **Links**: `#/e/wx-<layer>.<option>~<model>` with the clock's own `#/t/<moment>` brings the
  layer, model and moment back after a reload (`wx-wind.gusts~ecmwf_ifs`).

## How it is drawn

`lib/forecast/gl/field-layer.ts` is one MapLibre custom layer in hand written WebGL2, with no new
page dependency:

- the domain's box as a 32 x 32 mesh in Web Mercator, projected with MapLibre's own `projectTile`
  (`args.shaderData`), so it is ready for the globe;
- a cubic B-spline from four bilinear taps per frame, so the 5 km grid never shows as creased
  diamonds and never overshoots;
- the two frames either side of the clock's moment, mixed by how far along it is; vectors mixed as
  u and v; a rain rate over a 3 hour step kept a rate; the mix glides over the clock's 650 ms step
  while it plays and jumps under reduced motion;
- a 256 x 1 premultiplied ramp texture from `ramps.ts` (linear, or nearest for banded ramps);
- the sea only layers faded out over the server's 0.005 degree land mask, and temperature
  corrected by 6.5 °C a kilometre between the model's own ground and the real ground, over land
  (the server's terrain and model ground textures);
- drawn into a half resolution framebuffer in `prerender`, only when the camera, the moment or the
  field changed, and composited with one tap a pixel in `render`; fading from 0.85 at zoom 9 to
  nothing at 14, a little lighter on the Day base map.

It sits under the base map's labels with a very low contrast hillshade under it and a crisp
coastline over it (`map.ts`), re-placed whenever the base map changes. Where WebGL2 is missing,
`gl/simple-field.ts` paints each moment on the CPU into a canvas source, and the panel says this
browser draws a simpler forecast.

Strips (`frames.ts`) are one PNG per variable, model run and UTC day, decoded with
`createImageBitmap` (no colour conversion, no premultiplying), read back once into a CPU copy
for the probe and the fallback, and uploaded into a texture array, one layer a valid time. The day
around the clock's moment comes first, the rest of the run in idle time; a set unused for five
minutes is freed. The server's 503 while it reads a run from the bucket shows as "fetching" and the
page asks again.

## Ramps

`lib/forecast/ramps.ts`, tested in `tests/forecast-ramps.test.ts`: a transparent low end for what is
mostly absent; OKLab lightness monotonic in every ramp; nothing within a clear distance of sodium
or signal (signal only from UV "very high"); the brief's wind stops with the kiteable 6 to 12 m/s
in greens and yellows; temperature with most stops between 5 and 40 °C and a crisp step at 0 °C;
rain added up in steps at 1, 5, 10, 25, 50, 100 and 200 mm; PM2.5 and PM10 in the European Air
Quality Index's bands as revised by the EEA in 2024; UV in the WHO's bands.

## Plugging in

Everything goes through registries: `registerWorkspace` (Alt 7), `registerLayerGroup` and
`registerSystemLayer` (the Forecast group, whose labels reach the chat's context),
`registerLayerKey("forecast")` (the legend of a forecast answer's layer, for the chat's pull
request), `registerActiveSources`, `registerSearchProvider` (Ctrl K), `registerTopicSection` (the
Outside card), `registerInspectRoute` (`wx-` links), `registerEmptyClickHandler` (the probe) and
`setTrackMarks`, and overlays register with `registerForecastOverlay` (below). The track mark registry also takes ribbons now (`setTrackRibbon`), for the spot's
wind along the clock in a later pull request. `App.tsx` has one line.

## Overlays for wave 2

Streamlines and wave ticks, isobars with H and L, and values printed on the map are overlays: each
is its own module that registers with `registerForecastOverlay` from `lib/forecast/overlays.ts`
and never edits the workspace, the store or the map controller. The workspace attaches an overlay
while the Weather workspace is open, a layer it applies to is on show and its switch is on, and
detaches it when any of that stops (the layer changes, the switch goes off, the reader leaves).
While nothing is registered the panel shows no overlay section.

**Registering** (`ForecastOverlay`):

| Field | What it is |
| --- | --- |
| `id` | Lower case letters, digits and `_`, starting with a letter (`streamlines`, `wave_ticks`). It goes into the page's link. |
| `label`, `hint` | The switch in the panel and the muted line under it. |
| `order` | Lower first in the panel's "Over the wind" section. |
| `layers` | The layers it goes over: a list of `LayerId`s, a test `(layer) => boolean`, or every layer when left out. |
| `defaultOn` | Whether it starts on: `true`, `false`, a list of layers or a test. Off when left out. |
| `attach(ctx)` | Draws it and returns its own cleanup. Called once per attachment, never twice without the cleanup in between. |

**The switches** are kept per layer of the list (Wind, Temperature, Waves...; a layer's sub options
share them) in the store's `overlays`, remembered on this device. Only what differs from an
overlay's default is kept, and it is carried in the link: `wx-wind.10m+isobars-streamlines` turns
isobars on and streamlines off over the wind (`+` arrives percent encoded in the address bar and
reads back the same). A link that names an overlay before its module has loaded still turns it on
once it registers. The rules are pure functions in `lib/forecast/overlay-state.ts` and
`lib/forecast/link.ts`, tested in `tests/forecast-overlays.test.ts`.

**The context** (`OverlayContext`) an overlay gets:

| Member | What it gives |
| --- | --- |
| `map` | The MapLibre map. |
| `beforeId()` | Add your layers before this id: above the colour field, under the coastline and the place labels. |
| `ownLayers(ids)` | Name the layers you add, so the twin keeps them in that place when the base map is swapped. |
| `shown()` | The layer, its option, the field's variable and model, the model group, the wind's unit and the colour blind switch. |
| `catalog()` | The catalogue as the page read it (`lib/forecast/catalog.ts`). |
| `moment()`, `playing()`, `reducedMotion()` | The clock's moment (ms), whether it plays, and `prefers-reduced-motion` (still symbols instead of particles). |
| `frames(variable, { model? })` | Frames of any catalogue variable through the field's own strip loader and cache: `wind10m` while temperature is the field on show, `wave_dir` for wave ticks. The model is the one asked for, else the field's when it has the variable, else the server's preferred model for it; null when no model has it. Fetching starts at once, the day around the moment first, and follows the clock; the frames are never freed while the overlay is attached. |
| `sample(variable, lon, lat, { model? })` | A value at a point at the clock's moment, bilinear in space and blended in time. |
| `onChange(fn)` | Hear `"moment"` (also every step of the glide while the clock plays), `"field"` (layer, option or model), `"units"`, `"frames"` (frames of a variable you asked for arrived), `"motion"` and `"place"` (the base map was swapped). Returns how to stop; detaching stops it for you. |
| `repaint()` | Ask the map to draw again (for a custom layer). |

**Words in the legend**: an attached overlay can add one short line under the legend's quiet line
with `setOverlayLegend(id, "Lines follow the wind at 10 m")` from `lib/forecast/overlays.ts`, and
clears it with `setOverlayLegend(id, null)` in its cleanup (unregistering clears it too). The
legend (`components/forecast/parts.tsx`) shows the lines in the panel's order of the overlays,
through `useOverlayLegendLines()`; on a phone they join the strip's one line. The motion overlays
and the isobars both use it ("Isobars every 2 hPa").

Two more things in `lib/forecast/overlays.ts`, added in wave 2 for the lines and numbers:

| Export | What it does |
| --- | --- |
| `setOverlayHint(id, hint)` | Replace the overlay's switch hint while it runs (the stations in the future say why they are dimmed); `null` clears it, in the cleanup. |
| `refreshForecastOverlays()` | Ask the workspace to read the overlays' `layers` and `defaultOn` tests again, for a test that reads something that changes. The freezing line is on by default only while the run on show goes below 0 °C somewhere; it calls this when the run's index says so. Nothing attached is detached by the call alone. |

An overlay may be attached while a base map is still loading (the base map follows the clock's
day and night): add sources and layers inside `onStyleReady` from `lib/map/engine.ts`, and again
on `"place"`.

The motion overlays (`streamlines`, `wave_ticks`, `barbs`) are described in
[weather-motion.md](weather-motion.md).

`frames()` returns an `OverlayFrames`: the `variable` (its unit, kind, offset and scale), the
`model`, the `domain` (box, `nx`, `ny`, row order), the valid `times`, `position()` (the two frames
either side of the moment and the blend `w` between them; for the field's own run, the same glide
the field shows), `ready()`, `frame(i)` (raw RGBA bytes, `nx * ny * 4`), `cell(i, cell)` (decoded:
a scalar's `value`, a vector's speed with its `u` and `v`, east and north, toward), and
`sample(lon, lat)`.

**A worked example**: arrows on a lattice, moving with the clock. A real wave 2 overlay would draw
barbs from a sprite, thin by zoom and skip cells the model doesn't cover; the shape is the same.

```ts
// lib/forecast/arrows.ts, imported once (for example from lib/forecast/index.ts's neighbours).
import type { GeoJSONSource } from "maplibre-gl"

import { registerForecastOverlay } from "@/lib/forecast/overlays"

registerForecastOverlay({
  id: "arrows",
  label: "Wind arrows",
  hint: "Which way the wind blows, every 10 km",
  order: 10,
  layers: ["wind", "temperature", "rain", "clouds"],
  defaultOn: ["wind"],
  attach: (ctx) => {
    const SRC = "forecast-arrows-src", LAYER = "forecast-arrows"
    ctx.map.addSource(SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } })
    ctx.map.addLayer({
      id: LAYER, type: "symbol", source: SRC,
      layout: { "text-field": "↑", "text-rotate": ["get", "deg"], "text-allow-overlap": true, "text-rotation-alignment": "map" },
      paint: { "text-color": "#e4ebf4", "text-opacity": 0.8 },
    }, ctx.beforeId())
    ctx.ownLayers([LAYER])

    const draw = () => {
      const wind = ctx.frames("wind10m") // the wind, whatever the field on show
      if (!wind?.ready()) return
      const features = []
      const [w, s, e, n] = wind.domain.bbox
      for (let lat = s; lat <= n; lat += 0.1) {
        for (let lon = w; lon <= e; lon += 0.1) {
          const v = wind.sample(lon, lat)
          if (!v?.covered || v.u === undefined || v.v === undefined || v.value < 1) continue
          const deg = (Math.atan2(v.u, v.v) * 180) / Math.PI // where it blows toward, from north
          features.push({ type: "Feature", properties: { deg }, geometry: { type: "Point", coordinates: [lon, lat] } })
        }
      }
      ;(ctx.map.getSource(SRC) as GeoJSONSource).setData({ type: "FeatureCollection", features })
    }
    draw()
    const stop = ctx.onChange((what) => {
      if (what === "moment" || what === "frames" || what === "field") draw()
    })
    return () => {
      stop()
      ctx.map.removeLayer(LAYER)
      ctx.map.removeSource(SRC)
    }
  },
})
```

Checks for an overlay's pull request: it appears in the panel only over the layers it names, its
switch is a shadcn `Switch` reached by Tab, its layers sit between the field and the coastline after
a base map swap, it follows the clock while playing (or stays still under reduced motion), and its
cleanup leaves the map as it found it when the reader switches it off, changes layer or leaves.

## Lines and numbers over the field (wave 2)

Four overlays from `lib/forecast/lines-and-numbers.ts`, their rules pure and tested in
`tests/forecast-lines.test.ts`:

- **Isobars** (`isobars`, `lib/forecast/lines.ts`), over every atmospheric layer, off until switched
  on: the server's lines for the frame nearest the clock's moment, thin ink lines, a pill with the
  pressure along each line, and H and L with the pressure under them where a centre is in view.
  Every 2 hPa, or every 1 hPa when 2 would draw two lines or fewer across the view
  (`isobarStep`); while the clock plays the step holds until 2 hPa would draw four, so it never
  flickers. The legend's line under its caption says the step. From the field's model when it has pressure, else
  the reader's weather model, else the server's preferred one (GFS's dataset has none), and then
  the caption names it: "Isobars every 2 hPa, from ECMWF 9 km".
- **Freezing line** (`freezing_line`, same module), over the temperature: the 0 °C line, white and
  dashed on a dark casing so it reads on either side of the ramp's crisp step at 0 °C, labelled
  "Freezing, 0 °C". On by default while the run on show goes below 0 °C anywhere in the box (the
  server's index), which in winter means Troodos and the Taurus.
- Lines belong to a frame: they are never blended or morphed. A new frame's lines come in on the
  second of two sources and the two cross fade over 280 ms (MapLibre paint transitions); under
  reduced motion they swap at once.
- **Values on the map** (`values`, `lib/forecast/labels.ts`), on by default over the sea's
  temperature: the field's number on a lattice of whole multiples of 2, 1, 0.5, 0.25, 0.2, 0.1 or
  0.05 degree, the finest that keeps them 80 px apart (100 on a phone). Read from the overlay
  context's frames at the clock's moment, bilinear and blended as the field is drawn, moved to the
  ground's height for the temperature (`lib/forecast/ground.ts` reads the same static textures as
  the shader), added up over the clock's range for rain added up, in the reader's unit; over the
  sea only for a sea layer. Where a number's four neighbours print the same it is left out on
  every other point, so a flat field is not wallpaper. The numbers are images drawn in Sofia Sans
  Condensed with tabular figures and a night halo (`lib/forecast/label-images.ts`: the base map's
  glyphs are Noto Sans only); their symbol layer sits under the place names, which are placed
  first, so a number that would cover one is left out.
- **Stations** (`stations`, `lib/forecast/stations.ts`), off until switched on: every weather
  station of the Department of Meteorology (`/api/environment/stations?island=1&at=`, the reader
  the spot forecast uses) as a button on the map with the measured wind as an arrow pointing where
  the air goes, the temperature, and over the wind layer the wind's speed in the reader's unit. A
  click or Enter opens the station in the inspector; Tab reaches one mark, the arrow keys move to
  the nearest mark that way (only marks in the map the panels leave visible), Home and End to the
  westernmost and easternmost, Esc back to the map. Live, and at past moments the twin's memory
  holds. Where nothing is measured (the future, or a station with nothing then) each station is a
  small quiet dot, 6 px of ink at 45 % with a hairline night ring, so the field and the values on
  the map read through and around it; its button is still 24 px across, and the focused one grows
  back to the disc so the sodium ring has something to sit on (`markLook` in station-rules.ts).
  The switch's hint says why. Crowded marks give way to those with a reading.

## Measured layers (wave 3)

A layer of the list can be measured rather than forecast: the Satellite
([weather-satellite.md](weather-satellite.md)). Its entry in `layers.ts` carries
`measured: { stepMs }`; `lib/forecast/map.ts` then stands the colour field aside, sets the clock's
grain to the frames' step (`setClockGrain` in `lib/clock.ts`) over a 6 hour span, and gives the
reader's span back when a forecast layer is shown again. The module that draws it registers its
pieces with `registerMeasuredLayer(id, { Panel, Legend, RowSummary, RowLegend, probe, Overlay })`
from `lib/forecast/measured.ts`: the panel shows its `Panel` where a forecast layer shows its model
(and hides the 1 or 3 hour step), the map its `Legend` and `Overlay`, the Layers sheet its row
pieces, and a click on the map calls its `probe`. Overlays name it in `layers` like any layer
(streamlines and isobars go over it; values on the map leave it out). The Lightning overlay
(`lightning`, order 20, on by default over Thunder) is measured too and goes over every layer.

## Known limits

- Direction is drawn by the motion overlays (streamlines, wave ticks, barbs:
  [weather-motion.md](weather-motion.md)); isobars, the freezing line, values on the map and the
  stations by the overlays described above.
- Values on the map are read from the strips (8 bits a channel), so they agree with the probe's
  exact number within the strip's step: 0.15 °C for temperature, 0.05 °C for the sea, 0.16 m/s for
  the wind. A number near a half can round the other way.
- On cold nights the pressure reduced to sea level bulges up over Troodos and an H can sit on the
  mountain: it is the model's own sea level pressure, not a weather system.
- The probe's "Open the forecast" appears only once the spot forecast's `forecast` kind is on the
  page.
- Rain added up is worked out on the page from the hourly rate, from now (or the clock's range
  start) to its moment.
