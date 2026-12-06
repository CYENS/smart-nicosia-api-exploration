/* Colours for the map's light. Reads every CSS colour a MapLibre style uses (hex, rgb(), rgba(),
   hsl(), hsla(), a few names), mixes them in OKLab, a perceptual space (so a dusk between the
   night's navy and the day's cream is a slate blue, not a muddy grey), leans them towards a light
   (warm, blue, grey, hazy) and measures contrast as WCAG does. Pure, so tests/map-light.test.ts
   runs it under Node. */

export type RGBA = [number, number, number, number] // sRGB from 0 to 1, and alpha
type Lab = [number, number, number]

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

const NAMES: Record<string, RGBA> = {
  black: [0, 0, 0, 1], white: [1, 1, 1, 1], transparent: [0, 0, 0, 0],
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))
  return [f(0), f(8), f(4)]
}

const cache = new Map<string, RGBA | null>()

// A CSS colour as MapLibre accepts it, or null for anything else (an expression, a pattern).
export function parseColour(value: unknown): RGBA | null {
  if (typeof value !== "string") return null
  const hit = cache.get(value)
  if (hit !== undefined) return hit
  const out = parse(value.trim().toLowerCase())
  if (cache.size > 4000) cache.clear()
  cache.set(value, out)
  return out
}

function parse(s: string): RGBA | null {
  if (NAMES[s]) return NAMES[s]
  if (s.startsWith("#")) {
    let h = s.slice(1)
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("")
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(h)) return null
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
    return [n(0), n(2), n(4), h.length === 8 ? n(6) : 1]
  }
  const m = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s)
  if (!m) return null
  const parts = m[2].split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3) return null
  const num = (p: string, scale: number) => (p.endsWith("%") ? (parseFloat(p) / 100) * scale : parseFloat(p))
  const alpha = parts[3] !== undefined ? clamp01(num(parts[3], 1)) : 1
  if (m[1].startsWith("rgb")) {
    const [r, g, b] = parts.slice(0, 3).map((p) => clamp01(num(p, 255) / 255))
    return [r, g, b, alpha].some(Number.isNaN) ? null : [r, g, b, alpha]
  }
  const h = ((parseFloat(parts[0]) % 360) + 360) % 360
  const sat = clamp01(parseFloat(parts[1]) / 100)
  const light = clamp01(parseFloat(parts[2]) / 100)
  if ([h, sat, light, alpha].some(Number.isNaN)) return null
  const [r, g, b] = hsl(h, sat, light)
  return [r, g, b, alpha]
}

// Back to CSS: hex when opaque (as the styles write it), rgba() otherwise. Rounded to 8 bits a
// channel, so a colour that hasn't visibly moved gives the same string.
export function cssColour(c: RGBA): string {
  const b = (v: number) => Math.round(clamp01(v) * 255)
  if (c[3] >= 0.999) return `#${[c[0], c[1], c[2]].map((v) => b(v).toString(16).padStart(2, "0")).join("")}`
  return `rgba(${b(c[0])},${b(c[1])},${b(c[2])},${Math.round(clamp01(c[3]) * 1000) / 1000})`
}

// -- OKLab (Björn Ottosson, 2020) -------------------------------------------------------------------

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toSrgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055)

