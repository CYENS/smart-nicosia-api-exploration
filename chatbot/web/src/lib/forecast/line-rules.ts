/* Rules for the lines over the forecast (isobars and the freezing line, lib/forecast/lines.ts):
   which frame's lines go with the clock's moment, the isobars' step from the pressure across
   the view, which model draws them, the address of a frame's lines and the legend's quiet line.
   Pure, for Node's tests. */
import { framePosition } from "./time.ts"

const HALF_HOUR = 30 * 60e3

// The frame whose lines are on show: the nearest to the moment. Lines belong to a frame and are
// never blended or morphed; while the clock plays they change at the frame. Null outside the run
// (the clock may stand a little past either end, as the field allows).
export function lineFrame(times: number[], t: number): number | null {
  const p = framePosition(times, t, HALF_HOUR)
  if (!p) return null
  return p.w < 0.5 ? p.a : p.b
}

// A frame's valid time as the lines' address writes it: 20261204T1200Z.
export function stampOf(t: number) {
  const s = new Date(t).toISOString()
  return `${s.slice(0, 4)}${s.slice(5, 7)}${s.slice(8, 10)}T${s.slice(11, 13)}${s.slice(14, 16)}Z`
}

// The address of one frame's lines (the catalogue's `lines.url`, else the server's own).
export function linesUrl(template: string | null, o: { domain: string; variable: string; stamp: string; model: string; run: string }) {
  const t = template ?? "/api/fields/{domain}/lines/{var}/{stamp}.json?model={model}&run={run}"
  return t.replace("{domain}", o.domain).replace("{var}", o.variable).replace("{stamp}", o.stamp)
    .replace("{model}", encodeURIComponent(o.model)).replace("{run}", encodeURIComponent(o.run))
}

export function indexUrl(template: string | null, o: { domain: string; variable: string; model: string; run: string }) {
  const t = template ?? "/api/fields/{domain}/lines/{var}.json?model={model}&run={run}"
  return t.replace("{domain}", o.domain).replace("{var}", o.variable)
    .replace("{model}", encodeURIComponent(o.model)).replace("{run}", encodeURIComponent(o.run))
}

// How many lines a step draws between two pressures: the multiples of the step from lo to hi.
export function linesAt(lo: number, hi: number, step: number) {
  return Math.max(0, Math.floor(hi / step + 1e-9) - Math.ceil(lo / step - 1e-9) + 1)
}

// The isobars' step from the pressure across the view: 2 hPa, falling to 1 hPa when the field is
// flat (2 hPa would draw two lines or fewer, often the case over an island this small), and back
// to 2 hPa only once it would draw four or more, so the step doesn't flicker while the clock
// plays through a range that sits on the edge.
export function isobarStep(lo: number | null, hi: number | null, previous: 1 | 2 = 2): 1 | 2 {
  if (lo === null || hi === null || !(hi >= lo)) return previous
  const at2 = linesAt(lo, hi, 2)
  if (at2 <= 2) return 1
  if (at2 >= 4) return 2
  return previous
}

type Box = [number, number, number, number] // west, south, east, north
type LineFeature = { properties?: { kind?: string; level?: number } | null; geometry: { type: string; coordinates: unknown } }

// Whether a segment's box meets the view's: enough to say a line passes through the view.
function meets(a: number[], b: number[], v: Box) {
  return Math.max(a[0], b[0]) >= v[0] && Math.min(a[0], b[0]) <= v[2] && Math.max(a[1], b[1]) >= v[1] && Math.min(a[1], b[1]) <= v[3]
}

// The lowest and highest isobar that crosses the view (null when none does): the pressure across
// the view, to the hectopascal the server draws them at.
export function levelsInView(features: LineFeature[], view: Box): { lo: number; hi: number } | null {
  let lo = Infinity, hi = -Infinity
  for (const f of features) {
    const level = f.properties?.level
    if (f.properties?.kind !== "isobar" || typeof level !== "number") continue
    if (level >= lo && level <= hi) continue
    const lines = (f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [f.geometry.coordinates]) as number[][][]
    const crosses = lines.some((line) => line.some((p, i) => i > 0 && meets(line[i - 1], p, view)))
    if (crosses) { lo = Math.min(lo, level); hi = Math.max(hi, level) }
  }
  return lo <= hi ? { lo, hi } : null
}

// Which model draws the lines: the field's own when it has the variable, else the reader's model
// for the weather (the sea and the air have no pressure), else the server's preferred one. Never
// a model without a run.
export function linesModel(models: string[], live: (id: string) => boolean, fieldModel: string | null, chosenWeather: string | null): string | null {
  for (const m of [fieldModel, chosenWeather]) if (m && models.includes(m) && live(m)) return m
  return models.find(live) ?? null
}

// The legend's quiet line for the isobars: their step, and their model when it isn't the field's.
export function isobarNote(step: number, otherModel: string | null) {
  return `Isobars every ${step} hPa${otherModel ? `, from ${otherModel}` : ""}`
}
