# The weather's history

The twin keeps the weather over central Nicosia hour by hour in its memory, so the city clock can
replay the weather of any hour it holds: last week, or a July afternoon in 1999. Code in
`collector/weather.py` (fetching, storing, the backfill), `collector/jobs.py` (`WeatherJob`),
`chatbot/weather_memory.py` (reading it for the clock), `chatbot/collectors.py` and
`chatbot/routes/collectors.py` (the admin page's controls) and, on the page,
`components/admin/weather-panel.tsx` and the clock's "Go to a day" (`components/clock/city-clock.tsx`).

## Where it shows

- **The city clock**: at a past moment the strip and the map draw that hour's weather from the
  memory (cloud by layer, how far one sees, rain, snow, wet streets, wind, dust and haze). The
  clock reaches back as far as the memory holds the weather, past the devices' 62 days: "Go to a
  day" (the calendar button on the clock) jumps there, at the same time of day. Where only the
  weather is held, the clock says "Only the weather is held" and the devices read as unknown.
  The year shows whenever the moment is in another year.
- **The admin page** (`/admin`), "Weather history": how many hours the memory holds, from when
  to when, one square a year (full, part, none), by source, and the dust's span. "Backfill
  weather" opens the backfill; its progress, Stop and Continue show in the same card.
- **The jobs list**, group "Weather": "Weather by the hour", the job that keeps each hour as it
  passes, with its switch, cadence and "How it's collected" like every other job.
- **The data sources panel**: "Past weather (Open-Meteo and ERA5)", with how far back it holds.
- **The chat**: `set_city_time` reaches the same days, and `explain_incident` reads the weather
  of the incident's hour from the memory.

## How it works

- **The table**: `weather_hours`, one row per hour (UTC instant), Open-Meteo's values at the
  hour; rain and snow are the hour's sums up to it. `source` says where an hour came from:
  - `forecast`: Open-Meteo's forecast API. Its past hours are the first hours of each model run.
    The weather job reads them.
  - `history`: Open-Meteo's archive of those same forecasts (Historical Forecast API). Every
    field the map draws, visibility included, from April 2021. The backfill reads it from then on,
    so the past looks the way now does.
  - `era5`: the ERA5 reanalysis (Copernicus, through Open-Meteo's Historical Weather API), every
    hour since 1940 on a coarser grid (about 25 km), without visibility. The backfill reads it
    before April 2021. Without visibility the map draws no fog.
  - The air columns (`dust_ugm3`, `aod`) come from the CAMS air quality model (Open-Meteo's air
    quality API): dust from 2019, its haze (aerosol optical depth) from 2023.
- **The weather job** (`weather`, every hour, not the city's API so it costs the budget
  nothing): one request for the weather and one for the dust, from the day before the newest
  hour kept up to now. After a gap it catches up, at most `weather_catchup_days` (30) back; the
  backfill covers anything older. It runs while collection is on, like every job.
- **The backfill**: one calendar month at a time, newest first. A month the memory already
  holds whole (weather, and dust when asked for) is skipped, so a stopped backfill continues
  where it left off and running it again only fills the gaps. "Fetch held months again" asks
  for them anyway. It runs on a thread of the server (the admin page) or from the command line:

  ```bash
  uv run collector weather-backfill --from 2021-04-01           # to today
  uv run collector weather-backfill --from 1940-01-01 --max-calls 6000 --no-air
  ```

  Both hold the same lock (`*.weather-backfill.lock` beside the database), so only one runs at a
  time on a memory.
- **The clock's reach**: `chatbot.moments.reach` is 62 days back, or the oldest hour of weather
  the memory holds when that is older (`WEATHER_REACH`, set by the server from
  `WeatherMemory.oldest`). Every route that takes `?at=` accepts those moments; devices there read
  as unknown, by the memory's rule. The page learns the span from `/api/clock` (`weather`), and a
  link or a chat moment asked for before that arrives is applied again once it does. The camera
  counts still reach back 62 days only.
- **Reading**: `WeatherMemory` reads a week of hours at a time and keeps 24 weeks, so scrubbing
  reads the memory a few times, not once per moment. An hour the memory doesn't hold falls back
  to Open-Meteo's own past days for the last 62 days (as before this existed), and further back
  it is unknown.

## Being gentle with Open-Meteo

The free API allows 10,000 calls a day, 5,000 an hour and 600 a minute, for non-commercial use,
and counts a request as more than one call when it spans more than two weeks or ten variables: a
month of weather (16 variables) is about 3.5 calls, its dust about 2 more. So:

- A year with dust is about 70 calls; everything since April 2021 about 400; back to 1940 about
  3,900. The dialog works out the cost against what the memory already holds before it starts.
- A backfill pauses after each request for 0.9 s per call it weighed (under 4,000 calls an
  hour), stops at its own limit (500 to 6,000, 3,000 by default, leaving room for the live
  twin), and stops at once when Open-Meteo answers 429 (the day's allowance is spent).
- Requests carry the twin's user agent. Licence: CC BY 4.0, credited as "Past weather:
  Open-Meteo, ERA5 (Copernicus)".

## Limits

- One point, the twin's centre. The wind and air grids that the environment surfaces draw are
  still fetched from Open-Meteo for their last 92 days, not kept.
- The rain radar (RainViewer) keeps only its last two hours, so past rain is the model's, not
  the radar's.
- ERA5 before April 2021 is coarser and has no visibility; the dust starts in 2019.
- The measured station readings (`station_readings`) still start when the twin first read them;
  the Met Department's feed has no history.

## Fixtures

`tests/fixtures/weather/`: Open-Meteo's forecast archive for 18 and 19 October 2026, the air
model for the same days, ERA5 for 1 and 2 July 1999, and the rainy 5 February 2025, as the
backfill asks for them (UTC, unix times).
