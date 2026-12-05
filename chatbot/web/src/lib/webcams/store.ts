/* Webcams around Cyprus on the page: whether their layer is on (remembered on this device, off by
   default so the first screen stays calm), the island's list as /api/webcams gives it, one
   camera's record kept fresh while it is on show, and the snow line from the sibling feature
   (/api/snow/at, hidden quietly while it isn't there). The server never stores a picture: the
   links it hands over run out after ten minutes, so everything that shows one reads it again
   before then (lib/webcams/logic.ts nextRefreshMs). */
import { useEffect, useState } from "react"
import { create } from "zustand"

import { askSnow, nextRefreshMs, type SnowAt, type Summary, type Webcam } from "@/lib/webcams/logic"

export type { Webcam, Summary, SnowAt } from "@/lib/webcams/logic"

const KEY = "twin.webcams.on"

function readOn() {
  try { return localStorage.getItem(KEY) === "1" } catch { return false }
}

type ListState = {
  on: boolean
  status: "idle" | "loading" | "ready" | "error"
  error: string | null
  cams: Webcam[]
  summary: Summary | null
  credit: string | null
  provider: Summary["provider"] | null
  readAt: number | null
}

export const useWebcams = create<ListState>(() => ({
  on: readOn(), status: "idle", error: null, cams: [], summary: null, credit: null, provider: null, readAt: null,
}))

export function rememberOn(on: boolean) {
  useWebcams.setState({ on })
  try { localStorage.setItem(KEY, on ? "1" : "0") } catch { /* private mode: on for this visit */ }
}

async function json<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body.detail === "string" ? body.detail : `the server answered ${res.status}`)
  }
  return res.json() as Promise<T>
}

type ListBody = { webcams: Webcam[]; credit: string; summary: Summary; provider: Summary["provider"] }

let listCtrl: AbortController | null = null
let listing: Promise<void> | null = null

// The island's list; read again when asked to (`force`) or when its pictures are due.
export function loadWebcams(force = false): Promise<void> {
  const st = useWebcams.getState()
  const due = st.readAt === null || Date.now() - st.readAt >= nextRefreshMs(st.cams, st.readAt)
  if (!force && !due && st.status === "ready") return Promise.resolve()
  if (listing && !force) return listing
  listCtrl?.abort()
  const ctrl = (listCtrl = new AbortController())
  if (st.status !== "ready") useWebcams.setState({ status: "loading", error: null })
  listing = json<ListBody>("/api/webcams", ctrl.signal)
    .then((body) => {
      useWebcams.setState({
        status: "ready", error: null, cams: body.webcams, summary: body.summary, credit: body.credit,
        provider: body.provider, readAt: Date.now(),
      })
      for (const c of body.webcams) known.set(c.id, { cam: c, at: Date.now() })
    })
    .catch((e: Error) => {
      if (e.name !== "AbortError") useWebcams.setState({ status: "error", error: e.message })
    })
    .finally(() => { if (listCtrl === ctrl) listing = null })
  return listing
}

// -- the list, kept fresh while anything shows it ---------------------------------------------------
// The gallery and the cards under answers share one list: while any is on screen it is read again
// before its pictures' links run out (one request for them all), and at once after a picture
// fails to load.

let watchers = 0
let watchTimer: number | undefined
let failedAt = 0

function watchTick() {
  window.clearTimeout(watchTimer)
  if (watchers <= 0) return
  if (!document.hidden) void loadWebcams()
  watchTimer = window.setTimeout(watchTick, 30_000)
}

export function watchList(): () => void {
  watchers += 1
  if (watchers === 1) watchTick()
  else void loadWebcams()
  return () => { watchers -= 1; if (watchers <= 0) window.clearTimeout(watchTimer) }
}

export function pictureFailed() {
  if (Date.now() - failedAt < 20_000) return
  failedAt = Date.now()
  void loadWebcams(true)
}

