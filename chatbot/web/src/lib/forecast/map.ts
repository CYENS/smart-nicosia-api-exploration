/* The forecast on the map, while the Weather workspace is open: the colour field of the layer on
   show (lib/forecast/gl/field-layer.ts, or the simpler canvas where WebGL2 is missing), a very
   low contrast hillshade under it so relief reads through, and a crisp coastline over it, all
   under the base map's labels and re-placed whenever the base map changes. The field follows
   the city clock: the two frames either side of its moment, gliding between them while it plays
   (jumping under reduced motion), and nothing at all outside the model's hours. It fades out
   from zoom 11 to 14, where the twin's city takes over. Rain added up over the clock's range is
   worked out here from the hourly frames. The probe (a click on the map) reads the value at a
   point from the server's numbers. Overlays (lib/forecast/overlays.ts) are attached and given
   their context here, and kept between the field and the coastline. */
import type { LayerSpecification, Map as MlMap } from "maplibre-gl"

import { FRAME_MS, fmtMoment, setClockGrain, setForecastStep, setSpan, useClock, type Span } from "@/lib/clock"
import { domainFor, modelById, modelLabel, type Catalog, type ModelRun, type Variable } from "@/lib/forecast/catalog"
import {
  cellValue, frameSet, getSet, hasFrames, onFrames, onFreed, peak, progress, sampleAt, touch, want, type FrameSet,
} from "@/lib/forecast/frames"
import { overlayOn } from "@/lib/forecast/overlay-state"
import {
  useOverlays, type ForecastOverlay, type OverlayChange, type OverlayContext, type OverlayFrames, type OverlayValue,
} from "@/lib/forecast/overlays"
import { FIELD_LAYER, FieldLayer, type FieldSpec, type FloatFrame } from "@/lib/forecast/gl/field-layer"
import { measuredParts } from "@/lib/forecast/measured"
import { SIMPLE_LAYER, SimpleField } from "@/lib/forecast/gl/simple-field"
import { rampFor, rampRange, rampTexture, type Ramp } from "@/lib/forecast/ramps"
import { setField, setProbe, shown, useForecast, type Probe, type Shown } from "@/lib/forecast/store"
import {
  accumulate, finestStep, frameIndex, framePosition, positionAt, runMarks, stepAt, type FramePosition,
} from "@/lib/forecast/time"
import { BASE_SOURCE, firstStreetLayer as firstStreet } from "@/lib/map/basemap"
import { firstLabelLayer, getMap, mapLightNow, onMapLight, onStyleReady, themedPaint, useMapUi } from "@/lib/map/engine"
import { hillshadeSourceSpec } from "@/lib/map/terrain"
import { setTrackMarks } from "@/lib/registries/track-marks"

const HILL_SRC = "forecast-hill-dem"
const HILL = "forecast-hillshade"
const COAST = "forecast-coast"
const HOUR = 3600e3
const HALF_HOUR = 30 * 60e3

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")
const field = new FieldLayer()
const simple = new SimpleField()

let on = false
let current: { set: FrameSet; spec: FieldSpec; ramp: Ramp; shown: Shown; total: boolean } | null = null
let floatFrame: FloatFrame | null = null
let shownIndex: number | null = null
let glide: { from: number; to: number; start: number; dur: number } | null = null
let raf = 0

// -- where the layers sit ----------------------------------------------------------------------

function firstStreetLayer(map: MlMap) {
  return firstStreet(map.getLayersOrder())
}

// Hillshade over the land and the water and under the streets; the field and the coastline over
// the roads and under the labels.
function place() {
  const map = getMap()
  if (!map || !on) return
  const streets = firstStreetLayer(map)
  if (map.getLayer(HILL) && streets) map.moveLayer(HILL, streets)
  const label = firstLabelLayer()
  for (const id of [FIELD_LAYER, SIMPLE_LAYER, ...overlayLayers(), COAST]) if (map.getLayer(id) && label) map.moveLayer(id, label)
}

