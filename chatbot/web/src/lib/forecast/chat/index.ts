/* The chat's forecast answers on the page, with no new `ui` action:

   - A layer from forecast_map carries meta.forecast. The renderer registered here claims it and
     opens the Weather workspace on its field, option, model and overlays through the workspace's
     own store (an overlay named before its module exists is remembered and shows once it
     registers), and marks the named places the answer speaks of (a click opens their spot). The
     clock moves by the existing `clock` command and the spot opens by `inspect`, both sent by the
     tools themselves.
   - Leaving the answer puts the map back as the workspace does on leaving: the answer's layer
     taken off (a retry, a new chat, the map cleared), or a later answer about something else
     drawing its own visuals.
   - While the workspace is open, each question tells the chat what it shows (lib/registries/
     chat-context.ts), so "and tomorrow?" changes the same view.
   - While a spot forecast is open, the clock's track carries its forecast wind as a ribbon, so the
     windy afternoons show before scrubbing. */
import type { Map as MlMap, MapGeoJSONFeature } from "maplibre-gl"

import { useChat } from "@/lib/chat"
import { setRainOn } from "@/lib/environment/map"
import { useEnvironment } from "@/lib/environment/store"
import { answerState, readMeta, viewContext, windRibbon, type ForecastMeta } from "@/lib/forecast/chat/answer"
import { overlayOn } from "@/lib/forecast/overlay-state"
import { useOverlays } from "@/lib/forecast/overlays"
import { fetchSpot } from "@/lib/forecast/spot/api"
import { stepColor } from "@/lib/forecast/spot/ramps"
import { useSpotChoices } from "@/lib/forecast/spot/store"
import { setLinkOverlays, setModel, setOption, setSpeedUnit, shown, useForecast } from "@/lib/forecast/store"
import { convert, fmtValue, fmtWithUnit } from "@/lib/forecast/units"
import { WEATHER_WORKSPACE, openWeather } from "@/lib/forecast/workspace"
import { useInspector } from "@/lib/inspector"
import { getMap, registerLayerRenderer, removeLayer, themedPaint, type LayerData } from "@/lib/map/engine"
import { registerChatContext } from "@/lib/registries/chat-context"
import { registerClickHandler } from "@/lib/registries/map-clicks"
import { setTrackRibbon } from "@/lib/registries/track-marks"
import { openWorkspace, useWorkspace } from "@/lib/registries/workspaces"

const FONT = ["Noto Sans Regular"]
const INK = { night: "#e4ebf4", day: "#1f2937" }
const HALO = { night: "#0e1828", day: "#ffffff" }

const live = new Map<string, { meta: ForecastMeta; ids: string[] }>() // the answers' layers on the map, oldest first
const applied = new Set<string>() // answers already applied: a base map swap redraws, never re-applies
let openedByAnswer = false // the workspace was opened by an answer (so leaving the answer leaves it)
let radarByAnswer = false // the rain radar was turned on by an answer (the storms question)
let ownerTurn: string | null = null // the conversation's turn whose answer is on show

const inWeather = () => useWorkspace.getState().active === WEATHER_WORKSPACE

// -- applying an answer -----------------------------------------------------------------------------

function apply(ref: string, meta: ForecastMeta) {
  const s = useForecast.getState()
  const next = answerState(meta, s, useOverlays.getState().list)
  setOption(next.layer, next.option) // the layer and its option together
  if (next.model) setModel(next.group, next.model)
  setLinkOverlays(next.layer, next.overlays[next.layer] ?? {})
  if (next.speedUnit) setSpeedUnit(next.speedUnit)
  if (meta.radar && !useEnvironment.getState().rain.on) {
    setRainOn(true)
    radarByAnswer = true
  }
  ownerTurn = useChat.getState().turns.find((t) => t.layers.includes(ref))?.id ?? ownerTurn
  if (!inWeather()) {
    openWeather()
    openedByAnswer = true
  }
}

