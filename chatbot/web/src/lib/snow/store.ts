/* The snow at the clock's moment and the flakes it lets fall (docs/snow.md).

   It asks the server where snow falls at the city clock's moment (GET /api/snow, which says how
   it knows: measured at a mountain station, modelled from the forecast, or unknown), and lets the
   flakes (lib/snow/flakes.ts) fall over that ground:
   - on the everyday map, while "Weather on the map" is on and the map's weather isn't held back;
   - in the Weather workspace, through its "Falling snow" overlay (lib/snow/overlay.ts), at the
     workspace's moment and from the field's model;
   - with the "Snow on Troodos" trial in the weather settings (never remembered), laid over
     Troodos above 1,400 m on a day without snow, so the flakes can be seen and checked.
   The line on the Outside card (components/snow/outside.tsx) says it in words, with its basis,
   a way there and the nearest webcam when the webcams answer. Reduced motion: a still scatter of
   flakes. A slow machine: fewer flakes. Nicosia's own weather look is left exactly as it is. */
import { create } from "zustand"

import { STEP_MS, useClock } from "@/lib/clock"
import { getMap, onStyleReady, useMapUi } from "@/lib/map/engine"
import { DAY_LOOK, NIGHT_LOOK, SnowOverlay } from "@/lib/snow/flakes"
import { goThereTarget, nearestWebcam, type SnowAnswer } from "@/lib/snow/mask"
import { onWeatherCamera, onWeatherPlace, useWeatherMap, weatherSuppressed } from "@/lib/weather/map"

export type Webcam = { id: string; name: string; distance_km?: number }

type SnowState = {
  answer: SnowAnswer | null // the snow at the moment shown (or the trial's)
  status: "idle" | "loading" | "ready" | "error"
  trial: boolean // "Snow on Troodos" from the weather settings (never remembered)
  workspace: { at: number; model: string | null } | null // the Weather workspace's overlay, while attached
  flakes: boolean // flakes are on the map
  still: boolean
  webcam: Webcam | null // the nearest webcam to the snow, when the webcams answer
}

export const useSnow = create<SnowState>(() => ({
  answer: null, status: "idle", trial: false, workspace: null, flakes: false,
  still: window.matchMedia("(prefers-reduced-motion: reduce)").matches, webcam: null,
}))
const set = useSnow.setState
const get = useSnow.getState

const overlay = new SnowOverlay()
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")

// -- the answers ---------------------------------------------------------------------------------

const cache = new Map<string, SnowAnswer>()
const asking = new Map<string, Promise<SnowAnswer | null>>()
let wanted = ""
let liveAt = 0

function keyOf() {
  const s = get()
  if (s.trial) return "trial"
  if (s.workspace) return `at=${new Date(Math.round(s.workspace.at / STEP_MS) * STEP_MS).toISOString()}${s.workspace.model ? `&model=${s.workspace.model}` : ""}`
  const c = useClock.getState()
  return c.at === null ? `now:${liveAt}` : `at=${new Date(c.at).toISOString()}`
}

function urlOf(key: string) {
  if (key === "trial") return "/api/snow?trial=troodos"
  if (key.startsWith("now:")) return "/api/snow"
  return `/api/snow?${key}`
}

async function ask(key: string): Promise<SnowAnswer | null> {
  const have = cache.get(key)
  if (have) return have
  const pending = asking.get(key)
  if (pending) return pending
  const p = (async () => {
    try {
      const res = await fetch(urlOf(key))
      if (!res.ok) return null
      const body = (await res.json()) as SnowAnswer
      cache.set(key, body)
      if (cache.size > 80) cache.delete(cache.keys().next().value!)
      return body
    } catch {
      return null
    } finally {
      asking.delete(key)
    }
  })()
  asking.set(key, p)
  return p
}

let timer = 0
function refresh() {
  window.clearTimeout(timer)
  timer = window.setTimeout(load, 120)
}

async function load() {
  const key = keyOf()
  wanted = key
  const have = cache.get(key)
  if (have) { set({ answer: have, status: "ready" }); draw(); return }
  set({ status: "loading" })
  const got = await ask(key)
  if (wanted !== key) return
  set({ answer: got, status: got ? "ready" : "error" })
  draw()
  void findWebcam(got)
}

