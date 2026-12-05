/* Reading the spot forecast from the server, with a short cache so switching back to a model or a
   step is instant (the server holds each cell an hour; nothing here asks Open-Meteo itself). A
   read is shared by everyone who asks for it, so it isn't cancelled when the one who asked first
   goes away (the inspector redraws its sections when the record arrives); a caller that has gone
   only stops listening (`signal`). */
import type { Place, SpotForecast, Verify } from "@/lib/forecast/spot/types"

const TTL_MS = 5 * 60e3
const cache = new Map<string, { at: number; value: Promise<unknown> }>()

export class SpotError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const hit = cache.get(url)
  const shared = hit && Date.now() - hit.at < TTL_MS ? (hit.value as Promise<T>) : read<T>(url)
  if (!signal) return shared
  return new Promise<T>((resolve, reject) => {
    const gone = () => reject(new DOMException("No longer needed", "AbortError"))
    if (signal.aborted) return gone()
    signal.addEventListener("abort", gone, { once: true })
    shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", gone))
  })
}

function read<T>(url: string): Promise<T> {
  const value = (async () => {
    const res = await fetch(url)
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new SpotError(typeof body?.detail === "string" ? body.detail : `The server answered ${res.status}.`, res.status)
    }
    return (await res.json()) as T
  })()
  cache.set(url, { at: Date.now(), value })
  value.catch(() => cache.delete(url))
  return value
}

// `sport`: true asks for the kite and sea breeze rows at any coastal spot (a tagged beach has
// them anyway); otherwise the server's default.
export function spotUrl(id: string, model: string, step: 1 | 3, sport = false) {
  return `/api/forecast/spot?${new URLSearchParams({ id, model, step: String(step), ...(sport ? { sport: "1" } : {}) })}`
}

export function fetchSpot(id: string, model: string, step: 1 | 3, signal?: AbortSignal, sport = false) {
  return getJson<SpotForecast>(spotUrl(id, model, step, sport), signal)
}

export function fetchVerify(station: string, model: string, signal?: AbortSignal) {
  return getJson<Verify>(`/api/forecast/verify?${new URLSearchParams({ station, model })}`, signal)
}

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<Place[]> {
  if (q.trim().length < 2) return []
  const body = await getJson<{ places: Place[] }>(`/api/forecast/places?${new URLSearchParams({ q: q.trim() })}`, signal)
  return body.places
}

export function forgetSpot(id: string) {
  for (const k of cache.keys()) if (k.includes(encodeURIComponent(id))) cache.delete(k)
}

// A spot's id, as the server writes it: latitude then longitude, five decimals.
export function forecastId(lat: number, lon: number) {
  return `fc-${lat.toFixed(5)}-${lon.toFixed(5)}`
}

export function forecastWhere(id: string): [number, number] | null {
  const m = /^fc-(-?\d{1,2}\.\d{1,6})-(-?\d{1,3}\.\d{1,6})$/i.exec(id.trim())
  return m ? [Number(m[2]), Number(m[1])] : null
}

// The box a spot may stand in: the island and its sea.
export function inBox(lat: number, lon: number) {
  return lat >= 33.8 && lat <= 36.3 && lon >= 31.5 && lon <= 35.2
}