function addLayers(map: MlMap) {
  if (!map.getSource(HILL_SRC)) map.addSource(HILL_SRC, hillshadeSourceSpec())
  if (!map.getLayer(HILL)) {
    map.addLayer({
      id: HILL, type: "hillshade", source: HILL_SRC, maxzoom: 13,
      paint: {
        ...themedPaint(HILL, {
          "hillshade-shadow-color": { night: "#050b16", day: "#6b604c" },
          "hillshade-highlight-color": { night: "#243753", day: "#ffffff" },
          "hillshade-accent-color": { night: "#0a1322", day: "#857a66" },
          "hillshade-exaggeration": { night: 0.32, day: 0.18 },
        }),
        "hillshade-illumination-anchor": "map",
        "hillshade-illumination-direction": 315,
      },
    } as LayerSpecification, firstStreetLayer(map))
  }
  if (!map.getLayer(FIELD_LAYER) && !field.failed) map.addLayer(field, firstLabelLayer())
  if (!map.getLayer(COAST) && map.getSource(BASE_SOURCE)) {
    map.addLayer({
      id: COAST, type: "line", source: BASE_SOURCE, "source-layer": "water", maxzoom: 14,
      paint: {
        ...themedPaint(COAST, { "line-color": { night: "#e4ebf4", day: "#1d2c44" } }),
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 11, 0.42, 13.5, 0],
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.6, 10, 0.9, 13, 1.1],
      },
    } as LayerSpecification, firstLabelLayer())
  }
  place()
}

function removeLayers(map: MlMap) {
  for (const id of [COAST, FIELD_LAYER, HILL]) if (map.getLayer(id)) map.removeLayer(id)
  if (map.getSource(HILL_SRC)) map.removeSource(HILL_SRC)
  simple.clear(map)
}

// -- opacity by zoom ---------------------------------------------------------------------------------

// About 0.85 at zoom 9 and below, 0.6 at 11, 0.3 at 13, gone at 14; a little lighter as the map
// goes to its day colours (`day`, lib/map/light.ts; or a side).
export function fieldOpacity(zoom: number, day: number | string) {
  const d = typeof day === "number" ? Math.min(1, Math.max(0, day)) : day === "day" ? 1 : 0
  const stops: [number, number][] = [[9, 0.85], [11, 0.6], [13, 0.3], [14, 0]]
  let o = stops[0][1]
  if (zoom >= 14) o = 0
  else for (let i = 0; i < stops.length - 1; i++) {
    const [z0, a0] = stops[i], [z1, a1] = stops[i + 1]
    if (zoom >= z0 && zoom <= z1) o = a0 + ((zoom - z0) / (z1 - z0)) * (a1 - a0)
  }
  return o * (1 - 0.1 * d)
}

function syncOpacity() {
  const map = getMap()
  if (!map) return
  const o = on && current ? fieldOpacity(map.getZoom(), mapLightNow().day) : 0
  field.setOpacity(o)
  if (field.failed) simple.setOpacity(map, o)
}

// -- what to draw ------------------------------------------------------------------------------------

const moment = () => useClock.getState().at ?? useClock.getState().now

// Rain sums over each step ("mm") are shown as an hourly rate; a rate ("mm/h") is left as it is.
function isStepSum(v: Variable) {
  return /mm/.test(v.unit) && !/\/\s*h/.test(v.unit)
}

function stepHours(times: number[], i: number) {
  if (i <= 0) return times.length > 1 ? Math.round((times[1] - times[0]) / HOUR) || 1 : 1
  return Math.round((times[i] - times[i - 1]) / HOUR) || 1
}

function specFor(sh: Shown, cat: Catalog, colourBlind: boolean, total: boolean): { spec: FieldSpec; ramp: Ramp; set: FrameSet } | null {
  const v = sh.variable, m = sh.model
  if (!v || !m) return null
  const domain = domainFor(cat, v, m)
  if (!domain) return null
  const set = frameSet(domain, v, m)
  const ramp = rampFor(sh.option.ramp, colourBlind)
  const range = rampRange(ramp)
  return {
    set, ramp,
    spec: {
      key: total ? `${set.key}#total` : set.key,
      domain, kind: v.kind, offset: v.offset, scale: v.scale,
      ramp: rampTexture(ramp), rampKey: `${ramp.id}:${colourBlind ? "cvd" : "std"}`, banded: !!ramp.banded,
      range, log: !!ramp.log, sea: !!sh.option.sea || v.mask === "sea", lapse: !!sh.option.lapse,
    },
  }
}

// Everything the map shows, from the store and the clock: the field, then the overlays.
function sync() {
  syncStep()
  syncField()
  syncOverlays()
  emit("field")
}

