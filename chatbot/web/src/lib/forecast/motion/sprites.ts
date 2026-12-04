/* The still symbols' images: a glyph (lib/forecast/motion/glyphs.ts) drawn once on a canvas at
   twice the CSS size, in the base map's ink with a halo of its ground under it, so a white barb
   reads over a yellow field and a dark one over the Day map. Centred on the point, for a symbol
   layer that rotates them on the map. */
import type { Glyph } from "@/lib/forecast/motion/glyphs"

export type Ink = { ink: string; halo: string }

export const INKS: Record<"night" | "day", Ink> = {
  night: { ink: "#e4ebf4", halo: "rgba(14, 24, 40, 0.62)" },
  day: { ink: "#1d2c44", halo: "rgba(255, 255, 255, 0.7)" },
}

export type SpriteImage = { width: number; height: number; data: Uint8Array }

export const SPRITE_RATIO = 2

export function drawGlyph(g: Glyph, ink: Ink, weight = 1.4): SpriteImage {
  const r = SPRITE_RATIO
  const half = Math.ceil(g.extent + 2)
  const size = half * 2 * r
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(size, size) : Object.assign(document.createElement("canvas"), { width: size, height: size })
  const ctx = (canvas as HTMLCanvasElement).getContext("2d") as CanvasRenderingContext2D
  ctx.scale(r, r)
  ctx.translate(half, half)
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  const trace = () => {
    ctx.beginPath()
    for (const [a, b] of g.lines) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]) }
    for (const ring of g.rings) { ctx.moveTo(ring.c[0] + ring.r, ring.c[1]); ctx.arc(ring.c[0], ring.c[1], ring.r, 0, Math.PI * 2) }
  }
  const polys = () => {
    ctx.beginPath()
    for (const p of g.fills) {
      ctx.moveTo(p[0][0], p[0][1])
      for (const q of p.slice(1)) ctx.lineTo(q[0], q[1])
      ctx.closePath()
    }
  }
  // The halo first, then the ink.
  ctx.strokeStyle = ink.halo
  ctx.fillStyle = ink.halo
  ctx.lineWidth = weight + 2.4
  trace()
  ctx.stroke()
  polys()
  ctx.stroke()
  ctx.fill()
  ctx.strokeStyle = ink.ink
  ctx.fillStyle = ink.ink
  ctx.lineWidth = weight
  trace()
  ctx.stroke()
  polys()
  ctx.lineWidth = 0.6
  ctx.stroke()
  ctx.fill()
  const data = ctx.getImageData(0, 0, size, size).data
  return { width: size, height: size, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
}
