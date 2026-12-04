# 02. Forecast and observation data for a Cyprus weather twin

Research piece 2 of 3 (the data). Probed live on 2026-12-04 between 09:40 and 10:25 UTC. Every claim
below that carries a number comes from a probe listed in section 12, or from a document named next to it.
Trimmed responses are in `samples\` beside this file; the probe scripts are in `scripts\`.

Areas used throughout:

| Name | Box (lat south, lon west, lat north, lon east) | Use |
| --- | --- | --- |
| Island box | 34.4, 32.0, 35.8, 34.8 | the land, mountains, towns |
| Sea box | 33.8, 31.5, 36.3, 35.2 | the island and the sea around it, waves, the default map |
| Wide box | 28, 18, 42, 42 | East Mediterranean fronts, dust plumes, synoptic pressure |

## 1. The answer in one page

1. **Map grids (wind particles, temperature, rain, cloud, pressure, waves, air) should come from Open-Meteo's
   open data on AWS (`s3://openmeteo`, CC BY 4.0), read with the `omfiles` Python reader over HTTP range
   requests, by a collector job that wakes when a model run lands.** It costs nothing against the Open-Meteo
   API quota, it reads only the Cyprus window (measured: ECMWF IFS 9 km, island box, 3 variables, the whole
   15-day series: 360 range requests, 477 KB, 2.8 s; ARPEGE 0.1 degree, sea box, 4 variables: 445 requests,
   747 KB, 3.4 s), and it is the same data the public API serves, so map and spot table agree.
2. **The fallback for grids is the public Open-Meteo API with `bounding_box` on each model's native grid**,
   under a daily call cap. It works (it returns every native cell in the box as a list of points), but it is
   charged per cell: the island box costs 55 calls for ECMWF 0.25 degree, about 490 cells (735 calls for 15
   variables and 7 days) for ECMWF 9 km, and about 1,035 cells for ICON-EU, which is over the 1,000 point cap
   per request and over the 600 calls per minute limit. A regular 0.1 degree island grid for 4 models and 15
   variables costs 2,610 calls per refresh; at 0.05 degree, 9,918. The free day is 10,000 calls, shared with
   everything else the twin does. When Open-Meteo as a whole is down, the last resort is NOAA's NOMADS grib
   filter for GFS and GFS wave (a sea-box step is 6 to 9 KB).
3. **The Cyprus Department of Meteorology publishes its own WRF-ARW forecast as WMO WIS2 "core" data** (free and
   unrestricted, attribution requested): four GRIB files at
   `https://www.dom.org.cy/wis2/data/core/weather/prediction/forecast/short-range/deterministic/limited-area/`,
   a Mercator grid of 153 by 119 cells at about 2.5 km over 33.53 to 36.24 N, 31.28 to 35.53 E, 3-hourly to
   120 h, 6.6 MB a run. Only MSLP, rain (convective and grid scale), 2 m temperature and 10 m wind. This is the
   sharpest model over the island and the only local one we can get; it should be a first-class layer
   ("Cyprus Met WRF").
4. **Spot forecasts stay on the public API** through the existing `WeatherForecastService` provider seam
   (`chatbot/weather_forecast.py`, now on main): one forecast request with `models=` for several models (9.6
   calls for 4 models, 20 hourly and 4 daily variables, 7 days), one marine request (1.3 calls), one air
   request (1 call) and one ensemble mean request (1.8 calls). About 14 calls per spot, cached an hour per
   0.05 degree cell. The moon is computed locally.
5. **Sky:** EUMETSAT's view service WMS (no key, `Fees: none`, `AccessConstraints: none`, CORS open) gives
   MTG FCI GeoColour, IR 10.5 and Dust RGB every 10 minutes and the MTG Lightning Imager's accumulated flash
   area every 5 minutes over Cyprus. RainViewer does show echoes over south-west Cyprus (probe 31) but its free
   tier is past 2 hours only, zoom 7 at most, "personal and educational use". The Department of Meteorology's
   two dual-polarisation radars (Nata near Paphos, Rizoelia near Larnaca) are on WIS2 too, as raw HDF5 volumes
   of 33 to 43 MB each: lawful, but too heavy to pull continuously. Blitzortung is not usable without
   permission.
6. **Sea:** Open-Meteo's marine API answers at every coastal town when `cell_selection=sea` (the default), but
   the cell it picks can be 6 to 13 km offshore; with `nearest` most towns get nulls. DWD EWAM (0.05 by 0.1
   degree, hourly, 78 h) and Météo-France MFWAM (0.083 degree, 3-hourly, 10 days) are the best open wave models
   at the coast. Copernicus Marine's Mediterranean products (4.2 km, hourly, waves, currents, sea level, SST)
   are readable as public ARCO Zarr, but the Copernicus Marine licence expects a registered user: the owner
   should register before we use them. Tides are tiny: the Limassol gauge moved 0.31 m in 58 hours; a tide
   curve is a curiosity, worth a small line in a harbour spot card, not a layer.
7. **Verification costs almost nothing:** Open-Meteo's Previous Runs API returns what each model said 1 to 7
   days earlier for any hour since January 2024 (1 call per point). We only need to store what nobody else
   archives: the Department of Meteorology's WRF runs at the station points (about 2,400 rows a day).
8. **Two things on main need fixing on the way**: DWD retired its old URL pattern (regular lat-lon files) after
   30 November 2026 and removed visibility (VIS) from ICON. Open-Meteo's regular `dwd_icon_eu` dataset on S3
   froze at the 2026-11-30 12Z run; the API's `icon_eu` is current (it now reads the native grid), but ICON's
   visibility is gone after the first steps (probe 37). And the `open_meteo_ecmwf` provider in
   `weather_forecast.py` says "~9 km" but asks for `ecmwf_ifs025` (0.25 degree, about 25 km); the 9 km model
   is `ecmwf_ifs`.

## 2. What the twin already has, and how the new work should plug in

Read on `origin/main` (663ce7b):

- `chatbot/environment/weather.py`: Open-Meteo hourly values on a 5 by 5 wind lattice (about 14 km apart) and a
  3 by 3 air and temperature lattice over Nicosia, one request per lattice and local day, cached an hour.
- `chatbot/environment/stations.py`: the Department of Meteorology's island XML
  (`https://www.dom.org.cy/AWS/OpenData/CyDoM.xml`, every 10 minutes, conditional requests) and the EEA air
  files. It keeps 5 of the file's **54 stations** (probe 33): ACHNA to ZYGI, including TROODOS, PRODROMOS,
  CAVO_GRECO, POLIS, PAPHOS, LIMASSOL, LCLK and LCPH. Temperature and humidity at 53, 10-minute rain at 53,
  10 m wind at 36, global radiation at 14, pressure at 9. The island-wide observation layer is already in
  that one file.
- `collector/weather.py` and `chatbot/weather_memory.py`: hourly weather over central Nicosia in
  `weather_hours`, with backfill; `call_weight()` already encodes Open-Meteo's weighting.
- `chatbot/weather_forecast.py` (now on main): `ProviderSpec` and `PROVIDERS` (Open-Meteo best match, ICON-EU,
  ECMWF, ARPEGE, GFS, MET Norway, OpenWeather, WeatherAPI.com, Tomorrow.io), `WeatherForecastService` with a
  per-provider cache (30 minutes, 60 s after a failure), admin switching saved in `data/weather_settings.json`,
  `status_of` and `admin_report`. `_fetch_open_meteo` is hard-wired to `NICOSIA_CENTER` and one model.
- Worktree `local-weather-d0be03`: `chatbot/local_weather.py` reads the public API per 0.05 degree cell with a
  300 calls per hour cap and a disk cache in `data/chatbot_cache/local_weather/`.

**How the grids and the spot table should reuse the provider seam, not add a second client:**

1. Keep `PROVIDERS` as the one registry of forecast models. Add optional fields to `ProviderSpec`:
   `grid_dataset` (the S3 dataset id: `ecmwf_ifs`, `meteofrance_arpege_europe`, `ncep_gfs013`,
   `dwd_icon_eu_native`, `ukmo_global_deterministic_10km`), `grid_kind` (`regular`, `gaussian`, `icon`),
   `native_res_km`, `steps` (as in section 3.1), `runs_utc` and `credit`. Providers without a grid (MET Norway
   and the three keyed services) stay spot-only. Add one spec for the Department of Meteorology's WRF
   (`dom_wrf`, grid only, no point API) and fix the ECMWF spec (`ecmwf_ifs` for 9 km).
2. Generalise `_fetch_open_meteo(spec, settings, horizon_days, fetch)` to take `(lat, lon)` and a list of specs,
   so one request with `models=a,b,c` fills the spot table, and add `WeatherForecastService.spot(lat, lon,
   provider_ids, step)` with its own cache keyed by (0.05 degree cell, providers, step), reusing the lock, TTL
   and failure retry pattern already there. `local_weather.py`, when it lands, should call this instead of
   its own client.
3. Add `WeatherForecastService.grid(layer, at, box)` that reads the collector's grid cache (section 11). The
   admin's active provider also chooses the map's model when it has a grid; when it has none, the map uses the
   default grid model and says which.
4. Extend `status_of` and `admin_report` with each grid dataset's run, availability time and horizon, so the
   admin page shows freshness the same way it does for the point forecast.
5. Keep `chatbot/web.py`'s `get_json` and the settings' `user_agent` for every HTTP call; the S3 reader needs an
   async object with `_cat_file(path, start, end)` and `_size(path)`, which can be a 30-line adapter over the
   HTTP client the repo already uses, instead of adding fsspec and aiohttp.

## 3. Gridded forecast fields (question 1)

### 3.1 Models that cover Cyprus

Native steps, horizons and run cadence are read from each dataset's `latest.json` and `static/meta.json` on the
Open-Meteo bucket (probes 9, 10, 18), so they are what Open-Meteo actually holds, not brochure numbers.

