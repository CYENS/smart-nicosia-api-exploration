/* The shapes of the still symbols, as plain geometry for a canvas to draw: wind barbs in the
   standard notation, the arrows that stand in for the streamlines under reduced motion (longer
   where it blows harder), and the wave ticks. Pure, for Node's tests; lib/forecast/motion/
   sprites.ts draws them.

   A barb's staff points to where the wind comes from, its feathers on the staff's far end.
   Speeds are rounded to the nearest 5 knots: a pennant is 50, a full barb 10, a half barb 5;
   1 to 2 knots is a bare staff, and under 1 knot is calm, drawn as a circle. On the northern
   hemisphere the feathers go on the clockwise side of the staff, looking out from the point (the
   side of the low pressure, by Buys Ballot's law): for a westerly they stand up to the north. */

export const KNOTS_PER_MS = 1.943844

export type BarbParts = { calm: boolean; knots: number; pennants: number; full: number; half: number }

// A speed in knots as the barb draws it.
export function barbParts(knots: number): BarbParts {
  const kt = Number.isFinite(knots) ? Math.max(0, knots) : 0
  if (kt < 1) return { calm: true, knots: 0, pennants: 0, full: 0, half: 0 }
  const r = Math.round(kt / 5) * 5
  const pennants = Math.floor(r / 50)
  const rest = r - pennants * 50
  return { calm: false, knots: r, pennants, full: Math.floor(rest / 10), half: rest % 10 >= 5 ? 1 : 0 }
}

// What a barb adds up to, back in knots (for the tests and for its label).
export function barbKnots(p: BarbParts) {
  return p.calm ? 0 : p.pennants * 50 + p.full * 10 + p.half * 5
}

// The name of a barb's image: one per rounded speed.
export function barbKey(knots: number) {
  const p = barbParts(knots)
  return p.calm ? "calm" : `kt${p.knots}`
}

export type Pt = [number, number]
export type Glyph = {
  lines: [Pt, Pt][] // strokes
  fills: Pt[][] // filled polygons
  rings: { c: Pt; r: number }[] // circles, stroked
  extent: number // how far from the point it reaches (CSS px), for the image's size
}

export const BARB = { staff: 24, gap: 4.5, feather: 11, pennant: 6 }

// A barb with the point at (0, 0) and the staff pointing up (north, toward -y on a canvas); the
// canvas rotates it to where the wind comes from.
export function barbGlyph(p: BarbParts, o = BARB): Glyph {
  if (p.calm) return { lines: [], fills: [], rings: [{ c: [0, 0], r: 4 }], extent: 6 }
  // Feathers lean toward the staff's end, about 70 degrees off it, on the clockwise side.
  const fx = o.feather * 0.94, fy = -o.feather * 0.34
  const elements = p.pennants * (o.pennant + o.gap * 0.4) + (p.full + p.half) * o.gap
  const staff = Math.max(o.staff, elements + o.staff * 0.55)
  const lines: [Pt, Pt][] = [[[0, 0], [0, -staff]]]
  const fills: Pt[][] = []
  let y = -staff // from the far end inward
  for (let i = 0; i < p.pennants; i++) {
    fills.push([[0, y], [fx, y + fy], [0, y + o.pennant]])
    y += o.pennant + o.gap * 0.4
  }
  for (let i = 0; i < p.full; i++) {
    lines.push([[0, y], [fx, y + fy]])
    y += o.gap
  }
  if (p.half) {
    // A half barb alone sits one step in from the end, so it never reads as a full one.
    if (!p.pennants && !p.full) y += o.gap
    lines.push([[0, y], [fx / 2, y + fy / 2]])
  }
  return { lines, fills, rings: [], extent: staff + o.feather * 0.4 + 2 }
}

// The arrows drawn instead of streamlines under reduced motion: centred on the point, pointing
// up (the canvas rotates them to where the wind blows), longer where it blows harder.
export const ARROW = { min: 9, perMs: 1.3, max: 44, head: 4.5 }

// Arrow images by speed: one every 2 m/s, the last for 30 and over.
export function arrowBucket(ms: number) {
  return Math.max(0, Math.min(15, Math.round((Number.isFinite(ms) ? ms : 0) / 2)))
}

export function arrowLength(ms: number, o = ARROW) {
  return Math.min(o.max, o.min + o.perMs * Math.max(0, ms))
}

export function arrowGlyph(ms: number, o = ARROW): Glyph {
  const len = arrowLength(ms, o)
  const top = -len / 2, bottom = len / 2
  const h = Math.min(o.head, len * 0.45)
  return {
    lines: [[[0, bottom], [0, top + 0.5]]],
    fills: [[[0, top - 1], [h * 0.8, top + h], [-h * 0.8, top + h]]],
    rings: [],
    extent: len / 2 + 2,
  }
}

// A still wave tick: a short dash along the way the waves travel, a little heavier at its head.
export const TICK = { length: 9 }

export function tickGlyph(o = TICK): Glyph {
  const l = o.length / 2
  return { lines: [[[0, l], [0, -l]]], fills: [], rings: [], extent: l + 2 }
}

// Degrees clockwise from north of a vector's direction (east 90): where it points to.
export function bearingOf(u: number, v: number) {
  const d = (Math.atan2(u, v) * 180) / Math.PI
  return d < 0 ? d + 360 : d
}

// Where a wind comes from, from the way it blows.
export function fromBearing(u: number, v: number) {
  return (bearingOf(u, v) + 180) % 360
}
