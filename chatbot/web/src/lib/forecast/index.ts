/* The weather forecast plugs into the page here: the Weather workspace (Alt 7, the Layers sheet,
   Ctrl K and the Outside card), its group in the Layers sheet (one row a layer, so the layer on
   show reaches the chat's context), the legend of a forecast answer's layer, the sources the
   field draws from, its commands in Ctrl K, links that bring the layer, model and moment back
   (ids starting wx-), and the probe on an empty map click while the workspace is open. */
import { CloudSunIcon } from "lucide-react"
import { createElement } from "react"

import { LAYER_ICONS } from "@/components/forecast/icons"
import { ForecastKey, ForecastRowLegend, ForecastRowSummary, OutsideForecast } from "@/components/forecast/parts"
import { WeatherPanel, WeatherPanels } from "@/components/forecast/workspace"
import { useInspector } from "@/lib/inspector"
import { LAYERS, layerById, type LayerId } from "@/lib/forecast/layers"
import { openProbe, startForecastMap } from "@/lib/forecast/map"
import "@/lib/forecast/motion" // streamlines, wave ticks and barbs over the field
import { forecastLinkId as linkId, parseForecastLink } from "@/lib/forecast/link"
import "@/lib/forecast/lines-and-numbers"
import "@/lib/forecast/satellite" // the sky from space: the Satellite layer and the Lightning overlay
import { setLayer, setLinkOverlays, setModel, setOption, shown, useForecast } from "@/lib/forecast/store"
import { WEATHER_WORKSPACE, enterWeather, leaveWeather, openWeather } from "@/lib/forecast/workspace"
import { registerInspectRoute } from "@/lib/registries/inspect-routes"
import { registerLayerKey } from "@/lib/registries/layer-keys"
import { registerLayerGroup, registerSystemLayer } from "@/lib/registries/layers"
import { registerEmptyClickHandler } from "@/lib/registries/map-clicks"
import { matches, registerSearchProvider, type SearchItem } from "@/lib/registries/search"
import { registerTopicSection } from "@/lib/registries/topics"
import { registerWorkspace, useWorkspace } from "@/lib/registries/workspaces"
import { registerActiveSources } from "@/lib/sources"

import "@/lib/forecast/chat" // the chat's forecast answers: the renderer for meta.forecast, the context, the spot's ribbon

registerWorkspace({
  id: WEATHER_WORKSPACE, label: "Weather", description: "Weather: the forecast over Cyprus, hour by hour",
  icon: CloudSunIcon, order: 25, key: "7", Side: WeatherPanel, Panels: WeatherPanels,
  onEnter: enterWeather, onLeave: leaveWeather,
})

// -- the Layers sheet ----------------------------------------------------------------------------

registerLayerGroup({ id: "forecast", label: "Forecast", order: 6 })

const inWorkspace = () => useWorkspace.getState().active === WEATHER_WORKSPACE

LAYERS.forEach((l, i) => {
  registerSystemLayer({
    id: `forecast-${l.id}`,
    group: "forecast",
    order: i,
    label: l.rowLabel,
    useOn: () => {
      const open = useWorkspace((s) => s.active === WEATHER_WORKSPACE)
      const layer = useForecast((s) => s.layer)
      return open && layer === l.id
    },
    getOn: () => inWorkspace() && useForecast.getState().layer === l.id,
    // On opens the Weather workspace with this layer (the field is an island's view, gone at
    // the city's zoom); off leaves the workspace open with no field.
    setOn: (on) => {
      if (on) { setLayer(l.id); openWeather() }
      else if (useForecast.getState().layer === l.id) setLayer(null)
    },
    Summary: () => createElement(ForecastRowSummary, { layer: l.id }),
    Legend: () => createElement(ForecastRowLegend),
  })
})

// A forecast answer's layer (the chat's, in a later pull request) brings the field's legend.
registerLayerKey("forecast", ForecastKey)

// What the field draws from, for the map's credits and the sources panel.
registerActiveSources(() => {
  const s = useForecast.getState()
  if (!s.open || !s.layer) return []
  const sh = shown(s)
  return sh?.model ? [sh.model.source ?? "open_meteo"] : []
}, (fn) => { useForecast.subscribe(fn); useWorkspace.subscribe(fn) })

// -- Ctrl K ------------------------------------------------------------------------------------------

