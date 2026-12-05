/* The satellite on the map, while the Weather workspace shows its Satellite layer. Two image
   sources over the server's box take turns: the next frame loads into the one not on show (the
   old picture stays until it has), then fades in over the other in 320 ms, so playing the clock
   cross fades from frame to frame with nothing blank in between (a plain swap under reduced
   motion). Frames are fetched ahead of the clock while it plays; "Play the last 3 hours" fetches
   the whole stretch first and says how far along it is. The pictures sit above the roads and the
   hillshade and under the forecast's field, its overlays, the rain radar, the coastline and the
   place names, so the island stays readable and the wind lines draw over the clouds.

   The clock's moment shows the frame at or just before it; live, the newest with its age; ahead of
   now nothing, and the panel says why and offers the forecast's clouds. */
import type { ImageSource, LayerSpecification, Map as MlMap, RasterLayerSpecification } from "maplibre-gl"

import { pause, play, setClockStepper, setRange, useClock } from "@/lib/clock"
import { FIELD_LAYER } from "@/lib/forecast/gl/field-layer"
import { SIMPLE_LAYER } from "@/lib/forecast/gl/simple-field"
import {
  frameAt, frameUrl, framesAfter, framesBetween, lastHours, lightningUrl, pictureOpacity, stepPicture, type SatLayer,
} from "@/lib/forecast/satellite/rules"
import { errorOf, loadSatCatalog, useSatellite } from "@/lib/forecast/satellite/store"
import { useForecast } from "@/lib/forecast/store"
import { firstLabelLayer, getMap, onStyleReady, useMapUi } from "@/lib/map/engine"

const SRC = { a: "satellite-a-src", b: "satellite-b-src" } as const
const LAYER = { a: "satellite-a", b: "satellite-b" } as const
type Slot = "a" | "b"
const FADE_MS = 320
const AHEAD = 4 // frames fetched ahead of the clock while it plays

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")
const set = useSatellite.setState
const drawing = () => useSatellite.getState().catalog?.drawing ?? ""

let front: Slot | null = null // the slot on show
const urlOf: Record<Slot, string | null> = { a: null, b: null }
let token = 0
let fadeTimer: number | undefined

export const satelliteOn = () => {
  const f = useForecast.getState()
  return f.open && f.layer === "satellite"
}
export const satelliteOption = (): "visible" | "infrared" => (useForecast.getState().options.satellite === "infrared" ? "infrared" : "visible")
const layerTimes = (): SatLayer | null => {
  const l = useSatellite.getState().catalog?.layers[satelliteOption()]
  return l && l.status !== "unknown" ? l : null
}

// -- fetching ahead -------------------------------------------------------------------------------

// Each URL is asked for once: null when it came, else why not (kept a minute, then asked again).
const asked = new Map<string, { p: Promise<string | null>; at: number }>()

export function preload(url: string): Promise<string | null> {
  const hit = asked.get(url)
  if (hit) return hit.p
  const p = fetch(url).then(async (r) => {
    if (r.ok) { await r.blob(); return null }
    return await errorOf(r)
  }).catch(() => "The twin's server can't be reached")
  asked.set(url, { p, at: Date.now() })
  void p.then((err) => { if (err) window.setTimeout(() => asked.delete(url), 60e3) })
  if (asked.size > 200) asked.delete(asked.keys().next().value as string)
  return p
}

// Fetch frames two at a time (the server fetches at most two from EUMETSAT at once), saying how far along.
export async function prefetchAll(urls: string[], progress = true) {
  let done = 0, failed = 0, i = 0
  if (progress) set({ prefetch: { done, of: urls.length, failed } })
  const worker = async () => {
    while (i < urls.length) {
      const url = urls[i++]
      const err = await preload(url)
      done++
      if (err) failed++
      if (progress) set({ prefetch: { done, of: urls.length, failed } })
    }
  }
  await Promise.all([worker(), worker()])
  if (progress) set({ prefetch: null })
  return { done, failed }
}

// -- the two image layers -------------------------------------------------------------------------

function beforeId(map: MlMap) {
  for (const id of [FIELD_LAYER, SIMPLE_LAYER, "forecast-coast"]) if (map.getLayer(id)) return id
  return firstLabelLayer()
}

function ensureLayers(map: MlMap, url: string) {
  const box = useSatellite.getState().catalog?.box
  if (!box) return false
  for (const k of ["a", "b"] as Slot[]) {
    if (!map.getSource(SRC[k])) {
      urlOf[k] = urlOf[k] ?? url
      map.addSource(SRC[k], { type: "image", url: urlOf[k]!, coordinates: box.coordinates })
    }
    if (!map.getLayer(LAYER[k])) {
      map.addLayer({
        id: LAYER[k], type: "raster", source: SRC[k],
        paint: { "raster-opacity": 0, "raster-fade-duration": 0, "raster-resampling": "linear", "raster-opacity-transition": { duration: 0, delay: 0 } },
      } as RasterLayerSpecification as LayerSpecification, beforeId(map))
    }
  }
  place(map)
  return true
}

