/* The forecast's colour ramps, our own, defined once as value stops and used by the field, the
   legend, the probe and (later) the spot table and the charts. The rules, each tested in
   tests/forecast-ramps.test.ts:

   - Where nothing is happening, nothing is drawn: a ramp for something mostly absent (calm air,
     a dry sky, clean air) starts transparent, so the night base shows and the eye goes to the
     weather.
   - Lightness rises or falls steadily within a ramp (OKLab L, monotonic), so magnitude survives
     colour blindness, greyscale and glare. Hue may turn, as weather readers expect.
   - No colour the field can show sits near sodium #ffae45 (live, now, selected) or signal #ff5a4e
     (alarm), except signal at a stated danger threshold (UV from very high).
   - The legend shows steps; the field may interpolate (banded ramps never do).
   - A "colour blind friendly" set swaps in perceptually uniform ramps (viridis, cividis and a
     single hue blue), at the same values, so the legend keeps its numbers.

   Values are in the quantity's base unit (m/s, °C, mm/h, mm, %, m, µg/m³, J/kg, the UV index);
   lib/forecast/units.ts turns them into the reader's unit for printing. Pure, for Node's tests. */
import { hexRgb, lightness, mixRgb, type RGB } from "./color.ts"

export type Stop = { v: number; c: string; a?: number } // a value, its colour and opacity (1 if left out)

export type RampId =
  | "wind" | "temperature" | "rain" | "rain_total" | "cloud" | "cloud_low" | "cloud_mid" | "cloud_high"
  | "waves" | "sea_temp" | "pm2_5" | "pm10" | "dust" | "uv" | "cape"

export type Ramp = {
  id: RampId
  stops: Stop[]
  banded?: boolean // steps on the map too (bands with a meaning: the air quality index, UV)
  log?: boolean // spread over the logarithm of the value (rain, dust: most of the story is small)
  absent?: boolean // mostly absent: the low end is transparent
  danger?: number // from this value signal colours are allowed (a real danger threshold)
  legend?: number[] // the values of the legend's boxes (every visible stop if left out)
  bands?: string[] // names of the bands, for a banded ramp's legend (one per box)
  step0?: boolean // a crisp step at 0 (temperature): the stops at -0.01 and 0 change colour at once
}

export const SODIUM = "#ffae45"
export const SIGNAL = "#ff5a4e"

const WIND_STOPS = [0, 2, 4, 6, 8, 10, 12, 14, 17, 20, 25, 30]

// -- the default ramps --------------------------------------------------------------------------

