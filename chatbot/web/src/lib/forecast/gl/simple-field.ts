/* The forecast's field where WebGL2 is missing (MapLibre can still fall back to WebGL1): the
   frame of the moment painted on the CPU into a canvas, four pixels a cell, bilinear between
   the grid's points and blended between the two frames either side, coloured through the same
   ramp, and shown as a canvas source under the labels. Coarser (straight lines between points,
   the canvas laid on Mercator as it comes), and the Weather panel says so. */
import type { CanvasSource, Map as MlMap } from "maplibre-gl"

import { cellValue, type FrameSet } from "@/lib/forecast/frames"
import { colorAt, type Ramp } from "@/lib/forecast/ramps"
import type { FramePosition } from "@/lib/forecast/time"

export const SIMPLE_SRC = "forecast-simple-src"
export const SIMPLE_LAYER = "forecast-simple"
const PX = 4 // canvas pixels a cell

export class SimpleField {
  private canvas = document.createElement("canvas")
  private shownKey = ""

  draw(map: MlMap, set: FrameSet, pos: FramePosition, ramp: Ramp, k: [number, number], floatFrame: Float32Array | null, before?: string) {
    const d = set.domain
    const key = `${set.key}:${pos.a}:${pos.b}:${pos.w.toFixed(3)}:${ramp.id}:${ramp.stops[3]?.c}:${floatFrame ? floatFrame[0] : ""}`
    if (key === this.shownKey && map.getSource(SIMPLE_SRC)) return
    this.shownKey = key
    const W = (d.nx - 1) * PX + 1, H = (d.ny - 1) * PX + 1
    this.canvas.width = W
    this.canvas.height = H
    const ctx = this.canvas.getContext("2d")!
    const img = ctx.createImageData(W, H)
    const fa = set.frames[pos.a], fb = set.frames[pos.b]
    const values = new Float32Array(d.nx * d.ny)
    const cover = new Float32Array(d.nx * d.ny)
    for (let i = 0; i < d.nx * d.ny; i++) {
      if (floatFrame) { values[i] = floatFrame[i * 4]; cover[i] = floatFrame[i * 4 + 1]; continue }
      if (!fa || !fb) continue
      const a = cellValue(set.variable, fa, i), b = cellValue(set.variable, fb, i)
      if (set.variable.kind === "vector") {
        const u = (a.u ?? 0) * k[0] * (1 - pos.w) + (b.u ?? 0) * k[1] * pos.w
        const v = (a.w ?? 0) * k[0] * (1 - pos.w) + (b.w ?? 0) * k[1] * pos.w
        values[i] = Math.hypot(u, v)
      } else {
        values[i] = a.value * k[0] * (1 - pos.w) + b.value * k[1] * pos.w
      }
      cover[i] = (a.covered ? 1 - pos.w : 0) + (b.covered ? pos.w : 0)
    }
    for (let y = 0; y < H; y++) {
      // Canvas rows run north to south.
      const gyN = y / PX
      const gy = d.northFirst ? gyN : d.ny - 1 - gyN
      const y0 = Math.floor(gy), y1 = Math.min(d.ny - 1, y0 + 1), ty = gy - y0
      for (let x = 0; x < W; x++) {
        const gx = x / PX
        const x0 = Math.floor(gx), x1 = Math.min(d.nx - 1, x0 + 1), tx = gx - x0
        const at = (xx: number, yy: number) => yy * d.nx + xx
        const v = values[at(x0, y0)] * (1 - tx) * (1 - ty) + values[at(x1, y0)] * tx * (1 - ty) + values[at(x0, y1)] * (1 - tx) * ty + values[at(x1, y1)] * tx * ty
        const c = cover[at(x0, y0)] * (1 - tx) * (1 - ty) + cover[at(x1, y0)] * tx * (1 - ty) + cover[at(x0, y1)] * (1 - tx) * ty + cover[at(x1, y1)] * tx * ty
        const { rgb, a } = colorAt(ramp, v)
        const o = (y * W + x) * 4
        img.data[o] = rgb[0]
        img.data[o + 1] = rgb[1]
        img.data[o + 2] = rgb[2]
        img.data[o + 3] = Math.round(255 * a * Math.max(0, Math.min(1, (c - 0.25) / 0.5)))
      }
    }
    ctx.putImageData(img, 0, 0)
    const [w, s, e, n] = d.bbox
    const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[w, n], [e, n], [e, s], [w, s]]
    const src = map.getSource(SIMPLE_SRC) as CanvasSource | undefined
    if (src) {
      src.setCoordinates(coordinates)
      src.play()
      window.setTimeout(() => src.pause(), 120)
    } else {
      map.addSource(SIMPLE_SRC, { type: "canvas", canvas: this.canvas, coordinates, animate: false })
    }
    if (!map.getLayer(SIMPLE_LAYER)) {
      map.addLayer({ id: SIMPLE_LAYER, type: "raster", source: SIMPLE_SRC, paint: { "raster-opacity": 0.85, "raster-fade-duration": 0, "raster-resampling": "linear" } }, before)
    }
  }

  setOpacity(map: MlMap, opacity: number) {
    if (map.getLayer(SIMPLE_LAYER)) map.setPaintProperty(SIMPLE_LAYER, "raster-opacity", opacity)
  }

  clear(map: MlMap) {
    if (map.getLayer(SIMPLE_LAYER)) map.removeLayer(SIMPLE_LAYER)
    if (map.getSource(SIMPLE_SRC)) map.removeSource(SIMPLE_SRC)
    this.shownKey = ""
  }
}