function leaveAnswer() {
  if (openedByAnswer && inWeather()) openWorkspace("live") // the workspace's own leaving puts the map back
  openedByAnswer = false
  ownerTurn = null
  if (radarByAnswer) {
    setRainOn(false)
    radarByAnswer = false
  }
}

// Taken off the map: leave once nothing of the answer remains. A follow-up clears the answer before
// it shows the next, and a running turn may still be drawing, so wait for the turn to end.
let leaveTimer: number | undefined
function scheduleLeave() {
  window.clearTimeout(leaveTimer)
  leaveTimer = window.setTimeout(function check() {
    if (useChat.getState().busy) { leaveTimer = window.setTimeout(check, 700); return }
    if (!live.size) leaveAnswer()
  }, 500)
}

// -- the answer's marks: the named places it speaks of ----------------------------------------------

function addMarks(map: MlMap, ref: string, src: string, ids: string[]) {
  const place = ["==", ["get", "role"], "place"]
  const ring = `${ref}::fc-ring`
  const text = `${ref}::fc-label`
  if (!map.getLayer(ring)) {
    map.addLayer({
      id: ring, type: "circle", source: src,
      paint: {
        "circle-radius": ["case", place, 7, 4.5] as never, "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-width": ["case", place, 2.2, 1.6] as never,
        ...themedPaint(ring, { "circle-stroke-color": INK }),
      },
    })
  }
  if (!map.getLayer(text)) {
    map.addLayer({
      id: text, type: "symbol", source: src,
      layout: { "text-field": ["get", "label"], "text-font": FONT, "text-size": 12, "text-offset": [0, 0.9], "text-anchor": "top", "text-max-width": 14 },
      paint: { "text-halo-width": 1.6, ...themedPaint(text, { "text-color": INK, "text-halo-color": HALO }) },
    })
  }
  ids.push(ring, text)
  bindPointer(map, ring)
}

const pointed = new Set<string>()
function bindPointer(map: MlMap, id: string) {
  if (pointed.has(id)) return
  pointed.add(id)
  map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer" })
  map.on("mouseleave", id, () => { map.getCanvas().style.cursor = "" })
}

// The marks show in the Weather workspace only: at the city's zoom they would point far away.
function syncMarks() {
  const map = getMap()
  if (!map) return
  const visible = inWeather()
  for (const { ids } of live.values()) {
    for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none")
  }
}

registerLayerRenderer({
  id: "forecast",
  claims: (d: LayerData) => !!readMeta(d.meta?.forecast),
  add: (ref, src, data, ids) => {
    const meta = readMeta(data.meta?.forecast)!
    const map = getMap()
    live.delete(ref)
    live.set(ref, { meta, ids })
    if (map) addMarks(map, ref, src, ids)
    if (!applied.has(ref)) {
      applied.add(ref)
      apply(ref, meta)
    }
    syncMarks()
  },
  remove: (ref) => {
    live.delete(ref)
    scheduleLeave()
  },
})

registerClickHandler({
  id: "forecast-answer",
  priority: 30,
  layers: (id) => id.endsWith("::fc-ring") || id.endsWith("::fc-label"),
  resolve: (f: MapGeoJSONFeature, at) => {
    const id = f.properties?.id
    const c = f.geometry.type === "Point" ? (f.geometry.coordinates as [number, number]) : at
    return typeof id === "string" && /^fc-/.test(id) ? { id, at: c } : null
  },
})

useWorkspace.subscribe((s, prev) => {
  if (s.active === prev.active) return
  syncMarks()
  if (prev.active === WEATHER_WORKSPACE && s.active !== WEATHER_WORKSPACE) {
    // Left by the reader (Esc, Alt 1) or by leaving the answer: the answer no longer holds it.
    openedByAnswer = false
    if (radarByAnswer) { setRainOn(false); radarByAnswer = false }
  }
})