const COMMANDS: { title: string; detail: string; layer: LayerId; option?: string; words: string }[] = [
  { title: "Show the wind over Cyprus", detail: "Wind at 10 m, by the hour", layer: "wind", option: "10m", words: "wind breeze speed kite sail forecast" },
  { title: "Show the gusts over Cyprus", detail: "The strongest gusts of each hour", layer: "wind", option: "gusts", words: "gust gusts wind storm forecast" },
  { title: "Show the temperature over Cyprus", detail: "Air at 2 m, corrected for the ground's height", layer: "temperature", option: "air", words: "temperature heat cold frost hot forecast" },
  { title: "Show the rain over Cyprus", detail: "Rain as it falls, by the hour", layer: "rain", option: "rate", words: "rain shower precipitation wet forecast" },
  { title: "Show the rain added up", detail: "Over the clock's range, from now", layer: "rain", option: "total", words: "rain total accumulated sum precipitation forecast" },
  { title: "Show the clouds over Cyprus", detail: "All cloud, or low, middle and high", layer: "clouds", option: "total", words: "cloud clouds sky overcast stars forecast" },
  { title: "Show the waves", detail: "Wave height over the sea", layer: "waves", option: "all", words: "waves sea swell surf sail forecast" },
  { title: "Show the sea temperature", detail: "The water at the surface", layer: "sea_temp", words: "sea water temperature swim sst forecast" },
  { title: "Show the dust over Cyprus", detail: "Saharan dust near the ground", layer: "air", option: "dust", words: "dust sahara haze air forecast" },
  { title: "Show the air quality over Cyprus", detail: "PM2.5 in the European index's bands", layer: "air", option: "pm2_5", words: "air quality pollution particles pm pm2.5 pm10 forecast" },
  { title: "Show the UV index over Cyprus", detail: "The sun's strength, in the WHO's bands", layer: "air", option: "uv", words: "uv sun burn index forecast" },
  { title: "Show the storm energy (CAPE)", detail: "Where storms could grow", layer: "thunder", words: "thunder storm lightning cape convection forecast" },
]

registerSearchProvider({
  id: "forecast-commands",
  heading: "Commands",
  order: 15,
  search: (q) => {
    if (!q) return []
    const items: (SearchItem & { words: string })[] = COMMANDS.map((c) => ({
      key: `cmd:forecast:${c.layer}:${c.option ?? ""}`, icon: LAYER_ICONS[c.layer], group: "Commands",
      title: c.title, detail: c.detail, words: c.words,
      run: () => {
        if (c.option) setOption(c.layer, c.option)
        else setLayer(c.layer)
        openWeather()
      },
    }))
    return items.filter((c) => matches(q, c.title, c.detail, c.words))
  },
})

// -- the Outside card --------------------------------------------------------------------------------

registerTopicSection({ id: "forecast", topic: "outside", order: 30, Section: OutsideForecast })

// -- links ---------------------------------------------------------------------------------------------

// wx-<layer>.<option>~<model><overlays> (lib/forecast/link.ts). The moment is the clock's own (#/t/).
export function forecastLinkId(s = useForecast.getState()) {
  return linkId(s)
}

registerInspectRoute({
  id: "forecast-view",
  match: (id) => id.startsWith("wx-"),
  open: (id) => {
    const p = parseForecastLink(id)
    if (p?.layer) {
      const l = layerById(p.layer)!
      if (p.option && l.options.some((o) => o.id === p.option)) setOption(l.id, p.option)
      else setLayer(l.id)
      if (p.model) setModel(l.group, p.model)
      setLinkOverlays(l.id, p.overlays)
    } else if (p) setLayer(null)
    openWeather()
  },
  current: () => (inWorkspace() ? forecastLinkId() : null),
  subscribe: (fn) => {
    const a = useForecast.subscribe((s, prev) => { if (s.layer !== prev.layer || s.options !== prev.options || s.models !== prev.models || s.overlays !== prev.overlays) fn() })
    const b = useWorkspace.subscribe((s, prev) => { if (s.active !== prev.active) fn() })
    return () => { a(); b() }
  },
})

// -- the probe: an empty map click in the workspace reads the forecast there -------------------------

registerEmptyClickHandler({
  id: "forecast-probe",
  priority: 20,
  handle: (at, how) => {
    if (!inWorkspace()) return false
    // A plain click with the inspector open closes it first, as everywhere on the map.
    if (how === "click" && useInspector.getState().open) return false
    openProbe(at, { focus: how !== "click" })
    return true
  },
})

startForecastMap()
