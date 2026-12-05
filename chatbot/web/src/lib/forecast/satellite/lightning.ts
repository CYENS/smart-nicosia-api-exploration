/* Lightning over the forecast: where Meteosat's Lightning Imager saw flashes in the 30 minutes up
   to the clock's moment: a crisp mark on each 10 km cell where they were seen (larger for more
   flashes, fading as they age, with a night ring), over a faint wash the server draws where they
   lit the cloud, both in the twin's own cyan, so it reads at a glance over the satellite, every
   forecast field and both base maps, the cloud showing through, and never looks like sodium or
   signal. An overlay like the others
   (lib/forecast/overlays.ts): it goes over any layer, starts on over storm energy, and says in the
   legend what it shows and in its switch's hint when there is none. Ahead of now it draws nothing
   and says why: lightning is measured. */
import type { GeoJSONSource, ImageSource, LayerSpecification } from "maplibre-gl"

import { fmtTime, useClock } from "@/lib/clock"
import { registerForecastOverlay, setOverlayHint, setOverlayLegend, type OverlayContext } from "@/lib/forecast/overlays"
import { flashStrength, frameAt, lightningUrl, lightningWords, readLightning, type LightningInfo } from "@/lib/forecast/satellite/rules"
import { errorOf, loadSatCatalog, useSatellite } from "@/lib/forecast/satellite/store"
import { onStyleReady } from "@/lib/map/engine"

export const LIGHTNING = "lightning"
const SRC = "forecast-lightning-src"
const LAYER = "forecast-lightning"
const MARKS_SRC = "forecast-lightning-marks-src"
const MARKS = "forecast-lightning-marks"
const WINDOW_S = 25 * 60 // from the newest frame of a window to its oldest

const set = (l: Partial<ReturnType<typeof useSatellite.getState>["lightning"]>) =>
  useSatellite.setState((s) => ({ lightning: { ...s.lightning, ...l } }))

const drawing = () => useSatellite.getState().catalog?.drawing ?? ""

let attachedNow = false
export const lightningOn = () => attachedNow

const infos = new Map<number, Promise<LightningInfo | string>>() // a window's rows, or why not
const resolved = new Set<number>() // windows whose answer is in

function infoOf(t: number): Promise<LightningInfo | string> {
  let p = infos.get(t)
  if (!p) {
    p = fetch(lightningUrl(t, "json", drawing())).then(async (r) => (r.ok ? readLightning(await r.json()) : await errorOf(r)))
      .catch(() => "The twin's server can't be reached")
    infos.set(t, p)
    void p.then(() => resolved.add(t))
    // A window with missing pictures, or an error, is asked for again later.
    void p.then((v) => { if (typeof v === "string" || v.missing.length) window.setTimeout(() => { infos.delete(t); resolved.delete(t) }, 60e3) })
    if (infos.size > 120) infos.delete(infos.keys().next().value as number)
  }
  return p
}

