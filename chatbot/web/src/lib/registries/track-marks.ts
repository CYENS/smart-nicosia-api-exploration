/* Marks on the city clock's track from other features: incidents where they began, today, a
   forecast model's run and where its steps coarsen. Each set has a name; the track draws every
   set's marks as small flags along its top edge, its hover label names them, and [ and ] stop
   at them.

   Ribbons: a feature can also lay a thin coloured ribbon along the bottom of the track (the
   forecast wind at an open spot, so the windy afternoons show before scrubbing). A ribbon is a
   run of segments, each a stretch of time and its colour; the hover label reads the segment
   under the pointer. One ribbon a set; the track draws the last set's on top. */
import { create } from "zustand"

export type TrackMark = {
  t: number // the moment (ms)
  color: string
  label: string // for the hover label: "INC-12: Probable power cut near Evagorou"
  id?: string
}

export const useTrackMarks = create<{ sets: Record<string, TrackMark[]> }>(() => ({ sets: {} }))

export function setTrackMarks(set: string, marks: TrackMark[]) {
  useTrackMarks.setState((s) => ({ sets: { ...s.sets, [set]: marks } }))
}

export function allTrackMarks(sets = useTrackMarks.getState().sets) {
  return Object.values(sets).flat()
}

export type RibbonSegment = {
  from: number // ms
  to: number
  color: string
  label?: string // for the hover label: "Wind 9 m/s"
}

export type TrackRibbon = { label: string; segments: RibbonSegment[] }

export const useTrackRibbons = create<{ ribbons: Record<string, TrackRibbon> }>(() => ({ ribbons: {} }))

// Lay a ribbon under the track, or with null take it away.
export function setTrackRibbon(set: string, ribbon: TrackRibbon | null) {
  useTrackRibbons.setState((s) => {
    const ribbons = { ...s.ribbons }
    if (ribbon && ribbon.segments.length) ribbons[set] = ribbon
    else delete ribbons[set]
    return { ribbons }
  })
}

// The segment of any ribbon at a moment, for the track's hover label.
export function ribbonAt(t: number, ribbons = useTrackRibbons.getState().ribbons) {
  for (const r of Object.values(ribbons).reverse()) {
    const seg = r.segments.find((s) => t >= s.from && t < s.to)
    if (seg) return { ribbon: r, segment: seg }
  }
  return null
}
