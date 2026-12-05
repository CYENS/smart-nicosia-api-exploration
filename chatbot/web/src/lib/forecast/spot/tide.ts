/* The tide line at a harbour spot: the marine model's sea level ahead drawn across the table's
   columns, its high and low waters, and the nearest gauge's measured level in words. Both are
   drawn around their own mean (the gauge's datum is its own). Pure, for Node's tests. */
import type { Tide, TidePoint } from "./types.ts"

const HOUR = 3600e3

// The modelled level at a moment, straight between the hours either side; null outside them.
export function tideAt(tide: Tide, ms: number): number | null {
  const a = tide.ahead ?? []
  if (!a.length || ms < a[0].ms || ms > a[a.length - 1].ms) return null
  for (let k = 0; k < a.length - 1; k++) {
    if (ms >= a[k].ms && ms <= a[k + 1].ms) {
      const f = (ms - a[k].ms) / (a[k + 1].ms - a[k].ms || 1)
      return a[k].m + f * (a[k + 1].m - a[k].m)
    }
  }
  return a[a.length - 1].ms === ms ? a[a.length - 1].m : null
}

// A high or low water inside a column (from its time to the next column's).
export function tideMark(tide: Tide, ms: number, spanH: number) {
  return (tide.extremes ?? []).find((e) => e.ms >= ms && e.ms < ms + spanH * HOUR) ?? null
}

// The height the line is scaled to: the largest swing either side of the mean, never less than 5 cm.
export function tideScale(tide: Tide) {
  const vals = (tide.ahead ?? []).map((p) => Math.abs(p.m))
  return Math.max(0.05, ...vals)
}

// The points of the line inside a column: its start, the hours within, its end, as shares of
// the column's width and the level.
export function tidePoints(tide: Tide, ms: number, spanMs: number): { x: number; m: number }[] {
  const out: { x: number; m: number }[] = []
  const add = (t: number) => {
    const v = tideAt(tide, t)
    if (v !== null) out.push({ x: (t - ms) / spanMs, m: v })
  }
  add(ms)
  for (const p of tide.ahead ?? []) if (p.ms > ms && p.ms < ms + spanMs) add(p.ms)
  add(ms + spanMs)
  return out
}

const cm = (m: number) => `${Math.abs(m).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`

// The line under the table: the gauge's last reading and where the tide goes next.
export function tideLine(tide: Tide | null | undefined, nowMs: number): string | null {
  if (!tide) return null
  if (tide.none) return tide.none
  const g = tide.gauge
  const bits: string[] = []
  const last = tide.latest
  if (g && last) {
    bits.push(`${g.name} tide gauge, ${g.km.toLocaleString("en-GB")} km away: ${cm(last.m)} ${last.m >= 0 ? "above" : "below"} its mean at ` +
      `${last.t.slice(11, 16)}${last.trend && last.trend !== "steady" ? `, ${last.trend}` : last.trend === "steady" ? ", steady" : ""}` +
      (last.stopped ? `. No reading since ${last.t.slice(11, 16)}` : ""))
  } else if (tide.error) {
    bits.push(tide.error)
  }
  const next = (tide.extremes ?? []).filter((e) => e.ms >= nowMs).slice(0, 2)
  if (next.length) bits.push(`Next ${next.map((e) => `${e.kind} water about ${e.t.slice(11, 16)}`).join(", ")} (modelled)`)
  if (tide.range_m != null) bits.push(`about ${cm(tide.range_m)} between low and high water`)
  return bits.length ? `${bits.map((b) => b[0].toUpperCase() + b.slice(1).replace(/\.$/, "")).join(". ")}.` : null
}

// The measured line's points, scaled into a box (for the small chart beside the words).
export function sparkPath(points: TidePoint[], w: number, h: number, pad = 1): string {
  if (points.length < 2) return ""
  const t0 = points[0].ms, t1 = points[points.length - 1].ms
  const top = Math.max(0.05, ...points.map((p) => Math.abs(p.m)))
  return points.map((p, k) => {
    const x = pad + ((p.ms - t0) / (t1 - t0 || 1)) * (w - 2 * pad)
    const y = h / 2 - (p.m / top) * (h / 2 - pad)
    return `${k ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`
  }).join(" ")
}
