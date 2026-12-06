/* The light over Nicosia, as one continuous model for the map. Everything follows from the sun's
   and the moon's height for the place and the moment (lib/map/sky.ts), so the time of year shows
   by itself: the long June evening against the short December one, the high summer noon against
   the low winter sun. The weather of the moment leans it (lib/weather/look.ts derives the
   amounts), laid over the sun and moon, never instead of them: a clear sky gives exactly what the
   sun and moon alone give.

   From the sky to the map:
   - lux: the light on the ground, from the sun and the sky (a clear-sky table by the sun's height,
     through civil, nautical and astronomical twilight), the moon (its height and phase) and the
     cloud, rain, fog and dust in the way;
   - exposure: that light as the map shows it, from 0 (a moonless night) to 1 (full day);
   - day: how far the map's colours have gone from its night palette to its day palette;
   - ink: the switch of labels, halos and casings from night's (light on dark) to day's (dark on
     light), made while the ground is still dark so a label always reads (lib/map/colour.ts);
   - tone: the colour of the light (the low sun's gold, the blue hour, cloud's grey, dust, fog, a
     clear moon's silver);
   - lamps: how many street lights are on, coming on over some minutes around dusk as the light
     falls, the way photocells switch them.
   Pure, tested in tests/map-light.test.ts. */
import { NO_TONE, cssColour, luminance, mix, parseColour, tone as toneColour, type RGBA, type Tone } from "./colour.ts"

const DEG = 180 / Math.PI
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const clamp01 = (v: number) => clamp(v, 0, 1)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

export function smoothstep(e0: number, e1: number, v: number) {
  const t = clamp01((v - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

// A smooth curve through points, never overshooting them (monotone cubic, Fritsch and Carlson),
// flat beyond the ends.
export function curve(points: [number, number][]) {
  const n = points.length
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1])
  const d = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / (x - xs[i]))
  const m = xs.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2))
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue }
    const a = m[i] / d[i], b = m[i + 1] / d[i]
    const s = a * a + b * b
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i] }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0]
    if (x >= xs[n - 1]) return ys[n - 1]
    let i = 0
    while (x > xs[i + 1]) i++
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h
    const t2 = t * t, t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]
  }
}

// What the model needs of the sky (lib/map/sky.ts gives it).
export type SkyLike = {
  sun: { altitude: number; bearing: number }
  moon: { altitude: number; bearing: number; lit: number }
}

// The weather as amounts from 0 to 1 (lib/weather/look.ts `Conditions` carries these).
export type Air = { cloud: number; shade: number; rain: number; fog: number; dust: number; storm: number }
export const CLEAR_AIR: Air = { cloud: 0, shade: 0, rain: 0, fog: 0, dust: 0, storm: 0 }

// -- the light on the ground -------------------------------------------------------------------------

// The light on level ground under a clear sky, by the sun's height, as log10 lux: the usual
// figures for twilight (3.4 lux at civil dusk, 0.008 at nautical, 0.0006 at the end of astronomical
// twilight, when starlight and the airglow are all there is) and for the risen sun (about 600 at
// sunset, 10,000 at 10°, 100,000 high in summer).
const SUN_LUX = curve([
  [-18, -3.2], [-15, -2.75], [-12, -2.1], [-9, -0.95], [-6, 0.53], [-4, 1.25], [-2, 1.9],
  [-0.8, 2.45], [0, 2.78], [2, 3.2], [5, 3.65], [10, 4.05], [20, 4.45], [30, 4.67], [45, 4.88], [60, 5], [90, 5.08],
])

export function sunLux(altitude: number) {
  return 10 ** SUN_LUX(altitude)
}

// The moon's light: 0.27 lux full and overhead, a tenth of that at quarter (the lit half is not half
// as bright: the full moon's surface throws light straight back), less low in the sky through
// more air, and none below the horizon.
export function moonLux(altitude: number, lit: number) {
  if (altitude <= 0) return 0
  const psi = Math.acos(clamp(2 * lit - 1, -1, 1)) * DEG // the phase angle: 0 full, 180 new
  const phase = 10 ** (-0.4 * (0.026 * psi + 4e-9 * psi ** 4))
  const s = Math.sin(altitude / DEG)
  const airmass = 1 / (s + 0.025 * Math.exp(-11 * s))
  return 0.27 * phase * s * 10 ** (-0.08 * (airmass - 1))
}