export function toLab(c: RGBA): Lab {
  const r = toLinear(c[0]), g = toLinear(c[1]), b = toLinear(c[2])
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

export function fromLab([L, a, b]: Lab, alpha = 1): RGBA {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    clamp01(toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    clamp01(toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    clamp01(toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
    alpha,
  ]
}

// Mix in OKLab, weighting each side by its alpha (so a transparent end lends no colour).
export function mix(a: RGBA, b: RGBA, t: number): RGBA {
  if (t <= 0) return a
  if (t >= 1) return b
  const wa = (1 - t) * a[3], wb = t * b[3]
  const alpha = wa + wb
  const A = toLab(a), B = toLab(b)
  const k = alpha > 1e-6 ? wb / alpha : t
  return fromLab([lerp(A[0], B[0], k), lerp(A[1], B[1], k), lerp(A[2], B[2], k)], alpha)
}

export function mixCss(a: string, b: string, t: number): string {
  const A = parseColour(a), B = parseColour(b)
  if (!A || !B) return t < 0.5 ? a : b
  return cssColour(mix(A, B, t))
}

// -- contrast (WCAG 2) ------------------------------------------------------------------------------

export function luminance(c: RGBA) {
  return 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2])
}

export function contrast(a: RGBA, b: RGBA) {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// One colour laid over another (simple sRGB alpha blending, as the map draws it).
export function over(top: RGBA, under: RGBA): RGBA {
  const a = top[3]
  return [lerp(under[0], top[0], a), lerp(under[1], top[1], a), lerp(under[2], top[2], a), 1]
}

// How well a label reads: its letters against their halo, or, where the two are close, the
// letters and halo together (a bolder word) against the ground around them.
export function legibility(text: RGBA, halo: RGBA, ground: RGBA) {
  const g = over(ground, [0, 0, 0, 1])
  const h = over(halo, g)
  const t = over(text, h)
  return Math.max(contrast(t, h), Math.min(contrast(t, g), contrast(h, g)))
}

// -- light on a colour -----------------------------------------------------------------------------

// How the light of a moment leans the map's own colours: each 0 to 1, all 0 leaves a colour
// exactly as it is.
export type Tone = {
  warm: number // the low sun's gold
  blue: number // the blue hour
  grey: number // cloud's flat, greyer light: less colour
  dim: number // a darker day (heavy rain)
  dust: number // Saharan dust: warm and hazy
  fog: number // mist and fog: lifted blacks, softer colours
  fogL: number // the lightness the fog lifts towards (OKLab L)
  silver: number // a clear moon's cool light on the night
}

export const NO_TONE: Tone = { warm: 0, blue: 0, grey: 0, dim: 0, dust: 0, fog: 0, fogL: 0.5, silver: 0 }

export function noTone(t: Tone) {
  return t.warm === 0 && t.blue === 0 && t.grey === 0 && t.dim === 0 && t.dust === 0 && t.fog === 0 && t.silver === 0
}

const GOLD: [number, number, number] = [1, 0.78, 0.5] // the low sun, as a multiplier of linear light
const DUST: Lab = toLab([0.8, 0.69, 0.49, 1])

export function tone(c: RGBA, t: Tone): RGBA {
  if (noTone(t)) return c
  let col = c
  if (t.warm > 0) {
    const r = toLinear(col[0]) * lerp(1, GOLD[0], t.warm)
    const g = toLinear(col[1]) * lerp(1, GOLD[1], t.warm)
    const b = toLinear(col[2]) * lerp(1, GOLD[2], t.warm)
    col = [toSrgb(r), toSrgb(g), toSrgb(b), col[3]]
  }
  let [L, a, b] = toLab(col)
  if (t.blue > 0) { a -= 0.012 * t.blue; b -= 0.05 * t.blue; L *= 1 - 0.06 * t.blue }
  if (t.silver > 0) { a -= 0.006 * t.silver; b -= 0.024 * t.silver; L += 0.05 * t.silver }
  if (t.grey > 0) { a *= 1 - t.grey; b *= 1 - t.grey }
  if (t.dim > 0) L *= 1 - t.dim
  if (t.dust > 0) { L = lerp(L, DUST[0], t.dust * 0.5); a = lerp(a, DUST[1], t.dust); b = lerp(b, DUST[2], t.dust) }
  if (t.fog > 0) { L = lerp(L, t.fogL, t.fog); a *= 1 - 0.6 * t.fog; b *= 1 - 0.6 * t.fog }
  return fromLab([L, a, b], col[3])
}

// -- labels across the evening and the morning ------------------------------------------------------

// A label's letters and halo can't simply be mixed from night's (light on dark) to day's (dark on
// light): halfway both would be the same grey. So they go over where the ground itself is half
// way, mid-grey, a few minutes after sunset, and quickly:
// - as the evening ground darkens towards that, day's letters deepen to near black; past it, as it
//   darkens on towards night, night's letters, white at first, pale to their own colour;
// - the halo is the ground's own colour, leaned a little away from the letters (lighter under dark
//   letters, darker under light ones): a soft edge, never a plate. By full day and full night it is
//   the halo the style publishes;
// - the crossing itself takes a minute or two of the evening, the letters passing through the
//   ground's grey while their opacity dips (`labelFade`), so they fade out dark and back in light.
// `ink` is 0 at night and 1 by day, `ground` how light the ground is (0 navy, 1 cream), and
// `groundColour` the ground's colour now (lib/map/light.ts).
export type LabelLight = { ink: number; ground: number; groundColour: RGBA }

const WHITE: RGBA = [246 / 255, 249 / 255, 252 / 255, 1]
const NEAR_BLACK: RGBA = [10 / 255, 13 / 255, 19 / 255, 1]
const smooth = (e0: number, e1: number, v: number) => { const t = clamp01((v - e0) / (e1 - e0)); return t * t * (3 - 2 * t) }
const opaque = (c: RGBA): RGBA => [c[0], c[1], c[2], 1]

export function labelText(night: RGBA, day: RGBA, L: LabelLight): RGBA {
  const deep = smooth(0.85, 0.4, L.ground)
  const pale = smooth(0.02, 0.15, L.ground)
  const d = deep > 0 ? mix(day, NEAR_BLACK, deep) : day
  const n = pale > 0 ? mix(night, WHITE, pale) : night
  if (L.ink >= 1) return d
  if (L.ink <= 0) return n
  return mix(n, d, L.ink)
}

export function labelHalo(night: RGBA, day: RGBA, L: LabelLight): RGBA {
  const lean = 0.5 * Math.abs(2 * L.ink - 1)
  const pole = L.ink >= 0.5 ? WHITE : opaque(night)
  const soft = mix(opaque(L.groundColour), pole, lean)
  const byDay = smooth(0.88, 1, L.ground), byNight = smooth(0.03, 0, L.ground)
  if (byDay > 0 && L.ink >= 1) return mix(soft, day, byDay)
  if (byNight > 0 && L.ink <= 0) return mix(soft, night, byNight)
  return soft
}

// The letters' opacity through the crossing, as a share of their own: a short dip to a quarter.
export function labelFade(ink: number) {
  return 1 - 3 * ink * (1 - ink)
}

// Which side of the switch a pair of colours is on: letters (light at night, dark by day), a
// halo or casing (dark at night, light by day), or neither (a colour that only shifts with the
// ground). A label's own colours go by their property; a marker's, a stroke's or a line's by its
// two colours; fills, rasters and the rest are ground, whatever their colours.
export type Ink = "text" | "halo" | "plain"
const INKY = /^(icon-|circle-|line-color$)/

export function inkOf(night: RGBA, day: RGBA, prop = ""): Ink {
  if (prop === "text-color") return "text"
  if (prop === "text-halo-color" || prop === "icon-halo-color") return "halo"
  if (prop && !INKY.test(prop)) return "plain"
  const n = luminance(night), d = luminance(day)
  if (n > 0.18 && d < 0.12 && n - d > 0.15) return "text"
  if (n < 0.06 && d > 0.45) return "halo"
  return "plain"
}
