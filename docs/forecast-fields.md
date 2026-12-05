# Forecast fields on the server

The weather forecast as whole fields over Cyprus and its sea, for the Weather workspace's maps
([weather-forecast-maps.md](weather-forecast-maps.md)). The code is `chatbot/fields/`, the API
`chatbot/routes/fields.py`, the refresh the collector's `forecast_grids` job. The research
behind it is [weather-research/data-sources.md](weather-research/data-sources.md) (sections 3,
10 and 11) and [weather-research/rendering-and-fit.md](weather-research/rendering-and-fit.md)
(sections 2.1 and 2.6).

## What it fetches

Whole model grids from **Open-Meteo's open data on AWS** (`https://openmeteo.s3.amazonaws.com`,
CC BY 4.0, no account), read in byte ranges with the `omfiles` reader. It is the same data the
public API serves, so the map and the spot table agree, and it spends nothing from the public
API's daily allowance.

| Model (`model=`) | Grid | Steps | Variables |
| --- | --- | --- | --- |
| `ecmwf_ifs`, the default | ECMWF IFS 9 km, reduced Gaussian O1280 | hourly to 90 h, 3 hourly to 144 h, 6 hourly to 15 days | wind 10 m and 100 m, gusts, temperature, feels like, dew point, rain, rain since the run began, cloud total, low, middle and high, pressure, CAPE, visibility |
| `meteofrance_arpege_europe` | ARPEGE 0.1 degree | hourly to 102 h | as ECMWF but no visibility; dew point from humidity |
| `dwd_icon_eu_native` | ICON-EU native triangles, about 6.5 km | hourly to 78 h, 3 hourly to 120 h | no 100 m wind, no visibility (DWD removed it on 30 Nov 2026) |
| `ncep_gfs013` | GFS 0.11 degree | hourly to 120 h, 3 hourly to 16 days | wind 10 m, temperature, feels like, dew point, rain, cloud (no gusts, pressure or CAPE in this dataset) |
| `dwd_ewam` | DWD EWAM 0.05 by 0.1 degree | hourly to 78 h | waves, swell and wind waves: height, direction, period |
| `meteofrance_wave` | MFWAM 1/12 degree | 3 hourly to 10 days | the same; the waves go on with it after EWAM ends |
| `meteofrance_sea_surface_temperature` | 1/12 degree | 6 hourly to 10 days | sea temperature |
| `cams_europe` | CAMS Europe 0.1 degree | hourly to 4 days | PM2.5, PM10 |
| `cams_global` | CAMS global 0.4 degree | hourly to 5 days | Saharan dust, UV index |
| `dom_wrf` | the Department of Meteorology's WRF, Mercator 2.5 km, kept on a 0.02 degree lattice | 3 hourly to 120 h | wind 10 m, temperature, rain, rain since the run began, pressure (below, "Cyprus Met WRF") |

The weather models are the providers of `chatbot/weather_forecast.py` that have a grid
(`ProviderSpec.grid_dataset` and the fields beside it), so there is one registry of models.
The sea and air datasets are declared in `chatbot/fields/datasets.py`, with each dataset's
recipes: which of its own variables make each of ours, and how (read as it is, a pair of
components, or derived). A dataset without a recipe for a variable lacks it, and says so.

**Derived on the server**, as Open-Meteo's API derives them for a point: wind speed and
direction from u and v; dew point from humidity (Magnus) where a model has only humidity; feels
like as the shade form of Steadman's apparent temperature (temperature, humidity, wind; the
sunshine term made noon 25 degrees too warm with the models' shortwave radiation); rain as the
mean rate over the step ending at each frame; rain since the run began from every hour, so a 3
hourly step counts all three. A wave direction becomes a unit vector of where the waves travel,
so directions blend smoothly. The bucket keeps sea level pressure in pascals; it is converted to
hectopascals.

**Frames are the model's real valid times.** The bucket's time series hold every hour (Open-Meteo
fills the hours between 3 and 6 hourly steps on write), so the frames come from the run's own
`data_spatial/<model>/latest.json` when it describes the same run as `static/meta.json`, else
from the model's step table. Nothing invents an hour the model did not produce.

## Cyprus Met WRF

