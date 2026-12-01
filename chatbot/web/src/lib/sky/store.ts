/* State and API fetches for Living Sky (live flights over Cyprus from Flightradar24, adsb.lol
   when it fails, 24 h replay; CelesTrak ISS
   visible passes) and CyNAP ITS infrastructure (PWD CCTV and urban loop detectors + Swarco probe). */
import { create } from "zustand"

export type AircraftItem = {
  id: string
  hex: string
  callsign: string
  flight?: string | null
  registration?: string | null
  type?: string | null
  lat: number
  lon: number
  altitude_ft?: number | null
  altitude_m?: number | null
  on_ground: boolean
  ground_speed_kt?: number | null
  speed_kmh?: number | null
  track_deg?: number | null
  heading?: number | null
  vertical_rate_fpm?: number | null
  squawk?: string | null
  category?: string | null
  distance_nm?: number | null
  distance_km?: number | null
  seen_s?: number | null
  reported: number
  flight_number?: string | null
  origin?: string | null
  destination?: string | null
  airline?: string | null
  fr24_id?: string | null
  feed?: Feed | null
  family?: string | null
  /** Outside the island's box: a flight to or from Larnaca or Paphos, further away. */
  far?: boolean
  /** The last few minutes: [lon, lat, altitude_ft, epoch s]. */
  trail?: [number, number, number | null, number?][]
}

export type Feed = "flightradar24" | "adsb_lol"

export type AirportFilter = { codes: string[]; direction: "to" | "from" | "both" }

export function matchesAirports(a: AircraftItem, f: AirportFilter) {
  const to = !!a.destination && f.codes.includes(a.destination)
  const from = !!a.origin && f.codes.includes(a.origin)
  return f.direction === "to" ? to : f.direction === "from" ? from : to || from
}

export function describeFilter(f: AirportFilter) {
  const codes = f.codes.join(" and ")
  return f.direction === "to" ? `to ${codes}` : f.direction === "from" ? `from ${codes}` : `to and from ${codes}`
}

export type AircraftBody = {
  status: "live" | "recorded" | "stale" | "unavailable"
  error: string | null
  note?: string | null
  known: boolean
  recorded: boolean
  count: number
  fetched_at: number
  as_of?: string
  coverage_note?: string
  feed?: Feed | null
  feed_label?: string | null
  fallback_reason?: string | null
  far?: number
  airports?: string[]
  aircraft: AircraftItem[]
}

export type ISSPass = {
  start: string
  peak: string
  end: string
  start_ms: number
  peak_ms: number
  end_ms: number
  duration_s: number
  duration_min: number
  max_elevation_deg: number
  start_azimuth_deg: number
  start_dir: string
  peak_azimuth_deg: number
  peak_dir: string
  end_azimuth_deg: number
  end_dir: string
}

export type ISSPosition = {
  at: string
  lat: number
  lon: number
  altitude_km: number
  speed_kms: number
  azimuth_deg: number
  direction: string
  elevation_deg: number
  range_km: number
  above_horizon: boolean
  sunlit: boolean
  visible_now: boolean
}

export type ISSBody = {
  status: "live" | "stale" | "unavailable"
  error: string | null
  tle_epoch: string | null
  position: ISSPosition | null
  next_pass: ISSPass | null
  upcoming: ISSPass[]
  recent: ISSPass[]
}

export type ITSCounts = {
  cctv: number
  detectors: number
  vehicle_detectors: number
  cycle_detectors: number
}

export type SwarcoStatus = {
  has_values: boolean
  site_refs: number
  measured_count: number
  publication_time: string | null
  error: string | null
}

export type ITSBody = {
  type: "FeatureCollection"
  features: GeoJSON.Feature[]
  meta: {
    title: string
    count: number
    counts: ITSCounts
    stale: boolean
    swarco: SwarcoStatus
    legend: Record<string, string>
    sources: string[]
  }
}

