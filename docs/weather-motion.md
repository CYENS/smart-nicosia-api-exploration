# Motion over the forecast: streamlines, wave ticks and barbs

The Weather workspace's colour field says how much; these overlays say which way and how fast.
Wave 2 of the weather stack ([weather-forecast-maps.md](weather-forecast-maps.md)); they plug into
the workspace through `registerForecastOverlay` ([weather-workspace.md](weather-workspace.md),
"Overlays for wave 2") and live in `chatbot/web/src/lib/forecast/motion/` and
`chatbot/web/src/lib/forecast/gl/particles.ts`. The research behind them is
[weather-research/rendering-and-fit.md](weather-research/rendering-and-fit.md), section 2.3.

![Streamlines over the wind at night](screenshots/weather-motion/streamlines-night.png)

## Using it

The switches are in the Weather panel under "Over the wind" (or the layer on show), shadcn
switches reached with Tab and turned with Space. What they are set to is remembered per layer on
this device and travels in the page's link (`wx-wind.10m~ecmwf_ifs+barbs`, `-streamlines`).

| Overlay (id) | Switch | Over | Starts |
| --- | --- | --- | --- |
| `streamlines` | Streamlines: "Thin lines moving with the wind" | Wind, temperature, rain, clouds, air, thunder | On over Wind |
| `wave_ticks` | Wave direction: "Short ticks drifting the way the waves travel" | Waves | On over Waves |
| `barbs` | Wind barbs: "In knots: a half barb is 5, a full barb 10, a pennant 50" | Every layer | Off |

- **Streamlines** are white lines on the Night map (dark ink on the Day map) leaving short fading
  trails, thin and quiet over the colour field. They follow the wind at 10 m, or at 100 m when
  that is the field on show; over gusts they follow the mean wind. Over a layer whose model has no
  wind (the air's CAMS models) they follow the default weather model, and the legend names it.
  They follow the clock as it plays, gliding between the model's frames, and fade out with the
  field from zoom 11 to 14.
- **Wave ticks** drift along the mean wave direction (or the swell's, or the wind waves', as the
  Waves option says), over the sea only, slower and sparser than the wind: their speed comes from
  the wave period (the deep water phase speed, 1.56 m/s for every second of period).
- **Barbs** are the standard notation: the staff points to where the wind comes from, a half barb
  is 5 knots, a full barb 10, a pennant 50, a bare staff 1 to 2 knots and calm (under 1 knot) a
  circle, feathers on the clockwise side as on every northern hemisphere chart. They sit on a
  lattice of whole fractions of a degree, about 60 px apart at any zoom, skipping cells the model
  doesn't cover.
- **The legend** gains a line for each: "Lines follow the wind at 10 m", "Barbs show the wind at
  10 m in knots", "Ticks drift the way the swell travels" (and ", from ECMWF 9 km" when the wind
  isn't the field's own model).
- **Reduced motion** (`prefers-reduced-motion: reduce`): nothing moves. The streamlines' switch
  becomes "Wind arrows" and draws still arrows on a lattice that thins with zoom, longer where it
  blows harder; with barbs on, the arrows give way to them. Wave ticks become still ticks. The
  switch follows the setting live.

![Barbs on the Day map](screenshots/weather-motion/barbs-day.png)

| Barbs up close (zoom 9, a northerly of 15 to 20 knots) | Reduced motion: still ticks |
| --- | --- |
| ![Barbs up close](screenshots/weather-motion/barbs-close.png) | ![Still wave ticks](screenshots/weather-motion/reduced-motion-wave-ticks.png) |

## How it is drawn

**Particles** (`gl/particles.ts`): one MapLibre custom layer per overlay in hand written WebGL2,
with no new page dependency, placed between the colour field and the coastline (the overlay
context's `beforeId`).

- *State*: for each particle its position, its position a frame before, its age, its life and
  the speed it last saw, 28 bytes in two buffers updated in turn by transform feedback (no float
  render target needed). Positions are in the forecast box's own Web Mercator square (0 to 1
  across the box), so they stay put on the map through pans and zooms, and float precision stays
  under a hundredth of a pixel at zoom 14 (in the world's square it would be about a pixel at
  zoom 11, and slow particles would step along the axes).
- *Advection*: u and v sampled bilinearly from the frames either side of the clock's moment (a
  texture array of the overlay context's frames, one layer a valid time), mixed as u and v. The
  frame index eases toward the clock's (a 140 ms time constant), so neither a clock step, nor the
  field's own glide, nor crossing into the next day's strip or a coarser step makes the flow
  jump. The step is in screen pixels so motion reads alike at every zoom: 4 + 6 px a second for
  every m/s, up to 190 (64 px a second at 10 m/s). East is +x of the box, north is -y.