function syncField() {
  const s = useForecast.getState()
  const map = getMap()
  if (!on || !map) return
  const sh = shown(s)
  const cat = s.catalog
  if (sh?.layer.measured) {
    // A measured layer (the satellite) is drawn by its own module: the field stands aside.
    current = null
    field.setSpec(null, null)
    simple.clear(map)
    setField({ status: "idle" })
    syncOpacity()
    marks(null)
    return
  }
  if (!sh || !cat) {
    current = null
    field.setSpec(null, null)
    simple.clear(map)
    setField({ status: "idle" })
    syncOpacity()
    marks(null)
    return
  }
  if (!sh.variable || !sh.model) {
    current = null
    field.setSpec(null, null)
    simple.clear(map)
    setField({ status: "missing" })
    syncOpacity()
    marks(sh.chosen)
    return
  }
  const total = !!sh.option.total
  const made = specFor(sh, cat, s.colourBlind, total)
  if (!made) return
  const changed = current?.spec.key !== made.spec.key || current?.spec.rampKey !== made.spec.rampKey
  current = { ...made, shown: sh, total }
  if (changed) {
    setForecastStep(clockStep())
    shownIndex = null
    glide = null
    floatFrame = null
  }
  touch(made.set)
  want(made.set, moment())
  marks(sh.model)
  syncTime(false)
  syncOpacity()
}

// The rain added up from the start of the clock's range (or now) to its moment.
function totalFrame(set: FrameSet, t: number): { frame: FloatFrame | null; from: number; to: number; missing: number } {
  const c = useClock.getState()
  const from = c.range ? c.range.start : Math.min(c.now, t)
  const to = c.range ? Math.min(t, c.range.end) : t
  const { nx, ny } = set.domain
  const cells = nx * ny
  const sum = isStepSum(set.variable)
  const frames = set.times.map((_, i) => {
    const f = set.frames[i]
    if (!f) return null
    const out = new Float32Array(cells)
    const k = sum ? 1 : stepHours(set.times, i)
    for (let j = 0; j < cells; j++) out[j] = (set.variable.offset + set.variable.scale * f[j * 4]) * k
    return out
  })
  const { total, missing } = accumulate(set.times, frames, from, to, cells)
  const data = new Float32Array(cells * 4)
  const first = set.frames.find(Boolean)
  for (let j = 0; j < cells; j++) {
    data[j * 4] = total[j]
    data[j * 4 + 1] = first ? (first[j * 4 + 1] > 127 ? 1 : 0) : 1
    data[j * 4 + 3] = 1
  }
  return { frame: { key: `${set.key}#total`, nx, ny, data, version: Math.round(from / 60e3) * 1e7 + Math.round(to / 60e3) + set.version * 13 }, from, to, missing }
}

let lastTotal = { from: 0, to: 0 }
export function totalSpan() {
  return lastTotal
}

// The clock's moment on the field: the frames either side and the mix; a glide while playing.
function syncTime(stepping: boolean) {
  const map = getMap()
  const cur = current
  if (!map || !cur) return
  const { set, spec } = cur
  const t = moment()
  if (cur.total) {
    const pos = framePosition(set.times, t, HALF_HOUR)
    if (!pos && t > set.times[set.times.length - 1] + HALF_HOUR) {
      field.setSpec(null, null)
      setField({ status: "outside", first: set.times[0], last: set.times[set.times.length - 1] })
      return
    }
    const tf = totalFrame(set, t)
    lastTotal = { from: tf.from, to: tf.to }
    floatFrame = tf.frame
    status(set, true)
    if (field.failed) {
      if (tf.frame) simple.draw(map, set, { a: 0, b: 0, w: 0 }, cur.ramp, [1, 1], tf.frame.data, firstLabelLayer())
    } else {
      field.setSpec(spec, set, floatFrame)
      field.setTime({ a: 0, b: 0, w: 0 })
    }
    return
  }
  const p = framePosition(set.times, t, HALF_HOUR)
  if (!p) {
    field.setTime(null)
    if (field.failed) simple.clear(map)
    setField({ status: "outside", first: set.times[0], last: set.times[set.times.length - 1] })
    shownIndex = null
    return
  }
  if (!field.failed) field.setSpec(spec, set)
  const target = frameIndex(p)
  const clock = useClock.getState()
  const playing = clock.playing && stepping && !reduce.matches
  if (playing && shownIndex !== null && Math.abs(target - shownIndex) < 4 && target !== shownIndex) {
    glide = { from: shownIndex, to: target, start: performance.now(), dur: FRAME_MS / clock.speed }
    if (!raf) raf = requestAnimationFrame(frame)
  } else {
    glide = null
    shownIndex = target
    apply(target)
  }
  status(set, hasFrames(set, p.a, p.b))
}

function apply(index: number) {
  const cur = current
  const map = getMap()
  if (!cur || !map) return
  const pos = positionAt(index, cur.set.times.length)
  const k = kFor(cur.set, pos)
  if (field.failed) simple.draw(map, cur.set, pos, cur.ramp, k, null, firstLabelLayer())
  else field.setTime(pos, k)
}

