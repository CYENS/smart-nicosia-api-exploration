/* Overlays over the forecast's colour field: streamlines and wave ticks, isobars with H and L,
   values printed on the map. Each registers here, in the spirit of lib/registries/, rather than
   editing the workspace: an id, a label and a hint for its switch in the panel, its order, the
   layers it goes over, whether it starts on, and `attach`, which draws it and returns its own
   cleanup. The workspace attaches an overlay while the Weather workspace is open, a layer it
   applies to is on show and its switch is on, and detaches it when any of that stops.

   `attach` gets an OverlayContext: the map, where to sit (above the colour field, under the
   coastline and the place labels), what is on show (layer, option, model, units), the clock's
   moment, frames of any catalogue variable through the same strip loader and cache as the
   field (with the two frames either side of the moment and the blend between them), a value at
   a point, whether motion is reduced, and a signal when any of that changes. The context's
   listeners and frame sets are released with the overlay, so a cleanup only removes what the
   overlay itself added to the map. docs/weather-workspace.md ("Overlays for wave 2") has a
   worked example. */
import type { Map as MlMap } from "maplibre-gl"
import { useMemo } from "react"
import { create } from "zustand"

import type { Catalog, Domain, ModelRun, Variable } from "@/lib/forecast/catalog"
import type { LayerId, ModelGroup } from "@/lib/forecast/layers"
import { validOverlayId, type OverlayRule } from "@/lib/forecast/overlay-state"
import type { FramePosition } from "@/lib/forecast/time"
import type { SpeedUnit } from "@/lib/forecast/units"

export type { OverlayRule } from "@/lib/forecast/overlay-state"

// What changed, for an overlay's listener:
// - "moment": the clock's moment, or the blend gliding between two frames while it plays;
// - "field": the layer, option or model on show;
// - "units": the wind's unit or the colour blind ramps;
// - "frames": frames of a variable the overlay asked for arrived;
// - "motion": prefers-reduced-motion changed;
// - "place": the base map was swapped and the twin put the overlay's layers back in place.
export type OverlayChange = "moment" | "field" | "units" | "frames" | "motion" | "place"

export type OverlayShown = {
  layer: LayerId
  option: string // the layer's sub option ("10m", "gusts")
  variable: string | null // the field's variable ("wind10m")
  model: string | null // the field's model ("ecmwf_ifs")
  group: ModelGroup
  speedUnit: SpeedUnit
  colourBlind: boolean
}

// A value at a cell or a point: a scalar's value, or a vector's speed with its u and v (east and
// north, in the variable's unit; the direction it moves toward).
export type OverlayValue = { value: number; u?: number; v?: number; covered: boolean }

// One variable of one model run, from the same strip loader and cache as the colour field.
export type OverlayFrames = {
  variable: Variable // its id, unit, kind and how a byte becomes a value
  model: ModelRun
  domain: Domain // the box, nx, ny and the row order of the frames
  times: number[] // its valid times (ms), ascending
  // The two frames either side of the clock's moment and the blend between them; when this is
  // the field's own run, the same glide the field shows while the clock plays. Null outside the run.
  position: () => FramePosition | null
  // Both frames of the position are in.
  ready: () => boolean
  // A frame's raw RGBA bytes (nx * ny * 4, rows as the strip has them), or null until it arrives.
  frame: (i: number) => Uint8ClampedArray | null
  // A cell of a frame, decoded (cell = row * nx + column).
  cell: (i: number, cell: number) => OverlayValue | null
  // A point at the clock's moment: bilinear in space, blended in time. Null outside or not yet in.
  sample: (lon: number, lat: number) => OverlayValue | null
}