const RAMPS: Record<RampId, Ramp> = {
  // Indigo calm through blue and teal into the kiteable greens and yellows (6 to 12 m/s), then
  // pale cream, rose and white for gales: lightness climbs all the way, so the strongest wind is
  // the brightest thing on the dark map.
  wind: {
    id: "wind", absent: true, legend: WIND_STOPS,
    stops: [
      { v: 0, c: "#262a6e", a: 0 }, { v: 1, c: "#2a2f78", a: 0.12 }, { v: 2, c: "#33449c", a: 0.4 },
      { v: 4, c: "#2f63bb", a: 0.72 }, { v: 6, c: "#1f8fb8", a: 0.95 }, { v: 8, c: "#22ae8a" }, { v: 10, c: "#5ec453" },
      { v: 12, c: "#b4d63a" }, { v: 14, c: "#f2e46e" }, { v: 17, c: "#f5e8bf" }, { v: 20, c: "#f7e7dc" },
      { v: 25, c: "#f4ecf6" }, { v: 30, c: "#ffffff" },
    ],
  },
  // Cold is pale (ice white, then blue), warm is dark (teal, green, olive, ochre, terracotta,
  // crimson, wine), with a crisp step at 0 °C. Most stops sit between 5 and 40 °C, where Cyprus
  // lives. The warm end is kept darker and browner than sodium, and the hot end turns to wine
  // rather than to signal red.
  temperature: {
    id: "temperature", step0: true, legend: [-10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40, 45],
    stops: [
      { v: -15, c: "#fbf8ff" }, { v: -10, c: "#eceafc" }, { v: -5, c: "#d0d6f6" }, { v: -0.01, c: "#b4c2f0" },
      { v: 0, c: "#6fb6de" }, { v: 5, c: "#4fafbf" }, { v: 10, c: "#48a491" }, { v: 15, c: "#659b5d" },
      { v: 20, c: "#84913f" }, { v: 25, c: "#9a7a3a" }, { v: 30, c: "#a0563f" }, { v: 35, c: "#963c55" },
      { v: 40, c: "#7a2a5c" }, { v: 45, c: "#521c4e" },
    ],
  },
  // Dry is transparent; drizzle a deep blue, then violet and magenta to a pale pink for a
  // cloudburst: brighter is heavier.
  rain: {
    id: "rain", absent: true, log: true, legend: [0.1, 0.5, 1, 2, 4, 8, 15, 30, 60],
    stops: [
      { v: 0.05, c: "#20296e", a: 0 }, { v: 0.1, c: "#24307a", a: 0.55 }, { v: 0.5, c: "#2e4aa8", a: 0.85 },
      { v: 1, c: "#3e66d0" }, { v: 2, c: "#6a64d8" }, { v: 4, c: "#9a62d6" }, { v: 8, c: "#c766c8" },
      { v: 15, c: "#e88ad0" }, { v: 30, c: "#f7bde6" }, { v: 60, c: "#fff0fb" },
    ],
  },
  // Rain over a stretch of time, in steps at 1, 5, 10, 25, 50, 100 and 200 mm: blues that read as
  // water, deepening to pale as it adds up.
  rain_total: {
    id: "rain_total", absent: true, banded: true, log: true, legend: [1, 5, 10, 25, 50, 100, 200],
    stops: [
      { v: 0.5, c: "#1a3278", a: 0 }, { v: 1, c: "#1f3a86", a: 0.8 }, { v: 5, c: "#2559ad" }, { v: 10, c: "#2f7cca" },
      { v: 25, c: "#4ea4df" }, { v: 50, c: "#86c9ee" }, { v: 100, c: "#c1e6f8" }, { v: 200, c: "#f0faff" },
    ],
  },
  // Cloud: white whose opacity rises with the cover, clear sky fully transparent. The three
  // levels have their own whites: low cool, middle neutral, high warm.
  cloud: cloudRamp("cloud", "#e9eef5"),
  cloud_low: cloudRamp("cloud_low", "#dbe6f6"),
  cloud_mid: cloudRamp("cloud_mid", "#e8e9ec"),
  cloud_high: cloudRamp("cloud_high", "#f4ece0"),
  // Waves: transparent below a quarter of a metre, deep blue to teal, seafoam and sand for the
  // rare big seas off Cyprus (most stops between 0.25 and 3 m).
  waves: {
    id: "waves", absent: true, legend: [0.25, 0.5, 1, 1.5, 2, 3, 4, 6],
    stops: [
      { v: 0, c: "#1a3068", a: 0 }, { v: 0.15, c: "#1a3068", a: 0 }, { v: 0.25, c: "#1c3570", a: 0.55 },
      { v: 0.5, c: "#1f4f96", a: 0.85 },
      { v: 1, c: "#2271b0" }, { v: 1.5, c: "#2a93b4" }, { v: 2, c: "#45b0a8" }, { v: 3, c: "#9fcca0" },
      { v: 4, c: "#e0e2b8" }, { v: 6, c: "#fbf8ee" },
    ],
  },
  // The sea's own narrow ramp, 14 to 30 °C, in the air temperature's sense (cold pale, warm dark).
  sea_temp: {
    id: "sea_temp", legend: [14, 16, 18, 20, 22, 24, 26, 28, 30],
    stops: [
      { v: 14, c: "#eef6ff" }, { v: 16, c: "#c6e2f6" }, { v: 18, c: "#98cbe8" }, { v: 20, c: "#6db2d4" },
      { v: 22, c: "#4f9bb6" }, { v: 24, c: "#468a8e" }, { v: 26, c: "#727b52" }, { v: 28, c: "#8f5646" },
      { v: 30, c: "#743050" },
    ],
  },
  // Particles in the European Air Quality Index's bands (the EEA's revision of 2024, hourly):
  // good is transparent, then lavender deepening to plum. Cool hues, so dust (warm) reads apart.
  pm2_5: aqiRamp("pm2_5", [5, 15, 50, 90, 140]),
  pm10: aqiRamp("pm10", [15, 45, 120, 195, 270]),
  // Dust looks like dust: sand and ochre darkening to umber and wine in a heavy event, kept
  // browner than sodium.
  dust: {
    id: "dust", absent: true, log: true, legend: [20, 50, 100, 200, 400, 800, 1500],
    stops: [
      { v: 10, c: "#ece3c6", a: 0 }, { v: 20, c: "#e6dcbc", a: 0.45 }, { v: 50, c: "#d0c6a6", a: 0.75 },
      { v: 100, c: "#bb9c64" }, { v: 200, c: "#9e7442" }, { v: 400, c: "#7f5030" }, { v: 800, c: "#633427" },
      { v: 1500, c: "#4b2028" },
    ],
  },
  // UV in the WHO's bands (low, moderate, high, very high, extreme), in their usual hues of green,
  // yellow, orange, red and violet but our own lightness, falling. Night (0) is transparent.
  // Signal is allowed from very high, a real danger.
  uv: {
    id: "uv", absent: true, banded: true, danger: 8, legend: [1, 3, 6, 8, 11],
    bands: ["Low", "Moderate", "High", "Very high", "Extreme"],
    stops: [
      { v: 0, c: "#d6ead0", a: 0 }, { v: 1, c: "#cfe6bf", a: 0.55 }, { v: 3, c: "#dcdc86" }, { v: 6, c: "#c27a58" },
      { v: 8, c: "#d24f4f" }, { v: 11, c: "#7e3fa6" },
    ],
  },
  // Thunderstorm potential: transparent below 250 J/kg, then pale lime, rose and magenta to a
  // deep violet for the strongest updrafts.
  cape: {
    id: "cape", absent: true, legend: [250, 500, 1000, 1500, 2000, 3000, 4000],
    stops: [
      { v: 0, c: "#e8ecc8", a: 0 }, { v: 200, c: "#e8ecc8", a: 0 }, { v: 250, c: "#e3e8bf", a: 0.45 },
      { v: 500, c: "#cfdb8e", a: 0.75 },
      { v: 1000, c: "#c29d86" }, { v: 1500, c: "#bc7090" }, { v: 2000, c: "#a84d9e" }, { v: 3000, c: "#743aa6" },
      { v: 4000, c: "#45288a" },
    ],
  },
}

