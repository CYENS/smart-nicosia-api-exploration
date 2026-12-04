/* The forecast's frames on the page. A frame set is one variable of one model run on one domain:
   its valid times, and for each a CPU copy of the frame (RGBA bytes, the strip's own encoding)
   that the GL layer uploads into a texture array and the probe, the fallback and the values on
   the map read. Strips come one per UTC day (GET /api/fields/{domain}/{var}/{day}.png): the day
   around the clock's moment first, the rest of the run's days when the browser is idle. A set
   unused for five minutes is freed (its textures with it).

   A strip is decoded with createImageBitmap (no colour conversion, no premultiplying: the bytes
   are data), drawn once into a canvas and read back; alpha is 255, so the canvas cannot alter
   it. The server says when it is still filling its cache (202, or a JSON body that says
   "fetching"), and the page asks again a little later. */
import { stripUrl, type Domain, type ModelRun, type Variable } from "@/lib/forecast/catalog"
import { dayOrder, framesOfDay, runDays } from "@/lib/forecast/time"

export type DayState = "waiting" | "loading" | "ready" | "fetching" | "error"

export type FrameSet = {
  key: string
  domain: Domain
  variable: Variable
  model: ModelRun
  times: number[]
  frames: (Uint8ClampedArray | null)[] // nx * ny * 4 per frame, rows as the strip has them
  days: Map<string, DayState>
  errors: Map<string, string>
  version: number // goes up as frames arrive (the GL layer uploads what is new)
  lastUsed: number
}

const FREE_AFTER_MS = 5 * 60e3
const RETRY_FETCHING_MS = 6000
const sets = new Map<string, FrameSet>()
const listeners = new Set<(set: FrameSet) => void>()
const freed = new Set<(key: string) => void>()

export function setKey(domain: string, variable: string, model: ModelRun) {
  return `${domain}/${variable}/${model.id}/${model.runKey || model.run || "latest"}`
}

// A set's frames as they arrive (the GL layer, the panel's progress).
export function onFrames(fn: (set: FrameSet) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

// A set freed (the GL layer drops its textures).
export function onFreed(fn: (key: string) => void) {
  freed.add(fn)
  return () => { freed.delete(fn) }
}

export function frameSet(domain: Domain, variable: Variable, model: ModelRun): FrameSet {
  const key = setKey(domain.id, variable.id, model)
  let s = sets.get(key)
  if (!s) {
    s = {
      key, domain, variable, model, times: model.times,
      frames: model.times.map(() => null), days: new Map(runDays(model.times).map((d) => [d, "waiting" as DayState])),
      errors: new Map(), version: 0, lastUsed: Date.now(),
    }
    sets.set(key, s)
  }
  s.lastUsed = Date.now()
  return s
}

export function getSet(key: string) {
  return sets.get(key) ?? null
}

// How a set is getting on: the days in, of all of them.
export function progress(s: FrameSet) {
  let ready = 0, fetching = 0, errors = 0
  for (const st of s.days.values()) {
    if (st === "ready") ready++
    else if (st === "fetching") fetching++
    else if (st === "error") errors++
  }
  return { ready, fetching, errors, of: s.days.size }
}

// -- fetching ----------------------------------------------------------------------------------------

let active = 0
const MAX_ACTIVE = 2
const queue: { set: FrameSet; day: string; urgent: boolean }[] = []

// Fetch the set's days: those around `t` at once, the rest in idle time. Calling again with a
// new moment moves the days it needs to the front.
export function want(s: FrameSet, t: number) {
  s.lastUsed = Date.now()
  const order = dayOrder([...s.days.keys()], t)
  const urgent = new Set(order.slice(0, 2))
  // Drop this set's queued days and queue them again in the new order.
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].set === s) queue.splice(i, 1)
  for (const day of order) {
    const st = s.days.get(day)
    if (st === "waiting" || st === "error") queue.push({ set: s, day, urgent: urgent.has(day) })
  }
  queue.sort((a, b) => Number(b.urgent) - Number(a.urgent))
  pump()
}

// The frames a moment needs are in (both frames either side).
export function hasFrames(s: FrameSet, a: number, b: number) {
  return !!s.frames[a] && !!s.frames[b]
}

let idleHandle: number | undefined
function pump() {
  while (active < MAX_ACTIVE && queue.length) {
    const next = queue[0]
    if (!next.urgent) {
      // The rest of the run waits for an idle moment, one day at a time.
      if (idleHandle !== undefined) return
      const ric = (window as Window & { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number }).requestIdleCallback
      const go = () => { idleHandle = undefined; const job = queue.shift(); if (job) start(job.set, job.day); pump() }
      idleHandle = ric ? ric(go, { timeout: 1500 }) : window.setTimeout(go, 200)
      return
    }
    queue.shift()
    start(next.set, next.day)
  }
}

