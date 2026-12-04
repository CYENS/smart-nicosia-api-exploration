/* Units for the forecast's numbers: the quantity each layer measures, the units a reader can
   choose for it (only wind has a choice: m/s, knots, Beaufort, km/h), and how a value is printed
   in each. Cyprus defaults: m/s, °C, mm, hPa, m, 24 hour time. Pure, for Node's tests. */

export type Quantity =
  | "speed" | "temperature" | "rain_rate" | "rain_total" | "percent" | "height" | "concentration" | "uv" | "energy"

export type SpeedUnit = "ms" | "kn" | "bft" | "kmh"
export type Unit = SpeedUnit | "c" | "mmh" | "mm" | "pct" | "m" | "ugm3" | "uv" | "jkg"

export const SPEED_UNITS: { id: SpeedUnit; label: string; long: string }[] = [
  { id: "ms", label: "m/s", long: "metres a second" },
  { id: "kn", label: "kn", long: "knots" },
  { id: "bft", label: "Bft", long: "Beaufort" },
  { id: "kmh", label: "km/h", long: "kilometres an hour" },
]

const BASE: Record<Quantity, Unit> = {
  speed: "ms", temperature: "c", rain_rate: "mmh", rain_total: "mm", percent: "pct", height: "m",
  concentration: "ugm3", uv: "uv", energy: "jkg",
}

export function unitsFor(q: Quantity): Unit[] {
  return q === "speed" ? SPEED_UNITS.map((u) => u.id) : [BASE[q]]
}

export function baseUnit(q: Quantity): Unit {
  return BASE[q]
}

export const UNIT_LABEL: Record<Unit, string> = {
  ms: "m/s", kn: "kn", bft: "Bft", kmh: "km/h", c: "°C", mmh: "mm/h", mm: "mm", pct: "%", m: "m",
  ugm3: "µg/m³", uv: "UV index", jkg: "J/kg",
}

// The upper bounds of Beaufort forces 0 to 11, in m/s (force 12 is 32.7 and over).
export const BEAUFORT_MS = [0.5, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7]
export const BEAUFORT_NAMES = [
  "Calm", "Light air", "Light breeze", "Gentle breeze", "Moderate breeze", "Fresh breeze", "Strong breeze",
  "Near gale", "Gale", "Strong gale", "Storm", "Violent storm", "Hurricane force",
]

export function beaufort(ms: number) {
  const i = BEAUFORT_MS.findIndex((b) => ms < b)
  return i < 0 ? 12 : i
}

// A value in the quantity's base unit, in the unit asked for.
export function convert(v: number, to: Unit): number {
  switch (to) {
    case "kn": return v * 1.943844
    case "kmh": return v * 3.6
    case "bft": return beaufort(v)
    default: return v
  }
}

// The other way, for a legend in knots whose boxes sit at the ramp's own values.
export function toBase(v: number, from: Unit): number {
  switch (from) {
    case "kn": return v / 1.943844
    case "kmh": return v / 3.6
    case "bft": return v <= 0 ? 0 : BEAUFORT_MS[Math.min(11, v - 1)]
    default: return v
  }
}

// How many decimals a number deserves: a readout is finer than a legend's box.
function decimals(v: number, unit: Unit, fine: boolean) {
  const a = Math.abs(v)
  switch (unit) {
    case "bft": case "pct": case "jkg": case "kmh": return 0
    case "ms": case "kn": return fine && a < 10 ? 1 : 0
    case "c": return fine ? 1 : 0
    case "mmh": case "mm": return a < 1 ? 1 : fine && a < 10 ? 1 : 0
    case "m": return a < 10 ? 1 : 0
    case "ugm3": return 0
    case "uv": return fine && a < 10 ? 1 : 0
  }
}

// A number as printed: tabular figures in the page's readout font do the rest. The minus is a
// true minus sign.
export function fmtValue(v: number, unit: Unit, opts: { fine?: boolean } = {}) {
  const d = decimals(v, unit, !!opts.fine)
  const s = v.toFixed(d)
  const clean = Number(s) === 0 ? (0).toFixed(d) : s
  return clean.replace("-", "−")
}

// A base value printed in the reader's unit, with the unit.
export function fmtWithUnit(v: number, unit: Unit, opts: { fine?: boolean } = {}) {
  const n = fmtValue(convert(v, unit), unit, opts)
  if (unit === "bft") return `Force ${n}`
  if (unit === "uv") return `UV ${n}`
  return `${n} ${UNIT_LABEL[unit]}`.replace(" %", "%").replace(" °C", " °C")
}

// Compass points, for a wind's direction: "from the north-west".
export function compassPoint(deg: number) {
  return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round((((deg % 360) + 360) % 360) / 45) % 8]
}

// The direction a vector comes from, in degrees (meteorological: 0 is a wind from the north).
export function fromDirection(u: number, v: number) {
  return (Math.atan2(-u, -v) * 180) / Math.PI + (Math.atan2(-u, -v) < 0 ? 360 : 0)
}