export type OverlayContext = {
  map: MlMap
  // Add your layers before this id: above the colour field, under the coastline and the labels.
  beforeId: () => string | undefined
  // Name the map layers you add, so the twin keeps them in that place when the base map changes.
  ownLayers: (ids: string[]) => void
  shown: () => OverlayShown
  catalog: () => Catalog
  moment: () => number // the clock's moment (ms)
  playing: () => boolean
  reducedMotion: () => boolean
  // Frames of any catalogue variable (wind10m while temperature is on show; wave_dir for wave
  // ticks). The model: the one asked for, else the field's when it has the variable, else the
  // server's preferred model for it. Null when no model has the variable. Fetching starts at
  // once (the day around the moment first) and follows the clock; "frames" says when they come.
  frames: (variable: string, opts?: { model?: string }) => OverlayFrames | null
  // A value at a point at the clock's moment (frames() and its sample in one go).
  sample: (variable: string, lon: number, lat: number, opts?: { model?: string }) => OverlayValue | null
  // Hear what changes; returns how to stop (stopping is also done for you on detach).
  onChange: (fn: (what: OverlayChange) => void) => () => void
  repaint: () => void // ask the map to draw again
}

export type ForecastOverlay = OverlayRule & {
  label: string // the switch: "Streamlines"
  hint: string // one muted line under it: "White lines moving with the wind"
  order: number // lower first in the panel
  // Draw it; return how to take it away again. Called on attach, never twice without the cleanup.
  attach: (ctx: OverlayContext) => () => void
}

export const useOverlays = create<{ list: ForecastOverlay[] }>(() => ({ list: [] }))

export function registerForecastOverlay(o: ForecastOverlay) {
  if (!validOverlayId(o.id)) throw new Error(`forecast overlay id "${o.id}": lower case letters, digits and _, starting with a letter`)
  useOverlays.setState((s) => ({ list: [...s.list.filter((x) => x.id !== o.id), o].sort((a, b) => a.order - b.order) }))
}

export function unregisterForecastOverlay(id: string) {
  useOverlays.setState((s) => ({ list: s.list.filter((x) => x.id !== id) }))
  setOverlayLegend(id, null)
}

// A few words an attached overlay adds under the legend's quiet line ("Lines follow the wind at
// 10 m"). The overlay sets them while it draws and clears them (null) in its cleanup.
export const useOverlayLegend = create<{ lines: Record<string, string> }>(() => ({ lines: {} }))

export function setOverlayLegend(id: string, line: string | null) {
  const have = useOverlayLegend.getState().lines
  if ((have[id] ?? null) === line) return
  const lines = { ...have }
  if (line) lines[id] = line
  else delete lines[id]
  useOverlayLegend.setState({ lines })
}

// The legend's lines, in the panel's order of the overlays.
export function useOverlayLegendLines(): string[] {
  const lines = useOverlayLegend((s) => s.lines)
  const list = useOverlays((s) => s.list)
  return useMemo(() => list.map((o) => lines[o.id]).filter((x): x is string => !!x), [lines, list])
}

// -- words an overlay changes while it runs -----------------------------------------------------------

// An overlay's switch can say more than its fixed hint (the stations in the future say why they
// are dimmed), and an overlay can add one quiet line to the legend's caption ("Isobars every 2
// hPa"). Set them from attach or a listener, and clear them (null) in the cleanup.
export type OverlayWords = { hint?: string | null; note?: string | null }

export const useOverlayWords = create<Record<string, OverlayWords>>(() => ({}))

export function setOverlayWords(id: string, words: OverlayWords | null) {
  useOverlayWords.setState((s) => {
    const cur = s[id]
    if (!words) {
      if (!cur) return s
      const next = { ...s }
      delete next[id]
      return next
    }
    if (cur && cur.hint === words.hint && cur.note === words.note) return s
    return { ...s, [id]: words }
  }, true)
}

// The quiet lines the attached overlays add to the legend, in the panel's order.
export function overlayNotes(words: Record<string, OverlayWords>, list: ForecastOverlay[]) {
  return list.map((o) => words[o.id]?.note).filter((n): n is string => !!n)
}

// Ask the workspace to read the overlays' `layers` and `defaultOn` again, for an overlay whose
// test reads something that changes (the freezing line starts on only while the temperature
// crosses 0 °C somewhere in the run on show). Nothing attached is detached by this alone.
export function refreshForecastOverlays() {
  useOverlays.setState((s) => ({ list: [...s.list] }))
}
