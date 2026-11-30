# Flight radar

The aircraft layer, its flight card and the `get_sky` tool read live flights over Cyprus from
the feed behind Flightradar24's own web map, with adsb.lol's community receivers as an
automatic fallback.

## Read this first: it is unofficial

Flightradar24 publishes no open API or reuse licence for this feed, and its terms forbid
reading it automatically. The owner chose to use it anyway, after being told so. The twin
therefore:

- says so wherever the feed is named: the data sources panel (licence "Proprietary, no reuse
  licence"), the Layers row, the flight card and the tool's `coverage_note`;
- reads it as little as it can (below);
- never depends on it: when it fails, refuses, or changes shape, adsb.lol answers, and every
  answer carries `feed` (`flightradar24` or `adsb_lol`) and, on fallback, `fallback_reason`;
- can be switched off with `CHATBOT_FLIGHTRADAR24=0`, after which it is never asked.

Expect it to break or be blocked one day. Nothing else in the twin needs changing when it is.

## What was probed (30 November 2026)

The web page `www.flightradar24.com` answers a headless browser with a Cloudflare bot check
("Just a moment...", HTTP 403). That check was not worked around. The two data hosts below
answered a plain request carrying only a `User-Agent` header, so the conventions here come from
those responses and from how the web map is widely known to call them.

### Bounds feed (positions)

```
GET https://data-cloud.flightradar24.com/zones/fcgi/feed.js
    ?bounds=36.20,33.50,31.50,35.50        north, south, west, east
    &faa=1&satellite=1&mlat=1&flarm=1&adsb=1&gnd=1&air=1&vehicles=0&estimated=1
    &maxage=14400&gliders=1&stats=0
```

- Headers sent: `User-Agent` (the settings' `user_agent`) and `Accept: application/json`.
  Nothing else is needed: no cookie, referer, origin or key.
- Response: `200 application/json`, `Cache-Control: no-store`, served through Cloudflare,
  `Access-Control-Allow-Origin: https://www.flightradar24.com` (so a browser page of ours
  could not read it directly; the server does).
- About 1.7 KB for 11 flights over the island on a Monday evening.

Shape: an object with `full_count` (flights worldwide), `version` (4), optionally `stats`, and
one key per flight (Flightradar24's flight id, hex) whose value is an array:

| Index | Field | Example |
| --- | --- | --- |
| 0 | ICAO 24-bit address (hex), may be empty | `4C80A6` |
| 1, 2 | latitude, longitude | `34.711`, `34.635` |
| 3 | track, degrees | `318` |
| 4 | altitude, feet (barometric) | `23525` |
| 5 | ground speed, knots | `389` |
| 6 | squawk, often empty | `""` |
| 7 | receiver or source | `T-MLAT1` |
| 8 | ICAO type code | `BCS3` |
| 9 | registration | `5B-DEF` |
| 10 | position time, epoch seconds | `1796066443` |
| 11, 12 | origin and destination, IATA | `BEY`, `LCA` |
| 13 | flight number | `CY121` |
| 14 | on the ground, 0 or 1 | `0` |
| 15 | vertical rate, feet per minute | `1216` |
| 16 | callsign | `CYP121` |
| 17 | glider flag | `0` |
| 18 | airline, ICAO | `CYP` |

Fixture: `tests/fixtures/sky/fr24_bounds_cyprus.json`.

### Airports feed (every flight to or from Larnaca and Paphos, anywhere)

```
GET https://data-cloud.flightradar24.com/zones/fcgi/feed.js?airport=LCA,PFO&<the same flags>
```

Same shape as the bounds feed: every flight whose origin or destination is one of the
airports, wherever it is in the world (17 on the evening of 30 November, from Barcelona,
Budapest, Krakow, London, Dubai and so on). Read at most every 30 s, next to the bounds feed, and
merged into one list without doubles; flights outside the box carry `far: true`.
`CHATBOT_FLIGHTRADAR24_AIRPORTS` changes the airports (empty: the box only).

### One flight anywhere (Ctrl K "Find flight ... anywhere")

`feed.js?callsign=WZZ5668&<flags>` or `feed.js?flight=W64666&<flags>`. The feed matches the
**start** of the code (`callsign=BAW1` brings BAW135), so the twin keeps exact matches only. Asked
only when someone chooses the command (callsign first for three letters and digits, else flight
number, then the other), at most one every 2 s, a hit kept 12 s and a miss 60 s. While that
flight's card is open, `/api/sky/aircraft?follow=<code>` adds it to the layer through the same
cache.

Fixture: `tests/fixtures/sky/fr24_airports_lca_pfo.json`.

### Flight details (route, airline, aircraft, trail)

```
GET https://data-live.flightradar24.com/clickhandler/?version=1.5&flight=<flight id>
```

- Same headers. `200 application/json`, `Cache-Control: max-age=16`, about 27 KB with the
  trail.
- Read: `identification` (`id`, `number.default`, `callsign`), `aircraft` (`model.code`,
  `model.text`, `registration`, `hex`, and the first of `images.medium`: `src`, `link`,
  `copyright`, `source`), `airline` (`name`, `code.iata`, `code.icao`), `airport.origin` and
  `airport.destination` (`name`, `code.iata`, `code.icao`, `position.latitude`,
  `position.longitude`, `position.region.city`, `position.country.name` and `code`,
  `timezone.name`, `timezone.abbr`, `timezone.offset`), `status` (`live`, `text`,
  `generic.status.text`), `time` (`scheduled`, `real`, `estimated`, `other.eta`),
  `flightHistory.aircraft` (the airframe's last few flights: `identification`, `airport`,
  `time.real.departure`) and `trail`: a list of `{lat, lng, alt, spd, ts, hd}`, **newest
  first**.
- Not read: `ems`, `availability` (it lists what Flightradar24 locks for free users, such as
  `AGE` and `MSN`), `promote`, `level`, `s`, `aircraft.countryId` (a number with no published
  table; the country of registration comes from the registration's prefix instead).
- The photo is a Jetphotos photograph with its photographer's copyright. The card shows it with
  the photographer's name and a link to its Jetphotos page, as Flightradar24 does, and loads it
  from Jetphotos' own address without a referrer.

Fixture: `tests/fixtures/sky/fr24_details_cyp121.json` (one photo of each size kept).

## How gently it is read

`chatbot/sky/flightradar.py`, one `FlightRadar` on the `SkyService`:

- **One bounds request for the whole box, at most every 12 s**, and one airports request at most every 30 s, whatever the number of open
  pages, tools and inspectors: the tracker's snapshot is shared, and the client itself refuses
  a second request inside 12 s.
- **Details only when someone opens a flight** (the inspector, or `get_sky` with a near asks
  for the one nearest flight), kept 5 minutes per flight in memory and on disk
  (`data/chatbot_cache/flightradar/details-<id>.json`, pruned after 6 hours), and at most one
  details request every 2 s.
- **Backoff**: after an error it pauses 30 s, doubling to at most 15 minutes; after a 403 or
  429 it pauses at least 10 minutes. While paused it is not asked at all, details included.
- **Shape checks**: a reply without `full_count` or `version`, or with more than half its rows
  unreadable (an HTML challenge, a new format), counts as an error and adsb.lol answers.
- The last bounds reply is kept at `data/chatbot_cache/flightradar/bounds.json`, so a restart
  inside the 12 s does not ask again.

## The fallback

`chatbot/sky/aircraft.py`'s `AircraftTracker` asks Flightradar24 first; on any failure it
reads adsb.lol (`/v2/lat/34.85/lon/33.50/dist/130`, filtered to the same box, at most every
30 s). Both feeds are parsed into one shape: the fields the layer always had plus
`flight_number`, `origin`, `destination`, `airline`, `fr24_id`, `feed`, `family` (narrow, wide,
regional, bizjet, heli, light, from the type code) and `trail` (the last 5 minutes, kept by
the server, so a new page has trails at once). adsb.lol has no routes; the card and the tool
say so rather than guess.

## Memory and replay

Every live answer is written to `aircraft_positions` (one row per plane per 10 s at most, 24
hours kept). The table gained `flight_number`, `origin`, `destination`, `airline`, `fr24_id`
and `feed`; an older memory gains them on its first write, and replays of rows written before
read them as empty. `?at=` replays the planes and their last 5 minutes of trail.

## The page

- `lib/sky/altitude.ts`: the altitude scale (green at the ground through teal, sky, indigo and
  violet to pink above 40,000 ft), the same stops as `ALT_STOPS` in `chatbot/sky/entities.py`.
  It avoids sodium (the selected plane) and signal red (alarms). Planes on the ground are muted.
- `lib/sky/icons.ts`: one silhouette per type family, drawn on a canvas with a night outline,
  in 12 altitude steps plus ground and selected.
- `lib/sky/map.ts`: dots when zoomed out, icons rotated by track, short trails coloured by
  altitude, callsign labels from mid zoom and altitude and speed when zoomed in, a glide
  between polls (not under reduced motion or a past moment of the clock), and for the open
  flight its whole trail and a dashed line on to the destination.
- `components/sky/flight-card.tsx`: the flight card, laid out like a flight tracker's panel: the
  photo and its credit, callsign with flight number and type badges, the airline, the route with
  each airport's city and time zone, scheduled, actual and estimated times in each airport's own
  time, a progress bar (km flown and to go, time since takeoff and to landing), the altitude,
  then sections for the aircraft (type, registration, country of registration), its recent
  flights, altitude and speed (vertical speed, track, ground speed, squawk, and
  `flight-profile.tsx`: two small graphs on one time axis with a crosshair for the pointer and
  the arrow keys) and the data source (ADS-B, MLAT, satellite or estimated, and the feed).
  Live numbers come from the layer's latest poll; the rest was read when the flight was opened.
