# The spot forecast

For any place or point of Cyprus and its sea: the week ahead in a table in the manner of
windy.app's, a meteogram, and the nearest weather station's measured wind set against what was
forecast for it. The design is in [weather-forecast-maps.md](weather-forecast-maps.md) ("The spot
forecast") and the anatomy in [weather-research/references.md](weather-research/references.md),
section 6.

## Using it

- **Ctrl K**, then a place: "Forecast for Troodos", "Forecast for Lady's Mile". The places are the
  island's 510 towns and villages from OpenStreetMap and the peaks, capes, beaches, marinas and
  harbours weather readers ask for (`chatbot/gazetteer.py`).
- **Ctrl K**, "Forecast at the map's centre", or **right-click the map**, "Forecast here".
- **A link**: `#/e/fc-34.92391-32.88173` opens the spot (latitude, longitude, five decimals);
  `#/e/fcw-34.92391-32.88173` opens it wide (the chat opens either with its `inspect` action);
  `~sport` and `~compare` after a wide id turn the kite and sea breeze rows on there and compare
  the models (`#/e/fcw-34.60500-33.00800~sport~compare`, as the chat sends for "Is it kiteable
  this weekend?").
- **The Weather workspace's probe**: "Forecast for this point" opens the spot there.

And back: **"Show on the map"** opens the Weather workspace on the layer of the row last read
(waves for the sea rows, temperature for the air, the wind when none), leaves the clock where it
is, and reads the spot with the workspace's probe.

**"Open wide"** puts the table, the meteogram and the station chart on a sheet across the page,
with narrower columns, so that at 1440 px five and a half days of 3 hour columns read without
scrolling; on a phone it is a full height sheet that scrolls sideways under the sticky labels. The
grid keys work as in the card; Esc or Close gives the keyboard back to "Open wide".

The inspector shows, top to bottom:

1. The spot's own height (from the DLS 2019 terrain tiles the twin already reads), the model's own
   ground height there, how far out the waves are modelled, and the nearest station with its
   distance and the age of its last report.
2. The model (ECMWF 9 km, ICON-EU 6 km, ARPEGE 10 km, GFS 13 km), the step (1 hour for the first
   two days then every 3 hours, or every 3 hours), the wind unit (m/s, knots, Beaufort, km/h: the
   Weather workspace's own choice, so the map, its legend, the probe and the table always agree),
   "Follow the clock", "Compare models", and at a coastal spot "Kite and sea breeze" with the
   rider's weight. On a phone they fold into one Options button. All are remembered on the device
   (the sport rows spot by spot: on at the tagged beaches unless turned off).
3. The table, a WAI-ARIA grid. Groups: Wind (direction arrows pointing downwind, wind and gusts as
   ribbon cells from the wind ramp, a mark where gusts are half again the mean), Air (temperature
   tinted from its ramp, feels like, the sea's temperature once a day at coastal spots), Sky (icon,
   high, middle and low cloud as three bars, rain as a bar with its figure; rain chance and snow
   where a model gives them), Sea at coastal spots (waves with direction, height and period, swell,
   and near a tide gauge the tide), Dust and UV, Sun and moon. Night columns sit darker. Now is a
   sodium rule, the city clock's moment a sodium outline. On a phone the groups other than Wind
   start closed. Each day's header carries a badge, "Models agree" or "Models differ by 4 m/s"
   (or by so many °C, or mm of rain, when that is what parts them most), in the reader's unit.
   - **Compare models**: the wind, gusts, temperature and rain become a block of rows each, one
     row per model on the same columns, in the same ribbon cells and ramps; the reader's own model
     is marked in sodium (its name and a bar at the row's edge). It reads the spot's one cached
     answer: no further request.
   - **Kite and sea breeze**, after the gusts: the kite size in m² for the rider's weight (a range
     from the mean wind to halfway to the gusts; a dash when too light or too strong; "off" when the
     wind blows off the land), and the sea breeze as a bar per column, full when likely and half
     when possible. The notes under the table say the rules in a line each.
   - **Tide**, at a coastal spot within 12 km of a live gauge: the modelled sea level ahead as a
     thin line across the columns, high water a filled dot and low water a ring; under the table,
     the gauge's measured level of the last 30 hours as a small line, its last reading, and the
     next high and low water. A harbour or marina with no gauge near says so ("No tide gauge near
     enough: the nearest is Pomos, 20.8 km away.").
4. The notes that keep it honest: temperatures moved to the spot's height, a model that ends early,
   ECMWF's 6 hourly steps after 144 hours, where the waves are modelled.
5. The meteogram: temperature and dew point, rain bars, the wind and gusts with direction marks.
6. Measured against forecast at the nearest station: the measured wind as a filled line banded by
   the wind ramp, each hour's highest 10 minute wind as ticks, the forecast dashed from a day back
   and on ahead, the temperature beneath, now, and a verdict from the last six hours ("The forecast
   is running 2 m/s low today against Larnaca airport over the last six hours"). A weather station's
   own inspector has the same chart.

### Keyboard

The table: Tab enters it once; arrows move a cell; Home and End go to the row's ends (with Ctrl,
the grid's); Page Up and Page Down move a day; Enter (or a click) sets the city clock to the
column; Esc goes back to the model picker. The day headers are the grid's first row: up from the
first group reaches them, Left and Right (and Page Up and Down) move a day, the line under the
table gives the badge's reasons, and Enter (or a click) opens them in a popover with "Compare the
models"; Esc closes it and gives the keyboard back to the day. Every cell says its day, time and value ("Friday 14:00,
wind 4.1 metres per second from the north-west, gusts 7"); the line under the table reads out the
column in view of the keyboard or the pointer. The charts: Tab focuses one, Left and Right move its
cursor an hour (or a column), Enter moves the clock there, the readout above says what is under it.

## How it is built

Server, `chatbot/spotcast/`:

- `weather_forecast.py` (the provider seam): `open_meteo_point` asks one point for several models
  at once (`models=ecmwf_ifs,icon_eu,arpege_europe,gfs_seamless`, columns come back as
  `<variable>_<model>`); `WeatherForecastService.spot(lat, lon, models, step)` caches per 0.05 degree
  cell, models and step, in memory and on disk, one request per key however many ask at once, a
  failure tried again after a minute. The 3 hour view is thinned from the hourly answer on the
  models' own UTC steps, rain summed over the three hours and gusts the highest of them, so one
  upstream call feeds both. Times are read as Unix seconds and told in Nicosia time, so a change to
  or from summer time inside the week reads right.
- `places.py`: the island's outline (`data/cyprus_areas.json`) for at sea or on land and the
  distance to the coast, and the names: "Troodos" at a named place, "Over Limassol" or "Near
  Kakopetria" on land, "Off Cape Greco" at sea. The outline leaves out the Sovereign Base Areas,
  so a point by a village is on land whatever it says. Beaches, capes, marinas and harbours ask the
  models for their nearest cell (land or sea), towns for a land cell.
- `sea_air.py`: the marine API with `cell_selection=sea` (with `nearest`, most of the coast gets
  nothing, since the wave models' cells next to land are land), and the air quality API in its
  default domains (CAMS Europe, CAMS global for the UV index).
- `astro.py`: sunrise and sunset, the moon's phase, how much is lit, moonrise and moonset.
- `table.py`: the columns, one model's rows, the days, the notes; temperatures moved from the
  height Open-Meteo answered for (the cell's centre) to the spot's own at 0.65 °C per 100 m.
- `verify.py`: a station's 10 minute readings from the twin's memory, hour by hour, against the
  Previous Runs API: the value each model gave a day before for the hours behind, the latest run
  ahead, and the verdict.
- `kind.py`: the `forecast` entity kind, its series (the next 24 hours of wind) and its moment
  (the clock's moment written as the clock writes it, "Sat 5 Dec, 15:00", from the spot's own
  clock).
- `compare.py`: each model's wind, gusts, direction, temperature and rain on the table's own
  columns, and each day's agreement. The rule: at each column where two or more models give a
  value, their spread is the highest less the lowest; a day's spread is the mean over its columns
  (the rain's, the most less the least the models add up over the day). Each is set against 2 m/s
  of wind, 2 °C and 3 mm of rain (rain only when a model has 1 mm or more): below all three the
  models agree, otherwise the one furthest past its mark is named, the wind first on a tie.
- `sport.py`: the kite size, about 2.2 times the rider's kilograms over the wind in knots (the
  bigger end for the mean wind, the smaller for halfway to the gusts; under 11 knots too light,
  over 35 or gusts over 45 too strong; kites of 4 to 18 m²; a wind within 60 degrees of straight
  off the land is offshore). The page has its own copy (`lib/forecast/spot/sport.ts`, since the
  weight is on the device); both are tested on `tests/fixtures/spotcast/kite_cases.json`. And the
  sea breeze, hour by hour: from 2 hours after sunrise to 1 hour before sunset, the land warmer
  than the sea by 3 °C (likely) or 1.5 °C (possible), the wind at 850 hPa no stronger than 7 or 10
  m/s (4 or 7 when it blows off the land), cloud under 50 or 80 %; the lowest of the four, at most
  possible when no model gives the wind aloft; a day's span is its longest likely run, else its
  longest possible one.
  - The land's temperature: the spot's own at a point on land; behind a beach, cape, harbour or a
    point at sea, the model's 2 m temperature 8 to 16 km inland (one call a cell and model an
    hour, only while the sport rows are on). The sea's: the day's from the marine forecast. The
    wind aloft: the middle of ICON-EU, ARPEGE and GFS (ECMWF 9 km gives none at 850 hPa).
  - Which way a shore faces: the tagged beaches say their own (`data/cyprus_places.json`,
    `water_sports`); elsewhere `places.facing` works it out from the island's outline.
- `tides.py`: the IOC Sea Level Station Monitoring Facility's five live gauges (Limassol `leme`,
  Larnaca `larn3`, Paphos `pafo`, Paralimni `para1`, Pomos `pomo`): the last 30 hours as 10 minute
  means, spikes over half a metre from the middle left out, drawn about their mean (the datum is
  the gauge's own); ahead, Open-Meteo's marine `sea_level_height_msl` (the tide and the air's
  pressure) with its high and low waters. One request a gauge every 15 minutes at most. The data
  sources panel reads its freshness from what was read (`tides.health`).
- `chat.py`: what `forecast_at` adds for the chat: each day's agreement in words, the kiteable
  hours and kite sizes, the sea breeze, the tide, and the wide id with `~sport` and `~compare`.
- `chatbot/routes/spotcast.py`: `GET /api/forecast/spot?id=&model=&step=`,
  `GET /api/forecast/places?q=`, `GET /api/forecast/verify?station=&model=&at=`.
- `chatbot/environment/stations.py` keeps every station in the Department of Meteorology's file
  (55 on 27 November, 54 on 4 December) and records them all; what reads the five around Nicosia
  (`stations()`, `readings_at()`, the surfaces, the comparisons) is unchanged. Airfields and the
  port give their runway's or gate's wind where they have no mast.

Page, `chatbot/web/src/lib/forecast/spot/` and `components/forecast/spot/`:

- `ramps.ts`: no ramps of its own. Every cell takes the legend box of the Weather workspace's
  ramp (`lib/forecast/ramps.ts`: wind and gusts, temperature, rain, waves, the sea's temperature,
  UV, dust, PM10 and the three cloud levels), in its colour blind set when chosen, so a cell and
  the map's legend show the same colour for the same value; what is kept here is the step lookup
  and an ink that keeps 4.5 to 1 over each box (black or white where the theme's inks fall short).
  The units are the workspace's (`lib/forecast/units.ts` and its store).
- `map-link.ts`: "Show on the map", each row's layer and option.
- `table.ts`: rows (with the compare blocks and the sport and tide rows), cell text and words, the
  keyboard (the day row too), where now and the clock fall (pure, tested); `agree.ts` the badge
  and its reasons in the reader's unit; `sport.ts` the kite rule and the sport rows' words;
  `tide.ts` the tide line's points and words.
- `spot-table.tsx`: the grid on shadcn's table and scroll area, with a Collapsible per group, at
  40 and 32 px columns in the card and 30 and 24 px in the wide view (shadcn's Sheet);
  `charts.tsx`: the meteogram and the station chart, registered on the clock's time line with
  `registerTimeChart` as the inspector's sparkline is; `sections.tsx`: the inspector sections.

## What it costs upstream

Measured on 4 December 2026 against Open-Meteo, which weighs a request as one call per model, per
two weeks and per ten variables:

| Request | When | Calls |
| --- | --- | --- |
| Forecast: 4 models, 19 variables (the wind at 850 hPa since the second wave), 7 days, one point | a cell's first open, then hourly | 7.6 |
| Marine: 11 variables (the sea level since the second wave), 7 days | coastal spots only | 1.1 |
| Air quality: 4 variables, 5 days | every spot | 1 |
| The model's ground height (`elevation=nan`) | once a month per cell and model shown | 1 |
| Previous Runs at a station: 8 variables, a day behind and two ahead | the station chart, hourly | 1 |
| The land behind a shore: 1 model, 1 variable, 7 days | the sport rows at a beach, cape, harbour or at sea, hourly | 1 |
| An IOC tide gauge: the last 30 hours of minutes (about 150 KB) | a spot within 12 km of it, every 15 minutes at most | none (not Open-Meteo) |

A new coastal spot is 4 requests and 10.7 calls; with its station chart, 11.7; with the sport
rows at a beach, one call more. Comparing the models costs nothing: one request holds all four. Opening it again,
switching the model, the step or the unit, or opening it from another page costs nothing for an
hour (the disk keeps it across a restart). Everything spends from one cap of 300 calls an hour
(`SPOT_BUDGET`), so at least 27 new spots an hour; past it a spot says to try again in a few
minutes. The free allowance is 600 calls a minute and 10,000 a day for the machine.

## Known limits

- The Department's file has no gusts, so the station chart marks each hour's highest 10 minute
  wind instead, and says so.
- Its history grows only while the twin runs: a station the twin has just started recording has
  little measured yet, and the verdict says there are too few hours.
- Open-Meteo gives no run time with a point forecast; the footer says when it was read.
- The kite size and the sea breeze are rules of thumb, said so wherever they show. The sea breeze
  rule is the twin's own reading of the textbook signs; it has not been checked against a summer
  of measured winds at the beaches yet.
- The tide gauges are not quality controlled, and their datum is their own: the line shows how
  the level moves, not a height above chart datum. Ahead there is no Cypriot tide table to read;
  the modelled sea level includes the air's pressure, so its high and low waters are the model's,
  to the hour.
- The beaches' coordinates and the way they face are tagged by hand, to a few hundred metres and
  ten or so degrees; elsewhere the shore's direction comes from the island's outline, which leaves
  out the Sovereign Base Areas (a point by a village counts as land).
