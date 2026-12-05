/* Values on the map: the number of the field on show printed on a lattice over the view, as an
   overlay (lib/forecast/overlays.ts). The lattice sits on whole multiples of its step, so a
   number stays on its point while the map pans, and thins with zoom so the numbers stand about
   80 px apart (100 on a phone). Each number is read from the overlay context's frames at the
   clock's moment, bilinear in space and blended in time as the field draws it, in the reader's
   unit; a temperature is moved to the height of the ground as the field and the probe move it,
   rain added up is added up over the clock's range as the field adds it, and a sea layer prints
   over the sea only. Sofia Sans Condensed with tabular figures and a night halo, so it reads on
   every ramp; the base map's place names sit above and are placed first, so a number that would
   cover one is left out. On by default over the sea's temperature, off elsewhere. The rules are
   pure, in lib/forecast/label-rules.ts. */
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl"

import { useClock } from "@/lib/clock"
import { domainFor, modelById } from "@/lib/forecast/catalog"
import { groundFor, type Ground } from "@/lib/forecast/ground"
import { drawLabel, fontsReady, imageId, imageText, provideImages } from "@/lib/forecast/label-images"
import {
  VALUE_LAYOUT, keepPoint, lapse, latticePoints, latticeStep, thinFlat, valueDecimals, valueText,
} from "@/lib/forecast/label-rules"
import { registerForecastOverlay, type OverlayContext, type OverlayFrames } from "@/lib/forecast/overlays"
import { shown, useForecast } from "@/lib/forecast/store"
import { accumulate } from "@/lib/forecast/time"
import { baseUnit, convert, type Unit } from "@/lib/forecast/units"
import { onStyleReady } from "@/lib/map/engine"

const SRC = "wx-values-src"
const LAYER = "wx-values"
const IMG = "wx-value-"
const HOUR = 3600e3

function valueImage(id: string) {
  return drawLabel([{ text: imageText(IMG, id), size: 13.5, weight: 650 }], {
    ink: "#f4f7fb", halo: "rgba(14,24,40,0.88)", haloWidth: 2.2,
  })
}

// A rain sum over a step (mm) is shown as the hour's rate, as the field shows it.
const isStepSum = (unit: string) => /mm/.test(unit) && !/\/\s*h/.test(unit)

function stepHours(times: number[], i: number) {
  if (i <= 0) return times.length > 1 ? Math.round((times[1] - times[0]) / HOUR) || 1 : 1
  return Math.round((times[i] - times[i - 1]) / HOUR) || 1
}

// One frame at a point, bilinear between its four nearest cells (null outside or not yet in).
function frameAt(f: OverlayFrames, i: number, lon: number, lat: number) {
  const d = f.domain
  const [w, s, e, n] = d.bbox
  const fx = ((lon - w) / (e - w)) * (d.nx - 1)
  const fyN = ((n - lat) / (n - s)) * (d.ny - 1)
  const fy = d.northFirst ? fyN : d.ny - 1 - fyN
  if (fx < 0 || fy < 0 || fx > d.nx - 1 || fy > d.ny - 1 || !f.frame(i)) return null
  const x0 = Math.min(d.nx - 2, Math.floor(fx)), y0 = Math.min(d.ny - 2, Math.floor(fy))
  const tx = fx - x0, ty = fy - y0
  let v = 0, cover = 0
  for (const [x, y, k] of [[x0, y0, (1 - tx) * (1 - ty)], [x0 + 1, y0, tx * (1 - ty)], [x0, y0 + 1, (1 - tx) * ty], [x0 + 1, y0 + 1, tx * ty]] as const) {
    const c = f.cell(i, y * d.nx + x)
    if (!c) return null
    v += c.value * k
    cover += (c.covered ? 1 : 0) * k
  }
  return { value: v, covered: cover > 0.5 }
}

// Rain added up from the start of the clock's range (or now) to its moment, as the field adds it.
function totalAt(f: OverlayFrames, lon: number, lat: number, t: number) {
  const c = useClock.getState()
  const from = c.range ? c.range.start : Math.min(c.now, t)
  const to = c.range ? Math.min(t, c.range.end) : t
  if (!(to > from)) return { value: 0, covered: true }
  const sum = isStepSum(f.variable.unit)
  let covered = true
  const frames = f.times.map((_, i) => {
    const end = f.times[i], start = i > 0 ? f.times[i - 1] : end - HOUR
    if (Math.min(end, to) <= Math.max(start, from)) return null
    const v = frameAt(f, i, lon, lat)
    if (!v) return null
    covered &&= v.covered
    return new Float32Array([v.value * (sum ? 1 : stepHours(f.times, i))])
  })
  return { value: accumulate(f.times, frames, from, to, 1).total[0], covered }
}

