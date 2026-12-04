/* Rules for the measured stations over the forecast (lib/forecast/stations.ts): what each mark
   says and its spoken label, which marks show when they crowd, where the arrow keys go, and
   what the moment means for a measurement (now, a past hour the memory holds, or the future,
   which nobody has measured). Pure, for Node's tests. */
import { compassPoint, convert, UNIT_LABEL, type SpeedUnit } from "./units.ts"

export type StationReading = { value: number; unit?: string; age_min?: number; as_of?: string }
export type Station = {
  id: string
  name: string
  lat: number
  lon: number
  known: boolean
  readings: Record<string, StationReading>
  age_min?: number | null
}

export type StationMark = {
  id: string
  name: string
  lon: number
  lat: number
  temp: number | null // °C
  wind: number | null // m/s
  from: number | null // degrees, where the wind comes from
  toward: number | null // degrees, where the arrow points
  age: number | null // minutes
  asOf: string | null // the reading's time in Nicosia, "15:20"
}

export function markOf(s: Station): StationMark {
  const r = s.readings ?? {}
  const num = (k: string) => (typeof r[k]?.value === "number" ? r[k].value : null)
  const from = num("wind_from_deg")
  const wind = num("wind_ms")
  return {
    id: s.id, name: s.name, lon: s.lon, lat: s.lat, temp: num("temperature_c"), wind,
    from, toward: from === null || wind === null || wind < 0.3 ? null : (from + 180) % 360,
    age: s.age_min ?? r.temperature_c?.age_min ?? r.wind_ms?.age_min ?? null,
    asOf: (r.temperature_c?.as_of ?? r.wind_ms?.as_of)?.slice(11, 16) ?? null,
  }
}

export type When = "live" | "past" | "future"

// What the moment is to a measurement: the live moment (the clock following now), a past moment
// (the memory's), or the future, where the stations show only where they stand.
export function whenOf(at: number | null, now: number): When {
  if (at === null || Math.abs(at - now) < 5 * 60e3) return "live"
  return at > now ? "future" : "past"
}

export type Look = "full" | "quiet"

// How a mark is drawn. With a measurement: an arrow disc and the figures. With none (the future,
// or a station that had nothing then): a small quiet dot, so the forecast field and the values
// on the map stay readable through and around it. Either way the mark is a button at least
// HIT_PX across, and a focused quiet mark grows back to the disc so its ring has something to sit on.
export function markLook(m: StationMark, when: When): Look {
  return when === "future" || (m.temp === null && m.wind === null) ? "quiet" : "full"
}

export const QUIET_DOT_PX = 6
export const HIT_PX = 24

// The quiet dot: ink at about 45 % with a hairline night ring, so it reads on a pale field and a
// dark one, on the Night and the Day base map.
export const QUIET_DOT = { fill: "rgba(228,235,244,0.45)", ring: "rgba(14,24,40,0.7)" }

// How far apart marks must stand to show: the disc and its figures need more room than a dot,
// whose hit areas only must not overlap.
export function crowdGap(looks: Look[]) {
  return looks.length && looks.every((l) => l === "quiet") ? HIT_PX + 2 : 36
}

const fmt = (v: number, d: number) => v.toFixed(d).replace("-", "−")

// The figures on the mark: the temperature, and over the wind layer the wind in its unit.
export function markText(m: StationMark, unit: SpeedUnit, windLayer: boolean) {
  const t = m.temp === null ? null : `${fmt(m.temp, 0)}°`
  let w: string | null = null
  if (windLayer && m.wind !== null) {
    const v = convert(m.wind, unit)
    w = unit === "bft" ? String(v) : fmt(v, v < 10 && unit !== "kmh" ? 1 : 0)
  }
  return { temp: t, wind: w }
}

function ago(min: number | null) {
  if (min === null) return ""
  if (min < 2) return ", just now"
  if (min < 90) return `, ${min} minutes ago`
  return `, ${Math.round(min / 60)} hours ago`
}

// What a mark says to a screen reader (and in its tooltip).
export function markLabel(m: StationMark, unit: SpeedUnit, when: When) {
  if (when === "future") return `${m.name}, weather station. Not measured yet: this moment is in the future. Open the station`
  const parts: string[] = []
  if (m.temp !== null) parts.push(`${fmt(m.temp, 1)} °C`)
  if (m.wind !== null) {
    const w = convert(m.wind, unit)
    parts.push(`wind ${unit === "bft" ? `force ${w}` : `${fmt(w, w < 10 ? 1 : 0)} ${UNIT_LABEL[unit]}`}${m.from !== null && m.wind >= 0.3 ? ` from the ${compassPoint(m.from)}` : ""}`)
  }
  const said = !parts.length ? (when === "past" ? "nothing measured then" : "no reading yet")
    : when === "past" && m.asOf ? `measured ${parts.join(", ")} at ${m.asOf}` : `measured ${parts.join(", ")}${ago(m.age)}`
  return `${m.name}, weather station: ${said}. Open the station`
}

export type Placed = { id: string; x: number; y: number; priority: number }

// Which marks show when they crowd: the most telling first (those with a reading, then by
// priority), each kept only if no kept mark is within `minPx`.
export function declutter(marks: Placed[], minPx: number): Set<string> {
  const kept: Placed[] = []
  for (const m of [...marks].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))) {
    if (kept.every((k) => Math.hypot(k.x - m.x, k.y - m.y) >= minPx)) kept.push(m)
  }
  return new Set(kept.map((k) => k.id))
}

export type Direction = "left" | "right" | "up" | "down"

// Where an arrow key goes from a mark: the nearest mark that way, within 60 degrees of the
// arrow's direction, the sideways distance counted double; null when there is none.
export function nextMark(marks: { id: string; x: number; y: number }[], from: string, dir: Direction): string | null {
  const a = marks.find((m) => m.id === from)
  if (!a) return marks[0]?.id ?? null
  let best: string | null = null, score = Infinity
  for (const m of marks) {
    if (m.id === from) continue
    const dx = m.x - a.x, dy = m.y - a.y
    const along = dir === "right" ? dx : dir === "left" ? -dx : dir === "down" ? dy : -dy
    const side = dir === "right" || dir === "left" ? Math.abs(dy) : Math.abs(dx)
    if (along <= 0 || side > along * Math.tan((60 * Math.PI) / 180)) continue
    const s = along + 2 * side
    if (s < score) { score = s; best = m.id }
  }
  return best
}

// The order Home and End go by: west to east, then north to south.
export function readingOrder<T extends { lon: number; lat: number }>(marks: T[]): T[] {
  return [...marks].sort((a, b) => a.lon - b.lon || b.lat - a.lat)
}
