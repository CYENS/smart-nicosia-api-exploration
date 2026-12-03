# Geometry in chat answers

Use a tool that already draws the requested data when one exists. Use `plan_route` for a route
that follows roads or paths. Use the tools below for supplied or published coordinates, tracks,
boundaries, radius searches and orbital forecasts. Label a straight line between places as a
straight connection.

## Tool schemas

| Tool | Required input | Optional input |
| --- | --- | --- |
| `draw_geometry` | `geojson` (Feature or FeatureCollection), `title`, `source`, `precision` | `expected_area`, `playback` |
| `fetch_geodata` | Either a `url` (public HTTPS or a catalog reference) or a `query` | `format` (`geojson`, `kml`, `gpx`), `title`, `expected_area`, `precision` (defaults to “as published”), `timed` |
| `geodesic_buffer` | `radius_m` and exactly one of `place` or `center` (`[lon, lat]`) | `title` |
| `get_sky` | None | `what` (`iss`), `at` (past time for position and passes), `days` (1 to 7, default 4), `ground_track_minutes` (1 to 180 from now) |
| `show_on_map` | `layer_ref`, `style: "geometry"` | `title`, `fit`, `labels` |

Geometry results include `layer_ref`, `count`, `title`, `geometry_types`, `bbox`,
`recommended_style`, `source`, `precision`, `warnings` and `playback` when present. Imports
also return the detected `format` and up to four properties each from up to three features.
The complete validated layer stays in the conversation and is served from `/api/layers/{cid}/{ref}`.
Call `show_on_map` in a later tool batch after receiving the reference.

A `query` searches the packaged export catalog and returns catalog URLs with dates,
descriptions, and sources. Import the matching URL in a separate call. A catalog export
can also include a time series for `show_chart`. Entries are data files that use the same
import and playback as external GeoJSON. The example shadow exports contain totality
centrelines and limits, four-minute penumbra and umbra footprints derived from published
Besselian elements, and local obscuration curves. [NASA GSFC Besselian elements](https://eclipse.gsfc.nasa.gov/SEcat5/beselm.html)

Point, LineString, Polygon and their Multi variants may appear together. Positions use WGS84
`[longitude, latitude]` with optional altitude. Polygon rings repeat their first position at
the end. A bounding box is `[west, south, east, north]`. An east longitude smaller than west
indicates an antimeridian crossing.

Use a name or independent WGS84 bounds for `expected_area` when a layer should touch a place.
Nicosia and Cyprus have coarse built-in bounds. Other names use a box around a twin place
lookup. The check compares feature extents and detects a likely latitude and longitude swap.
When showing a verified eclipse path that misses Cyprus, identify it as such and provide its
publisher and precision.

The Layers sheet shows the title, feature count, source and precision. Use its Fit on map
and Remove controls, or ask the chat to clear the map. Hover or click a feature to read its
properties. With the map focused, Enter inspects a feature under the camera centre. Imports
discard style directives and entity identifiers. KML MultiGeometry placemarks become
individual features. GPX track segments remain separate and import as static geometry.

## Clock

Set `playback` on `draw_geometry` with `start`, `end` and optional `step_seconds`.
To import timed GeoJSON, put the same `playback` object at the top level of the export
and set `timed: true` in `fetch_geodata`. Catalog exports with timing enable it by default.
Timestamps require ISO 8601 seconds and a UTC offset such as `2026-11-28T12:00:00+02:00`.
Milliseconds are optional. Each timed GeoJSON feature has a `when` object as a sibling of
`geometry` and `properties`.

- `{"from": "...", "to": "..."}` shows the feature from the start through the instant before the end.
- `{"samples": [{"at": "...", "coordinates": [179, 35]}, ...]}` moves a Point through strictly
  increasing positions. The first and last samples are visible at their recorded instants.
  Positions interpolate between samples across the shorter longitude arc and disappear outside
  sample coverage.
- Features with no `when` stay visible at every clock time. Give a moving marker a separate
  static LineString if the full track should remain visible.

The most recently shown timed layer opens a finite range on the city clock. It can scrub past
now, stops at its exact end, and keeps its final sample on screen. Play can start it over.
Home and End on the slider go to the bounds of the active geometry range. The bounds and sample
instants are stored independently of the fixed-geometry history frames. The ISS forecast uses
minute samples from the cached CelesTrak orbital elements. Its position uncertainty increases
with element age. The tool refuses elements more than seven days from the forecast window.

## Limits

| Input | Limit |
| --- | --- |
| Inline input and converted GeoJSON | 2 MiB of UTF-8 JSON per layer |
| HTTPS import | 2 MiB transferred and 2 MiB decoded, 12 seconds including DNS and redirects, at most 3 redirects |
| Destination | Public HTTPS on port 443. DNS results and the connected peer are checked for each hop. |
| XML | 48 levels and 120,000 elements. Document types, entities and external references are disabled. |
| Geometry | 2,000 features and 50,000 vertices per layer, including playback samples |
| Display properties | 12 scalar properties per feature, keys up to 40 characters and strings up to 240 characters. Colors use `#RRGGBB`. |
| Metadata | Title up to 120 characters, source up to 500, precision up to 240 |
| Playback | 48 hours, 360 steps, 200 timed features, 4,000 sampled positions per layer |
| Buffer | WGS84 geodesic radius from 1 to 100,000 metres, sampled at 96 bearings |

Oversized layers need a smaller export. WFS, shapefiles and general-purpose computation are
follow-up work.

## Check with fixtures

Run `uv run pytest` at the repository root and `npm test`, `npm run typecheck`, `npm run lint`
and `npm run build` in `chatbot/web`. For browser QA, set `GEODATA_WEB_ROOT` to the production
build's absolute path and run `uv run python tests/geodata_browser_app.py`. Browse to
`http://127.0.0.1:8147/`. The fixture freezes the server and browser at 28 November 2026 10:00 UTC
and scripts the model's calls while exercising the real agent loop and layer endpoints.
Use `https://example.org/city-track.gpx`,
`https://example.org/mixed.kml` or `https://example.org/mixed.geojson` with the fixture app.
The eclipse fixture uses the [NASA GSFC northern limit table](https://eclipse.gsfc.nasa.gov/SEpath/SEpath2001/SE2027Aug02Tpath.html)
and [Nicosia local circumstances](https://www.timeanddate.com/eclipse/in/cyprus/nicosia?iso=20270802).
