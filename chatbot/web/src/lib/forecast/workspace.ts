/* Entering and leaving the Weather workspace. On entering: the camera flies out to the island
   (flat, north up) inside the panels' padding, the clock shows a week and opens, terrain stays
   off, and the city effects that show one place's weather over the whole view are held back
   (the rain, the lightning, the thunder, the cloud shadows and the environment's own wind), by
   reason, never by writing the reader's own switches. Leaving puts all of it back, the camera
   included, and gives the keyboard back to whatever opened the workspace. */
import maplibregl from "maplibre-gl"

import { setExpanded, setSpan, useClock, type Span } from "@/lib/clock"
import { setTerrainOn, setWindOn } from "@/lib/environment/map"
import { useEnvironment } from "@/lib/environment/store"
import { closeProbe, showForecastMap } from "@/lib/forecast/map"
import { loadCatalog, useForecast } from "@/lib/forecast/store"
import { getCamera, getMap, type Camera } from "@/lib/map/engine"
import { openWorkspace, useWorkspace } from "@/lib/registries/workspaces"
import { setWeatherSuppressed } from "@/lib/weather/map"

export const WEATHER_WORKSPACE = "weather"
// Cyprus with the sea around it: Cape Arnauti to Cape Apostolos Andreas, Cape Gata to Kormakitis.
export const ISLAND: [number, number, number, number] = [32.2, 34.52, 34.62, 35.72]

type Saved = { camera: Camera | null; span: Span; expanded: boolean; wind: boolean; terrain: boolean }
let saved: Saved | null = null
let opener: HTMLElement | null = null
let catalogTimer: number | undefined

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches

// Whether the camera already looks at the island from afar (a link that brought its own view).
function overIsland(c: Camera | null) {
  if (!c) return false
  const [lon, lat] = c.center
  return c.zoom <= 10.5 && lon > ISLAND[0] - 0.5 && lon < ISLAND[2] + 0.5 && lat > ISLAND[1] - 0.5 && lat < ISLAND[3] + 0.5
}

export function fitIsland(opts: { instant?: boolean } = {}) {
  const map = getMap()
  if (!map) return
  const b = new maplibregl.LngLatBounds([ISLAND[0], ISLAND[1]], [ISLAND[2], ISLAND[3]])
  // On a phone the legend's strip sits over the bottom of the open map.
  const phone = window.innerWidth < 768
  const cam = map.cameraForBounds(b, { padding: phone ? { top: 8, bottom: 72, left: 4, right: 4 } : 16, bearing: 0, pitch: 0 })
  if (!cam) return
  const to = { center: cam.center, zoom: Math.min(cam.zoom ?? 8, 9.4), bearing: 0, pitch: 0, essential: true }
  if (opts.instant || reduced()) map.jumpTo(to)
  else map.flyTo({ ...to, duration: 1600 })
}

export function enterWeather() {
  const a = document.activeElement
  opener = a instanceof HTMLElement && a !== document.body ? a : null
  const env = useEnvironment.getState()
  const clock = useClock.getState()
  const camera = getCamera()
  saved = { camera, span: clock.span, expanded: clock.expanded, wind: env.wind.on, terrain: env.terrain.on }
  useForecast.setState({ open: true })
  setWeatherSuppressed("forecast", true)
  if (env.wind.on) setWindOn(false)
  if (env.terrain.on) setTerrainOn(false)
  setSpan("week")
  setExpanded(true, { remember: false })
  // After the panel has opened: its padding change would stop a flight already under way.
  if (!overIsland(camera)) window.setTimeout(() => requestAnimationFrame(() => fitIsland()), 60)
  showForecastMap(true)
  void loadCatalog()
  window.clearInterval(catalogTimer)
  catalogTimer = window.setInterval(() => void loadCatalog(), 5 * 60e3)
}

export function leaveWeather() {
  window.clearInterval(catalogTimer)
  closeProbe()
  showForecastMap(false)
  useForecast.setState({ open: false })
  setWeatherSuppressed("forecast", false)
  const s = saved
  saved = null
  if (!s) return
  setSpan(s.span)
  setExpanded(s.expanded, { remember: false })
  if (s.wind) setWindOn(true)
  const map = getMap()
  const camera = s.camera
  // After the panel has closed: its padding change would stop the flight back.
  if (map && camera) {
    window.setTimeout(() => requestAnimationFrame(() => {
      const to = { center: camera.center, zoom: camera.zoom, pitch: camera.pitch, bearing: camera.bearing }
      if (reduced()) map.jumpTo(to)
      else map.flyTo({ ...to, duration: 1400, essential: true })
      if (s.terrain) setTerrainOn(true)
    }), 60)
  } else if (s.terrain) setTerrainOn(true)
}

// Close from inside the workspace (its close button, Esc): back to Live, the keyboard back
// to what opened it, or to the map.
export function closeWeather() {
  const inside = document.activeElement?.closest("[data-workspace]")
  openWorkspace("live")
  if (!inside) return
  const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>(".maplibregl-canvas")
  opener = null
  back?.focus({ preventScroll: true })
}

export function openWeather() {
  if (useWorkspace.getState().active !== WEATHER_WORKSPACE) openWorkspace(WEATHER_WORKSPACE)
}
