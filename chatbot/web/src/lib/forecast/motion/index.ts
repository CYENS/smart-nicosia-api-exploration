/* The Weather workspace's motion overlays, registered with lib/forecast/overlays.ts:

   - `streamlines`: the wind's GPU particles (lib/forecast/gl/particles.ts), white, thin and
     quiet over the colour field. On over Wind, a switch over temperature, rain, clouds, air and
     thunder. They follow the wind at 10 m, or at 100 m when that is the field on show. Under
     reduced motion the same switch draws still arrows on a lattice, longer where it blows
     harder; with barbs on, the arrows give way to them.
   - `wave_ticks`: short white ticks drifting the way the waves travel (or the swell, or the wind
     waves, as the Waves option says), over the sea only, slower and sparser than the wind. On
     over Waves; still ticks under reduced motion.
   - `barbs`: standard wind barbs in knots on a lattice that thins with zoom. Off by default, over
     every layer.

   Each attaches its own map layers between the colour field and the coastline, follows the
   clock, the field, the base map and prefers-reduced-motion through the overlay context, adds a
   few words to the legend, and takes everything away again in its cleanup. The ids are fixed:
   the chat names them. */
import { ParticleLayer, liveGl, type FlowField, type FlowLook } from "@/lib/forecast/gl/particles"
import {
  BARB_SWITCH, STREAMLINE_LAYERS, barbLegend, streamlineLegend, streamlineSwitch, waveLegend, waveSwitch, waveVariables, windVariable,
} from "@/lib/forecast/motion/choose"
import { WAVE_COUNT, WIND_COUNT } from "@/lib/forecast/motion/count"
import {
  KNOTS_PER_MS, arrowBucket, arrowGlyph, barbGlyph, barbKey, barbParts, bearingOf, fromBearing, tickGlyph,
} from "@/lib/forecast/motion/glyphs"
import type { Box } from "@/lib/forecast/motion/lattice"
import { latticeSymbols, type LatticeSymbols } from "@/lib/forecast/motion/symbols"
import { overlayOn } from "@/lib/forecast/overlay-state"
import {
  registerForecastOverlay, setOverlayLegend, type ForecastOverlay, type OverlayContext, type OverlayFrames,
} from "@/lib/forecast/overlays"
import { useForecast } from "@/lib/forecast/store"
import { INKS, type Ink } from "@/lib/forecast/motion/sprites"
import { parseColour } from "@/lib/map/colour"
import { onSide, sideColour } from "@/lib/map/engine"

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")

// The wind: about 4 px a second in calm air, 64 at 10 m/s, 124 at 20; trails fade to a tenth in
// 0.8 s; lives of 1.5 to 3.5 s.
const WIND_LOOK: FlowLook = {
  mode: "trails", count: WIND_COUNT, speed: [4, 6, 190], life: [1.5, 3.5], drop: 0.08, fade: [0.3, 0.5],
  trail: 0.8, tick: [0, 0], alpha: [0.34, 0.74], alphaSpeed: [1, 14], sea: false,
}

// The waves: from the period's phase speed, about 14 px a second for a 6 s sea and 22 for a
// 10 s swell; lives of 2.5 to 5.5 s; 8 px ticks.
const WAVE_LOOK: FlowLook = {
  mode: "ticks", count: WAVE_COUNT, speed: [3, 1.2, 40], life: [2.5, 5.5], drop: 0.04, fade: [0.7, 0.9],
  trail: 1, tick: [8, 1.3], alpha: [0.62, 0.9], alphaSpeed: [6, 16], sea: true,
}

// The particles' and the symbols' ink: pale on the night map, deep on the day map, going over as
// the map's labels do (lib/map/engine.ts `sideColour`).
const PARTICLE_INK = { night: "#edf2fa", day: "#1c2b45" }

function particleInk(): [number, number, number] {
  const c = parseColour(sideColour(PARTICLE_INK.night, PARTICLE_INK.day, "text"))!
  return [c[0], c[1], c[2]]
}

function sideInk(): Ink {
  return { ink: sideColour(INKS.night.ink, INKS.day.ink, "text"), halo: sideColour(INKS.night.halo, INKS.day.halo, "halo") }
}

// Particles need WebGL2 (transform feedback). A map drawn with WebGL1 gets the still symbols, as
// under reduced motion.
const moving = (ctx: OverlayContext) => !ctx.reducedMotion() && ctx.map.getCanvas().getContext("webgl2") !== null

