/* Still symbols on a lattice, over the forecast: wind barbs, and the arrows and ticks drawn
   instead of moving particles under reduced motion. One GeoJSON source and one symbol layer per
   use; the lattice is snapped to whole fractions of a degree and thinned by zoom so neighbours
   sit about the same distance apart on screen (lib/forecast/motion/lattice.ts); the images are
   drawn on a canvas as they are first needed and removed with the layer. The symbols never
   collide with the base map's labels: they are placed over them, and never hide them. */
import type { GeoJSONSource, LayerSpecification, Map as MlMap } from "maplibre-gl"

import { intersect, latticePoints, latticeStep, pad, type Box } from "@/lib/forecast/motion/lattice"
import { drawGlyph, INKS, SPRITE_RATIO, type Ink } from "@/lib/forecast/motion/sprites"
import type { Glyph } from "@/lib/forecast/motion/glyphs"
import { MOTION_FADE } from "@/lib/forecast/motion/count"

// What one point shows: its image (a key into `glyph`) and its rotation, clockwise from north.
export type Mark = { image: string; rotate: number }

export type LatticeOptions = {
  id: string // the map layer's id; the source and images are named after it
  spacingPx: number // about this far apart on screen
  box: () => Box | null // where there is anything (the model's box)
  mark: (lon: number, lat: number) => Mark | null
  glyph: (image: string) => Glyph
  weight?: number
  beforeId: () => string | undefined
}

export type LatticeSymbols = {
  layerId: string
  update: () => void // the moment, the frames or the field changed: draw again (soon)
  recolour: (ink: Ink) => void // its colours under the light (lib/forecast/motion/index.ts sideInk)
  count: () => number // symbols on the map now
  images: () => number // images it has added
  remove: () => void
}

export function latticeSymbols(map: MlMap, o: LatticeOptions): LatticeSymbols {
  const src = `${o.id}-src`
  const images = new Set<string>()
  let ink: Ink = INKS.night
  let shown = 0
  let removed = false

  map.addSource(src, { type: "geojson", data: { type: "FeatureCollection", features: [] } })
  map.addLayer({
    id: o.id,
    type: "symbol",
    source: src,
    maxzoom: MOTION_FADE[1],
    layout: {
      "icon-image": ["get", "i"],
      "icon-rotate": ["get", "r"],
      "icon-rotation-alignment": "map",
      "icon-pitch-alignment": "map",
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "icon-padding": 0,
    },
    paint: {
      "icon-opacity": ["interpolate", ["linear"], ["zoom"], MOTION_FADE[0], 1, MOTION_FADE[1], 0],
    },
  } as LayerSpecification, o.beforeId())

  const imageName = (key: string) => `${o.id}:${key}`
  const ensureImage = (key: string) => {
    const name = imageName(key)
    if (images.has(name) && map.hasImage(name)) return name
    const img = drawGlyph(o.glyph(key), ink, o.weight)
    if (map.hasImage(name)) map.updateImage(name, img)
    else map.addImage(name, img, { pixelRatio: SPRITE_RATIO })
    images.add(name)
    return name
  }

  const draw = () => {
    if (removed || !map.getSource(src)) return
    const box = o.box()
    const b = map.getBounds()
    const view = pad([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], 0.08)
    const where = box ? intersect(view, box) : null
    const features: GeoJSON.Feature<GeoJSON.Point>[] = []
    if (where && map.getZoom() < MOTION_FADE[1]) {
      const step = latticeStep(map.getZoom(), o.spacingPx)
      for (const [lon, lat] of latticePoints(where, step, 3000)) {
        const m = o.mark(lon, lat)
        if (!m) continue
        features.push({ type: "Feature", properties: { i: ensureImage(m.image), r: m.rotate }, geometry: { type: "Point", coordinates: [lon, lat] } })
      }
    }
    shown = features.length
    ;(map.getSource(src) as GeoJSONSource).setData({ type: "FeatureCollection", features })
  }

  // At most every 120 ms while the clock plays or the map moves; a frame later otherwise.
  let raf = 0
  let lastAt = 0
  let timer: number | undefined
  const soon = () => {
    if (raf || timer !== undefined || removed) return
    const wait = Math.max(0, 120 - (performance.now() - lastAt))
    const go = () => { timer = undefined; raf = requestAnimationFrame(() => { raf = 0; lastAt = performance.now(); draw() }) }
    if (wait > 0) timer = window.setTimeout(go, wait)
    else go()
  }

  const onMove = () => soon()
  map.on("moveend", onMove)
  draw()

  return {
    layerId: o.id,
    update: soon,
    recolour: (next) => {
      if (next.ink === ink.ink && next.halo === ink.halo) return
      ink = next
      for (const name of images) {
        const key = name.slice(o.id.length + 1)
        if (map.hasImage(name)) map.updateImage(name, drawGlyph(o.glyph(key), ink, o.weight))
      }
      map.triggerRepaint()
    },
    count: () => shown,
    images: () => images.size,
    remove: () => {
      removed = true
      cancelAnimationFrame(raf)
      if (timer !== undefined) clearTimeout(timer)
      map.off("moveend", onMove)
      if (map.getLayer(o.id)) map.removeLayer(o.id)
      if (map.getSource(src)) map.removeSource(src)
      for (const name of images) if (map.hasImage(name)) map.removeImage(name)
      images.clear()
    },
  }
}