| Model | Native grid over Cyprus | Steps in the data | Horizon | Runs, and when the 00Z run was ready on 4 Dec (UTC) | Open-Meteo API name | S3 dataset |
| --- | --- | --- | --- | --- | --- | --- |
| ECMWF IFS HRES | O1280 reduced Gaussian, about 9 km (490 cells in the island box) | 1 h to 90 h, 3 h to 144 h, 6 h to 360 h (145 times) | 15 days | 4 a day, 6 h apart; 00Z ready 06:26 | `ecmwf_ifs` | `ecmwf_ifs` |
| ECMWF IFS 0.25 | 0.25 degree; has pressure levels (winds aloft) | 3 h to 144 h, then 6 h (85 times) | 15 days | 4 a day; files written by 08:39 | `ecmwf_ifs025` | `ecmwf_ifs025` |
| ECMWF AIFS | 0.25 degree, no gusts, no visibility, no CAPE | 6 h (61 times) | 15 days | 4 a day; 05:43 | `ecmwf_aifs025_single` | `ecmwf_aifs025_single` |
| DWD ICON-EU | native triangles, about 6.3 km (990 cells in the island box); the API's `bounding_box` presents a 0.0625 degree lattice | 1 h to 78 h, 3 h to 120 h (93 times) | 5 days | 8 a day, 3 h apart; 06Z ready 09:16 | `icon_eu` | `dwd_icon_eu_native` (the regular `dwd_icon_eu` is frozen at 2026-11-30 12Z) |
| Météo-France ARPEGE Europe | 0.1 degree regular | 1 h (103 times) | 102 h | 4 a day; 03:51 | `arpege_europe` | `meteofrance_arpege_europe` |
| NOAA GFS | 0.117 degree surface (`ncep_gfs013`), 0.25 degree levels (`ncep_gfs025`) | 1 h to 120 h, 3 h to 384 h (209 times) | 16 days | 4 a day; 05:24 | `gfs_seamless`, `gfs025` | `ncep_gfs013`, `ncep_gfs025` |
| UK Met Office global | about 10 km (0.1406 by 0.0937 degree) | 1 h then 3 h (89 times) | 7 days | 4 a day; 07:13 | `ukmo_global_deterministic_10km` | same |
| Cyprus DoM WRF-ARW | Mercator 153 by 119, about 2.5 km at 35 N (0.028 degree lon) | 3 h (41 steps) | 120 h | 00Z seen, files written 06:11; whether a 12Z run exists is unknown | none | none: GRIB from dom.org.cy |
| Cyprus Institute WRF-Chem | 50, 10, 2 km nests (research papers) | unknown | 3 days | daily (papers) | none | none: no public feed found |

### 3.2 Which model has which variable

From the variable lists in each S3 dataset (probe 41) and the spot probe (probe 37). Derived quantities that
the API computes (apparent temperature, weather code, wind speed and direction from u and v, dew point from
humidity) are not stored on S3; the server must compute them when it reads S3.

| Variable | ECMWF IFS 9 km | ARPEGE | ICON-EU | GFS 0.13/0.25 | UKMO 10 km | DoM WRF |
| --- | --- | --- | --- | --- | --- | --- |
| Wind 10 m (u, v) | yes, and 100 m, 200 m | yes | yes | yes | speed and direction | yes |
| Gusts 10 m | yes | yes | yes | yes (GRIB `gust`) | yes | no |
| Winds aloft (850, 700, 500, 300 hPa) | no: use `ecmwf_ifs025` | yes | yes | yes (0.25) | no | no |
| Temperature 2 m | yes | yes | yes | yes | yes | yes |
| Dew point / humidity | dew point | humidity | dew point and humidity | humidity | humidity | no |
| Precipitation, showers | yes | yes | yes | yes | yes, rain | accumulated convective and grid scale |
| Snowfall | water equivalent | no | yes | water equivalent | no | no |
| Cloud total, low, mid, high | yes | yes | yes | yes | yes | no |
| MSL pressure | yes | yes | yes | yes | yes | yes |
| Visibility / fog | yes | no | **removed by DWD after 30 Nov 2026** (only 13 of 56 steps in probe 37) | yes | yes | no |
| CAPE | yes, and CIN | yes | yes | yes | yes, and CIN | no |
| Freezing level | no | no | yes | yes | no | no |
| UV index | no | no | no | yes (`ncep_gfs013`) | no | no; CAMS global has it |
| SST, ocean currents | yes (coupled ocean) | no | no | no | no | no |

### 3.3 Three ways to get a whole grid, with numbers

**A. Open-Meteo forecast API with many points or a bounding box.**

- Shape: `bounding_box=lat_s,lon_w,lat_n,lon_e` returns a JSON list with one object per native cell (each with
  `latitude`, `longitude`, `elevation`, `hourly`), the same shape as a comma list of coordinates. For the
  Gaussian ECMWF grid the cells are the native Gaussian points (lat step 0.0703, longitudes differ by row); for
  ICON-EU the API presents a 0.0625 degree lattice of current data (probes 3, 5, 6, 39). Edges: the north and
  east edges seem exclusive (34.4 to 35.8 gave 34.5 to 35.5 at 0.25 degree).
- Limits: at most **1,000 locations per request** (probe 2: `"Only up to 1000 locations can be requested at
  once"`, charged 1 call); free limits 600 calls a minute, 5,000 an hour, 10,000 a day, 300,000 a month, per IP;
  every response carries `X-RateLimit-Cost`, `-Limit`, `-Remaining`, `-Window`, `-Reset`.
- Weight: per location `max(1, V/10 x max(1, D/14))`, summed over locations, where V counts variables times
  models (Open-Meteo `docs/api-rate-limiting.md`). Confirmed: 55 cells, 1 variable, 1 hour cost 55.0; 55 cells,
  15 variables, 7 days cost 82.5.
- Timing and size: 55 cells, 15 variables, 168 hours: 1.04 s, 714 KB JSON (about 5.2 bytes per value). 506
  cells, 1 variable, 1 hour: 0.48 s, 154 KB.
- A daily budget for the island, 4 models, 15 variables, hourly to 7 days (V = 60, weight 6.0 a point):

| Lattice | Points | Calls per full refresh | Requests needed | Per day if each model refreshes every run (ECMWF 4, ICON-EU 8, GFS 4, ARPEGE 4) |
| --- | --- | --- | --- | --- |
| 0.1 degree | 15 x 29 = 435 | 2,610 | at least 5, because one request may not exceed 600 calls a minute | 13,050: over the 10,000 day |
| 0.05 degree | 29 x 57 = 1,653 | 9,918 | at least 17, spread over 17 minutes | 49,600 |
| Native via bounding box, ECMWF 9 km | about 490 | 735 a model run | 2 | 2,940 for 4 runs |
| Native via bounding box, ECMWF or GFS 0.25 (sea box) | 150 | 225 | 1 | 900 |
| Native via bounding box, ICON-EU | about 1,035 | 1,550 a run | 2 | 12,400 for 8 runs |

  Requesting 0.05 degree from 7 to 25 km models mostly repeats the nearest cell, so it buys nothing.
  Conclusion: the API is the right tool for points, not for grids. My own probes spent about 770 calls, and one
  probe (506 ICON-EU cells, 09:41 UTC) emptied the shared minute window for this IP for up to a minute; the
  twin runs from the same kind of IP, so a grid job on the public API would starve the twin's own requests.

**B. Open-Meteo open data on AWS (`.om` files) read with `omfiles`.**

- Bucket `openmeteo` (us-west-2), browsable at `https://openmeteo.s3.amazonaws.com/`, no account, CC BY 4.0
  (AWS registry entry). Three layouts: `data/<model>/<variable>/chunk_<n>.om` (time series: all grid cells by
  a block of times, the latest run merged in), `data_spatial/<model>/<yyyy>/<mm>/<dd>/<HHMM>Z/<valid>.om` (one
  file per valid time, all variables, 100 to 130 MB for ECMWF 9 km), and `data_run/<model>/...` (per run).
  Each dataset has `static/meta.json` with `last_run_initialisation_time`, `last_run_availability_time`,
  `chunk_time_length`, `temporal_resolution_seconds`, `update_interval_seconds` and the grid as WKT.
- The time-series files are chunked one latitude row by a few cells by all times, for example (1, 29, 104) for
  `ecmwf_ifs025`, (1, 16, 186) for ARPEGE, (1, 6, 504) for ECMWF 9 km, (1, 15, 193) for ICON-EU native and CAMS
  Europe, (1, 25, 120) for MFWAM (probe 42). A Cyprus window therefore costs about one range request per
  latitude row and chunk column, plus a similar number of small index reads, and returns every time step at
  once.
- Measured (async reader, `OmFileReaderAsync`):

| Dataset, box | Variables | Cells | Range requests | Bytes | Time |
| --- | --- | --- | --- | --- | --- |
| `ecmwf_ifs` (9 km Gaussian), island | 3 | 490 by 504 h | 360 | 477 KB | 2.8 s |
| `meteofrance_arpege_europe`, sea box | 4 | 27 x 38 by 186 h | 445 | 747 KB | 3.4 s |
| `ecmwf_ifs025`, island (sync reader) | 1 | 8 x 13 by 104 | 9 | 12 KB | 7 s sequential |
| `dwd_icon_eu_native`, island | 1, 5 of 97 blocks | 990 cells in 51 runs | 10 | 9.8 KB | 9.8 s sequential |

  Sequential reads from Europe to us-west-2 take 0.8 to 1.4 s each, so the async reader is essential (it ran
  hundreds of requests in parallel in 3 s). The first sync attempt that listed every child of a spatial file
  took 128 requests and 59 s: look children up once and cache their indices.
- Practical: yes. A full refresh of 15 variables over the sea box is about 4,200 requests and 5.6 MB for ECMWF 9
  km and about 3,300 requests for ARPEGE (a run spans two chunk files). ICON-EU native needs a one-off 4.7 MB
  `static/coordinates.om` (768,608 cells) and an index map to a display lattice. If request counts ever
  matter, Open-Meteo's own `sync <models> <variables> --bounding-box lat1,lon1,lat2,lon2` merges ranges across
  gaps of up to 128 KB (1 MB at most) into requests of up to 8 MiB and can feed a self-hosted Open-Meteo API
  container with no quota at all; that is the scale-up path, not needed to start.

**C. GRIB straight from the publishers.**

