/* The real sky over Nicosia: where the sun and moon are at a given moment, how much of the moon
   is lit, when it gets dark (civil dusk, the sun 6° below the horizon) or light again, and the
   times of the day's light. The map's light (lib/map/light.ts) follows from this. */
import SunCalc from "suncalc"

import { curve } from "./light.ts"

export const LAT = 35.1725
export const LON = 33.365
const DEG = 180 / Math.PI

// The old four steps of the day, kept as words. The map no longer steps through them: `tone` is
// the same scale made continuous (0 night, 1 twilight, 2 golden, 3 day), for the weather's looks
// that are made per part of the day (lib/weather/look.ts).
export type Period = "day" | "golden" | "twilight" | "night"
export const PERIODS: Period[] = ["night", "twilight", "golden", "day"]

export type Sky = {
  at: Date
  sun: { altitude: number; bearing: number } // degrees; bearing from north, clockwise
  moon: { altitude: number; bearing: number; lit: number; phase: number } // phase 0 new, 0.5 full
  period: Period // the nearest of the four
  tone: number // 0 night, 1 twilight, 2 golden, 3 day, smoothly in between
  dark: boolean // after civil dusk, before civil dawn
  next: { dark: boolean; at: Date } // the next switch between light and dark
}

// SunCalc measures azimuth from south, positive towards west.
const bearing = (azimuth: number) => (azimuth * DEG + 180 + 360) % 360

function nextSwitch(at: Date, dark: boolean): Date {
  for (let d = 0; d < 3; d++) {
    const day = new Date(at.getTime() + d * 86400e3)
    const t = SunCalc.getTimes(day, LAT, LON)
    const when = dark ? t.dawn : t.dusk
    if (when.getTime() > at.getTime()) return when
  }
  return new Date(at.getTime() + 12 * 3600e3)
}

// The part of the day by the sun's height, continuously: night up to 8° down, the blue hour at
// 3.5° down, the golden hour at 3° up, day from 10° up.
export const toneOf = curve([[-8, 0], [-3.5, 1], [3, 2], [10, 3]])

export function skyAt(at: Date, lat = LAT, lon = LON): Sky {
  const s = SunCalc.getPosition(at, lat, lon)
  const m = SunCalc.getMoonPosition(at, lat, lon)
  const ill = SunCalc.getMoonIllumination(at)
  const sunAlt = s.altitude * DEG
  const dark = sunAlt < -6
  const tone = toneOf(sunAlt)
  return {
    at,
    sun: { altitude: sunAlt, bearing: bearing(s.azimuth) },
    moon: { altitude: m.altitude * DEG, bearing: bearing(m.azimuth), lit: ill.fraction, phase: ill.phase },
    period: PERIODS[Math.round(tone)],
    tone,
    dark,
    next: { dark: !dark, at: nextSwitch(at, dark) },
  }
}

// The sun and the moon alone, for the light at many moments in a row (no times of the day).
export function sunMoonAt(at: Date, lat = LAT, lon = LON) {
  const s = SunCalc.getPosition(at, lat, lon)
  const m = SunCalc.getMoonPosition(at, lat, lon)
  const ill = SunCalc.getMoonIllumination(at)
  return {
    sun: { altitude: s.altitude * DEG, bearing: bearing(s.azimuth) },
    moon: { altitude: m.altitude * DEG, bearing: bearing(m.azimuth), lit: ill.fraction },
  }
}

// A value made for each part of the day, at the sky's place between them.
export function byTone<T>(sky: { tone: number }, table: Record<Period, T>, mix: (a: T, b: T, t: number) => T): T {
  const p = Math.min(3, Math.max(0, sky.tone))
  const i = Math.min(2, Math.floor(p))
  return mix(table[PERIODS[i]], table[PERIODS[i + 1]], p - i)
}

export function moonName(phase: number) {
  if (phase < 0.03 || phase > 0.97) return "New moon"
  if (phase < 0.22) return "Waxing crescent"
  if (phase < 0.28) return "First quarter"
  if (phase < 0.47) return "Waxing gibbous"
  if (phase < 0.53) return "Full moon"
  if (phase < 0.72) return "Waning gibbous"
  if (phase < 0.78) return "Last quarter"
  return "Waning crescent"
}

// The day's light at Nicosia, for the Nicosia calendar day of a moment: the three twilights by
// their usual definitions (the sun 18°, 12° and 6° down), sunrise and sunset (its top edge on the
// horizon, through the air's refraction), the golden hour's edge (6° up) and noon. A time that
// doesn't happen that day (no astronomical night at midsummer far north) is null.
export type DayTimes = {
  astronomicalDawn: Date | null; nauticalDawn: Date | null; civilDawn: Date | null; sunrise: Date | null
  goldenEnd: Date | null; noon: Date; goldenStart: Date | null
  sunset: Date | null; civilDusk: Date | null; nauticalDusk: Date | null; astronomicalDusk: Date | null
  noonAltitude: number
}

export function dayTimes(at: Date, lat = LAT, lon = LON): DayTimes {
  const day = new Date(at).toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
  const noonGuess = nicosiaWallToDate(`${day}T12:00`)
  const t = SunCalc.getTimes(noonGuess, lat, lon)
  const ok = (d: Date) => (Number.isFinite(d.getTime()) ? d : null)
  const noonAlt = SunCalc.getPosition(t.solarNoon, lat, lon).altitude * DEG
  return {
    astronomicalDawn: ok(t.nightEnd), nauticalDawn: ok(t.nauticalDawn), civilDawn: ok(t.dawn), sunrise: ok(t.sunrise),
    goldenEnd: ok(t.goldenHourEnd), noon: t.solarNoon, goldenStart: ok(t.goldenHour),
    sunset: ok(t.sunset), civilDusk: ok(t.dusk), nauticalDusk: ok(t.nauticalDusk), astronomicalDusk: ok(t.night),
    noonAltitude: noonAlt,
  }
}

// Time-lapse frames carry Nicosia wall-clock times ("2026-10-20T14:00"); this is the instant.
export function nicosiaWallToDate(wall: string): Date {
  const [d, t = "00:00"] = wall.split("T")
  const [y, mo, day] = d.split("-").map(Number)
  const [h, mi] = t.split(":").map(Number)
  const guess = Date.UTC(y, mo - 1, day, h, mi)
  const name = new Date(guess).toLocaleString("en-US", { timeZone: "Asia/Nicosia", timeZoneName: "shortOffset" })
  const m = /GMT([+-]\d+)(?::(\d+))?/.exec(name)
  const offsetMin = m ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] ?? 0) : 120
  return new Date(guess - offsetMin * 60e3)
}
