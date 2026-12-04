/* Colour arithmetic for the forecast's ramps: hex to linear RGB to OKLab, the perceptual space
   the ramps are checked in (lightness, and how far a colour sits from sodium and signal). Pure,
   so the ramps' tests run under Node. */

export type RGB = [number, number, number] // 0 to 255

export function hexRgb(hex: string): RGB {
  const h = hex.replace("#", "")
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbHex([r, g, b]: RGB) {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`
}

const lin = (c: number) => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

// OKLab (Björn Ottosson): L from 0 (black) to 1 (white), a and b the hue plane.
export function oklab(rgb: RGB): [number, number, number] {
  const [r, g, b] = rgb.map(lin)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

export function lightness(hex: string | RGB) {
  return oklab(typeof hex === "string" ? hexRgb(hex) : hex)[0]
}

// The distance between two colours in OKLab: about 0.02 is the smallest step the eye sees side
// by side, 0.1 a clear difference.
export function deltaE(a: string | RGB, b: string | RGB) {
  const p = oklab(typeof a === "string" ? hexRgb(a) : a)
  const q = oklab(typeof b === "string" ? hexRgb(b) : b)
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

// Black or white text, whichever reads on this colour.
export function inkOn(hex: string) {
  return lightness(hex) > 0.68 ? "#0e1828" : "#f4f7fb"
}
