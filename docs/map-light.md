# The map's light

The map is lit as Nicosia is: by the real sun and moon for the date and time the city clock shows,
leaned by the weather of that moment, and with no moment at which it switches from dark to light.
Dawn and dusk come over some minutes, in the colours of the ground, the water, the roads, the
buildings, the labels and the sky, and the street lights come on as the light falls.

![A winter day, clear, from 07:05 to 19:30](screenshots/map-light/day-winter.png)

![A summer day, clear, from 05:45 to 22:00](screenshots/map-light/day-summer.png)

## The model (`lib/map/light.ts`)

Pure functions, tested offline in `tests/map-light.test.ts`. From the sky of a moment
(`lib/map/sky.ts`: the sun's and the moon's height and bearing, the moon's phase, from SunCalc)
and the weather's amounts (`lib/weather/look.ts` `Conditions`):

- **lux**: the light on level ground. The sun's share follows the usual clear-sky figures by its
  height, through civil, nautical and astronomical twilight (3.4 lux at civil dusk, 0.008 at
  nautical, 0.0006 at the end of astronomical twilight, about 600 at sunset, 100,000 high in
  summer), on a smooth curve that never overshoots. The moon's share is 0.27 lux full and
  overhead, about a tenth of that at quarter, less low in the sky. Cloud, rain, fog and dust take
  their share off each.
- **exposure**: that light as the map shows it, from 0 (a moonless night) to 1 (the sun 5° up and
  more), on a log scale: a full moon is 0.1, civil dusk 0.2, sunset 0.78.
- **day**: how far the colours have gone from the night palette (the console's navy) to the day
  palette (Liberty as published). The ground stays dark until the labels have switched, then
  lightens, most of it in the twenty minutes after sunset.
- **ink**: the labels' switch (below).
- **tone**: the colour of the light: the low sun's gold, the blue hour, cloud's flat grey, a downpour's
  dimness, dust's warm haze, fog's lifted blacks, a clear moon's silver. All zero leaves a colour
  exactly as it is: a clear sky gives exactly what the sun and moon alone give.
- **lamps**: the street lights that are on, from the first at about 150 lux (the sun just set) to
  all by 8 lux (a few degrees down), as photocells switch them: over 15 to 25 minutes, earlier
  under heavy cloud.

The time of year shows by itself, because everything follows the sun's height: the high summer
noon (78° on 21 June) against the low winter one (31° on 21 December), the June dusk three and a
half hours after December's, the longer June twilight (107 minutes from sunset to astronomical
night against 91). The twilight times agree with timeanddate.com's published tables for Nicosia
at both solstices and both equinoxes, within 4 minutes (SunCalc's short formulas are a minute
or two late at the solstices and up to three and a half at the equinoxes, when sunset moves
fastest).

## The base map follows it (`lib/map/basemap.ts`)

There is one base map, loaded once: Liberty's layers (OpenFreeMap), with its own 3D buildings
taken out (the city's tiles stand in for them) and the street lights' wash put under the first
label. Each layer gets night colours by what it draws: the ground, residential land, parks, water,
each class of road and its casing, rail, boundaries, buildings, labels. Every colour of every layer
is then worked out from the light: night's and day's mixed in OKLab (so a dusk between navy and
cream is a slate blue, not a muddy grey) and leaned by the light's colour. Shops' icons and the
shaded relief fade out at night; road shields and one-way arrows dim.

Nothing is swapped and no layer is shown or hidden for the light: MapLibre would work every tile
again for that. The engine sets only the paint values that changed since the last step, compared
as the 8-bit colours MapLibre draws, with no paint transition (the light glides by itself). A step
of the light costs under half a millisecond of script on a laptop.

MapLibre 5.24 also offers `global-state` expressions to drive many layers from one value. They
were considered and not used: a paint expression that reads features (as the 3D city's height
ramp does) is worked again from its tiles whenever the state changes, and the light changes many
times a minute at dusk; plain values set where they changed are cheaper and as smooth.

### Labels across the evening and the morning

A label's letters and halo can't simply be mixed from night's (light on dark) to day's (dark on
light): halfway, both would be the same grey. So they go over where the ground itself is half way,
mid-grey, where a dark letter and a light letter read about equally: when the palette is about
half way (`day` 0.5), two to four minutes after sunset under a clear sky, earlier under cloud. "Dark
at" in the readouts stays civil dusk; it is not the moment the labels change.

- As the evening ground darkens towards the middle, day's letters deepen to near black; past it,
  night's letters, white at first, pale to their own colour as the ground goes on to night.
- The halo is the ground's own colour, leaned a little away from the letters (lighter under dark
  letters, darker under light ones): a soft edge, never a plate. By full day and full night it is
  the halo the style publishes.
- The crossing itself takes about two minutes of the evening: the letters pass through the
  ground's grey while their opacity dips to a quarter, so they fade out dark and back in light.

The tests measure every label's legibility (its letters against its halo, or the two together
against the ground) at every point of the day and the night outside those two minutes: 4.5:1 or
better for place and street names in clear, overcast, downpour, dusty and foggy weather (water
names, faint by design, 3:1), and a halo never more than 2.2:1 from the ground between full day
and full night. The dusk of 8 December every three minutes, tilted and flat, clear and overcast,
and over the island:

