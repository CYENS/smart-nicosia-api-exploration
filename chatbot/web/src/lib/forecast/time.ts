/* The forecast's time: a model run's valid times (instants, ms), where the clock's moment sits
   among them (the two frames either side and the mix between them), where the run's steps
   coarsen (hourly to 3 hourly to 6 hourly), the UTC days its strips are cut into, and the clock's
   step in the Weather workspace. Nothing here invents a time the model did not produce: outside
   the run's first and last frame the moment is unknown. Pure, for Node's tests. */

const HOUR = 3600e3

export type FramePosition = {
  a: number // index of the frame at or before the moment
  b: number // index of the frame after it (a itself at the last frame)
  w: number // 0 at a, 1 at b
}

// Where t sits among the times (sorted, ascending). A moment within `tolerance` of the ends
// counts as the end (the clock moves in quarter hours, a run may start at :00 and the clock
// stand at :07). Null outside the run.
export function framePosition(times: number[], t: number, tolerance = 0): FramePosition | null {
  const n = times.length
  if (!n) return null
  if (t < times[0] - tolerance || t > times[n - 1] + tolerance) return null
  if (t <= times[0]) return { a: 0, b: n > 1 ? 1 : 0, w: 0 }
  if (t >= times[n - 1]) return { a: n - 1, b: n - 1, w: 0 }
  let lo = 0, hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= t) lo = mid
    else hi = mid
  }
  return { a: lo, b: hi, w: (t - times[lo]) / (times[hi] - times[lo]) }
}

// The frame position as one number (a + w), and back: what the layer tweens between clock steps.
export function frameIndex(p: FramePosition) {
  return p.a + (p.b - p.a) * p.w
}

export function positionAt(index: number, n: number): FramePosition {
  const i = Math.max(0, Math.min(n - 1, index))
  const a = Math.floor(i)
  const b = Math.min(n - 1, a + 1)
  return { a, b, w: b === a ? 0 : i - a }
}

export type StepRun = { from: number; to: number; everyH: number }

// The run's stretches of equal step: [{from, to, everyH: 1}, {.., everyH: 3}, ...].
export function stepRuns(times: number[]): StepRun[] {
  const out: StepRun[] = []
  for (let i = 1; i < times.length; i++) {
    const everyH = Math.round((times[i] - times[i - 1]) / HOUR)
    const last = out[out.length - 1]
    if (last && last.everyH === everyH) last.to = times[i]
    else out.push({ from: times[i - 1], to: times[i], everyH })
  }
  return out
}

// Valid times from the catalogue's steps ([{from, every_h}]) up to the last time.
export function timesFromSteps(steps: { from: number; everyH: number }[], last: number): number[] {
  const out: number[] = []
  const sorted = [...steps].sort((a, b) => a.from - b.from)
  sorted.forEach((s, i) => {
    const end = i + 1 < sorted.length ? sorted[i + 1].from : last + 1
    for (let t = s.from; t < end && t <= last; t += s.everyH * HOUR) out.push(t)
  })
  return out
}

// The UTC day of an instant, as the strips' URLs write it: "2026-12-04".
export function utcDay(t: number) {
  return new Date(t).toISOString().slice(0, 10)
}

// The UTC days a run's times fall on, in order.
export function runDays(times: number[]) {
  return [...new Set(times.map(utcDay))]
}

// The indices of the times on one UTC day.
export function framesOfDay(times: number[], day: string) {
  const out: number[] = []
  times.forEach((t, i) => { if (utcDay(t) === day) out.push(i) })
  return out
}

// The days to fetch first: the day of the moment and the next (and the one before, early in the
// UTC day, so a blend across midnight has both sides), then the rest outward.
export function dayOrder(days: string[], t: number) {
  const here = utcDay(t)
  let i = days.indexOf(here)
  if (i < 0) i = t < Date.parse(`${days[0]}T00:00:00Z`) ? 0 : days.length - 1
  const hourOfDay = new Date(t).getUTCHours()
  const first = [i, i + 1, hourOfDay < 3 ? i - 1 : -1].filter((k) => k >= 0 && k < days.length)
  const rest = days.map((_, k) => k).filter((k) => !first.includes(k)).sort((a, b) => Math.abs(a - i) - Math.abs(b - i) || a - b)
  return [...first, ...rest].map((k) => days[k])
}

// The clock's step in the Weather workspace, snapped to the model's grid: from t, the next (or
// previous) multiple of the step. A moment between steps goes to the nearer side first.
export function stepFrom(t: number, stepMs: number, dir: 1 | -1) {
  const k = t / stepMs
  const at = Math.abs(k - Math.round(k)) < 1e-6
  return (at ? Math.round(k) + dir : dir > 0 ? Math.ceil(k) : Math.floor(k)) * stepMs
}

// The moments a track mark shows for a run: its run time, where its steps coarsen and its last.
export type RunMark = { t: number; kind: "run" | "coarser" | "end"; everyH?: number }
export function runMarks(run: number | null, times: number[]): RunMark[] {
  const marks: RunMark[] = []
  if (run !== null && Number.isFinite(run)) marks.push({ t: run, kind: "run" })
  const runs = stepRuns(times)
  for (let i = 1; i < runs.length; i++) {
    if (runs[i].everyH > runs[i - 1].everyH) marks.push({ t: runs[i].from, kind: "coarser", everyH: runs[i].everyH })
  }
  if (times.length) marks.push({ t: times[times.length - 1], kind: "end" })
  return marks
}

// The model's finest step in hours (1 for most; 3 for a model that has a frame only every 3
// hours, like the Department's WRF): the clock never steps finer than the frames it has.
export function finestStep(times: number[]): number {
  let best = Infinity
  for (let i = 1; i < times.length; i++) best = Math.min(best, Math.round((times[i] - times[i - 1]) / HOUR))
  return Number.isFinite(best) && best > 0 ? best : 1
}

// The step of the model at a moment, in hours (1, 3, 6), or null outside the run.
export function stepAt(times: number[], t: number): number | null {
  const p = framePosition(times, t, HOUR / 2)
  if (!p) return null
  const i = p.b > p.a ? p.a : Math.max(0, p.a - 1)
  if (i + 1 >= times.length) return null
  return Math.round((times[i + 1] - times[i]) / HOUR)
}

// Rain accumulated over a stretch: the frames hold the rain of the hour (or step) before each
// valid time, in mm; a frame counts when its step lies inside [from, to]. Part steps count in
// proportion. Values per cell; frames that are missing are skipped and say so.
export function accumulate(
  times: number[], frames: (Float32Array | null)[], from: number, to: number, cells: number,
): { total: Float32Array; missing: number; counted: number } {
  const total = new Float32Array(cells)
  let missing = 0, counted = 0
  for (let i = 0; i < times.length; i++) {
    const end = times[i]
    const start = i > 0 ? times[i - 1] : end - HOUR
    const lo = Math.max(start, from), hi = Math.min(end, to)
    if (hi <= lo) continue
    const share = (hi - lo) / (end - start)
    const f = frames[i]
    if (!f) { missing++; continue }
    counted++
    for (let k = 0; k < cells; k++) total[k] += f[k] * share
  }
  return { total, missing, counted }
}