// The share of the daylight that reaches the ground through the weather, and of the moonlight
// (which a little cloud already hides).
const shadeOf = (a: Air) => smoothstep(0.08, 0.9, a.shade)
const greyOf = (a: Air) => smoothstep(0.1, 0.95, a.cloud)

export function daylightThrough(a: Air) {
  const s = shadeOf(a)
  return (1 - 0.72 * s * s) * (1 - 0.45 * a.rain) * (1 - 0.25 * a.storm) * (1 - 0.25 * a.fog) * (1 - 0.3 * a.dust)
}

export function moonlightThrough(a: Air) {
  return (1 - 0.92 * shadeOf(a)) * (1 - 0.6 * a.fog) * (1 - 0.4 * a.dust)
}

export function luxOf(sky: SkyLike, air: Air = CLEAR_AIR) {
  return sunLux(sky.sun.altitude) * daylightThrough(air) + moonLux(sky.moon.altitude, sky.moon.lit) * moonlightThrough(air)
}

// -- the light as the map shows it ----------------------------------------------------------------

// Exposure, by log10 lux: a moonless night 0, a full moon 0.1, civil dusk 0.2, the sun 3° down
// 0.45, sunset 0.78, the sun 5° up and higher 1.
const EXPOSURE = curve([[-3.2, 0], [-2.1, 0.04], [-0.6, 0.1], [0.53, 0.2], [1.6, 0.45], [2.8, 0.78], [3.65, 1]])
// The share of the way from the night palette to the day palette, by exposure: most of it in the
// twenty minutes after sunset, the night palette lifted a touch by a full moon.
const DAY = curve([[0, 0], [0.1, 0.02], [0.28, 0.05], [0.47, 0.3], [0.78, 0.8], [1, 1]])
// The labels go over where the ground is half way between night's navy and day's cream in
// lightness, mid-grey, where dark letters and light letters read about equally: from `ground` 0.24
// down to 0.15, two minutes of the evening a few minutes after sunset under a clear sky,
// earlier under cloud (lib/map/colour.ts `labelText`). "Dark at" in the readouts stays civil dusk.
export const INK_FROM = 0.15
export const INK_TO = 0.24

export type MapLight = {
  lux: number
  exposure: number // 0 a moonless night, 1 full day
  day: number // the palette, 0 night to 1 day
  ink: number // labels, halos and casings, 0 night's to 1 day's
  lamps: number // the street lights that are on, 0 to 1
  moonlit: number // how much a clear moon lights the night, 0 to 1
  ground: number // how light the base map's ground is, 0 (night's navy) to 1 (day's cream)
  groundColour: RGBA // the ground's colour now, for halos that follow it
  tone: Tone // the colour of the light
  held: "night" | "day" | null // the reader holds the map on Night or Day
}

// The street lights come on as the light falls: the first at about 150 lux (the sun just set),
// all by 8 lux (a few degrees down). Earlier under heavy cloud, as photocells do.
export function lampsAt(lux: number) {
  return 1 - smoothstep(Math.log10(8), Math.log10(150), Math.log10(Math.max(lux, 1e-6)))
}

export function mapLight(sky: SkyLike, air: Air = CLEAR_AIR, held: "night" | "day" | null = null): MapLight {
  const alt = sky.sun.altitude
  const lux = luxOf(sky, air)
  const exposure = clamp01(EXPOSURE(Math.log10(Math.max(lux, 1e-6))))
  const lamps = lampsAt(lux)
  const moonClear = moonLux(sky.moon.altitude, sky.moon.lit) * moonlightThrough(air)
  const moonlit = clamp01(moonClear / 0.2) * smoothstep(-6, -12, alt)
  if (held) {
    const d = held === "day" ? 1 : 0
    return { lux, exposure: d, day: d, ink: d, lamps, moonlit: 0, ground: d, groundColour: d ? DAY_GROUND : NIGHT_GROUND, tone: NO_TONE, held }
  }
  const day = clamp01(DAY(exposure))
  const shade = shadeOf(air), grey = greyOf(air)
  const tone: Tone = {
    warm: 0.75 * smoothstep(12, 1, alt) * smoothstep(-4, 0, alt) * (1 - 0.9 * shade),
    blue: 0.8 * smoothstep(-0.5, -4, alt) * smoothstep(-13, -7, alt) * (1 - 0.7 * grey),
    grey: 0.55 * grey,
    dim: (0.2 * air.rain + 0.1 * air.storm) * (0.3 + 0.7 * day),
    dust: 0.24 * air.dust * (0.35 + 0.65 * day),
    fog: 0.36 * air.fog,
    fogL: lerp(0.4, 0.86, day),
    silver: 0.9 * moonlit * (1 - day),
  }
  const groundColour = toneColour(mix(NIGHT_GROUND, DAY_GROUND, day), tone)
  const ground = clamp01((luminance(groundColour) - luminance(NIGHT_GROUND)) / (luminance(DAY_GROUND) - luminance(NIGHT_GROUND)))
  const ink = smoothstep(INK_FROM, INK_TO, ground)
  return { lux, exposure, day, ink, lamps, moonlit, ground, groundColour, tone, held: null }
}

