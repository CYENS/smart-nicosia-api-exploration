/* What /api/forecast/spot and /api/forecast/verify send (chatbot/spotcast). */

export type SpotColumn = { t: string; ms: number; span_h: 1 | 3; night: boolean; day: string }
export type MoonDay = { phase: number; lit: number; name: string; moonrise: string | null; moonset: string | null }
// A day's "Models agree" or "Models differ by 4 m/s" (chatbot/spotcast/compare.py): the spreads
// in m/s, °C and mm, which one is named, the hour they part most.
export type Agreement = {
  agree: boolean | null; by: "wind" | "temp" | "rain" | null; models: number; words: string | null
  wind_ms?: number | null; temp_c?: number | null; rain_mm?: number | null; most_at?: string | null
  most_wind_ms?: number | null; mean_wind_ms?: number | null; rain_totals?: Record<string, number>
}
export type SpotDay = {
  date: string; label: string; columns: number; water_c: number | null
  sunrise: string | null; sunset: string | null; daylight_h: number; moon: MoonDay
  agree?: Agreement
}
export type CompareRows = { wind: (number | null)[]; gust: (number | null)[]; dir: (number | null)[]; temp: (number | null)[]; rain: (number | null)[] }
export type Compare = { models: { id: string; label: string; short: string }[]; rows: Record<string, CompareRows> }
export type BreezeDay = { level: 0 | 1 | 2 | null; from: string | null; to: string | null; words: string | null }
export type Sport = {
  tagged: { name: string; sports: string[] } | null
  faces: number | null; faces_from: "tag" | "outline" | null
  breeze: {
    levels: (0 | 1 | 2 | null)[]; days: Record<string, BreezeDay>; land_c: (number | null)[]; sea_c: (number | null)[]
    aloft_ms: (number | null)[]; land_from: "spot" | "inland" | null; aloft_models: string[]; note: string | null
  }
}
export type TidePoint = { t: string; ms: number; m: number }
export type Tide = {
  gauge: { code: string; name: string; lat: number; lon: number; km: number } | null
  none?: string
  measured?: TidePoint[]; ahead?: TidePoint[]
  extremes?: { kind: "high" | "low"; t: string; ms: number; m: number }[]
  latest?: { t: string; ms: number; m: number; trend: "rising" | "falling" | "steady" | null; age_min: number; stopped: boolean } | null
  range_m?: number | null; measured_range_m?: number | null; error?: string | null
}
export type ModelInfo = { id: string; label: string; ends: string | null; hours: number }
export type Station = {
  id: string; code: string; name: string; lat: number; lon: number; km: number
  reported: string | null; age_min: number | null; stopped: boolean
}
export type Rows = Record<string, (number | null)[]>

export type SpotForecast = {
  id: string; lat: number; lon: number; name: string; place: string | null; kind: string
  at_sea: boolean; shore: boolean; coastal: boolean; coast_km: number | null
  height_m: number | null; height_from: "terrain" | "open_meteo"
  model: { id: string; label: string; name: string; grid_km: number; steps: string; ground_m: number | null; ends: string | null }
  models: ModelInfo[]
  step: 1 | 3; now: string; fetched_at: string | null
  columns: SpotColumn[]; days: SpotDay[]; rows: Rows; ends: string | null
  has: { sea: boolean; air: boolean }
  notes: string[]
  sea: { grid: [number, number]; km: number } | null
  air: { grid: [number, number] } | null
  station: Station | null
  empty: boolean
  compare?: Compare
  sport_ok?: boolean
  sport?: Sport | null
  tide?: Tide | null
  upstream: { requests: number; calls: number; read: string[] }
  sources: string[]
}

export type VerifyReading = { t: string; ms: number; wind: number | null; dir: number | null; temp: number | null }
export type VerifyHour = { t: string; ms: number; wind: number | null; peak: number | null; temp: number | null; n: number }
export type VerifyForecast = { t: string; ms: number; past: boolean; wind: number | null; gust: number | null; dir: number | null; temp: number | null }

export type Verify = {
  station: { id: string; code: string; name: string; detail: string; lat: number; lon: number; height_m: number | null; operator: string }
  model: { id: string; label: string }
  readings: VerifyReading[]; hours: VerifyHour[]; forecast: VerifyForecast[]
  model_label: string; from: string; to: string; now: string; end: string; newest: string | null
  stopped: { since: string | null; text: string } | null
  verdict: { text: string; bias_ms: number | null; temp_bias_c?: number | null; hours: number }
  gusts_note: string
  upstream: { requests: number; calls: number }
  sources: string[]
}

export type Place = { id: string; name: string; kind: string; kind_label: string; lat: number; lon: number }
