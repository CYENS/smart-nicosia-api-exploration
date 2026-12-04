/* A forecast answer on the page: what the chat's forecast_map tool puts in its layer's
   meta.forecast (chatbot/tools/forecast.py), read into the Weather workspace's own state (the
   layer, its option, the model of its group, the overlays over it, the wind's unit), and what the
   page tells the chat back about the workspace while it is open, so "and tomorrow?" changes the
   same view. Also the spot's wind as a ribbon under the clock's track. Pure, for Node's tests;
   lib/forecast/chat/index.ts applies it. */
import { layerById, type LayerId, type ModelGroup } from "../layers.ts"
import { appliesTo, validOverlayId, withChoice, type OverlayChoices, type OverlayRule } from "../overlay-state.ts"
import type { SpeedUnit } from "../units.ts"

export type AnswerFocus = { name: string; id: string; lon: number; lat: number }

export type ForecastMeta = {
  field: string // the tool's name for it: "gusts"
  layer: LayerId
  option: string
  variable: string
  group: ModelGroup
  model: string | null
  preferred: string | null // the model the workspace picks for the variable when none is chosen
  modelLabel: string | null
  run: string | null
  overlays: Record<string, boolean> // the overlays the answer turns on (true) and off (false)
  link: string // the workspace's own link for the same view (wx-wind.gusts~ecmwf_ifs+streamlines)
  at: string | null // the clock's moment, Nicosia wall time
  range: { from: string; to: string } | null
  playing: boolean
  speedUnit: SpeedUnit | null // set only when the answer asked for one
  focus: AnswerFocus | null
  radar: boolean // the storms answer: the rain radar beside the storm energy
}

// The workspace's layer and option, by the tool's name for each field. Pressure is the wind's
// field with isobars over it, so the page reads that view back as the wind.
export const FIELD_OF: Record<string, string> = {
  "wind.10m": "wind", "wind.gusts": "gusts", "wind.100m": "wind_100m",
  "temperature.air": "temperature", "temperature.feels": "feels_like",
  "rain.rate": "rain", "rain.total": "rain_total",
  "clouds.total": "cloud", "clouds.low": "cloud_low", "clouds.mid": "cloud_mid", "clouds.high": "cloud_high",
  "waves.all": "waves", "waves.swell": "swell", "waves.wind": "wind_waves",
  "sea_temp.surface": "sea_temperature",
  "air.pm2_5": "pm2_5", "air.pm10": "pm10", "air.dust": "dust", "air.uv": "uv",
  "thunder.cape": "cape",
}

const SPEEDS: SpeedUnit[] = ["ms", "kn", "kmh", "bft"]
const GROUPS: ModelGroup[] = ["weather", "marine", "air"]
const ID = /^[a-z0-9_]{1,48}$/
const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

/* eslint-disable @typescript-eslint/no-explicit-any */
const str = (v: any) => (typeof v === "string" ? v : null)

// The layer's meta.forecast, checked: null when it isn't a forecast answer the page can show.
export function readMeta(v: any): ForecastMeta | null {
  if (!v || typeof v !== "object") return null
  const layer = layerById(str(v.layer))
  if (!layer) return null
  const option = str(v.option)
  if (!option || !layer.options.some((o) => o.id === option)) return null
  const overlays: Record<string, boolean> = {}
  if (v.overlays && typeof v.overlays === "object") {
    for (const [k, on] of Object.entries(v.overlays)) if (validOverlayId(k) && typeof on === "boolean") overlays[k] = on
  }
  const model = str(v.model)
  const focus = v.focus && typeof v.focus === "object" && Number.isFinite(v.focus.lon) && Number.isFinite(v.focus.lat) && str(v.focus.id)
    ? { name: str(v.focus.name) ?? "", id: v.focus.id as string, lon: v.focus.lon as number, lat: v.focus.lat as number }
    : null
  const range = v.range && WALL.test(str(v.range.from) ?? "") && WALL.test(str(v.range.to) ?? "")
    ? { from: v.range.from as string, to: v.range.to as string } : null
  return {
    field: str(v.field) ?? FIELD_OF[`${layer.id}.${option}`] ?? layer.id,
    layer: layer.id, option, variable: str(v.variable) ?? "",
    group: GROUPS.includes(v.group) ? v.group : layer.group,
    model: model && ID.test(model) ? model : null,
    preferred: str(v.preferred_model) && ID.test(v.preferred_model) ? v.preferred_model : null,
    modelLabel: str(v.model_label), run: str(v.run), overlays,
    link: str(v.link) ?? "", at: WALL.test(str(v.at) ?? "") ? v.at : null, range,
    playing: !!v.playing && !!range,
    speedUnit: SPEEDS.includes(v.speed_unit) ? v.speed_unit : null,
    focus, radar: v.radar === true,
  }
}

