/* The Weather workspace's state: whether it is open, the colour field on (one layer at a time,
   with its sub option), the model chosen for each group (weather, marine, air), the wind's unit,
   the colour blind friendly ramps, the clock's step, the catalogue and how the field is getting
   on, and the probe. The reader's choices are remembered on this device; the layer and model are
   also in the page's link (lib/forecast/index.ts). */
import { create } from "zustand"

import { modelById, readCatalog, type Catalog, type ModelRun, type Variable } from "@/lib/forecast/catalog"
import { LAYERS, layerById, optionOf, variableFor, type ForecastLayer, type LayerId, type LayerOption, type ModelGroup } from "@/lib/forecast/layers"
import { withChoice, withLinkChoices, type OverlayChoices, type OverlayRule } from "@/lib/forecast/overlay-state"
import type { SpeedUnit } from "@/lib/forecast/units"

const KEY = "twin.forecast"

export type Status = "idle" | "loading" | "ready" | "fetching" | "error"

// How the field on show is getting on: its strips coming in, ready, outside the model's hours,
// or not in the chosen model at all.
export type FieldState =
  | { status: "idle" }
  | { status: "loading"; days: number; of: number }
  | { status: "fetching"; message: string | null } // the server is filling its cache
  | { status: "ready"; days: number; of: number; quiet?: boolean } // quiet: nothing reaches the ramp's first colour
  | { status: "outside"; first: number; last: number } // the clock is beyond the model's hours
  | { status: "missing" } // the chosen model doesn't have it
  | { status: "error"; error: string }

export type Probe = {
  at: [number, number] // lon, lat
  status: "loading" | "ready" | "error"
  value: number | null // in the base unit
  exact: boolean // from the server's numbers (true) or read off the map's grid
  wind: { speed: number; from: number | null } | null
  station: { name: string; km: number; ageMin: number | null; reading: string | null } | null
  error: string | null
  moment: number
  focus: boolean // opened from the keyboard: the card takes it
}

type Remembered = {
  layer: LayerId | null
  options: Partial<Record<LayerId, string>>
  models: Partial<Record<ModelGroup, string>>
  speedUnit: SpeedUnit
  colourBlind: boolean
  stepH: 1 | 3
  overlays: OverlayChoices // the overlays switched on or off, per layer (lib/forecast/overlay-state.ts)
}

type ForecastState = Remembered & {
  open: boolean // the Weather workspace is open
  catalog: Catalog | null
  catalogStatus: Status
  catalogError: string | null
  catalogAt: number // when it was read
  field: FieldState
  drawing: "webgl2" | "simple" | null // how this browser draws the field
  probe: Probe | null
}

function readRemembered(): Remembered {
  const fallback: Remembered = { layer: "wind", options: {}, models: {}, speedUnit: "ms", colourBlind: false, stepH: 1, overlays: {} }
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Remembered> | null
    if (!o) return fallback
    return {
      layer: o.layer === null ? null : layerById(o.layer)?.id ?? fallback.layer,
      options: typeof o.options === "object" && o.options ? o.options : {},
      models: typeof o.models === "object" && o.models ? o.models : {},
      speedUnit: (["ms", "kn", "bft", "kmh"] as const).includes(o.speedUnit as SpeedUnit) ? (o.speedUnit as SpeedUnit) : "ms",
      colourBlind: !!o.colourBlind,
      stepH: o.stepH === 3 ? 3 : 1,
      overlays: typeof o.overlays === "object" && o.overlays ? o.overlays : {},
    }
  } catch {
    return fallback
  }
}

export const useForecast = create<ForecastState>(() => ({
  ...readRemembered(),
  open: false, catalog: null, catalogStatus: "idle", catalogError: null, catalogAt: 0,
  field: { status: "idle" }, drawing: null, probe: null,
}))
const set = useForecast.setState
const get = useForecast.getState

function remember() {
  const s = get()
  const r: Remembered = { layer: s.layer, options: s.options, models: s.models, speedUnit: s.speedUnit, colourBlind: s.colourBlind, stepH: s.stepH, overlays: s.overlays }
  try { localStorage.setItem(KEY, JSON.stringify(r)) } catch { /* private mode */ }
}

// -- choices --------------------------------------------------------------------------------------

export function setLayer(layer: LayerId | null, option?: string) {
  set((s) => ({
    layer,
    options: layer && option ? { ...s.options, [layer]: option } : s.options,
    probe: s.probe && layer ? s.probe : null,
  }))
  remember()
}

export function setOption(layer: LayerId, option: string) {
  set((s) => ({ layer, options: { ...s.options, [layer]: option } }))
  remember()
}

export function setModel(group: ModelGroup, model: string) {
  set((s) => ({ models: { ...s.models, [group]: model } }))
  remember()
}

export function setSpeedUnit(speedUnit: SpeedUnit) {
  set({ speedUnit })
  remember()
}

export function setColourBlind(colourBlind: boolean) {
  set({ colourBlind })
  remember()
}