// A rain sum over a 3 hour step shown as an hour's rate.
function kFor(set: FrameSet, pos: FramePosition): [number, number] {
  if (!isStepSum(set.variable) || current?.total) return [1, 1]
  return [1 / stepHours(set.times, pos.a), 1 / stepHours(set.times, pos.b)]
}

function frame(now: number) {
  raf = 0
  const g = glide
  if (!g) return
  const f = Math.min(1, (now - g.start) / g.dur)
  shownIndex = g.from + (g.to - g.from) * f
  apply(shownIndex)
  emit("moment")
  if (f < 1) raf = requestAnimationFrame(frame)
  else glide = null
}

// Whether nothing at the moment reaches the ramp's first visible colour (calm air, a dry sky,
// clean air): the map is rightly empty, and the panel says so.
function quiet(set: FrameSet): boolean {
  const cur = current
  if (!cur) return false
  const first = cur.ramp.stops.find((s) => (s.a ?? 1) >= 0.15)
  if (!cur.ramp.stops[0].a && first) {
    if (cur.total) {
      const d = floatFrame?.data
      if (!d) return false
      for (let i = 0; i < d.length; i += 4) if (d[i] >= first.v) return false
      return true
    }
    const p = framePosition(set.times, moment(), HALF_HOUR)
    if (!p) return false
    const k = kFor(set, p)
    return peak(set, p.a, p.b) * Math.max(k[0], k[1]) < first.v
  }
  return false
}

function status(set: FrameSet, ready: boolean) {
  const p = progress(set)
  if (ready) setField({ status: "ready", days: p.ready, of: p.of, quiet: quiet(set) })
  else if (p.fetching) setField({ status: "fetching", message: null })
  else if (p.errors && p.errors + p.ready === p.of) setField({ status: "error", error: [...set.errors.values()][0] ?? "The strips didn't come" })
  else setField({ status: "loading", days: p.ready, of: p.of })
}

// -- the clock's step -----------------------------------------------------------------------------

// A forecast layer steps the clock by the reader's 1 or 3 hours on the model's grid; a measured
// layer by its frames (the satellite's ten minutes), over a 6 hour span that shows the hours just
// past. The span the reader had comes back when a forecast layer is shown again.
let spanBefore: Span | null = null

function syncStep() {
  const s = useForecast.getState()
  const measured = on ? layerOf(s)?.measured ?? null : null
  setClockGrain(measured ? measured.stepMs : null)
  setForecastStep(on && !measured ? clockStep() : null)
  if (measured && spanBefore === null) {
    spanBefore = useClock.getState().span
    setSpan("6h")
  } else if (!measured && spanBefore !== null) {
    if (on) setSpan(spanBefore)
    spanBefore = null
  }
}

const layerOf = (s: ReturnType<typeof useForecast.getState>) => shown(s)?.layer ?? null

// -- marks on the clock ------------------------------------------------------------------------------

function marks(model: ModelRun | null) {
  if (!on || !model) { setTrackMarks("forecast", []); return }
  const name = modelLabel(model)
  setTrackMarks("forecast", runMarks(model.run, model.times).map((m) => ({
    t: m.t,
    color: m.kind === "run" ? "#e4ebf4" : "var(--forecast)",
    label: m.kind === "run" ? `${name}: run of ${utcHour(m.t)} UTC`
      : m.kind === "coarser" ? `${name}: from here every ${m.everyH} hours`
        : `${name}: its last hour`,
    id: `forecast-${m.kind}-${m.t}`,
  })))
}

const utcHour = (t: number) => new Date(t).toISOString().slice(11, 16)

// -- statics (the land mask, the ground's height) ----------------------------------------------------

const bitmaps = new Map<string, Promise<ImageBitmap | null>>()
function bitmap(url: string | null) {
  if (!url) return Promise.resolve(null)
  let p = bitmaps.get(url)
  if (!p) {
    p = fetch(url).then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" }) : null))
      .catch(() => null)
    bitmaps.set(url, p)
  }
  return p
}

async function loadStatics() {
  const s = useForecast.getState()
  const cat = s.catalog
  const sh = shown(s)
  if (!cat) return
  const [land, terrain, heights] = await Promise.all([
    bitmap(cat.land), bitmap(cat.terrain), bitmap(sh?.model?.heights ?? null),
  ])
  field.setStatics({ land, terrain, heights, terrainScale: cat.terrainScale, heightsScale: cat.terrainScale, fine: cat.fine })
}

