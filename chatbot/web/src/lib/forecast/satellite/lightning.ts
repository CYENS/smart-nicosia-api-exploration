/* Lightning over the forecast: where Meteosat's Lightning Imager saw flashes in the 30 minutes up
   to the clock's moment, as one picture the server draws in the twin's own cyan with a night
   casing (the freshest strongest), so it reads at a glance over the satellite, every forecast
   field and both base maps, and never looks like sodium or signal. An overlay like the others
   (lib/forecast/overlays.ts): it goes over any layer, starts on over storm energy, and says in the
   legend what it shows and in its switch's hint when there is none. Ahead of now it draws nothing
   and says why: lightning is measured. */
import type { ImageSource, LayerSpecification } from "maplibre-gl"

import { fmtTime, useClock } from "@/lib/clock"
import { registerForecastOverlay, setOverlayHint, setOverlayLegend, type OverlayContext } from "@/lib/forecast/overlays"
import { frameAt, lightningUrl, lightningWords, readLightning, type LightningInfo } from "@/lib/forecast/satellite/rules"
import { errorOf, loadSatCatalog, useSatellite } from "@/lib/forecast/satellite/store"
import { onStyleReady } from "@/lib/map/engine"

export const LIGHTNING = "lightning"
const SRC = "forecast-lightning-src"
const LAYER = "forecast-lightning"

const set = (l: Partial<ReturnType<typeof useSatellite.getState>["lightning"]>) =>
  useSatellite.setState((s) => ({ lightning: { ...s.lightning, ...l } }))

let attachedNow = false
export const lightningOn = () => attachedNow

const infos = new Map<number, Promise<LightningInfo | string>>() // a window's rows, or why not
const resolved = new Set<number>() // windows whose answer is in

function infoOf(t: number): Promise<LightningInfo | string> {
  let p = infos.get(t)
  if (!p) {
    p = fetch(lightningUrl(t, "json")).then(async (r) => (r.ok ? readLightning(await r.json()) : await errorOf(r)))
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
          "raster-fade-duration": 0, "raster-resampling": "nearest",
          "raster-opacity": ["interpolate", ["linear"], ["zoom"], 11, 1, 14, 0.55],
        },
      } as LayerSpecification, ctx.beforeId())
      ctx.ownLayers([LAYER])
    }
    return true
  }

  const hide = () => {
    shownT = null
    if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, "visibility", "none")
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
    const url = lightningUrl(f.t, "png")
    onStyleReady(() => {
      if (mine !== my || !attachedNow) return
      if (!ensure(url)) return
      ;(map.getSource(SRC) as ImageSource).updateImage({ url })
      map.setLayoutProperty(LAYER, "visibility", "visible")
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
    if (map.getLayer(LAYER)) map.removeLayer(LAYER)
    if (map.getSource(SRC)) map.removeSource(SRC)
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
