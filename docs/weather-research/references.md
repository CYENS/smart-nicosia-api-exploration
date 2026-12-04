# Weather visualisation references: what to take from windy.com, Ventusky, earth.nullschool and windy.app

Part of the research behind [the weather design brief](../weather-forecast-maps.md). windy.com,
ventusky.com and earth.nullschool.net were studied on 2026-12-04 in a headless browser, centred on
Cyprus, at 1440 by 900 and at 375 by 812. windy.app refused automated browsing, so what is said of
it rests on the owner's screenshots of a spot page (the forecast table, the wind map with its
timeline ribbon, and the "closest meteostation" chart) and on its public store listing.

This file is the synthesis: what the four share, which does each element best, what the twin
should adopt, adapt and avoid, the layers Cyprus readers need, colour ramp conventions, and the
anatomy of our own spot table and station chart. The site by site notes, the screenshots and the
ramps read from each site's legend are private reference and are not kept in the repository.
Section numbers are those of the full report.

---

## 2. What all four share, where they differ, who does it best

### 2.1 Conventions an enthusiast expects

1. **The map is the screen.** Everything else floats: search top left, layers on one side, legend
   in a corner, time along the bottom.
2. **One time for everything** with a play button, step arrows, day labels and an hour scale, and
   the keyboard arrows stepping it (windy.com, ventusky).
3. **Colour field plus motion**: colour for magnitude, particles for direction and flow. Particles
   are white (or near white) over every field.
4. **Click anywhere for the numbers at that point**, then a way into the full forecast.
5. **A point forecast as a time-by-variable table** with day headers, 3-hour columns, wind and gust
   cells coloured by strength, direction arrows pointing downwind, rain numbers only when wet,
   night shading.
6. **Model choice is first class**, named with its grid spacing ("ECMWF 9 km", "GFS 22 km",
   "GFS27"), and a way to compare models side by side.
7. **Units per quantity**, switchable without reloading; kt and Beaufort for wind are expected.
8. **Height levels** for wind and temperature (surface, 100 m, 850 hPa and so on).
9. **Isobars as an overlay on any layer**, labelled in pills.
10. **The state is in the URL**: layer, time, place, zoom, model, units.
11. **Measured beside forecast**: nearest station value in the picker or panel (windy.com bubble,
    ventusky "Weather report from station Akrotiri, 7 km, 11:20", windy.app's station chart).

### 2.2 Where they differ

| Element | windy.com | ventusky | nullschool | windy.app |
| --- | --- | --- | --- | --- |
| Base map | grey hillshade, roads, city temps | grey hillshade, bilingual names, district lines | none (outline only) | standard map (from screenshot) |
| Field opacity | muted, low saturation | strong, transparent at the low end | full, opaque | (unknown) |
| Particles | sparse short comets | dense long silk streamlines, 7 presets plus custom | densest, thinnest, longest | streaks (owner liked them) |
| Legend | horizontal strip, click cycles unit | vertical stack of labelled boxes | unlabelled bar, hover for value | top centre scale |
| Values on map | city temps on labels | optional grid of numbers | none | none seen |
| Timeline | day cells, amber callout, premium crowns | hourly track for one day plus a date pill; on phone two tab rows | text buttons in the menu | day names, hour ticks, a wind ribbon per day |
| Point detail | dense bottom sheet, many tabs, compare models | white side panel, readable, less dense | probe card only | dedicated spot page |
| Sports rows | waves, swell, wave power, tides (paid) | sea tabs, tide | none | kite size, breeze, tides, buoy, moon |
| Archive | no (not on free) | to 1979 | yes (calendar) | (unknown) |
| Upsell | heavy: crowns, overlays, phone ad | light pill | app promo only | (unknown) |

### 2.3 Best of each element

| Element | Best | Why |
| --- | --- | --- |
| Layer chooser | ventusky | One readable list, sub option inline under the active layer, no hunting in a grid of thumbnails |
| Legend | ventusky | Discrete boxes each carrying its number; matches values on the map; works at any size |
| Particles | ventusky (default), nullschool (beauty) | Long, dense, fading streamlines read direction and curvature at a glance; ventusky's presets make them tunable |
| Timeline (desktop) | windy.com plus windy.app's ribbon | Whole forecast range visible, days named, amber callout, arrows step it; the wind ribbon inside the track tells you which day to look at |
| Timeline (phone) | ventusky | Two scrolling tab rows (days, hours) are thumb friendly and unambiguous |
| Point table | windy.com (density), windy.app (sport rows) | Ribbon cells, predictability per day, many tabs; windy.app adds kite size, breeze, tide curve, buoy |
| Multi-model | windy.com Compare forecasts | Stacked tables with update and reference time, hide and pin per model |
| Vertical structure | windy.com Airgram and meteogram | Clouds by height, freezing level, barbs per level |
| Measured vs forecast | windy.app (meteostation chart), ventusky (station line in panel) | Shows the model's error today, which is what an enthusiast trusts |
| Wave component view | windy.com wave rose on the picker | Swell and wind sea directions and periods in one glyph |
| Data provenance | nullschool | "Source" row names the producer for every overlay |
| Shareable state | nullschool, windy.app | Everything in the URL, including the probe |

---

## 3. Recommendations for the twin

The twin's frame: dark chrome (night `#0e1828`, console `#15233a`, ink `#e4ebf4` and `#8798b0`,
sodium `#ffae45` for live, now and selected, signal `#ff5a4e` for alarms), Sofia Sans and Sofia Sans
Condensed with tabular figures, the map as hero, one city clock at the bottom, answers as map
layers plus linked charts on the stage, shadcn on Base UI, 375 px, keyboard only, reduced motion.