// -- the probe ---------------------------------------------------------------------------------------

let probeAbort: AbortController | null = null

// What the field says at a point: at once from the map's own grid, then exactly from the server.
export function openProbe(at: [number, number], opts: { focus?: boolean } = {}) {
  const cur = current
  const t = moment()
  const base: Probe = { at, status: "loading", value: null, exact: false, wind: null, station: null, error: null, moment: t, focus: !!opts.focus }
  const layer = shown()?.layer
  if (layer?.measured) {
    // A measured layer gives its own reading.
    measuredParts(layer.id)?.probe?.(at, !!opts.focus)
    return
  }
  if (!cur) { setProbe({ ...base, status: "error", error: "Choose a layer first" }); return }
  const p = framePosition(cur.set.times, t, HALF_HOUR)
  if (p && !cur.total) {
    const v = sampleAt(cur.set, p.a, p.b, p.w, at[0], at[1])
    if (v) {
      const k = kFor(cur.set, p)
      base.value = v.covered ? v.value * (k[0] * (1 - p.w) + k[1] * p.w) : null
    }
  } else if (cur.total && floatFrame) {
    base.value = sampleFloat(cur.set, floatFrame.data, at)
  }
  setProbe(base)
  void exactProbe(at, cur, t)
  void nearestStation(at)
}

function sampleFloat(set: FrameSet, data: Float32Array, at: [number, number]) {
  const d = set.domain
  const [w, s, e, n] = d.bbox
  const fx = ((at[0] - w) / (e - w)) * (d.nx - 1)
  const fyN = ((n - at[1]) / (n - s)) * (d.ny - 1)
  const fy = d.northFirst ? fyN : d.ny - 1 - fyN
  if (fx < 0 || fy < 0 || fx > d.nx - 1 || fy > d.ny - 1) return null
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(d.nx - 1, x0 + 1), y1 = Math.min(d.ny - 1, y0 + 1)
  const tx = fx - x0, ty = fy - y0
  const v = (x: number, y: number) => data[(y * d.nx + x) * 4]
  return v(x0, y0) * (1 - tx) * (1 - ty) + v(x1, y0) * tx * (1 - ty) + v(x0, y1) * (1 - tx) * ty + v(x1, y1) * tx * ty
}

/* eslint-disable @typescript-eslint/no-explicit-any */

// The server's point forecast at a moment (GET /api/fields/point?at=): {values: [{var, value,
// from_deg, model, run, ...}], unknown: [...]}. Older shapes are read too: rows of {time,
// <var>: value}, or columns ({times: [...], <var>: [...]}).
export function readPoint(body: any, variable: string): { value: number; from: number | null; model: string | null } | null {
  const row = Array.isArray(body?.values) ? body.values.find((v: any) => v?.var === variable) : null
  if (!row || typeof row.value !== "number") return null
  return { value: row.value, from: typeof row.from_deg === "number" ? row.from_deg : null, model: row.model ?? null }
}

export function readPointValue(body: any, variable: string, t: number): number | null {
  const direct = readPoint(body, variable)
  if (direct) return direct.value
  const near = (times: number[], values: (number | null)[]) => {
    let best = -1, d = Infinity
    times.forEach((x, i) => { const dd = Math.abs(x - t); if (dd < d) { d = dd; best = i } })
    return best >= 0 && d <= 90 * 60e3 ? values[best] ?? null : null
  }
  const parse = (x: any) => (typeof x === "number" ? (x < 1e11 ? x * 1000 : x) : Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(x)) ? String(x) : `${x}Z`))
  const rows = Array.isArray(body) ? body : Array.isArray(body?.rows) ? body.rows : Array.isArray(body?.hours) ? body.hours : null
  if (rows) {
    const times = rows.map((r: any) => parse(r.t ?? r.time ?? r.at ?? r.valid))
    const values = rows.map((r: any) => {
      const x = r[variable] ?? r.values?.[variable] ?? r.value
      return typeof x === "number" ? x : x && typeof x === "object" && typeof x.speed === "number" ? x.speed : null
    })
    return near(times, values)
  }
  const cols = body?.hourly ?? body?.columns ?? body
  const times = (cols?.time ?? cols?.times)?.map(parse)
  const values = cols?.[variable] ?? cols?.variables?.[variable]
  if (Array.isArray(times) && Array.isArray(values)) return near(times, values)
  return null
}

