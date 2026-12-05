/* Weather on the map: the weather of the clock's moment (live by default) laid over the real sun
   and moon. It follows the strip the clock reads (/api/overview, now or `?at=`), eases from one
   moment's weather to the next, and drives:
   - the light on the 3D buildings and the sky of a tilted view (through the engine's hooks);
   - the ground layer (lib/weather/ground.ts): cloud shadows, the weather's wash, haze and mist,
     clouds in a tilted view's sky, wet roads;
   - the rain canvas (lib/weather/rain.ts);
   - in a thunderstorm, the lightning canvas (lib/weather/lightning.ts);
   - the sound of the rain and the thunder (lib/weather/sound.ts);
   - the lamps' halo in wet or misty air.
   A switch in the Layers sheet turns it off (remembered on this device): the map is then exactly
   as it was before the weather came to it, and silent. A cog beside it tunes the rain, turns the
   lightning's flashes off and sets the sound (all remembered), and lays light or heavy rain or a
   thunderstorm over the moment's weather to try it on (never remembered). Reduced motion: no
   falling rain, drifting cloud or flashes (the thunder can still be heard), still haze, and the
   weather changes at once rather than easing.

   On a slow machine it measures itself: when the rain's frames come slower than about 40 a
   second, it draws fewer drops at a lower resolution, fewer octaves of cloud and mist, and lets
   the clouds drift less often. */
import { create } from "zustand"

import { useClock } from "@/lib/clock"
import {
  getMap, onStyleReady, onWeather, refreshSky, setLampWeather, shownSky,
} from "@/lib/map/engine"
import { GroundLayer, WET_LAYER, placeWeather, type Camera, type GroundFrame } from "@/lib/weather/ground"
import {
  CLEAR, RAIN_TUNING, clearSkyFor, smoothstep, conditionsOf, groundFor, isClear, lampsFor, lightningFor, mixConditions, rainFor, rainTuningOf,
  sunlightFor, weatherLight, weatherSky, weatherWord, type Conditions, type RainTuning, type Weather,
} from "@/lib/weather/look"
import { LightningOverlay } from "@/lib/weather/lightning"
import { RainOverlay } from "@/lib/weather/rain"
import { WeatherSound } from "@/lib/weather/sound"
import type { ThunderKind } from "@/lib/weather/thunder"

const KEY = "twin.weather.map"
const TUNING_KEY = "twin.weather.rain"
const FLASHES_KEY = "twin.weather.flashes"
const SOUND_KEY = "twin.weather.sound"
const EASE_MS = 1800

type Quality = "full" | "lite"
// Weather to try the settings on while they are open, whatever the weather outside.
export type RainTrial = "light" | "heavy" | "storm"
type State = {
  on: boolean // "Weather on the map"
  weather: Weather | null // the weather of the clock's moment (or a preview)
  shown: Conditions // what the map shows now, eased
  word: string | null // the weather in a word, as the map shows it
  sunlight: number // how much direct sun reaches the ground, 0 to 1
  quality: Quality
  tuning: RainTuning // the rain as turned in the weather settings (remembered on this device)
  trial: RainTrial | null // rain to try them on (never remembered)
  flashes: boolean // lightning's flashes in a thunderstorm (remembered on this device)
  still: boolean // the device asks for reduced motion: no falling rain, no lightning
  sound: { on: boolean; volume: number } // rain and thunder to hear (remembered on this device)
}

export const SOUND = { on: true, volume: 0.6 }

function readSound() {
  try {
    const o = JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null") as { on?: unknown; volume?: unknown } | null
    const v = typeof o?.volume === "number" && Number.isFinite(o.volume) ? Math.min(1, Math.max(0.05, o.volume)) : SOUND.volume
    return { on: typeof o?.on === "boolean" ? o.on : SOUND.on, volume: v }
  } catch {
    return SOUND
  }
}

function readOn(key = KEY) {
  try {
    return localStorage.getItem(key) !== "0"
  } catch {
    return true
  }
}

function readTuning() {
  try {
    const raw = localStorage.getItem(TUNING_KEY)
    return raw ? rainTuningOf(JSON.parse(raw)) : RAIN_TUNING
  } catch {
    return RAIN_TUNING
  }
}

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")
const moving = () => !reduce.matches