The Cyprus Department of Meteorology's own WRF-ARW forecast, the sharpest model over the island
and the only local one (`chatbot/fields/dom_wrf.py`, research in
[weather-research/data-sources.md](weather-research/data-sources.md), section 1 point 3 and risk
R3). It is not in Open-Meteo's bucket: the Department publishes it as WMO WIS2 core data, "free
and unrestricted access ... with no conditions on use", attribution requested (the discovery
record `urn:wmo:md:cy-dom:weather.prediction.deterministic.local`), as four GRIB1 files at
`https://www.dom.org.cy/wis2/data/core/weather/prediction/forecast/short-range/deterministic/limited-area/`,
overwritten in place with each run: `WRF_MSLP.grb`, `WRF_T2m.grb`, `WRF_Precipitation.grb` (grid
scale and convective rain since the run began, DWD's parameter table 201) and `WRF_W10m.grb`
(u and v along the grid, which on a Mercator grid are east and north). 41 steps, 0 to 120 hours
every 3 hours, 6.7 MB a run. Two runs a day: 00 UTC and 12 UTC, written at 06:09 and 18:10 UTC
on 5 Dec 2026 (the hourly asks answered "not modified" in between). A run is stale after a day
without a new one.

- **Read without eccodes.** `chatbot/fields/grib1.py` reads GRIB1 in numpy: grid point data in
  simple packing (12 bits here), Mercator and latitude and longitude grids, a bitmap when there is
  one, every scanning mode, and the time units the files use (3, 6 and 12 hours, days). Anything
  else is refused with words. No native library, nothing new to install.
- **Where the points are.** eccodes puts this grid 2.6 degrees too far north. The rows are worked
  out from the corners instead: longitudes even from 31.279 to 35.533 E, latitudes even in the
  Mercator ordinate from 36.24 N (row 0) to 33.531 N. The corners agree with the file's own
  spacing to a metre (3,110.9 m a row and 3,110.3 m a column on GRIB1's 6,367.47 km sphere,
  against 3,110 m in the file), and at 03 UTC on 5 Dec the night's land and sea contrast lines up
  with the twin's land mask best with no shift at all (correlation -0.89; any shift of 0.03
  degree does worse): `test_dom_wrf_coast_sits_on_the_coast`.
- **Its own lattice.** The run is drawn bilinearly on `cyprus_2km`, the island's box at 0.02
  degree (186 by 126), finer than the model's own grid both ways (0.028 degree of longitude, 0.023
  of latitude), so nothing of its detail is lost. The same box, so the land and terrain textures
  fit it unchanged. A lattice point outside the model's grid (the box's northern 6 km, north of
  36.24 N) has no data, so the field ends there cleanly. The catalogue's model entry says
  `"lattice": "cyprus_2km"` and the page draws its strips on that lattice; asked for on `cyprus`
  (0.05 degree), its strips, points and views are drawn from the 2 km lattice at those points.
  Isobars and the freezing line are drawn on the model's own lattice too, with the smoothing
  scaled to the same 5 km.
- **What is made of it.** Wind at 10 m, temperature (K to °C), rain over each step as the
  difference of two accumulations (a difference below zero, packing noise, is no rain; none at
  the first frame), rain since the run began, and sea level pressure (Pa to hPa). Frames are the
  run's own valid times. The run's first frame (its analysis) holds a sea level pressure that
  departs from its next frame by more than 10 hPa at over 200 points and up to 78 hPa over the
  Taurus: that frame's pressure is left out (isobars start at 3 hours), any pressure outside 940
  to 1070 hPa too. No ground height comes with the run, so its temperature is the model's own at
  its 2.5 km ground, never moved to the real ground's height (the legend, the chat and the probe
  say so).
- **Being gentle.** The collector's `dom_wrf` job (hourly) asks for the four files through the
  collector's own client with `If-None-Match` and `If-Modified-Since`; a server without the
  collector does the same when the catalogue is asked for. Either way at most once an hour per
  file: the last poll is in the dataset's `state.json`, under the fetch lock, shared by every
  process. The files are kept as they came (`raw/`), so a run is put together when only some of
  them changed, and each `Last-Modified` seen is listed in `state.json` (`seen`), to settle
  whether a 12 UTC run exists.
