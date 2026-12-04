/* The lattice the still symbols sit on (barbs, the arrows and ticks drawn under reduced motion):
   points snapped to whole fractions of a degree, so they stay put on the map while it pans, with
   the step chosen by zoom so neighbours sit about a set distance apart on screen. Zooming in
   thins nothing out of place: the next finer step keeps every point of the coarser one when the
   steps divide (1, 0.5, 0.25 and 0.1, 0.05, 0.025). Pure, for Node's tests. */

// Steps in degrees, coarse to fine.
export const LATTICE_STEPS = [2, 1, 0.5, 0.25, 0.1, 0.05, 0.025, 0.0125] as const

const TILE = 512 // MapLibre's world is 512 CSS pixels wide at zoom 0

// CSS pixels between two points `step` degrees of longitude apart, at a zoom.
export function stepPx(step: number, zoom: number) {
  return (step / 360) * TILE * 2 ** zoom
}

// The finest step whose points sit at least `targetPx` apart (the coarsest when none does).
export function latticeStep(zoom: number, targetPx: number, steps: readonly number[] = LATTICE_STEPS) {
  let best = steps[0]
  for (const s of steps) {
    if (stepPx(s, zoom) >= targetPx) best = s
    else break
  }
  return best
}

export type Box = [number, number, number, number] // west, south, east, north

// The box both boxes share, or null.
export function intersect(a: Box, b: Box): Box | null {
  const w = Math.max(a[0], b[0]), s = Math.max(a[1], b[1]), e = Math.min(a[2], b[2]), n = Math.min(a[3], b[3])
  return w <= e && s <= n ? [w, s, e, n] : null
}

// A box grown by a share of its size on every side.
export function pad(b: Box, share: number): Box {
  const dx = (b[2] - b[0]) * share, dy = (b[3] - b[1]) * share
  return [b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy]
}

// The lattice points inside the box, west to east and south to north; at most `max` of them
// (the coarser half of the lattice when there would be more).
export function latticePoints(box: Box, step: number, max = 4000): [number, number][] {
  const i0 = Math.ceil(box[0] / step - 1e-9), i1 = Math.floor(box[2] / step + 1e-9)
  const j0 = Math.ceil(box[1] / step - 1e-9), j1 = Math.floor(box[3] / step + 1e-9)
  const n = Math.max(0, i1 - i0 + 1) * Math.max(0, j1 - j0 + 1)
  if (n > max) return latticePoints(box, step * 2, max)
  const out: [number, number][] = []
  // Whole multiples of the step, rounded so 0.1 * 3 reads 0.3.
  const at = (k: number) => Math.round(k * step * 1e9) / 1e9
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out.push([at(i), at(j)])
  return out
}
