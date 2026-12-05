/* Lines over the forecast: the isobars with their pressure pills and H and L marks, and the
   freezing line over the temperature. Both are drawn by the server once per frame
   (chatbot/fields/contours.py, GET /api/fields/{domain}/lines/{var}/{stamp}.json) and shown here
   as overlays (lib/forecast/overlays.ts):

   - `isobars`, over every atmospheric layer, off until switched on: thin ink lines, a pill with
     the pressure along each in tabular figures, H and L where a centre lies in view. Every 2 hPa,
     or every 1 hPa when the pressure across the view is flat (lib/forecast/line-rules.ts); the
     legend's quiet line says which. From the field's own model when it has pressure, else the
     reader's weather model, else the server's preferred one, and then the legend names it.
   - `freezing_line`, over the temperature, on by default while the run on show goes below 0 °C
     somewhere in the box (Troodos in winter, the Taurus to the north): the 0 °C line of the
     temperature corrected for the ground's height, labelled in words.

   Lines belong to a frame: the nearest frame to the clock's moment, never blended or morphed.
   When the frame changes the new lines come in on a second source and the two cross fade for
   a moment; under reduced motion they swap at once. */
import type { GeoJSONSource, LayerSpecification, Map as MlMap } from "maplibre-gl"
import { create } from "zustand"

import { modelById, type Catalog, type ModelRun } from "@/lib/forecast/catalog"
import { drawLabel, fontsReady, imageText, provideImages, redrawImages } from "@/lib/forecast/label-images"
import type { LayerId } from "@/lib/forecast/layers"
import {
  indexUrl, isobarNote, isobarStep, levelsInView, lineFrame, linesModel, linesUrl, stampOf,
} from "@/lib/forecast/line-rules"
import {
  refreshForecastOverlays, registerForecastOverlay, setOverlayHint, setOverlayLegend, type OverlayContext,
} from "@/lib/forecast/overlays"
import { shown, useForecast } from "@/lib/forecast/store"
import { onStyleReady, themedPaint, useMapUi } from "@/lib/map/engine"
import { registerActiveSources } from "@/lib/sources"

/* eslint-disable @typescript-eslint/no-explicit-any */

const ATMOSPHERE: LayerId[] = ["wind", "temperature", "rain", "clouds", "satellite", "air", "thunder"]
const FADE_MS = 280
const EMPTY = { type: "FeatureCollection", features: [] } as any

// -- fetching a frame's lines (kept: they are immutable once the run is in the address) ------------------

const cache = new Map<string, Promise<any>>()

function load(url: string): Promise<any> {
  let p = cache.get(url)
  if (!p) {
    p = fetch(url).then(async (r) => {
      const body = await r.json().catch(() => null)
      if (r.status === 503) throw Object.assign(new Error("The model's run is being read; trying again"), { retry: true })
      if (!r.ok) throw new Error(typeof body?.error === "string" ? body.error : `The server answered ${r.status}`)
      return body
    })
    p.catch(() => cache.delete(url))
    cache.set(url, p)
    if (cache.size > 120) cache.delete(cache.keys().next().value!)
  }
  return p
}

// The models the lines on show are drawn from, for the map's credits (the isobars can come from
// another model than the field's).
const useLineSources = create<Record<string, string>>(() => ({}))
registerActiveSources(() => [...new Set(Object.values(useLineSources.getState()))], (fn) => { useLineSources.subscribe(fn) })

function lineSource(kind: string, source: string | null) {
  useLineSources.setState((s) => {
    if ((s[kind] ?? null) === source) return s
    const next = { ...s }
    if (source) next[kind] = source
    else delete next[kind]
    return next
  }, true)
}

const theme = () => (useMapUi.getState().basemap === "day" ? "day" : "night")

// -- the pills, the H and L marks and the freezing line's label -------------------------------------------

const PILL = "wx-isobar-pill-" // + theme + "-" + level
const CENTRE = "wx-isobar-centre-" // + theme + "-" + H or L + "-" + value
const FREEZE = "wx-freezing-label-" // + theme

function pillImage(id: string) {
  const [t, level] = imageText(PILL, id).split("-")
  const night = t !== "day"
  return drawLabel([{ text: level, size: 11.5, weight: 600 }], {
    ink: night ? "#e4ebf4" : "#1d2c44", fill: night ? "rgba(21,35,58,0.92)" : "rgba(255,255,255,0.94)",
    stroke: night ? "rgba(228,235,244,0.38)" : "rgba(29,44,68,0.35)", padX: 4, padY: 1,
  })
}

function centreImage(id: string) {
  const [t, mark, value] = imageText(CENTRE, id).split("-")
  const night = t !== "day"
  return drawLabel([{ text: mark, size: 21, weight: 700 }, { text: value, size: 11, weight: 600 }], {
    ink: night ? "#e4ebf4" : "#1d2c44", halo: night ? "rgba(14,24,40,0.85)" : "rgba(255,255,255,0.9)", haloWidth: 2.5,
  })
}