| Publisher | Sub-region on the server | Size for Cyprus | Verdict |
| --- | --- | --- | --- |
| NOAA NOMADS grib filter, GFS 0.25 | yes (`subregion=&toplat=&leftlon=&rightlon=&bottomlat=`) | 6.0 KB a step for 17 fields over the sea box (15 x 10 cells); 209 steps = 1.25 MB a run | good fallback; at most 120 hits a minute per IP (NCEP notice of 2021, possibly 60): pace at one request every 2 s, about 7 minutes a run |
| NOMADS grib filter, GFS wave 0.167 | yes | 8.6 KB a step, all wave fields (23 x 15 cells) | good fallback for waves |
| DWD open data, ICON-EU | no; after 30 Nov 2026 only `weather/nwp/v1/m/icon-eu/p/<VAR>/r/<run>/s/PT<hhh>H00M.grib2`, native triangles, CCSDS packed | about 1 MB a field and step for all of Europe; 15 variables by 93 steps is about 1.4 GB a run | not gentle; use Open-Meteo |
| ECMWF open data, IFS 0.1 and 0.25 | no; `.index` files give byte ranges per field | 1.85 MB per global field at 0.1 degree (94.5 MB for one surface step), about 0.3 MB at 0.25 | not gentle for a small box; use Open-Meteo |
| Cyprus DoM WRF (WIS2) | already a Cyprus domain | 1.1 to 2.2 MB per file, 6.6 MB a run | use directly |

Decoders, tested on Windows 11 with Python 3.14 (probes 22, 25, 27):

| Library | Windows wheel | Linux slim (bookworm, glibc 2.36) | GFS GRIB2 | DWD ICON CCSDS, unstructured | DoM WRF GRIB1 Mercator |
| --- | --- | --- | --- | --- | --- |
| `eccodes` 2.50.1 | yes, binary bundled (7.6 MB) | pure wheel plus `eccodeslib` 2.50.0.34 (manylinux_2_28, 9 MB) and `eckitlib` | yes | yes | yes, but its computed latitudes are wrong (see risks) |
| `cfgrib` 0.9.15 | pure, on eccodes | same | yes | yes (`values` dimension only) | not tried; pulls xarray and pandas |
| `gribberish` 1.11 | yes, 0.7 MB Rust | yes, manylinux and musllinux | yes | **fails**: "Only latitude longitude templates supported" | **fails**: "Failed to read GribMessage" |
| `pygrib` 2.1.8 | **no Windows wheel** | yes (17.8 MB) | not tried | not tried | not tried |

  Use `eccodes` alone (plus `eccodeslib` in the Docker image); skip cfgrib and xarray. `omfiles` 1.2.0 has abi3
  wheels for win_amd64, manylinux_2_28 (x86_64, aarch64) and musllinux, needs only numpy (pyproj only for its
  Gaussian helper, which can be replaced by 20 lines).

**Recommendation.** Primary: B (S3 plus `omfiles`) for every map grid, on a schedule. Fallback: A with
`bounding_box` on native grids, capped at 1,500 calls a day, for ECMWF 9 km over the island and ECMWF 0.25
over the sea box. Last resort when Open-Meteo is wholly down: NOMADS GFS and GFS wave subsets, and the DoM WRF
files, which do not depend on Open-Meteo at all.

### 3.4 Licences and credit lines

| Source | Licence | Credit line for the map corner (`credit` in `sources.py`) |
| --- | --- | --- |
| Open-Meteo API and open data | CC BY 4.0; free API for non-commercial use, which explicitly includes "Public research conducted at public institutions" (terms page) | "Weather data by Open-Meteo.com" plus the model |
| ECMWF IFS, AIFS, WAM | CC BY 4.0 (open data) | "ECMWF, CC BY 4.0" |
| DWD ICON, EWAM | CC BY 4.0 | "DWD, CC BY 4.0" |
| Météo-France ARPEGE, MFWAM, SMOC, SST | Licence Ouverte (Etalab 2.0); MFWAM, SMOC and SST are Copernicus Marine products | "Météo-France" and "E.U. Copernicus Marine Service" |
| NOAA GFS, GFS wave, METAR | US public domain | "NOAA NCEP" |
| UK Met Office global | CC BY-SA 4.0 (share-alike: frames derived from it must carry the same licence) | "Met Office, CC BY-SA 4.0" |
| Cyprus DoM WRF and radar (WIS2 core) | "free and unrestricted access ... no conditions on use"; attribution requested | "Cyprus Department of Meteorology" |
| Cyprus DoM station XML | the existing entry: the Department's copyright, credited, "intended as a guide only" | "Stations: Cyprus Department of Meteorology" |
| CAMS (Europe and global) | Copernicus licence, free, attribution | "Generated using Copernicus Atmosphere Monitoring Service information" |
| EUMETSAT view service | WMS states `Fees: none`, `AccessConstraints: none`; the Data Policy (amended 25 Nov 2025) was not readable here (encrypted PDF) | proposed "Contains EUMETSAT Meteosat data" (to confirm, risk R6) |
| NASA GIBS | NASA open data, no key | "NASA EOSDIS GIBS" |
| RainViewer | free "for personal and educational use only", attribution mandatory | "Weather data by RainViewer" (existing) |
| IOC sea level gauges | open, not quality controlled; acknowledgement expected (not read in full) | "IOC Sea Level Station Monitoring Facility" |
| Copernicus Marine Med products | Copernicus Marine licence, free after registration | "Generated using E.U. Copernicus Marine Service Information" plus the product DOI |

## 4. Sea (question 2)

- **Open-Meteo marine API** at the six towns (probe 28): with the default `cell_selection=sea` every town gets
  values, from the best match (MFWAM grid, 1/12 degree) but the chosen cell can be well offshore: Limassol
  34.625, 33.042 (5 km south), Larnaca 34.875, 33.708 (7 km east), Paphos 34.792, 32.375, Ayia Napa 34.958,
  33.958, Polis 35.042, 32.375 (Chrysochou Bay), Kyrenia 35.458, 33.292 (13 km north). With
  `cell_selection=nearest` and per-model output (probe 29), most towns get nulls: MFWAM answered only at Paphos
  and Ayia Napa, ECMWF WAM at Larnaca and Kyrenia, DWD EWAM at Paphos and Kyrenia, GFS wave at Larnaca and
  Paphos, ECMWF WAM 0.25 nowhere. So: always `sea`, and say in the card where the wave cell is ("waves 7 km
  off Larnaca").
- Models over Cyprus (Open-Meteo marine docs, S3 meta): MFWAM 0.083 degree, 3-hourly, 10 days, twice a day;
  DWD EWAM 0.05 by 0.1 degree, hourly, 78 h, twice a day (its Europe domain, 30 to 66 N, -10.5 to 42 E,
  includes Cyprus); ECMWF WAM 9 km hourly 15 days; GFS wave 0.16 degree hourly 16 days; SMOC currents and tides
  hourly 10 days; Météo-France SST 6-hourly 10 days; ECMWF IFS 9 km also carries SST and ocean currents.
  Variables: `wave_height`, `wave_direction`, `wave_period`, `wind_wave_*`, `swell_wave_*` (and secondary,
  tertiary), `*_peak_period`, `sea_surface_temperature`, `ocean_current_velocity`, `ocean_current_direction`,
  `sea_level_height_msl`, `invert_barometer_height`. Cost: 6 towns, 11 variables, 2 days: 6.6 calls.
- **Copernicus Marine Mediterranean** (probes 46 to 48): `MEDSEA_ANALYSISFORECAST_WAV_006_017` (Med-WAV, WAM
  cycle 6, 1/24 degree, about 4.2 km, hourly, 19 variables including `VHM0`, `VHM0_WW`, `VHM0_SW1`, `VTPK`,
  `VMDR`, analysis and forecast to 2026-12-13) and `MEDSEA_ANALYSISFORECAST_PHY_006_013` (NEMO plus tides,
  4.2 km, hourly 2D currents, sea level, temperature, salinity). The ARCO Zarr stores answer without a login,
  for example `https://s3.waw3-1.cloudferro.com/mdl-arco-geo-034/arco/MEDSEA_ANALYSISFORECAST_WAV_006_017/cmems_mod_med_wav_anfc_4.2km_PT1H-i_202311/geoChunked.zarr/.zmetadata`
  (27 KB) and a chunk `VHM0/13.7.77` (247 KB, 16 by 16 cells by 3,216 hours, refreshed 04:40 UTC). The sea box
  is about 24 such chunks a variable, about 6 MB, once a day. Decision: worth it for the sea layer at the
  coast, but only after the owner registers a free Copernicus Marine account and accepts the licence (I did not).
- **CYCOFOS** (Oceanography Centre, University of Cyprus): `https://oceanography.ucy.ac.cy/cycofos/` answers 404
  and the centre's site no longer links a forecast or data service (probe 49). Not available.
- **NOAA GFS wave** through NOMADS: works, 8.6 KB a sea-box step (probe 23).
- **Tide gauges**: the IOC Sea Level Station Monitoring Facility lists live radar gauges at Limassol (`leme`),
  Larnaca (`larn3`), Paphos (`pafo`), Paralimni (`para1`) and Pomos (`pomo`), reporting to the minute (probe
  50). Limassol moved 0.31 m over 58 hours (probe 51); the marine API's `sea_level_height_msl` moved 0.24 to
  0.27 m over 48 hours at all six towns (it includes the inverted barometer effect). Tides in Cyprus are mixed
  semi-diurnal with about 0.2 to 0.3 m between low and high water: show it as a small line in a harbour spot
  card next to the measured gauge, not as a map layer.
- **Buoys**: none found in the IOC list; Copernicus Marine in-situ (INSITU_MED) was not probed (risk R9).

## 5. Air (question 3)

- **Open-Meteo air quality API** at Nicosia (probe 30): `domains=cams_europe` answers from a 0.1 degree cell
  (35.2, 33.4) with PM2.5, PM10, dust, ozone, NO2 and olive, grass and birch pollen, 96 hours ahead, but no AOD
  and no UV. Its 00Z run lands late (the S3 copy of the 3 Dec run was ready at 11:35 UTC), so at 10:00 on 4 Dec
  the newest data still came from 3 Dec 00Z. `domains=cams_global` (0.4 degree, 5 days, twice a day, 00Z ready
  09:54) adds AOD, UV and UV clear sky, without pollen. Use Europe for PM, NO2, ozone and pollen over the island,
  global for dust and AOD over the wide box and for UV everywhere. Cost: 1 call each.
- On S3: `cams_europe` holds 25 variables including `dust`, `pm10_wildfires` (smoke), six pollens and
  `sea_salt_aerosol`; `cams_global` holds `dust`, `aerosol_optical_depth`, `uv_index` and more (probe 43).
  CAMS Europe's domain ends at 30.05 N, so the wide box's south edge needs CAMS global.
- **Dust forecasts beyond CAMS:** the WMO Barcelona Dust Regional Center publishes images "for any purpose" with
  a credit line, but its gridded NetCDF needs a registered account (its FAQ); not used. The Cyprus Institute runs
  a WRF-Chem forecast (NO2, O3, PM2.5, dust in the inner nest, 50, 10 and 2 km, 3 days) in research; no public
  feed was found: worth asking CyI directly, CYENS being a neighbour research centre.
- **Smoke**: CAMS Europe `pm10_wildfires`; EUMETSAT `mtg_fd:frp` (fire radiative power) and `msg_fes:fire`
  layers exist on the view service; the twin's EFFIS fire danger is in `chatbot/hazards/`.

## 6. Sky seen from above (question 4)

- **EUMETSAT view service** `https://view.eumetsat.int/geoserver/ows` (probes 52 to 54): 255 named layers, no
  key, `Fees: none`, `AccessConstraints: none`, `access-control-allow-origin: *`, `cache-control: max-age=604800`.
  Over Cyprus: `mtg_fd:rgb_geocolour` (MTG-I FCI, every 10 minutes since 2024-09-23), `mtg_fd:ir105_hrfi` (IR
  10.5, 10 minutes), `mtg_fd:rgb_dust` (10 minutes), `mtg_fd:rgb_fog`, `mtg_fd:rgb_cloudtype`,
  `mtg_fd:rgb_cloudphase`, `msg_iodc:rgb_dust` and `msg_iodc:ir108` (Meteosat over the Indian Ocean, 15
  minutes, a second view of the east), `msg_fes:rdt` (rapidly developing thunderstorms, 15 minutes),
  `mtg_fd:li_afa` (Lightning Imager accumulated flash area, every 5 minutes since 2025-05-30). The newest frame
  was 20 minutes old at the probe. A 740 by 500 GetMap of the sea box in EPSG:4326: GeoColour 158 KB in 0.56 s,
  IR 39 KB in 1.5 s, lightning 7.5 KB (empty at the time). The GeoColour frame clearly shows the island and the
  shower clouds (`samples\eumetview_mtg_fd_rgb_geocolour.png`).
- **NASA GIBS** WMS `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi` (probes 55, 56): no key. VIIRS
  NOAA-20 and NOAA-21 true colour for 2026-12-03 came back (88 and 69 KB); Suomi NPP and MODIS Terra were blank
  for that day; IMERG precipitation (half-hourly, for rain over the sea) came back empty for 06:00Z (no rain
  there then, or latency: unsettled). GIBS is for a daily "the island from space" layer, not for animation.
- **Radar:** RainViewer's coverage tiles show Cyprus covered, and the newest frame (10:00 UTC) had echoes over
  the south-west coast and sea where Akrotiri's METAR reported showers (probes 31, 32,
  `samples\rv_radar_cyprus_z7.png`). Since 1 January 2026 the free tier has no nowcast, no satellite, one colour
  scheme, zoom 7 at most and about 100 requests a minute per IP (RainViewer transition summary), and it is "for
  personal and educational use only". The Department of Meteorology's radars publish to WIS2 (probe 34): volume
  files `LONGRANGE_PFO_<yyyymmddHHMMSS>_00.h5` (42.5 MB) and `LONGRANGE_LCA_..._00.h5` (33 MB), one each in ten
  minutes, linked from global caches such as
  `https://wis2globalcache.s3.amazonaws.com/data/cy-dom/data/core/weather/experimental/surface-based-observations/radar/<file>`.
  Lawful and the best radar for the island, but far too heavy to pull every cycle (about 10 GB a day); an
  experiment could read only the lowest sweep with HDF5 range reads (risk R4).