export const useWeatherMap = create<State>(() => ({
  on: readOn(), weather: null, shown: CLEAR, word: null, sunlight: 1, quality: "full", tuning: readTuning(), trial: null,
  flashes: readOn(FLASHES_KEY), still: reduce.matches, sound: readSound(),
}))
const set = useWeatherMap.setState
const get = useWeatherMap.getState

// How much direct sun reaches the ground at the clock's moment, as the map shows it, 0 to 1:
// 1 with the sun up in a clear sky, 0 at night or under thick cloud, fog or rain. With the
// weather off the map, the sky is taken as clear. For shadows that soften under cloud.
export function sunlight() {
  return sunlightFor(get().shown, shownSky())
}

// How sharp shadows are under the weather the map shows: 1 under a clear sky (or with the
// weather off), down towards 0 under thick cloud. The sun's height is left to the caller.
export function clearSky() {
  return clearSkyFor(get().shown)
}

export function setWeatherOn(on: boolean) {
  try { localStorage.setItem(KEY, on ? "1" : "0") } catch { /* private mode */ }
  set({ on })
  retarget()
}

// The rain's settings: a change shows at once (the rain is drawn again, no easing needed).
export function setRainTuning(change: Partial<RainTuning>) {
  const tuning = rainTuningOf({ ...get().tuning, ...change })
  try { localStorage.setItem(TUNING_KEY, JSON.stringify(tuning)) } catch { /* private mode */ }
  set({ tuning })
  apply()
}

export function resetRainTuning() {
  try { localStorage.removeItem(TUNING_KEY) } catch { /* private mode */ }
  set({ tuning: RAIN_TUNING })
  apply()
}

export function isTuned(t: RainTuning) {
  return (Object.keys(RAIN_TUNING) as (keyof RainTuning)[]).some((k) => Math.abs(t[k] - RAIN_TUNING[k]) > 1e-6)
}

// Lightning's flashes in a thunderstorm, for anyone who would rather not see the map flash: off,
// a storm still brings its dark cloud and its rain.
export function setFlashesOn(flashes: boolean) {
  try { localStorage.setItem(FLASHES_KEY, flashes ? "1" : "0") } catch { /* private mode */ }
  set({ flashes })
  apply()
}

// The weather's sounds: soft rain, and thunder after each flash. Off, or at what volume (0 to 1).
export function setSound(change: Partial<{ on: boolean; volume: number }>) {
  const sound = { ...get().sound, ...change }
  sound.volume = Math.min(1, Math.max(0.05, sound.volume))
  try { localStorage.setItem(SOUND_KEY, JSON.stringify(sound)) } catch { /* private mode */ }
  set({ sound })
  apply()
}

// Rain to try the settings on, laid over the weather of the moment (its wind, light and sky
// stay): only the map shows it; the now line still says the weather as it is. null ends it.
const TRIALS: Record<RainTrial, { rain_mm: number; code: number }> = {
  light: { rain_mm: 0.1, code: 61 },
  heavy: { rain_mm: 5, code: 65 },
  storm: { rain_mm: 6, code: 95 },
}
export function setRainTrial(trial: RainTrial | null) {
  if (trial === get().trial) return
  set({ trial })
  retarget()
}

function withTrial(w: Weather | null): Weather | null {
  const t = get().trial
  if (!t) return w
  const r = TRIALS[t]
  return { ...(w ?? {}), cloud_pct: 100, snow_cm: 0, ...r, wet_mm: Math.max(w?.wet_mm ?? 0, r.rain_mm) }
}

// Reasons the map's weather is held back for now (the Weather workspace shows the whole island's
// forecast, which one place's rain and lightning would contradict). Never remembered, so the
// reader's "Weather on the map" switch is untouched; the now line still says the real weather.
const suppressed = new Set<string>()

export function setWeatherSuppressed(reason: string, on: boolean) {
  const had = suppressed.size > 0
  if (on) suppressed.add(reason)
  else suppressed.delete(reason)
  if (had !== suppressed.size > 0) retarget()
}

export function weatherSuppressed() {
  return suppressed.size > 0
}

// For checking a look by hand or in a browser test (there was no Saharan dust in the last 62
// days to move the clock to): window.__weather.preview({ dust_ugm3: 300, aod: 1.1 }), null to end.
let preview: Weather | null = null

// -- easing ------------------------------------------------------------------------------------

let from: Conditions = CLEAR
let target: Conditions = CLEAR
let easeStart = 0
let easeRaf = 0