function flowField(f: OverlayFrames): FlowField {
  return {
    key: `${f.variable.id}/${f.model.id}/${f.model.runKey}`, domain: f.domain, times: f.times,
    offset: f.variable.offset, scale: f.variable.scale, frame: f.frame,
  }
}

const boxOf = (f: OverlayFrames | null): Box | null => (f ? [...f.domain.bbox] as Box : null)

// -- the land mask, for ticks over the sea only -------------------------------------------------------

type Land = { bmp: ImageBitmap; data: Uint8ClampedArray; w: number; h: number }
const lands = new Map<string, Promise<Land | null>>()

function landOf(url: string | null): Promise<Land | null> {
  if (!url) return Promise.resolve(null)
  let p = lands.get(url)
  if (!p) {
    p = fetch(url).then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" }) : null))
      .then((bmp) => {
        if (!bmp) return null
        const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height })
        const g = (c as HTMLCanvasElement).getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D
        g.drawImage(bmp, 0, 0)
        return { bmp, data: g.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height }
      })
      .catch(() => null)
    lands.set(url, p)
  }
  return p
}

// Whether a point is over the sea, by the land mask (its pixels sit on a lattice over the box).
function seaAt(land: Land | null, box: Box, lon: number, lat: number) {
  if (!land) return true
  const x = Math.round(((lon - box[0]) / (box[2] - box[0])) * (land.w - 1))
  const y = Math.round(((box[3] - lat) / (box[3] - box[1])) * (land.h - 1))
  if (x < 0 || y < 0 || x >= land.w || y >= land.h) return true
  return land.data[(y * land.w + x) * 4] < 128
}

// -- what is on the map, for browser checks ------------------------------------------------------------

const particleLayers = new Set<ParticleLayer>()
const symbolLayers = new Set<LatticeSymbols>()

// As the map goes over between night and day, so do the particles and the symbols.
onSide(() => {
  for (const l of particleLayers) l.setInk(particleInk())
  for (const s of symbolLayers) s.recolour(sideInk())
})

;(window as unknown as { __forecastMotion: unknown }).__forecastMotion = {
  particles: () => [...particleLayers].map((l) => l.stats()),
  symbols: () => [...symbolLayers].map((s) => ({ id: s.layerId, count: s.count(), images: s.images() })),
  gl: () => ({ ...liveGl }),
}

function addParticles(ctx: OverlayContext, id: string, look: FlowLook) {
  const layer = new ParticleLayer(id, look)
  ctx.map.addLayer(layer, ctx.beforeId())
  ctx.ownLayers([id])
  layer.setInk(particleInk())
  particleLayers.add(layer)
  return layer
}

function removeParticles(ctx: OverlayContext, layer: ParticleLayer | null) {
  if (!layer) return
  particleLayers.delete(layer)
  if (ctx.map.getLayer(layer.id)) ctx.map.removeLayer(layer.id)
}

function addSymbols(ctx: OverlayContext, o: Omit<Parameters<typeof latticeSymbols>[1], "beforeId">) {
  const s = latticeSymbols(ctx.map, { ...o, beforeId: ctx.beforeId })
  ctx.ownLayers([o.id])
  s.recolour(sideInk())
  symbolLayers.add(s)
  return s
}

function removeSymbols(s: LatticeSymbols | null) {
  if (!s) return
  symbolLayers.delete(s)
  s.remove()
}

// Add an overlay's map layers. An overlay can be attached before the base map's style has
// loaded (a link opened cold); then they are added once it has, unless the overlay has gone.
function whenStyle(ctx: OverlayContext, add: () => void, gone: () => boolean) {
  if (gone()) return
  try {
    add()
  } catch (e) {
    if (!/not done loading/i.test(String((e as Error)?.message))) throw e
    ctx.map.once("style.load", () => whenStyle(ctx, add, gone))
  }
}

// -- barbs ---------------------------------------------------------------------------------------------

const BARBS_ID = "barbs"
const BARBS_LAYER = "forecast-barbs"