- **Lightning:** Blitzortung gives raw data only to station operators who contribute, and its pages describe no
  permission for reuse on other sites: do not use without written permission. Use EUMETSAT's `mtg_fd:li_afa` on
  the map, and `msg_fes:rdt` for storm cells. METAR and TAF carry TS and CB as text.

## 7. Observations beside the forecast (question 5)

- **Department of Meteorology XML**: already polled every 10 minutes; 54 stations (section 2). Keeping all 54 in
  `station_readings` costs 54 x 144 = 7,776 rows a day (today 5 stations, 720 rows) and no extra request.
- **METAR and TAF** from `https://aviationweather.gov/api/data/metar?ids=LCLK,LCPH,LCRA,LCEN&format=json&hours=3`
  (probe 35): 11 KB, 0.38 s, `Cache-control: max-age=60`, fields `icaoId, obsTime, temp, dewp, wdir, wspd,
  visib, altim, rawOb, clouds, fltCat, lat, lon`. Larnaca and Paphos report at :00 and :30, Akrotiri (LCRA) and
  Ercan (LCEN, north) at :20 and :50. TAFs for LCLK, LCPH, LCRA (`/api/data/taf`). Read every 10 minutes: 144
  requests a day, about 200 rows a day.
- **WIS2 SYNOP** from Larnaca (`A_ISAD59LCLK...` BUFR, 11 to 16 KB, hourly) arrives on the public broker
  `mqtts://everyone:everyone@globalbroker.meteo.fr:8883`, topic `cache/a/wis2/cy-dom/#` (probe 34). Not needed
  while the XML and METAR exist.
- **Sea**: the IOC tide gauges (5 live, 1 minute); keep 10-minute means: 720 rows a day.
- **Keeping forecasts for "measured against forecast":**
  - Do not store the global models' runs: Open-Meteo's Previous Runs API
    (`https://previous-runs-api.open-meteo.com/v1/forecast`, variables such as `temperature_2m_previous_day1`
    to `_day7`, archived since January 2024; probe 36: 2 models, 4 variables, 4 days for LCLK cost 1 call)
    and Single Runs API (`run=2026-12-03T00:00`; ECMWF 9 km since March 2024, others since 2 April 2026)
    already hold them. Checking all 58 points for 4 models and 7 lead days over 30 days is about 350 calls.
  - Store what nobody else archives: the DoM WRF run at the 54 stations and 4 airports, 41 steps, once a day:
    58 x 41 = 2,378 rows a day (about 870,000 a year) in a `forecast_points` table (run, model, point, valid
    time, lead hours, temperature, wind u, v, MSLP, rain). Keep the WRF GRIB files themselves for 30 days (200
    MB).
  - If per-run detail for every model is wanted later: 4 models x 2 runs x 58 points x 120 hourly leads =
    55,680 rows a day, about 20 million a year, roughly 1 GB in DuckDB; thinning leads to hourly to 48 h then
    3-hourly to 120 h gives 72 leads and 33,400 rows a day.

## 8. Spot forecasts (question 6)

One spot, everything the table needs, four requests (exact shapes, probe 37 for the first):

```
GET https://api.open-meteo.com/v1/forecast?latitude=34.7569&longitude=32.4148
    &hourly=temperature_2m,apparent_temperature,dew_point_2m,relative_humidity_2m,pressure_msl,
            wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,cloud_cover_low,
            cloud_cover_mid,cloud_cover_high,precipitation,precipitation_probability,snowfall,
            weather_code,visibility,cape,freezing_level_height,uv_index
    &daily=sunrise,sunset,daylight_duration,uv_index_max
    &models=ecmwf_ifs,icon_seamless,gfs_seamless,ukmo_seamless
    &forecast_days=7&timezone=Asia/Nicosia&wind_speed_unit=kn&temporal_resolution=hourly_3
-> 0.29 s, 28 KB, X-RateLimit-Cost 9.6; keys are <variable>_<model>; 56 steps (3-hourly)
GET https://marine-api.open-meteo.com/v1/marine?latitude=..&longitude=..
    &hourly=wave_height,wave_direction,wave_period,wind_wave_height,wind_wave_direction,
            wind_wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,
            sea_surface_temperature,ocean_current_velocity,ocean_current_direction,sea_level_height_msl
    &forecast_days=7&timezone=Asia/Nicosia            (cell_selection=sea is the default; 1.3 calls)
GET https://air-quality-api.open-meteo.com/v1/air-quality?latitude=..&longitude=..
    &hourly=uv_index,uv_index_clear_sky,dust,pm2_5,pm10,aerosol_optical_depth&domains=cams_global
    &forecast_days=5                                    (1 call; add a cams_europe call for pollen)
GET https://ensemble-api.open-meteo.com/v1/ensemble?latitude=..&longitude=..
    &hourly=temperature_2m,temperature_2m_spread,precipitation,precipitation_spread,
            wind_speed_10m,wind_speed_10m_spread
    &models=ecmwf_ifs025_ensemble_mean,dwd_icon_eps_ensemble_mean_seamless,ncep_gefs025_ensemble_mean
    &forecast_days=7                                    (1.8 calls)
```

- What came back at Paphos: the land cell for `ecmwf_ifs` was 34.763, 32.468 (5 km east, Open-Meteo picks a land
  cell of similar height). UV came only from GFS; ECMWF and UKMO have no freezing level; ICON's visibility had 13
  of 56 steps. So: UV from CAMS global (third request), visibility from ECMWF, GFS and UKMO.
- `temporal_resolution=hourly_3` gives the 3-hourly table at the same cost as hourly (cost depends on days, not
  steps): ask once hourly and thin on the server, so one cached answer feeds both views.
- Sunrise and sunset come per model (identical to the minute). The moon (phase, illumination, rise and set) is
  not in Open-Meteo: compute it locally next to `collector/sun.py`.
- Cost: about 14 calls a spot for 7 days with 4 models (add 2.4 calls a model). Cached an hour per 0.05 degree
  cell (the local weather cells), under the existing 300 calls an hour cap that is at least 20 new spots an hour.