function freezeImage(id: string) {
  const night = imageText(FREEZE, id) !== "day"
  return drawLabel([{ text: "Freezing, 0 °C", size: 11.5, weight: 600 }], {
    ink: night ? "#f4f8ff" : "#14243d", fill: night ? "rgba(14,24,40,0.88)" : "rgba(255,255,255,0.94)",
    stroke: night ? "rgba(244,248,255,0.55)" : "rgba(20,36,61,0.45)", padX: 5, padY: 1,
  })
}

// -- one overlay of lines -----------------------------------------------------------------------------------

type Kind = "isobars" | "freezing"
type Pick = { url: string; model: ModelRun; next: string | null } | { none: string }

// The image a symbol layer's part names, in the base map's theme.
function iconImage(part: string, t: string): any {
  if (part === "pills") return ["concat", PILL, t, "-", ["to-string", ["get", "level"]]]
  if (part === "centres") return ["concat", CENTRE, t, "-", ["get", "mark"], "-", ["to-string", ["round", ["get", "value"]]]]
  return `${FREEZE}${t}`
}

function layersFor(kind: Kind, src: string): LayerSpecification[] {
  const id = (part: string) => `${src}-${part}`
  if (kind === "isobars") {
    return [
      {
        id: id("line"), type: "line", source: src, filter: ["==", ["get", "kind"], "isobar"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          ...themedPaint(id("line"), { "line-color": { night: "#e4ebf4", day: "#1d2c44" } }),
          "line-width": 0.9, "line-opacity": 0, "line-opacity-transition": { duration: FADE_MS, delay: 0 },
        },
      },
      {
        id: id("pills"), type: "symbol", source: src, filter: ["==", ["get", "kind"], "isobar"],
        layout: {
          "symbol-placement": "line", "symbol-spacing": 340, "icon-image": iconImage("pills", theme()),
          "icon-rotation-alignment": "viewport", "icon-allow-overlap": false, "icon-padding": 2,
        },
        paint: { "icon-opacity": 0, "icon-opacity-transition": { duration: FADE_MS, delay: 0 } },
      },
      {
        id: id("centres"), type: "symbol", source: src, filter: ["in", ["get", "kind"], ["literal", ["high", "low"]]],
        layout: {
          "icon-image": iconImage("centres", theme()),
          "icon-allow-overlap": true, "icon-ignore-placement": false,
        },
        paint: { "icon-opacity": 0, "icon-opacity-transition": { duration: FADE_MS, delay: 0 } },
      },
    ] as LayerSpecification[]
  }
  return [
    {
      id: id("casing"), type: "line", source: src, layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        ...themedPaint(id("casing"), { "line-color": { night: "#0e1828", day: "#ffffff" } }),
        "line-width": 3.6, "line-opacity": 0, "line-opacity-transition": { duration: FADE_MS, delay: 0 },
      },
    },
    {
      id: id("line"), type: "line", source: src, layout: { "line-join": "round", "line-cap": "butt" },
      paint: {
        ...themedPaint(id("line"), { "line-color": { night: "#f4f8ff", day: "#14243d" } }),
        "line-width": 1.6, "line-dasharray": [3, 1.6], "line-opacity": 0, "line-opacity-transition": { duration: FADE_MS, delay: 0 },
      },
    },
    {
      id: id("label"), type: "symbol", source: src,
      layout: {
        "symbol-placement": "line", "symbol-spacing": 420, "icon-image": iconImage("label", theme()),
        "icon-rotation-alignment": "viewport", "icon-allow-overlap": false, "icon-padding": 2,
      },
      paint: { "icon-opacity": 0, "icon-opacity-transition": { duration: FADE_MS, delay: 0 } },
    },
  ] as LayerSpecification[]
}

// The opacity each part of a slot shows at when it is on show.
const SHOWN: Record<string, number> = { line: 0.62, pills: 1, centres: 1, casing: 0.55, label: 1 }
const FREEZE_SHOWN: Record<string, number> = { line: 0.95 }

