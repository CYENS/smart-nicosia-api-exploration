/* Wind units for the spot table and its charts. The server sends m/s; the reader picks what they
   read in (remembered on this device). Pure. */

export type WindUnit = "ms" | "kn" | "kmh" | "bft"

export const WIND_UNITS: { id: WindUnit; label: string; spoken: string }[] = [
  { id: "ms", label: "m/s", spoken: "metres per second" },
  { id: "kn", label: "kn", spoken: "knots" },
  { id: "kmh", label: "km/h", spoken: "kilometres an hour" },
  { id: "bft", label: "Bft", spoken: "on the Beaufort scale" },
]

// The upper edge of each Beaufort force, in m/s (force 12 above the last).
const BEAUFORT = [0.5, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7]

export function beaufort(ms: number): number {
  const i = BEAUFORT.findIndex((edge) => ms < edge)
  return i < 0 ? 12 : i
}

export function windIn(ms: number | null | undefined, unit: WindUnit): number | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null
  if (unit === "kn") return ms * 1.943844
  if (unit === "kmh") return ms * 3.6
  if (unit === "bft") return beaufort(ms)
  return ms
}

// The figure as the table prints it: whole numbers, one decimal under 10 m/s in m/s.
export function windText(ms: number | null | undefined, unit: WindUnit): string {
  const v = windIn(ms, unit)
  if (v === null) return ""
  if (unit === "ms" && v < 9.95) return (Math.round(v * 10) / 10).toString()
  return Math.round(v).toString()
}

export function unitLabel(unit: WindUnit): string {
  return WIND_UNITS.find((u) => u.id === unit)?.label ?? "m/s"
}

export function unitSpoken(unit: WindUnit): string {
  return WIND_UNITS.find((u) => u.id === unit)?.spoken ?? "metres per second"
}