// The overlay choices after an answer: each overlay it names switched as it says over its
// layer (one that doesn't go over that layer is skipped). A registered overlay goes through the workspace's own rule (a choice equal to the
// overlay's default is dropped, so the link stays short); one not registered yet is remembered
// when the answer turns it on, so it shows once its module loads.
export function answerOverlays(choices: OverlayChoices, layer: LayerId, wanted: Record<string, boolean>, rules: readonly OverlayRule[]): OverlayChoices {
  let next = choices
  for (const [id, on] of Object.entries(wanted)) {
    if (!validOverlayId(id)) continue
    const rule = rules.find((r) => r.id === id)
    if (rule && !appliesTo(rule, layer)) continue // it doesn't go over this layer: nothing to choose
    if (rule) { next = withChoice(next, rule, layer, on); continue }
    const mine = { ...(next[layer] ?? {}) }
    if (on) mine[id] = true
    else delete mine[id]
    next = { ...next }
    if (Object.keys(mine).length) next[layer] = mine
    else delete next[layer]
  }
  return next
}

export type AnswerState = {
  layer: LayerId
  option: string
  group: ModelGroup
  model: string | null // the model to choose for the group; null: the workspace already shows it
  overlays: OverlayChoices
  speedUnit: SpeedUnit | null
}

// The Weather workspace's state for an answer, from what it holds now. The model is chosen only
// when the workspace wouldn't show the answer's by itself, so an answer about the sea's
// temperature doesn't leave the waves' shared model choice on the temperature's dataset.
export function answerState(meta: ForecastMeta, now: { overlays: OverlayChoices; models: Partial<Record<ModelGroup, string>> }, rules: readonly OverlayRule[]): AnswerState {
  const would = now.models[meta.group] ?? meta.preferred
  return {
    layer: meta.layer, option: meta.option, group: meta.group,
    model: meta.model && would !== meta.model ? meta.model : null,
    overlays: answerOverlays(now.overlays, meta.layer, meta.overlays, rules),
    speedUnit: meta.speedUnit,
  }
}

export type ViewContext = { field: string; model: string | null; overlays: string[]; wind_unit: SpeedUnit; spot: string | null }

// What the chat hears about the workspace while it is open (chatbot/tools/forecast.py
// context_line): the field by the tool's name, its model, the overlays on, the wind's unit, and
// the spot open in the inspector.
export function viewContext(s: { layer: LayerId | null; option: string | null; model: string | null; overlaysOn: string[]; speedUnit: SpeedUnit; spot: string | null }): ViewContext | null {
  const layer = layerById(s.layer)
  if (!layer) return null
  const option = s.option && layer.options.some((o) => o.id === s.option) ? s.option : layer.options[0].id
  const field = FIELD_OF[`${layer.id}.${option}`]
  if (!field) return null
  const spot = s.spot && /^fcw?-/i.test(s.spot) ? s.spot.replace(/^fcw-/i, "fc-") : null
  return { field, model: s.model, overlays: [...new Set(s.overlaysOn)].sort(), wind_unit: s.speedUnit, spot }
}

export type RibbonPiece = { from: number; to: number; color: string; label: string }

// The spot's wind along the clock: one piece a column of the table, centred on its moment and
// meeting its neighbours half way, coloured by the wind ramp's step (null: left out).
export function windRibbon(
  columns: { ms: number; span_h: number }[],
  wind: (number | null)[], gust: (number | null)[],
  color: (v: number) => string | null,
  label: (wind: number, gust: number | null) => string,
): RibbonPiece[] {
  const out: RibbonPiece[] = []
  const H = 3_600_000
  columns.forEach((c, i) => {
    const v = wind[i]
    if (v === null || v === undefined || !Number.isFinite(v)) return
    const fill = color(v)
    if (!fill) return
    const prev = columns[i - 1]
    const next = columns[i + 1]
    const from = prev ? (prev.ms + c.ms) / 2 : c.ms - (c.span_h * H) / 2
    const to = next ? (c.ms + next.ms) / 2 : c.ms + (c.span_h * H) / 2
    out.push({ from, to, color: fill, label: label(v, gust[i] ?? null) })
  })
  return out
}
