# Webcams around Cyprus

Live pictures from public webcams around the island, on the map, in the inspector, in a gallery
and in the chat. The twin never fetches, proxies, stores or records a webcam picture: it hands the
page the operator's own links (Windy's picture links, Windy's embed player, or the operator's
page) and shows each camera only the way its operator allows.

## What it gives

- **Layers, Environment, Webcams.** Off by default, remembered on the device. Its line says how
  many cameras there are and how they show ("16 around Cyprus: 12 play in Windy's player, 4 link
  to their operators", or with a key "16 around Cyprus, 14 live"). The markers are a picture frame
  in a rounded square (never a CCTV glyph): aqua with a live picture, an aqua outline where only
  the operator's player or page shows it, dimmed for an old picture, grey offline, sodium for the
  one open. At island zoom they gather into round counts; where a heading is known, a cone shows
  the view. Hover or focus shows a small preview; Enter or a click opens the inspector. The
  markers are buttons: Tab reaches them, arrows move between them, Home and End, Esc back to the
  map.
- **The inspector** (`webcam` kind): the picture large (Windy's player without a key, a link
  card for operators that offer no embedding), when it was taken (read out politely, refreshed
  before the link runs out), a stale state ("Last picture 3 days ago"), a note when the city clock
  is elsewhere than now ("This is the live picture, taken 4 minutes ago. The clock is at Tue 1 Dec
  14:00."), the last day in the operator's player in a dialog (loaded only when asked for, and
  offered first when the clock is within the last day), "Open on Windy", the courtesy line, the
  weather at the nearest Met station at the clock's moment, and the spot forecast one press away.
  Where it looks, its height (from the twin's terrain), what it shows, its operator and how its
  position is known are its attributes; the nearest station, the spot forecast and the cameras
  nearby its relations.
- **The gallery** (workspace, Alt 8, or "Open the gallery" in the Layers row, or Ctrl K): every
  camera nearest the middle of the map first. With a key, their pictures; without, names and how
  each is shown, and the player loads only in the inspector, never dozens at once.
- **Ctrl K** finds cameras ("webcam troodos") and has "Show the webcams" and "Open the webcam
  gallery". An open camera is in the URL like any other entity: `#/e/webcam-windy-1611067697`.
- **The chat**: `find_webcams` (by place anywhere on the island, near a point, or by what they
  show) puts the cameras on the map and a card under the answer with their pictures, or a Play
  that loads the operator's player in that tile. The model never sees a picture: it says where
  the cameras are and when each was taken, never what one shows.
- **Snow on Troodos** (the sibling pull request "Snow falling on Troodos when it is snowing"): when
  `GET /api/snow/at?lat=&lon=` answers, the inspector adds "Snow is falling here (measured)" or "No
  snow falling here now (forecast)". On a 404 the line stays hidden and the page stops asking.

## The API

- `GET /api/webcams`: every camera; `?near=<lat>,<lon>&km=<n>&limit=<n>` nearest first with
  `distance_km` (km 25 by default, at most 250); `?bbox=<west>,<south>,<east>,<north>`. With
  `credit`, `summary` and `provider`. The sibling feature relies on `id, name, lat, lon,
  elevation_m, heading_deg, show, image_url, taken_at, player_url, page_url, operator,
  distance_km` and `credit`: add fields, never rename these.
- `GET /api/webcams/{id}`: one camera, its picture link renewed when it is about to run out.
- `show` is how it may be shown: `image` (a picture, with `image_url`, `thumb_url`,
  `image_size`, `taken_at`, `expires_at`), `player` (`player_url`, an iframe) or `link`
  (`page_url` only). `status` is `live` (a picture in the last hour), `stale`, `offline` or
  `unknown` (a player or a link: the twin can't see how fresh it is).

## Providers and the key

`CHATBOT_WEBCAMS` picks one; when it is unset, `windy` if `WINDY_WEBCAMS_API_KEY` is set, else
`curated`.

| Provider | What runs |
| --- | --- |
| `windy` | Windy's Webcams API v3 with the key: the island's list (`countries=CY`, 50 a page) once a day, kept on disk in `data/chatbot_cache/webcams/windy_island.json` (positions, titles, players and links; never a picture or its link); the pictures (`webcamIds`, 50 a call) asked for on demand in one call shared by everyone looking, renewed when less than 5 minutes are left on their 10 minute links (the documented free tier), never more often than every 5 minutes; a failed read waits a minute. Names and places come from the inventory, positions, titles, page links and providers from Windy. The inventory's other operators join the list as links. |
| `curated` | No key: the committed inventory. Windy's cameras play in Windy's embed player (`https://webcams.windy.com/webcams/public/embed/player/<id>/day`, which Windy serves for embedding without a key); the others link out. |
| `fake` | The inventory with generated SVG pictures (`/api/webcams/fake/<id>.svg`) and a generated timelapse in place of the player; one camera stale, one offline, the link-only ones still links. Every test, browser check and screenshot uses it. |

**Getting a key.** Make an account at <https://api.windy.com/keys> and create a Webcams API key
(free tier). Add it to the server's `.env` as `WINDY_WEBCAMS_API_KEY=...` and restart (the older name `WINDY_WEBCAMS_KEY` is still
accepted; `WINDY_API_KEY`, the key of Windy's other APIs, is never used for webcams). It may take a
few minutes before a new key works everywhere. The key is read from the environment only, sent
only in the `x-windy-api-key` header, and never logged or shown. The data sources panel says
whether the twin has one (Webcams provided by windy.com). Each server reads its own environment:
production and the phone previews show live pictures only once the key is in their own `.env`
(`/home/tom/projects/smart-nicosia-api-exploration/.env` for production,
`/home/tom/nicosia-previews/preview.env` for the previews).

**What the live API answered** (6 December 2026, free key, three calls: the island's list, one
picture renewal, one camera). The documented request worked as built (`countries=CY`, `limit`
and `offset`, `include` as a comma list, `webcamIds`, the `x-windy-api-key` header; the
answer carries `x-ratelimit-limit: 300`). `total` was 12, one page. Each camera came with
`location.latitude`/`longitude`, `city` (`unknown` for the Troodos camera), titles with `›`,
`player` links `day`, `month`, `year` and `lifetime` exactly as the twin builds them (no
`live`), `urls.detail` on `https://windy.com/webcams/<id>` and `urls.provider`, the operator's
page. Pictures came in three sizes, `icon` 48 × 48, `thumbnail` 200 × 112 and `preview` 400 × 224,
as links `https://imgproxy.windy.com/_/<size>/plain/current/<id>/original.jpg?v=2` with **no
token**: the same link for every new picture of a camera, served with `cache-control:
max-age=150`. So the renewal mostly brings each picture's new taken time, and the page loads a
picture again whenever that time changes (a page left open never keeps an old picture under a new
time). The twin still treats links as lasting ten minutes, as the documentation says.

## Sources and terms (read 5 and 6 December 2026)

Every source was read once, by hand, through its public pages; no internal endpoint was called.

- **Windy.com** (Windyty, SE). API documentation <https://api.windy.com/webcams/docs> (its OpenAPI
  description is embedded in the page), the migration guide `/webcams/version-transfer` (the
  `images` object: a URL per size name, `icon` and the others the tier allows, and each size's
  width and height) and the terms `/webcams/terms`: do not stretch pictures, use only the API's
  links, link every picture to the camera's page or its timelapse player, and show the courtesy
  line "Webcams provided by windy.com, add a webcam". Without a key the API answers 403; the embed
  player answers 200 with no frame restrictions. The twin links every picture to the camera's page
  (in the gallery, an "On Windy" link under each picture), never stretches one, and shows the
  courtesy line wherever Windy's cameras are.
- **Which Windy cameras stand in Cyprus.** Without a key the island's list can't be read from the
  API, so it was read from meteoblue's public "webcams near" pages
  (`https://www.meteoblue.com/en/weather/webcams/<town>_cyprus_<id>`, for Troodos, Limassol,
  Paphos, Larnaca, Nicosia and Famagusta), which show Windy's cameras ("Webcams provided by
  windy.com") with each one's Windy id, title and distance from the town, and from Windy's own page
  for the Troodos camera (its provider link and its nearest cameras). Twelve cameras were found,
  all in the south; none within about 50 km of Nicosia, Kyrenia or Famagusta besides these. On 6
  December the API's own list of the island (`countries=CY`) gave the same twelve, so none was
  missed.
- **Positions.** First trilaterated from those distances to the six towns (least squares; under
  0.15 km of residual with three or more distances). On 6 December they were replaced by Windy's
  own positions from the API (`"how": "Windy's API"`, `within_km: 0.05`): the trilaterated ones
  were within 0.11 km of them; Limassol Marina, which had been moved by hand to the named place,
  was 0.66 km off (the trilaterated point, out on the marina's breakwater, was the true one).
  Headings come from the direction in each title ("Pera Pedi › North"); cameras whose title names
  none have no cone.
- **Operators.** Windy names each camera's provider page (`urls.provider`); the twin names the
  operator from it: Kitas Weather for ten of the twelve, News in Cyprus for Ayia Napa
  (<http://www.newsincyprus.com/cyprus-cams/>) and Vassos Nissi Plage for Nissi Beach
  (<https://vassosnissiplage.com/live-camera/>). The inventory records the same.
- **Kitas Weather** (<https://kitasweather.com/cyprus-weather-camera/>): nine cameras on its own
  pages; eight of them reach the twin through Windy; the North Face camera on Troodos is not on
  Windy and is a link out.
- **Cyprus Ski Federation and Club** (<https://www.cyprusski.com/north-face-camera>): one picture
  on its page, hosted elsewhere, with no offer to embed: a link out.
- **SkiCyprus.com** (<https://www.skicyprus.com/webcam/>, `/webcam-sunvalley/`): the Zeus slopes
  ("from the web cam mounted in the chalet at the base of the slopes") and Sun Valley, on its own
  pages: links out. The four ski cameras' positions are the ski areas, to about 0.5 km.

## Adding a camera

Add an entry to `data/webcams_cyprus.json`:

```json
{
  "id": "webcam-<operator>-<slug>", "windy_id": null,
  "name": "Short plain name", "title": "The operator's title", "place": "Village or town",
  "lat": 34.9, "lon": 32.9, "heading_deg": null, "shows": "mountain",
  "operator": "Who runs it", "operator_url": "https://...",
  "source": "<a chatbot/sources.py id>", "page_url": "https://...", "show": "link",
  "position": {"how": "the operator's page", "within_km": 0.2},
  "terms": "How the operator lets it be shown, in a sentence."
}
```

- A Windy camera gets `"id": "webcam-windy-<id>"`, `"windy_id": <id>`, `"source": "windy"` and
  `"show": "player"`; the player and page links are made from the id.
- Any other operator is `"show": "link"` unless it offers embedding in writing; then add its
  source to `chatbot/sources.py` and to `SOURCE_OF` in `chatbot/webcams/kind.py`.
- `shows` is one of `mountain`, `coast`, `town`, `ski_slope`. Never put a picture in the file.
- `uv run pytest tests/test_webcams.py` checks every entry (a position on the island, an
  operator, an https page, a show mode it may use, a terms note).

## How it is built

- `chatbot/webcams/`: `model.py` (the one shape, titles to headings, statuses, `public()`),
  `inventory.py` (the committed list and its checks), `windy.py` (the API client: the key in the
  header only, sizes picked by width), `fake.py` (generated pictures and timelapse),
  `service.py` (`Webcams`: providers, the daily list, the shared picture renewal, heights from the
  terrain in the background), `kind.py` (the `webcam` entity kind and its search).
- `chatbot/routes/webcams.py`, `chatbot/tools/webcams.py` (`find_webcams`, the last domain), the
  prompt's "Webcams around Cyprus" section, `windy_webcams`, `kitas_weather`, `cyprus_ski_club`,
  `skicyprus` and `webcam_inventory` in `chatbot/sources.py` with a freshness probe.
- The page: `lib/webcams/` (`logic.ts` pure rules, `store.ts`, `map.ts` the markers, cones and
  the answer layer's renderer, `workspace.ts`) and `components/webcams/` (the Layers row, the
  inspector's sections, the gallery, the card under an answer), plugged in through
  `lib/registries/`.
- Tests: `tests/test_webcams.py` (offline, on `tests/fixtures/windy_webcams_cy.json`, captured
  from the live API on 6 December 2026 and trimmed to four cameras: the renewal against a fake clock, an hour of a
  page asking every 4 minutes never handed an expired link, the disk cache, the key kept out of
  errors, the routes, the kind, the tool) and `chatbot/web/tests/webcams.test.ts`.

## Limits

- Without a key the twin can't say how fresh a Windy camera's picture is: its player shows it.
- The island list without a key is Windy's list of 6 December 2026; cameras Windy adds later
  appear only with a key (or a new inventory entry).
- The ski cameras are placed at their ski areas, to about half a kilometre; headings are known
  only where the title names one.
- With a key, a camera's picture is only as fresh as its operator sends it: at night some post
  every ten minutes, some every twenty or more, and two had sent nothing for hours on 6 December.
- The free tier gives small pictures (Windy's sizes up to about 400 pixels wide); the twin never
  enlarges them.
- On a server without the snow route the browser logs its one 404 in the console; the line stays
  hidden.
