/* The satellite's state on the page: the catalogue (/api/satellite: each layer's first and newest
   frame and step, whether the service answers), what the clock's moment asks for (a frame, the
   future, before the first frame), the frame the map shows now and how getting the wanted one is
   going, the pictures being fetched before a play, and the lightning of the moment. */
import { create } from "zustand"

import { readSatCatalog, type LightningInfo, type SatCatalog } from "@/lib/forecast/satellite/rules"

export type Want =
  | { kind: "idle" }
  | { kind: "frame"; layer: "visible" | "infrared"; t: number; live: boolean }
  | { kind: "future" }
  | { kind: "before"; first: number }

// A reading at a point (a click on the map while the satellite is on show).
export type SatProbe = {
  at: [number, number]
  moment: number
  focus: boolean
  status: "loading" | "ready" | "error"
  cloud: number | null // the infrared's cloud there, 0 clear to 1 thick and cold
  cloudAt: number | null // the infrared picture it was read from
  lightning: { km: number; t: number; strength: string } | null // the nearest flashes
  lightningTo: number | null // the end of the 30 minutes looked at
  error: string | null
}

export type SatState = {
  catalog: SatCatalog | null
  catalogStatus: "idle" | "loading" | "ready" | "error"
  catalogError: string | null
  catalogAt: number
  want: Want // what the clock's moment asks for
  shown: { layer: "visible" | "infrared"; t: number } | null // the frame on the map now
  loading: boolean // the wanted frame is on its way
  error: string | null // the wanted frame didn't come, and why (the shown one stays)
  prefetch: { done: number; of: number; failed: number } | null // pictures fetched before a play
  lightning: { state: "idle" | "loading" | "ready" | "error" | "future" | "before"; info: LightningInfo | null; error: string | null }
  probe: SatProbe | null
}

export const useSatellite = create<SatState>(() => ({
  catalog: null, catalogStatus: "idle", catalogError: null, catalogAt: 0,
  want: { kind: "idle" }, shown: null, loading: false, error: null, prefetch: null,
  lightning: { state: "idle", info: null, error: null }, probe: null,
}))

const set = useSatellite.setState
const get = useSatellite.getState

let inflight: Promise<void> | null = null

// The catalogue, read again when two minutes old (a new picture comes every ten).
export function loadSatCatalog(force = false): Promise<void> {
  const s = get()
  if (!force && s.catalog && Date.now() - s.catalogAt < 120e3) return Promise.resolve()
  if (inflight) return inflight
  if (!s.catalog) set({ catalogStatus: "loading", catalogError: null })
  inflight = (async () => {
    try {
      const res = await fetch("/api/satellite")
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `The twin's server answered ${res.status}`)
      set({ catalog: readSatCatalog(body), catalogStatus: "ready", catalogError: null, catalogAt: Date.now() })
    } catch (e) {
      const msg = (e as Error).message
      set({ catalogStatus: get().catalog ? "ready" : "error", catalogError: msg === "Failed to fetch" ? "The twin's server can't be reached" : msg })
    } finally {
      inflight = null
    }
  })()
  return inflight
}

// An error body from the server, in a sentence.
export async function errorOf(res: Response) {
  const body = await res.json().catch(() => ({}))
  const msg = typeof body.error === "string" ? body.error : `the twin's server answered ${res.status}`
  return msg.charAt(0).toUpperCase() + msg.slice(1)
}
