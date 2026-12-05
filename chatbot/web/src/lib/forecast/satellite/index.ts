/* The sky from space plugs into the Weather workspace here: the Satellite layer's own pieces
   (lib/forecast/measured.ts), its map, the Lightning overlay, the chat's satellite answers (a
   layer whose meta.satellite this renderer claims, as lib/forecast/chat/ does for the forecast),
   what the chat hears while it is on show, its commands in Ctrl K, and its source in the map's
   credits. docs/weather-satellite.md tells the whole of it. */
import { SatelliteIcon, ZapIcon } from "lucide-react"
import type { Map as MlMap } from "maplibre-gl"

import { SatelliteLegend, SatellitePanel, SatelliteRowLegend, SatelliteRowSummary } from "@/components/forecast/satellite/parts"
import { SatelliteProbe, closeSatProbe, openSatProbe } from "@/components/forecast/satellite/probe"
import { useChat } from "@/lib/chat"
import { toWall } from "@/lib/clock"
import { registerMeasuredLayer } from "@/lib/forecast/measured"
import { overlayOn } from "@/lib/forecast/overlay-state"
import { useOverlays } from "@/lib/forecast/overlays"
import { LIGHTNING, lightningOn } from "@/lib/forecast/satellite/lightning"
import { playLastHours, satelliteOn, startSatelliteMap } from "@/lib/forecast/satellite/map"
import { useSatellite } from "@/lib/forecast/satellite/store"
import { setOption, setOverlay, useForecast } from "@/lib/forecast/store"
import { WEATHER_WORKSPACE, openWeather } from "@/lib/forecast/workspace"
import { getMap, registerLayerRenderer, removeLayer, themedPaint, type LayerData } from "@/lib/map/engine"
import { registerChatContext } from "@/lib/registries/chat-context"
import { matches, registerSearchProvider, type SearchItem } from "@/lib/registries/search"
import { openWorkspace, useWorkspace } from "@/lib/registries/workspaces"
import { registerActiveSources } from "@/lib/sources"

registerMeasuredLayer("satellite", {
  Panel: SatellitePanel,
  Legend: SatelliteLegend,
  RowSummary: SatelliteRowSummary,
  RowLegend: SatelliteRowLegend,
  probe: openSatProbe,
  Overlay: SatelliteProbe,
})

startSatelliteMap()

// The reading goes when the satellite does.
useForecast.subscribe(() => { if (!satelliteOn() && useSatellite.getState().probe) closeSatProbe() })

const inWeather = () => useWorkspace.getState().active === WEATHER_WORKSPACE

// Lightning switched on over a layer, through the overlay's own rule.
function lightningOver(layer: "satellite" | "thunder", on: boolean) {
  const rule = useOverlays.getState().list.find((o) => o.id === LIGHTNING)
  if (rule) setOverlay(layer, rule, on)
}

// -- the chat's satellite answers ----------------------------------------------------------------

type SatMeta = { option: "visible" | "infrared"; lightning: boolean }