function cloudRamp(id: RampId, white: string): Ramp {
  return {
    id, absent: true, legend: [10, 25, 50, 75, 90, 100],
    stops: [
      { v: 0, c: white, a: 0 }, { v: 10, c: white, a: 0.06 }, { v: 25, c: white, a: 0.18 }, { v: 50, c: white, a: 0.36 },
      { v: 75, c: white, a: 0.56 }, { v: 90, c: white, a: 0.7 }, { v: 100, c: white, a: 0.8 },
    ],
  }
}

function aqiRamp(id: RampId, edges: number[]): Ramp {
  const colours = ["#d6d6ee", "#b9a8dc", "#9a7cc4", "#7a52a8", "#56307e"]
  return {
    id, absent: true, banded: true, legend: edges,
    bands: ["Fair", "Moderate", "Poor", "Very poor", "Extremely poor"],
    stops: [
      { v: 0, c: colours[0], a: 0 },
      ...edges.map((v, i) => ({ v, c: colours[i], a: i === 0 ? 0.6 : 1 })),
    ],
  }
}

// -- the colour blind friendly set ----------------------------------------------------------------

// Perceptually uniform palettes, sampled evenly: viridis (rising lightness) and one blue (rising),
// for colour blind readers. Each keeps its ramp's values, transparency and steps. Temperatures
// rise with viridis (cold purple, hot yellow); the rest keep their ramp's direction.
const VIRIDIS = ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"]
const BLUES = ["#0b2a55", "#13396f", "#1d4f8c", "#2a64a5", "#3a77b9", "#5390c8", "#6aa3d6", "#89badf", "#a7cdea", "#e6f3fb"]
const CVD_PALETTE: Partial<Record<RampId, { p: string[]; rises?: boolean }>> = {
  wind: { p: VIRIDIS }, rain: { p: VIRIDIS }, waves: { p: VIRIDIS }, cape: { p: VIRIDIS },
  temperature: { p: VIRIDIS, rises: true }, sea_temp: { p: VIRIDIS, rises: true },
  uv: { p: VIRIDIS }, pm2_5: { p: VIRIDIS }, pm10: { p: VIRIDIS }, dust: { p: VIRIDIS },
  rain_total: { p: BLUES },
}

function samplePalette(p: string[], t: number): RGB {
  const x = Math.max(0, Math.min(1, t)) * (p.length - 1)
  const i = Math.min(p.length - 2, Math.floor(x))
  return mixRgb(hexRgb(p[i]), hexRgb(p[i + 1]), x - i)
}