function retarget() {
  const s = get()
  const weather = preview ?? useClock.getState().strip?.weather ?? null
  const next = s.on && !suppressed.size ? conditionsOf(withTrial(weather as Weather | null)) : CLEAR
  set({ weather: weather as Weather | null, word: weatherWord(weather as Weather | null) })
  if (same(next, target)) { apply(); return }
  target = next
  from = s.shown
  easeStart = performance.now()
  if (!moving() || !getMap()) { cancelAnimationFrame(easeRaf); easeRaf = 0; set({ shown: target }); apply(); return }
  if (!easeRaf) easeRaf = requestAnimationFrame(step)
}

function same(a: Conditions, b: Conditions) {
  return (Object.keys(a) as (keyof Conditions)[]).every((k) => Math.abs(a[k] - b[k]) < 1e-4)
}

function step(now: number) {
  const t = Math.min(1, (now - easeStart) / EASE_MS)
  const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
  set({ shown: mixConditions(from, target, e) })
  apply()
  easeRaf = t < 1 ? requestAnimationFrame(step) : 0
}

// -- the map -------------------------------------------------------------------------------------

const rain = new RainOverlay()
const lightning = new LightningOverlay()
const sound = new WeatherSound()
lightning.onStrike = (h) => sound.thunder(h.distance, h.strength, h.pan)
// Strikes land where the panels leave the map clear (the camera's padding).
lightning.area = () => {
  const map = getMap()
  if (!map) return null
  const el = map.getContainer()
  const w = el.clientWidth, h = el.clientHeight
  if (!w || !h) return null
  const p = map.getPadding()
  return { x0: (p.left ?? 0) / w, x1: 1 - (p.right ?? 0) / w, y0: (p.top ?? 0) / h, y1: 1 - (p.bottom ?? 0) / h }
}
// Others that draw over the map in the weather's camera (the snow, lib/snow) listen here, and
// put their canvases in place when the weather does.
const cameraListeners = new Set<(c: Camera) => void>()
const placeListeners = new Set<(mapCanvas: HTMLCanvasElement) => void>()
export function onWeatherCamera(fn: (c: Camera) => void) {
  cameraListeners.add(fn)
  return () => { cameraListeners.delete(fn) }
}
export function onWeatherPlace(fn: (mapCanvas: HTMLCanvasElement) => void) {
  placeListeners.add(fn)
  const map = getMap()
  if (map?.getCanvas()?.isConnected) fn(map.getCanvas())
  return () => { placeListeners.delete(fn) }
}
const layer = new GroundLayer(frame, (c) => {
  rain.setCamera(c)
  lightning.setCamera(c)
  for (const fn of cameraListeners) fn(c)
})
let lastWet = -1

function frame(): GroundFrame | null {
  const c = get().shown
  if (isClear(c)) return null
  const sky = shownSky()
  const spec = weatherSky(skyBase(), c, sky)
  return {
    ground: groundFor(c, sky, spec),
    windTo: c.windTo,
    windKmh: c.windKmh,
    octaves: get().quality === "lite" ? 3 : 5,
    moving: moving(),
  }
}

// The sky the engine set before the weather leaned it (the hook keeps it).
let lastSkyBase: Parameters<typeof weatherSky>[0] | null = null
function skyBase() {
  return lastSkyBase ?? { "sky-color": "#6ea4df", "horizon-color": "#d6e4f2", "fog-color": "#e7edf3", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.85, "atmosphere-blend": 0 }
}

function apply() {
  const map = getMap()
  const c = get().shown
  const sky = shownSky()
  set({ sunlight: sunlightFor(c, sky) })
  if (!map) return
  refreshSky()
  setLampWeather(lampsFor(c))
  rain.quiet = radarOn() ? 0.5 : 1
  rain.set(rainFor(c, sky, get().tuning), moving())
  // Lightning is seen with its flashes on (and motion allowed), and heard with the sound on.
  const s = get()
  const heard = s.on && s.sound.on
  sound.set(heard, c.rain, c.storm, s.sound.volume)
  const seen = s.flashes && moving()
  lightning.set(seen || heard ? lightningFor(c, sky) : null, seen)
  // Wet roads by day, fading with the light. Faded rather than hidden: showing or hiding a layer
  // of the base map's tiles makes MapLibre work them all again.
  const wet = Math.round(c.wet * smoothstep(1, 2, sky.tone) * 100) / 100
  if (map.getLayer(WET_LAYER) && wet !== lastWet) {
    lastWet = wet
    if (map.getLayoutProperty(WET_LAYER, "visibility") === "none") map.setLayoutProperty(WET_LAYER, "visibility", "visible")
    map.setPaintProperty(WET_LAYER, "line-opacity", 0.22 * wet)
  }
  map.triggerRepaint()
  drift()
}