// The base map's ground at night (the console's navy) and by day (Liberty's cream).
const NIGHT_GROUND = parseColour("#0e1828")!
const DAY_GROUND = parseColour("#f8f4f0")!

// -- the light on the 3D buildings ---------------------------------------------------------------

export type Light3d = {
  anchor: "map"
  position: [number, number, number] // radial, azimuth, polar (degrees from straight overhead)
  color: string
  intensity: number // MapLibre: higher is more contrast between lit and shaded faces
}

type Vec = [number, number, number]
const toVec = (azimuth: number, polar: number): Vec => {
  const a = azimuth / DEG, p = polar / DEG
  return [Math.sin(p) * Math.sin(a), Math.sin(p) * Math.cos(a), Math.cos(p)]
}
const fromVec = (v: Vec): [number, number] => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1
  const polar = Math.acos(clamp(v[2] / len, -1, 1)) * DEG
  return [((Math.atan2(v[0], v[1]) * DEG) + 360) % 360, polar]
}
// Turn from one direction to another at an even pace (a spherical blend), so the light swings
// across the sky steadily rather than rushing through the middle.
function slerp(a: Vec, b: Vec, t: number): Vec {
  if (t <= 0) return a
  if (t >= 1) return b
  const dot = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)
  const angle = Math.acos(dot)
  if (angle < 1e-4) return a
  if (Math.PI - angle < 1e-3) { // opposite: go over the top
    const up: Vec = [0, 0, 1]
    return t < 0.5 ? slerp(a, up, t * 2) : slerp(up, b, t * 2 - 1)
  }
  const s = Math.sin(angle)
  const wa = Math.sin((1 - t) * angle) / s, wb = Math.sin(t * angle) / s
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb]
}

function colourCurve(stops: [number, string][]) {
  const cs = stops.map(([x, c]) => [x, parseColour(c)!] as [number, RGBA])
  return (x: number): RGBA => {
    if (x <= cs[0][0]) return cs[0][1]
    for (let i = 0; i < cs.length - 1; i++) {
      const [x0, c0] = cs[i], [x1, c1] = cs[i + 1]
      if (x <= x1) return mix(c0, c1, smoothstep(x0, x1, x))
    }
    return cs[cs.length - 1][1]
  }
}

// The sun's colour by its height: white high up, gold low down, rose as it sets; no deeper than
// the gold the ground takes (MapLibre multiplies the buildings' colours by it).
const SUN_COLOUR = colourCurve([[-4, "#dcb4b2"], [0.5, "#ffd7b0"], [3, "#ffdfbd"], [9, "#ffeacf"], [20, "#fff8ee"]])
const NIGHT_LIGHT = parseColour("#a9bdf0")!
// A full moon high up: a paler, brighter light. (MapLibre's intensity is contrast between lit and
// shaded faces, not brightness: the moon brightens the buildings by its colour.)
const MOON_LIGHT = parseColour("#d4e0ff")!

