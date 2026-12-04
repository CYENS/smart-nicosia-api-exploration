/* How many particles the motion overlays draw, and how the frame rate keeps them in check. Pure,
   for Node's tests (tests/forecast-motion.test.ts); the GL side is lib/forecast/gl/particles.ts.

   - By screen area, never by the field's area or the device pixel ratio: about one particle for
     every 90 CSS pixels of the forecast's box on screen, so the density is the same at every zoom
     and on every screen. Between about 1,500 and 24,000 for the wind, fewer on a small screen.
   - The governor watches the frame time. Under about 50 frames a second it cuts the count by
     30 % (the count gives way before the frame rate); after a few windows at 57 or more it grows
     back, never past the area's count. A cut that doesn't help (a 30 Hz screen, a busy map) is
     undone and the governor stops cutting, so it never empties the map for nothing.
   - Motion fades out with the colour field: full to zoom 11, gone at 14. */

export type CountRule = {
  perPx: number // CSS pixels of the box on screen for each particle
  min: number // at least, once the box fills the screen
  max: number // at most, on a large screen
  small: number // at most, on a small screen (a phone, a narrow window)
}

// The wind's streamlines: about 14,400 at 1440 by 900, 3,400 at 375 by 812.
export const WIND_COUNT: CountRule = { perPx: 90, min: 1500, max: 24000, small: 5000 }
// The wave ticks: slower and sparser, about a seventh of the wind's.
export const WAVE_COUNT: CountRule = { perPx: 640, min: 250, max: 4000, small: 900 }

// A screen whose short side is under this is small.
export const SMALL_SCREEN_PX = 600

// The particles for this much of the box on screen (CSS pixels). The box's area is capped at the
// screen's; while the box covers less than half the screen, the minimum shrinks with it, so a
// far away island isn't crammed with particles.
export function particleTarget(areaPx: number, screenW: number, screenH: number, rule: CountRule = WIND_COUNT): number {
  const screen = Math.max(1, screenW * screenH)
  const area = Math.max(0, Math.min(areaPx, screen))
  if (area <= 0) return 0
  const small = Math.min(screenW, screenH) < SMALL_SCREEN_PX
  const max = small ? rule.small : rule.max
  const min = Math.min(max, rule.min * Math.min(1, (2 * area) / screen))
  return Math.round(Math.max(min, Math.min(max, area / rule.perPx)))
}

// -- the governor -------------------------------------------------------------------------------------

export const GOVERNOR = {
  window: 30, // frames a verdict is taken over
  warmup: 20, // frames ignored after a start or a pause (shaders, uploads)
  slowMs: 20, // a median above this is too slow (under 50 frames a second)
  fastMs: 17.5, // a median under this leaves room (57 or more)
  growAfter: 4, // fast windows in a row before it grows
  cut: 0.7,
  grow: 1.2,
  floor: 400, // never fewer than this
  helped: 0.92, // a cut must bring the median under this share of what it was
  stallMs: 250, // a frame longer than this is a pause (a hidden tab), not slowness
  remember: 20, // windows (about 10 s) it won't grow back to a count that was too slow
}

export type Governor = {
  cap: number // the most particles the frame rate allows
  max: number // what the area allows (the cap never grows past it)
  times: number[]
  warm: number // frames still to ignore
  fast: number // fast windows in a row
  cutFrom: { cap: number; median: number } | null // the last cut, to see whether it helped
  frozen: boolean // cutting didn't help: leave the count alone
  median: number | null // the last window's median frame time (ms)
  tooSlow: { count: number; windows: number } | null // a count that was too slow, remembered a while
  cuts: number // how many times it cut (for checks)
}

export function governor(max: number): Governor {
  return { cap: max, max, times: [], warm: GOVERNOR.warmup, fast: 0, cutFrom: null, frozen: false, median: null, tooSlow: null, cuts: 0 }
}

// After a pause: start counting afresh (the cap and what was learned stay).
export function restart(g: Governor): Governor {
  g.times = []
  g.warm = GOVERNOR.warmup
  return g
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// One frame's time (ms), with the count that frame drew. Returns the governor, its cap moved
// when a window's verdict says so: a cut takes 30 % off what was drawn, not off the cap.
export function observe(g: Governor, ms: number, drawn = g.cap): Governor {
  if (!(ms > 0) || ms > GOVERNOR.stallMs) return restart(g)
  if (g.warm > 0) { g.warm--; return g }
  g.times.push(ms)
  if (g.times.length < GOVERNOR.window) return g
  const m = median(g.times)
  g.times = []
  g.median = m
  if (g.frozen) return g
  if (g.tooSlow && --g.tooSlow.windows <= 0) g.tooSlow = null
  if (m > GOVERNOR.slowMs) {
    g.fast = 0
    const last = g.cutFrom
    if (last && m > last.median * GOVERNOR.helped) {
      // The last cut didn't help: the particles aren't what holds the frame back.
      g.cap = Math.min(g.max, last.cap)
      g.cutFrom = null
      g.tooSlow = null
      g.frozen = true
      return g
    }
    const base = Math.min(g.cap, drawn)
    if (base <= GOVERNOR.floor) return g
    g.cutFrom = { cap: g.cap, median: m }
    g.tooSlow = { count: base, windows: GOVERNOR.remember }
    g.cap = Math.max(GOVERNOR.floor, Math.round(base * GOVERNOR.cut))
    g.cuts++
    g.warm = 5 // let the new count settle
    return g
  }
  g.cutFrom = null
  if (m < GOVERNOR.fastMs) {
    g.fast++
    // Grow back, short of a count that was too slow a little while ago.
    const ceiling = g.tooSlow ? Math.min(g.max, Math.round(g.tooSlow.count * 0.9)) : g.max
    if (g.fast >= GOVERNOR.growAfter && g.cap < ceiling) {
      g.cap = Math.min(ceiling, Math.round(g.cap * GOVERNOR.grow))
      g.fast = 0
    }
  } else g.fast = 0
  return g
}

// What to draw: the area's count, under the frame rate's cap.
export function particleCount(g: Governor, target: number) {
  return Math.max(0, Math.min(target, g.cap))
}

// -- fading with the field -----------------------------------------------------------------------------

export const MOTION_FADE: [number, number] = [11, 14]

// Full to zoom 11, nothing from 14: the colour field fades out there and the twin's city takes over.
export function motionOpacity(zoom: number) {
  const [a, b] = MOTION_FADE
  if (zoom <= a) return 1
  if (zoom >= b) return 0
  return 1 - (zoom - a) / (b - a)
}