### 3.1 Adopt

1. **Colour field plus white streamlines for wind and currents; short comet ticks for waves.** The
   shared grammar every enthusiast reads instantly. Speed in colour, direction in motion.
2. **ventusky's legend: a vertical stack of labelled boxes**, unit on top, values printed in
   condensed tabular figures, placed at the map's right edge inside the camera padding. On a phone
   collapse it to a horizontal strip above the clock (ventusky drops it on phones; do not).
3. **Transparent low end on every ramp** (ventusky). Calm wind, no rain, no dust, clear sky let the
   night base show; the eye goes only where something is happening. This suits the dark base.
4. **Layer list with the sub option inline under the active layer** (height, type, substance), as a
   shadcn list with roving focus (`src/lib/roving.ts`), in the Layers sheet.
5. **Model as a first-class control named with its resolution** ("ICON-EU 7 km", "ECMWF 9 km",
   "GFS 25 km", and the regional model the data piece settles on), plus **Compare models**: the
   same spot rows stacked per model, with update and reference time, hide and pin (windy.com).
6. **Click for a probe**, then open the spot in the inspector (`lib/inspector.ts`); the probe keeps
   its place in the URL (`lib/deeplink.ts`), as nullschool does.
7. **Measured beside forecast everywhere**: the probe shows the nearest station with distance and
   age ("Larnaca airport, 6 km, 10 minutes ago"); the spot view has the station chart (section 6).
8. **Isobars as a switchable overlay on any layer**, thin ink-muted lines with condensed value pills,
   2 hPa at island scale.
9. **Values on the grid as an option** (ventusky), auto-thinned: skip printing where neighbours are
   equal, so flat fields do not become wallpaper.
10. **Bilingual place names** (ventusky): Greek with Latin, and Turkish names in the north, using
    the twin's existing labels.
