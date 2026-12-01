/* Pure utilities for reading timestamps from charts and custom visuals and stepping or
   wheel-scrolling cleanly across them. */
import { nicosiaWallToDate } from "@/lib/map/sky"

/* eslint-disable @typescript-eslint/no-explicit-any */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:[+-]\d{2}:?\d{2}|Z)?$/i
const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/
const INT_HOUR_STR_RE = /^\d{1,2}$/
const TIME_FIELDS = ["hour", "time", "ts", "timestamp", "bucket", "day", "date"]
const HOUR_OF_DAY_FIELDS = ["hr", "hour", "hour_of_day", "h"]

export type TimeExtractOpts = { title?: string; refDay?: string; now?: number }

/** Format a UTC instant as `YYYY-MM-DD` in Nicosia wall clock time. */
export function nicosiaDayOf(t: number): string {
  return new Date(t).toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
}

/** Return Nicosia hour-of-day in [0, 24) as a fractional number for a UTC instant. */
export function nicosiaHourOf(t: number): number {
  const s = new Date(t).toLocaleString("sv-SE", { timeZone: "Asia/Nicosia", hourCycle: "h23" })
  const hh = Number(s.slice(11, 13))
  const mm = Number(s.slice(14, 16))
  return hh + mm / 60
}

/** Resolve the reference local YYYY-MM-DD day for hour-only (`0..23` / `HH:MM`) series. */
export function resolveReferenceDay(opts?: TimeExtractOpts): string {
  if (opts?.refDay && ISO_DATE_RE.test(opts.refDay)) return opts.refDay
  const dateInTitle = opts?.title?.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1]
  if (dateInTitle) return dateInTitle
  const now = opts?.now ?? Date.now()
  if (opts?.title && /\byesterday\b/i.test(opts.title)) return nicosiaDayOf(now - 24 * 3600e3)
  return nicosiaDayOf(now)
}

/** Parse an ISO Nicosia date or wall-clock datetime into UTC epoch milliseconds, or null. */
export function parsePlotInstant(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 1e11) return value
  if (typeof value !== "string") return null
  const s = value.trim()
  if (ISO_DATE_RE.test(s)) {
    const t = nicosiaWallToDate(`${s}T00:00`).getTime()
    return Number.isFinite(t) ? t : null
  }
  if (!ISO_DATETIME_RE.test(s)) return null
  // Explicit timezone offsets parse directly; bare wall timestamps are Nicosia local time.
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const t = Date.parse(s)
    return Number.isFinite(t) ? t : null
  }
  const normalized = s.replace(" ", "T").slice(0, 16)
  const t = nicosiaWallToDate(normalized).getTime()
  return Number.isFinite(t) ? t : null
}

function extractHourOfDayTimes(
  rows: Record<string, unknown>[],
  sample: Record<string, unknown>,
  preferredField?: string | null,
  opts?: TimeExtractOpts,
): number[] {
  const candidates: string[] = []
  if (preferredField && preferredField in sample) candidates.push(preferredField)
  for (const key of HOUR_OF_DAY_FIELDS) {
    if (key in sample && !candidates.includes(key)) candidates.push(key)
  }
  if (!candidates.length) return []

  const refDay = resolveReferenceDay(opts)
  for (const field of candidates) {
    const rawVals = rows.map((r) => r[field]).filter((v) => v !== null && v !== undefined && v !== "")
    if (rawVals.length < 2) continue

    // Integer hour 0..23
    const intHours: number[] = []
    let allIntHours = true
    for (const v of rawVals) {
      let n = NaN
      if (typeof v === "number" && Number.isInteger(v)) n = v
      else if (typeof v === "string" && INT_HOUR_STR_RE.test(v.trim())) n = Number(v.trim())
      if (!Number.isInteger(n) || n < 0 || n > 23) {
        allIntHours = false
        break
      }
      intHours.push(n)
    }
    if (allIntHours) {
      const seen = new Set<number>()
      for (const h of intHours) {
        const t = nicosiaWallToDate(`${refDay}T${String(h).padStart(2, "0")}:00`).getTime()
        if (Number.isFinite(t)) seen.add(t)
      }
      if (seen.size >= 2) return [...seen].sort((a, b) => a - b)
    }

    // "HH:MM" string
    const hhmmTimes: number[] = []
    let allHhmm = true
    for (const v of rawVals) {
      if (typeof v !== "string") {
        allHhmm = false
        break
      }
      const m = HHMM_RE.exec(v.trim())
      if (!m) {
        allHhmm = false
        break
      }
      const t = nicosiaWallToDate(`${refDay}T${m[1].padStart(2, "0")}:${m[2]}`).getTime()
      if (!Number.isFinite(t)) {
        allHhmm = false
        break
      }
      hhmmTimes.push(t)
    }
    if (allHhmm) {
      const seen = new Set(hhmmTimes)
      if (seen.size >= 2) return [...seen].sort((a, b) => a - b)
    }
  }
  return []
}