// MapLibre's one light, for the 3D buildings: the sun while it is up (warm when low), handing
// over in the few degrees below the horizon to the moon (brighter the fuller it is) or, with no
// moon, the night's own faint light from high in the south. Always from where it really is.
export function lightFor(sky: SkyLike): Light3d {
  const { sun, moon } = sky
  const sunW = smoothstep(-6, -1, sun.altitude)
  const alt = Math.max(sun.altitude, 0.5)
  // Never quite from the horizon: MapLibre lights a roof only from its light, with no sky above it,
  // so a grazing sun would leave every roof dark.
  const sunDir = toVec(sun.bearing, clamp(90 - alt, 4, 80))
  const sunI = clamp(0.28 + alt / 120, 0.3, 0.55)
  const up = smoothstep(-1, 2, moon.altitude)
  const moonDir = toVec(moon.bearing, clamp(90 - Math.max(moon.altitude, 0), 8, 86))
  const nightDir = slerp(toVec(200, 70), moonDir, up)
  const nightI = lerp(0.13, 0.13 + 0.14 * moon.lit, up)
  const nightColour = mix(NIGHT_LIGHT, MOON_LIGHT, up * moon.lit)
  const [azimuth, polar] = fromVec(slerp(nightDir, sunDir, sunW))
  return {
    anchor: "map",
    position: [1.4, Math.round(azimuth * 10) / 10, Math.round(polar * 10) / 10],
    color: cssColour(mix(nightColour, SUN_COLOUR(sun.altitude), sunW)),
    intensity: Math.round(lerp(nightI, sunI, sunW) * 1000) / 1000,
  }
}

// -- the sky in tilted views ---------------------------------------------------------------------------

export type SkySpec = {
  "sky-color": string; "horizon-color": string; "fog-color": string
  "sky-horizon-blend": number; "horizon-fog-blend": number; "fog-ground-blend": number; "atmosphere-blend": number
}

// The sky at the zenith, at the horizon and in the haze, by the sun's height: night, the end of
// nautical twilight, the blue hour with its pink horizon, sunset, the golden hour, the day.
const SKY_AT = colourCurve([[-14, "#050b16"], [-9, "#0f1834"], [-4, "#222c58"], [-0.5, "#46599a"], [2.5, "#5370b0"], [10, "#6ea4df"]])
const HORIZON_AT = colourCurve([[-14, "#1a2740"], [-9, "#3a3452"], [-4, "#b8707a"], [-0.5, "#f19a6e"], [2.5, "#ffb27c"], [10, "#d6e4f2"]])
const FOG_AT = colourCurve([[-14, "#0e1828"], [-9, "#1a1d36"], [-4, "#33304c"], [-0.5, "#cf9f8c"], [2.5, "#efc7a6"], [10, "#e7edf3"]])
const MOON_SKY = parseColour("#10203e")!

export function skyFor(sky: SkyLike): SkySpec {
  const alt = sky.sun.altitude
  const moon = 0.35 * clamp01(moonLux(sky.moon.altitude, sky.moon.lit) / 0.2) * smoothstep(-6, -12, alt)
  return {
    "sky-color": cssColour(mix(SKY_AT(alt), MOON_SKY, moon)),
    "horizon-color": cssColour(HORIZON_AT(alt)),
    "fog-color": cssColour(FOG_AT(alt)),
    "sky-horizon-blend": 0.6,
    "horizon-fog-blend": 0.7,
    "fog-ground-blend": Math.round(lerp(0.6, 0.85, smoothstep(2, 10, alt)) * 1000) / 1000,
    "atmosphere-blend": 0,
  }
}

// -- the times of the day's light ---------------------------------------------------------------

export type Phase = "night" | "astronomical" | "nautical" | "civil" | "golden" | "day"

// The part of the day by the sun's height: the three twilights by their usual definitions (6°,
// 12° and 18° down), the golden hour up to 6° above the horizon.
export function phaseOf(altitude: number): Phase {
  if (altitude >= 6) return "day"
  if (altitude >= -0.833) return "golden"
  if (altitude >= -6) return "civil"
  if (altitude >= -12) return "nautical"
  if (altitude >= -18) return "astronomical"
  return "night"
}

export const PHASE_WORDS: Record<Phase, string> = {
  night: "Night", astronomical: "Astronomical twilight", nautical: "Nautical twilight",
  civil: "Civil twilight", golden: "Golden hour", day: "Daylight",
}

// The palette as a single colour, for a swatch or a check: the night colour and the day colour
// of one thing, under the light.
export function paletteColour(night: string, day: string, light: MapLight): string {
  const n = parseColour(night), d = parseColour(day)
  if (!n || !d) return light.day < 0.5 ? night : day
  return cssColour(toneColour(mix(n, d, light.day), light.tone))
}

// Below this height of the sun some street lights may be on (the first come on as it sets, all
// within a few degrees under the horizon, earlier under heavy cloud): the lamps of a moment are
// worth reading from here down.
export const LAMPS_FROM_ALTITUDE = 2
