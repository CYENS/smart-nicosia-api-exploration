/* Where the flakes may be: the server's snow answer (GET /api/snow, chatbot/snow) read for the
   page. Pure functions, so tests/snow.test.ts runs them under Node against the server's own
   answer for an hour of snow (tests/fixtures/snow/answer_hour.json), proving the page puts flakes
   exactly where the server says snow falls.

   The mask is the island's terrain lattice (0.005 degree, about 500 m) cropped to the snow: at
   each point the snow's rate, the height above the snow line, the ground and the wind. Between
   points everything is drawn bilinearly, and snow is where the rate is above 0 and the height
   above the snow line is 0 or more, so the edge follows the snow line up the valleys between the
   lattice's points, never a square cell. */

export type SnowMask = {
  version: number
  bbox: [number, number, number, number] // west, south, east, north: the outermost lattice points
  step: number
  nx: number
  ny: number
  rate_cm_h_x100: number[] // row 0 at the north edge
  above_m: number[]
  ground_m: number[]
  wind_ms_x10: { u: number[]; v: number[] }
}

export type SnowBasis = "measured" | "modelled" | "trial"

export type SnowPlace = {
  id: string; name: string; lat: number; lon: number; elevation_m: number | null
  snowing: boolean | null; rate_cm_h: number | null; basis: SnowBasis | null; temperature_c: number | null
  wet_bulb_c?: number | null; station?: string; station_name?: string; measured_temperature?: boolean
}

export type SnowEvidence = { kind: string; text: string; id?: string; name?: string; says?: boolean | null }

export type SnowAnswer = {
  at: string
  now: boolean
  forecast: boolean
  trial: boolean
  state: "snowing" | "not_snowing" | "unknown"
  basis: SnowBasis | null
  snow_line_m: number | null
  where: string | null
  summary: string | null
  basis_words: string | null
  places: SnowPlace[]
  evidence: SnowEvidence[]
  sources: string[]
  model: { id: string; label: string; run: string; run_id: string; frames: string[] } | null
  mask: SnowMask | null
}

export type MaskSample = { rate: number; above: number; ground: number; u: number; v: number }

// The mask between its lattice points; null outside it.
export function sampleMask(m: SnowMask, lon: number, lat: number): MaskSample | null {
  const [w, , , n] = m.bbox
  const fx = (lon - w) / m.step
  const fy = (n - lat) / m.step
  if (fx < 0 || fy < 0 || fx > m.nx - 1 || fy > m.ny - 1) return null
  const x0 = Math.min(Math.floor(fx), Math.max(m.nx - 2, 0))
  const y0 = Math.min(Math.floor(fy), Math.max(m.ny - 2, 0))
  const dx = m.nx > 1 ? fx - x0 : 0
  const dy = m.ny > 1 ? fy - y0 : 0
  const x1 = Math.min(x0 + 1, m.nx - 1), y1 = Math.min(y0 + 1, m.ny - 1)
  const at = (a: number[], k = 1) =>
    ((a[y0 * m.nx + x0] * (1 - dx) + a[y0 * m.nx + x1] * dx) * (1 - dy) + (a[y1 * m.nx + x0] * (1 - dx) + a[y1 * m.nx + x1] * dx) * dy) / k
  return {
    rate: at(m.rate_cm_h_x100, 100),
    above: at(m.above_m),
    ground: at(m.ground_m),
    u: at(m.wind_ms_x10.u, 10),
    v: at(m.wind_ms_x10.v, 10),
  }
}

// Whether snow falls at a point, as the server's rule says it: some rate, and at or above the
// snow line.
export function snowsAt(m: SnowMask | null, lon: number, lat: number) {
  if (!m) return false
  const s = sampleMask(m, lon, lat)
  return !!s && s.rate > 0.005 && s.above >= 0
}

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
export function smoothstep(e0: number, e1: number, v: number) {
  const t = clamp01((v - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

// How thick it falls, 0 to 1, from the rate on a log scale: a trace (0.1 cm an hour) is 0.11,
// steady snow (1 cm) 0.63, heavy (3 cm and more) 1.
export function snowAmount(rateCmH: number) {
  if (rateCmH <= 0.005) return 0
  return clamp01(Math.log10(1 + rateCmH * 4) / Math.log10(13))
}

// The melting layer: flakes thin out over the first EDGE_M metres above the snow line, so the
// edge reads as the snow line rather than a cut.
export const EDGE_M = 45

// The share of flakes kept at a point: a trace of snow still shows a few, the heaviest all of
// them, none below the snow line or where nothing falls.
export function flakeShare(s: MaskSample | null) {
  if (!s || s.rate <= 0.005 || s.above < 0) return 0
  return (0.18 + 0.82 * snowAmount(s.rate)) * smoothstep(0, EDGE_M, s.above + 4)
}

// The island's snow as the line on the Outside card says it, with how it knows.
export function snowLine(a: SnowAnswer | null): { text: string; basis: string | null } | null {
  if (!a || a.state !== "snowing") return null
  return { text: a.summary ?? `Snowing on ${a.where ?? "Troodos"}`, basis: a.basis_words }
}

// The workspace's "Falling snow" switch starts on while the run on show snows somewhere (the
// server's /api/snow/run), as the freezing line starts on while the run freezes somewhere.
export function snowfallByDefault(index: { snows?: boolean } | null | undefined) {
  return !!index?.snows
}

// The nearest webcam the webcams' route offers near a place, or null: any failure (the route
// isn't there, 404) hides the action quietly.
export type WebcamsReply = { webcams?: { id: string; name: string; distance_km?: number }[]; credit?: string }
export function nearestWebcam(status: number, body: WebcamsReply | null) {
  if (status < 200 || status >= 300 || !body || !Array.isArray(body.webcams)) return null
  const cams = body.webcams.filter((w) => w && typeof w.id === "string" && w.id)
  if (!cams.length) return null
  return [...cams].sort((a, b) => (a.distance_km ?? 0) - (b.distance_km ?? 0))[0]
}

// Where on Troodos to stand for "Go there": the most snow among the places, else the square.
export function goThereTarget(a: SnowAnswer | null) {
  const snowy = (a?.places ?? []).filter((p) => p.snowing)
  const best = snowy.sort((x, y) => (y.rate_cm_h ?? 0) - (x.rate_cm_h ?? 0))[0]
  return best ?? a?.places.find((p) => p.id === "troodos_square") ?? null
}
