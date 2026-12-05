/* The city clock: one moment for the whole twin. Live by default; moved back, the night lamps,
   the layers on the map, the strip, the sky, the inspector and every chart's time line show that
   moment from the twin's memory. A replay (a chat time-lapse, or a range from set_city_time) is a
   range on the clock with play, pause and speed. Compare puts a second moment beside the first,
   as a swipe across the map.

   Moments are instants (epoch ms). The API and links use Nicosia wall time ("2026-11-21T21:00");
   charts read wall time as browser-local ms (see wallMs). */
import { create } from "zustand"

import {
  clockKinds, clockTrafficDays, onClock, putLamps, putStates, putTrafficDay, setClockView, setSwipeAt,
  type FC, type StatesAt, type TrafficDayHours,
} from "@/lib/map/engine"
import { LAMPS_FROM_ALTITUDE } from "@/lib/map/light"
import { nicosiaWallToDate, skyAt } from "@/lib/map/sky"
import type { Playback } from "@/lib/map/answer-geometry"
import { stepInstant } from "@/lib/plot-time"
import { ago, isFutureAt, relativeMoment } from "@/lib/clock-time"
import { stepFrom } from "@/lib/forecast/time"
import type { Weather } from "@/lib/weather/look"

export { ago, isFutureAt, relativeMoment }

export const STEP_MS = 15 * 60e3 // the clock's moments are quarter hours
const HOUR = 3600e3
const DAY = 24 * HOUR
export const MAX_BACK_MS = 62 * DAY

export type Span = "6h" | "day" | "week" | "month"
export const SPANS: { id: Span; label: string; ms: number; play: number }[] = [
  { id: "6h", label: "6 h", ms: 6 * HOUR, play: STEP_MS },
  { id: "day", label: "Day", ms: DAY, play: STEP_MS },
  { id: "week", label: "Week", ms: 7 * DAY, play: HOUR },
  { id: "month", label: "Month", ms: 31 * DAY, play: 3 * HOUR },
]
export const SPEEDS = [1, 2, 4, 8]

export type Range = {
  start: number; end: number; step: number; title: string
  ref?: string // the map layer whose frames these are
  times?: number[] // that layer's frame moments
  live?: boolean // the range runs up to now
  geometry?: boolean // exact offset-bearing instants, including times beyond now
}
export type Compare = { offset: number } | { at: number }
export type Pin = { at: number; label: string }
export type Readout = { unknown?: boolean; reason?: string | null; coverage_pct?: number }
export type Strip = {
  at?: string; label?: string; live?: boolean; future?: boolean
  lights?: Readout & { on?: number; total?: number; as_of?: string | null; future?: boolean }
  parking?: Readout & { free?: number; total?: number; future?: boolean }
  bins?: Readout & { full?: number; total?: number; future?: boolean }
  air?: Readout & { caqi?: number; band?: string; stations?: number; future?: boolean }
  weather?: Weather & {
    temp_c: number; sky: string; daylight: boolean
    provider?: string; provider_name?: string; forecast?: boolean; step_hours?: number
  } // with what the map draws (lib/weather)
  forecast?: {
    provider: string; provider_name: string; short: string; tier: string
    horizon_days?: number; predicted: string[]
  }
  registers?: { buildings: number }
  // Live mobility (now only: the strip leaves them out at a past or future moment).
  buses?: { running: number; lines?: number; late?: number }
  slowest_road?: { id: string; name: string; segment: string; speed_kmh: number; free_flow_kmh: number | null; state: string }
}
export type ForecastMeta = {
  id: string; name: string; short: string; tier: string; horizonDays: number; predicted: string[]
}
export type Track = {
  status: string; message?: string
  start: number // the first hour of the coverage arrays
  coverage: number[] // per hour, share of every device the memory covers (0 to 100)
  kinds: Record<string, number[]>
  events: { t: number; full_bins: number; air: number; faults: number }[]
  earliest: number | null
  weatherFrom: number | null // the oldest hour of weather the memory holds (it can be years back)
  forecastTo: number | null // the furthest future hour of weather forecast available
  forecastProvider: ForecastMeta | null
}