export function setStepH(stepH: 1 | 3) {
  set({ stepH })
  remember()
}

// An overlay switched on or off over a layer (kept for that layer and its sub options).
export function setOverlay(layer: LayerId, overlay: OverlayRule, on: boolean) {
  set((s) => ({ overlays: withChoice(s.overlays, overlay, layer, on) }))
  remember()
}

// A link's overlay choices for a layer.
export function setLinkOverlays(layer: LayerId, fromLink: Record<string, boolean>) {
  set((s) => ({ overlays: withLinkChoices(s.overlays, layer, fromLink) }))
  remember()
}

export function setField(field: FieldState) {
  const f = get().field
  if (JSON.stringify(f) !== JSON.stringify(field)) set({ field })
}

export function setProbe(probe: Probe | null) {
  set({ probe })
}

// -- the catalogue ---------------------------------------------------------------------------------

let catalogAbort: AbortController | null = null
let retry: number | undefined

// Read the catalogue (on entering the workspace, and every few minutes while it is open). While
// the server is filling its cache for the first time it says so, and the page asks again soon.
export async function loadCatalog(force = false) {
  const s = get()
  if (!force && s.catalog && Date.now() - s.catalogAt < 4 * 60e3) return
  catalogAbort?.abort()
  const ac = (catalogAbort = new AbortController())
  window.clearTimeout(retry)
  if (!s.catalog) set({ catalogStatus: "loading", catalogError: null })
  try {
    const res = await fetch("/api/fields", { signal: ac.signal })
    if (res.status === 202) {
      const body = await res.json().catch(() => ({}))
      set({ catalogStatus: "fetching", catalogError: null, catalog: body?.variables ? readCatalog(body) : s.catalog })
      retry = window.setTimeout(() => void loadCatalog(true), 8000)
      return
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : res.status === 404 ? "The server has no forecast fields yet" : `The server answered ${res.status}`)
    }
    const catalog = readCatalog(await res.json())
    if (ac.signal.aborted) return
    const fetching = catalog.status === "fetching" || (!catalog.models.some((m) => m.times.length) && catalog.models.some((m) => m.status === "fetching"))
    set({ catalog, catalogStatus: fetching ? "fetching" : "ready", catalogError: null, catalogAt: Date.now() })
    if (fetching) retry = window.setTimeout(() => void loadCatalog(true), 8000)
  } catch (e) {
    if (ac.signal.aborted) return
    set({ catalogStatus: "error", catalogError: (e as Error).message === "Failed to fetch" ? "The twin's server can't be reached" : (e as Error).message })
  }
}

// -- what is on show -------------------------------------------------------------------------------

export type Shown = {
  layer: ForecastLayer
  option: LayerOption
  variable: Variable | null // null: no model has it (yet)
  model: ModelRun | null // the model it is drawn from (null: the chosen one lacks it)
  chosen: ModelRun | null // the model chosen for the layer's group
  offer: ModelRun | null // the nearest model that has it, when the chosen one lacks it
  models: ModelRun[] // the models of the layer's group, for the select
}

// The layer on show, its option, its variable and model: everything the field, the legend and
// the panel need, from the state.
export function shown(s = get()): Shown | null {
  const layer = layerById(s.layer)
  if (!layer) return null
  const option = optionOf(layer, s.options[layer.id])
  const c = s.catalog
  const variable = c ? variableFor(option, c.variables) : null
  const models = c ? c.models.filter((m) => m.group === layer.group || (variable?.models.includes(m.id) ?? false)) : []
  const groupModels = c ? c.models.filter((m) => m.group === layer.group) : []
  // The reader's choice for the group; with none, the server's preferred model for this
  // variable (its list is in order), so picking Dust shows CAMS global without a question.
  const chosenId = s.models[layer.group]
  const preferred = variable ? variable.models.map((id) => modelById(c, id)).find((m) => !!m && m.times.length > 0) ?? null : null
  const chosen = modelById(c, chosenId) ?? preferred ?? modelById(c, c?.defaultModel) ?? groupModels.find((m) => m.times.length) ?? groupModels[0] ?? null
  const has = (m: ModelRun | null) => !!m && !!variable && variable.models.includes(m.id) && m.times.length > 0
  const model = has(chosen) ? chosen : null
  let offer: ModelRun | null = null
  if (!model && variable && c) {
    const km = (m: ModelRun) => Number(/([\d.]+)/.exec(m.grid)?.[1] ?? 99)
    const target = chosen ? km(chosen) : 9
    offer = c.models.filter(has).sort((a, b) => Math.abs(km(a) - target) - Math.abs(km(b) - target))[0] ?? null
  }
  return { layer, option, variable, model, chosen, offer, models: models.length ? models : groupModels }
}

export function useShown() {
  // Recomputed from the parts it reads, so components re-render when any of them changes.
  useForecast((s) => s.layer)
  useForecast((s) => s.options)
  useForecast((s) => s.models)
  useForecast((s) => s.catalog)
  return shown()
}

export { LAYERS }