## 9. Ensembles and model comparison (question 7)

- `https://ensemble-api.open-meteo.com/v1/ensemble`: members cost once per member (ICON-EU EPS at Nicosia, 40
  members including control, 1 variable, 5 days: 4.0 calls; ECMWF has 51, GEFS 31). The **ensemble mean models**
  (`ecmwf_ifs025_ensemble_mean`, `dwd_icon_eps_ensemble_mean_seamless`, `dwd_icon_eu_eps_ensemble_mean`,
  `ncep_gefs025_ensemble_mean`, `ecmwf_aifs025_ensemble_mean`, `ukmo_global_ensemble_mean_20km`,
  `ecmwf_wam025_ensemble_mean`, `ncep_gefswave025_ensemble_mean` and more) return `<var>` and `<var>_spread`
  (standard deviation) for one call per model: 3 models, 6 variables, 7 days cost 1.8 calls (probe 38). At
  Nicosia +24 h the means differed (ECMWF 7.9 C, ICON 7.8 C, GEFS 11.6 C) with spreads 1.3, 0.8 and 0.4 C:
  exactly the "do they agree" signal.
- Cheap "models agree" for a spot: (a) the spread across the deterministic models already in the spot request
  (max minus min per hour, zero extra calls), (b) the ensemble mean spread (1.8 calls), shown as a band.
- Spread maps would need the ensemble-mean datasets on S3; `data/ecmwf_ifs025_ensemble_mean/` holds only
  `static/` and `data_run/ecmwf_ifs_europe_ensemble_mean/` was not opened (risk R8). Start with spot spread.

## 10. Per-layer tables

TTL "per run" means: valid until the dataset's `static/meta.json` shows a newer `last_run_availability_time`
(polled every 15 minutes, one 0.5 KB GET each); keep the last two runs.

### 10.1 Atmosphere over the island and sea box