- **When something is off.** A file cut short (being written, or a broken download), files of
  two runs (the Department halfway through writing), or quantities with different steps: the run
  is not taken, the last good run stays up with its age and the reason, and the next hour tries
  again. After 24 hours without a new run (two are due a day) it is stale. It is never replaced by
  another model.
- **The twin's memory.** Each run's values at the Department's 54 weather stations and the
  airfields at Akrotiri and Ercan (`data/forecast_static/dom_wrf_points.json`, rebuilt with
  `python -m chatbot.fields.dom_wrf points <CyDoM.xml>`), read bilinearly on the model's own grid,
  every frame: 2,296 rows a run in `wrf_points` (temperature, wind u and v, pressure, rain over
  the step and since the run began), kept by the `dom_wrf` job once per run, also for a run the
  server fetched first. Nobody else archives this model, so measured against forecast can use it
  later.
- **A point, for the spot table later.** `dom_wrf.series_at(fields, lat, lon)` gives every frame
  of the kept run at a point as the map draws it, for a WRF column beside the other models.

## When

- The collector's `forecast_grids` job (every 15 minutes) asks each dataset's `static/meta.json`
  (about 600 bytes, through the collector's own client, so the calls show on the admin page). When
  `last_run_initialisation_time` is newer than the run kept, it reads that run. A row a run goes
  into the memory's `forecast_runs` table (dataset, run, when it was available and fetched, the
  source, frames, variables, requests, bytes, seconds).
- Previews and fresh worktrees run without the collector (`CHATBOT_COLLECT=0`). There a request
  that finds a dataset with no run, or one overdue for a newer run (its update interval and 45
  minutes past when the kept one was available, and nobody asked the bucket in 15 minutes),
  queues a fetch. One background fetcher reads the queue a dataset at a time, the default model
  first, and the catalogue says `fetching` meanwhile. Strips and points never call the bucket.
- One fetch of a dataset at a time, across processes: a lock file in the dataset's folder,
  taken over when its process has exited or after 20 minutes. Every bucket read runs on one event
  loop for the process (`chatbot/fields/aio.py`): `omfiles` ties its coroutines to a loop.

## Endpoints

- `GET /api/fields`: the catalogue. Domains (`cyprus`: `bbox` [31.5, 33.8, 35.2, 36.3] holds the
  outermost lattice points, 75 by 51 at 0.05 degree, row 0 at the north edge, each pixel centred
  on a point; `extent` is the image's edges). Variables with unit, kind, group, `unscale` (value =
  offset + scale * byte, fixed per variable), range, `time` (instant, mean_over_step,
  since_run_start), `mask` (sea), `downscale` (lapse_rate) and the models that have it, preferred
  first. Models with status (live, stale, fetching, unavailable, waiting), a note in plain words
  ("ECMWF 9 km, run of 00:00 UTC 2026-12-04, 11 hours old"), the run (id, init, available,
  fetched, age, source, steps, frames day by day, variables) and the previous run. The strip URL
  template, the static textures and the downscale rule. `max-age=60`, or `no-store` while
  anything is fetching.
- `GET /api/fields/{domain}/{var}/{day}.png?model=&run=`: one variable, model run and UTC day.
  The day's frames stacked top to bottom, 8 bits a channel: a scalar is R value, G coverage, B 0;
  a vector is R u, G v, B coverage. Cells without data (waves over land) are filled from their
  neighbours, and the coverage says where they were. `Cache-Control: public, max-age=31536000,
  immutable` once `run` is in the URL, `max-age=300` without it. The decoding (model, run,
  frames, unscale) is also in the PNG's `fields` text chunk. 503 with `Retry-After` while the
  model's first run is being read; 404 with a plain message for a day outside the run, a model
  without the variable, or a run not kept.