async function exactProbe(at: [number, number], cur: NonNullable<typeof current>, t: number) {
  probeAbort?.abort()
  const ac = (probeAbort = new AbortController())
  const q = new URLSearchParams({ lat: at[1].toFixed(5), lon: at[0].toFixed(5), model: cur.set.model.id, at: new Date(t).toISOString().slice(0, 16) + "Z" })
  try {
    const res = await fetch(`/api/fields/point?${q}`, { signal: ac.signal })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `The server answered ${res.status}`)
    if (ac.signal.aborted) return
    const p = useForecast.getState().probe
    if (!p || p.at !== at) return
    const v = cur.total ? null : readPointValue(body, cur.set.variable.id, t)
    // The wind there too (from the weather model: the point asks the model on show, which for
    // the sea or the air has no wind, so a second question goes to the default model).
    let wind = readPoint(body, "wind10m")
    if (!wind && cur.shown.layer.id !== "wind") {
      const q2 = new URLSearchParams({ lat: q.get("lat")!, lon: q.get("lon")!, at: q.get("at")! })
      const b2 = await fetch(`/api/fields/point?${q2}`, { signal: ac.signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      wind = b2 ? readPoint(b2, "wind10m") : null
    }
    const own = cur.shown.layer.id === "wind" ? readPoint(body, cur.set.variable.id) : null
    setProbe({
      ...p, status: "ready",
      value: v ?? p.value, exact: v !== null,
      wind: wind ? { speed: wind.value, from: wind.from } : own ? { speed: own.value, from: own.from } : p.wind,
    })
  } catch (e) {
    if (ac.signal.aborted) return
    const p = useForecast.getState().probe
    if (!p || p.at !== at) return
    setProbe({ ...p, status: p.value !== null ? "ready" : "error", error: p.value !== null ? null : (e as Error).message })
  }
}

type StationsBody = { stations: { name: string; lat: number; lon: number; kind: string; age_min: number | null; readings: Record<string, { value: number; unit: string; label: string }> }[] }
let stations: Promise<StationsBody | null> | null = null
let stationsAt = 0

async function nearestStation(at: [number, number]) {
  if (!stations || Date.now() - stationsAt > 5 * 60e3) {
    stationsAt = Date.now()
    stations = fetch("/api/environment/stations").then((r) => (r.ok ? r.json() : null)).catch(() => null)
  }
  const body = await stations
  const p = useForecast.getState().probe
  if (!body || !p || p.at !== at) return
  const R = 6371
  const km = (lat: number, lon: number) => {
    const dLat = ((lat - at[1]) * Math.PI) / 180, dLon = ((lon - at[0]) * Math.PI) / 180
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((at[1] * Math.PI) / 180) * Math.cos((lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(a))
  }
  const weather = body.stations.filter((s) => s.kind === "weather_station")
  const best = weather.map((s) => ({ s, d: km(s.lat, s.lon) })).sort((a, b) => a.d - b.d)[0]
  if (!best || best.d > 40) return
  const q = current?.shown.option.quantity
  const key = Object.keys(best.s.readings).find((k) => (q === "speed" ? /wind/i : q === "temperature" ? /temp/i : q === "rain_rate" || q === "rain_total" ? /rain/i : /^$/).test(k))
  const r = key ? best.s.readings[key] : null
  setProbe({ ...p, station: { name: best.s.name, km: best.d, ageMin: best.s.age_min, reading: r ? `${r.value} ${r.unit}`.trim() : null } })
}

// Ask again for what didn't come (a strip that failed).
export function retryField() {
  if (current) want(current.set, moment())
}

export function closeProbe() {
  probeAbort?.abort()
  setProbe(null)
}

// -- overlays (lib/forecast/overlays.ts) --------------------------------------------------------------

type Attached = {
  overlay: ForecastOverlay
  cleanup: () => void
  listeners: Set<(what: OverlayChange) => void>
  sets: Set<FrameSet> // the frame sets it asked for: kept fetched, wanted around the moment, never freed while attached
  layers: string[] // its own map layers, kept above the field
}
const attached = new Map<string, Attached>()

function overlayLayers() {
  return [...attached.values()].flatMap((a) => a.layers)
}

function emit(what: OverlayChange, only?: (a: Attached) => boolean) {
  for (const a of attached.values()) {
    if (only && !only(a)) continue
    for (const fn of [...a.listeners]) {
      try { fn(what) } catch (e) { console.error(`forecast overlay ${a.overlay.id}:`, e) }
    }
  }
}

const toValue = (c: { value: number; covered: boolean; u?: number; w?: number } | null): OverlayValue | null =>
  c ? { value: c.value, covered: c.covered, ...(c.u !== undefined ? { u: c.u, v: c.w } : {}) } : null

function framesFor(a: Attached, variable: string, opts: { model?: string } = {}): OverlayFrames | null {
  const s = useForecast.getState()
  const cat = s.catalog
  if (!cat) return null
  const v = cat.variables.find((x) => x.id === variable)
  if (!v) return null
  const pick = (id: string | undefined | null) => {
    const m = id ? modelById(cat, id) : null
    return m && v.models.includes(m.id) && m.times.length ? m : null
  }
  const model = pick(opts.model) ?? pick(current?.set.model.id) ?? v.models.map(pick).find((m) => !!m) ?? null
  if (!model) return null
  const domain = domainFor(cat, v, model)
  if (!domain) return null
  const set = frameSet(domain, v, model)
  if (!a.sets.has(set)) { a.sets.add(set); want(set, moment()) }
  touch(set)
  // The field's own run glides with it; any other run is read at the clock's moment.
  const position = () => {
    if (current && !current.total && current.set.key === set.key && shownIndex !== null) return positionAt(shownIndex, set.times.length)
    return framePosition(set.times, moment(), HALF_HOUR)
  }
  return {
    variable: v, model, domain, times: set.times, position,
    ready: () => { const p = position(); return !!p && hasFrames(set, p.a, p.b) },
    frame: (i) => set.frames[i] ?? null,
    cell: (i, c) => { const f = set.frames[i]; return f ? toValue(cellValue(v, f, c)) : null },
    sample: (lon, lat) => {
      const p = position()
      if (!p) return null
      const r = sampleAt(set, p.a, p.b, p.w, lon, lat)
      return r ? { value: r.value, covered: r.covered, ...(r.u !== undefined ? { u: r.u, v: r.v } : {}) } : null
    },
  }
}

function attach(o: ForecastOverlay) {
  const map = getMap()
  if (!map) return
  const a: Attached = { overlay: o, cleanup: () => {}, listeners: new Set(), sets: new Set(), layers: [] }
  attached.set(o.id, a)
  const ctx: OverlayContext = {
    map,
    beforeId: () => (map.getLayer(COAST) ? COAST : firstLabelLayer()),
    ownLayers: (ids) => { a.layers = [...new Set([...a.layers, ...ids])]; place() },
    shown: () => {
      const s = useForecast.getState()
      const sh = shown(s)
      return {
        layer: sh?.layer.id ?? "wind", option: sh?.option.id ?? "", variable: sh?.variable?.id ?? null,
        model: sh?.model?.id ?? null, group: sh?.layer.group ?? "weather", speedUnit: s.speedUnit, colourBlind: s.colourBlind,
      }
    },
    catalog: () => useForecast.getState().catalog!,
    moment,
    playing: () => useClock.getState().playing,
    reducedMotion: () => reduce.matches,
    frames: (variable, opts) => framesFor(a, variable, opts),
    sample: (variable, lon, lat, opts) => framesFor(a, variable, opts)?.sample(lon, lat) ?? null,
    onChange: (fn) => { a.listeners.add(fn); return () => { a.listeners.delete(fn) } },
    repaint: () => map.triggerRepaint(),
  }
  try {
    a.cleanup = o.attach(ctx) ?? (() => {})
  } catch (e) {
    console.error(`forecast overlay ${o.id} failed to attach:`, e)
  }
  place()
}

function detach(id: string) {
  const a = attached.get(id)
  if (!a) return
  attached.delete(id)
  a.listeners.clear()
  try { a.cleanup() } catch (e) { console.error(`forecast overlay ${id} failed to clean up:`, e) }
}

// Attach what should be on (the workspace open, a layer it applies to on show, its switch on);
// detach the rest, and any overlay registered again since it was attached.
function syncOverlays() {
  const s = useForecast.getState()
  const sh = on && s.catalog ? shown(s) : null
  const list = useOverlays.getState().list
  const wanted = new Map<string, ForecastOverlay>()
  if (sh) for (const o of list) if (overlayOn(s.overlays, o, sh.layer.id)) wanted.set(o.id, o)
  for (const [id, a] of [...attached]) if (wanted.get(id) !== a.overlay) detach(id)
  for (const o of wanted.values()) if (!attached.has(o.id)) attach(o)
}

// Keep the overlays' frames coming around the clock's moment.
function wantOverlayFrames() {
  const t = moment()
  for (const a of attached.values()) for (const set of a.sets) { touch(set); want(set, t) }
}

// -- open and close ----------------------------------------------------------------------------------

export function showForecastMap(show: boolean) {
  if (show === on) return
  on = show
  const map = getMap()
  if (!map) return
  if (show) {
    onStyleReady(() => {
      if (!on) return
      addLayers(map)
      useForecast.setState({ drawing: field.failed ? "simple" : "webgl2" })
      void loadStatics()
      sync()
    })
    syncStep()
  } else {
    cancelAnimationFrame(raf)
    raf = 0
    glide = null
    shownIndex = null
    current = null
    syncOverlays() // detaches them all
    field.setSpec(null, null)
    removeLayers(map)
    setTrackMarks("forecast", [])
    syncStep()
    closeProbe()
    setField({ status: "idle" })
  }
}

// The clock's step: the reader's 1 or 3 hours, never finer than the model's own frames (the
// Department's WRF has one every 3 hours, so 1 hour would only land between them).
function clockStep() {
  const finest = current ? finestStep(current.set.times) : 1
  return Math.max(useForecast.getState().stepH, finest) * HOUR
}

// What the panel shows of the moment: the model's step there and how the field is doing.
export function momentNote() {
  const cur = current
  if (!cur) return null
  const t = moment()
  return { step: stepAt(cur.set.times, t), at: fmtMoment(t) }
}

let started = false
export function startForecastMap() {
  if (started) return
  started = true
  useForecast.subscribe((s, p) => {
    if (s.catalog !== p.catalog) void loadStatics()
    if (s.layer !== p.layer || s.options !== p.options || s.models !== p.models || s.catalog !== p.catalog || s.colourBlind !== p.colourBlind) sync()
    else if (s.overlays !== p.overlays) syncOverlays()
    if (s.speedUnit !== p.speedUnit || s.colourBlind !== p.colourBlind) emit("units")
    if (s.stepH !== p.stepH && on) syncStep()
  })
  useOverlays.subscribe(() => syncOverlays())
  useClock.subscribe((s, p) => {
    if (!on) return
    if (s.at !== p.at || (s.at === null && s.now !== p.now)) {
      if (current) {
        want(current.set, moment())
        syncTime(s.playing)
      }
      wantOverlayFrames()
      emit("moment")
    } else if (s.range !== p.range && current?.total) syncTime(false)
  })
  onFrames((set) => {
    if (on) emit("frames", (a) => a.sets.has(set))
    if (!on || !current || set.key !== current.set.key) return
    if (current.total) syncTime(false)
    else {
      field.setSpec(current.spec, set)
      const p = framePosition(set.times, moment(), HALF_HOUR)
      if (p) {
        if (field.failed && shownIndex !== null) apply(shownIndex)
        status(set, hasFrames(set, p.a, p.b))
      } else status(set, false)
    }
  })
  onFreed((key) => field.free(key))
  // What is on show is never freed, however long the clock stands still.
  window.setInterval(() => {
    if (!on) return
    if (current) touch(current.set)
    for (const a of attached.values()) for (const set of a.sets) touch(set)
  }, 60e3)
  reduce.addEventListener("change", () => {
    if (glide) { glide = null; if (current) syncTime(false) }
    emit("motion")
  })
  // The field lightens a touch as the map goes to its day colours.
  let lastDay = mapLightNow().day
  onMapLight((l) => {
    if (l.day === lastDay || (Math.abs(l.day - lastDay) < 0.02 && l.day > 0 && l.day < 1)) return
    lastDay = l.day
    if (on) syncOpacity()
  })
  // The overlays' own colours (lines, labels, particles) follow the side by themselves; the
  // places of the layers among the base map's do not change.
  let lastBase = useMapUi.getState().basemap
  useMapUi.subscribe((st) => {
    if (st.basemap === lastBase) return
    lastBase = st.basemap
    if (on) emit("place")
  })
  const hook = () => {
    const map = getMap()
    if (!map) { window.setTimeout(hook, 200); return }
    map.on("zoom", syncOpacity)
    map.on("style.load", () => { if (on) { addLayers(map); sync() } })
  }
  hook()
  // For checking in a browser test: the set on show and its state.
  ;(window as unknown as { __forecast: unknown }).__forecast = {
    state: useForecast.getState,
    current: () => current && { key: current.set.key, times: current.set.times.length, spec: { ...current.spec, ramp: undefined } },
    set: (key: string) => getSet(key),
    cost: () => field.lastCost,
    layerTime: () => field.time(),
    layer: field, // for timing frames in a browser check
    ready: () => field.ready(),
  }
}