function attachBarbs(ctx: OverlayContext) {
  let frames: OverlayFrames | null = null
  let variable = "wind10m"
  const pick = () => {
    variable = windVariable(ctx.shown())
    frames = ctx.frames(variable) ?? (variable !== "wind10m" ? ctx.frames("wind10m") : null)
    if (frames) variable = frames.variable.id
    setOverlayLegend(BARBS_ID, frames ? barbLegend({ variable, model: frames.model, fieldModel: ctx.shown().model }) : null)
  }
  let barbs: LatticeSymbols | null = null
  let gone = false
  pick()
  whenStyle(ctx, () => {
    barbs = addSymbols(ctx, {
      id: BARBS_LAYER,
      spacingPx: 58,
      box: () => boxOf(frames),
      mark: (lon, lat) => {
        const v = frames?.sample(lon, lat)
        if (!v?.covered || v.u === undefined || v.v === undefined) return null
        const key = barbKey(v.value * KNOTS_PER_MS)
        return { image: key, rotate: key === "calm" ? 0 : fromBearing(v.u, v.v) }
      },
      glyph: (key) => barbGlyph(barbParts(key === "calm" ? 0 : Number(key.slice(2)))),
      weight: 1.35,
    })
  }, () => gone)
  const stop = ctx.onChange((what) => {
    if (what === "field") { pick(); barbs?.update() }
    else if (what === "moment" || what === "frames") barbs?.update()
    else if (what === "place") barbs?.recolour(sideInk())
  })
  return () => {
    gone = true
    stop()
    removeSymbols(barbs)
    barbs = null
    setOverlayLegend(BARBS_ID, null)
  }
}

const BARBS: ForecastOverlay = {
  id: BARBS_ID, ...BARB_SWITCH, order: 14,
  defaultOn: false,
  attach: attachBarbs,
}

const barbsOn = (ctx: OverlayContext) => overlayOn(useForecast.getState().overlays, BARBS, ctx.shown().layer)

// -- streamlines ----------------------------------------------------------------------------------------

const STREAM_ID = "streamlines"
const STREAM_LAYER = "forecast-streamlines"
const ARROWS_LAYER = "forecast-wind-arrows"

function attachStreamlines(ctx: OverlayContext) {
  let frames: OverlayFrames | null = null
  let variable = "wind10m"
  let particles: ParticleLayer | null = null
  let arrows: LatticeSymbols | null = null
  let mode: "particles" | "arrows" | "none" | null = null
  let gone = false

  const pick = () => {
    variable = windVariable(ctx.shown())
    frames = ctx.frames(variable) ?? (variable !== "wind10m" ? ctx.frames("wind10m") : null)
    if (frames) variable = frames.variable.id
  }

  const legend = () => {
    if (!frames || mode === "none") { setOverlayLegend(STREAM_ID, null); return }
    setOverlayLegend(STREAM_ID, streamlineLegend({ variable, reduced: mode === "arrows", model: frames.model, fieldModel: ctx.shown().model }))
  }

  const feed = () => {
    if (!particles) return
    const f = frames
    if (!f) { particles.setSource(null); return }
    const vector = flowField(f)
    particles.setSource({ key: vector.key, vector, speed: null, position: () => f.position() })
  }

  // Particles, or still arrows under reduced motion (none while barbs show the wind instead).
  const build = () => {
    const want = moving(ctx) ? "particles" : barbsOn(ctx) ? "none" : "arrows"
    if (want === mode) return
    removeParticles(ctx, particles)
    removeSymbols(arrows)
    particles = null
    arrows = null
    mode = want
    whenStyle(ctx, () => {
      if (want === "particles") {
        particles = addParticles(ctx, STREAM_LAYER, WIND_LOOK)
        feed()
      } else if (want === "arrows") {
        arrows = addSymbols(ctx, {
          id: ARROWS_LAYER,
          spacingPx: 48,
          box: () => boxOf(frames),
          mark: (lon, lat) => {
            const v = frames?.sample(lon, lat)
            if (!v?.covered || v.u === undefined || v.v === undefined || v.value < 0.3) return null
            return { image: `a${arrowBucket(v.value)}`, rotate: bearingOf(v.u, v.v) }
          },
          glyph: (key) => arrowGlyph(Number(key.slice(1)) * 2),
          weight: 1.5,
        })
      }
    }, () => gone || mode !== want)
    legend()
  }

  pick()
  build()
  const stop = ctx.onChange((what) => {
    if (what === "motion") build()
    else if (what === "field") { pick(); feed(); arrows?.update(); legend() }
    else if (what === "frames" || what === "moment") { particles?.poke(); arrows?.update() }
    else if (what === "place") { particles?.setInk(particleInk()); arrows?.recolour(sideInk()) }
  })
  // The barbs' switch decides whether the still arrows give way.
  const unsub = useForecast.subscribe((s, p) => { if (s.overlays !== p.overlays && !moving(ctx)) build() })
  return () => {
    gone = true
    stop()
    unsub()
    removeParticles(ctx, particles)
    removeSymbols(arrows)
    particles = null
    arrows = null
    setOverlayLegend(STREAM_ID, null)
  }
}