- `GET /api/fields/point?lat=&lon=&at=&model=`: every variable at a point and moment (ISO or
  epoch seconds, default now), from the kept runs only. Each value names its model and run, is
  drawn between the two frames either side as the map draws it (a rain rate is its step's),
  and temperatures are moved to the height of the ground. Variables nobody has there are listed
  in `unknown` with the reason; a model asked for never has its gaps filled from another.
- `GET /api/fields/{domain}/lines/{var}/{stamp}.json?model=&run=`: one frame's lines as GeoJSON
  (below, "Lines over the fields"); `stamp` is the frame's valid time in UTC, `20261205T1200Z`.
  Immutable once `run` is in the URL, `max-age=300` without it; 503 while the model's first run is
  read, 404 with a plain message for a frame the run doesn't have or a model without the variable
  ("GFS 13 km has no pressure at sea level; it comes from ECMWF 9 km, ...").
- `GET /api/fields/{domain}/lines/{var}.json?model=&run=`: the run's index: every frame with the
  lowest and highest value its lines are drawn from, and for `temp2m` whether the run goes below
  0 °C anywhere in the box (`crosses_zero`, `frames_crossing`). The catalogue's `lines` entry
  names both addresses and the variables that have lines.
- `GET /api/fields/static/{name}`: `cyprus_land.png`, `cyprus_terrain.png`,
  `cyprus_height_<model>.png`, `cyprus_static.json`.
- A second domain, `cyprus_2km`: the same box at 0.02 degree (186 by 126), the lattice of a model
  sharper than 5 km (the Cyprus Met WRF). A model names its lattice in the catalogue (`lattice`),
  and its own words for a field where the legend's usual ones don't hold (`field_notes`: the
  WRF's wind is the value at each frame);
  any model's strips can be asked for on either domain, drawn bilinearly on the other.

## Lines over the fields

`chatbot/fields/contours.py` draws isolines with `contourpy`, here once rather than in every
browser (rendering-and-fit.md, section 2.4):

- **Isobars** (`mslp`): the model's own sea level pressure on the lattice, lightly smoothed (two
  passes of a [1, 2, 1] filter each way, about a 5 km Gaussian, which irons out the creases a 9 to
  13 km grid leaves on the 0.05 degree lattice), drawn four times finer by cubic interpolation so
  a line has no corners, at every whole hectopascal, simplified to within 0.004 degree. Each
  feature is a `MultiLineString` with `{kind: "isobar", level}`. The page shows every 2 hPa, or
  every 1 when the view is flat. Along a line the pressure the point route reads is within 0.05
  hPa of its level.
- **H and L** (`{kind: "high" | "low", mark, value, prominence}` points): a local extreme of the
  smoothed field, never on the box's edge, that stands at least 1.5 hPa clear of the level where
  its basin spills over, into a deeper basin or out of the box (a priority flood from the extreme;
  what lies outside the box is unknown, so the edge counts as a way out). At most four of each,
  the most prominent first. The position is refined between lattice points with a parabola and
  the value is the unsmoothed pressure there, as the point reads it.
- **The freezing line** (`temp2m`, `{kind: "freezing", level: 0}`): 0 °C of the temperature
  corrected for the height of the ground on the 0.005 degree terrain lattice, exactly as a point
  is corrected (the lattice drawn bilinearly, then 6.5 °C a kilometre between the model's ground
  and the real ground, over land), so it sits where the probe reads 0 °C and follows Troodos's
  valleys rather than the model's cells. Not smoothed; loops shorter than 4 km are left out.

A frame's file is worked out the first time it is asked for, behind one lock per file (eight
requests at once make it once), written under a temporary name and renamed, then read from disk:
`<run>/lines-v<VERSION>/<domain>/<var>/<stamp>.json` and `index.json` beside them. `VERSION`
changes when the drawing does, so files drawn by older code are left behind with their run. A
frame costs 10 to 70 ms and 2 to 10 KB; the temperature's index (every frame's range on the fine
lattice) under a second, once a run.

## The ground

