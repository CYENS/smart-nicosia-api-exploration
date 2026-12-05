/* The spot table's logic, apart from React so node's test runner reads it: which rows a spot
   has, in which groups, what each cell prints and says, how the keyboard moves through the grid,
   and where now and the clock's moment fall among the columns. */
import { nicosiaWallToDate } from "../../map/sky.ts"
import { agreeExplain, agreeText } from "./agree.ts"
import { breezeSpoken, kite, kiteSpoken, kiteText, RIDER_KG } from "./sport.ts"
import { tideAt, tideMark } from "./tide.ts"
import type { SpotColumn, SpotForecast } from "./types.ts"
import { SPEED_UNITS, UNIT_LABEL, convert, fmtValue, type SpeedUnit } from "../units.ts"

// The wind's unit is the Weather workspace's (lib/forecast/units.ts and its store), one for the
// map, the legend, the probe and this table.
export type WindUnit = SpeedUnit

export function windText(ms: number | null | undefined, unit: WindUnit): string {
  return ms === null || ms === undefined ? "" : fmtValue(convert(ms, unit), unit, { fine: true })
}

export function unitLabel(unit: WindUnit) {
  return UNIT_LABEL[unit]
}

function windSpoken(ms: number | null, unit: WindUnit) {
  if (unit === "bft") return `force ${windText(ms, unit)}`
  return `${windText(ms, unit)} ${SPEED_UNITS.find((u) => u.id === unit)?.long ?? "metres a second"}`
}

export type GroupId = "wind" | "air" | "sky" | "sea" | "dust" | "astro"
export type RowKind =
  | "arrow" | "wind" | "gust" | "temp" | "feels" | "water" | "sky" | "clouds" | "rain" | "chance" | "snow"
  | "waves" | "wave_hp" | "swell" | "uv" | "dust" | "pm10" | "sun" | "moon"
  | "kite" | "breeze" | "tide" | "cmp"
export type CmpQuantity = "wind" | "gust" | "temp" | "rain"

// A row. Compared models are rows of kind "cmp", one per model in a block per quantity: `id`
// tells them apart, `first` opens a block, `mine` is the reader's own model.
export type RowDef = {
  key: RowKind; group: GroupId; label: string; short: string; unit?: string; daily?: boolean
  id?: string; quantity?: CmpQuantity; model?: string; modelLabel?: string; first?: boolean; mine?: boolean
}
export const rowKey = (r: RowDef) => r.id ?? r.key
export type RowOptions = { compare?: boolean; sport?: boolean }
export type CellOptions = { kg?: number }

export const GROUPS: { id: GroupId; label: string }[] = [
  { id: "wind", label: "Wind" }, { id: "air", label: "Air" }, { id: "sky", label: "Sky" },
  { id: "sea", label: "Sea" }, { id: "dust", label: "Dust and UV" }, { id: "astro", label: "Sun and moon" },
]

export type Widths = Record<1 | 3, number>
export const COL_W: Widths = { 1: 32, 3: 40 }
export const COL_W_WIDE: Widths = { 1: 24, 3: 30 } // the wide view: five days of 3 hour columns in 1,200 px
export const LABEL_W = 76
export const LABEL_W_PHONE = 64
export const LABEL_W_COMPARE = 112 // room for "Gusts" and "ICON-EU" side by side
export const LABEL_W_COMPARE_PHONE = 96
export const ROW_H = 28
const HOUR = 3600e3

const anyValue = (xs: (number | null)[] | undefined, more = -Infinity) => !!xs?.some((v) => v !== null && v > more)

// A block of rows, one per model, for a quantity: the models in a fixed order, the reader's marked.
function block(spot: Partial<Pick<SpotForecast, "compare" | "model">>, base: RowDef, quantity: CmpQuantity): RowDef[] {
  const models = spot.compare?.models ?? []
  return models.map((m, k) => ({
    ...base, key: "cmp" as const, id: `cmp-${quantity}-${m.id}`, quantity, model: m.id, modelLabel: m.short,
    first: k === 0, mine: m.id === spot.model?.id,
  }))
}

