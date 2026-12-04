/* The spot forecast plugs into the page here: the `forecast` kind (fc-34.93500-32.86300) and a
   record to show while it loads, its inspector sections (and the weather station's measured
   against forecast), Ctrl K over the island's places ("Forecast for Troodos") and "Forecast at the
   map's centre", and "Forecast here" in the map's right-click menu, so a spot opens anywhere on
   the island without the Weather workspace (which opens it with `inspect` and the same id). */
import { WindIcon, LocateIcon, MapPinnedIcon, MountainIcon, SailboatIcon, WavesIcon, type LucideIcon } from "lucide-react"

import "@/components/forecast/spot/sections"
import { KINDS, registerPlaceholder, type Entity } from "@/lib/entities"
import { forecastId, forecastWhere, inBox, searchPlaces } from "@/lib/forecast/spot/api"
import { inspect } from "@/lib/inspector"
import { searchOpenerElement } from "@/lib/layout"
import { getCamera, registerMapMenuItem } from "@/lib/map/engine"
import { matches, registerSearchProvider, type SearchItem } from "@/lib/registries/search"

KINDS.forecast = { label: "Spot forecast", icon: WindIcon, chip: "place" }

registerPlaceholder((id): Entity | null => {
  const at = forecastWhere(id)
  if (!at) return null
  return {
    id: forecastId(at[1], at[0]), kind: "forecast" as Entity["kind"], kind_label: "Spot forecast", name: "Forecast",
    subtitle: `${at[1].toFixed(4)}, ${at[0].toFixed(4)}`, geometry: { type: "Point", coordinates: at }, center: at,
    footprints: [], state: null, readings: [], attributes: [], relations: [], sources: [], as_of: null, has_series: false,
  }
})

export function openForecast(lat: number, lon: number, opts: { focus?: boolean; fly?: boolean; opener?: HTMLElement | null } = {}) {
  inspect({ id: forecastId(lat, lon), at: [lon, lat] }, opts)
}

const canvas = () => document.querySelector<HTMLElement>(".maplibregl-canvas")

registerMapMenuItem({
  id: "forecast", label: "Forecast here", order: 15, icon: WindIcon, opens: true,
  run: (at) => {
    if (inBox(at.lat, at.lng)) openForecast(at.lat, at.lng, { focus: true, opener: canvas() })
  },
})

const PLACE_ICONS: Record<string, LucideIcon> = {
  mountain: MountainIcon, beach: WavesIcon, cape: WavesIcon, marina: SailboatIcon, harbour: SailboatIcon,
}
const ASKING = /\b(forecast|weather|wind|waves?|for|at|in)\b/gi

registerSearchProvider({
  id: "forecast-places",
  heading: "Spot forecasts",
  order: 9, // before the twin's own things: outside Nicosia, a town's name mostly asks for its weather
  remote: true,
  search: async (q, signal) => {
    const name = q.replace(ASKING, " ").replace(/\s+/g, " ").trim()
    if (name.length < 2) return []
    const places = await searchPlaces(name, signal)
    return places.slice(0, 5).map((p): SearchItem => ({
      key: `forecast:${p.id}`, icon: PLACE_ICONS[p.kind] ?? MapPinnedIcon, title: `Forecast for ${p.name}`,
      detail: `${p.kind_label}: wind, air, sky${["beach", "cape", "marina", "harbour"].includes(p.kind) ? " and sea" : ""} for the week`,
      opens: true, run: () => openForecast(p.lat, p.lon, { focus: true, fly: true, opener: searchOpenerElement() }),
    }))
  },
})

registerSearchProvider({
  id: "forecast-commands",
  heading: "Commands",
  order: 20,
  search: (q) => {
    const item: SearchItem = {
      key: "cmd:forecast-centre", icon: LocateIcon, title: "Forecast at the map's centre", opens: true,
      detail: "The week's wind, air, sky and sea at the middle of the map",
      run: () => {
        const c = getCamera()
        if (c && inBox(c.center[1], c.center[0])) openForecast(c.center[1], c.center[0], { focus: true, opener: searchOpenerElement() })
      },
    }
    return q && matches(q, item.title, item.detail, "forecast weather wind waves spot meteogram week") ? [item] : []
  },
})