function attachLines(ctx: OverlayContext, kind: Kind): () => void {
  const map: MlMap = ctx.map
  const overlayId = kind === "isobars" ? "isobars" : "freezing_line"
  const variable = kind === "isobars" ? "mslp" : "temp2m"
  const slots = [0, 1].map((i) => {
    const src = `wx-${kind}-${i}`
    return { src, layers: layersFor(kind, src), data: null as any }
  })
  const allLayers = slots.flatMap((s) => s.layers.map((l) => l.id))
  let active = 0
  let shownUrl: string | null = null
  let wanted: string | null = null
  let step: 1 | 2 = 2
  let disposed = false
  let retry: number | undefined

  const stopImages = kind === "isobars"
    ? [provideImages(map, PILL, pillImage), provideImages(map, CENTRE, centreImage)]
    : [provideImages(map, FREEZE, freezeImage)]

  const transition = () => ({ duration: ctx.reducedMotion() ? 0 : FADE_MS, delay: 0 })

  function addAll() {
    for (const s of slots) {
      if (!map.getSource(s.src)) map.addSource(s.src, { type: "geojson", data: s.data ?? EMPTY })
      for (const l of s.layers) if (!map.getLayer(l.id)) map.addLayer(l, ctx.beforeId())
    }
    ctx.ownLayers(allLayers)
    applyStep()
    show(active, true)
  }

  // A slot's parts at their shown opacity, the other's at none (the cross fade is the paint
  // transition, set to nothing under reduced motion).
  function show(i: number, instant = false) {
    for (const [k, s] of slots.entries()) {
      for (const l of s.layers) {
        if (!map.getLayer(l.id)) continue
        const part = l.id.slice(s.src.length + 1)
        const prop = l.type === "line" ? "line-opacity" : "icon-opacity"
        map.setPaintProperty(l.id, `${prop}-transition`, instant ? { duration: 0, delay: 0 } : transition())
        const on = (kind === "freezing" ? FREEZE_SHOWN[part] : undefined) ?? SHOWN[part] ?? 1
        map.setPaintProperty(l.id, prop, k === i && s.data ? on : 0)
      }
    }
  }

  function applyStep() {
    if (kind !== "isobars") return
    const every = ["==", ["%", ["coalesce", ["get", "level"], 1], step], 0]
    for (const s of slots) {
      const line = `${s.src}-line`, pills = `${s.src}-pills`
      if (map.getLayer(line)) {
        map.setFilter(line, ["all", ["==", ["get", "kind"], "isobar"], every] as any)
        map.setPaintProperty(line, "line-width", ["case", ["==", ["%", ["coalesce", ["get", "level"], 1], step * 2], 0], 1.3, 0.85])
      }
      if (map.getLayer(pills)) map.setFilter(pills, ["all", ["==", ["get", "kind"], "isobar"], every] as any)
    }
  }

  // What to show: the frame nearest the moment of the model that draws these lines.
  function pick(): Pick | null {
    const cat: Catalog | null = useForecast.getState().catalog
    if (!cat) return null
    const v = cat.variables.find((x) => x.id === variable)
    if (!v) return { none: kind === "isobars" ? "The server has no pressure to draw isobars from" : "The server has no temperature" }
    const sh = ctx.shown()
    const live = (id: string) => !!modelById(cat, id)?.times.length
    const id = kind === "isobars"
      ? linesModel(v.models, live, sh.model, useForecast.getState().models.weather ?? null)
      : sh.model && v.models.includes(sh.model) && live(sh.model) ? sh.model : null
    const m = modelById(cat, id)
    if (!m) return { none: kind === "isobars" ? "No model with pressure has a run yet" : "This model has no temperature" }
    const i = lineFrame(m.times, ctx.moment())
    if (i === null) return { none: `Outside the hours of ${m.short}` }
    const url = (j: number) => linesUrl(null, { domain: v.domain, variable, stamp: stampOf(m.times[j]), model: m.id, run: m.runKey })
    return { url: url(i), model: m, next: i + 1 < m.times.length ? url(i + 1) : null }
  }

  function words(note: string | null, hint: string | null) {
    setOverlayLegend(overlayId, note)
    setOverlayHint(overlayId, hint)
  }

  function describe() {
    const p = pick()
    const data = slots[active].data
    if (!p || "none" in p) {
      words(null, p && "none" in p ? `${p.none}: no ${kind === "isobars" ? "isobars" : "freezing line"} here.` : null)
      return
    }
    if (kind === "isobars") {
      const other = p.model.id !== ctx.shown().model ? p.model.short : null
      words(isobarNote(step, other), null)
    } else {
      // Said only of a frame that has come: while it loads, the switch keeps its own hint.
      const none = !!shownUrl && !data?.features?.length
      words(null, none ? "Nowhere at 0 °C at this hour: the line shows when the air is freezing somewhere." : null)
    }
  }

  // The step for the pressure across the view.
  function restep() {
    if (kind !== "isobars") return
    const data = slots[active].data
    if (!data) return
    const b = map.getBounds()
    const r = levelsInView(data.features ?? [], [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()])
    // The step holds near the edge only while the clock plays (so it never flickers); a still
    // moment gets its own step, the same for everyone who opens it.
    const next = isobarStep(r?.lo ?? null, r?.hi ?? null, ctx.playing() ? step : 2)
    if (next !== step) { step = next; applyStep() }
    describe()
  }

  async function update() {
    window.clearTimeout(retry)
    const p = pick()
    if (!p || "none" in p) {
      wanted = shownUrl = null
      for (const s of slots) { s.data = null; (map.getSource(s.src) as GeoJSONSource | undefined)?.setData(EMPTY) }
      show(active, true)
      describe()
      return
    }
    if (p.next && ctx.playing()) void load(p.next).catch(() => {}) // the next frame, ahead of the clock
    if (p.url === shownUrl || p.url === wanted) { describe(); return }
    wanted = p.url
    let g: any
    try {
      g = await load(p.url)
      await fontsReady()
    } catch (e) {
      if (disposed || wanted !== p.url) return
      wanted = null
      if ((e as { retry?: boolean }).retry) retry = window.setTimeout(() => void update(), 8000)
      words(null, (e as Error).message)
      return
    }
    if (disposed || wanted !== p.url) return
    const next = 1 - active
    const src = map.getSource(slots[next].src) as GeoJSONSource | undefined
    if (!src) { wanted = null; return } // the base map is being swapped: "place" asks again
    await src.setData(g, true)
    if (disposed || wanted !== p.url) return
    slots[next].data = g
    lineSource(kind, p.model.source ?? "open_meteo")
    shownUrl = p.url
    wanted = null
    active = next
    show(active)
    restep()
    describe()
  }

  // The workspace may attach while a base map is still loading: add to it once it has.
  onStyleReady(() => {
    if (disposed) return
    addAll()
    void fontsReady().then(() => { if (!disposed) void update() })
  })
  const onMove = () => restep()
  map.on("moveend", onMove)
  let lastTheme = theme()
  const stop = ctx.onChange((what) => {
    if (what === "moment" || what === "field" || what === "frames") void update()
    else if (what === "motion") show(active, true)
    else if (what === "place") {
      onStyleReady(() => { if (!disposed) { addAll(); void update() } })
      if (theme() !== lastTheme) {
        lastTheme = theme()
        for (const s of slots) {
          for (const l of s.layers) {
            if (l.type === "symbol" && map.getLayer(l.id)) map.setLayoutProperty(l.id, "icon-image", iconImage(l.id.slice(s.src.length + 1), lastTheme))
          }
        }
        for (const prefix of kind === "isobars" ? [PILL, CENTRE] : [FREEZE]) redrawImages(map, prefix)
      }
    }
  })

  return () => {
    disposed = true
    window.clearTimeout(retry)
    stop()
    map.off("moveend", onMove)
    for (const s of slots) {
      for (const l of s.layers) if (map.getLayer(l.id)) map.removeLayer(l.id)
      if (map.getSource(s.src)) map.removeSource(s.src)
    }
    for (const f of stopImages) f()
    setOverlayLegend(overlayId, null)
    setOverlayHint(overlayId, null)
    lineSource(kind, null)
  }
}

