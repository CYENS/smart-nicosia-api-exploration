/* The sport rows' rules on the page. The kite size is worked out here, since the rider's weight
   is kept on the device; it is the server's rule (chatbot/spotcast/sport.py, where it is written
   down) and both are tested on the same cases (tests/fixtures/spotcast/kite_cases.json). The sea
   breeze comes worked out from the server; here are only its words. Pure, for Node's tests. */

export const KN_PER_MS = 1 / 0.514444
export const KITE_FACTOR = 2.2 // m² per kg per knot
export const KITE_MIN_KN = 11
export const KITE_MAX_KN = 35
export const KITE_MAX_GUST_KN = 45
export const KITE_SIZES: [number, number] = [4, 18]
export const RIDER_KG = 75
export const RIDER_WEIGHTS = Array.from({ length: 19 }, (_, k) => 40 + k * 5) // 40 to 130 kg
const SHORE_DEG = 60

export type KiteState = "ok" | "light" | "strong" | "offshore" | "unknown"
export type Kite = { state: KiteState; small: number | null; big: number | null }

// Python's round: halves to even, so both rules give the same size.
function roundHalfEven(v: number) {
  const f = Math.floor(v)
  const d = v - f
  if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1
  return Math.round(v)
}

function angle(a: number, b: number) {
  const d = Math.abs((((a - b) % 360) + 360) % 360)
  return d > 180 ? 360 - d : d
}

// "onshore" (from the sea), "offshore" (from the land) or "cross", at a shore looking out to sea at `faces`.
export function toShore(fromDeg: number | null | undefined, faces: number | null | undefined) {
  if (fromDeg == null || faces == null) return null
  const d = angle(fromDeg, faces)
  return d <= SHORE_DEG ? "onshore" : d >= 180 - SHORE_DEG ? "offshore" : "cross"
}

// The kite sizes for the wind, as the server's rule: about 2.2 times the rider's weight over the
// wind in knots, the bigger for the mean wind and the smaller for halfway to the gusts.
export function kite(windMs: number | null | undefined, gustMs: number | null | undefined, kg = RIDER_KG,
  fromDeg?: number | null, faces?: number | null): Kite {
  if (windMs == null || !kg || kg <= 0) return { state: "unknown", small: null, big: null }
  const w = windMs * KN_PER_MS
  const g = gustMs != null ? Math.max(w, gustMs * KN_PER_MS) : w
  let state: KiteState = "ok"
  if (w > KITE_MAX_KN || g > KITE_MAX_GUST_KN) state = "strong"
  else if (w < KITE_MIN_KN) return { state: "light", small: null, big: null }
  let small: number | null = null, big: number | null = null
  if (state === "ok") {
    big = roundHalfEven((KITE_FACTOR * kg) / w)
    small = roundHalfEven((KITE_FACTOR * kg) / ((w + g) / 2))
    if (small > KITE_SIZES[1]) return { state: "light", small: null, big: null }
    if (big < KITE_SIZES[0]) {
      state = "strong"
      small = big = null
    } else {
      small = Math.max(small, KITE_SIZES[0])
      big = Math.min(big, KITE_SIZES[1])
    }
  }
  if (state === "ok" && toShore(fromDeg, faces) === "offshore") state = "offshore"
  return { state, small, big }
}

// What a kite cell prints: a range of sizes, a dash when it isn't kiteable, "off" offshore.
export function kiteText(k: Kite): string {
  if (k.state === "ok") return k.small === k.big ? String(k.small) : `${k.small}-${k.big}`
  if (k.state === "offshore") return "off"
  if (k.state === "light" || k.state === "strong") return "-"
  return ""
}

export function kiteSpoken(k: Kite, kg: number): string {
  const size = k.small === k.big ? `${k.small} square metres` : `${k.small} to ${k.big} square metres`
  switch (k.state) {
    case "ok": return `kite ${size} for a ${kg} kg rider, a rule of thumb`
    case "offshore": return `offshore wind, it blows away from the beach: not for kiting`
    case "light": return `too light to kite`
    case "strong": return `too strong to kite`
    default: return `no wind given`
  }
}

export const BREEZE_WORD: Record<0 | 1 | 2, string> = { 0: "not expected", 1: "possible", 2: "likely" }

export function breezeSpoken(level: 0 | 1 | 2 | null | undefined): string {
  return level == null ? "sea breeze can't be told" : `sea breeze ${BREEZE_WORD[level]}`
}

// A sea breeze cell's bar, as a share of the cell's height.
export function breezeShare(level: 0 | 1 | 2 | null | undefined) {
  return level === 2 ? 1 : level === 1 ? 0.5 : 0
}