// The rows this spot has, in order. Sea rows only where the sea was read; rain chance and snow
// only where a model gives them. Comparing, the wind, gusts, temperature and rain are a block of
// rows each, one per model; with the sport rows, the kite size and the sea breeze follow the
// gusts; near a tide gauge, the tide follows the sea.
export function rowsFor(spot: Pick<SpotForecast, "rows" | "has" | "coastal" | "days"> & Partial<Pick<SpotForecast, "compare" | "model" | "sport" | "tide">>,
  unit: WindUnit, opts: RowOptions = {}): RowDef[] {
  const r = spot.rows
  const u = unitLabel(unit)
  const cmp = !!opts.compare && (spot.compare?.models.length ?? 0) >= 2
  const one = (row: RowDef, q: CmpQuantity) => (cmp ? block(spot, row, q) : [row])
  const out: RowDef[] = [
    { key: "arrow", group: "wind", label: "Direction", short: "From" },
    ...one({ key: "wind", group: "wind", label: "Wind", short: "Wind", unit: u }, "wind"),
    ...one({ key: "gust", group: "wind", label: "Gusts", short: "Gusts", unit: u }, "gust"),
  ]
  if (opts.sport && spot.sport) {
    out.push({ key: "kite", group: "wind", label: "Kite size", short: "Kite", unit: "m²" },
      { key: "breeze", group: "wind", label: "Sea breeze", short: "Breeze" })
  }
  out.push(...one({ key: "temp", group: "air", label: "Temperature", short: "Temp", unit: "°C" }, "temp"),
    { key: "feels", group: "air", label: "Feels like", short: "Feels", unit: "°C" })
  if (spot.has.sea && spot.days.some((d) => d.water_c !== null)) {
    out.push({ key: "water", group: "air", label: "Water", short: "Water", unit: "°C", daily: true })
  }
  out.push({ key: "sky", group: "sky", label: "Sky", short: "Sky" },
    { key: "clouds", group: "sky", label: "Clouds", short: "Clouds" },
    ...one({ key: "rain", group: "sky", label: "Rain", short: "Rain", unit: "mm" }, "rain"))
  if (anyValue(r.rain_chance)) out.push({ key: "chance", group: "sky", label: "Rain chance", short: "Chance", unit: "%" })
  if (anyValue(r.snow, 0)) out.push({ key: "snow", group: "sky", label: "Snow", short: "Snow", unit: "cm" })
  if (spot.has.sea) {
    out.push({ key: "waves", group: "sea", label: "Waves", short: "Waves" },
      { key: "wave_hp", group: "sea", label: "Height, period", short: "m, s" })
    if (anyValue(r.swell_h)) out.push({ key: "swell", group: "sea", label: "Swell", short: "Swell", unit: "m" })
  }
  if (spot.tide?.ahead?.length) out.push({ key: "tide", group: "sea", label: "Tide", short: "Tide", unit: "m" })
  if (spot.has.air) {
    out.push({ key: "uv", group: "dust", label: "UV index", short: "UV" },
      { key: "dust", group: "dust", label: "Dust", short: "Dust", unit: "µg/m³" },
      { key: "pm10", group: "dust", label: "PM10", short: "PM10", unit: "µg/m³" })
  }
  out.push({ key: "sun", group: "astro", label: "Sun", short: "Sun", daily: true },
    { key: "moon", group: "astro", label: "Moon", short: "Moon", daily: true })
  return out
}

// Groups other than wind start closed on a phone.
export function defaultOpen(phone: boolean): Record<GroupId, boolean> {
  return { wind: true, air: !phone, sky: !phone, sea: !phone, dust: false, astro: !phone }
}

// -- words ------------------------------------------------------------------------------------------

const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]
const COMPASS_SHORT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]

export function compass(deg: number) {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]
}

export function compassShort(deg: number) {
  return COMPASS_SHORT[Math.round((((deg % 360) + 360) % 360) / 45) % 8]
}

// Wind, waves and swell are given as where they come from; the arrow points where they go.
export function downwind(fromDeg: number) {
  return (fromDeg + 180) % 360
}

const WMO: Record<number, string> = {
  0: "clear", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "rime fog",
  51: "light drizzle", 53: "drizzle", 55: "dense drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "light showers", 81: "showers",
  82: "violent showers", 85: "snow showers", 86: "heavy snow showers", 95: "thunderstorm",
  96: "thunderstorm with hail", 99: "thunderstorm with heavy hail",
}

export type SkyKind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "showers" | "thunder" | "snow"

