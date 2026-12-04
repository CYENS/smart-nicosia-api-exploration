/* The spot table reads the Weather workspace's own ramps (lib/forecast/ramps.ts), so a cell and
   the map's legend show the same colour for the same value: a cell takes the legend box its value
   falls in (the table steps, as the legend does), with the box's opacity over the console, in the
   colour blind friendly set when the reader chose it. What is kept here is only what the map has
   no use for: the step lookup for a cell, and a text colour that keeps its contrast over the box.
   Pure, so node's test runner reads it. */
import { legendBoxes, rampFor, type RampId } from "../ramps.ts"

export const CONSOLE = "#15233a"
const INK = "#e4ebf4"
const NIGHT = "#0e1828"

export type Fill = { background: string; color: string } | null
type RGB = [number, number, number]

function rgb(hex: string): RGB {
  const n = parseInt(hex.replace("#", ""), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function luminance([r, g, b]: RGB): number {
  const f = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

// A box's colour at its opacity over the console, as the eye sees it.
export function over(color: string, alpha: number, base = CONSOLE): RGB {
  const c = rgb(color), b = rgb(base)
  return [0, 1, 2].map((k) => c[k] * alpha + b[k] * (1 - alpha)) as RGB
}

// The legend box a value falls in: the last whose value it reaches. Below the first box of a
// ramp for something mostly absent (calm, dry, clean), nothing; below the coldest temperature
// box, that box.
export function boxFor(id: RampId, v: number | null | undefined, colourBlind = false) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null
  const ramp = rampFor(id, colourBlind)
  const boxes = legendBoxes(ramp)
  let box = null
  for (const b of boxes) if (v >= b.v) box = b
  if (!box && !ramp.absent) box = boxes[0]
  return box && box.alpha > 0.02 ? box : null
}

// The theme's ink that reads best on a fill; where neither keeps 4.5 to 1 (a mid tone), black or
// white, whichever reads better.
export function inkOn(seen: RGB): string {
  const best = contrast(seen, rgb(NIGHT)) >= contrast(seen, rgb(INK)) ? NIGHT : INK
  if (contrast(seen, rgb(best)) >= 4.5) return best
  return contrast(seen, [0, 0, 0]) >= contrast(seen, [255, 255, 255]) ? "#000000" : "#ffffff"
}

// A cell's fill and text for a value on a ramp (null: the cell stays the console's).
export function cellFill(id: RampId, v: number | null | undefined, colourBlind = false): Fill {
  const box = boxFor(id, v, colourBlind)
  if (!box) return null
  const seen = over(box.color, box.alpha)
  return { background: `rgb(${seen.map((x) => Math.round(x)).join(" ")})`, color: inkOn(seen) }
}

// The colour a value falls in, as CSS (bars and chart marks), never fainter than readable.
export function stepColor(id: RampId, v: number | null | undefined, colourBlind = false): string | null {
  const box = boxFor(id, v, colourBlind)
  if (!box) return null
  const [r, g, b] = rgb(box.color)
  return `rgb(${r} ${g} ${b} / ${Math.max(0.45, box.alpha).toFixed(2)})`
}

// The colours of the charts' lines, which no ramp gives.
export const LINE = { temperature: "#ff8a7a", dew: "#6fdcbf", ink: INK, muted: "#8798b0", bar: "#5aa0ff" }