// The live answer goes stale as the stations report (every 10 minutes): asked again every 5.
window.setInterval(() => {
  if (useClock.getState().at !== null || get().trial) return
  liveAt++
  refresh()
}, 5 * 60e3)

// -- the flakes ----------------------------------------------------------------------------------

function shows() {
  const s = get()
  const w = useWeatherMap.getState()
  if (!w.on) return false
  if (!s.workspace && weatherSuppressed()) return false // the workspace without its overlay
  return !!s.answer && s.answer.state === "snowing" && !!s.answer.mask
}

function draw() {
  const map = getMap()
  const on = shows()
  if (get().flakes !== on) set({ flakes: on })
  const a = get().answer
  const terrain = map?.getTerrain()?.exaggeration ?? 0
  const look = useMapUi.getState().basemap === "day" ? DAY_LOOK : NIGHT_LOOK
  overlay.set(on && a?.mask ? { mask: a.mask, look, terrain } : null, !reduce.matches)
}

// -- the quality fallback, as the rain's: slow frames twice in a row draw half the flakes ------------

let slow = 0
window.setInterval(() => {
  const f = overlay.frames
  if (f.length < 120) return
  const sorted = [...f].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const lite = overlay.quality < 1
  slow = (lite ? median < 18 : median > 25) ? slow + 1 : 0
  if (slow < 2) return
  slow = 0
  overlay.quality = lite ? 1 : 0.5
  overlay.frames = []
  draw()
}, 4000)

// -- the webcams' seam: the nearest camera to the snow, if that route answers ---------------------

const webcams = new Map<string, Webcam | null>()
async function findWebcam(a: SnowAnswer | null) {
  const p = a && a.state === "snowing" ? goThereTarget(a) : null
  if (!p) { set({ webcam: null }); return }
  const key = `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`
  if (webcams.has(key)) { set({ webcam: webcams.get(key) ?? null }); return }
  let cam: Webcam | null
  try {
    const res = await fetch(`/api/webcams?near=${key}&km=15&limit=3`)
    cam = nearestWebcam(res.status, res.ok ? await res.json().catch(() => null) : null)
  } catch {
    cam = null // the route isn't there: the action stays hidden
  }
  webcams.set(key, cam)
  if (get().answer === a) set({ webcam: cam })
}

// -- what others call ----------------------------------------------------------------------------

// The "Snow on Troodos" trial: on until switched back, ended from its line, or the page reloads.
export function setSnowTrial(on: boolean) {
  if (get().trial === on) return
  set({ trial: on })
  refresh()
}

// The Weather workspace's overlay: its moment and model while attached, null when detached.
export function setWorkspaceSnow(w: { at: number; model: string | null } | null) {
  const cur = get().workspace
  if (cur === w || (cur && w && cur.at === w.at && cur.model === w.model)) return
  set({ workspace: w })
  refresh()
}

// The answer for any moment and model, for the overlay's words (from the cache when it can).
export function snowAnswerAt(at: number, model: string | null) {
  return ask(`at=${new Date(Math.round(at / STEP_MS) * STEP_MS).toISOString()}${model ? `&model=${model}` : ""}`)
}

export function snowOverlay() {
  return overlay
}

// -- start ---------------------------------------------------------------------------------------

export function startSnow() {
  onWeatherPlace((canvas) => overlay.attach(canvas))
  onWeatherCamera((c) => {
    const map = getMap()
    overlay.setCamera(c, map?.getBearing() ?? 0, map?.getPitch() ?? 0)
  })
  onStyleReady(() => draw())
  useClock.subscribe((s, p) => {
    if (s.at !== p.at) refresh()
  })
  // The switch, and the weather held back or let go (the Weather workspace opening or closing).
  let had = shows()
  useWeatherMap.subscribe((s, p) => {
    const now = shows()
    if (now !== had || s.on !== p.on) draw()
    had = now
  })
  useMapUi.subscribe((s, p) => {
    if (s.basemap !== p.basemap || s.terrain !== p.terrain) draw()
  })
  reduce.addEventListener("change", () => { set({ still: reduce.matches }); draw() })
  refresh()
  ;(window as unknown as { __snow: unknown }).__snow = {
    state: get,
    trial: setSnowTrial,
    census: () => overlay.census(),
    refresh,
    overlay,
  }
}