export function useListedWebcams(ids: string[] | null, seeds: Webcam[] = []): Webcam[] {
  useEffect(() => watchList(), [])
  const cams = useWebcams((s) => s.cams)
  if (!ids) return cams
  const by = new Map(cams.map((c) => [c.id, c]))
  const seedBy = new Map(seeds.map((c) => [c.id, c]))
  return ids.map((id) => by.get(id) ?? seedBy.get(id)).filter((c): c is Webcam => !!c)
}

// -- one camera, kept fresh while it is on show ---------------------------------------------------

const known = new Map<string, { cam: Webcam; at: number }>()

export function knownWebcam(id: string): Webcam | null {
  return known.get(id)?.cam ?? useWebcams.getState().cams.find((c) => c.id === id) ?? null
}

export async function fetchWebcam(id: string, signal?: AbortSignal): Promise<Webcam> {
  const body = await json<{ webcam: Webcam }>(`/api/webcams/${encodeURIComponent(id)}`, signal)
  known.set(id, { cam: body.webcam, at: Date.now() })
  return body.webcam
}

export type CamState = { cam: Webcam | null; status: "loading" | "ready" | "error"; error: string | null; reload: () => void }

// A camera's record, read when it is shown, again before its picture's link runs out, every few
// minutes while it stays on show, and at once when a picture fails to load (`reload`).
export function useWebcam(id: string | null, seed?: Webcam | null): CamState {
  const [state, setState] = useState<{ cam: Webcam | null; status: CamState["status"]; error: string | null }>(() => {
    const cam = id ? seed ?? knownWebcam(id) : null
    return { cam, status: cam ? "ready" : "loading", error: null }
  })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!id) return
    const ctrl = new AbortController()
    let timer: number | undefined
    const read = () => {
      fetchWebcam(id, ctrl.signal)
        .then((cam) => {
          setState({ cam, status: "ready", error: null })
          timer = window.setTimeout(read, nextRefreshMs([cam]))
        })
        .catch((e: Error) => {
          if (e.name === "AbortError") return
          setState((s) => ({ cam: s.cam, status: s.cam ? "ready" : "error", error: e.message }))
          timer = window.setTimeout(read, 60_000)
        })
    }
    read()
    const onVisible = () => { if (!document.hidden) { window.clearTimeout(timer); read() } }
    document.addEventListener("visibilitychange", onVisible)
    return () => { ctrl.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible) }
  }, [id, tick])
  return { ...state, reload: () => setTick((t) => t + 1) }
}

// The time now, moving every `ms`: what says how old a picture is counts on between reads.
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(t)
  }, [ms])
  return now
}

// -- the sibling feature's snow line ----------------------------------------------------------------

let snowAbsent = false // the route isn't on this server: don't ask again this visit
const snowAsking = new Map<string, ReturnType<typeof askSnow>>() // one question per point in flight
const snowCache = new Map<string, { at: number; v: SnowAt | null }>()

export async function fetchSnow(lat: number, lon: number, signal?: AbortSignal): Promise<SnowAt | null> {
  if (snowAbsent) return null
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`
  const hit = snowCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v
  let ask = snowAsking.get(key)
  if (!ask) {
    ask = askSnow((url) => fetch(url), lat, lon).finally(() => snowAsking.delete(key))
    snowAsking.set(key, ask)
  }
  const { absent, snow } = await ask
  if (signal?.aborted) return null
  if (absent) {
    snowAbsent = true
    return null
  }
  snowCache.set(key, { at: Date.now(), v: snow })
  return snow
}

export function useSnowAt(lat: number | null, lon: number | null): SnowAt | null {
  const [v, setV] = useState<SnowAt | null>(null)
  useEffect(() => {
    if (lat === null || lon === null) return
    const ctrl = new AbortController()
    fetchSnow(lat, lon, ctrl.signal).then(setV).catch(() => setV(null))
    return () => ctrl.abort()
  }, [lat, lon])
  return v
}