- *Respawn*: past a life of 1.5 to 3.5 s, now and then at random (8 % a second), when it leaves
  the view or the box, or where the model has nothing, at a random point of the box's visible
  part. Particles are born only where they can be seen, so the density on screen is the same
  wherever the camera is. The first time, their ages are spread so they don't live and die
  together.
- *Trails*: each frame's segment (the previous position to the new one, one instanced line a
  particle) is drawn into a trail texture at CSS resolution, after the last frame's trails are
  faded (to a tenth in 0.8 s, less half an 8 bit step so the faintest reach nothing) and carried
  to where the map is now: a homography between the two frames' cameras on the map's plane, so a
  pan or a zoom moves the trails with the map instead of wiping them. Composited over the map at
  the field's zoom fade. Alpha rises with speed (0.34 in calm air to 0.74 at 14 m/s), so calm air
  stays quiet.
- *Wave ticks* use the same state and update, with the period's frames for the speed and the
  land mask (`/api/fields/static/cyprus_land.png`, 0.005 degree) keeping them over the sea. They
  are drawn straight into the map's frame as short antialiased quads, 8 by 1.3 CSS px, a little
  brighter at the head, no trails.
- *Pausing*: nothing runs (no frames are asked for) when the moment is outside the model's run,
  the frames aren't in yet, the zoom is 14 or more, or the tab is hidden; the layer asks for a
  frame again when frames arrive, the moment moves or the tab comes back.
- *GL state*: the update and the trails happen in `prerender`, the composite and the ticks in
  `render`; every binding the layer makes (vertex arrays, transform feedback, textures,
  framebuffers, rasterizer discard) is put back to none before it returns.

**Still symbols** (`motion/symbols.ts`, `glyphs.ts`, `sprites.ts`): a GeoJSON source and a symbol
layer per overlay, the images drawn on a canvas at twice the CSS size as they are first needed
(one per rounded speed: 5 knot steps for barbs, 2 m/s steps for arrows), in the base map's ink
over a halo of its ground, rotated on the map (`icon-rotation-alignment: map`). They never hide
the base map's labels. The lattice (`lattice.ts`) is snapped to whole fractions of a degree (0.5,
0.25, 0.1, 0.05...) with the step chosen by zoom, so points stay put while the map pans, and is
drawn again at most every 120 ms while the clock plays or the map moves. Values are read with the
overlay context's `sample` (bilinear in space, blended in time).

**How many** (`motion/count.ts`): one particle for every 90 CSS pixels of the box on screen,
never by the device pixel ratio: 14,400 at 1440 by 900, 3,383 at 375 by 812, between 1,500 and
24,000, at most 5,000 on a screen whose short side is under 600 px (and fewer than the minimum
when the box covers less than half the screen). Wave ticks get one for every 640 px (about a
seventh), at most 4,000. A governor watches the median frame time over 30 frames: over 20 ms
(under 50 frames a second) it cuts the count drawn by 30 %, and keeps cutting while that helps,
down to 400; a cut that doesn't help (a 30 Hz screen, a busy map) is undone and it stops; after
four windows under 17.5 ms it grows the count back by 20 %, short of a count that was too slow
in the last ten seconds. The count gives way before the frame rate.

**Barb composition** (`motion/glyphs.ts`): a speed in knots rounds to the nearest 5; pennants
are the fifties, full barbs the tens, a half barb the five left; feathers lean toward the staff's
end about 70 degrees off it; a lone half barb sits one step in from the end so it never reads as a
full one; more feathers make a longer staff.

## Frame rate, measured

On this machine's integrated GPU (AMD Radeon Graphics, reported by WebGL as "ANGLE (AMD, AMD
Radeon(TM) Graphics (0x0000164E) Direct3D11)"), on 4 December 2026, ECMWF 9 km wind at Sat 5 Dec
21:00, Night map, Vite dev build.