type ClockState = {
  now: number
  at: number | null // null: live
  range: Range | null
  playing: boolean
  speed: number
  compare: Compare | null
  span: Span
  windowEnd: number // the track shows [windowEnd - span, windowEnd]
  track: Track | null
  pins: Pin[]
  strip: Strip | null // the strip at the clock's moment (live or past)
  compareStrip: Strip | null
  loading: boolean // the moment's data is on its way
  error: string | null
  expanded: boolean // the console shown, or folded into the now line
  swipe: number // where the compare swipe divides the open map, 0 to 1
  // A forecast's own step (the Weather workspace: 1 or 3 hours): the arrow keys and play step
  // by it, on the model's grid, and the track names the days. Null everywhere else.
  forecastStep: number | null
  // A finer grain than the quarter hour, while a layer whose frames come more often is on show
  // (the satellite's ten minutes): moments, steps and plays fall on it. Null: quarter hours.
  grain: number | null
}

// Folded into the now line until someone opens it (then remembered on this device). A new key:
// the old one remembered the console open, as it used to start.
const EXPANDED_KEY = "twin.clock.shown"
function readExpanded() {
  try {
    const v = localStorage.getItem(EXPANDED_KEY)
    if (v !== null) return v === "1"
  } catch { /* private mode */ }
  return false
}

export const useClock = create<ClockState>(() => ({
  now: Date.now(), at: null, range: null, playing: false, speed: 1, compare: null, span: "day",
  windowEnd: Date.now(), track: null, pins: [], strip: null, compareStrip: null, loading: false,
  error: null, expanded: readExpanded(), swipe: 0.5, forecastStep: null, grain: null,
}))
const set = useClock.setState
const get = useClock.getState

// -- time ---------------------------------------------------------------------------------------

// The clock's grain: a quarter hour, or the finer one a layer on show asks for.
export function grainMs(s = get()) {
  return s.grain && s.grain < STEP_MS ? s.grain : STEP_MS
}

export const snap = (t: number) => {
  const g = grainMs()
  return Math.floor(t / g) * g
}

// A layer whose frames come more often than every quarter hour (null to go back to quarter hours).
export function setClockGrain(ms: number | null) {
  const s = get()
  if (s.grain === ms) return
  set({ grain: ms })
  // A moment asked for just before (a link's 09:10, snapped to 09:00 on the quarter hours) lands
  // where it was asked once the finer grain arrives.
  if (ms && asked !== null && s.at !== null && Math.abs(asked - s.at) < STEP_MS && !s.range?.geometry) setAt(asked, { keepPlaying: true })
}

// Nicosia wall time, as the API and links write it: "2026-11-21T21:00".
export function toWall(t: number) {
  return new Date(t).toLocaleString("sv-SE", { timeZone: "Asia/Nicosia", hour12: false }).slice(0, 16).replace(" ", "T")
}

export function fromWall(s: string) {
  return nicosiaWallToDate(s).getTime()
}

// Wall time read as browser-local ms: how Vega reads the charts' times, and how the charts'
// `_t` line is set.
export function wallMs(t: number) {
  return Date.parse(toWall(t))
}

const yearOf = (t: number) => new Date(t).toLocaleDateString("en-GB", { timeZone: "Asia/Nicosia", year: "numeric" })

// A moment as people read it; the year shows when asked for, and always for another year than this.
export function fmtMoment(t: number, opts: { year?: boolean; weekday?: boolean } = {}) {
  const d = new Date(t)
  const day = d.toLocaleDateString("en-GB", {
    timeZone: "Asia/Nicosia", weekday: opts.weekday === false ? undefined : "short", day: "numeric", month: "short",
    year: opts.year || yearOf(t) !== yearOf(Date.now()) ? "numeric" : undefined,
  })
  const time = d.toLocaleTimeString("en-GB", { timeZone: "Asia/Nicosia", hour: "2-digit", minute: "2-digit" })
  return `${day}, ${time}`
}

