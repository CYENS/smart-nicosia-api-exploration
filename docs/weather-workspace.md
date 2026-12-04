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
  air). Until a reader chooses, each layer uses the server's preferred model for it. A chosen
  model that lacks the layer says so and offers the nearest model that has it; it never switches
  by itself. A moment past the model's last hour draws nothing and says so, with "Go to its last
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
`setTrackMarks`. The track mark registry also takes ribbons now (`setTrackRibbon`), for the spot's
wind along the clock in a later pull request. `App.tsx` has one line.

## Known limits

- Direction (streamlines, wave ticks, barbs), isobars and values on the map are wave 2; until then
  the wind's colour is its speed only, and the legend says nothing about direction.
- The probe's "Open the forecast" appears only once the spot forecast's `forecast` kind is on the
  page.
- Rain added up is worked out on the page from the hourly rate, from now (or the clock's range
  start) to its moment.
