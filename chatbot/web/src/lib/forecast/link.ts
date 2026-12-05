/* The Weather workspace in the page's link: wx-<layer>.<option>~<model><overlays>, with the
   clock's own #/t/<moment> beside it (lib/deeplink.ts). Examples:

     wx-wind.10m                       wind at 10 m, the default model, the default overlays
     wx-wind.gusts~ecmwf_ifs           gusts from ECMWF
     wx-temperature.air+isobars        temperature with isobars switched on
     wx-waves.all~dwd_ewam-wave_ticks  waves from EWAM with the wave ticks switched off
     wx-none                           the workspace with no layer on

   The overlays part says only what differs from each overlay's default (lib/forecast/overlay-state.ts),
   so a link stays short and survives an overlay that loads later. Pure, for Node's tests. */
import { layerById, type LayerId, type ModelGroup } from "./layers.ts"
import { overlayLinkPart, parseOverlayLinkPart, type OverlayChoices } from "./overlay-state.ts"

export type ForecastLinkState = {
  layer: LayerId | null
  options: Partial<Record<LayerId, string>>
  models: Partial<Record<ModelGroup, string>>
  overlays: OverlayChoices
}

export type ForecastLink = {
  layer: LayerId | null
  option: string | null
  model: string | null
  overlays: Record<string, boolean> // the link's overlay choices for that layer
}

export function forecastLinkId(s: ForecastLinkState) {
  const l = layerById(s.layer)
  if (!l) return "wx-none"
  const model = l.measured ? undefined : s.models[l.group] // a measured layer has no model
  return `wx-${l.id}.${s.options[l.id] ?? l.options[0].id}${model ? `~${model}` : ""}${overlayLinkPart(s.overlays, l.id)}`
}

const LINK = /^wx-([a-z_]+)(?:\.([a-z0-9_]+))?(?:~([a-z0-9_]+))?((?:[+-][a-z][a-z0-9_]*)*)$/i

export function parseForecastLink(id: string): ForecastLink | null {
  const m = LINK.exec(id)
  if (!m) return null
  const overlays = parseOverlayLinkPart(m[4] ?? "")
  if (!overlays) return null
  if (m[1] === "none") return { layer: null, option: null, model: null, overlays: {} }
  const layer = layerById(m[1])?.id ?? null
  if (!layer) return null
  return { layer, option: m[2] ?? null, model: m[3] ?? null, overlays }
}