How: the `playwright` MCP's headless Chromium launches a second browser with `--use-angle=d3d11
--force_low_power_gpu` (without the first flag it falls back to SwiftShader), opens the
workspace at each size and pixel ratio, waits for the frames, then (1) records the intervals
between animation frames for 8 s while the map draws every frame (the field alone is kept drawing
with `triggerRepaint`, so the two are compared fairly), and (2) times one whole map frame 60
times: `map.redraw()` then a one pixel `gl.readPixels`, which waits for the GPU (`gl.finish()`
does not, in Chrome). The overlay's own figures come from `window.__forecastMotion.particles()`.

| View | Pixel ratio | Particles | Frames a second (median; 95th percentile interval) | One map frame, field only | With the motion |
| --- | --- | --- | --- | --- | --- |
| 1440 by 900, the island (zoom 7.4) | 1 | 6,989 | 60; 16.8 ms | | |
| 1440 by 900, zoom 9 (the box fills the screen) | 1 | 14,400 | 60; 16.8 ms | 4.5 ms | 5.2 ms |
| 1440 by 900, zoom 9 | 2 | 14,400 | 60; 66.7 ms (field only: 116.7 ms) | 13.0 ms | 14.7 ms |
| 375 by 812, the island (zoom 5.6) | 1 | 631 | 60; 16.7 ms | | |
| 375 by 812, zoom 9 | 2 | 3,383 | 60; 16.8 ms | 3.6 ms | 3.5 ms |
| Waves and ticks, 1440 by 900, the island | 1 | 983 ticks | 60; 16.8 ms | | |
| Waves and ticks, 375 by 812, the island | 1 | 93 ticks | 60; 16.7 ms | | |

So 14,400 streamlines cost about 0.7 ms of a frame at a pixel ratio of 1 and 1.7 ms at 2, and the
governor never cut (its cap stayed at 24,000). The long 95th percentile at a pixel ratio of 2 is
the base map's own tiles and labels: it is there, longer, with the field alone.

## Checks done in a browser

- Wind shows moving streamlines that agree with the colour field (the field's own frame index
  and the flow's are the same, 31 at Sat 5 Dec 15:00 for ECMWF) and with the probe's direction,
  at ECMWF, ARPEGE, ICON-EU and GFS, over temperature with GFS and over the air with ECMWF named.
- Played across a UTC day and across ECMWF's change from hourly to 3 hourly steps: the flow's
  frame index rose by at most 0.065 of a frame a frame, never went back, never paused, and stayed
  within 0.21 of a frame of the field's own glide.
- Barbs against the probe (`/api/fields/point`): 15 knots from 27 degrees against 14.7 knots
  from 28 at 33.25 E 35.75 N; 15 from 4 against 16.5 from 5 at 33.5 E 36.0 N; 5 from 101 against
  3.2 from 102 at 32.75 E 35.25 N.
- With reduced motion emulated, the map's pixels are identical a second apart and only still
  symbols are on the map; switching it at run time swaps them both ways in place.
- Entering and leaving the workspace twenty times with streamlines and barbs on: every GL object
  of the motion (`window.__forecastMotion.gl()`), map layer, source and image goes back to none on
  leaving and to the same numbers on entering, and the JavaScript heap after a forced collection
  stays at 36 MB.
- At 375 px the page doesn't scroll sideways and the legend strip carries the motion's words.

## Known limits

- Web Mercator only: the particles use the map's matrix after the box's own placing, not
  MapLibre's `projectTile`, for float precision. The twin has no globe view today.
- Without WebGL2 (transform feedback) the overlays draw the still arrows and ticks, as under
  reduced motion; the switch still reads "Streamlines" there.
- The trails are drawn at CSS resolution, so on a pixel ratio of 2 a line is one CSS pixel wide
  and a little soft.
- The barbs and arrows read the map's own 8 bit grid (u and v in 0.31 m/s steps), so a speed
  right at a 5 knot boundary can round the other way from the probe's exact number.
- Under a strong pitch the particles are born over the view's bounding box, so they crowd a little
  toward the horizon. The workspace opens flat.
- Streamlines aren't offered over the waves (the ticks are) or the sea temperature.

## Files

| File | What |
| --- | --- |
| `lib/forecast/gl/particles.ts` | The particle layer: state, advection, trails, ticks, its GL objects |
| `lib/forecast/motion/index.ts` | The three overlays, registered with `registerForecastOverlay` |
| `lib/forecast/motion/count.ts` | The count by screen area, the governor, the fade by zoom (pure) |
| `lib/forecast/motion/lattice.ts` | The lattice and its thinning (pure) |
| `lib/forecast/motion/glyphs.ts` | Barb composition, arrows and ticks as geometry (pure) |
| `lib/forecast/motion/choose.ts` | What each follows, the switches' and the legend's words (pure) |
| `lib/forecast/motion/symbols.ts`, `sprites.ts` | The still symbols' layer and images |
| `tests/forecast-motion.test.ts` | The pure parts, with no clock: frame times are given |