/** Extract sorted unique UTC epoch ms timestamps from an array of data rows, if at least 2 exist. */
export function extractTimesFromRows(
  rows: unknown[],
  preferredField?: string | null,
  opts?: TimeExtractOpts,
): number[] {
  if (!Array.isArray(rows) || rows.length < 2) return []
  const objects = rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
  if (objects.length < 2) return []
  const sample = objects[0]

  const candidates: string[] = []
  if (preferredField && preferredField in sample) candidates.push(preferredField)
  for (const key of TIME_FIELDS) {
    if (key in sample && !candidates.includes(key)) candidates.push(key)
  }
  if (!candidates.length) {
    for (const [k, v] of Object.entries(sample)) {
      if (parsePlotInstant(v) !== null) {
        candidates.push(k)
        break
      }
    }
  }
  if (candidates.length) {
    const field = candidates[0]
    const seen = new Set<number>()
    for (const row of objects) {
      const t = parsePlotInstant(row[field])
      if (t !== null) seen.add(t)
    }
    if (seen.size >= 2) return [...seen].sort((a, b) => a - b)
  }

  return extractHourOfDayTimes(objects, sample, preferredField, opts)
}

function xEncodingOf(spec: any) {
  const unit = spec?.encoding ? spec : (spec?.layer || []).find((l: any) => l?.encoding?.x)
  return unit?.encoding?.x || {}
}

/** Extract sorted unique UTC epoch ms timestamps from a Vega-Lite ChartPayload spec. */
export function extractChartTimes(
  spec: any,
  timeField?: string | null,
  opts?: TimeExtractOpts,
): number[] {
  const x = xEncodingOf(spec)
  const unit = x?.timeUnit
  const unitName = typeof unit === "object" ? unit?.unit : unit
  // Non-dated time units (e.g. hour of day across multi-day rows) have no single instant.
  if (unitName && !/^yearmonthdate/.test(String(unitName))) return []
  const rows = spec?.data?.values
  return extractTimesFromRows(rows, timeField ?? x?.field ?? null, opts)
}

/** Extract sorted unique UTC epoch ms timestamps from a Custom visual payload (layers + datasets). */
export function extractVisualTimes(
  visual: {
    title?: string
    data?: Record<string, unknown[]>
    layers?: Record<string, any>
  } | null | undefined,
  opts?: TimeExtractOpts,
): number[] {
  if (!visual) return []
  const mergedOpts: TimeExtractOpts = { title: visual.title, ...opts }
  const seen = new Set<number>()
  for (const layer of Object.values(visual.layers || {})) {
    const iso: unknown = layer?.frames?.iso
    if (!Array.isArray(iso)) continue
    for (const s of iso) {
      const t = parsePlotInstant(s)
      if (t !== null) seen.add(t)
    }
  }
  for (const rows of Object.values(visual.data || {})) {
    for (const t of extractTimesFromRows(rows, null, mergedOpts)) seen.add(t)
  }
  if (seen.size < 2) return []
  return [...seen].sort((a, b) => a - b)
}

/** Return the timestamp in a non-empty sorted `times` array closest to `target`. */
export function nearestInstant(times: number[], target: number): number {
  let lo = 0
  let hi = times.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= target) lo = mid
    else hi = mid
  }
  return Math.abs(times[hi] - target) < Math.abs(times[lo] - target) ? times[hi] : times[lo]
}

/** Step forward (+1) or backward (-1) across the past/present timestamps of a plot. */
export function stepInstant(
  times: number[],
  current: number | null,
  dir: 1 | -1,
  now = Date.now(),
): number | null {
  if (times.length < 2) return null
  const past = times.filter((t) => t <= now + 60e3)
  if (past.length < 2) return null
  if (current === null) {
    if (dir === -1) {
      const latest = past[past.length - 1]
      if (latest >= now - 5 * 60e3 && past.length >= 2) return past[past.length - 2]
      return latest
    }
    return past[0]
  }
  const snapped = nearestInstant(past, current)
  const idx = past.indexOf(snapped)
  const nextIdx = Math.max(0, Math.min(past.length - 1, idx + dir))
  return past[nextIdx]
}

/** Reusable wheel handler: accumulates small deltas for trackpads and steps 1-per-notch for mice. */
export function createWheelStepper(onStep: (dir: 1 | -1) => void): (e: WheelEvent) => void {
  let acc = 0
  let lastAt = 0
  return (e: WheelEvent) => {
    const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1
    const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    const delta = raw * scale
    if (!delta) return
    e.preventDefault()
    e.stopPropagation()
    const now = performance.now()
    if (now - lastAt > 180) acc = 0
    lastAt = now
    acc += delta
    if (Math.abs(acc) < 40) return
    const dir: 1 | -1 = acc > 0 ? 1 : -1
    acc = 0
    onStep(dir)
  }
}