// While the clouds and the mist drift, the map is drawn again now and then: often enough that
// they glide (about a pixel a step), seldom enough to leave the machine alone.
let driftTimer = 0
function drift() {
  window.clearTimeout(driftTimer)
  const map = getMap()
  const f = frame()
  if (!map || !f || !f.moving || document.hidden) return
  const g = f.ground
  if (g.shadow <= 0 && g.mist <= 0 && !(g.clouds > 0 && map.getPitch() > 55)) return
  const pxM = (156543 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** map.getZoom()
  const pxPerS = Math.max(((f.windKmh / 3.6) * 4) / pxM, 0.5)
  const fps = Math.min(get().quality === "lite" ? 3 : 8, Math.max(1, pxPerS))
  driftTimer = window.setTimeout(() => { map.triggerRepaint(); drift() }, 1000 / fps)
}
document.addEventListener("visibilitychange", () => drift())

// The map again, as the weather is (the rain radar came or went, say).
export function refreshWeather() {
  apply()
}

// Whether the map shows any weather (for its credit).
export function weatherShows() {
  const s = get()
  return s.on && !isClear(s.shown)
}

// The environment twin's rain radar, when on: the rain falls fainter over it, so its colours read.
let radarOn = () => false
export function onRadar(fn: () => boolean) {
  radarOn = fn
}

// The quality fallback: judged from the rain's frames (the costliest moving part) every few
// seconds while it falls. Slow twice in a row (not the first seconds, when the map is still
// loading) goes to lite; quick twice in a row goes back.
let slow = 0
window.setInterval(() => {
  const f = rain.frames
  if (f.length < 120) return
  const sorted = [...f].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const lite = get().quality === "lite"
  slow = (lite ? median < 18 : median > 25) ? slow + 1 : 0
  if (slow < 2) return
  slow = 0
  set({ quality: lite ? "full" : "lite" })
  rain.quality = lite ? 1 : 0.5
  rain.frames = []
  apply()
}, 4000)

// -- start ---------------------------------------------------------------------------------------

export function startWeatherMap() {
  onWeather({
    air: () => get().shown,
    light: (l, sky) => weatherLight(l, get().shown, sky),
    sky: (s, sky) => {
      lastSkyBase = s
      return weatherSky(s, get().shown, sky)
    },
    place: () => {
      const map = getMap()
      if (!map) return
      placeWeather(map, layer)
      for (const fn of placeListeners) fn(map.getCanvas()) // under the rain
      rain.attach(map.getCanvas())
      lightning.attach(rain.canvas) // over the rain too, so a flash lights the drops
      lastWet = -1
      window.setTimeout(apply) // once the engine has finished with its layers
    },
  })
  onStyleReady(() => apply())
  useClock.subscribe((s, p) => {
    if (s.strip !== p.strip) retarget()
    else if (s.at !== p.at) apply() // the sky moved under the same weather
  })
  reduce.addEventListener("change", () => { cancelAnimationFrame(easeRaf); easeRaf = 0; set({ shown: target, still: reduce.matches }); apply() })
  retarget()
  ;(window as unknown as { __weather: unknown }).__weather = {
    state: get,
    preview: (w: Weather | null) => { preview = w; retarget() },
    tune: setRainTuning,
    trial: setRainTrial,
    setOn: setWeatherOn,
    flashes: setFlashesOn,
    sound: setSound,
    audio: () => sound.status(),
    // Thunder from a strike this many metres off (as if a bolt had just struck), to hear the kinds:
    // __weather.thunder(600, "crack"); the kind ("rumble", "roll", "boom", "crack") is optional.
    thunder: (metres = 1000, kind?: ThunderKind) => sound.thunder(metres, 1, 0, kind),
    // A flash with a bolt now; { hold: true } keeps it at its brightest, for a screenshot.
    strike: (o?: { hold?: boolean }) => lightning.strikeNow(!!o?.hold),
    frames: () => rain.frames.slice(),
    sunlight,
  }
}
