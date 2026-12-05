/* Webcams around Cyprus: the pure rules the page follows, without React, the map or fetch, so the
   tests (tests/webcams.test.ts) run them as they are. How a camera is said in words, when its
   picture must be read again, how markers gather at island zoom, how the gallery sorts, what the
   clock note and the snow line say. */

export type Show = "image" | "player" | "link"
export type CamStatus = "live" | "stale" | "offline" | "unknown"

export type Webcam = {
  id: string; name: string; title: string | null; place: string; lat: number; lon: number
  elevation_m: number | null; heading_deg: number | null; fov_deg: number | null; looking: string | null
  shows: string; shows_label: string | null; show: Show
  image_url: string | null; thumb_url: string | null; image_size: [number, number] | null
  taken_at: string | null; expires_at: string | null; age_words: string | null
  player_url: string | null; live_player_url: string | null; page_url: string
  operator: string; operator_url: string | null; source: string
  status: CamStatus; status_label: string; credit: string; terms: string | null
  position: { how: string; within_km: number } | null
  distance_km?: number | null
}

export type Summary = {
  total: number; live: number; stale: number; offline: number; unknown: number
  pictures: number; players: number; links: number
  provider: "windy" | "curated" | "fake"; key: boolean
}

export type SnowAt = { snowing: boolean | null; rate_cm_h?: number | null; basis?: string | null; snow_line_m?: number | null }

export const WEBCAM_COLOR = "#6fd3c1"
export const REFRESH_MS = 4 * 60_000 // a picture's link lasts ten minutes: read again well before
export const EXPIRY_MARGIN_MS = 60_000
export const STALE_AFTER_MIN = 60

// The Layers row's one line: "16 around Cyprus, 12 live", or without a key what plays where.
export function summaryLine(s: Summary | null): string {
  if (!s) return "Live pictures from public webcams around the island"
  if (!s.total) return "No webcam answered. Switch it off and on to try again"
  const head = `${s.total.toLocaleString("en-GB")} around Cyprus`
  if (s.pictures > 0) {
    const bits = [`${s.live.toLocaleString("en-GB")} live`]
    if (s.stale) bits.push(`${s.stale.toLocaleString("en-GB")} with an old picture`)
    if (s.offline) bits.push(`${s.offline.toLocaleString("en-GB")} offline`)
    if (s.links) bits.push(`${s.links.toLocaleString("en-GB")} on ${s.links === 1 ? "its operator's page" : "their operators' pages"}`)
    return `${head}, ${bits.join(", ")}`
  }
  const bits = []
  if (s.players) bits.push(`${s.players.toLocaleString("en-GB")} ${s.players === 1 ? "plays" : "play"} in Windy's player`)
  if (s.links) bits.push(`${s.links.toLocaleString("en-GB")} ${s.links === 1 ? "links to its operator" : "link to their operators"}`)
  return `${head}: ${bits.join(", ")}`
}

// When the page must read a camera again: before its picture's link runs out, and at least
// every REFRESH_MS while it is on show.
export function nextRefreshMs(cams: Pick<Webcam, "expires_at" | "show">[], now = Date.now()): number {
  let wait = REFRESH_MS
  for (const c of cams) {
    if (c.show !== "image" || !c.expires_at) continue
    const left = Date.parse(c.expires_at) - now - EXPIRY_MARGIN_MS
    if (Number.isFinite(left)) wait = Math.min(wait, left)
  }
  return Math.max(15_000, wait)
}

// Whether a picture may be shown now: never one whose link has run out.
export function pictureUsable(c: Pick<Webcam, "show" | "image_url" | "expires_at">, now = Date.now()): boolean {
  if (c.show !== "image" || !c.image_url) return false
  return !c.expires_at || Date.parse(c.expires_at) > now
}

export function km(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180
  const dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h))
}

// The gallery: nearest the middle of the map first, then by name.
export function byDistance<T extends Pick<Webcam, "lat" | "lon" | "name">>(cams: T[], center: [number, number] | null) {
  if (!center) return [...cams].sort((a, b) => a.name.localeCompare(b.name))
  const [lon, lat] = center
  return cams.map((c) => ({ c, d: km(lat, lon, c.lat, c.lon) }))
    .sort((a, b) => a.d - b.d || a.c.name.localeCompare(b.c.name))
    .map(({ c, d }) => ({ ...c, distance_km: Math.round(d * 10) / 10 }))
}

export function distanceWords(d: number | null | undefined) {
  if (d === null || d === undefined) return null
  return d < 1 ? `${Math.round(d * 1000)} m away` : `${d < 10 ? d.toFixed(1) : Math.round(d)} km away`
}