function attach(ctx: OverlayContext) {
  const map = ctx.map
  attachedNow = true
  let shownT: number | null = null
  let my = 0

  const words = (info: LightningInfo | null, state: Parameters<typeof lightningWords>[1]) => {
    const w = lightningWords(info, state, fmtTime)
    setOverlayHint(LIGHTNING, w.hint)
    setOverlayLegend(LIGHTNING, w.legend)
  }

  const ensure = (url: string) => {
    const box = useSatellite.getState().catalog?.box
    if (!box) return false
    if (!map.getSource(SRC)) map.addSource(SRC, { type: "image", url, coordinates: box.coordinates })
    if (!map.getLayer(LAYER)) {
      map.addLayer({
        id: LAYER, type: "raster", source: SRC,
        paint: {
          "raster-fade-duration": 0, "raster-resampling": "linear",
          "raster-opacity": ["interpolate", ["linear"], ["zoom"], 11, 1, 14, 0.55],
        },
      } as LayerSpecification, ctx.beforeId())
    }
    if (!map.getSource(MARKS_SRC)) map.addSource(MARKS_SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } })
    if (!map.getLayer(MARKS)) {
      // f: 1 for the newest frame's flashes, 0 for the oldest; s: how many flashes, 0 to 1.
      map.addLayer({
        id: MARKS, type: "circle", source: MARKS_SRC,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, ["+", 2, ["*", 1.5, ["get", "s"]]], 8, ["+", 2.8, ["*", 2, ["get", "s"]]], 11, ["+", 3.8, ["*", 2.8, ["get", "s"]]], 13, ["+", 4.8, ["*", 3.4, ["get", "s"]]]],
          "circle-color": ["interpolate", ["linear"], ["get", "f"], 0, "#0b8fbf", 1, "#2fe3ff"],
          "circle-opacity": ["+", 0.3, ["*", 0.7, ["get", "f"]]],
          "circle-stroke-color": "#0e1828",
          "circle-stroke-width": 0.9,
          "circle-stroke-opacity": ["+", 0.15, ["*", 0.6, ["get", "f"]]],
        },
      } as LayerSpecification, ctx.beforeId())
    }
    ctx.ownLayers([LAYER, MARKS])
    return true
  }

  const hide = () => {
    shownT = null
    for (const id of [LAYER, MARKS]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none")
  }

  const draw = async () => {
    const mine = ++my
    await loadSatCatalog()
    if (mine !== my) return
    const lt = useSatellite.getState().catalog?.layers.lightning
    if (!lt || lt.status === "unknown") {
      set({ state: "error", info: null, error: "EUMETSAT's view service hasn't said which lightning pictures it has" })
      words(null, "error")
      hide()
      return
    }
    const c = useClock.getState()
    const f = frameAt(lt, ctx.moment(), c.now, c.at === null && !c.range)
    if (f.kind !== "frame") {
      set({ state: f.kind, info: null, error: null })
      words(null, f.kind)
      hide()
      return
    }
    if (f.t === shownT) return
    if (!resolved.has(f.t)) {
      // A window not read yet: the last one's words and picture would say the wrong time.
      set({ state: "loading", info: null })
      words(null, "loading")
      hide()
    }
    const info = await infoOf(f.t)
    if (mine !== my) return
    if (typeof info === "string") {
      set({ state: "error", error: info })
      words(null, "error")
      setOverlayHint(LIGHTNING, `The lightning didn't load: ${info}`)
      return
    }
    set({ state: "ready", info, error: null })
    words(info, "ready")
    const url = lightningUrl(f.t, "png", drawing())
    onStyleReady(() => {
      if (mine !== my || !attachedNow) return
      if (!ensure(url)) return
      ;(map.getSource(SRC) as ImageSource).updateImage({ url })
      ;(map.getSource(MARKS_SRC) as GeoJSONSource).setData({
        type: "FeatureCollection",
        features: info.marks.map((m) => ({
          type: "Feature", geometry: { type: "Point", coordinates: [m.lon, m.lat] },
          properties: { f: Math.max(0, Math.min(1, 1 - (info.to - m.t) / (WINDOW_S * 1000))), s: flashStrength(m.level) },
        })),
      })
      for (const id of [LAYER, MARKS]) map.setLayoutProperty(id, "visibility", "visible")
      shownT = f.t
    })
  }

  void draw()
  const stop = ctx.onChange((what) => {
    if (what === "moment" || what === "place") {
      if (what === "place") shownT = null
      void draw()
    }
  })
  // Live: a new picture every five minutes.
  const timer = window.setInterval(() => { if (useClock.getState().at === null) void draw() }, 60e3)
  return () => {
    attachedNow = false
    my++
    stop()
    window.clearInterval(timer)
    for (const id of [MARKS, LAYER]) if (map.getLayer(id)) map.removeLayer(id)
    for (const id of [MARKS_SRC, SRC]) if (map.getSource(id)) map.removeSource(id)
    setOverlayHint(LIGHTNING, null)
    setOverlayLegend(LIGHTNING, null)
    set({ state: "idle", info: null, error: null })
  }
}

registerForecastOverlay({
  id: LIGHTNING,
  label: "Lightning",
  hint: "Flashes seen from space in the last 30 minutes, the freshest strongest",
  order: 20,
  defaultOn: ["thunder"],
  attach,
})