// -- the freezing line's default: on while the run on show goes below 0 °C somewhere -------------------------

const crossing = new Map<string, boolean>() // by model and run
const asking = new Set<string>()

function temperatureRun() {
  const s = useForecast.getState()
  const sh = s.catalog ? shown(s) : null
  if (!sh || sh.layer.id !== "temperature" || !sh.model) return null
  return { key: `${sh.model.id}:${sh.model.runKey}`, model: sh.model, domain: sh.variable?.domain ?? "cyprus" }
}

export function freezingByDefault() {
  const r = temperatureRun()
  return !!r && crossing.get(r.key) === true
}

function askCrossing() {
  const r = temperatureRun()
  if (!r || crossing.has(r.key) || asking.has(r.key)) return
  asking.add(r.key)
  void load(indexUrl(null, { domain: r.domain, variable: "temp2m", model: r.model.id, run: r.model.runKey }))
    .then((body) => {
      crossing.set(r.key, !!body?.crosses_zero)
      refreshForecastOverlays()
    })
    .catch(() => {})
    .finally(() => asking.delete(r.key))
}

useForecast.subscribe((s, p) => {
  if (s.open && (s.catalog !== p.catalog || s.layer !== p.layer || s.models !== p.models || s.open !== p.open)) askCrossing()
})

// -- registering ----------------------------------------------------------------------------------------------

registerForecastOverlay({
  id: "isobars",
  label: "Isobars",
  hint: "Lines of equal pressure at sea level, with the highs and lows",
  order: 20,
  layers: ATMOSPHERE,
  defaultOn: false,
  attach: (ctx) => attachLines(ctx, "isobars"),
})

registerForecastOverlay({
  id: "freezing_line",
  label: "Freezing line",
  hint: "Where the air is at 0 °C, corrected for the height of the ground. Starts on when it freezes somewhere this week",
  order: 25,
  layers: ["temperature"],
  defaultOn: (layer) => layer === "temperature" && freezingByDefault(),
  attach: (ctx) => attachLines(ctx, "freezing"),
})
