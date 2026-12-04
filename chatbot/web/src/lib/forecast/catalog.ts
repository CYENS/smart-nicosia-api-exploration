/* What the server's forecast fields catalogue says (GET /api/fields), read into the shape the
   page uses: the domains (a box and its lattice), the variables (how a byte becomes a value,
   which channel holds what, whether it is for the sea only, which models have it) and, per model,
   its run, when it was fetched, its valid times and whether it is stale. The contract is in
   docs/weather-forecast-maps.md ("Models and data") and docs/weather-research/rendering-and-fit.md
   (2.1); this reader is forgiving about the shape (a list or a map, ISO times or epoch), so a
   small change on the server does not blank the map. Pure, for Node's tests. */
import { MODEL_NAMES, type ModelGroup } from "./layers.ts"
import { timesFromSteps } from "./time.ts"

/* eslint-disable @typescript-eslint/no-explicit-any */

export type Domain = {
  id: string
  bbox: [number, number, number, number] // west, south, east, north of the cell centres
  nx: number
  ny: number
  step: number // degrees
  northFirst: boolean // the strip's first row is the north edge (as images are)
}

export type Variable = {
  id: string
  label: string
  unit: string
  kind: "scalar" | "vector" | "scalar+direction"
  offset: number // value = offset + scale * byte
  scale: number
  mask: "sea" | "land" | null
  downscale: string | null // "lapse_rate" for temperature
  models: string[]
  domain: string
  group: ModelGroup | null
}

export type ModelRun = {
  id: string
  name: string // "ECMWF IFS"
  grid: string // "9 km"
  group: ModelGroup
  run: number | null // the run's reference time
  runKey: string // what the strips' URLs carry as run=
  fetched: number | null
  times: number[] // its valid times, ascending
  stale: boolean
  status: string | null // "ready", "fetching", "error", "stale"
  message: string | null
  heights: string | null // the model's own ground height (for the temperature's correction)
}

export type Catalog = {
  domains: Record<string, Domain>
  variables: Variable[]
  models: ModelRun[]
  terrain: string | null // static ground height of the island, for the temperature's correction
  terrainScale: number // metres per byte
  land: string | null // static land mask, for the sea only layers
  status: string | null // "fetching" while the server fills its cache for the first time
  message: string | null
}

const num = (v: any, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d)

// An instant from ISO ("2026-12-04T00:00Z", with or without seconds or a zone), epoch seconds or
// epoch ms; null when there is none.
export function instant(v: any): number | null {
  if (v === null || v === undefined || v === "") return null
  if (typeof v === "number") return v < 1e11 ? v * 1000 : v
  const s = String(v)
  if (/^\d{10}$/.test(s)) { // 2026120400: the run as the URLs write it
    return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10))
  }
  const zoned = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z` // the catalogue speaks UTC
  const t = Date.parse(zoned)
  return Number.isFinite(t) ? t : null
}

// The run as the strips' URLs write it: 2026120400.
export function runKeyOf(t: number) {
  const d = new Date(t)
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}${String(d.getUTCHours()).padStart(2, "0")}`
}

function readDomain(id: string, d: any): Domain {
  const bbox = Array.isArray(d.bbox) && d.bbox.length === 4 ? d.bbox.map(Number) as Domain["bbox"] : [31.8, 34.0, 35.0, 36.0] as Domain["bbox"]
  const step = num(d.step_deg ?? d.step, 0.05)
  return {
    id, bbox, step,
    nx: num(d.nx, Math.round((bbox[2] - bbox[0]) / step) + 1),
    ny: num(d.ny, Math.round((bbox[3] - bbox[1]) / step) + 1),
    northFirst: !/^(south|bottom)/i.test(String(d.rows ?? d.row_order ?? d.origin ?? "north")),
  }
}

function readKind(v: any): Variable["kind"] {
  const k = String(v.kind ?? v.type ?? "scalar")
  if (k.startsWith("vector") || k === "uv") return "vector"
  if (k.includes("direction")) return "scalar+direction"
  return "scalar"
}

const groupOf = (g: any): ModelGroup | null => (g === "weather" || g === "marine" || g === "air" ? g : null)

