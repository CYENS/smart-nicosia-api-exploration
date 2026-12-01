/* The altitude scale planes and trails are coloured by: green at the ground, through teal, sky,
   indigo and violet, to pink above 40,000 ft. It reads on the night base and stays clear of
   sodium (the selected plane) and signal red (alarms). The server has the same stops
   (ALT_STOPS in chatbot/sky/entities.py). */
import type { ExpressionSpecification } from "maplibre-gl"

export const ALT_STOPS: [number, string][] = [
  [0, "#4ade80"],
  [4000, "#2dd4bf"],
  [10000, "#38bdf8"],
  [20000, "#818cf8"],
  [30000, "#c084fc"],
  [40000, "#f472b6"],
]
export const GROUND_COLOR = "#8798b0"
export const SELECTED_COLOR = "#ffae45"
export const ALT_MAX = 40000

/** Altitude steps the icons are drawn in: fine enough to read as continuous. */
export const ALT_STEPS = 12

function hex(c: string): [number, number, number] {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]
}

export function altitudeColor(ft: number | null | undefined, onGround = false): string {
  if (onGround || ft == null) return GROUND_COLOR
  if (ft <= ALT_STOPS[0][0]) return ALT_STOPS[0][1]
  for (let i = 1; i < ALT_STOPS.length; i++) {
    const [a1, c1] = ALT_STOPS[i]
    if (ft <= a1) {
      const [a0, c0] = ALT_STOPS[i - 1]
      const t = (ft - a0) / (a1 - a0)
      const [r0, g0, b0] = hex(c0)
      const [r1, g1, b1] = hex(c1)
      const mix = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, "0")
      return `#${mix(r0, r1)}${mix(g0, g1)}${mix(b0, b1)}`
    }
  }
  return ALT_STOPS[ALT_STOPS.length - 1][1]
}

/** Which of the ALT_STEPS icon colours an altitude takes (0 at the ground, ALT_STEPS - 1 at the top). */
export function altitudeStep(ft: number | null | undefined): number {
  if (ft == null || ft <= 0) return 0
  return Math.min(ALT_STEPS - 1, Math.round((ft / ALT_MAX) * (ALT_STEPS - 1)))
}

/** The altitude a step is drawn at. */
export function stepAltitude(step: number): number {
  return (step / (ALT_STEPS - 1)) * ALT_MAX
}

/** A MapLibre colour expression on a feature's `altitude_ft` and `on_ground`. */
export function altitudeColorExpression(): ExpressionSpecification {
  const stops: (number | string)[] = []
  for (const [a, c] of ALT_STOPS) stops.push(a, c)
  return [
    "case",
    ["==", ["get", "on_ground"], true], GROUND_COLOR,
    ["!", ["has", "altitude_ft"]], GROUND_COLOR,
    ["==", ["get", "altitude_ft"], null], GROUND_COLOR,
    ["interpolate", ["linear"], ["to-number", ["get", "altitude_ft"], 0], ...stops],
  ] as unknown as ExpressionSpecification
}

/** A CSS gradient of the scale, for the legend. */
export function altitudeGradient(): string {
  return `linear-gradient(to right, ${ALT_STOPS.map(([a, c]) => `${c} ${(a / ALT_MAX) * 100}%`).join(", ")})`
}