export function fmtTime(t: number) {
  return new Date(t).toLocaleTimeString("en-GB", { timeZone: "Asia/Nicosia", hour: "2-digit", minute: "2-digit" })
}

export function isFuture(s = get()) {
  return isFutureAt(s.at, s.now)
}

// "last week", "yesterday" or the compared moment itself.
export function compareName(c: Compare | null, other: number | null) {
  if (!c || other === null) return null
  if ("offset" in c) return c.offset === -7 * DAY ? "last week" : c.offset === -DAY ? "yesterday" : fmtMoment(other)
  return fmtMoment(other)
}

export function spanMs(span: Span) {
  return SPANS.find((s) => s.id === span)!.ms
}

// The oldest moment the devices go back to: the memory's oldest record, and never past 62 days.
export function devicesFrom(s = get()) {
  const floor = s.now - MAX_BACK_MS
  return snap(Math.max(floor, s.track?.earliest ?? floor))
}

// The oldest moment the clock goes to: as far as the devices go, or further back while the memory
// holds the weather from further back (the devices read as unknown there).
export function earliest(s = get()) {
  const devices = devicesFrom(s)
  const weather = s.track?.weatherFrom
  return weather != null && weather < devices ? snap(weather) : devices
}

// The furthest moment the clock goes to: now, or the active weather forecast horizon.
export function latest(s = get()) {
  const forecast = s.track?.forecastTo
  return forecast != null && forecast > s.now ? snap(forecast) : s.now
}

export function compareAt(s = get()): number | null {
  if (!s.compare) return null
  const base = s.at ?? s.now
  return "offset" in s.compare ? snap(base + s.compare.offset) : s.compare.at
}

export function moment(s = get()) {
  return s.at ?? s.now
}

// -- moving the clock ---------------------------------------------------------------------------

function liveWindowEnd(span: Span, now: number, s = get()) {
  const ms = spanMs(span)
  const ceil = latest(s)
  // A forecast's workspace looks mostly ahead: the days to come, with a little of today behind.
  if (ceil > now) return Math.min(ceil, now + ms * (s.forecastStep ? 0.9 : 0.35))
  return now
}

function clampWindow(end: number, span: Span, now: number, s = get()) {
  const ms = spanMs(span)
  const ceil = Math.max(now, latest(s))
  const floor = Math.min(ceil, earliest(s) + ms)
  return Math.min(ceil, Math.max(end, floor))
}

// Keep `t` inside the track's window, moving the window as little as possible (with a tenth of
// it to spare at the edge it moved towards).
function follow(t: number, s = get()) {
  const ms = spanMs(s.span)
  let end = s.windowEnd
  if (t > end - ms * 0.02) end = t + ms * 0.1
  else if (t < end - ms * 0.98) end = t + ms * 0.9
  return clampWindow(end, s.span, s.now, s)
}

// A moment asked for (a link, the chat) before the track said how far back/ahead it reaches:
// applied again once the track is in.
let wanted: number | null = null

let asked: number | null = null // the last moment asked for, before snapping

export function setAt(t: number | null, opts: { keepPlaying?: boolean } = {}) {
  const s = get()
  asked = t
  wanted = t !== null && s.track === null && (t < earliest(s) || t > s.now) ? t : null
  if (t !== null && s.range?.geometry) t = Math.max(s.range.start, Math.min(s.range.end, t))
  else {
    if (t !== null && Math.abs(t - s.now) <= 60e3) t = null
    if (t !== null) t = Math.max(earliest(s), Math.min(latest(s), snap(t)))
  }
  const playing = opts.keepPlaying ? s.playing : false
  if (playing !== s.playing) stopLoop()
  set({ at: t, playing, windowEnd: t === null ? liveWindowEnd(s.span, s.now, s) : follow(t, s) })
}

export function goLive() {
  stopLoop()
  set((s) => ({ at: null, playing: false, windowEnd: liveWindowEnd(s.span, s.now, s) }))
}

export function stepBy(ms: number) {
  const s = get()
  const from = s.at ?? s.now
  setAt(from + ms)
}