export function skyKind(code: number | null, cloud: number | null): SkyKind {
  if (code === null) return cloud === null ? "partly" : cloud > 80 ? "cloudy" : cloud > 25 ? "partly" : "clear"
  if (code >= 95) return "thunder"
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow"
  if (code >= 80) return "showers"
  if (code >= 61) return "rain"
  if (code >= 51) return "drizzle"
  if (code === 45 || code === 48) return "fog"
  if (code === 3) return "cloudy"
  if (code === 2 || code === 1) return code === 1 && (cloud ?? 0) < 25 ? "clear" : "partly"
  return "clear"
}

export function skyWord(code: number | null, cloud: number | null) {
  if (code !== null && WMO[code]) return WMO[code]
  return skyKind(code, cloud) === "cloudy" ? "cloudy" : skyKind(code, cloud) === "partly" ? "partly cloudy" : "clear"
}

// -- time -------------------------------------------------------------------------------------------

export function weekdayOf(wall: string, long = true) {
  return new Date(`${wall.slice(0, 10)}T12:00Z`).toLocaleDateString("en-GB", { weekday: long ? "long" : "short", timeZone: "UTC" })
}

export function hourOf(wall: string) {
  return wall.slice(11, 13)
}

// Nicosia wall time -> epoch ms.
export function wallToMs(wall: string) {
  return nicosiaWallToDate(wall.slice(0, 16)).getTime()
}