export function readCatalog(raw: any): Catalog {
  const domainsRaw = raw?.domains ?? {}
  const domains: Record<string, Domain> = {}
  if (Array.isArray(domainsRaw)) for (const d of domainsRaw) domains[String(d.id)] = readDomain(String(d.id), d)
  else for (const [id, d] of Object.entries(domainsRaw)) domains[id] = readDomain(id, d)
  const firstDomain = Object.keys(domains)[0] ?? "cyprus"
  if (!domains[firstDomain]) domains[firstDomain] = readDomain(firstDomain, {})

  const varsRaw = raw?.variables ?? []
  const varList: any[] = Array.isArray(varsRaw) ? varsRaw : Object.entries(varsRaw).map(([id, v]) => ({ id, ...(v as object) }))
  const variables: Variable[] = varList.map((v) => {
    const un = v.unscale ?? v.encoding ?? {}
    return {
      id: String(v.id),
      label: String(v.label ?? v.id),
      unit: String(v.unit ?? ""),
      kind: readKind(v),
      offset: num(un.offset ?? v.offset, 0),
      scale: num(un.scale ?? v.scale, 1),
      mask: v.mask === "sea" || v.mask === "land" ? v.mask : null,
      downscale: v.downscale ? String(v.downscale) : null,
      models: Array.isArray(v.models) ? v.models.map(String) : [],
      domain: String(v.domain ?? firstDomain),
      group: groupOf(v.group),
    }
  })

  const runsRaw = raw?.runs ?? raw?.models ?? {}
  const runEntries: [string, any][] = Array.isArray(runsRaw) ? runsRaw.map((r: any) => [String(r.id ?? r.model), r]) : Object.entries(runsRaw)
  const models: ModelRun[] = runEntries.map(([id, r]) => {
    const known = MODEL_NAMES[id]
    const run = instant(r.run ?? r.reference_time ?? r.init)
    let times: number[] = []
    if (Array.isArray(r.times ?? r.valid_times)) times = (r.times ?? r.valid_times).map(instant).filter((t: number | null): t is number => t !== null)
    else {
      const last = instant(r.last ?? r.to)
      const steps = (Array.isArray(r.steps) ? r.steps : []).map((s: any) => ({ from: instant(s.from) ?? 0, everyH: num(s.every_h ?? s.hours, 1) })).filter((s: { from: number }) => s.from > 0)
      const first = instant(r.first ?? r.from)
      if (!steps.length && first !== null) steps.push({ from: first, everyH: 1 })
      if (last !== null) times = timesFromSteps(steps, last)
    }
    times.sort((a, b) => a - b)
    // Which group a model is in: its own word, a known name, or the variables it serves.
    const served = variables.filter((v) => v.models.includes(id))
    const group = groupOf(r.group) ?? known?.group ?? served.find((v) => v.group)?.group ?? "weather"
    const status = r.status ? String(r.status) : null
    return {
      id,
      name: String(r.name ?? r.label ?? known?.name ?? id),
      grid: String(r.grid ?? (r.grid_km ? `${r.grid_km} km` : known?.grid ?? "")),
      group,
      run,
      runKey: String(r.run_key ?? r.key ?? (run !== null ? runKeyOf(run) : "")),
      fetched: instant(r.fetched ?? r.fetched_at),
      times,
      stale: !!r.stale || status === "stale",
      status,
      message: r.message ? String(r.message) : r.error ? String(r.error) : null,
      heights: r.heights ?? r.elevation ?? null,
    }
  })
  // A variable that names no models is served by every model in its group (the weather's, or
  // the sea's for a sea only variable).
  for (const v of variables) {
    const g = v.group ?? (v.mask === "sea" ? "marine" : "weather")
    if (!v.models.length) v.models = models.filter((m) => m.group === g).map((m) => m.id)
    if (!v.group) v.group = models.find((m) => v.models.includes(m.id))?.group ?? null
  }

  const st = raw?.static ?? {}
  return {
    domains, variables, models,
    terrain: st.terrain ? String(typeof st.terrain === "string" ? st.terrain : st.terrain.url) : null,
    terrainScale: num(st.terrain?.scale ?? st.terrain_scale, 8),
    land: st.land ? String(typeof st.land === "string" ? st.land : st.land.url) : null,
    status: raw?.status ? String(raw.status) : null,
    message: raw?.message ? String(raw.message) : null,
  }
}

export function modelById(c: Catalog | null, id: string | null | undefined) {
  return c?.models.find((m) => m.id === id) ?? null
}

// "ECMWF IFS 9 km"
export function modelLabel(m: Pick<ModelRun, "name" | "grid">) {
  return m.grid ? `${m.name} ${m.grid}` : m.name
}

// The strip of one variable, model run and UTC day.
export function stripUrl(domain: string, variable: string, day: string, model: ModelRun) {
  const q = new URLSearchParams({ model: model.id })
  if (model.runKey) q.set("run", model.runKey)
  return `/api/fields/${encodeURIComponent(domain)}/${encodeURIComponent(variable)}/${day}.png?${q}`
}

// The models that have a variable, nearest first to the one asked for (by grid size, then the
// catalogue's order): what a layer the chosen model lacks offers instead.
export function modelsWith(c: Catalog, variable: Variable, near?: ModelRun | null) {
  const have = c.models.filter((m) => variable.models.includes(m.id) && m.times.length)
  if (!near) return have
  const km = (m: ModelRun) => Number(/([\d.]+)/.exec(m.grid)?.[1] ?? 99)
  const target = km(near)
  return [...have].sort((a, b) => Math.abs(km(a) - target) - Math.abs(km(b) - target) || c.models.indexOf(a) - c.models.indexOf(b))
}