function attachValues(ctx: OverlayContext): () => void {
  const map: MlMap = ctx.map
  let disposed = false
  let ground: { key: string; g: Ground } | null = null
  let groundKey: string | null = null
  let timer: number | undefined
  let last = 0

  const addLayer = () => {
    if (disposed) return
    if (!map.getSource(SRC)) map.addSource(SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } })
    if (map.getLayer(LAYER)) return
    map.addLayer({
      id: LAYER, type: "symbol", source: SRC, maxzoom: 14,
      layout: { ...VALUE_LAYOUT, "icon-image": ["get", "img"] },
      paint: { "icon-opacity": ["interpolate", ["linear"], ["zoom"], 11, 1, 13.5, 0] },
    }, ctx.beforeId())
    ctx.ownLayers([LAYER])
  }
  // The workspace may attach while a base map is still loading: add to it once it has.
  onStyleReady(() => { addLayer(); draw() })
  const stopImages = provideImages(map, IMG, valueImage)

  // The ground for the model on show (for a temperature's correction), read once.
  function groundNow(): Ground | null {
    const s = useForecast.getState()
    const cat = s.catalog
    const sh = ctx.shown()
    const m = modelById(cat, sh.model)
    const v = cat?.variables.find((x) => x.id === sh.variable)
    if (!cat || !m || !v) return null
    const key = `${m.id}:${m.heights ?? ""}`
    if (ground?.key === key) return ground.g
    if (groundKey !== key) {
      groundKey = key
      const domain = domainFor(cat, v, m) ?? Object.values(cat.domains)[0]
      void groundFor(cat, domain, m.heights).then((g) => {
        if (disposed || groundKey !== key) return
        ground = { key, g }
        draw()
      })
    }
    return null
  }

  function clear() {
    ;(map.getSource(SRC) as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [] })
  }

  function draw() {
    if (disposed) return
    last = performance.now()
    const s = useForecast.getState()
    const sh = shown(s)
    const o = ctx.shown()
    if (!sh || !o.variable || !o.model) { clear(); return }
    const f = ctx.frames(o.variable, { model: o.model })
    if (!f) { clear(); return }
    const total = !!sh.option.total
    if (!total && !f.ready()) return // the frames are on their way; "frames" draws again
    const lapsed = !!sh.option.lapse
    const sea = !!sh.option.sea || f.variable.mask === "sea"
    // The ground first, so no temperature is printed uncorrected and no sea number on land.
    const g = lapsed || sea ? groundNow() : null
    if ((lapsed || sea) && !g) return
    const unit: Unit = sh.option.quantity === "speed" ? o.speedUnit : baseUnit(sh.option.quantity)
    const b = map.getBounds()
    const step = latticeStep(map.getZoom(), window.innerWidth < 640 ? 100 : 80)
    const pts = latticePoints([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], step, f.domain.bbox)
    const pos = total ? null : f.position()
    const k = pos && isStepSum(f.variable.unit) ? 1 / (stepHours(f.times, pos.a) * (1 - pos.w) + stepHours(f.times, pos.b) * pos.w) : 1
    const t = ctx.moment()
    const got: { i: number; j: number; lon: number; lat: number; v: number }[] = []
    for (const p of pts) {
      const r = total ? totalAt(f, p.lon, p.lat, t) : f.sample(p.lon, p.lat)
      if (!r) continue
      const onLand = g ? g.land(p.lon, p.lat) : null
      if (!keepPoint(sea, r.covered, onLand)) continue
      let v = r.value * k
      if (lapsed && g) v = lapse(v, g.modelGround(p.lon, p.lat), g.ground(p.lon, p.lat), onLand)
      if (!Number.isFinite(v)) continue
      got.push({ ...p, v })
    }
    const inUnit = got.map((x) => convert(x.v, unit))
    const spread = inUnit.length ? Math.max(...inUnit) - Math.min(...inUnit) : 0
    const decimals = valueDecimals(unit, spread)
    const labels = thinFlat(got.map((x) => ({ ...x, text: valueText(x.v, unit, decimals) })))
    ;(map.getSource(SRC) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: labels.map((l) => ({
        type: "Feature", properties: { img: imageId(IMG, l.text), text: l.text }, geometry: { type: "Point", coordinates: [l.lon, l.lat] },
      })),
    })
  }

  // At most every 120 ms while the clock plays or the map moves; at once otherwise.
  function soon() {
    window.clearTimeout(timer)
    const wait = Math.max(0, 120 - (performance.now() - last))
    timer = window.setTimeout(draw, wait)
  }

  void fontsReady().then(() => { if (!disposed) draw() })
  map.on("moveend", soon)
  const stop = ctx.onChange((what) => {
    if (what === "place") onStyleReady(() => { addLayer(); soon() })
    else if (what !== "motion") soon()
  })

  return () => {
    disposed = true
    window.clearTimeout(timer)
    stop()
    map.off("moveend", soon)
    if (map.getLayer(LAYER)) map.removeLayer(LAYER)
    if (map.getSource(SRC)) map.removeSource(SRC)
    stopImages()
  }
}

registerForecastOverlay({
  id: "values",
  label: "Values on the map",
  hint: "The field's numbers, spaced out as you zoom; never over place names",
  order: 30,
  layers: (layer) => layer !== "satellite", // a picture has no numbers to print
  defaultOn: ["sea_temp"],
  attach: attachValues,
})