11. **Say the source and run on the layer** (nullschool's Source row): "ICON-EU 7 km, run 06 UTC,
    from 12:00 today" as a quiet line on the legend, with the full entry in the data sources panel
    (`chatbot/sources.py`, `TOOL_SOURCES`).
12. **Per-day forecast confidence** (windy.com's "predictability"): from model spread, shown as a
    small badge on the day header and as an option on the clock's day labels.
13. **Wave rose on the probe** (windy.com): wind sea, swell 1, swell 2 as arrows with height and
    period, inside a circle on the map.

### 3.2 Adapt

1. **The timeline becomes the city clock, not a second track.** Do not add a weather timeline. Give
   the clock what the references have: forecast hours ahead of now with day names, a 1 h / 3 h
   step, ArrowLeft and ArrowRight stepping it, play with speed, and the boundary between memory
   (measured, past) and forecast (future) drawn as a change of track texture. Add **windy.app's
   wind ribbon as a clock mark** (the registries already have "marks on the clock's track"): a thin
   strip under the track coloured by the forecast wind (or any chosen variable) at the selected
   spot, so a kiter sees the windy afternoons before scrubbing.
2. **Ribbon cells in the spot table** (windy.com's gradient between neighbours) but on console
   panels, with the text colour flipped automatically for contrast, and the value always printed.
3. **Particles tuned for a dark base**: ventusky density, but white at 55 to 70 % alpha, 1 px,
   trail length tied to speed, capped count on phones and on the integrated GPU. Two or three
   presets in settings (calm, normal, vivid) instead of seven sliders.
4. **Predictability** from our own multi-model spread rather than a black box percentage, worded
   plainly ("Models agree", "Models differ by 4 m/s").
5. **Airgram and meteogram** as stage charts, in console colours, with the clock's now and selected
   time as rules. Use them for paragliders and Troodos questions.
6. **Hillshade under the field**: windy and ventusky both let relief read through. Use the twin's
   existing terrain, very low contrast in night tones, with the field at 70 to 85 % opacity.
7. **Amber**: both nullschool and windy.com mark the selected option in amber, which is exactly the
   twin's sodium. Keep sodium for selected and now in chrome. But data ramps must not use pure
   sodium `#ffae45` or signal `#ff5a4e` for ordinary values (see 5.1), or a 25 kt wind cell will
   look selected and a 35 °C cell will look like an alarm.
8. **Phone timeline**: on 375 px the clock keeps its single track (the twin's convention) but gains
   ventusky's idea as a day chip row above it that scrolls sideways.

### 3.3 Avoid

1. **Upsell inside the instrument**: windy.com's crowns on days, the premium overlay in the middle of
   the meteogram, and the advert covering the phone map. Nothing in the twin should interrupt a
   reading.
2. **Consent that cannot be refused without signing in** (windy.com). The twin needs no tracking.
3. **Unfocusable layer lists, timelines and play buttons** (all three sites). Every control in the
   twin is a shadcn component with keyboard support.
4. **Ignoring reduced motion** (all three). Under `prefers-reduced-motion: reduce` the twin shows
   static streamlines (or arrows on a grid) and does not autoplay.
5. **A legend that switches units only by clicking it** (windy.com): hidden affordance. Units go in
   settings and a visible unit menu on the legend.
6. **One rainbow for every quantity** and non-monotonic ramps (nullschool's temperature and MSLP).
   They are unreadable for colour blind readers and in greyscale.
7. **A pressure colour field at island scale** (ventusky's uniform brown): use isobars instead.
8. **Coarse global grids and coastlines at beach scale** (nullschool's WAVEWATCH gaps and cartoon
   coast). Use the high-resolution regional models and the twin's real coastline; when the model
   grid is coarse, say so on the legend.
9. **White panels on a dark map** (windy.com detail, ventusky panel). The twin's panels are console.
10. **Picker labels that cover place names** (windy.com): offset the readout away from labels.
11. **Focus landing on hidden controls** (ventusky's invisible date selects).
12. **Defaulting to imperial and 12 h from the browser locale** (ventusky): Cyprus defaults are °C,
    m/s or kt, hPa, mm, 24 h, Europe/Nicosia time.

### 3.4 How the chatbot should choose a visual (for the prompt and the tools)

| Question shape | Visual |
| --- | --- |
| "Will it be windy at Lady's Mile tomorrow afternoon?" | Spot table (wind, gusts, direction rows) on the stage, map wind field and streamlines at the clock time, clock ribbon for the spot |
| "Is it kiteable this weekend?" | Spot table with kite rows and the confidence badge per day; compare models if they disagree |
| "Is the forecast right today?" | Station chart (measured against forecast) for the nearest station |
| "When does the dust arrive and how bad?" | Dust or PM10 field animated over the next 72 h on the clock, plus a PM10 chart at Nicosia and Larnaca with the limit line |
| "Will it snow on Troodos?" | Precipitation type and freezing level layers, Olympos meteogram (temperature, precipitation, snow) |
| "Best night for stars this week?" | Cloud layers (low, middle, high) grid by night with moon phase and moonrise, plus total cloud field at the chosen night |
| "Storms coming?" | CAPE field with lightning and radar, warnings, and a timeline of rain rate at the asked place |
| "How big are the waves at Paphos?" | Wave height field with wave ticks, wave rose at the spot, sea rows of the spot table |
| "Where is it coolest at 3 pm?" | Temperature field with values on the grid |
| "Flying a drone at Akamas now?" | Probe readout: wind 10 m and 100 m, gusts, visibility, plus a short 6 h strip |

---

## 4. Proposed layers for Cyprus enthusiasts

Who: sailors, kiters and windsurfers (south coast: Lady's Mile, Mazotos, Kiti, Paphos), hikers and
skiers (Troodos, Olympos 1952 m), paragliders, farmers, photographers and stargazers, people
sensitive to Saharan dust, storm watchers, drone pilots.

### 4.1 Must have

| Layer | Who | Encoding that reads best |
| --- | --- | --- |
| Wind 10 m (speed and direction) | sailors, kiters, drone pilots, everyone | Colour field with transparent calm, white streamlines; arrows on a grid when static or under reduced motion; values on the grid optional |
| Gusts | kiters, drone pilots, hikers on ridges | Colour field, same ramp as wind so they compare; no particles; optional hatch where gust exceeds 1.5 times the mean |
| Temperature 2 m | everyone, farmers (frost), Troodos | Colour field plus values on the grid; the 0 °C isotherm as a labelled line in winter; 40 °C line in summer |
| Precipitation rate and type (1 h or 3 h) | everyone, storm watchers, skiers | Colour field, transparent when dry; type as texture or hue family (rain blue to violet, snow white to cyan, mixed lilac) |
| Precipitation accumulated over the clock's range | farmers, hikers | Colour field, steps at 1, 5, 10, 25, 50, 100 mm; values at stations |
| Radar and lightning (observed) | storm watchers | Radar field with transparent low end; lightning as short-lived points that fade over 15 minutes (static dots under reduced motion) |
| Cloud cover: total, low, middle, high | photographers, stargazers, paragliders | White with alpha rising with cover over the dark base (ventusky's idea, inverted for night); a switch to show the three levels as three textures |
| Pressure and fronts | storm watchers, sailors | Isobars every 2 hPa with value pills, H and L markers, fronts as lines; never a colour field at island scale |
| Significant wave height and direction | sailors, kiters, surfers | Colour field over the sea with short white ticks moving along the mean direction; wave rose at the probe |
| Swell (height, period, direction) and wind waves | surfers, sailors | Swell height field with period as a second readout; arrows for direction at the probe |
| Sea surface temperature | swimmers, divers, kiters (wetsuit choice) | Colour field, a narrow ramp for 14 to 30 °C, values on the grid |
| Dust and PM10 / PM2.5 (Saharan dust) | sensitive people, everyone in a dust event | Colour field, transparent at clean; ochre to wine family; station values as dots; a limit line on the linked chart |
| Thunderstorm potential: CAPE (and lifted index) | storm watchers, paragliders | Colour field, transparent below 250 J/kg; combine with lightning |
| UV index | everyone in summer, hikers | WHO categories as five discrete bands with their standard colours, values at towns |

### 4.2 Nice to have

| Layer | Who | Encoding |
| --- | --- | --- |
| Wind at 100 m, 850 hPa, 700 hPa | paragliders, drone pilots, glider pilots | Same as wind, with a height switch; barbs at high zoom |
| Thermals, cloud base, boundary layer height | paragliders | Colour field for thermal strength; cloud base as stepped bands with values |
| Visibility and fog | drone pilots, photographers, drivers (Mesaoria winter fog) | Grey veil whose opacity rises as visibility falls; transparent above 10 km |
| Freezing level and snow depth, new snow | skiers, hikers on Troodos | Freezing level as contour lines labelled in metres; snow depth field white to blue; values at Olympos |
| Humidity, dew point, wet-bulb and heat stress | farmers, outdoor workers, runners | Colour field with transparent comfortable range; wet-bulb danger above 28 °C in signal colours only there |
| Currents | sailors, swimmers (rip risk), divers | Streamlines in a pale cyan over the sea |
| Tide | sailors (microtidal, a few tens of cm in Cyprus) | Curve in the spot table only; no map layer needed |
| Fire danger | farmers, hikers, everyone in summer | Six discrete classes (EFFIS), already in the twin's hazards |
| Soil moisture, evapotranspiration, frost risk | farmers | Colour field per district; frost nights as a calendar strip |
| Solar irradiance and PV yield | PV owners | Colour field, values at towns |
| Night sky: cloud at night, moon, transparency | stargazers | A night by night grid (rows: low, middle, high cloud, moon illumination, darkness hours) rather than a map |
| Golden hour and sunset colour chance | photographers | Spot rows (sun times, high cloud with clear low horizon) rather than a map |
| Model disagreement | everyone who reads models | Colour field of spread (for example wind in m/s across models), grey to violet, transparent where models agree |
| Wind power density | windsurf racers, energy people | Colour field, as nullschool's WPD |

---

## 5. Colour ramp conventions

### 5.1 Ground rules for the twin's dark base

- **Low end transparent** for everything that is mostly absent (rain, dust, CAPE, waves, snow,
  radar, cloud, fog). The night base `#0e1828` then reads as "nothing here".
- **Monotonic lightness** within each ramp, so magnitude survives colour blindness, greyscale and
  glare. Hue may rotate (that is what enthusiasts expect) but lightness should rise or fall steadily.
- **Steps, not smooth gradients, for the legend and the table**; the field itself may interpolate.
  Discrete bands read as numbers.
- **Field opacity 70 to 85 %** over a very low contrast hillshade, so relief reads through.
- **Keep sodium `#ffae45` and signal `#ff5a4e` out of ordinary values.** Use a warm yellow or orange
  that is clearly not the sodium tone (shift hue or lightness by at least 10 %), and reserve
  signal red for real danger thresholds (gusts above 25 m/s, wet-bulb above 31 °C, PM10 far above
  the limit). Selected and now marks in charts and the table are sodium outlines and rules, not
  fills.
- **Always print the number** (legend boxes, values on grid, probe, table). Colour never carries a
  value alone.
- **Colour blind safety**: offer a "colour blind friendly ramps" setting that swaps to perceptually
  uniform ramps (viridis, cividis, Crameri's batlow, lajolla, oslo, vik). Rainbow-family ramps are
  kept as the default only where users expect them (wind, temperature, rain) and only if their
  lightness is monotonic.

### 5.2 By quantity

| Quantity | What the sites use | Reads well on dark | Colour blind safe | Recommendation |
| --- | --- | --- | --- | --- |
| Wind | windy: muted multi-hue cycling (blue, teal, green, olive, brown, plum, violet, back to blue) with non-monotonic lightness; ventusky: violet, blue, teal, green, yellow, orange, coral, crimson, wine with transparent calm; nullschool: full rainbow to magenta and white | ventusky's best (transparent calm, bright mid range) | None fully; ventusky's has rising then falling lightness, still distinguishable by order | Ventusky-like family, stops at 0, 2, 4, 6, 8, 10, 12, 14, 17, 20, 25, 30 m/s (Beaufort-aware), transparent below 1 m/s, lightness rising to about 14 m/s then hue moving to deep magenta for gales. Kiter thresholds (6 to 12 m/s) should fall in the most distinguishable greens and yellows. CVD option: batlow |
| Gusts | same ramp as wind on all sites | | | Same ramp as wind, always, so gust and mean compare in one glance |
| Temperature | windy: muted multi-hue with 0 °C as a hard blue to green break; ventusky: white, pink, purple, navy, blue, teal at 0, green, yellow, orange, coral, crimson, near black; nullschool: non-monotonic | ventusky | Not quite (green and yellow at 5 to 15 °C) | Diverging around a comfortable midpoint is wrong for Cyprus readers; use a sequential hue rotation from blue (below 0) through teal, green, yellow, orange, red, crimson (above 40), with a crisp step at 0 °C. Cyprus range -5 to 46 °C deserves most stops between 5 and 40. CVD option: vik (diverging at 0) or roma |
| Rain rate | windy: grey, blue, teal, green, olive, red, purple; ventusky: transparent, violet, blue, teal, green, lime, yellow, orange, coral, crimson, wine; radar conventions similar | ventusky | Partly | Transparent below 0.1 mm/h, blue to cyan for light, green and yellow for moderate, orange to red to magenta for heavy (above 20 mm/h). Hail and snow as their own hue families |
| Rain accumulation | windy: grey, blue, cyan, mint, lime, yellow, orange, red, dark red; ventusky: violet to wine | windy's | Partly | Sequential with transparent below 1 mm; stops 1, 5, 10, 25, 50, 100, 200 mm. CVD option: oslo or devon (blue sequential), which also reads as water |
| Cloud cover | windy: sand (clear) to grey to white (overcast); ventusky: translucent blue (clear) to opaque white (overcast) | ventusky's alpha idea | Yes (lightness only) | White with alpha rising from 0 % (clear, fully transparent) to 100 % (opaque `#e4ebf4`-like white); low, middle, high as three textures or three tints (cool, neutral, warm whites) |
| Pressure | windy: diverging blues to grey at 1013 to browns and wine; ventusky: rainbow; nullschool: non-monotonic | windy's diverging | Yes for windy's | Isobars first. If a field is wanted, windy-style diverging around 1013 hPa, muted |
| Waves and swell | windy: grey, cyan, blue, indigo, violet, magenta, brown, rose, grey; ventusky: transparent, violet, blue, sage, yellow, orange, coral, crimson, wine; nullschool: YlGnBu to YlOrRd | nullschool's sequential and ventusky's transparent low end | nullschool's yes | Sequential blues (calm) to teal, sand, orange, red for above 3 m (rare in Cyprus, so most stops between 0.25 and 3 m). Transparent below 0.25 m |
| Sea temperature | windy and ventusky reuse air temperature; nullschool: white, blue, green, yellow, orange, red, magenta | | | Its own narrow ramp 14 to 30 °C (thermal: deep blue to teal to warm sand to coral), 0.5 °C steps; values on the grid |
| PM2.5, PM10 | windy: steel blue, pale blue, grey, khaki, orange, rust, brown; ventusky: blue, pale blue, cream, yellow, orange, pink, wine; nullschool: ColorBrewer navy, teal, cream, orange, red | nullschool and ventusky | Mostly (blue to red through cream) | Transparent below "good"; use the European Air Quality Index bands for the steps (exact thresholds to be confirmed by the data research) so colours match official advice; deep wine at the top. Same ramp for PM10 with its own thresholds |
| Dust | windy: grey to brown; ventusky: transparent ochre to amber to crimson to wine; nullschool: cubehelix (black, purple, blue, green, sand, white) | ventusky's ochre family is the most intuitive (it looks like dust) | Yes (monotonic lightness) | Ochre and sand family, transparent when clean, darkening to umber and wine in a heavy event. Must not touch sodium: keep it browner (for example around `#c9a24a` to `#7a3b1e`) |
| UV index | windy: grey, green, yellow, orange, red, violet, white | | Conventional | WHO standard categories (low green, moderate yellow, high orange, very high red, extreme violet), discrete, labelled 0 to 11+ |
| CAPE and thunder | windy: grey to blue, green, olive, brown, red, purple; ventusky: transparent to violet ... wine; nullschool: RdBu diverging | ventusky's transparent low end | Partly | Transparent below 250 J/kg, then blue, teal, yellow, orange, red, magenta at 3000; lightning strikes in white with a short fade |
| Visibility | windy: aviation bands (magenta, red, blue, green); ventusky: near black, crimson, orange, yellow, green, teal, blue, transparent | | | A grey veil (fog-like) with opacity rising as visibility falls; aviation bands as an option for drone pilots (below 1.5 km, 5 km, 8 km) |
| Snow | windy: grey, blue, teal, green, olive, orange, red, magenta; ventusky: pale blue, blues, indigo, purple, magenta, lilac, white | | | Cyan to deep blue to violet for depth, white reserved for "fresh snow now"; transparent below 1 cm |

---

## 6. Anatomy for our own spot forecast and station chart

### 6.1 Spot forecast table

Where it lives: the inspector for a spot entity (a beach, a peak, a launch site, any probe point),
and a stage chart when the chatbot answers with it. Console `#15233a` surface, ink text, Sofia Sans
Condensed tabular figures for every number, sentence case labels.

**Frame**

- **Header bar** (sticky): spot name, distance to the nearest station, elevation of the spot and of
  the model cell ("Model ground 240 m, spot 1952 m": windy.com shows this and it matters on
  Troodos), then at the right: the **model picker** (shadcn Select: "ICON-EU 7 km", "ECMWF 9 km",
  "GFS 25 km", the regional model, and "Compare models"), and the **step switch** (shadcn
  ToggleGroup: 1 h, 3 h; 3 h default beyond 48 h, 1 h allowed for the first 48 h).
- **Left column** (sticky): row labels with unit ("Wind m/s"), 88 px on desktop, 64 px on phone with
  abbreviations ("Gust"), the unit tappable to change it.
- **Day header row** (sticky top): weekday and date ("Sat 5 Dec"), sunrise and sunset times in ink
  muted, the confidence badge ("Models agree" or "Models differ"). No colour for weekends.
- **Time row** (sticky top under the day row): hours in local time, 24 h, two digits.
- **Columns**: 40 px at 3 h (eight per day: 01, 04, 07, 10, 13, 16, 19, 22 or the model's own
  steps), 32 px at 1 h. Night columns on a darker tint (night `#0e1828`), so day and night read
  without icons.
- **Now**: a 2 px sodium vertical rule at the exact current minute, crossing all rows, with a small
  "Now" tab in the time row. **The clock's selected time**: a sodium outline around its column
  (sodium for both, distinguished by form: rule for now, outline for selected). Clicking or pressing
  Enter on a column sets the city clock to that time, and the map follows.

**Rows (top to bottom), grouped, each group collapsible**

| Group | Row | Encoding |
| --- | --- | --- |
| Wind | Direction | Arrow pointing downwind (the sports convention), 14 px, rotated; aria and tooltip say "From NW, 315°" |
| | Wind | Number in a cell filled from the wind ramp (ribbon gradient between neighbours), text colour chosen for contrast |
| | Gusts | Same ramp; slightly smaller type; a small mark when gusts exceed 1.5 times the mean |
| | Kite size | m² for the rider's weight (setting, default 75 kg); dash when under-powered or over-powered; only for spots tagged for kite or windsurf |
| | Sea breeze | A thin bar per column showing sea breeze likelihood (onshore component growing through the day over a warmer land); only on coastal spots |
| Air | Temperature | Number in a cell tinted from the temperature ramp at low saturation |
| | Feels like | Number, ink muted |
| | Water | Sea surface temperature, one value per day centred in the day (it changes slowly) |
| Sky | Sky | Icon (sun, moon phase at night, cloud, rain, thunder, snow, fog), 18 px, monochrome ink with one accent for precipitation |
| | Clouds | Three stacked 4 px bars per column for high, middle, low cloud, white with alpha by cover |
| | Rain | Blue bar from the bottom of the cell scaled to mm, and the number when 0.1 mm or more; blank when dry |
| | Rain chance | Optional, %, ink muted |
| | Fog and visibility | A grey band whose opacity rises with fog risk; blank when clear |
| Sea | Waves | Blue bar height proportional to wave height (scaled 0 to 3 m), a direction arrow above it |
| | Height, period | "1.2 m" and "6 s" in two lines |
| | Swell | Same as waves for the main swell, optional second swell |
| | Tide | A continuous curve across the columns with high and low water marked by dots and labelled "HW 14:32, 0.28 m" (Cyprus is microtidal, so draw it small) |
| | Buoy | A button at the row start that opens the nearest sea station or buoy readings |
| Astro | Sun and moon | Sunrise and sunset per day (also in the day header), moon phase icon and illumination per day, moonrise and moonset times |

**Behaviour**

- Desktop: the table scrolls sideways inside the inspector; days snap at their boundaries; the
  header bar, label column, day row and time row stay put.
- Phone (375 px): the inspector becomes a bottom sheet; the label column is 64 px, leaving 311 px
  for about seven 3 h columns (most of one day). Horizontal scroll with day snapping; groups other
  than Wind start collapsed; the step switch and model picker fold into one "Options" button in the
  header. Rows never shrink below 28 px so they stay tappable.
- Keyboard: the table is a WAI-ARIA grid. Tab enters it once; arrows move between cells; Home and End
  go to the first and last column; Page Up and Page Down move a day; Enter sets the clock to that
  column; Esc leaves the grid back to the header. Every cell has a text alternative ("Saturday
  13:00, wind 9 metres per second from the north west, gusts 13").
- Live: when the clock plays, the selected column outline moves without scrolling the user's view
  unless they ask ("Follow the clock" toggle).
- Reduced motion: no animated scroll or easing; jumps are instant.
- Loading: skeleton rows with the label column already filled. Empty: "No forecast for this point
  yet. Try a point at sea or on land nearby." Error: "The forecast could not be loaded from ICON-EU.
  Try another model or try again."
- Compare models: the Wind group repeats once per model, each block labelled with the model name,
  run time and resolution, with hide and pin per model (windy.com), and the spread as a small grey
  band under the mean.

### 6.2 "Measured against forecast" station chart

Where it lives: the spot inspector ("Nearest station" section) and the stage, for questions like
"Is the forecast right today?".

**Frame**

- Title: station name, operator, distance from the spot, elevation, last report age ("Larnaca
  airport, 6 km, 2 m, updated 10 minutes ago"). If the last report is older than an hour, say so in
  ink muted and draw nothing after it.
- X axis: the past 24 h on the left of now and the next 24 to 48 h on the right, hours in local
  time, day boundaries as faint rules with the weekday. The x range follows the city clock's range
  when one is set.
- **Now**: a 2 px sodium vertical rule with "Now" at the top. The clock's selected time, if
  different: a sodium dashed rule.

**Panels, sharing the x axis**

| Panel | Encoding |
| --- | --- |
| Direction strip (top, 20 px) | One small arrow per hour, pointing downwind, ink; measured arrows solid on the left of now, forecast arrows outlined on the right |
| Wind (main, about 60 % of the height) | Measured mean wind as a filled area under a line, the fill banded by the wind ramp (colour by value, transparent calm), gust peaks as thin vertical ticks or dots above the area. Forecast mean as a dashed line in ink, starting 24 h in the past so the error is visible, continuing into the future; forecast gusts as a fainter dotted line. Y axis in the chosen unit, thresholds (for example kiteable 6 and 12 m/s) as faint horizontal guides that the user can turn on |
| Temperature (bottom, about 25 %) | Measured as a solid ink line, forecast as dashed, same past-and-future split |

**Behaviour**

- A focusable chart: Tab focuses it; Left and Right move a cursor one hour; the readout above the
  chart (aria-live polite) says "13:00: measured 8 m/s, gusts 12, forecast 6. Temperature 18 °C,
  forecast 17".
- A one-line verdict under the title, computed from the last 6 h: "The forecast is running 2 m/s
  low today." Plain words, numbers from the tool.
- Missing data is a gap, never a line drawn across it; a station that stopped reporting shows
  "No reports since 09:40".
- Phone: the three panels stack at full width, 220 px high in total; the cursor follows a drag.
- Reduced motion: no line drawing animation.
- Linking: the chart's x axis is temporal, so it follows the time line; clicking a point sets the
  city clock there (house rule).

---

## 7. Delights and annoyances

### windy.com

- Delights: the sheer catalogue; the wave rose on the picker; compare forecasts across five models
  with update times; airgram and meteogram; predictability per day; the forecast temperature on
  every city label; arrow keys on the timeline; the hillshade under the field; the model switch
  always visible with resolutions.
- Annoyances: premium crowns on the timeline and locked tabs (1 h forecast, 15 days, tides,
  high-resolution meteogram); a phone advert covering the map on load; a consent dialog where
  refusing means signing in; the legend's hidden unit cycling; map and table colours that disagree;
  a white detail sheet that blinds on a dark map; most controls unreachable by keyboard; picker
  labels over town names; system font in tiny sizes.

### ventusky.com

- Delights: one clear layer list with the sub option inline; legend boxes with numbers; values on the
  grid; transparent low ends; isobars with pills; streamline presets including Off; bilingual names;
  the archive back to 1979; the click list of nearby named places with distances; the measured
  station line in the panel; the phone's two tab rows for days and hours.
- Annoyances: imperial and 12 h by default from the locale; no legend on the phone; values on the
  grid turn flat fields into noise; a pressure field that is one brown at island scale; native
  selects and a white settings sheet that look dated; layer buttons and play not focusable; focus
  landing on hidden date selects; a long scrolling white point panel.

### earth.nullschool.net

- Delights: the most beautiful motion of the four; calm, chrome-less screen; source named for every
  overlay; everything in the URL including the probe; projections; modes for particulates and
  ocean; the amber selected pills that feel like our own sodium.
- Annoyances: no base map, labels or relief; crude coastline and coarse grids at island scale; an
  unlabelled scale (hover only); the temperature and pressure ramps are unreadable rainbows; a menu
  of terse abbreviations (TPW, TCW, MI, WPD, BAA) with no explanations; text buttons with no arrow
  navigation.

### windy.app

- Delights (from the owner's screenshots): the spot table built for water sports (kite size, breeze,
  water temperature, waves as bars with arrows, tide curve with high and low water, buoy, moon); the
  wind ribbon inside the timeline; the meteostation chart with measured against forecast.
- Annoyances: blocks automated browsers outright (Cloudflare), so nothing could be verified; its
  table squeezes many rows into small type (risk for us at 375 px, hence collapsible groups).