// -- wave ticks -------------------------------------------------------------------------------------------

const WAVES_ID = "wave_ticks"
const TICKS_LAYER = "forecast-wave-ticks"
const STILL_TICKS_LAYER = "forecast-wave-ticks-still"

function attachWaveTicks(ctx: OverlayContext) {
  let dir: OverlayFrames | null = null
  let period: OverlayFrames | null = null
  let land: Land | null = null
  let particles: ParticleLayer | null = null
  let still: LatticeSymbols | null = null
  let mode: "particles" | "still" | null = null
  let gone = false

  const pick = () => {
    const vars = waveVariables(ctx.shown().option)
    dir = ctx.frames(vars.dir)
    period = dir ? ctx.frames(vars.period, { model: dir.model.id }) : null
    if (period && period.model.id !== dir?.model.id) period = null
  }

  const legend = () => {
    setOverlayLegend(WAVES_ID, dir ? waveLegend({ option: ctx.shown().option, reduced: mode === "still" }) : null)
  }

  const feed = () => {
    if (!particles) return
    const d = dir, p = period
    if (!d) { particles.setSource(null); return }
    const vector = flowField(d)
    const speed = p ? flowField(p) : null
    particles.setSource({ key: `${vector.key}+${speed?.key ?? ""}`, vector, speed, position: () => d.position() })
  }

  const build = () => {
    const want = moving(ctx) ? "particles" : "still"
    if (want === mode) return
    removeParticles(ctx, particles)
    removeSymbols(still)
    particles = null
    still = null
    mode = want
    whenStyle(ctx, () => {
      if (want === "particles") {
        particles = addParticles(ctx, TICKS_LAYER, WAVE_LOOK)
        if (land) particles.setLand(land.bmp, ctx.catalog().fine)
        feed()
      } else {
        still = addSymbols(ctx, {
          id: STILL_TICKS_LAYER,
          spacingPx: 36,
          box: () => boxOf(dir),
          mark: (lon, lat) => {
            const v = dir?.sample(lon, lat)
            if (!v?.covered || v.u === undefined || v.v === undefined || v.value < 0.2) return null
            if (!seaAt(land, dir!.domain.bbox, lon, lat)) return null
            return { image: "tick", rotate: bearingOf(v.u, v.v) }
          },
          glyph: () => tickGlyph(),
          weight: 1.5,
        })
      }
    }, () => gone || mode !== want)
    legend()
  }

  pick()
  build()
  void landOf(ctx.catalog().land).then((l) => {
    if (gone) return
    land = l
    if (l) particles?.setLand(l.bmp, ctx.catalog().fine)
    still?.update()
  })
  const stop = ctx.onChange((what) => {
    if (what === "motion") build()
    else if (what === "field") { pick(); feed(); still?.update(); legend() }
    else if (what === "frames" || what === "moment") { particles?.poke(); still?.update() }
    else if (what === "place") { particles?.setInk(particleInk()); still?.recolour(sideInk()) }
  })
  return () => {
    gone = true
    stop()
    removeParticles(ctx, particles)
    removeSymbols(still)
    particles = null
    still = null
    setOverlayLegend(WAVES_ID, null)
  }
}

// -- registering ----------------------------------------------------------------------------------------

// The switches say what they draw, so they are registered again when reduced motion changes
// (which attaches the overlays afresh, in the other mode).
function register() {
  const reduced = reduce.matches
  registerForecastOverlay({
    id: STREAM_ID, ...streamlineSwitch(reduced), order: 10,
    layers: STREAMLINE_LAYERS, defaultOn: ["wind"], attach: attachStreamlines,
  })
  registerForecastOverlay({
    id: WAVES_ID, ...waveSwitch(reduced), order: 12,
    layers: ["waves"], defaultOn: ["waves"], attach: attachWaveTicks,
  })
}

register()
registerForecastOverlay(BARBS)
reduce.addEventListener("change", register)