/* eslint-disable @typescript-eslint/no-explicit-any */
function readMeta(v: any): SatMeta | null {
  if (!v || typeof v !== "object") return null
  if (v.option !== "visible" && v.option !== "infrared") return null
  return { option: v.option, lightning: v.lightning === true }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const answers = new Set<string>()
const applied = new Set<string>()
let openedByAnswer = false
let ownerTurn: string | null = null
const INK = { night: "#e4ebf4", day: "#1f2937" }
const HALO = { night: "#0e1828", day: "#ffffff" }

function addMarks(map: MlMap, ref: string, src: string, ids: string[]) {
  const ring = `${ref}::sat-ring`, text = `${ref}::sat-label`
  if (!map.getLayer(ring)) {
    map.addLayer({
      id: ring, type: "circle", source: src,
      paint: {
        "circle-radius": ["case", ["==", ["get", "role"], "flash"], 9, 7] as never, "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-width": 2, ...themedPaint(ring, { "circle-stroke-color": INK }),
      },
    })
  }
  if (!map.getLayer(text)) {
    map.addLayer({
      id: text, type: "symbol", source: src,
      layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-offset": [0, 1], "text-anchor": "top" },
      paint: { "text-halo-width": 1.6, ...themedPaint(text, { "text-color": INK, "text-halo-color": HALO }) },
    })
  }
  ids.push(ring, text)
}

function leaveAnswer() {
  if (openedByAnswer && inWeather()) openWorkspace("live")
  openedByAnswer = false
  ownerTurn = null
}

registerLayerRenderer({
  id: "satellite",
  claims: (d: LayerData) => !!readMeta(d.meta?.satellite),
  add: (ref, src, data, ids) => {
    const meta = readMeta(data.meta?.satellite)!
    answers.add(ref)
    const map = getMap()
    if (map) addMarks(map, ref, src, ids)
    if (applied.has(ref)) return
    applied.add(ref)
    setOption("satellite", meta.option)
    if (meta.lightning) lightningOver("satellite", true)
    ownerTurn = useChat.getState().turns.find((t) => t.layers.includes(ref))?.id ?? ownerTurn
    if (!inWeather()) {
      openWeather()
      openedByAnswer = true
    }
  },
  remove: (ref) => {
    answers.delete(ref)
    window.setTimeout(function check() {
      if (useChat.getState().busy) { window.setTimeout(check, 700); return }
      if (!answers.size) leaveAnswer()
    }, 500)
  },
})

// A later answer about something else, with visuals of its own, leaves the satellite's answer.
useChat.subscribe((s, prev) => {
  if (!answers.size) return
  const last = s.turns[s.turns.length - 1]
  const before = prev.turns.find((t) => t.id === last?.id)
  if (!last || last.status !== "done" || before?.status === "done" || last.id === ownerTurn) return
  if (last.layers.some((r) => answers.has(r))) { ownerTurn = last.id; return }
  const tools = last.parts.flatMap((p) => (p.kind === "trace" ? p.items : [])).flatMap((i) => (i.type === "step" ? [i.name] : []))
  if (tools.some((n) => n === "satellite_map" || n.startsWith("forecast_"))) return
  if (!last.layers.length && !last.parts.some((p) => p.kind === "stage")) return
  for (const ref of [...answers]) removeLayer(ref)
  answers.clear()
  leaveAnswer()
})

useWorkspace.subscribe((s, prev) => {
  if (prev.active === WEATHER_WORKSPACE && s.active !== WEATHER_WORKSPACE) openedByAnswer = false
})

// -- what the chat hears ----------------------------------------------------------------------------

registerChatContext("satellite_view", () => {
  if (!inWeather()) return undefined
  const f = useForecast.getState()
  const lightning = lightningOn()
  if (!satelliteOn() && !lightning) return undefined
  const shown = useSatellite.getState().shown
  return {
    layer: satelliteOn() ? (f.options.satellite === "infrared" ? "infrared" : "visible") : null,
    picture: satelliteOn() && shown ? toWall(shown.t) : null,
    lightning,
  }
})

// -- Ctrl K --------------------------------------------------------------------------------------------

const COMMANDS: { title: string; detail: string; words: string; icon: typeof SatelliteIcon; run: () => void }[] = [
  {
    title: "Show the satellite", detail: "Cyprus from space, every 10 minutes", icon: SatelliteIcon,
    words: "satellite space meteosat clouds picture visible image eumetsat",
    run: () => { setOption("satellite", "visible"); openWeather() },
  },
  {
    title: "Show the infrared satellite", detail: "Cloud by the cold of its top, day and night", icon: SatelliteIcon,
    words: "satellite infrared ir night clouds meteosat",
    run: () => { setOption("satellite", "infrared"); openWeather() },
  },
  {
    title: "Play the last 3 hours from space", detail: "The satellite's pictures, played on the clock", icon: SatelliteIcon,
    words: "satellite play loop animate last hours clouds",
    run: () => {
      setOption("satellite", useForecast.getState().options.satellite ?? "visible")
      openWeather()
      const go = () => { if (useSatellite.getState().catalog) void playLastHours(3, { lightning: lightningOn() }); else window.setTimeout(go, 300) }
      go()
    },
  },
  {
    title: "Show lightning", detail: "Flashes seen from space in the last 30 minutes", icon: ZapIcon,
    words: "lightning thunder storm flashes strikes",
    run: () => {
      const f = useForecast.getState()
      if (!f.open || !f.layer) setOption("satellite", f.options.satellite ?? "infrared")
      const layer = useForecast.getState().layer
      if (layer === "satellite" || layer === "thunder") lightningOver(layer, true)
      else {
        const rule = useOverlays.getState().list.find((o) => o.id === LIGHTNING)
        if (rule && layer) setOverlay(layer, rule, true)
      }
      openWeather()
    },
  },
]

registerSearchProvider({
  id: "satellite-commands",
  heading: "Commands",
  order: 16,
  search: (q) => {
    if (!q) return []
    const items: (SearchItem & { words: string })[] = COMMANDS.map((c) => ({
      key: `cmd:satellite:${c.title}`, icon: c.icon, group: "Commands", title: c.title, detail: c.detail, words: c.words, run: c.run,
    }))
    return items.filter((c) => matches(q, c.title, c.detail, c.words))
  },
})

// -- the map's credits -------------------------------------------------------------------------------

registerActiveSources(() => {
  const f = useForecast.getState()
  if (!f.open || !f.layer) return []
  const rule = useOverlays.getState().list.find((o) => o.id === LIGHTNING)
  const lightning = !!rule && overlayOn(f.overlays, rule, f.layer)
  return f.layer === "satellite" || lightning ? ["eumetsat_view"] : []
}, (fn) => { useForecast.subscribe(fn); useWorkspace.subscribe(fn); useOverlays.subscribe(fn) })