// Keep the two pictures together, a under b, right under the forecast's field (or its coastline,
// or the first place name). A link opened cold can add them before the base map's labels exist,
// so this runs again whenever the style changes.
function place(map: MlMap) {
  if (!map.getLayer(LAYER.a) || !map.getLayer(LAYER.b)) return
  const target = beforeId(map)
  const order = map.getLayersOrder()
  const ia = order.indexOf(LAYER.a), ib = order.indexOf(LAYER.b)
  const it = target ? order.indexOf(target) : order.length
  if (ib === ia + 1 && ib === it - 1) return
  map.moveLayer(LAYER.b, target)
  map.moveLayer(LAYER.a, LAYER.b)
}

let placing = 0
function placeSoon() {
  if (placing) return
  placing = requestAnimationFrame(() => {
    placing = 0
    const map = getMap()
    if (map && satelliteOn()) place(map)
  })
}

function removeLayers(map: MlMap) {
  for (const k of ["a", "b"] as Slot[]) {
    if (map.getLayer(LAYER[k])) map.removeLayer(LAYER[k])
    if (map.getSource(SRC[k])) map.removeSource(SRC[k])
    urlOf[k] = null
  }
  front = null
}

function opacityNow() {
  const map = getMap()
  return map ? pictureOpacity(map.getZoom(), satelliteOption(), useMapUi.getState().basemap === "day" ? "day" : "night") : 1
}

// On the Day map the infrared's white cloud would be faint on the light ground: it turns grey there.
function syncBrightness(map: MlMap) {
  const max = satelliteOption() === "infrared" && useMapUi.getState().basemap === "day" ? 0.58 : 1
  for (const k of ["a", "b"] as Slot[]) {
    if (map.getLayer(LAYER[k]) && map.getPaintProperty(LAYER[k], "raster-brightness-max") !== max) map.setPaintProperty(LAYER[k], "raster-brightness-max", max)
  }
}

function setOpacity(map: MlMap, k: Slot, value: number, ms: number) {
  if (!map.getLayer(LAYER[k])) return
  syncBrightness(map)
  map.setPaintProperty(LAYER[k], "raster-opacity-transition", { duration: ms, delay: 0 })
  map.setPaintProperty(LAYER[k], "raster-opacity", value)
}

// Load a URL into a slot; resolves once the new picture is in (the old one shows until then).
function loadInto(map: MlMap, k: Slot, url: string): Promise<void> {
  if (urlOf[k] === url) return Promise.resolve()
  const src = map.getSource(SRC[k]) as ImageSource | undefined
  if (!src) return Promise.resolve()
  return new Promise((resolve) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      src.off("data", onData)
      src.off("error", finish)
      window.clearTimeout(timer)
      resolve()
    }
    const onData = (e: { sourceDataType?: string }) => { if (e.sourceDataType === "metadata") finish() }
    src.on("data", onData)
    src.on("error", finish)
    const timer = window.setTimeout(finish, 3000)
    urlOf[k] = url
    src.updateImage({ url })
  })
}

// Show a frame: fetched (or from the cache), loaded into the slot not on show, then faded in.
async function show(layer: "visible" | "infrared", t: number) {
  const map = getMap()
  if (!map) return
  const url = frameUrl(layer, t, drawing())
  const my = ++token
  const target = opacityNow()
  if (front && urlOf[front] === url) {
    setOpacity(map, front, target, 0)
    set({ shown: { layer, t }, loading: false, error: null })
    return
  }
  set({ loading: true })
  const err = await preload(url)
  if (my !== token || !satelliteOn()) return
  if (err) { set({ loading: false, error: err }); return }
  if (!ensureLayers(map, url)) return
  const incoming: Slot = front === "a" ? "b" : "a"
  await loadInto(map, incoming, url)
  if (my !== token || !satelliteOn()) return
  const old = front
  const ms = reduce.matches ? 0 : FADE_MS
  window.clearTimeout(fadeTimer)
  if (!old) {
    setOpacity(map, incoming, target, ms)
  } else if (incoming === "b") {
    // The new picture fades in on top; the old one goes once it has.
    setOpacity(map, "b", target, ms)
    fadeTimer = window.setTimeout(() => { if (my === token) setOpacity(map, "a", 0, 0) }, ms + 40)
  } else {
    // The new picture is underneath: it shows at once and the old one on top fades away.
    setOpacity(map, "a", target, 0)
    setOpacity(map, "b", 0, ms)
  }
  front = incoming
  set({ shown: { layer, t }, loading: false, error: null })
}

function hide() {
  const map = getMap()
  token++
  if (!map) return
  const ms = reduce.matches ? 0 : FADE_MS
  for (const k of ["a", "b"] as Slot[]) setOpacity(map, k, 0, ms)
  set({ shown: null, loading: false })
}

// -- following the clock ---------------------------------------------------------------------------