// A layer on show whose frames come at times of their own (the satellite's pictures) can step
// the clock a frame at a time: it gives the next moment, "live", or null for the clock's own step.
export type ClockStepper = (from: number, dir: 1 | -1, live: boolean) => number | "live" | null
let stepper: ClockStepper | null = null
export function setClockStepper(fn: ClockStepper | null) {
  stepper = fn
}

// One step back or forward: a frame of the layer on show when it steps by its own, the
// forecast's step on the model's grid while a forecast sets one, else a quarter hour (an hour
// with `big`).
export function stepClock(dir: 1 | -1, big = false) {
  const s = get()
  const from = s.at ?? s.now
  if (stepper && !s.range && !big) {
    const to = stepper(from, dir, s.at === null)
    if (to === "live") { goLive(); return }
    if (to !== null) { setAt(to); return }
  }
  if (s.forecastStep && !s.range) setAt(big ? stepFrom(from, 6 * HOUR, dir) : stepFrom(from, s.forecastStep, dir))
  else if (s.grain && !s.range && !big) setAt(stepFrom(from, grainMs(s), dir))
  else stepBy(dir * (big ? HOUR : STEP_MS))
}

// The Weather workspace's step (null to go back to the clock's own quarter hours).
export function setForecastStep(ms: number | null) {
  set({ forecastStep: ms })
  const s = get()
  if (s.at === null && !s.range) set({ windowEnd: liveWindowEnd(s.span, s.now, s) })
}

export function setSpan(span: Span) {
  const s = get()
  const t = s.at ?? s.now
  const ms = spanMs(span)
  set({
    span,
    windowEnd: s.at === null ? liveWindowEnd(span, s.now, s) : clampWindow(t + ms / 2, span, s.now, s),
  })
}

export function panWindow(direction: -1 | 1) {
  const s = get()
  const ms = spanMs(s.span)
  set({ windowEnd: clampWindow(s.windowEnd + direction * ms * 0.75, s.span, s.now, s) })
}

// Put the keyboard on a part of the city clock (marked data-clock-part) once the page has
// redrawn: the track's slider, the toggle that shows or hides the track, play or compare.
export function focusClock(part: "track" | "toggle" | "play" | "compare") {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`[data-clock-part="${part}"]`)
    const target = el?.querySelector<HTMLElement>("input") ?? el
    target?.focus({ preventScroll: true })
  }))
}

// Shown or folded. A workspace that opens the clock for its own sake says not to remember it, so
// the reader's own choice is what comes back when it closes.
export function setExpanded(expanded: boolean, opts: { remember?: boolean } = {}) {
  set({ expanded })
  if (opts.remember === false) return
  try { localStorage.setItem(EXPANDED_KEY, expanded ? "1" : "0") } catch { /* private mode */ }
}

export function setSwipe(x: number) {
  set({ swipe: Math.max(0.04, Math.min(0.96, x)) })
}

export function setCompare(c: Compare | null) {
  set({ compare: c, compareStrip: null })
}

export function addPin(at: number, label: string) {
  set((s) => ({ pins: [...s.pins.filter((p) => Math.abs(p.at - at) > STEP_MS / 2), { at, label }].slice(-12) }))
}

// -- ranges and playback ------------------------------------------------------------------------

export function setRange(r: Range | null, opts: { play?: boolean; at?: number } = {}) {
  stopLoop()
  if (!r) { set({ range: null, playing: false }); return }
  const s = get()
  const ms = spanMs(s.span)
  const len = r.end - r.start
  // Show the whole range: the smallest span that holds it, ending a little after it.
  const span = len <= ms ? s.span : (SPANS.find((x) => x.ms >= len * 1.1) ?? SPANS[SPANS.length - 1]).id
  set({ range: r, span, windowEnd: clampWindow(r.end + spanMs(span) * 0.04, span, s.now) })
  setAt(opts.at ?? r.start)
  if (opts.play) play()
}

export function clearRange() {
  const s = get()
  setRange(null)
  if (s.range?.geometry) setAt(s.at)
}

