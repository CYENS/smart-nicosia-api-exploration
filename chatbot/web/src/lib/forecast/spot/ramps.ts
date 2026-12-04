/* The colour ramps the spot table and its charts read, to the brief's rules: the low end
   transparent for what is mostly absent, lightness rising (or falling) steadily within a stretch,
   no stop near sodium #ffae45 or signal #ff5a4e (signal only at a stated danger threshold), and
   steps in the table, never a smooth guess between them.

   The Weather workspace writes the field ramps in lib/forecast/ramps.ts at the same time. These
   are shaped the same way (an id, a unit, value stops each with a colour, where the transparent
   end stops), so the two files can become one: the workspace's wins on any stop they disagree on.
   Pure, so node's test runner reads it. */

export type Stop = { at: number; color: string } // from `at` (in the ramp's unit) up to the next stop
export type Ramp = { id: string; unit: string; stops: Stop[]; clearBelow?: number; danger?: number }

export const SODIUM = "#ffae45"
export const SIGNAL = "#ff5a4e"

// Wind and gusts, m/s: Beaufort-aware steps; the kiteable 6 to 12 m/s in the clearest greens and
// yellows; lighter up to 12, then deepening through pink and magenta to violet for gales; signal
// only from 25 m/s, where gusts break things.
export const WIND: Ramp = {
  id: "wind", unit: "m/s", clearBelow: 1, danger: 25,
  stops: [
    { at: 0, color: "transparent" }, { at: 1, color: "#26406a" }, { at: 2, color: "#2b5a8f" },
    { at: 4, color: "#2c6a9c" }, { at: 6, color: "#2bbaa8" }, { at: 8, color: "#3fbe68" },
    { at: 10, color: "#98d043" }, { at: 12, color: "#e3e14f" }, { at: 14, color: "#ecb4d8" },
    { at: 17, color: "#d16ac6" }, { at: 20, color: "#973aa3" }, { at: 25, color: SIGNAL },
  ],
}

// Air temperature, °C: most stops between 5 and 40, a crisp step at 0, the warm end turning to
// raspberry and wine rather than through sodium and signal.
export const TEMPERATURE: Ramp = {
  id: "temperature", unit: "°C",
  stops: [
    { at: -40, color: "#8a7fd6" }, { at: -10, color: "#6f73d0" }, { at: -5, color: "#5b86d8" },
    { at: 0, color: "#3fb0d8" }, { at: 5, color: "#36b9a8" }, { at: 10, color: "#56c27a" },
    { at: 15, color: "#a6cf55" }, { at: 20, color: "#e2d45a" }, { at: 25, color: "#e0874f" },
    { at: 30, color: "#c9506a" }, { at: 35, color: "#a03474" }, { at: 40, color: "#6c1f5e" },
  ],
}

// The sea's temperature, °C: its own narrow ramp, 14 to 30.
export const SEA: Ramp = {
  id: "sea_temperature", unit: "°C",
  stops: [
    { at: -5, color: "#2b4f9a" }, { at: 16, color: "#2f74b8" }, { at: 18, color: "#2a9db8" },
    { at: 20, color: "#36b3a0" }, { at: 22, color: "#9fc46a" }, { at: 24, color: "#d8c27c" },
    { at: 26, color: "#d98a6e" }, { at: 28, color: "#c45a78" },
  ],
}

// The UV index in the WHO's bands.
export const UV: Ramp = {
  id: "uv", unit: "", clearBelow: 0.5,
  stops: [
    { at: 0, color: "transparent" }, { at: 0.5, color: "#4fbf8f" }, { at: 3, color: "#e2d45a" },
    { at: 6, color: "#e0874f" }, { at: 8, color: "#c9506a" }, { at: 11, color: "#9b6cd6" },
  ],
}

// Saharan dust, µg/m³: ochre to umber and wine, clear when the air is clean.
export const DUST: Ramp = {
  id: "dust", unit: "µg/m³", clearBelow: 20,
  stops: [
    { at: 0, color: "transparent" }, { at: 20, color: "#9c7f52" }, { at: 50, color: "#a8783e" },
    { at: 100, color: "#8f5430" }, { at: 200, color: "#7a3b1e" }, { at: 500, color: "#5e1f2e" },
  ],
}

export const RAIN_COLOR = "#5aa0ff"
export const WAVE_COLOR = "#4fa3d9"
export const SWELL_COLOR = "#7fb7e6"

// The stop a value falls in (steps, as the table and legends read them).
export function stepColor(ramp: Ramp, v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "transparent"
  if (ramp.clearBelow !== undefined && v < ramp.clearBelow) return "transparent"
  let c = ramp.stops[0].color
  for (const s of ramp.stops) if (v >= s.at) c = s.color
  return c
}

function rgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

// WCAG relative luminance of a colour.
export function luminance(hex: string): number {
  const c = rgb(hex)
  if (!c) return 0
  const [r, g, b] = c.map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

const INK = "#e4ebf4"
const NIGHT = "#0e1828"
export const CONSOLE = "#15233a"

// The text colour that keeps its contrast on a fill: night ink on light fills, light ink on dark
// ones (and on the console where the fill is clear).
export function textOn(fill: string): string {
  if (fill === "transparent" || !rgb(fill)) return INK
  return contrast(fill, NIGHT) >= contrast(fill, INK) ? NIGHT : INK
}

// How far a colour sits from another in hue (degrees) and lightness (0 to 1), for the test that
// no ordinary stop looks like sodium or signal.
export function hueLight(hex: string): [number, number] {
  const c = rgb(hex)
  if (!c) return [0, 0]
  const [r, g, b] = c.map((v) => v / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, l]
  const d = max - min
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return [h, l]
}

// A colour at an alpha, as CSS.
export function withAlpha(hex: string, a: number): string {
  const c = rgb(hex)
  return c ? `rgb(${c[0]} ${c[1]} ${c[2]} / ${a})` : "transparent"
}