export type SkyLayersState = {
  aircraft: {
    on: boolean
    status: "idle" | "loading" | "live" | "recorded" | "stale" | "unavailable"
    error: string | null
    known: boolean
    count: number
    airborne: number
    onGround: number
    coverageNote: string | null
    fetchedAt: number | null
    past: boolean
    feed: Feed | null
    feedLabel: string | null
    fallbackReason: string | null
    /** Only the flights to, from, or to and from these airports (IATA), or every flight. */
    airportFilter: AirportFilter | null
    /** How many of the flights are outside the island's box. */
    far: number
    /** The airports whose every flight is read wherever it is (LCA, PFO). */
    airports: string[]
  }
  its: {
    on: boolean
    status: "idle" | "loading" | "live" | "stale" | "unavailable"
    error: string | null
    counts: ITSCounts | null
    swarco: SwarcoStatus | null
  }
  iss: {
    status: "idle" | "loading" | "live" | "stale" | "unavailable"
    error: string | null
    tleEpoch: string | null
    position: ISSPosition | null
    nextPass: ISSPass | null
    upcoming: ISSPass[]
    recent: ISSPass[]
  }
}

export const useSkyLayers = create<SkyLayersState>(() => ({
  aircraft: {
    on: false,
    status: "idle",
    error: null,
    known: false,
    count: 0,
    airborne: 0,
    onGround: 0,
    coverageNote: null,
    fetchedAt: null,
    past: false,
    feed: null,
    feedLabel: null,
    fallbackReason: null,
    airportFilter: null,
    far: 0,
    airports: [],
  },
  its: {
    on: false,
    status: "idle",
    error: null,
    counts: null,
    swarco: null,
  },
  iss: {
    status: "idle",
    error: null,
    tleEpoch: null,
    position: null,
    nextPass: null,
    upcoming: [],
    recent: [],
  },
}))

export function setAircraftState(patch: Partial<SkyLayersState["aircraft"]>) {
  useSkyLayers.setState((s) => ({ aircraft: { ...s.aircraft, ...patch } }))
}

export function setItsState(patch: Partial<SkyLayersState["its"]>) {
  useSkyLayers.setState((s) => ({ its: { ...s.its, ...patch } }))
}

export function setIssState(patch: Partial<SkyLayersState["iss"]>) {
  useSkyLayers.setState((s) => ({ iss: { ...s.iss, ...patch } }))
}

export async function fetchAircraft(at: string | null, signal?: AbortSignal, follow?: string | null): Promise<AircraftBody> {
  const qs = at ? `?at=${encodeURIComponent(at)}` : follow ? `?follow=${encodeURIComponent(follow)}` : ""
  const r = await fetch(`/api/sky/aircraft${qs}`, { signal })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return (await r.json()) as AircraftBody
}

export async function fetchISS(at: string | null, signal?: AbortSignal): Promise<ISSBody> {
  const qs = at ? `?at=${encodeURIComponent(at)}` : ""
  const r = await fetch(`/api/sky/iss${qs}`, { signal })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return (await r.json()) as ISSBody
}

export async function fetchITS(signal?: AbortSignal): Promise<ITSBody> {
  const r = await fetch("/api/sky/its", { signal })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return (await r.json()) as ITSBody
}

/** The latest live (or replayed) state of every plane by id, for the open flight card. */
export const useLiveAircraft = create<{ byId: Record<string, AircraftItem> }>(() => ({ byId: {} }))

export function setLiveAircraft(items: AircraftItem[]) {
  const byId: Record<string, AircraftItem> = {}
  for (const a of items) byId[a.id.toLowerCase()] = a
  useLiveAircraft.setState({ byId })
}

/** The island's airports a flight can be shown heading to, from the Ctrl K commands. */
export const CYPRUS_AIRPORTS: { iata: string; name: string; words: string }[] = [
  { iata: "LCA", name: "Larnaca", words: "larnaca larnaka lca lclk" },
  { iata: "PFO", name: "Paphos", words: "paphos pafos pfo lcph" },
  { iata: "ECN", name: "Ercan", words: "ercan tymbou ecn lcen" },
]

/** A flight number or callsign as typed (wzz 5668, W6 4666), or null if it is not one. */
export function flightCode(text: string): string | null {
  const code = text.replace(/[\s-]/g, "").toUpperCase()
  return /^[A-Z0-9]{2,3}[0-9]{1,4}[A-Z]{0,2}$/.test(code) && /[A-Z]/.test(code) ? code : null
}

export type FindBody = { code: string; status: "found" | "none" | "off" | "unavailable"; aircraft: AircraftItem[]; note?: string | null }

export async function findFlight(code: string, signal?: AbortSignal): Promise<FindBody> {
  const r = await fetch(`/api/sky/find?q=${encodeURIComponent(code)}`, { signal })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return (await r.json()) as FindBody
}