// The moments a play steps through: a layer's own frames, else every `step` across the range
// (or, with no range, forward from the moment to now at the span's pace).
function nextMoment(s = get()): number | null {
  const t = s.at ?? s.now
  const r = s.range
  if (r?.geometry) {
    if (t >= r.end) return null
    if (t < r.start) return r.start
    return Math.min(r.end, r.start + (Math.floor((t - r.start) / r.step) + 1) * r.step)
  }
  if (r?.times?.length) {
    const next = r.times.find((x) => x > t + 1)
    return next ?? null
  }
  const step = r?.step ?? s.forecastStep ?? spanPlay(s)
  const next = !r && s.forecastStep ? stepFrom(t, s.forecastStep, 1) : snap(t + step)
  const end = r ? (r.live ? s.now : r.end) : latest(s)
  return next > end + 1 ? null : next
}

// The span's own pace when nothing else sets one: a quarter hour (or the finer grain) for 6 hours
// and a day, an hour for a week, three for a month.
function spanPlay(s = get()) {
  const play = SPANS.find((x) => x.id === s.span)!.play
  return play === STEP_MS ? grainMs(s) : play
}

let loop: number | undefined
function stopLoop() {
  clearTimeout(loop)
  loop = undefined
}

export function play() {
  const s = get()
  const step = s.forecastStep ?? spanPlay(s)
  // At the end (or live), start over from the range's start, forward into forecast, or a span back.
  const atEnd = s.at === null || nextMoment(s) === null
  if (atEnd) {
    if (s.range) setAt(s.range.start)
    else if (s.at === null && latest(s) > s.now + step) setAt(s.forecastStep ? stepFrom(s.now, step, 1) : snap(s.now) + step)
    else if (s.at === null) setAt(s.now - spanMs(s.span) * 0.5)
    else if (latest(s) > s.now + step) setAt(s.forecastStep ? stepFrom(s.now, step, 1) : snap(s.now) + step)
    else return
  }
  set({ playing: true })
  loop = window.setTimeout(tick, FRAME_MS / get().speed)
}

export function pause() {
  stopLoop()
  set({ playing: false })
}

export function stepToTimes(times: number[], dir: 1 | -1) {
  const s = get()
  const next = stepInstant(times, s.at, dir, s.now)
  if (next === null) return
  pause()
  setAt(next)
}

export function playTimes(times: number[], title: string) {
  const s = get()
  if (s.playing) { pause(); return }
  const past = times.filter((t) => t <= s.now + 60e3)
  if (past.length < 2) return
  let step = Infinity
  for (let i = 1; i < past.length; i++) {
    const d = past[i] - past[i - 1]
    if (d > 0 && d < step) step = d
  }
  if (!Number.isFinite(step)) step = HOUR
  const startAt = s.at !== null && s.at >= past[0] && s.at < past[past.length - 1] ? s.at : past[0]
  setRange({
    start: past[0],
    end: past[past.length - 1],
    step,
    title,
    times: past,
    live: past[past.length - 1] >= s.now - step * 1.5,
  }, { play: true, at: startAt })
}

export function togglePlay() {
  if (get().playing) pause()
  else play()
}

export function cycleSpeed() {
  set((s) => ({ speed: SPEEDS[(SPEEDS.indexOf(s.speed) + 1) % SPEEDS.length] }))
}

// How long a played step lasts at 1x (a forecast field glides across it).
export const FRAME_MS = 650
async function tick() {
  const s = get()
  if (!s.playing) return
  const next = nextMoment(s)
  if (next === null) {
    if (s.range ? s.range.live : latest(s) <= s.now) goLive() // played up to now: the clock is live again
    else pause()
    return
  }
  const t0 = performance.now()
  setAt(next, { keepPlaying: true })
  if (s.range?.geometry && next === s.range.end) { pause(); return }
  // A moment read from the server is on the map before the next one is asked for.
  await settled()
  if (!get().playing) return
  loop = window.setTimeout(tick, Math.max(0, FRAME_MS / get().speed - (performance.now() - t0)))
}

// -- what the twin looks like at the moment -----------------------------------------------------

