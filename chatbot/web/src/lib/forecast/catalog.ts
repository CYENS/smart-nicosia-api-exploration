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
  short: string // what the model select says: "ECMWF 9 km"
  group: ModelGroup
  run: number | null // the run's reference time
  runKey: string // what the strips' URLs carry as run=
  fetched: number | null
  times: number[] // its valid times, ascending
  stale: boolean
  status: string | null // "ready", "fetching", "error", "stale"
  message: string | null
  heights: string | null // the model's own ground height (for the temperature's correction)
  credit: string | null
  note: string | null // the server's line on the run: "ECMWF 9 km, run of 06:00 UTC, 5 hours old"
  source: string | null // its entry in the data sources (chatbot/sources.py)
  domain: string | null // the lattice its strips are drawn on, when not the variable's (a finer one for a sharper model)
  fieldNotes: Record<string, string> // what a variable is in this model when the legend's usual words don't hold
}

export type Catalog = {
  domains: Record<string, Domain>
  variables: Variable[]
  models: ModelRun[]
  terrain: string | null // static ground height of the island, for the temperature's correction
  terrainScale: number // metres per byte
  land: string | null // static land mask, for the sea only layers
  fine: [number, number] | null // the static textures' lattice (nx, ny), over the domain's box
  status: string | null // "fetching" while the server fills its cache for the first time
  message: string | null
  credit: string | null
  defaultModel: string | null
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
// A dataset's kind as the server says it: atmosphere, waves, sea or air.
const kindGroup = (k: any): ModelGroup | null => (k === "atmosphere" ? "weather" : k === "waves" || k === "sea" || k === "marine" ? "marine" : k === "air" ? "air" : null)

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
      // The server's own word for a variable's family ("wind", "waves") isn't a model group,
      // but the sea's and the air's are worth keeping.
      group: groupOf(v.group) ?? (v.group === "waves" || v.group === "sea" ? "marine" : null),
    }
  })

  const runsRaw = raw?.runs ?? raw?.models ?? {}
  const runEntries: [string, any][] = Array.isArray(runsRaw) ? runsRaw.map((r: any) => [String(r.id ?? r.model), r]) : Object.entries(runsRaw)
  const grounds = raw?.static?.model_ground?.urls ?? {}
  const models: ModelRun[] = runEntries.map(([id, entry]) => {
    const known = MODEL_NAMES[id]
    // The run is the entry itself or, as the server writes it, an object under "run".
    const r = entry.run && typeof entry.run === "object" ? { ...entry, ...entry.run, status: entry.status } : entry
    const run = instant(typeof r.init === "string" || typeof r.init === "number" ? r.init : r.reference_time ?? (typeof entry.run === "object" ? null : entry.run))
    let times: number[] = []
    const days = Array.isArray(r.days) ? r.days : null
    if (days && days.some((d: any) => Array.isArray(d?.frames))) {
      times = days.flatMap((d: any) => (Array.isArray(d.frames) ? d.frames : [])).map(instant).filter((t: number | null): t is number => t !== null)
    } else if (Array.isArray(r.times ?? r.valid_times)) times = (r.times ?? r.valid_times).map(instant).filter((t: number | null): t is number => t !== null)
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
    const group = groupOf(entry.group) ?? kindGroup(entry.kind) ?? known?.group ?? served.find((v) => v.group)?.group ?? "weather"
    const status = entry.status ? String(entry.status) : null
    // "ECMWF IFS 9 km": the name, and the grid at its end.
    const label = String(entry.label ?? entry.name ?? (known ? `${known.name} ${known.grid}` : id))
    const gridMatch = /\s(\d+(?:\.\d+)?\s*km)$/.exec(label)
    const grid = gridMatch ? gridMatch[1] : typeof entry.grid === "string" && /km/.test(entry.grid) ? entry.grid
      : entry.native_res_km ? `${Math.round(entry.native_res_km)} km` : known?.grid ?? ""
    const name = gridMatch ? label.slice(0, gridMatch.index) : label
    const runId = typeof entry.run === "object" && entry.run ? entry.run.id : entry.run_key ?? entry.key
    return {
      id, name, grid, group,
      short: String(entry.short ?? (grid ? `${name} ${grid}` : name)),
      run,
      runKey: String(runId ?? (run !== null ? runKeyOf(run) : "")),
      fetched: instant(r.fetched ?? r.fetched_at),
      times,
      stale: !!entry.stale || status === "stale",
      status,
      message: entry.message ? String(entry.message) : entry.error ? String(entry.error) : null,
      heights: grounds[id] ?? entry.heights ?? null,
      credit: entry.credit ? String(entry.credit) : null,
      note: entry.note ? String(entry.note) : null,
      source: entry.source ? String(entry.source) : null,
      domain: entry.lattice ? String(entry.lattice) : null,
      fieldNotes: entry.field_notes && typeof entry.field_notes === "object"
        ? Object.fromEntries(Object.entries(entry.field_notes).map(([k, v]) => [k, String(v)])) : {},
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
  const fine = st.land?.nx && st.land?.ny ? [num(st.land.nx), num(st.land.ny)] as [number, number] : null
  const scale = /([\d.]+)\s*m\s*\*\s*byte/.exec(String(st.terrain?.encoding ?? ""))
  return {
    domains, variables, models,
    terrain: st.terrain ? String(typeof st.terrain === "string" ? st.terrain : st.terrain.url) : null,
    terrainScale: num(st.terrain?.scale ?? st.terrain_scale ?? (scale ? scale[1] : undefined), 8),
    land: st.land ? String(typeof st.land === "string" ? st.land : st.land.url) : null,
    fine,
    status: raw?.fetching === true ? "fetching" : raw?.status ? String(raw.status) : null,
    message: raw?.message ? String(raw.message) : null,
    credit: raw?.credit ? String(raw.credit) : null,
    defaultModel: raw?.default_model ? String(raw.default_model) : null,
  }
}

// The lattice a model's strips of a variable are drawn on: the model's own when the catalogue
// names one (the Department's 2.5 km WRF is kept on a 0.02 degree lattice over the same box),
// else the variable's.
export function domainFor(c: Catalog, v: Pick<Variable, "domain">, m: Pick<ModelRun, "domain"> | null | undefined): Domain | null {
  return (m?.domain ? c.domains[m.domain] : undefined) ?? c.domains[v.domain] ?? Object.values(c.domains)[0] ?? null
}

export function modelById(c: Catalog | null, id: string | null | undefined) {
  return c?.models.find((m) => m.id === id) ?? null
}

// "ECMWF IFS 9 km"
export function modelLabel(m: Pick<ModelRun, "name" | "grid">) {
  return m.grid ? `${m.name} ${m.grid}` : m.name
}

// "run of 06:00 UTC on 4 Dec", or what the server says when there is no run yet.
export function runLine(m: ModelRun) {
  if (m.run === null) return m.note ?? "no run yet"
  const d = new Date(m.run)
  const day = d.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" })
  return `run of ${d.toISOString().slice(11, 16)} UTC on ${day}`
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