`python -m chatbot.fields.static build` writes `data/forecast_static/` (35 KB, committed): the
land at 0.005 degree (inside the island's outline from geoBoundaries, or where the terrain is
above sea level, which brings in the British bases and the Turkish coast in the box), the
terrain at 0.005 degree and 8 m a step (the twin's terrain tiles at zoom 8), and each weather
model's own ground on the display lattice (its `static/HSURF.om`). `downscale.py` moves a
temperature by 6.5 °C for every 1,000 m between the model's ground and the real ground, over land
only; the page does the same in its shader, and both are tested against
`tests/fixtures/forecast_downscale.json`. The salt lakes at Akrotiri and Larnaca count as water.

## The cache

`data/chatbot_cache/forecast_grids/<model>/` holds `state.json` (the last poll and failure),
`height_cyprus.npy`, ICON's `coordinates.om` (4.7 MB, read once), and one folder per run (the
last two kept): `manifest.json` (run, available at, valid times, box, grid, credit, what reading
it cost), `cube.npz` (every variable on the lattice, float32, with coverage) and the strips,
made when first asked for. A run is written under a temporary name and renamed when complete.
The Cyprus Met WRF keeps its four files as they came (`raw/`, 6.7 MB) and, with each run,
`points.json` (its values at the stations, for the archive, 0.5 MB). Its cube on the 2 km lattice is
about 17 MB a run, so about 41 MB with two runs and the files.
One run of each of the nine models takes about 90 MB (ECMWF 28 MB, GFS 21 MB, ICON 18 MB with
its coordinates), so about 180 MB with two runs each.

## The budget

One full refresh of all nine datasets, measured on 4 Dec 2026 from Nicosia:

| Model | Range requests | Bytes | Seconds |
| --- | --- | --- | --- |
| ECMWF IFS 9 km (16 variables, 145 frames) | 5,276 | 6.9 MB | 41 |
| ARPEGE | 3,497 | 4.9 MB | 28 |
| ICON-EU native (and its coordinates once) | 6,763 (6,949) | 6.7 MB (11.2 MB) | 52 |
| GFS 0.11 | 2,626 | 3.1 MB | 22 |
| DWD EWAM | 2,143 | 3.0 MB | 18 |
| MFWAM | 1,977 | 2.5 MB | 17 |
| Météo-France sea temperature | 149 | 0.1 MB | 3 |
| CAMS Europe | 260 | 0.4 MB | 4 |
| CAMS global | 80 | 0.05 MB | 3 |
| All nine | 22,771 | 27.7 MB | about 3 minutes, a model at a time |

The Cyprus Met WRF: four conditional requests an hour (96 a day, a few hundred bytes each while
nothing changed) and the four files once a run (6.7 MB). Polling adds nine meta.json reads every 15 minutes (864 a day, about 0.5 MB). With every model
refreshed at every run (ECMWF, ARPEGE and GFS 4 a day, ICON 8, the waves 2, the rest 1 or 2),
that is about 110,000 small range requests and 125 MB a day at most (ICON's eight runs are half
of it), from the bucket, which doesn't charge or limit them. The public API is never used for grids, except by the fallback.

## When a source is down

- The last good run stays up, with its age in the note. After twice its update interval without
  a new run, a model is `stale`, in the catalogue and in the data sources panel.
- A model is never replaced by another without saying so. The waves are the one planned chain
  (EWAM to 78 hours, then MFWAM), and each value and note names the model it came from.
- A moment no kept run covers is unknown: the point says so, and no strip exists for that day.
- **The fallback**, for the default model only, when the bucket fails and the kept run is
  overdue: the public API's `bounding_box` over the island box (34.4 to 35.8 N, 32.0 to 34.8 E,
  about 490 of ECMWF's cells), ten variables, seven days, `models=ecmwf_ifs`. It costs about 490
  calls, under the API's 600 a minute, and at most 1,500 a day (`CHATBOT_FIELDS_FALLBACK_CAP`),
  counted in `fallback_budget.json` before it asks. The API doesn't say which run it served, so
  the run is estimated and labelled as such, and the bucket's run replaces it as soon as the
  bucket answers. Never the 0.05 degree lattice through the public API: that would spend the
  whole free day.

## Tests

The Cyprus Met WRF is tested in `tests/test_dom_wrf.py` on `tests/fixtures/dom_wrf/`: the run of
5 Dec 2026 00 UTC cut down to every third point and four steps (75 KB, written again by
`tests/dom_wrf_fake.py`, which also writes GRIB1 for the scan order and rain tests and plays the
Department's server), and its 03 UTC temperature as the Department wrote it (27 KB).

Offline, on `tests/fields_fake.py`: a bucket whose `.om` files are written with `OmFileWriter`
when first asked for, from formulas the tests check against. `tests/conftest.py` gives every
test its own cache and that bucket, so the collector tests run the job offline too. Recorded
`meta.json` and `latest.json` of every dataset, and a recorded `bounding_box` answer, are in
`tests/fixtures/forecast_grids/`.