let ctrl: AbortController | null = null
let pending: Promise<void> = Promise.resolve()
let timer: number | undefined

function settled() {
  return Promise.race([pending, new Promise<void>((r) => setTimeout(r, 4000))])
}

async function json<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body.detail === "string" ? body.detail : `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

const stripCache = new Map<number, Strip>()
const lampsCache = new Map<number, FC>()
const statesCache = new Map<string, StatesAt>()
const trafficDayCache = new Map<string, TrafficDayHours>()

function remember<K, V>(m: Map<K, V>, k: K, v: V, limit = 160) {
  m.set(k, v)
  if (m.size > limit) m.delete(m.keys().next().value as K)
}

// Everything the map and the strip need for one moment, from the caches or the server: the
// strip, the lamps (when it was dark) and the devices of every kind a layer on the map shows.
async function loadMoment(t: number, signal: AbortSignal) {
  const q = `at=${encodeURIComponent(toWall(t))}`
  if (isFutureAt(t, get().now)) {
    if (!stripCache.has(t)) {
      const strip = await json<Strip>(`/api/overview?${q}`, signal)
      if (signal.aborted) return
      remember(stripCache, t, strip)
    }
    putLamps(t, { type: "FeatureCollection", features: [] })
    for (const kind of clockKinds(t)) {
      putStates(t, kind, {
        kind, at: toWall(t), label: fmtMoment(t), known: false, coverage_pct: 0,
        reason: "not predicted yet", colors: { unknown: "#8798b0" }, devices: {},
      })
    }
    return stripCache.get(t)
  }
  const jobs: Promise<unknown>[] = []
  if (!stripCache.has(t)) jobs.push(json<Strip>(`/api/overview?${q}`, signal).then((s) => remember(stripCache, t, s)))
  // The lamps as they were, from when the first of them come on (the sun about to set) to dawn.
  const dark = skyAt(new Date(t)).sun.altitude < LAMPS_FROM_ALTITUDE
  if (dark && !lampsCache.has(t)) jobs.push(json<FC>(`/api/lamps?${q}`, signal).then((fc) => remember(lampsCache, t, fc)))
  const kinds = clockKinds(t)
  for (const kind of kinds) {
    const key = `${kind}@${t}`
    if (!statesCache.has(key)) jobs.push(json<StatesAt>(`/api/clock/states?kind=${kind}&${q}`, signal).then((st) => remember(statesCache, key, st)))
  }
  // The camera counts reach back 62 days, however far back the weather goes.
  const trafficDays = clockTrafficDays(t).filter((day) => fromWall(`${day}T23:59`) >= get().now - MAX_BACK_MS)
  for (const day of trafficDays) {
    if (!trafficDayCache.has(day)) {
      jobs.push(json<TrafficDayHours>(`/api/traffic-hours?day=${encodeURIComponent(day)}`, signal).then((d) => remember(trafficDayCache, day, d, 16)))
    }
  }
  await Promise.all(jobs)
  if (signal.aborted) return
  if (lampsCache.has(t)) putLamps(t, lampsCache.get(t)!)
  for (const kind of kinds) {
    const st = statesCache.get(`${kind}@${t}`)
    if (st) putStates(t, kind, st)
  }
  for (const day of trafficDays) {
    const d = trafficDayCache.get(day)
    if (d) putTrafficDay(day, d)
  }
  return stripCache.get(t)
}

function load(immediate: boolean) {
  clearTimeout(timer)
  const run = () => {
    ctrl?.abort()
    const mine = (ctrl = new AbortController())
    const s = get()
    const at = s.at
    const other = compareAt(s)
    const jobs: Promise<unknown>[] = []
    if (at !== null && s.range?.geometry && (at >= s.now - 60e3 || at < earliest(s))) {
      set({ strip: null })
    } else if (at !== null) {
      jobs.push(loadMoment(at, mine.signal).then((strip) => { if (!mine.signal.aborted && strip) set({ strip }) }))
    } else {
      jobs.push(loadLive(mine.signal))
    }
    if (other !== null && Math.abs(other - s.now) > 60e3) {
      jobs.push(loadMoment(other, mine.signal).then((strip) => { if (!mine.signal.aborted && strip) set({ compareStrip: strip }) }))
    } else {
      set({ compareStrip: null })
    }
    set({ loading: true, error: null })
    pending = Promise.all(jobs).then(
      () => { if (!mine.signal.aborted) set({ loading: false }) },
      (e: Error) => { if (!mine.signal.aborted && e.name !== "AbortError") set({ loading: false, error: e.message }) },
    )
  }
  // Scrubbing asks for the moment it stops on; playing and keys ask at once.
  if (immediate) run()
  else timer = window.setTimeout(run, 140)
}

let liveAt = 0
async function loadLive(signal: AbortSignal) {
  if (get().strip?.live && Date.now() - liveAt < 55e3) return
  const strip = await json<Strip>("/api/overview", signal)
  liveAt = Date.now()
  if (get().at === null) set({ strip })
}

export async function loadTrack() {
  try {
    const t = await json<any>("/api/clock?days=31", new AbortController().signal) // eslint-disable-line @typescript-eslint/no-explicit-any
    const start = fromWall(t.coverage.start)
    const nextTrack: Track = {
      status: t.status, message: t.message, start, coverage: t.coverage.all, kinds: t.coverage.kinds,
      events: (t.events as { t: string; full_bins: number; air: number; faults: number }[]).map((e) => ({ ...e, t: fromWall(e.t) })),
      earliest: t.earliest ? fromWall(t.earliest) : null,
      weatherFrom: t.weather?.from ? fromWall(t.weather.from) : null,
      forecastTo: t.forecast?.to ? fromWall(t.forecast.to) : null,
      forecastProvider: t.forecast ? {
        id: t.forecast.provider, name: t.forecast.provider_name, short: t.forecast.short,
        tier: t.forecast.tier, horizonDays: t.forecast.horizon_days, predicted: t.forecast.predicted ?? ["weather"],
      } : null,
    }
    set((s) => {
      const nextState = { ...s, track: nextTrack }
      const keepLiveWindow = s.at === null && s.windowEnd <= s.now + 60e3
      return {
        track: nextTrack,
        windowEnd: keepLiveWindow ? liveWindowEnd(s.span, s.now, nextState) : s.windowEnd,
      }
    })
    // A moment asked for before the track came (a link, or a chat answer on a page just opened):
    // now it can be shown. A range asked to play keeps playing, from its start at the earliest.
    if (wanted !== null) {
      const r = get().range
      setAt(r && wanted < r.start ? r.start : wanted, { keepPlaying: true })
    }
  } catch {
    set((s) => ({ track: s.track ?? { status: "error", start: s.now - 31 * DAY, coverage: [], kinds: {}, events: [], earliest: null, weatherFrom: null, forecastTo: null, forecastProvider: null } }))
  }
}

export function clearForecastCaches() {
  const now = get().now
  for (const k of [...stripCache.keys()]) {
    if (isFutureAt(k, now)) stripCache.delete(k)
  }
  liveAt = 0
  void loadTrack()
  load(true)
}

// -- wiring -------------------------------------------------------------------------------------

let started = false
export function startClock() {
  if (started) return
  started = true
  loadTrack()
  window.setInterval(() => {
    const s = get()
    const now = Date.now()
    // The live window follows now (showing the forecast zone beside it); a range that runs to now grows with it.
    set({
      now,
      windowEnd: s.at === null && s.windowEnd <= s.now + spanMs(s.span) * 0.4 ? liveWindowEnd(s.span, now, s) : (s.windowEnd >= s.now - 60e3 && s.windowEnd <= s.now + 60e3 ? liveWindowEnd(s.span, now, s) : s.windowEnd),
      range: s.range?.live ? { ...s.range, end: now } : s.range,
    })
    if (s.at === null) load(true)
  }, 30e3)
  window.setInterval(loadTrack, 5 * 60e3)
  onClock({
    range: rangeFromLayer,
    geometryRange: rangeFromGeometry,
    gone: layerRangeGone,
    reload: reloadMoment,
    covers: (t) => {
      const r = get().range
      return !!r && t >= r.start - r.step / 2 && t <= r.end + r.step / 2
    },
    seek: (t) => { pause(); setAt(t) },
    live: () => goLive(),
  })
  let last = { at: get().at, compare: compareAt(), swipe: get().swipe }
  let lastNow = get().now
  useClock.subscribe((s) => {
    if (s.swipe !== last.swipe) { last.swipe = s.swipe; setSwipeAt(s.swipe) }
    const next = { at: s.at, compare: compareAt(s), swipe: s.swipe }
    const liveTick = next.at === null && lastNow !== s.now
    lastNow = s.now
    if (!liveTick && next.at === last.at && next.compare === last.compare) return
    const keyed = s.playing || (last.at === null) !== (next.at === null)
    last = next
    // The map's light glides to the new moment: across a played step in the step's time, so a
    // time-lapse through dusk never jumps.
    setClockView(next.at, next.compare, s.playing ? FRAME_MS / s.speed : 260)
    if (next.compare === null) set({ compareStrip: null })
    if (!liveTick) load(keyed)
  })
  setSwipeAt(get().swipe)
  setClockView(get().at, compareAt())
  load(true)
}

// Called by the map when what it needs changes (a layer of devices came or went): the moment
// on show is read again for it.
export function reloadMoment() {
  load(true)
}

// A layer with frames (a chat time-lapse) becomes a range on the clock, and plays.
export function rangeFromLayer(ref: string, title: string, iso: string[]) {
  const times = iso.map(fromWall)
  if (times.length < 2) return
  const step = times[1] - times[0]
  const end = times[times.length - 1]
  addPin(times[0], title)
  setRange({ start: times[0], end, step, title, ref, times, live: end >= Date.now() - step * 1.5 }, { play: true })
}

function rangeFromGeometry(ref: string, title: string, playback: Playback) {
  const start = Date.parse(playback.start), end = Date.parse(playback.end)
  setExpanded(true)
  setRange({ start, end, step: playback.step_seconds * 1000, title, ref, geometry: true }, { play: true })
}

export function layerRangeGone(ref: string) {
  if (get().range?.ref === ref) {
    clearRange()
    goLive()
  }
}

// -- commands from the assistant (set_city_time) ------------------------------------------------

type ClockCommand = {
  live?: boolean; at?: string | null; play?: boolean; speed?: number
  range?: { from: string; to: string | null; step_min: number; label: string } | null
  compare?: string | null; compare_offset_min?: number | null
}

export function applyClockCommand(ev: ClockCommand) {
  if (ev.speed && SPEEDS.includes(ev.speed)) set({ speed: ev.speed })
  if (ev.compare === "off") setCompare(null)
  else if (ev.compare_offset_min) setCompare({ offset: ev.compare_offset_min * 60e3 })
  else if (ev.compare) setCompare({ at: snap(fromWall(ev.compare)) })
  if (ev.live) { clearRange(); goLive(); return }
  if (ev.range) {
    const start = fromWall(ev.range.from)
    const end = ev.range.to ? fromWall(ev.range.to) : Date.now()
    const at = ev.at ? fromWall(ev.at) : start
    addPin(start, ev.range.label)
    setRange({ start, end, step: ev.range.step_min * 60e3, title: ev.range.label, live: !ev.range.to }, { play: ev.play, at })
  } else if (ev.at) {
    const t = fromWall(ev.at)
    addPin(t, fmtMoment(t))
    setAt(t)
  }
  setExpanded(true)
}

// What the assistant hears about the clock with each message.
export function clockContext() {
  const s = get()
  const other = compareAt(s)
  return {
    at: s.at !== null ? toWall(s.at) : null,
    range: s.range ? [toWall(s.range.start), toWall(s.range.end)] : null,
    playing: s.playing,
    compare: other !== null ? toWall(other) : null,
    forecast: isFuture(s) || (s.at !== null && !!s.range?.geometry && s.at > s.now),
  }
}