// A chart's `_t` (Nicosia wall time read as browser-local ms, as Vega reads times) -> epoch ms.
export function instantOfWallMs(v: number) {
  const d = new Date(v)
  const p = (n: number) => String(n).padStart(2, "0")
  return wallToMs(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`)
}

// The column a moment falls in: the last one at or before it, while the next hasn't begun. Past
// the last column by more than its span, none.
export function columnAt(columns: SpotColumn[], t: number): number | null {
  if (!columns.length || t < columns[0].ms) return null
  for (let i = 0; i < columns.length; i++) {
    const next = i + 1 < columns.length ? columns[i + 1].ms : columns[i].ms + columns[i].span_h * HOUR
    if (t < next) return i
  }
  return null
}

export function widthOf(c: SpotColumn, w: Widths = COL_W) {
  return w[c.span_h]
}

// Left edge of each column (after the label column).
export function lefts(columns: SpotColumn[], w: Widths = COL_W) {
  const out: number[] = []
  let x = 0
  for (const c of columns) {
    out.push(x)
    x += widthOf(c, w)
  }
  return out
}

// Where a moment falls across the columns, in px from the first column's left edge.
export function xOf(columns: SpotColumn[], t: number, w: Widths = COL_W): number | null {
  const i = columnAt(columns, t)
  if (i === null) return null
  const ls = lefts(columns, w)
  const start = columns[i].ms
  const end = i + 1 < columns.length ? columns[i + 1].ms : start + columns[i].span_h * HOUR
  return ls[i] + ((t - start) / (end - start)) * widthOf(columns[i], w)
}

// The first column of each day, for Page Up and Page Down and the day headers.
export function dayStarts(columns: SpotColumn[]) {
  return columns.map((c, i) => (i === 0 || columns[i - 1].day !== c.day ? i : -1)).filter((i) => i >= 0)
}

// The middle column of a column's day (where a daily value is printed).
export function dayMiddle(columns: SpotColumn[], i: number) {
  const day = columns[i].day
  const idx = columns.map((c, k) => (c.day === day ? k : -1)).filter((k) => k >= 0)
  return idx[Math.floor((idx.length - 1) / 2)]
}

// -- cells ------------------------------------------------------------------------------------------

const num = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined ? "" : (Math.round(v * 10 ** digits) / 10 ** digits + 0).toLocaleString("en-GB", { maximumFractionDigits: digits }) // + 0: never "-0"

// A compared model's value at a column.
export function cmpValue(row: RowDef, spot: SpotForecast, i: number): number | null {
  if (!row.model || !row.quantity) return null
  return spot.compare?.rows[row.model]?.[row.quantity]?.[i] ?? null
}

// The kite at a column for the rider's weight.
export function kiteAt(spot: SpotForecast, i: number, kg = RIDER_KG) {
  const r = spot.rows
  return kite(r.wind[i], r.gust[i], kg, r.wind_dir[i], spot.sport?.faces ?? null)
}

// What a cell prints.
export function cellText(row: RowDef, spot: SpotForecast, i: number, unit: WindUnit, opts: CellOptions = {}): string {
  const r = spot.rows
  const day = spot.days.find((d) => d.date === spot.columns[i].day)
  switch (row.key) {
    case "cmp": {
      const v = cmpValue(row, spot, i)
      if (v === null) return ""
      if (row.quantity === "temp") return fmtValue(v, "c")
      if (row.quantity === "rain") return v >= 0.1 ? num(v, v < 10 ? 1 : 0) : ""
      return windText(v, unit)
    }
    case "kite": return kiteText(kiteAt(spot, i, opts.kg))
    case "breeze": return ""
    case "tide": return ""
    case "wind": return windText(r.wind[i], unit)
    case "gust": return windText(r.gust[i], unit)
    case "temp": return r.temp[i] === null ? "" : fmtValue(r.temp[i]!, "c")
    case "feels": return r.feels[i] === null ? "" : fmtValue(r.feels[i]!, "c")
    case "water": return dayMiddle(spot.columns, i) === i && day?.water_c != null ? num(day.water_c, 1) : ""
    case "rain": return r.rain[i] !== null && r.rain[i]! >= 0.1 ? num(r.rain[i], r.rain[i]! < 10 ? 1 : 0) : ""
    case "chance": return r.rain_chance[i] !== null ? num(r.rain_chance[i]) : ""
    case "snow": return r.snow[i] ? num(r.snow[i], 1) : ""
    case "wave_hp": return r.wave_h[i] !== null ? `${num(r.wave_h[i], 1)}\n${num(r.wave_t[i])}` : ""
    case "swell": return r.swell_h[i] !== null ? num(r.swell_h[i], 1) : ""
    case "uv": return r.uv[i] !== null ? num(r.uv[i]) : ""
    case "dust": return r.dust[i] !== null ? num(r.dust[i]) : ""
    case "pm10": return r.pm10[i] !== null ? num(r.pm10[i]) : ""
    case "sun": return dayMiddle(spot.columns, i) === i && day ? `${day.sunrise ?? ""}\n${day.sunset ?? ""}` : ""
    case "moon": return dayMiddle(spot.columns, i) === i && day ? `${Math.round(day.moon.lit * 100)}%` : ""
    default: return ""
  }
}

// What a cell says to a screen reader: the column's day and time, then the row in words.
export function cellSpoken(row: RowDef, spot: SpotForecast, i: number, unit: WindUnit, opts: CellOptions = {}): string {
  const c = spot.columns[i]
  const r = spot.rows
  const when = `${weekdayOf(c.t)} ${c.t.slice(11, 16)}`
  const day = spot.days.find((d) => d.date === c.day)
  const missing = `${when}, ${row.label.toLowerCase()} not given by ${spot.model.label}`
  const from = (deg: number | null) => (deg === null ? "" : ` from the ${compass(deg)}`)
  switch (row.key) {
    case "cmp": {
      const who = `${row.modelLabel}${row.mine ? ", your model" : ""}`
      const v = cmpValue(row, spot, i)
      if (v === null) return `${when}, ${who}, ${row.label.toLowerCase()} not given`
      const dir = spot.compare?.rows[row.model!]?.dir[i] ?? null
      if (row.quantity === "wind") return `${when}, ${who}, wind ${windSpoken(v, unit)}${from(dir)}`
      if (row.quantity === "gust") return `${when}, ${who}, gusts ${windSpoken(v, unit)}`
      if (row.quantity === "temp") return `${when}, ${who}, ${num(v)} °C`
      return v >= 0.1 ? `${when}, ${who}, rain ${num(v, 1)} mm` : `${when}, ${who}, dry`
    }
    case "kite": {
      const kg = opts.kg ?? RIDER_KG
      return r.wind[i] === null ? missing : `${when}, ${kiteSpoken(kiteAt(spot, i, kg), kg)}`
    }
    case "breeze": {
      const level = spot.sport?.breeze.levels[i]
      const span = day ? spot.sport?.breeze.days[day.date]?.words : null
      return `${when}, ${breezeSpoken(level)}${span ? `. ${span}` : ""}`
    }
    case "tide": {
      const v = spot.tide ? tideAt(spot.tide, c.ms) : null
      if (v === null) return `${when}, no tide modelled`
      const mark = spot.tide ? tideMark(spot.tide, c.ms, c.span_h) : null
      return `${when}, sea level ${num(Math.abs(v), 2)} m ${v >= 0 ? "above" : "below"} its mean, modelled` +
        (mark ? `, ${mark.kind} water about ${mark.t.slice(11, 16)}` : "")
    }
    case "arrow":
      return r.wind_dir[i] === null ? missing : `${when}, wind from the ${compass(r.wind_dir[i]!)}, ${r.wind_dir[i]}°`
    case "wind":
    case "gust":
      if (r.wind[i] === null) return missing
      return `${when}, wind ${windSpoken(r.wind[i], unit)}${from(r.wind_dir[i])}` +
        (r.gust[i] !== null ? `, gusts ${windText(r.gust[i], unit)}` : "")
    case "temp": return r.temp[i] === null ? missing : `${when}, ${num(r.temp[i])} °C`
    case "feels": return r.feels[i] === null ? missing : `${when}, feels like ${num(r.feels[i])} °C`
    case "water": return day?.water_c == null ? missing : `${weekdayOf(c.t)}, the sea ${num(day.water_c, 1)} °C`
    case "sky": return `${when}, ${skyWord(r.code[i], r.cloud[i])}${c.night ? ", night" : ""}`
    case "clouds":
      return r.cloud[i] === null ? missing :
        `${when}, cloud ${r.cloud[i]}%: low ${r.cloud_low[i] ?? "unknown"}%, middle ${r.cloud_mid[i] ?? "unknown"}%, high ${r.cloud_high[i] ?? "unknown"}%`
    case "rain":
      if (r.rain[i] === null) return missing
      return r.rain[i]! >= 0.1 ? `${when}, rain ${num(r.rain[i], 1)} mm in ${c.span_h === 1 ? "the hour" : "the 3 hours"} before` : `${when}, dry`
    case "chance": return r.rain_chance[i] === null ? missing : `${when}, rain chance ${r.rain_chance[i]}%`
    case "snow": return `${when}, snow ${num(r.snow[i] ?? 0, 1)} cm`
    case "waves":
    case "wave_hp":
      return r.wave_h[i] === null ? `${when}, no wave forecast` :
        `${when}, waves ${num(r.wave_h[i], 1)} m every ${num(r.wave_t[i])} seconds${from(r.wave_dir[i])}`
    case "swell":
      return r.swell_h[i] === null ? `${when}, no swell forecast` :
        `${when}, swell ${num(r.swell_h[i], 1)} m every ${num(r.swell_t[i])} seconds${from(r.swell_dir[i])}`
    case "uv": return r.uv[i] === null ? missing : `${when}, UV index ${num(r.uv[i])}`
    case "dust": return r.dust[i] === null ? missing : `${when}, dust ${num(r.dust[i])} micrograms per cubic metre`
    case "pm10": return r.pm10[i] === null ? missing : `${when}, PM10 ${num(r.pm10[i])} micrograms per cubic metre`
    case "sun": return day ? `${weekdayOf(c.t)}, sunrise ${day.sunrise}, sunset ${day.sunset}` : missing
    case "moon":
      return day ? `${weekdayOf(c.t)}, ${day.moon.name.toLowerCase()}, ${Math.round(day.moon.lit * 100)}% lit` +
        `${day.moon.moonrise ? `, rises ${day.moon.moonrise}` : ""}${day.moon.moonset ? `, sets ${day.moon.moonset}` : ""}` : missing
  }
}

// A column in one line, for the readout under the table.
export function columnLine(spot: SpotForecast, i: number, unit: WindUnit): string {
  const c = spot.columns[i]
  const r = spot.rows
  const bits = [`${weekdayOf(c.t, false)} ${c.t.slice(8, 10).replace(/^0/, "")} ${c.t.slice(11, 16)}`]
  if (r.temp[i] !== null) bits.push(`${num(r.temp[i])} °C`)
  if (r.wind[i] !== null) {
    bits.push(`wind ${windText(r.wind[i], unit)} ${unitLabel(unit)}${r.wind_dir[i] !== null ? ` from the ${compass(r.wind_dir[i]!)}` : ""}` +
      (r.gust[i] !== null ? `, gusts ${windText(r.gust[i], unit)}` : ""))
  }
  bits.push(r.rain[i] !== null && r.rain[i]! >= 0.1 ? `rain ${num(r.rain[i], 1)} mm` : skyWord(r.code[i], r.cloud[i]))
  if (r.wave_h[i] !== null) bits.push(`waves ${num(r.wave_h[i], 1)} m`)
  return bits.join(", ")
}

// Gusts well above the mean get a mark.
export function gusty(wind: number | null, gust: number | null) {
  return wind !== null && gust !== null && wind >= 2 && gust >= 1.5 * wind
}

// A rain bar's height as a share of the cell (0 to 1): what a column could hold, 10 mm, on a
// square-root scale so a light shower still shows.
export function rainShare(mm: number | null) {
  if (mm === null || mm < 0.1) return 0
  return Math.min(1, Math.sqrt(mm / 10))
}

// A wave bar's height as a share of the cell, 0 to 3 m.
export function waveShare(m: number | null) {
  if (m === null) return 0
  return Math.max(0.06, Math.min(1, m / 3))
}

// -- the keyboard -----------------------------------------------------------------------------------

export type GridRow = { kind: "days" } | { kind: "group"; group: GroupId } | { kind: "row"; row: RowDef }
export type Pos = { r: number; c: number }

// The first column of the day a column falls in.
export function dayStartOf(starts: number[], c: number) {
  return [...starts].reverse().find((s) => s <= c) ?? 0
}

// Where a key moves the focus to in the grid (WAI-ARIA grid pattern): arrows by one, Home and End
// to the row's ends (with Ctrl, the grid's), Page Up and Page Down by a day. A group's header row
// is one cell; leaving it, the column is kept. Null for keys the grid doesn't move on.
// The day headers' row moves a day at a time; leaving it down, the column is kept.
export function move(pos: Pos, key: string, ctrl: boolean, rows: GridRow[], cols: number, starts: number[]): Pos | null {
  const last = cols - 1
  const clampC = (c: number) => Math.max(0, Math.min(last, c))
  if (rows[pos.r]?.kind === "days" && !(ctrl && (key === "Home" || key === "End"))) {
    const cur = dayStartOf(starts, pos.c)
    switch (key) {
      case "ArrowRight": case "PageDown": return { r: pos.r, c: starts.find((s) => s > cur) ?? cur }
      case "ArrowLeft": case "PageUp": return { r: pos.r, c: [...starts].reverse().find((s) => s < cur) ?? cur }
      case "Home": return { r: pos.r, c: 0 }
      case "End": return { r: pos.r, c: starts[starts.length - 1] ?? 0 }
      case "ArrowDown": return { r: Math.min(rows.length - 1, pos.r + 1), c: pos.c }
      case "ArrowUp": return { r: pos.r, c: pos.c }
      default: return null
    }
  }
  switch (key) {
    case "ArrowRight": return { r: pos.r, c: clampC(pos.c + 1) }
    case "ArrowLeft": return { r: pos.r, c: clampC(pos.c - 1) }
    case "ArrowDown": return { r: Math.min(rows.length - 1, pos.r + 1), c: pos.c }
    case "ArrowUp": return { r: Math.max(0, pos.r - 1), c: pos.c }
    case "Home": return ctrl ? { r: 0, c: 0 } : { r: pos.r, c: 0 }
    case "End": return ctrl ? { r: rows.length - 1, c: last } : { r: pos.r, c: last }
    case "PageDown": {
      const next = starts.find((s) => s > pos.c)
      return { r: pos.r, c: next ?? last }
    }
    case "PageUp": {
      const prev = [...starts].reverse().find((s) => s < pos.c)
      return { r: pos.r, c: prev ?? 0 }
    }
    default: return null
  }
}

// A day in one line, for the readout when its header has the focus: the badge's reasons, and
// the sea breeze's span with the sport rows on.
export function dayLine(spot: SpotForecast, c: number, unit: WindUnit, sport = false): string {
  const day = spot.days.find((d) => d.date === spot.columns[c]?.day)
  if (!day) return ""
  const bits = [agreeExplain(day.agree, unit, day.label)]
  const breeze = sport ? spot.sport?.breeze.days[day.date]?.words : null
  if (breeze) bits.push(`${breeze}.`)
  return bits.join(" ")
}

// The day header's words for a screen reader.
export function daySpoken(spot: SpotForecast, date: string, unit: WindUnit): string {
  const day = spot.days.find((d) => d.date === date)
  if (!day) return ""
  const badge = agreeText(day.agree, unit)
  return `${weekdayOf(`${date}T12:00`)} ${day.label.split(" ").slice(1).join(" ")}, sunrise ${day.sunrise}, sunset ${day.sunset}` +
    (badge ? `. ${badge}. Enter explains` : "")
}