| Layer | Source and model | Native res. | Horizon | Step | Update | Exact request | Cache TTL | Licence | Credit | Fixture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wind 10 m, gusts (particles) | S3 `ecmwf_ifs`: `wind_u_component_10m`, `wind_v_component_10m`, `wind_gusts_10m` | 9 km | 15 d | 1 h to 90 h, 3 h, 6 h | 6 h | `https://openmeteo.s3.amazonaws.com/data/ecmwf_ifs/<var>/chunk_<n>.om`, n = floor(t / (504 x 3600)), cells of the box | per run | CC BY 4.0 | "ECMWF IFS via Open-Meteo.com" | tiny `.om` written with `OmFileWriter` (window 2 rows x 6 cells x 8 steps) plus `meta.json` |
| same, regional | S3 `meteofrance_arpege_europe` | 0.1 deg | 102 h | 1 h | 6 h | `data/meteofrance_arpege_europe/<var>/chunk_<n>.om`, n = floor(t / (186 x 3600)) | per run | Etalab 2.0 | "Météo-France ARPEGE via Open-Meteo.com" | as above |
| same, ICON-EU | S3 `dwd_icon_eu_native` with `static/coordinates.om`, or API `bounding_box` | about 6.3 km | 5 d | 1 h to 78 h, 3 h | 3 h | `data/dwd_icon_eu_native/<var>/chunk_<n>.om`, n = floor(t / (193 x 3600)) | per run | CC BY 4.0 | "DWD ICON-EU via Open-Meteo.com" | coordinates subset (990 island cells) plus window |
| same, local | DoM WRF `WRF_W10m.grb` (10u, 10v) | 2.5 km | 120 h | 3 h | daily (00Z seen at 06:11) | `GET https://www.dom.org.cy/wis2/data/core/weather/prediction/forecast/short-range/deterministic/limited-area/WRF_W10m.grb` with `If-None-Match` | until ETag changes, check hourly | WIS2 core | "Cyprus Department of Meteorology WRF" | `samples\dom_wrf_W10m_first_steps.grb` (164 KB, steps 0 to 6) |
| Winds aloft 850, 700, 500, 300 hPa | S3 `ecmwf_ifs025`: `wind_u_component_850hPa` and so on | 0.25 deg | 15 d | 3 h, 6 h | 6 h | `data/ecmwf_ifs025/<var>/chunk_<n>.om`, n = floor(t / (104 x 10800)) | per run | CC BY 4.0 | "ECMWF via Open-Meteo.com" | `.om` window |
| Temperature 2 m, feels like | S3 per model `temperature_2m`, `dew_point_2m` or `relative_humidity_2m`, wind, `shortwave_radiation`; feels like computed (Open-Meteo's apparent temperature) | as model | as model | as model | as model | as above; DoM `WRF_T2m.grb` | per run | as model | as model | `.om` window; `dom_wrf_T2m_first_steps.grb` |
| Rain rate, accumulation, snow | `precipitation`, `showers`, `snowfall_water_equivalent`; DoM `rain_con` + `rain_gsp` (accumulated from 0 h) | as model | as model | as model | as model | as above; `WRF_Precipitation.grb` | per run | as model | as model | `.om` window; `dom_wrf_Precipitation_first_steps.grb` |
| Cloud total, low, mid, high | `cloud_cover`, `_low`, `_mid`, `_high` | as model | | | | as above | per run | | | `.om` window |
| Pressure and isobars | `pressure_msl`; DoM `WRF_MSLP.grb` | | | | | as above | per run | | | `dom_wrf_MSLP_first_steps.grb` |
| Humidity, dew point | `relative_humidity_2m`, `dew_point_2m` | | | | | as above | per run | | | `.om` window |
| Visibility, fog | `visibility` from `ecmwf_ifs`, `ukmo_global_deterministic_10km`, GFS; satellite `mtg_fd:rgb_fog` | 9 to 13 km | | | | as above | per run | | | `.om` window |
| CAPE, thunder | `cape`, `convective_inhibition`; EUMETSAT `msg_fes:rdt`, `mtg_fd:li_afa` | | | | | as above; WMS below | per run | | | `.om` window |
| UV | S3 `cams_global` `uv_index` or `ncep_gfs013` `uv_index` | 0.4 deg / 0.117 deg | 5 d / 16 d | 1 h | 12 h / 6 h | `data/cams_global/uv_index/chunk_<n>.om` | per run | Copernicus | "CAMS via Open-Meteo.com" | `.om` window |
| Freezing level | `freezing_level_height` from ICON-EU or GFS 0.25 | | | | | as above | per run | | | `.om` window |
| Fallback grid (any of the above) | public API `bounding_box` | native | | | | `https://api.open-meteo.com/v1/forecast?bounding_box=34.4,32.0,35.8,34.8&hourly=<vars>&models=ecmwf_ifs&forecast_days=7&timeformat=unixtime` | 3 h, cap 1,500 calls a day | CC BY 4.0 | "Open-Meteo.com" | `samples\om_bbox_ifs025_15v_7d.trimmed.json`, `om_bbox_small_ecmwf_ifs.json` |
| Last-resort grid | NOMADS GFS 0.25 subset | 0.25 deg | 16 d | 1 h to 120 h, 3 h | 6 h | `https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl?dir=%2Fgfs.YYYYMMDD%2FHH%2Fatmos&file=gfs.tHHz.pgrb2.0p25.fFFF&var_TMP=on&var_UGRD=on&var_VGRD=on&var_GUST=on&var_PRMSL=on&var_TCDC=on&var_PRATE=on&var_CAPE=on&var_RH=on&lev_2_m_above_ground=on&lev_10_m_above_ground=on&lev_surface=on&lev_mean_sea_level=on&lev_entire_atmosphere=on&lev_850_mb=on&subregion=&toplat=36.3&leftlon=31.5&rightlon=35.2&bottomlat=33.8` | per run | public domain | "NOAA GFS" | `samples\nomads_gfs025_seabox_f012.grib2` (6 KB) |

### 10.2 Wide East Mediterranean box

| Layer | Source | Res. | Horizon | Step | Update | Request | TTL | Licence | Credit | Fixture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pressure, fronts, wind | S3 `ecmwf_ifs025` (`pressure_msl`, 10 m and 850 hPa wind, `precipitation`, `cloud_cover`) | 0.25 deg | 15 d | 3 h, 6 h | fetch 00Z and 12Z only | `data/ecmwf_ifs025/<var>/chunk_<n>.om`, 57 rows x 4 chunk columns | per run | CC BY 4.0 | "ECMWF via Open-Meteo.com" | `.om` window |
| Dust plume, AOD | S3 `cams_global` (`dust`, `aerosol_optical_depth`) | 0.4 deg | 5 d | 1 h | 12 h | `data/cams_global/dust/chunk_<n>.om`, n = floor(t / (217 x 3600)) | per run | Copernicus | "CAMS via Open-Meteo.com" | `.om` window; `samples\air_nicosia_cams_global.json` |
| Satellite dust, cloud | EUMETSAT `mtg_fd:rgb_dust`, `msg_iodc:rgb_dust`, `mtg_fd:ir105_hrfi` | 1 to 2 km | past | 10 to 15 min | live | `https://view.eumetsat.int/geoserver/ows?service=WMS&version=1.3.0&request=GetMap&layers=mtg_fd:rgb_dust&styles=&crs=EPSG:3857&bbox=<box>&width=1024&height=640&format=image/png&transparent=true&time=<ISO>` | a frame is immutable; the time list 5 min | EUMETSAT policy | proposed "Contains EUMETSAT Meteosat data" | PNG frame plus capabilities excerpt |

### 10.3 Sea

| Layer | Source | Res. | Horizon | Step | Update | Request | TTL | Licence | Credit | Fixture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Waves at the coast | S3 `dwd_ewam` (`wave_height`, `wind_wave_*`, `swell_wave_*`, peak periods) | 0.05 x 0.1 deg | 78 h | 1 h | 12 h | `data/dwd_ewam/<var>/chunk_<n>.om`, n = floor(t / (199 x 3600)) | per run | CC BY 4.0 | "DWD EWAM via Open-Meteo.com" | `.om` window |
| Waves to 10 days | S3 `meteofrance_wave` (12 variables) | 0.083 deg | 10 d | 3 h | 12 h | `data/meteofrance_wave/<var>/chunk_<n>.om`, n = floor(t / (120 x 10800)) | per run | Copernicus Marine | "Météo-France MFWAM, E.U. Copernicus Marine Service" | `.om` window |
| Waves, later upgrade | Copernicus Marine Med-WAV `VHM0`, `VHM0_WW`, `VHM0_SW1`, `VTPK`, `VMDR` | 4.2 km | 10 d | 1 h | daily 04:40 | geoChunked Zarr chunks `.../geoChunked.zarr/<VAR>/<t>.<y>.<x>` (after registration) | daily | Copernicus Marine | "E.U. Copernicus Marine Service Information" + DOI | `samples\cmems_wav_geo_zmeta.json` plus one chunk |
| SST | S3 `meteofrance_sea_surface_temperature`, or `ecmwf_ifs` `sea_surface_temperature` | 0.083 deg / 9 km | 10 d | 6 h | daily | `data/meteofrance_sea_surface_temperature/sea_surface_temperature/chunk_<n>.om` | per run | Copernicus Marine | as above | `.om` window |
| Currents, sea level | S3 `meteofrance_currents` (`ocean_u_current`, `ocean_v_current`, `sea_level_height_msl`) | 0.083 deg | 11 d | 1 h | daily | `data/meteofrance_currents/<var>/chunk_<n>.om`, n = floor(t / (360 x 3600)) | per run | Copernicus Marine | "Météo-France SMOC, E.U. Copernicus Marine Service" | `.om` window |
| Waves, last resort | NOMADS GFS wave 0.16 | 0.167 deg | 16 d | 1 h | 6 h | `https://nomads.ncep.noaa.gov/cgi-bin/filter_gfswave.pl?dir=%2Fgfs.YYYYMMDD%2FHH%2Fwave%2Fgridded&file=gfswave.tHHz.global.0p16.fFFF.grib2&all_var=on&all_lev=on&subregion=&toplat=36.3&leftlon=31.5&rightlon=35.2&bottomlat=33.8` | per run | public domain | "NOAA GFS-Wave" | `samples\nomads_gfswave016_seabox_f012.grib2` (8.6 KB) |
| Sea spot | marine API (section 8) | 0.083 deg | 7 d | 1 h | 12 h | see section 8 | 1 h | as model | "Open-Meteo.com" + model | `samples\marine_6towns_best.json` |
| Tide gauges | IOC SLSMF | point | past | 1 min | live | `https://www.ioc-sealevelmonitoring.org/service.php?query=data&code=leme&timestart=<ISO>&timestop=<ISO>&format=json` | 10 min | open, acknowledge | "IOC Sea Level Monitoring" | `samples\ioc_leme_2d.json` (120 rows) |

### 10.4 Air

| Layer | Source | Res. | Horizon | Step | Update | Request | TTL | Licence | Credit | Fixture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PM2.5, PM10, NO2, ozone, pollen, smoke | S3 `cams_europe` | 0.1 deg | 4 d | 1 h | daily, ready about 11:35 | `data/cams_europe/<var>/chunk_<n>.om`, n = floor(t / (193 x 3600)) | per run | Copernicus | "CAMS Europe via Open-Meteo.com" | `.om` window; `samples\air_nicosia_cams_europe.json` |
| Dust, AOD, UV | S3 `cams_global` | 0.4 deg | 5 d | 1 h | 12 h | `data/cams_global/<var>/chunk_<n>.om` | per run | Copernicus | "CAMS via Open-Meteo.com" | `.om` window |
| Air spot | air quality API | 0.1 / 0.4 deg | 4 / 5 d | 1 h | | section 8 | 1 h | | | `samples\air_nicosia_cams_*.json` |

### 10.5 Sky and observations

| Layer | Source | Res. | Reach | Step | Request | TTL | Licence | Credit | Fixture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Satellite true colour | EUMETSAT `mtg_fd:rgb_geocolour` | about 1 km | past | 10 min | WMS GetMap as in 10.2 with `layers=mtg_fd:rgb_geocolour` | frame immutable, prune after 48 h | EUMETSAT | proposed "Contains EUMETSAT Meteosat data" | `samples\eumetview_mtg_fd_rgb_geocolour.png` |
| Satellite IR (night) | `mtg_fd:ir105_hrfi` | 1 km | past | 10 min | as above | as above | | | `samples\eumetview_mtg_fd_ir105_hrfi.png` |
| Lightning | `mtg_fd:li_afa` | about 4.5 km | past | 5 min | as above | as above | | | `samples\eumetview_mtg_fd_li_afa.png` |
| Daily view from orbit | NASA GIBS `VIIRS_NOAA20_CorrectedReflectance_TrueColor` | 250 m | daily | 1 day | `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=VIIRS_NOAA20_CorrectedReflectance_TrueColor&STYLES=&CRS=EPSG:4326&BBOX=33.8,31.5,36.3,35.2&WIDTH=740&HEIGHT=500&FORMAT=image/jpeg&TIME=2026-12-03` | 1 day | NASA open | "NASA EOSDIS GIBS" | `samples\gibs_VIIRS_NOAA20_*.jpg` |
| Radar | RainViewer (existing) | about 1 km | past 2 h | 10 min | `https://api.rainviewer.com/public/weather-maps.json` then `https://tilecache.rainviewer.com{path}/256/{z}/{x}/{y}/2/1_1.png`, z at most 7 | maps 5 min, tiles immutable | personal and educational | "RainViewer" | `samples\rainviewer_maps.json`, `rv_radar_cyprus_z7.png` |
| Radar, local (experiment) | DoM WIS2 HDF5 volumes | volume | live | about 10 min | MQTT `cache/a/wis2/cy-dom/data/core/weather/experimental/surface-based-observations/radar` then the `canonical` link | n/a | WIS2 core | "Cyprus Department of Meteorology" | `samples\wis2_cy_dom_notifications.log` |
| Stations | DoM XML (existing) | 54 points | now | 10 min | existing | 10 min | existing | existing | `samples\dom_aws.trimmed.xml` |
| METAR, TAF | aviationweather.gov | 4 airports | now | 30 min | `https://aviationweather.gov/api/data/metar?ids=LCLK,LCPH,LCRA,LCEN&format=json&hours=3`, `/api/data/taf?ids=LCLK,LCPH,LCRA&format=json` | 10 / 30 min | public domain | "NOAA Aviation Weather Center" | `samples\metar_cyprus.json`, `taf_cyprus.json` |
| Verification | Previous Runs API | point | since Jan 2024 | 1 h | `https://previous-runs-api.open-meteo.com/v1/forecast?latitude=34.875&longitude=33.625&hourly=temperature_2m,temperature_2m_previous_day1,temperature_2m_previous_day2,temperature_2m_previous_day3&models=ecmwf_ifs,icon_eu&past_days=3&forecast_days=1` | 1 day for past days | CC BY 4.0 | "Open-Meteo.com" | `samples\prevruns_lclk.json` |

## 11. Recommended server design (one page)

**Who fetches what, when.** A collector job `forecast_grids` (in `collector/`, beside `weather`), and nothing in
the request path:

1. Every 15 minutes it GETs `static/meta.json` of each enabled S3 dataset (12 datasets: 1,152 tiny GETs a day).
   When `last_run_availability_time` moved, it reads the dataset's window for its variables with the async
   `omfiles` reader (32 requests in flight, the settings' user agent, retries with back-off), converts u and v,
   computes derived fields (wind speed, feels like, dew point where missing), and writes one cube per run.
2. Once an hour it conditionally GETs the four DoM WRF files (`If-None-Match`), decodes new ones with eccodes,
   and writes the same cube shape. It also stores the run at the 58 station points (`forecast_points`).
3. Satellite and lightning frames are fetched lazily: when a page or a tool asks for a time, the server fetches
   that WMS frame once, caches it on disk (immutable by time) and serves it; a 5-minute cached time list says
   which frames exist. RainViewer stays as it is.
4. Spots, marine and air points stay on the public API through `WeatherForecastService.spot`, cached an hour per
   cell, under a shared hourly cap.

**Boxes and resolutions.** Fine models over the sea box at native resolution (ECMWF 9 km, ARPEGE 0.1, ICON-EU
native, DoM WRF 2.5 km, EWAM 0.05, MFWAM 0.083, CAMS Europe 0.1); coarse models over the wide box (ECMWF 0.25 at
00Z and 12Z, CAMS global 0.4). The server regrids each cube once to a display lattice (0.05 degree for the sea
box: 74 by 50 cells; 0.25 degree for the wide box) and serves frames as small PNGs (u and v packed into two
channels, scalars into one, with the scale in a header), so the page animates without decoding JSON.

**Where it is cached.** `data/chatbot_cache/forecast_grids/<dataset>/<run>/<variable>.npy` (float16, the
dataset's own grid) with `manifest.json` (run, available at, valid times, box, grid, credit), and
`data/chatbot_cache/forecast_frames/<dataset>/<run>/<variable>/<valid>.png`. Keep two runs a dataset: about 40
MB in all. Satellite frames in `data/chatbot_cache/eumetview/<layer>/<time>.png`, pruned after 48 hours (432
frames a day for three layers, about 25 MB a day if all are drawn). `ProviderSpec` names which dataset backs
which provider.

**Worst-case upstream requests a day.**

| Source | Requests a day | Bytes a day |
| --- | --- | --- |
| S3 `meta.json` polls | 1,152 | 0.6 MB |
| `ecmwf_ifs` sea box, 15 variables, 4 runs | about 16,800 | 22 MB |
| `meteofrance_arpege_europe` sea box, 15 variables, 4 runs | about 13,200 | 22 MB |
| `ecmwf_ifs025` wide box, 6 variables, 2 runs | about 11,000 | 15 MB |
| `dwd_icon_eu_native` island, 8 variables, 4 of 8 runs | about 6,400 | 6 MB |
| CAMS Europe (1 run) and global (2 runs) | about 3,400 | 5 MB |
| EWAM, MFWAM (2 runs), SST, currents (1 run) | about 6,000 | 8 MB |
| DoM WRF (24 conditional GETs x 4 files, 1 new run) | 96 | 6.6 MB |
| EUMETSAT frames, only while drawn | at most 432 | about 25 MB |
| Public Open-Meteo API (spots, verification, fallback) | capped at 300 calls an hour as today | small |
| NOMADS (only when Open-Meteo is down) | 0 normally, about 900 a day if used | 5 MB |

About 58,000 small S3 range GETs and 110 MB a day in the worst case; zero calls against the public API's grid
budget. If the request count is a concern, the Open-Meteo `sync --bounding-box` container cuts it by merging
ranges.

**When a source is down.** The last good run keeps being served with its issue time, and the layer says
"ECMWF run of 00:00 UTC, 9 hours old". After twice its update interval a dataset is marked stale in the admin
report and the map says so. If S3 fails for a dataset, the fallback is the public API `bounding_box` on the
native grid for ECMWF 9 km only, within its 1,500-call daily cap; if Open-Meteo is wholly down, the map offers
NOMADS GFS and the DoM WRF, labelled as such. A model is never silently replaced by another, and a valid time no
source covers is "unknown", never a guess (the twin's rule for the clock). Satellite: if EUMETSAT is down, the
layer shows its newest cached frame with its time. The chat tools return `ToolError` messages the model can
relay ("ARPEGE has no run newer than 18 hours").

**Tests offline.** Fixtures in section 10; an in-memory fake for the async range reader that serves a tiny
`.om` file written with `OmFileWriter`; a fake for `get_json` that returns the recorded JSON; the GRIB fixtures
decoded by eccodes.

## 12. Every probe

Times are curl's total time from Cyprus to the service. "Cost" is Open-Meteo's `X-RateLimit-Cost`.

| # | Request | Time | Size | What it proved |
| --- | --- | --- | --- | --- |
| 1 | `api.open-meteo.com/v1/forecast?latitude=35.17&longitude=33.36&hourly=temperature_2m,wind_speed_10m&forecast_days=1&models=icon_eu` | 0.24 s | 972 B | rate headers present (cost 1.0, remaining 592.7 of 600 a minute) |
| 2 | same with `bounding_box=34.4,32.0,35.8,34.8&models=icon_eu&forecast_hours=1` | 0.22 s | 76 B | HTTP 400 "Only up to 1000 locations can be requested at once"; charged 1 |
| 3 | `bounding_box` island, `ecmwf_ifs025`, 1 var, 1 h | 0.29 s | 16 KB | 55 native cells (0.25 deg), cost 55.0 |
| 4 | same, `gfs025` | 0.28 s | 17 KB | 55 cells, cost 55.0; all values null in the first hour (unexplained, R10) |
| 5 | `bounding_box=34.4,32.0,35.8,33.4&models=icon_eu` | 0.48 s | 154 KB | 506 cells at 0.0625 deg, cost 506.0, emptied the minute window |
| 6 | `bounding_box=35.1,33.3,35.25,33.45&models=icon_eu&forecast_days=5` vs point | 0.22 s | 8.5 KB | ICON-EU via the API is current (to 2026-12-08 23Z), bbox lattice 0.0625 |
| 7 | point, `models=icon_eu,icon_global,ecmwf_ifs025,best_match`, 3 days | 0.23 s | 2.6 KB | all four current; cost 1.0 |
| 8 | `openmeteo.s3.amazonaws.com/?list-type=2&delimiter=/` and prefixes `data_spatial/`, `data_run/` | 1.2 s | 0.6 KB | three layouts, about 90 models listed |
| 9 | `data_spatial/<model>/latest.json` for 16 models | 0.3 to 1 s each | 2 to 5 KB | runs, valid times and boxes; `dwd_icon` and `dwd_icon_eu` frozen at 2026-11-30 12Z |
| 10 | `data/<model>/static/meta.json` for 14 models | 0.3 s each | 0.5 KB | chunk lengths, steps, update intervals, availability times |
| 11 | list `data_spatial/ecmwf_ifs/2026/12/04/0000Z/` | 1 s | 2 KB | one file per valid time, 110 to 130 MB each |
| 12 | omfiles sync read, `data_spatial/ecmwf_ifs025/.../2026-12-04T1200.om`, 5 vars | 59 s open (listing 126 children), 2 to 4 s a var | 42 KB total | the Cyprus window of a spatial file is 1 to 2 chunks (32 x 32) |
| 13 | same file, 2 vars, no listing | 1.6 s open, 2.3 s a var | 16 KB | 71 requests: child lookup by name scans children |
| 14 | `data/ecmwf_ifs025/temperature_2m/chunk_1600.om` window | 7 s | 12 KB, 9 requests | time-series layout (1, 29, 104); 49 valid steps |
| 15 | `opendata.dwd.de/weather/nwp/icon-eu/grib/06/t_2m/` | 0.22 s | 146 B | 404: old pattern gone |
| 16 | `opendata.dwd.de/weather/nwp/` and `v1/m/` listings | 0.2 s | 1 KB | only `snow4/`, `v1/`; new pattern `v1/m/icon-eu/p/<VAR>/r/<run>/s/PT<hhh>H00M.grib2` |
| 17 | DWD RSS feed (WebFetch) | | | old URL pattern ended after 30 Nov 2026; VIS removed; CCSDS since 16 Jun 2026 |
| 18 | `data_spatial/dwd_icon_eu_native/latest.json` and three more | 0.3 s | 5 KB | native ICON datasets current (06Z ready 09:16) |
| 19 | `data/dwd_icon_eu_native/static/` listing, `coordinates.om` | 2.5 s | 4.7 MB | 768,608 cells; 990 in the island box, 51 index runs |
| 20 | native ICON-EU window, 5 of 97 blocks | 9.8 s | 9.8 KB, 10 requests | chunks (1, 15, 193); needs async and an index map |
| 21 | `opendata.dwd.de/.../T_2M/r/2026-12-04T06:00/s/PT012H00M.grib2` | 0.66 s | 995 KB | unstructured grid, `grid_ccsds`, 768,608 values |
| 22 | decode probe 21 with eccodes, gribberish, cfgrib | 0.4 s | | eccodes and cfgrib yes, gribberish no |
| 23 | NOMADS `filter_gfswave.pl` sea box f012 | 4.6 s | 8.6 KB | 19 wave fields on 23 x 15 cells |
| 24 | NOMADS `filter_gfs_0p25.pl` sea box f012, 17 fields | 1.5 s | 6.0 KB | GRIB2 `grid_simple`, 15 x 10 cells |
| 25 | decode probe 24 | | | eccodes and gribberish both read it |
| 26 | `data.ecmwf.int/forecasts/20261204/00z/` listings and `ifs/0p1/oper/...-12h-oper-fc-sfc.index`, HEAD of the GRIB | 0.29 s | 10.6 KB index | 0p1 and 0p25, 51 surface fields, 94.5 MB a step, 1.85 MB a field, byte ranges allowed |
| 27 | `dom.org.cy/wis2/data/core/weather/prediction/forecast/short-range/deterministic/limited-area/` and its 4 files | 0.2 s; 0.5 to 0.6 s per file | 1.7 KB; 1.1 to 2.2 MB | DoM WRF: GRIB1 Mercator 153 x 119, Dx 3110 m at LaD 0, 41 steps to 120 h, 00Z run written 06:11 |
| 28 | `marine-api.open-meteo.com/v1/marine`, 6 towns, 11 vars, 2 days | 0.39 s | 25 KB | values everywhere with `sea`; cells offshore; cost 6.6 |
| 29 | same, `models=meteofrance_wave,ecmwf_wam,ecmwf_wam025,ncep_gfswave016,dwd_ewam`, `cell_selection=nearest` | 0.27 s | 8.2 KB | mostly nulls near land; cost 6.0 |
| 30 | `air-quality-api.open-meteo.com/v1/air-quality`, Nicosia, `domains=cams_europe` and `cams_global` | 0.33 s each | 10 KB each | Europe: PM, NO2, ozone, pollen, 73 of 168 h, no AOD or UV; global: AOD and UV, 121 h |
| 31 | `api.rainviewer.com/public/weather-maps.json`; coverage tiles z6 (37, 25), (38, 25) | 0.22 s | 0.8 KB; 1.5 KB | 13 past frames, no nowcast, no satellite; Cyprus inside coverage |
| 32 | 4 radar tiles z7 over Cyprus, newest frame | 0.2 s each | 5 to 15 KB | echoes over south-west Cyprus and sea at 10:00Z |
| 33 | `dom.org.cy/AWS/OpenData/CyDoM.xml` | 0.36 s | 102 KB | 54 stations, quantities and counts |
| 34 | WIS2 discovery `wis2-gdc.weather.gc.ca/collections/wis2-discovery-metadata/items?q=cy-dom` and MQTT listen 10 min on `globalbroker.meteo.fr` | 1 s; 600 s | 7 KB; 33 notifications | DoM WRF, radar, SYNOP, TEMP, PILOT, CLIMAT datasets; radar volumes 33 and 43 MB about every 10 min; SYNOP BUFR hourly |
| 35 | `aviationweather.gov/api/data/metar?ids=LCLK,LCPH,LCRA,LCEN&format=json&hours=3` and `/taf` | 0.38 s, 0.37 s | 11 KB, 6 KB | 24 METARs in 3 h, 3 TAFs |
| 36 | `previous-runs-api.open-meteo.com/v1/forecast` at LCLK, 2 models | 0.37 s | 6.5 KB | lead-day forecasts available; cost 1.0 |
| 37 | spot at Paphos, 4 models, 20 hourly + 4 daily vars, 7 days, `hourly_3` | 0.29 s | 28 KB | cost 9.6; UV only GFS; ICON visibility 13 of 56 |
| 38 | `ensemble-api.open-meteo.com/v1/ensemble` means (3 models, 6 vars) and ICON-EU EPS members | 0.40 s, 0.34 s | 17 KB, 25 KB | means and spreads cost 1.8; 40 members cost 4.0 |
| 39 | `bounding_box=35.0,33.2,35.3,33.5` for `ecmwf_ifs`, `arpege_europe`, `ukmo_global_deterministic_10km` | 0.22 s each | 2 to 4 KB | native lattices: Gaussian 13 cells, ARPEGE 0.1 deg 9 cells, UKMO 8 cells |
| 40 | `bounding_box` island, `ecmwf_ifs025`, 15 vars, 7 days | 1.04 s | 714 KB | cost 82.5; 5.2 bytes a value |
| 41 | `latest.json` variable lists for 6 models | 0.3 s each | 5 KB | which variables exist where (table 3.2) |
| 42 | chunk layout of 9 datasets | about 1 s each | 2 KB each | chunk shapes for request estimates |
| 43 | S3 listings of CAMS, wave, SST, currents variables | 0.5 s each | 2 KB | variable names |
| 44 | async `ecmwf_ifs` Gaussian window, island, 3 vars | 2.8 s | 477 KB, 360 requests | 9 km island window is practical |
| 45 | async ARPEGE sea box, 4 vars | 3.4 s | 747 KB, 445 requests | regional window is practical |
| 46 | `stac.marine.copernicus.eu/metadata/MEDSEA_ANALYSISFORECAST_{WAV_006_017,PHY_006_013}/product.stac.json` | 0.5 s | 18 KB, 39 KB | 4.2 km hourly products, licence "proprietary" |
| 47 | Med-WAV dataset STAC and `geoChunked.zarr/.zmetadata` | 0.47 s, 0.64 s | 33 KB, 27 KB | public ARCO Zarr; chunks (3216, 16, 16) int16 |
| 48 | HEAD `geoChunked.zarr/VHM0/13.7.77` | 0.2 s | 247 KB (not downloaded) | chunks readable without login |
| 49 | `oceanography.ucy.ac.cy/cycofos/` and home page links | 8.6 s | 130 KB | CYCOFOS page 404; no forecast link |
| 50 | `ioc-sealevelmonitoring.org/service.php?query=stationlist&showall=all` | 6.0 s | 2.4 MB (deleted after use) | 5 live Cyprus gauges |
| 51 | `...query=data&code=leme&timestart=2026-12-02T00:00&timestop=2026-12-04T10:00&format=json` | 0.56 s | 244 KB | 0.31 m range over 58 h |
| 52 | `view.eumetsat.int/geoserver/ows?service=WMS&version=1.3.0&request=GetCapabilities` | 0.44 s | 28 KB gzip | 255 layers, time dimensions, no fees |
| 53 | GetMap sea box `mtg_fd:rgb_geocolour`, `mtg_fd:ir105_hrfi`, `mtg_fd:li_afa` | 0.56, 1.46, 1.49 s | 158, 39, 7.5 KB | frames render; CORS open; 7-day cache headers |
| 54 | EUMETSAT licence page (WebFetch) and Data Policy PDF | | | page 403; PDF encrypted: licence wording unsettled |
| 55 | GIBS GetMap SNPP, IMERG, MODIS AOD | 0.7 to 1 s | 1.5 to 2.5 KB | empty images for those layers and dates |
| 56 | GIBS GetMap NOAA-20, NOAA-21, Terra | 0.7 to 1.2 s | 88, 69, 2.5 KB | NOAA-20 and -21 true colour work |
| 57 | PyPI JSON for `omfiles`, `eccodes`, `eccodeslib`, `cfgrib`, `pygrib`, `gribberish` | 0.3 s each | | wheel availability (section 3.3) |
| 58 | WIS2 discovery record `urn:wmo:md:cy-dom:weather.radar` | 1 s | 6 KB | radars Nata (Paphos) and Rizoelia (Larnaca), HDF5, "free and unrestricted" |
| 59 | `dom.org.cy/RADAR_DATA/` | 0.18 s | 199 B | 403 on the listing; files come through WIS2 caches |
| 60 | ECMWF ensemble mean S3 folder | 0.3 s | 1 KB | `data/ecmwf_ifs025_ensemble_mean/` has only `static/` |

Documents read (not probes): Open-Meteo `docs/api-rate-limiting.md`, sync command docs, marine, ensemble,
ensemble mean, previous runs and licence and terms pages (Context7 and WebFetch); the AWS registry entry for
Open-Meteo; the RainViewer API and transition pages; Blitzortung's "cover your area" page; the WMO Barcelona
Dust Regional Center FAQ and data policy (search results); the NCEP NOMADS usage notice (search results).

## 13. Risks and unknowns

| # | Risk or unknown | How to settle it |
| --- | --- | --- |
| R1 | The S3 layout (chunk naming, child names, `meta.json` fields) is Open-Meteo's internal format and can change, as the ICON switch to native grids on 30 Nov 2026 just showed (`dwd_icon_eu` froze, `dwd_icon_eu_native` took over). | Pin `omfiles`; read `meta.json` and `latest.json` every cycle; alert in the admin report when a dataset's availability time stops moving for twice its update interval; keep the public API fallback. |
| R2 | 58,000 small S3 GETs a day is a lot of requests, even if cheap and sponsored. | Measure for a week; if it matters, switch the reader to Open-Meteo's `sync --bounding-box` (merges ranges, feeds a local API) or cut variables and wide-box runs. |
| R3 | DoM WRF: one run seen (00Z, written 06:11 UTC); 12Z unknown; the files are overwritten in place; GRIB1 with centre code 255 ("consensus") and `jScansPositively=0`, and eccodes computes latitudes 36.24 to 38.86 for a domain that really spans 33.53 to 36.24 (row 0 is the north: colder over the Taurus, warmer sea in the south). | Poll Last-Modified hourly for two days and log run times; compute coordinates from La1, Lo1, La2, Lo2 with a Mercator formula and test them against the land mask; email the Department to confirm the grid, run times and the attribution they want. |
| R4 | DoM radar volumes are 33 to 43 MB; reading them continuously is about 10 GB a day. | Try h5py over HTTP ranges for the lowest sweep's DBZH only (a few MB), from the global cache, every 10 to 15 minutes while the layer is open; or ask the Department for a composite product (a PNG or a small ODIM composite). Until then, RainViewer. |
| R5 | RainViewer's free tier is "personal and educational use only", zoom 7, 100 requests a minute, no nowcast; coverage over Cyprus is shown but its source radars are not documented. | Ask RainViewer whether a research centre's public demo fits; compare its echoes with the DoM radar on a rainy day. |
| R6 | EUMETSAT's licence wording for view service imagery: the WMS says no fees and no constraints, but the Data Policy PDF could not be read here. | Read the current Data Policy and its annex on "imagery" (or ask the EUMETSAT helpdesk) and settle the credit line before shipping. |
| R7 | Copernicus Marine Med products need a registered user under the licence even though the Zarr is public. | The owner registers (free) and accepts the licence; then add the 4.2 km waves and currents. |
| R8 | Ensemble spread maps: the S3 ensemble mean datasets were not opened (only `static/` under `data/ecmwf_ifs025_ensemble_mean/`). | List `data_run/ecmwf_ifs_europe_ensemble_mean/` and `data_spatial/ecmwf_ifs025_ensemble/`; until then spread only at spots. |
| R9 | Sea buoys: none found; Copernicus Marine in-situ (INSITU_MED) not probed. | Query the in-situ STAC for platforms within the sea box. |
| R10 | `gfs025` bounding box returned nulls for the first hour (probe 4). | Repeat with `forecast_days=1`; prefer `gfs_seamless` or `ncep_gfs013` for surface fields. |
| R11 | `eccodes` with `eccodeslib` in `python:3.13-bookworm-slim` was not built here (no large downloads allowed). | Build a test image with `uv add eccodes eccodeslib omfiles` and decode the fixtures in CI. |
| R12 | `--bounding-box` in the released Open-Meteo Docker image (for the scale-up path) is documented but untested here. | Run `ghcr.io/open-meteo/open-meteo sync ecmwf_ifs temperature_2m --bounding-box 33.8,31.5,36.3,35.2` once on the runner and check disk use and request counts. |
| R13 | The free Open-Meteo API is shared per IP with the twin's other jobs; a single 506-cell request emptied the minute window. | Keep grids off the public API; give every public API caller one shared budget with the hourly cap that `local_weather.py` already uses. |
| R14 | UKMO data is CC BY-SA 4.0: frames derived from it inherit share-alike. | Label UKMO frames CC BY-SA in `sources.py`, or leave UKMO to the spot table only. |
| R15 | ICON visibility is gone since DWD removed VIS after 30 Nov 2026; fog and visibility logic that relies on `icon_eu` or `best_match` may now read nulls or another model. | Check `collector/weather.py` and the weather look code paths that read `visibility` from best match; source visibility from ECMWF 9 km or UKMO explicitly. |
| R16 | The Cyprus Institute's WRF-Chem (2 km over Cyprus) may be the best local air forecast, but no public feed was found. | Ask CyI's climate and atmosphere centre for a data feed or WMS. |
| R17 | IOC sea level terms were not read in full. | Read the facility's disclaimer page and credit the operator per station. |

## 14. Samples

In `samples\`: API JSON (`om_point_4models_nicosia.json`, `om_bbox_*.json`, `spot_paphos_4models.json`,
`marine_6towns_*.json`, `air_nicosia_cams_*.json`, `ens_mean_nicosia.json`, `ens_members_nicosia.json`,
`prevruns_lclk.json`), S3 metadata (`om_s3_icon_eu_latest.json`), GRIB (`nomads_gfs025_seabox_f012.grib2`,
`nomads_gfswave016_seabox_f012.grib2`, `dom_wrf_*_first_steps.grb`), ECMWF index (`ecmwf_0p1_12h_sfc.index`),
Copernicus Marine STAC and Zarr metadata (`cmems_*.json`), WMS frames (`eumetview_*.png`, `gibs_*.jpg`), radar
(`rainviewer_maps.json`, `rv_radar_cyprus_z7.png`), observations (`metar_cyprus.json`, `taf_cyprus.json`,
`dom_aws.trimmed.xml`, `ioc_leme_2d.json`), WIS2 (`wis2_cy_dom_wrf.json`, `dom_wis2_wrf_index.html`,
`wis2_cy_dom_notifications.log`). Scripts in `scripts\`: `om_probe.py`, `om_series_probe.py`,
`om_async_probe.py`, `om_gauss_probe.py`, `om_native_probe.py`, `om_layout.py`, `grib_probe.py`,
`grib_list.py`, `wis2_listen.py`.
