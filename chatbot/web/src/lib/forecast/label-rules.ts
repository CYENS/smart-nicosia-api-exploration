/* Rules for the values printed on the map (lib/forecast/labels.ts): the lattice they sit on and
   how it thins with zoom, which points print (the sea only for a sea layer), how a flat field is
   kept from becoming wallpaper, how many decimals a number gets, the correction of a temperature
   for the ground's height, and the symbol layout that keeps them off the place names. Pure, for
   Node's tests. */
import { convert, type Unit } from "./units.ts"

// Web Mercator with MapLibre's 512 px tiles: how many pixels a degree of longitude spans.
export function pxPerDegree(zoom: number) {
  return (512 * 2 ** zoom) / 360
}

// The lattice steps, coarse to fine, in degrees; the finest is the model lattice's own.
export const LATTICE_STEPS = [2, 1, 0.5, 0.25, 0.2, 0.1, 0.05]

// The finest step whose numbers stand at least `minPx` apart (about 80 px on a desktop, 100 on a
// phone), so they thin out as the map zooms out and fill in as it zooms in.
export function latticeStep(zoom: number, minPx: number) {
  const ppd = pxPerDegree(zoom)
  let best = LATTICE_STEPS[0]
  for (const s of LATTICE_STEPS) if (s * ppd >= minPx) best = s
  return best
}

export type LatticePoint = { i: number; j: number; lon: number; lat: number }
type Box = [number, number, number, number] // west, south, east, north

// The lattice's points inside the view and the domain, on whole multiples of the step, so a
// number stays on its point while the map pans (at most `max`, the rest left out).
export function latticePoints(view: Box, step: number, domain: Box, max = 800): LatticePoint[] {
  const w = Math.max(view[0], domain[0]), s = Math.max(view[1], domain[1])
  const e = Math.min(view[2], domain[2]), n = Math.min(view[3], domain[3])
  const out: LatticePoint[] = []
  if (!(e >= w && n >= s)) return out
  const i0 = Math.ceil(w / step - 1e-9), i1 = Math.floor(e / step + 1e-9)
  const j0 = Math.ceil(s / step - 1e-9), j1 = Math.floor(n / step + 1e-9)
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (out.length >= max) return out
      out.push({ i, j, lon: Number((i * step).toFixed(6)), lat: Number((j * step).toFixed(6)) })
    }
  }
  return out
}

// A flat field doesn't become wallpaper: where a number's four neighbours all print the same, it
// is left out on every other point, as the dark squares of a chessboard.
export function thinFlat<T extends { i: number; j: number; text: string }>(labels: T[]): T[] {
  const at = new Map(labels.map((l) => [`${l.i},${l.j}`, l.text]))
  return labels.filter((l) => {
    if ((((l.i + l.j) % 2) + 2) % 2 === 0) return true
    const around = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([di, dj]) => at.get(`${l.i + di},${l.j + dj}`))
    return !around.every((t) => t === l.text)
  })
}

// Which points print: for a sea layer only where the model covers it and the ground is sea; for
// the rest wherever the model covers it.
export function keepPoint(seaOnly: boolean, covered: boolean, land: boolean | null) {
  if (!covered) return false
  return !seaOnly || land !== true
}

// The legend's precision: whole degrees and speeds, one decimal more where the numbers in view
// spread over less than 3 of their unit (the sea's temperature reads 19.4 19.8 20.1 rather than
// 19 20 20); waves and rain to a tenth. Beaufort, percentages and the rest stay whole.
export function valueDecimals(unit: Unit, spread: number) {
  if (unit === "m" || unit === "mm" || unit === "mmh") return 1
  if (unit === "c" || unit === "ms" || unit === "kn" || unit === "uv") return spread < 3 ? 1 : 0
  return 0
}

// A number as printed on the map, in the reader's unit, with a true minus sign. Rain of 10 mm or
// more is whole millimetres.
export function valueText(v: number, unit: Unit, decimals: number) {
  const x = convert(v, unit)
  const d = unit === "bft" || ((unit === "mm" || unit === "mmh") && Math.abs(x) >= 10) ? 0 : decimals
  const s = x.toFixed(d)
  const clean = Number(s) === 0 ? (0).toFixed(d) : s
  return clean.replace("-", "−")
}

// A temperature moved from the model's ground to the real ground, over land only, as the server
// (chatbot/fields/downscale.py) and the field's shader do: 6.5 °C for every 1,000 m.
export function lapse(value: number, modelGround: number | null, ground: number | null, land: boolean | null, rate = 0.0065) {
  if (land !== true || modelGround === null || ground === null) return value
  return value + rate * (modelGround - ground)
}

// The values' symbol layer: never over a place name (the base map's labels sit above and are
// placed first, so a number that would cover one is left out), never over each other.
export const VALUE_LAYOUT = {
  "icon-allow-overlap": false,
  "icon-ignore-placement": false,
  "icon-padding": 3,
  "icon-anchor": "center",
  "symbol-placement": "point",
} as const