const hex = ([r, g, b]: RGB) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`

function colourBlind(r: Ramp): Ramp {
  const cvd = CVD_PALETTE[r.id]
  if (!cvd) return r // the clouds are lightness only already
  const p = cvd.p
  const visible = r.stops.filter((s) => (s.a ?? 1) > 0)
  // Keep the ramp's direction: a falling ramp's palette runs the other way.
  const falls = !cvd.rises && lightness(visible[visible.length - 1].c) < lightness(visible[0].c)
  // The 0 °C step keeps a jump: the stop at 0 starts a fresh sample.
  let k = 0
  const tAt = new Map<Stop, number>()
  visible.forEach((s, i) => {
    if (r.step0 && s.v === 0 && i > 0) k += 1
    tAt.set(s, k)
    k += 1
  })
  const span = Math.max(1, k - 1)
  const colourAt = (s: Stop) => {
    const t = (tAt.get(s) ?? 0) / span
    return hex(samplePalette(p, falls ? 1 - t : t))
  }
  return {
    ...r,
    danger: undefined,
    stops: r.stops.map((s) => (s.a === 0 ? { ...s, c: colourAt(visible[0]) } : { ...s, c: colourAt(s) })),
  }
}

export function rampFor(id: RampId, colourBlindFriendly = false): Ramp {
  const r = RAMPS[id]
  return colourBlindFriendly ? colourBlind(r) : r
}

export const RAMP_IDS = Object.keys(RAMPS) as RampId[]

// -- reading a ramp ---------------------------------------------------------------------------------

// Where a value sits along the ramp, 0 to 1 (the texture's coordinate): linear, or along the
// logarithm for a log ramp.
export function rampT(r: Ramp, v: number) {
  const lo = r.stops[0].v, hi = r.stops[r.stops.length - 1].v
  if (r.log) {
    const a = Math.log(lo), b = Math.log(hi)
    return Math.max(0, Math.min(1, (Math.log(Math.max(v, lo * 0.5)) - a) / (b - a)))
  }
  return Math.max(0, Math.min(1, (v - lo) / (hi - lo)))
}

export function rampRange(r: Ramp): [number, number] {
  return [r.stops[0].v, r.stops[r.stops.length - 1].v]
}

// The value at a point along the ramp (the inverse of rampT).
export function rampValue(r: Ramp, t: number) {
  const [lo, hi] = rampRange(r)
  return r.log ? Math.exp(Math.log(lo) + t * (Math.log(hi) - Math.log(lo))) : lo + t * (hi - lo)
}

// The colour and opacity at a value: interpolated between stops, or the band's own for a banded
// ramp. Values below the first stop take the first, above the last the last.
export function colorAt(r: Ramp, v: number): { rgb: RGB; a: number } {
  const s = r.stops
  if (v <= s[0].v) return { rgb: hexRgb(s[0].c), a: s[0].a ?? 1 }
  if (v >= s[s.length - 1].v) return { rgb: hexRgb(s[s.length - 1].c), a: s[s.length - 1].a ?? 1 }
  let i = 0
  while (i < s.length - 2 && v >= s[i + 1].v) i++
  if (r.banded) return { rgb: hexRgb(s[i].c), a: s[i].a ?? 1 }
  const p = s[i], q = s[i + 1]
  // Interpolate where the ramp is spread: along the log for a log ramp.
  const f = r.log ? (Math.log(v) - Math.log(p.v)) / (Math.log(q.v) - Math.log(p.v)) : (v - p.v) / (q.v - p.v)
  const a0 = p.a ?? 1, a1 = q.a ?? 1
  return { rgb: mixRgb(hexRgb(p.c), hexRgb(q.c), f), a: a0 + (a1 - a0) * f }
}

export const RAMP_SIZE = 256

// The ramp as a 256 x 1 texture, premultiplied RGBA (MapLibre's custom layers blend with ONE,
// ONE_MINUS_SRC_ALPHA). Texel k is the colour at rampValue((k + 0.5) / 256).
export function rampTexture(r: Ramp): Uint8Array {
  const out = new Uint8Array(RAMP_SIZE * 4)
  for (let k = 0; k < RAMP_SIZE; k++) {
    const { rgb, a } = colorAt(r, rampValue(r, (k + 0.5) / RAMP_SIZE))
    out[k * 4] = Math.round(rgb[0] * a)
    out[k * 4 + 1] = Math.round(rgb[1] * a)
    out[k * 4 + 2] = Math.round(rgb[2] * a)
    out[k * 4 + 3] = Math.round(a * 255)
  }
  return out
}

export type LegendBox = { v: number; to: number | null; color: string; alpha: number; band?: string }

// The legend's boxes, lowest first: each value with its colour (a banded ramp's box runs to the
// next value). The low end of an absent ramp is a box of its own only when the legend asks.
export function legendBoxes(r: Ramp): LegendBox[] {
  const values = r.legend ?? r.stops.filter((s) => (s.a ?? 1) > 0).map((s) => s.v)
  return values.map((v, i) => {
    const { rgb, a } = colorAt(r, v)
    return { v, to: r.banded ? values[i + 1] ?? null : null, color: hex(rgb), alpha: a, band: r.bands?.[i] }
  })
}

// A CSS gradient of the ramp (for a phone's strip), with each stop's opacity.
export function cssGradient(r: Ramp, direction = "90deg") {
  const parts: string[] = []
  const n = 24
  for (let k = 0; k <= n; k++) {
    const t = k / n
    const { rgb, a } = colorAt(r, rampValue(r, t))
    parts.push(`rgb(${rgb.map((x) => Math.round(x)).join(" ")} / ${a.toFixed(2)}) ${(t * 100).toFixed(1)}%`)
  }
  return `linear-gradient(${direction}, ${parts.join(", ")})`
}
