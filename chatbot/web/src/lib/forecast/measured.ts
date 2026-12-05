/* Measured layers in the Weather workspace's list (the satellite): layers whose pictures were
   taken, not forecast, drawn by a module of their own instead of the colour field. The module
   registers its pieces here, as overlays do in lib/forecast/overlays.ts, and the workspace shows
   them where a forecast layer shows its own: the panel's section in place of the model, the
   legend at the map's edge, the Layers sheet row's line and ramp, and a reading on a map click.
   lib/forecast/map.ts stands the colour field aside while one is on show and sets the clock's
   grain to its frames' step (ForecastLayer.measured). */
import type { ComponentType } from "react"
import { create } from "zustand"

import type { LayerId } from "@/lib/forecast/layers"

export type MeasuredParts = {
  Panel: ComponentType // the panel's section, where a forecast layer shows its model
  Legend: ComponentType<{ phone: boolean }> // at the map's right edge (a strip on a phone)
  RowSummary?: ComponentType // the Layers sheet row's line while it is on show
  RowLegend?: ComponentType // the Layers sheet row's legend and the chat's layer key
  probe?: (at: [number, number], focus: boolean) => void // a click on the map while it is on show
  Overlay?: ComponentType // over the map while it is on show (the reading of a click)
}

export const useMeasured = create<{ parts: Partial<Record<LayerId, MeasuredParts>> }>(() => ({ parts: {} }))

export function registerMeasuredLayer(id: LayerId, parts: MeasuredParts) {
  useMeasured.setState((s) => ({ parts: { ...s.parts, [id]: parts } }))
}

export function measuredParts(id: LayerId | null | undefined): MeasuredParts | null {
  return id ? useMeasured.getState().parts[id] ?? null : null
}

export function useMeasuredParts(id: LayerId | null | undefined): MeasuredParts | null {
  return useMeasured((s) => (id ? s.parts[id] ?? null : null))
}
