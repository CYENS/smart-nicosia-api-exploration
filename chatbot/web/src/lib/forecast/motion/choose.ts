/* What the motion overlays follow and how they are named: the wind at 10 m, or at 100 m when
   that is the field on show; the waves' direction and period for the option on show (all waves,
   the swell, the wind waves); the switches' words; and the line each adds to the legend. Pure,
   for Node's tests. */
import type { LayerId } from "../layers.ts"

export const STREAMLINE_LAYERS: readonly LayerId[] = ["wind", "temperature", "rain", "clouds", "satellite", "air", "thunder"]

// The wind the lines and barbs follow: the field's own when it is a wind, else the wind at 10 m.
export function windVariable(shown: { variable: string | null }): "wind10m" | "wind100m" {
  return shown.variable === "wind100m" ? "wind100m" : "wind10m"
}

export function windWords(variable: string) {
  return variable === "wind100m" ? "the wind at 100 m" : "the wind at 10 m"
}

export type WaveVars = { dir: string; period: string; words: string }

// The waves' direction (a unit vector of where they travel) and period for an option of Waves.
export function waveVariables(option: string): WaveVars {
  if (option === "swell") return { dir: "swell_dir", period: "swell_period", words: "the swell travels" }
  if (option === "wind") return { dir: "wind_wave_dir", period: "wind_wave_period", words: "the wind waves travel" }
  return { dir: "wave_dir", period: "wave_period", words: "the waves travel" }
}

// A model named when it isn't the field's own ("from ECMWF 9 km"), for the legend.
function fromModel(model: { id: string; short: string } | null, fieldModel: string | null) {
  return model && model.id !== fieldModel ? `, from ${model.short}` : ""
}

export function streamlineLegend(o: { variable: string; reduced: boolean; model: { id: string; short: string } | null; fieldModel: string | null }) {
  const what = windWords(o.variable)
  return `${o.reduced ? "Arrows show" : "Lines follow"} ${what}${fromModel(o.model, o.fieldModel)}`
}

export function barbLegend(o: { variable: string; model: { id: string; short: string } | null; fieldModel: string | null }) {
  return `Barbs show ${windWords(o.variable)} in knots${fromModel(o.model, o.fieldModel)}`
}

export function waveLegend(o: { option: string; reduced: boolean }) {
  return `${o.reduced ? "Ticks point" : "Ticks drift"} the way ${waveVariables(o.option).words}`
}

// The switches, in plain words. Under reduced motion the streamlines' switch says what it draws.
export function streamlineSwitch(reduced: boolean) {
  return reduced
    ? { label: "Wind arrows", hint: "Still arrows, longer where it blows harder" }
    : { label: "Streamlines", hint: "Thin lines moving with the wind" }
}

export function waveSwitch(reduced: boolean) {
  return reduced
    ? { label: "Wave direction", hint: "Still ticks pointing the way the waves travel" }
    : { label: "Wave direction", hint: "Short ticks drifting the way the waves travel" }
}

export const BARB_SWITCH = { label: "Wind barbs", hint: "In knots: a half barb is 5, a full barb 10, a pennant 50" }