// Left and Right on the clock go a picture at a time while the satellite is on show.
function stepper(from: number, dir: 1 | -1, live: boolean) {
  const lt = layerTimes()
  return lt ? stepPicture(lt, from, useClock.getState().now, live, dir) : null
}

function sync() {
  setClockStepper(satelliteOn() ? stepper : null)
  const map = getMap()
  if (!map) return
  if (!satelliteOn()) {
    if (front || map.getSource(SRC.a)) removeLayers(map)
    token++
    set({ want: { kind: "idle" }, shown: null, loading: false, error: null })
    return
  }
  void loadSatCatalog().then(() => { if (satelliteOn() && !useSatellite.getState().shown) syncTime() })
  syncTime()
}

function syncTime() {
  const map = getMap()
  const lt = layerTimes()
  if (!map || !lt || !satelliteOn()) return
  const c = useClock.getState()
  const layer = satelliteOption()
  const at = c.at ?? c.now
  const f = frameAt(lt, at, c.now, c.at === null && !c.range)
  if (f.kind !== "frame") {
    set({ want: f.kind === "future" ? { kind: "future" } : { kind: "before", first: f.first }, error: null })
    hide()
    return
  }
  set({ want: { kind: "frame", layer, t: f.t, live: f.live } })
  void show(layer, f.t)
  if (c.playing) for (const t of framesAfter(lt, f.t, AHEAD)) void preload(frameUrl(layer, t, drawing()))
}

// On zoom and on a base map swap: the picture's opacity, and its layers back in place.
function syncOpacity() {
  const map = getMap()
  if (!map || !front || !satelliteOn()) return
  setOpacity(map, front, opacityNow(), 0)
}

// "Play the last 3 hours": the clock's range over the last hours up to the newest picture, every
// picture fetched first (with the lightning when it is on), then played.
let playing = 0
export async function playLastHours(hours = 3, opts: { lightning?: boolean } = {}) {
  const lt = layerTimes()
  if (!lt) return
  const my = ++playing
  const layer = satelliteOption()
  const { start, end, times } = lastHours(lt, hours)
  pause()
  setRange({ start, end, step: lt.step, title: `The last ${hours} hours from space`, times, live: true }, { at: start })
  const urls = times.map((t) => frameUrl(layer, t, drawing()))
  if (opts.lightning) urls.push(...times.map((t) => lightningUrl(t, "png", drawing())))
  await prefetchAll(urls)
  if (my !== playing) return
  const r = useClock.getState().range
  if (r && r.start === start && r.end >= end && !useClock.getState().playing) play()
}

// A range set on the clock (by the chat, or the reader) while the satellite is on: its pictures
// are fetched in the background, so the play doesn't wait on them.
function prefetchRange() {
  const r = useClock.getState().range
  const lt = layerTimes()
  if (!r || !lt || !satelliteOn() || r.end - r.start > 6 * 3600e3) return
  const layer = satelliteOption()
  void prefetchAll(framesBetween(lt, r.start, Math.min(r.end, useClock.getState().now)).map((t) => frameUrl(layer, t, drawing())), false)
}

let started = false
export function startSatelliteMap() {
  if (started) return
  started = true
  useForecast.subscribe((s, p) => {
    // Switching Visible and Infrared cross fades like a step of the clock.
    if (s.open !== p.open || s.layer !== p.layer || s.options !== p.options) onStyleReady(sync)
  })
  useSatellite.subscribe((s, p) => { if (s.catalog !== p.catalog && satelliteOn()) syncTime() })
  useClock.subscribe((s, p) => {
    if (!satelliteOn()) return
    if (s.at !== p.at || (s.at === null && s.now !== p.now)) syncTime()
    if (s.range !== p.range && s.range && (!p.range || s.range.start !== p.range.start)) prefetchRange()
    if (s.playing && !p.playing) syncTime()
  })
  let lastBase = useMapUi.getState().basemap
  useMapUi.subscribe((st) => {
    if (st.basemap === lastBase) return
    lastBase = st.basemap
    onStyleReady(() => {
      const map = getMap()
      if (!map || !satelliteOn()) return
      // A new style dropped the sources: show the frame again from scratch.
      if (!map.getSource(SRC.a)) { front = null; urlOf.a = urlOf.b = null }
      syncTime()
      syncOpacity()
    })
  })
  reduce.addEventListener("change", syncOpacity)
  const hook = () => {
    const map = getMap()
    if (!map) { window.setTimeout(hook, 200); return }
    map.on("zoom", syncOpacity)
    map.on("styledata", placeSoon)
    map.on("style.load", () => { if (satelliteOn()) { front = null; urlOf.a = urlOf.b = null; syncTime() } })
  }
  hook()
  // While on show and live, a new picture comes every ten minutes.
  window.setInterval(() => { if (satelliteOn()) void loadSatCatalog() }, 60e3)
  ;(window as unknown as { __satellite: unknown }).__satellite = {
    state: useSatellite.getState,
    slots: () => ({ front, urls: { ...urlOf } }),
    asked: () => [...asked.keys()],
  }
}