// Markers that would overlap on screen gather into one group (screen points in, groups out).
export function gather<T>(items: { item: T; x: number; y: number }[], radiusPx = 40): T[][] {
  let groups = items.map((p) => ({ x: p.x, y: p.y, members: [p.item] }))
  // Join the two nearest groups while any two are closer than the radius, so no two markers
  // that remain ever overlap (a group stands at the middle of its members).
  for (;;) {
    let best: [number, number, number] | null = null
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const d = Math.hypot(groups[i].x - groups[j].x, groups[i].y - groups[j].y)
        if (d < radiusPx && (!best || d < best[2])) best = [i, j, d]
      }
    }
    if (!best) break
    const [i, j] = best
    const a = groups[i], b = groups[j]
    const n = a.members.length + b.members.length
    const joined = { x: (a.x * a.members.length + b.x * b.members.length) / n, y: (a.y * a.members.length + b.y * b.members.length) / n,
                     members: [...a.members, ...b.members] }
    groups = groups.filter((_, k) => k !== i && k !== j)
    groups.push(joined)
  }
  return groups.map((g) => g.members)
}

// The camera's view as a ring of [lon, lat]: the camera, then an arc across its field of view.
export function coneRing(lat: number, lon: number, heading: number, fov = 60, kmOut = 1.2, steps = 10): [number, number][] {
  const k = Math.cos((lat * Math.PI) / 180)
  const ring: [number, number][] = [[lon, lat]]
  for (let i = 0; i <= steps; i++) {
    const b = ((heading - fov / 2 + (fov * i) / steps) * Math.PI) / 180
    ring.push([lon + (Math.sin(b) * kmOut) / (111.32 * k), lat + (Math.cos(b) * kmOut) / 110.574])
  }
  ring.push([lon, lat])
  return ring
}

// How long ago a picture was taken, in the server's words (chatbot/webcams/model.py age_words), so
// the page can count the minutes on between two reads.
export function ageWords(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (!Number.isFinite(s)) return null
  if (s < 90) return "just now"
  const m = Math.round(s / 60)
  if (m < 60) return `${m} minutes ago`
  const h = Math.round(s / 3600)
  if (h < 36) return h === 1 ? "1 hour ago" : `${h} hours ago`
  const d = Math.round(s / 86400)
  return d === 1 ? "1 day ago" : `${d} days ago`
}

type Said = Pick<Webcam, "show" | "status" | "age_words" | "operator"> & { taken_at?: string | null }
const said = (c: Said, now?: number) => (now !== undefined && c.taken_at ? ageWords(c.taken_at, now) : c.age_words)

// One line on how a camera is shown, for a marker's preview, a tile or a card. With `now`, the
// picture's age is counted from when it was taken rather than when the record was read.
export function freshness(c: Said, now?: number): string {
  const age = said(c, now)
  if (c.status === "offline") return age ? `Offline, last picture ${age}` : "Offline"
  if (c.show === "image") return c.status === "stale" ? `Last picture ${age}` : `Taken ${age}`
  if (c.show === "player") return "Plays in Windy's player"
  return `On ${c.operator}'s page`
}

// The clock is elsewhere than now: say the picture is live, and when it was taken.
export function clockNote(c: Pick<Webcam, "show" | "age_words"> & { taken_at?: string | null }, clockLabel: string, now?: number): string {
  const age = now !== undefined && c.taken_at ? ageWords(c.taken_at, now) : c.age_words
  const live = c.show === "image" && age ? `This is the live picture, taken ${age}.` : "Webcams show what is live now."
  return `${live} The clock is at ${clockLabel}.`
}

// The day's timelapse is worth offering when the clock's moment is within the last day.
export function timelapseCovers(at: number | null, now = Date.now()) {
  return at !== null && at <= now && now - at <= 24 * 3600_000
}

// The sibling feature's line (snow on Troodos): shown only when it answers with a yes or a no.
export function snowLine(s: SnowAt | null): string | null {
  if (!s || s.snowing === null || s.snowing === undefined) return null
  const basis = s.basis ? ` (${s.basis})` : ""
  if (s.snowing) {
    const rate = typeof s.rate_cm_h === "number" && s.rate_cm_h > 0 ? `, about ${s.rate_cm_h.toLocaleString("en-GB", { maximumFractionDigits: 1 })} cm an hour` : ""
    return `Snow is falling here${rate}${basis}`
  }
  return `No snow falling here now${basis}`
}

// Ask the sibling feature whether it snows at a point. `absent`: the route isn't on this server
// (404), so the page stops asking and hides the line; any other trouble is just no answer.
export type SnowGet = (url: string) => Promise<{ status: number; ok: boolean; json: () => Promise<unknown> }>

export async function askSnow(get: SnowGet, lat: number, lon: number): Promise<{ absent: boolean; snow: SnowAt | null }> {
  const res = await get(`/api/snow/at?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`)
  if (res.status === 404 || res.status === 405) return { absent: true, snow: null }
  if (!res.ok) return { absent: false, snow: null }
  const body = (await res.json().catch(() => null)) as SnowAt | null
  const ok = !!body && typeof body === "object" && "snowing" in body
    && (body.snowing === true || body.snowing === false || body.snowing === null)
  return { absent: false, snow: ok ? body : null }
}

// What to say when the twin holds no key: what the key adds and where an admin sets it.
export const NO_KEY_NOTE =
  "Without a Windy key the cameras play in Windy's own player when you open one. With a key the twin shows " +
  "their live pictures here: an admin adds WINDY_WEBCAMS_API_KEY to the server's .env and restarts it."

export const WINDY_COURTESY = "Webcams provided by windy.com"