// A later answer about something else, with visuals of its own, leaves the forecast's answer.
useChat.subscribe((s, prev) => {
  if (!live.size) return
  const last = s.turns[s.turns.length - 1]
  const before = prev.turns.find((t) => t.id === last?.id)
  if (!last || last.status !== "done" || before?.status === "done" || last.id === ownerTurn) return
  if (last.layers.some((r) => live.has(r))) { ownerTurn = last.id; return }
  const tools = last.parts.flatMap((p) => (p.kind === "trace" ? p.items : [])).flatMap((i) => (i.type === "step" ? [i.name] : []))
  if (tools.some((n) => n.startsWith("forecast_") || n === "satellite_map")) return // the sky from space keeps the workspace
  const drew = last.layers.length > 0 || last.parts.some((p) => p.kind === "stage")
  if (!drew) return
  for (const ref of [...live.keys()]) removeLayer(ref)
  live.clear()
  leaveAnswer()
})

// -- what the chat hears ---------------------------------------------------------------------------

function openSpot(): string | null {
  const i = useInspector.getState()
  if (!i.open) return null
  const id = i.entity?.id ?? i.target?.id ?? null
  return id && /^fcw?-/i.test(id) ? id : null
}

registerChatContext("forecast", () => {
  if (!inWeather()) return undefined
  const s = useForecast.getState()
  const sh = shown(s)
  if (!sh) return undefined
  const rules = useOverlays.getState().list
  const mine = s.overlays[sh.layer.id] ?? {}
  const on = [
    ...rules.filter((r) => overlayOn(s.overlays, r, sh.layer.id)).map((r) => r.id),
    ...Object.entries(mine).filter(([id, v]) => v && !rules.some((r) => r.id === id)).map(([id]) => id),
  ]
  return viewContext({
    layer: sh.layer.id, option: sh.option.id, model: sh.model?.id ?? sh.chosen?.id ?? null,
    overlaysOn: on, speedUnit: s.speedUnit, spot: openSpot(),
  }) ?? undefined
})

// -- the spot's wind along the clock ---------------------------------------------------------------

const RIBBON = "forecast-spot-wind"
let ribbonKey: string | null = null
let ribbonAbort: AbortController | null = null

function syncRibbon() {
  const spot = openSpot()?.replace(/^fcw-/i, "fc-") ?? null
  const { model, step } = useSpotChoices.getState()
  const { speedUnit, colourBlind } = useForecast.getState()
  const key = spot ? `${spot}|${model}|${step}|${speedUnit}|${colourBlind}` : null
  if (key === ribbonKey) return
  ribbonKey = key
  ribbonAbort?.abort()
  ribbonAbort = null
  if (!spot) { setTrackRibbon(RIBBON, null); return }
  const ac = (ribbonAbort = new AbortController())
  // The same request as the spot's own table (model and step), so it costs nothing more.
  fetchSpot(spot, model, step, ac.signal).then((fc) => {
    if (ribbonKey !== key) return
    const segments = windRibbon(fc.columns, fc.rows.wind ?? [], fc.rows.gust ?? [],
      (v) => stepColor("wind", v, colourBlind),
      (w, g) => `${fmtWithUnit(w, speedUnit)}${g !== null ? `, gusts ${fmtValue(convert(g, speedUnit), speedUnit)}` : ""}`)
    setTrackRibbon(RIBBON, segments.length ? { label: `Forecast wind at ${fc.name}`, segments } : null)
  }).catch(() => {
    if (ribbonKey === key) setTrackRibbon(RIBBON, null)
  })
}

useInspector.subscribe((s, prev) => {
  if (s.open !== prev.open || s.entity?.id !== prev.entity?.id || s.target?.id !== prev.target?.id) syncRibbon()
})
useSpotChoices.subscribe((s, prev) => { if (s.model !== prev.model || s.step !== prev.step) syncRibbon() })
useForecast.subscribe((s, prev) => { if (s.speedUnit !== prev.speedUnit || s.colourBlind !== prev.colourBlind) syncRibbon() })