async function start(s: FrameSet, day: string) {
  if (s.days.get(day) === "ready" || s.days.get(day) === "loading") return
  if (!sets.has(s.key)) return // freed meanwhile
  s.days.set(day, "loading")
  active++
  try {
    const res = await fetch(stripUrl(s.domain.id, s.variable.id, day, s.model))
    if (res.status === 202 || res.status === 503 || (res.headers.get("content-type") ?? "").includes("json")) {
      const body = await res.json().catch(() => ({}))
      // 503: the model's newest run is being read from the open data bucket.
      if (res.status === 202 || res.status === 503 || body?.status === "fetching") {
        s.days.set(day, "fetching")
        notify(s)
        window.setTimeout(() => {
          if (sets.has(s.key) && s.days.get(day) === "fetching") { s.days.set(day, "waiting"); queue.unshift({ set: s, day, urgent: true }); pump() }
        }, RETRY_FETCHING_MS)
        return
      }
      throw new Error(typeof body?.error === "string" ? body.error : typeof body?.detail === "string" ? body.detail : `The server answered ${res.status}`)
    }
    if (!res.ok) throw new Error(res.status === 404 ? "This day isn't in the run" : `The server answered ${res.status}`)
    const blob = await res.blob()
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" })
    const bytes = readBitmap(bitmap)
    const { nx, ny } = s.domain
    if (bitmap.width !== nx) throw new Error(`The strip is ${bitmap.width} wide, the grid ${nx}`)
    const indices = framesOfDay(s.times, day)
    const count = Math.floor(bitmap.height / ny)
    bitmap.close()
    // Frames in the strip are the day's valid times in order; a strip with fewer (a run still
    // coming in) fills what it has.
    const n = Math.min(count, indices.length)
    const frame = nx * ny * 4
    for (let k = 0; k < n; k++) s.frames[indices[k]] = bytes.slice(k * frame, (k + 1) * frame)
    s.days.set(day, "ready")
    s.errors.delete(day)
    s.version++
    notify(s)
  } catch (e) {
    s.days.set(day, "error")
    s.errors.set(day, (e as Error).message)
    notify(s)
  } finally {
    active--
    pump()
  }
}

function readBitmap(bitmap: ImageBitmap): Uint8ClampedArray {
  const w = bitmap.width, h = bitmap.height
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h })
  const ctx = (canvas as HTMLCanvasElement).getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D
  ctx.drawImage(bitmap, 0, 0)
  return ctx.getImageData(0, 0, w, h, { colorSpace: "srgb" }).data
}

function notify(s: FrameSet) {
  for (const fn of listeners) fn(s)
}

// Free what has not been shown for five minutes.
window.setInterval(() => {
  const now = Date.now()
  for (const [key, s] of sets) {
    if (now - s.lastUsed < FREE_AFTER_MS) continue
    sets.delete(key)
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].set === s) queue.splice(i, 1)
    for (const fn of freed) fn(key)
  }
}, 60e3)

// Keep a set from being freed while it is on show.
export function touch(s: FrameSet | null) {
  if (s) s.lastUsed = Date.now()
}

// -- reading values ------------------------------------------------------------------------------------

// The cell a point falls in, as fractional grid coordinates (x east, y in the strip's row
// order), or null outside the domain.
export function gridXY(d: Domain, lon: number, lat: number) {
  const [w, s, e, n] = d.bbox
  const fx = ((lon - w) / (e - w)) * (d.nx - 1)
  const fyN = ((n - lat) / (n - s)) * (d.ny - 1)
  const fy = d.northFirst ? fyN : d.ny - 1 - fyN
  if (fx < -0.5 || fy < -0.5 || fx > d.nx - 0.5 || fy > d.ny - 0.5) return null
  return { fx: Math.max(0, Math.min(d.nx - 1, fx)), fy: Math.max(0, Math.min(d.ny - 1, fy)) }
}

// The value of a frame's cell (in the variable's unit), and whether the model covers it.
export function cellValue(v: Variable, frame: Uint8ClampedArray, i: number): { value: number; covered: boolean; u?: number; w?: number } {
  const r = frame[i * 4], g = frame[i * 4 + 1], b = frame[i * 4 + 2]
  if (v.kind === "vector") {
    const u = v.offset + v.scale * r, w = v.offset + v.scale * g
    return { value: Math.hypot(u, w), covered: b > 127, u, w }
  }
  if (v.kind === "scalar+direction") return { value: v.offset + v.scale * r, covered: b > 127 }
  return { value: v.offset + v.scale * r, covered: g > 127 }
}

// The largest value the model covers on two frames (for "nothing to show at this moment").
export function peak(s: FrameSet, a: number, b: number) {
  let max = -Infinity
  for (const i of [a, b]) {
    const f = s.frames[i]
    if (!f) continue
    const n = s.domain.nx * s.domain.ny
    for (let k = 0; k < n; k++) {
      const c = cellValue(s.variable, f, k)
      if (c.covered && c.value > max) max = c.value
    }
  }
  return max
}

// A value at a point and moment, bilinear in space and blended in time, read off the CPU copy
// (for the fallback and for a readout while the exact number is on its way).
export function sampleAt(s: FrameSet, a: number, b: number, w: number, lon: number, lat: number) {
  const xy = gridXY(s.domain, lon, lat)
  const fa = s.frames[a], fb = s.frames[b]
  if (!xy || !fa || !fb) return null
  const { nx, ny } = s.domain
  const x0 = Math.floor(xy.fx), y0 = Math.floor(xy.fy)
  const x1 = Math.min(nx - 1, x0 + 1), y1 = Math.min(ny - 1, y0 + 1)
  const tx = xy.fx - x0, ty = xy.fy - y0
  let value = 0, cover = 0, u = 0, wv = 0
  for (const [frame, wt] of [[fa, 1 - w], [fb, w]] as const) {
    for (const [x, y, k] of [[x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)], [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty]] as const) {
      const c = cellValue(s.variable, frame, y * nx + x)
      const kw = k * wt
      if (s.variable.kind === "vector") { u += (c.u ?? 0) * kw; wv += (c.w ?? 0) * kw }
      else value += c.value * kw
      cover += (c.covered ? 1 : 0) * kw
    }
  }
  if (s.variable.kind === "vector") value = Math.hypot(u, wv)
  return { value, covered: cover > 0.5, u: s.variable.kind === "vector" ? u : undefined, v: s.variable.kind === "vector" ? wv : undefined }
}
