/* A day's "Models agree" or "Models differ by 4 m/s" in the reader's own unit, and the words that
   explain it. The rule itself is the server's (chatbot/spotcast/compare.py): this only says what
   it found. Pure, for Node's tests. */
import { beaufort, convert, UNIT_LABEL, type SpeedUnit } from "../units.ts"
import type { Agreement } from "./types.ts"

const fix = (v: number) => Math.round(v).toLocaleString("en-GB")

// How far apart the winds are, in the reader's unit. Beaufort isn't a straight line, so its
// spread is the forces either side of the day's middle wind.
export function windSpread(a: Agreement, unit: SpeedUnit): string | null {
  const s = a.wind_ms
  if (s == null) return null
  if (unit === "bft") {
    const mid = a.mean_wind_ms ?? 5
    const forces = Math.max(1, beaufort(mid + s / 2) - beaufort(Math.max(0, mid - s / 2)))
    return `${forces} Bft`
  }
  return `${fix(convert(s, unit))} ${UNIT_LABEL[unit]}`
}

// The badge.
export function agreeText(a: Agreement | undefined, unit: SpeedUnit): string | null {
  if (!a || a.agree === null) return a?.words ?? null
  if (a.agree) return "Models agree"
  if (a.by === "wind") return `Models differ by ${windSpread(a, unit)}`
  if (a.by === "temp") return `Models differ by ${fix(a.temp_c ?? 0)} °C`
  return `Models differ by ${fix(a.rain_mm ?? 0)} mm of rain`
}

// What the badge rests on, said in full: for the popover, the cell's words and the readout.
export function agreeExplain(a: Agreement | undefined, unit: SpeedUnit, dayLabel: string): string {
  if (!a || a.agree === null) return `${dayLabel}: only one model reaches this day, so there is nothing to compare.`
  const n = a.models === 4 ? "the four models" : `${a.models} models`
  const parts: string[] = []
  if (a.wind_ms != null) {
    parts.push(`the wind ${windSpread(a, unit)} apart on average` +
      (a.most_at && a.most_wind_ms != null && a.most_wind_ms > (a.wind_ms ?? 0) + 0.5
        ? ` (most at ${a.most_at}, ${windSpread({ ...a, wind_ms: a.most_wind_ms }, unit)})` : ""))
  }
  if (a.temp_c != null) parts.push(`the temperature ${a.temp_c.toLocaleString("en-GB", { maximumFractionDigits: 1 })} °C`)
  const totals = Object.entries(a.rain_totals ?? {})
  if (totals.length >= 2 && totals.some(([, v]) => v >= 0.1)) {
    parts.push(`rain over the day ${totals.map(([m, v]) => `${m.split(" ")[0]} ${v.toLocaleString("en-GB", { maximumFractionDigits: 1 })} mm`).join(", ")}`)
  }
  const lead = a.agree ? `${dayLabel}: ${n} agree.` : `${dayLabel}: ${n} differ most on the ${a.by === "temp" ? "temperature" : a.by}.`
  const mark = unit === "bft" || unit === "ms" ? "2 m/s" : `${fix(convert(2, unit))} ${UNIT_LABEL[unit]}`
  const rule = `Under ${mark} of wind, 2 °C and 3 mm of rain apart, the badge says they agree.`
  return `${lead} Between the highest and the lowest model, ${parts.join(", ")}. ${rule}`
}
