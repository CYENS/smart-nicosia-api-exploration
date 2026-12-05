/* The satellite's time and words, pure, for Node's tests: which frame the clock's moment shows
   (the one at or just before it; between the newest frame and now, the newest; ahead of now,
   none: the satellite shows only what has happened), the frames to fetch ahead while the clock
   plays, the last hours to play, how old a frame is in words, how opaque the picture is at a zoom,
   and the catalogue as the server sends it (/api/satellite, times in seconds) read into ms. */

export type SatLayerId = "visible" | "infrared" | "lightning"

export type SatTimes = { first: number; newest: number; step: number } // ms

export type SatLayer = SatTimes & {
  id: SatLayerId
  label: string
  title: string
  ageMs: number | null
  newestHeld: number | null
  status: "ok" | "stale" | "down" | "unknown"
  error: string | null
}

export type SatCatalog = {
  box: { coordinates: [[number, number], [number, number], [number, number], [number, number]]; bbox: number[] }
  layers: Partial<Record<SatLayerId, SatLayer>>
  credit: string
  status: "ok" | "down"
  windowMs: number // lightning: how far back one picture of it reaches
  drawing: string // how the server draws the pictures now (part of their URLs)
  allowance: { perDay: number; usedToday: number }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function readSatCatalog(body: any): SatCatalog {
  const layers: Partial<Record<SatLayerId, SatLayer>> = {}
  for (const id of ["visible", "infrared", "lightning"] as SatLayerId[]) {
    const l = body?.layers?.[id]
    if (!l) continue
    const newest = typeof l.newest === "number" ? l.newest * 1000 : typeof l.newest_held === "number" ? l.newest_held * 1000 : null
    if (newest === null) {
      layers[id] = { id, label: l.label ?? id, title: l.title ?? "", first: 0, newest: 0, step: (l.step_s ?? 600) * 1000, ageMs: null, newestHeld: null, status: "unknown", error: l.error ?? null }
      continue
    }
    layers[id] = {
      id, label: String(l.label ?? id), title: String(l.title ?? ""),
      first: typeof l.first === "number" ? l.first * 1000 : newest,
      newest, step: (typeof l.step_s === "number" ? l.step_s : 600) * 1000,
      ageMs: typeof l.age_s === "number" ? l.age_s * 1000 : null,
      newestHeld: typeof l.newest_held === "number" ? l.newest_held * 1000 : null,
      status: ["ok", "stale", "down"].includes(l.status) ? l.status : "unknown",
      error: typeof l.error === "string" ? l.error : null,
    }
  }
  return {
    box: body.box, layers, credit: String(body.credit ?? "Contains EUMETSAT Meteosat data"),
    status: body.status === "down" ? "down" : "ok",
    windowMs: (typeof body.window_s === "number" ? body.window_s : 1800) * 1000,
    drawing: typeof body.drawing === "string" && /^[a-z0-9]{1,8}$/.test(body.drawing) ? body.drawing : "",
    allowance: { perDay: body.allowance?.per_day ?? 432, usedToday: body.allowance?.used_today ?? 0 },
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type FrameAt =
  | { kind: "frame"; t: number; live: boolean } // the frame shown (live: the newest, while the clock is live)
  | { kind: "future" } // ahead of now: nothing measured yet
  | { kind: "before"; first: number } // before the first frame the service holds

const MINUTE = 60e3

// The frame at a moment. `live` is the clock being live; `now` the clock's now.
export function frameAt(times: SatTimes, t: number, now: number, live = false): FrameAt {
  if (live) return { kind: "frame", t: times.newest, live: true }
  if (t > now + MINUTE) return { kind: "future" }
  if (t < times.first) return { kind: "before", first: times.first }
  if (t >= times.newest) return { kind: "frame", t: times.newest, live: false }
  return { kind: "frame", t: times.first + Math.floor((t - times.first) / times.step) * times.step, live: false }
}

// A step of the clock a picture at a time: from live the picture before the newest, then one
// picture each press; past the newest, live again; from ahead of now back to the newest. Null
// leaves the clock to its own step (forward from live, into the forecast).
export function stepPicture(times: SatTimes, t: number, now: number, live: boolean, dir: 1 | -1): number | "live" | null {
  if (live && dir > 0) return null
  const f = frameAt(times, t, now, live)
  if (f.kind === "future") return dir < 0 ? times.newest : null
  if (f.kind === "before") return dir > 0 ? times.first : null
  const next = f.t + dir * times.step
  if (next > times.newest) return "live"
  if (next < times.first) return null
  return next
}

// The frames after t, at most n, never past the newest: fetched ahead while the clock plays.
export function framesAfter(times: SatTimes, t: number, n: number): number[] {
  const out: number[] = []
  let x = Math.floor((t - times.first) / times.step) * times.step + times.first + times.step
  while (out.length < n && x <= times.newest) {
    if (x > t) out.push(x)
    x += times.step
  }
  return out
}

// Every frame from start to end (both ends included when they are frames).
export function framesBetween(times: SatTimes, start: number, end: number): number[] {
  const out: number[] = []
  let x = Math.ceil((Math.max(start, times.first) - times.first) / times.step) * times.step + times.first
  for (; x <= Math.min(end, times.newest); x += times.step) out.push(x)
  return out
}

// The last hours up to the newest frame, to play: starts on the half hour, where the clock's
// quarter hours and the frames' ten minutes meet, so a clock that hasn't switched to the
// satellite's grain yet still lands on a frame.
export function lastHours(times: SatTimes, hours: number) {
  const end = times.newest
  const half = 30 * MINUTE
  const start = Math.max(times.first, Math.floor((end - hours * 3600e3) / half) * half)
  return { start, end, times: framesBetween(times, start, end) }
}

// A frame's stamp in the server's URLs: 20261205T0650Z.
export function stampOf(t: number) {
  return new Date(t).toISOString().slice(0, 16).replace(/[-:]/g, "") + "Z"
}

// The drawing is in the URL: a frame is immutable, so a new way of drawing it needs a new address.
export function frameUrl(layer: "visible" | "infrared", t: number, drawing = "") {
  return `/api/satellite/${layer}/${stampOf(t)}.webp${drawing ? `?d=${drawing}` : ""}`
}

export function lightningUrl(t: number, ext: "png" | "json", drawing = "") {
  return `/api/satellite/lightning/${stampOf(t)}.${ext}${drawing ? `?d=${drawing}` : ""}`
}

// "3 minutes old", "25 minutes old", "1 h 40 min old", "2 days old".
export function ageWords(ms: number) {
  const m = Math.max(0, Math.round(ms / MINUTE))
  if (m < 1) return "just taken"
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} old`
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min old`
  return `${Math.round(m / 1440)} days old`
}

// How opaque the picture is at a zoom: whole over the island, fading out from zoom 11 to 14 where
// the twin's city takes over (as the forecast's field does); the infrared's cloud a touch lighter
// so the map under it still reads.
// `day` is the map's way from its night colours to its day colours (lib/map/light.ts), or a side.
export function pictureOpacity(zoom: number, layer: "visible" | "infrared", day: "night" | "day" | number = "night") {
  const d = typeof day === "number" ? Math.min(1, Math.max(0, day)) : day === "day" ? 1 : 0
  const stops: [number, number][] = [[9, 1], [11, 0.8], [13, 0.4], [14, 0]]
  let o = 1
  if (zoom >= 14) o = 0
  else for (let i = 0; i < stops.length - 1; i++) {
    const [z0, a0] = stops[i], [z1, a1] = stops[i + 1]
    if (zoom >= z0 && zoom <= z1) o = a0 + ((zoom - z0) / (z1 - z0)) * (a1 - a0)
  }
  return o * (layer === "infrared" ? 0.9 + 0.05 * d : 1)
}

// What the frame shown is, for the legend and aria-live: "Visible, 08:50, 25 minutes old".
export function frameLine(label: string, t: number, now: number, time: (t: number) => string) {
  return `${label}, ${time(t)}, ${ageWords(now - t)}`
}

export type LightningCell = { t: number; lat: number; lon: number; area_km2: number; level: number; strength: string }
export type LightningMark = { t: number; lat: number; lon: number; level: number; strength: string }
export type LightningInfo = {
  at: number; from: number; to: number; frames: number[]; missing: number[]; seen: boolean
  cells: LightningCell[]
  marks: LightningMark[] // one a 10 km cell: its freshest time and most flashes, oldest first
  error?: string
}

// How many flashes, 0 to 1, from a place on the service's ramp: the server's own scale
// (chatbot/satellite/render.py `strength`), spread over the stretch storms near Cyprus reach.
export function flashStrength(level: number) {
  return Math.max(0, Math.min(1, (level - 0.03) / 0.2))
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// The server's lightning window (/api/satellite/lightning/<stamp>.json, times in seconds), in ms.
export function readLightning(body: any): LightningInfo {
  const ms = (x: unknown) => (typeof x === "number" ? x * 1000 : 0)
  return {
    at: ms(body?.at), from: ms(body?.from), to: ms(body?.to),
    frames: Array.isArray(body?.frames) ? body.frames.map(ms) : [],
    missing: Array.isArray(body?.missing) ? body.missing.map(ms) : [],
    seen: body?.seen === true,
    cells: Array.isArray(body?.cells) ? body.cells.map((c: any) => ({ ...c, t: ms(c.t) })) : [],
    marks: Array.isArray(body?.marks) ? body.marks.map((m: any) => ({ ...m, t: ms(m.t) })) : [],
    ...(typeof body?.error === "string" ? { error: body.error } : {}),
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// The lightning legend's line and the switch's hint for a window, in plain words.
export function lightningWords(info: LightningInfo | null, state: "future" | "before" | "loading" | "error" | "ready", time: (t: number) => string) {
  if (state === "future") return { legend: null, hint: "Lightning is measured: nothing is seen ahead of now. Move the clock back to see it." }
  if (state === "before") return { legend: null, hint: "No lightning pictures reach back that far." }
  if (state === "loading" || !info) return { legend: null, hint: "Reading the lightning seen from space" }
  if (state === "error") return { legend: null, hint: "The lightning didn't load" }
  const span = `${time(info.from - 5 * MINUTE)} to ${time(info.to)}`
  const part = info.missing.length ? ` (${info.missing.length} of ${info.frames.length + info.missing.length} pictures missing)` : ""
  if (!info.seen) return { legend: `No lightning seen, ${span}${part}`, hint: `No lightning seen in the 30 minutes to ${time(info.to)}${part}` }
  const near = nearestKm(info.cells, NICOSIA)
  return {
    legend: `Lightning seen from space, ${span}: a mark where flashes were seen, larger for more, fainter as they age${part}`,
    hint: `Seen in the 30 minutes to ${time(info.to)}, the nearest ${near < 10 ? "over" : `${Math.round(near)} km from`} Nicosia${part}`,
  }
}

const NICOSIA = { lat: 35.1725, lon: 33.365 }

// The nearest flashes to a place, in km (great circle).
export function nearestKm(cells: { lat: number; lon: number }[], at: { lat: number; lon: number }) {
  let best = Infinity
  const r = Math.PI / 180
  for (const c of cells) {
    const a = Math.sin(((c.lat - at.lat) * r) / 2) ** 2 + Math.cos(at.lat * r) * Math.cos(c.lat * r) * Math.sin(((c.lon - at.lon) * r) / 2) ** 2
    best = Math.min(best, 2 * 6371 * Math.asin(Math.sqrt(a)))
  }
  return best
}