![The dusk of 8 December every 3 minutes, tilted, clear](screenshots/map-light/dusk3-tilted-clear.png)

![The same, overcast](screenshots/map-light/dusk3-tilted-overcast.png)

![The same, flat, clear](screenshots/map-light/dusk3-flat-clear.png)

### Everything else that had a night and a day

- **Colours features ask for** (`themedPaint`): a pair that swaps lightness (a stroke, a casing, a
  sign's ground and its number) switches with the labels; any other pair, and numbers, go with the
  palette; data layers keep their own colours, untinted. A pair of expressions that read the
  features is set again only in eighths of the way.
- **Colours features work out themselves** (the isobar pills and H and L marks, the wind's
  particles and symbols, the environment's ramps for air, noise, temperature and sun hours, the
  fabric's heat): `sideColour` and `onSide` in the engine move them over with the labels in
  twelfths. The isobar labels keep their image names and are drawn again in place, so no label is
  placed again.
- **The 3D city**: plain, one colour from night's slate to day's (stone when looking out from a
  spot), moved with the palette; coloured by height, the night and day ramps run opposite ways,
  so it goes over in quarters during the switch (each setting reworks the city's tiles).
- **The light on the buildings** turns steadily across the sky from the sun to the moon (or the
  night's own faint light from the south) over the five degrees below the horizon; its colour
  is never deeper than the ground's gold, nor from quite the horizon, so a low sun doesn't leave
  every roof dark. A full moon lights the night with a paler, brighter light (MapLibre's intensity
  is contrast between lit and shaded faces, not brightness).
- **The sky of a tilted view** passes through night, the end of nautical twilight, the blue hour
  with its pink horizon, sunset and the golden hour.
- **The street lights**: the city's lamps, any street light layer an answer draws, the wash along
  the streets and the city's lights seen from a spot all fade in with `lamps`. Wet roads fade with
  the day rather than show or hide.
- **The colour field and the satellite** in the Weather workspace: a touch lighter as the map goes
  to day; the infrared turns grey on the light map as it lightens.
- **The weather's own looks** (`lib/weather/look.ts`: the light's lean, the sky under cloud, rain,
  fog and dust, the veil, the clouds in a tilted view, rain's colour, lightning's glow) were made
  per part of the day; they are now blended along the sky's `tone`, a continuous version of the
  four parts.

### The satellite and the forecast models

The Satellite layer's pictures (Meteosat, visible and infrared) are drawn as measured, with their
own sun: Visible shows the day's colours, the line between day and night as it crosses the region
and the city lights at night. The map's light never tints them. The base map under them is lit for
the same clock moment (the Weather workspace's clock steps by the pictures), so the two agree to
within a picture's age, ten minutes (about twenty live): never a day map under a night picture, or
the reverse. Over the island the picture covers the base map inside its box; it thins from zoom 11
and is gone by 14, where the city's own light takes over. The infrared's grey by day (so its
white cloud still reads on the light ground) now follows the palette's share of day: full white at
night, 0.58 of its brightness by full day, smoothly through dusk, where it used to flip with the
base map. In the Weather workspace the map's own weather is held back (wave 3's decision: one
place's weather would contradict the island's forecast), so there the light is the sun's and the
moon's alone. The forecast models' fields, the Cyprus Met WRF among them, all lighten a touch by
day in the same way.

![Visible and infrared at night](screenshots/map-light/satellite.png)

## The weather's part

The weather of the clock's moment (measured now and in the past, forecast ahead) is eased in as it
was before (`lib/weather/map.ts`) and handed to the light through the engine's `weatherHooks.air`.
Overcast flattens and greys the light and takes the gold out of a sunset, and with less light dusk
comes earlier; heavy rain darkens it; dust warms and hazes it; fog lifts the blacks; a clear full
moon brightens the night and cloud takes that away.

![Clear, overcast and dusty at sunset](screenshots/map-light/weather-1630.png)

![A clear full moon, the same moon under cloud, and a moonless night](screenshots/map-light/moonlight.png)

## The clock

- **Live, past and future** moments all light the map the same way: the light is computed, never
  read, so the forecast's future moments are lit as they will be.
- **Between moments the light glides**: across a played step in the step's own time (650 ms at 1×,
  81 ms at 8×), 260 ms for a move of the clock by hand, a second and a half for the live minutes.
  A jump of more than six hours is a new scene, set at once.
- **Never faster than a second and a half**: a full swing of the palette between night and day
  never takes less, whatever the clock's speed. Played at 8× through dusk (a whole dusk in a
  quarter of a second of clock steps), the light trails the clock a little, moving at most a
  fifteen-hundredth of the way each millisecond, and catches up when the clock stops or the day
  or night it reaches holds still. At 1× a dusk takes about two seconds and is never held back.
- **Reduced motion**: the light still follows the time (it is state, not decoration), but a jump of
  the clock sets it at once, with no sweep (and no trailing: each played step is set as it comes).
- **Compare** shows one light, the clock's main moment's (one map can only have one), and each side
  its own street lights: the lamps light up if either moment's light has them on, and each side of
  the swipe shows its own moment's lamps.
- **Map light** in the Layers sheet and in Settings: Follow the sun (the default), or hold the map
  on Night or Day colours whatever the time. Held, the 3D light, the sky and the street lights
  still follow the sun.

## The whole island

The light is computed for Nicosia, not for the map's centre. The twin's clock and its readouts are
Nicosia's, and Nicosia sits in the middle of the island from west to east, so at the island's tips
the light is at most about five minutes early or late (the sun's height differs by about a degree
across the island). One light for the whole view is also what the eye expects of a map: a line
between day and night across Cyprus would be true but too narrow to see.

## Saying what the light is

- The now line, the topic cards and the environment's sun keep "Dark at" and "Light at": civil
  dusk and dawn, when the map has all but reached its night look.
- The Map light control says the light at the clock's moment: "Golden hour, the sun 3° up. Dark at
  17:06".
- The Outside card has **The day's light**: a strip of the clock's day at Nicosia with its moment
  marked, the astronomical, nautical and civil dawns and dusks, sunrise and sunset, and the golden
  hours.

![Dusk on a phone](screenshots/map-light/dusk-phone.png)

## Checking it

- `__twin.sky("2026-06-21T20:15")` in the browser's console sets the light's moment (Nicosia wall
  time, or an instant) until the clock next moves; `__twin.light()` says the light on show. With
  `__weather.preview({...})` any weather can be tried over it.
- Frame rate on the AMD integrated graphics (Chrome, ANGLE on Direct3D 11, 1440 by 900), the clock
  playing a December dusk at 8×: the tilted 3D city 56 fps against 54 at rest (median frame
  16.7 ms either way), the island with the wind field 60 against 60. A step of the light costs
  0.4 ms of script (median; 1.5 ms at most).

## Limits

- The mobility count badges and the street rules' sign icons are images drawn for each side; they
  change over in the middle of the labels' crossing.
- The legends in panels (the 3D city's height ramp, the environment's ramps) show the side the map
  is on, not a blend.
- For the two minutes of the crossing the labels fade to a quarter and pass through the ground's
  grey: they are faint, on purpose, rather than unreadable plates.
- A moment outside the clock's reach (more than 62 days back, `#/t/2026-06-21T19:00` today) is
  clamped to the edge of the reach, and the page's requests for it (`/api/overview`, `/api/lamps`)
  can answer 400 because the edge has moved on a little by the time they are sent. This was so
  before this change (the lamps were asked for whenever the sun was 6° down then, 2° up now).
- MapLibre lights the 3D buildings with one light and a fixed ambient: no shadows, and no skylight
  on roofs.
- City light under low cloud (the orange glow of an overcast city night) is not drawn.
