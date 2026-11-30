/* A lightning flash in numbers: when its strokes come and how bright they are, and the shape of a
   bolt (its channel, its branches and the crawlers along the cloud base) in metres around the
   point where it strikes. Pure, so tests/weather-lightning.test.ts can run it under Node;
   lib/weather/lightning.ts draws it.

   A flash is one to three strokes down the same channel, the flicker a real one has. However they
   fall, no more than three flashes come in any one second (WCAG 2.3.1): a flash's strokes all come
   within half a second, and at least a second and a half of dark follows each flash before the
   next can start. */

export type Rand = () => number
export type Point = [number, number, number] // metres: x east, y north, z up, from where it strikes

export type Stroke = { at: number; peak: number } // ms after the flash starts; how bright, 0 to 1
export type Flash = { strokes: Stroke[]; length: number } // length: ms until it has died away

export const MAX_PER_SECOND = 3
export const MIN_DARK_MS = 1500
export const RISE_MS = 18 // a stroke lights at once (the brightest moment, for a still frame)
const DECAY_MS = 75 // and dies away in a tenth of a second or so
const FADE_MS = 420 // from the last stroke until nothing is left

export function flashOf(rand: Rand): Flash {
  const r = rand()
  const n = r < 0.35 ? 1 : r < 0.75 ? 2 : MAX_PER_SECOND
  const strokes: Stroke[] = [{ at: 0, peak: 1 }]
  for (let i = 1; i < n; i++) strokes.push({ at: strokes[i - 1].at + 80 + rand() * 120, peak: 0.55 + rand() * 0.4 })
  return { strokes, length: strokes[strokes.length - 1].at + FADE_MS }
}

// How bright the flash is `t` ms after it starts, 0 to 1; with `only`, that one stroke alone (a
// bolt's branches show in its first stroke only, as a real bolt's do).
export function brightness(f: Flash, t: number, only?: number): number {
  let b = 0
  f.strokes.forEach((s, i) => {
    const dt = t - s.at
    if (dt < 0 || (only !== undefined && i !== only)) return
    b += s.peak * (dt < RISE_MS ? dt / RISE_MS : Math.exp(-(dt - RISE_MS) / DECAY_MS))
  })
  return Math.min(1, b)
}

// When the next flash starts, in ms after this one started: `every` seconds apart on average and
// at random, as lightning is, but never before this one has died away and the dark has lasted.
export function nextAfter(f: Flash, every: number, rand: Rand) {
  return Math.max(f.length + MIN_DARK_MS, -Math.log(1 - 0.999 * rand()) * every * 1000)
}

// -- the bolt -----------------------------------------------------------------------------------

export type Channel = {
  points: Point[]
  weight: number // 1 for the main channel, less for its branches and crawlers: thinner and fainter
  first: boolean // shows in the first stroke only (the branches)
}
export type Bolt = { channels: Channel[]; top: Point }

// A bolt from a cloud base `base` metres up down to the ground at (0, 0, 0): the main channel
// zigzags down from a point a little to one side, branches fork off it and die out in the air,
// and one to three crawlers run along the cloud base from the top, the way a strike spreads
// inside its cloud. Seen from above, the crawlers are what reads as lightning across the sky.
export function boltOf(rand: Rand, base: number): Bolt {
  const side = () => (rand() - 0.5) * 2
  const top: Point = [side() * base * 0.3, side() * base * 0.3, base]
  const main = jagged(rand, top, [0, 0, 0], 6, 0.16)
  const channels: Channel[] = [{ points: main, weight: 1, first: false }]
  const branches = 2 + Math.floor(rand() * 4)
  for (let i = 0; i < branches; i++) {
    const from = main[Math.floor((0.08 + rand() * 0.6) * (main.length - 1))]
    const len = from[2] * (0.25 + rand() * 0.35)
    const a = rand() * Math.PI * 2
    const to: Point = [from[0] + Math.cos(a) * len * 0.8, from[1] + Math.sin(a) * len * 0.8, from[2] - len]
    channels.push({ points: jagged(rand, from, to, 4, 0.2), weight: 0.45, first: true })
  }
  const crawlers = 1 + Math.floor(rand() * 3)
  for (let i = 0; i < crawlers; i++) {
    const a = rand() * Math.PI * 2
    const len = base * (0.8 + rand() * 1.7)
    const to: Point = [top[0] + Math.cos(a) * len, top[1] + Math.sin(a) * len, base * (1 + side() * 0.08)]
    channels.push({ points: jagged(rand, top, to, 5, 0.18), weight: 0.55, first: false })
  }
  return { channels, top }
}

// Midpoint displacement: each segment split in two `depth` times over, its middle pushed aside at
// random by up to `rough` of the segment's length, so the line zigzags at every scale. Nothing
// goes below the ground.
function jagged(rand: Rand, from: Point, to: Point, depth: number, rough: number): Point[] {
  let pts: Point[] = [from, to]
  for (let d = 0; d < depth; d++) {
    const next: Point[] = [pts[0]]
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]
      const off = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * rough
      next.push([
        (a[0] + b[0]) / 2 + (rand() - 0.5) * 2 * off,
        (a[1] + b[1]) / 2 + (rand() - 0.5) * 2 * off,
        Math.max(0, (a[2] + b[2]) / 2 + (rand() - 0.5) * off),
      ], b)
    }
    pts = next
  }
  return pts
}
