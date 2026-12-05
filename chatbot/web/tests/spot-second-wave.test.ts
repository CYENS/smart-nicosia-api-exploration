import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import { agreeExplain, agreeText, windSpread } from "../src/lib/forecast/spot/agree.ts"
import { breezeShare, breezeSpoken, kite, kiteSpoken, kiteText, toShore } from "../src/lib/forecast/spot/sport.ts"
import {
  cellSpoken, cellText, dayLine, daySpoken, dayStartOf, move, rowKey, rowsFor, type GridRow, type RowDef,
} from "../src/lib/forecast/spot/table.ts"
import { sparkPath, tideAt, tideLine, tideMark, tidePoints, tideScale } from "../src/lib/forecast/spot/tide.ts"
import type { Agreement, SpotColumn, SpotForecast, Tide } from "../src/lib/forecast/spot/types.ts"

const H = 3600e3
const t0 = Date.parse("2026-12-05T11:00:00+02:00")

function col(k: number, span: 1 | 3 = 3, night = false): SpotColumn {
  const ms = t0 + k * span * H
  const wall = new Date(ms + 2 * H).toISOString().slice(0, 16)
  return { t: wall, ms, span_h: span, night, day: wall.slice(0, 10) }
}

const AGREE: Agreement = { agree: true, by: null, models: 4, words: "Models agree", wind_ms: 0.8, temp_c: 0.6, rain_mm: 0, mean_wind_ms: 6, rain_totals: {} }
const DIFFER: Agreement = {
  agree: false, by: "wind", models: 4, words: "Models differ by 4 m/s", wind_ms: 3.7, temp_c: 1.1, rain_mm: 0.4,
  most_at: "15:00", most_wind_ms: 6.2, mean_wind_ms: 8, rain_totals: { "ECMWF 9 km": 0, "GFS 13 km": 0.4 },
}

function spot(): SpotForecast {
  const columns = [col(0), col(1), col(2, 3, true), col(3, 3, true), col(4, 3, true)]
  const n = columns.length
  const fill = (v: number | null) => Array.from({ length: n }, () => v)
  const tide: Tide = {
    gauge: { code: "leme", name: "Limassol", lat: 34.67, lon: 33.04, km: 7.7 },
    measured: [{ t: "2026-12-05T08:00", ms: t0 - 3 * H, m: -0.05 }, { t: "2026-12-05T09:00", ms: t0 - 2 * H, m: 0.02 }, { t: "2026-12-05T10:50", ms: t0 - H / 6, m: 0.09 }],
    ahead: Array.from({ length: 16 }, (_, k) => ({ t: "", ms: t0 + k * H, m: Math.round(0.12 * Math.sin((k / 12.4) * 2 * Math.PI) * 1000) / 1000 })),
    extremes: [{ kind: "high", t: "2026-12-05T14:00", ms: t0 + 3 * H, m: 0.12 }, { kind: "low", t: "2026-12-05T20:00", ms: t0 + 9 * H, m: -0.12 }],
    latest: { t: "2026-12-05T10:50", ms: t0 - H / 6, m: 0.09, trend: "rising", age_min: 10, stopped: false },
    range_m: 0.24, measured_range_m: 0.3, error: null,
  }
  return {
    id: "fc-34.60500-33.00800", lat: 34.605, lon: 33.008, name: "Lady's Mile", place: "Lady's Mile", kind: "beach",
    at_sea: false, shore: true, coastal: true, coast_km: 0, height_m: 2, height_from: "terrain",
    model: { id: "icon_eu", label: "ICON-EU 6 km", name: "DWD ICON-EU", grid_km: 6.5, steps: "", ground_m: 0, ends: "2026-12-10T23:00" },
    models: [], step: 3, now: "2026-12-05T11:10", fetched_at: null, columns,
    days: [
      { date: "2026-12-05", label: "Sat 5 Dec", columns: 5, water_c: 20.6, sunrise: "06:41", sunset: "16:37", daylight_h: 9.9,
        moon: { phase: 0.9, lit: 0.1, name: "Waning crescent", moonrise: null, moonset: null }, agree: DIFFER },
      { date: "2026-12-06", label: "Sun 6 Dec", columns: 0, water_c: 20.4, sunrise: "06:42", sunset: "16:37", daylight_h: 9.9,
        moon: { phase: 0.93, lit: 0.06, name: "Waning crescent", moonrise: null, moonset: null }, agree: AGREE },
    ],
    rows: {
      wind: [8, 9.1, 4, 12, null], gust: [11, 14, 5, 15, null], wind_dir: [150, 300, 200, 150, null],
      temp: fill(18), feels: fill(17), dew: fill(9), humidity: fill(70), pressure: fill(1015), cloud: fill(20),
      cloud_low: fill(5), cloud_mid: fill(5), cloud_high: fill(10), rain: fill(0), rain_chance: fill(null), snow: fill(0),
      code: fill(1), visibility: fill(20000), wave_h: fill(0.6), wave_dir: fill(160), wave_t: fill(5), wind_wave_h: fill(0.4),
      swell_h: fill(null), swell_dir: fill(null), swell_t: fill(null), sst: fill(null), uv: fill(null), dust: fill(null),
      pm10: fill(null), pm2_5: fill(null),
    },
    ends: null, has: { sea: true, air: false }, notes: [], sea: { grid: [34.6, 33.04], km: 2 }, air: null, station: null, empty: false,
    compare: {
      models: [{ id: "ecmwf_ifs", label: "ECMWF 9 km", short: "ECMWF" }, { id: "icon_eu", label: "ICON-EU 6 km", short: "ICON-EU" },
        { id: "arpege_europe", label: "ARPEGE 10 km", short: "ARPEGE" }, { id: "gfs_seamless", label: "GFS 13 km", short: "GFS" }],
      rows: {
        ecmwf_ifs: { wind: [7, 8, 5, 11, 10], gust: [10, 12, 7, 14, 13], dir: fill(150), temp: fill(17.5), rain: [0, 0, 2.4, 0, 0] },
        icon_eu: { wind: [8, 9.1, 4, 12, null], gust: [11, 14, 5, 15, null], dir: fill(150), temp: fill(18), rain: fill(0) },
        arpege_europe: { wind: [9, 10, 6, 13, null], gust: [12, 15, 8, 16, null], dir: fill(160), temp: fill(18.5), rain: fill(0) },
        gfs_seamless: { wind: [5, 4, 3, 9, 9], gust: [8, 7, 5, 12, 12], dir: fill(140), temp: fill(16), rain: fill(0.05) },
      },
    },
    sport_ok: true,
    sport: {
      tagged: { name: "Lady's Mile", sports: ["kite", "windsurf"] }, faces: 120, faces_from: "tag",
      breeze: {
        levels: [2, 1, 0, 0, null], land_c: fill(25), sea_c: fill(20.6), aloft_ms: fill(4), land_from: "inland",
        aloft_models: ["ICON-EU 6 km", "ARPEGE 10 km", "GFS 13 km"], note: null,
        days: { "2026-12-05": { level: 2, from: "11:00", to: "11:00", words: "Sea breeze likely 11:00" },
          "2026-12-06": { level: 0, from: null, to: null, words: "No sea breeze expected" } },
      },
    },
    tide,
    upstream: { requests: 0, calls: 0, read: [] }, sources: [],
  }
}

// -- the kite rule, the server's own cases ------------------------------------------------------------

type Case = { why: string; wind_ms: number | null; gust_ms: number | null; kg: number; from?: number; faces?: number; expect: unknown }
const CASES = (JSON.parse(readFileSync(new URL("../../../tests/fixtures/spotcast/kite_cases.json", import.meta.url), "utf-8")) as { cases: Case[] }).cases

test("the kite rule gives what the server's gives, case by case", () => {
  assert.ok(CASES.length >= 10)
  for (const c of CASES) assert.deepEqual(kite(c.wind_ms, c.gust_ms, c.kg, c.from, c.faces), c.expect, c.why)
})

test("a kite cell prints a range, a dash or off, and says it plainly", () => {
  assert.equal(kiteText({ state: "ok", small: 9, big: 11 }), "9-11")
  assert.equal(kiteText({ state: "ok", small: 8, big: 8 }), "8")
  assert.equal(kiteText({ state: "light", small: null, big: null }), "-")
  assert.equal(kiteText({ state: "strong", small: null, big: null }), "-")
  assert.equal(kiteText({ state: "offshore", small: 9, big: 11 }), "off")
  assert.equal(kiteText({ state: "unknown", small: null, big: null }), "")
  assert.equal(kiteSpoken({ state: "ok", small: 9, big: 11 }, 75), "kite 9 to 11 square metres for a 75 kg rider, a rule of thumb")
  assert.match(kiteSpoken({ state: "offshore", small: 9, big: 11 }, 75), /blows away from the beach/)
  assert.equal(toShore(300, 120), "offshore")
  assert.equal(toShore(null, 120), null)
})

test("the sea breeze cell's bar and words", () => {
  assert.deepEqual([breezeShare(2), breezeShare(1), breezeShare(0), breezeShare(null)], [1, 0.5, 0, 0])
  assert.equal(breezeSpoken(2), "sea breeze likely")
  assert.equal(breezeSpoken(null), "sea breeze can't be told")
})

// -- agree or differ, in the reader's unit ------------------------------------------------------------

test("the badge says the spread in the reader's own unit", () => {
  assert.equal(agreeText(AGREE, "ms"), "Models agree")
  assert.equal(agreeText(DIFFER, "ms"), "Models differ by 4 m/s")
  assert.equal(agreeText(DIFFER, "kn"), "Models differ by 7 kn")
  assert.equal(agreeText(DIFFER, "kmh"), "Models differ by 13 km/h")
  assert.equal(agreeText(DIFFER, "bft"), "Models differ by 1 Bft") // force 4 to force 5 either side of 8 m/s
  assert.equal(agreeText({ ...DIFFER, by: "temp", temp_c: 4.6 }, "ms"), "Models differ by 5 °C")
  assert.equal(agreeText({ ...DIFFER, by: "rain", rain_mm: 7.2 }, "ms"), "Models differ by 7 mm of rain")
  assert.equal(agreeText({ agree: null, by: null, models: 1, words: "One model only" }, "ms"), "One model only")
  assert.equal(agreeText(undefined, "ms"), null)
  assert.equal(windSpread({ ...DIFFER, wind_ms: 0.4, mean_wind_ms: 2 }, "bft"), "1 Bft")
})

test("the reasons behind the badge, said in full", () => {
  const why = agreeExplain(DIFFER, "kn", "Sat 5 Dec")
  assert.match(why, /^Sat 5 Dec: the four models differ most on the wind\./)
  assert.match(why, /the wind 7 kn apart on average \(most at 15:00, 12 kn\)/)
  assert.match(why, /rain over the day ECMWF 0 mm, GFS 0\.4 mm/)
  assert.match(why, /Under 4 kn of wind, 2 °C and 3 mm of rain apart, the badge says they agree\.$/)
  assert.match(agreeExplain(AGREE, "ms", "Sun 6 Dec"), /^Sun 6 Dec: the four models agree\./)
  assert.match(agreeExplain(undefined, "ms", "Fri 11 Dec"), /only one model reaches this day/)
  assert.ok(!/[–—]/.test(why)) // no en or em dash
})

// -- the rows ------------------------------------------------------------------------------------------

test("comparing, the wind, gusts, temperature and rain are a block of rows per model", () => {
  const s = spot()
  const plain = rowsFor(s, "ms")
  assert.ok(!plain.some((r) => r.key === "cmp" || r.key === "kite"))
  const rows = rowsFor(s, "ms", { compare: true })
  const cmp = rows.filter((r) => r.key === "cmp")
  assert.equal(cmp.length, 16)
  assert.deepEqual([...new Set(cmp.map((r) => r.quantity))], ["wind", "gust", "temp", "rain"])
  assert.equal(new Set(rows.map(rowKey)).size, rows.length) // every row has its own id
  assert.deepEqual(cmp.filter((r) => r.first).map((r) => r.model), ["ecmwf_ifs", "ecmwf_ifs", "ecmwf_ifs", "ecmwf_ifs"])
  assert.deepEqual([...new Set(cmp.filter((r) => r.mine).map((r) => r.model))], ["icon_eu"]) // the reader's own
  assert.ok(!rows.some((r) => r.key === "wind" || r.key === "gust" || r.key === "temp" || r.key === "rain"))
  // One model alone: no blocks.
  assert.ok(!rowsFor({ ...s, compare: { models: s.compare!.models.slice(0, 1), rows: {} } }, "ms", { compare: true }).some((r) => r.key === "cmp"))
})

test("the sport rows follow the gusts, the tide the sea", () => {
  const s = spot()
  const keys = rowsFor(s, "ms", { sport: true }).map((r) => r.key)
  assert.deepEqual(keys.slice(0, 5), ["arrow", "wind", "gust", "kite", "breeze"])
  assert.ok(keys.includes("tide") && keys.indexOf("tide") > keys.indexOf("wave_hp"))
  assert.ok(!rowsFor({ ...s, sport: null }, "ms", { sport: true }).some((r) => r.key === "kite"))
  assert.ok(!rowsFor({ ...s, tide: null }, "ms").some((r) => r.key === "tide"))
})

const row = (rows: RowDef[], id: string) => rows.find((r) => rowKey(r) === id)!

test("a compared model's cell prints its own value and says whose it is", () => {
  const s = spot()
  const rows = rowsFor(s, "ms", { compare: true, sport: true })
  assert.equal(cellText(row(rows, "cmp-wind-gfs_seamless"), s, 1, "ms"), "4.0")
  assert.equal(cellText(row(rows, "cmp-wind-ecmwf_ifs"), s, 4, "kn"), "19")
  assert.equal(cellText(row(rows, "cmp-rain-ecmwf_ifs"), s, 2, "ms"), "2.4")
  assert.equal(cellText(row(rows, "cmp-rain-gfs_seamless"), s, 2, "ms"), "") // under 0.1 mm
  assert.equal(cellText(row(rows, "cmp-wind-icon_eu"), s, 4, "ms"), "") // ICON-EU has ended
  assert.equal(cellSpoken(row(rows, "cmp-wind-icon_eu"), s, 0, "ms"), "Saturday 11:00, ICON-EU, your model, wind 8.0 metres a second from the south-east")
  assert.equal(cellSpoken(row(rows, "cmp-wind-icon_eu"), s, 4, "ms"), "Saturday 23:00, ICON-EU, your model, wind not given")
  assert.equal(cellSpoken(row(rows, "cmp-temp-gfs_seamless"), s, 0, "ms"), "Saturday 11:00, GFS, 16 °C")
})

test("the kite cell takes the rider's weight, and offshore wind is marked", () => {
  const s = spot()
  const k = row(rowsFor(s, "ms", { sport: true }), "kite")
  assert.equal(cellText(k, s, 0, "ms"), "9-11") // 8 m/s gusting 11 from the south-east, onshore
  assert.equal(cellText(k, s, 0, "ms", { kg: 95 }), "11-13")
  assert.equal(cellText(k, s, 1, "ms"), "off") // from the north-west at a beach facing south-east
  assert.equal(cellText(k, s, 2, "ms"), "-") // 4 m/s: too light
  assert.match(cellSpoken(k, s, 0, "ms", { kg: 60 }), /^Saturday 11:00, kite \d+ to \d+ square metres for a 60 kg rider, a rule of thumb$/)
  const b = row(rowsFor(s, "ms", { sport: true }), "breeze")
  assert.equal(cellSpoken(b, s, 0, "ms"), "Saturday 11:00, sea breeze likely. Sea breeze likely 11:00")
  assert.equal(cellSpoken(b, s, 4, "ms"), "Saturday 23:00, sea breeze can't be told. Sea breeze likely 11:00")
})

test("the tide cell's words, and the line under the table", () => {
  const s = spot()
  const tr = row(rowsFor(s, "ms"), "tide")
  assert.match(cellSpoken(tr, s, 1, "ms"), /^Saturday 14:00, sea level 0\.12 m above its mean, modelled, high water about 14:00$/)
  assert.equal(cellSpoken(tr, { ...s, columns: [col(9)] }, 0, "ms"), "Sunday 14:00, no tide modelled")
  assert.equal(tideLine(s.tide, t0),
    "Limassol tide gauge, 7.7 km away: 0.09 m above its mean at 10:50, rising. Next high water about 14:00, low water about 20:00 (modelled). About 0.24 m between low and high water.")
  assert.equal(tideLine({ gauge: null, none: "No tide gauge near enough: the nearest is Pomos, 20.8 km away." }, t0),
    "No tide gauge near enough: the nearest is Pomos, 20.8 km away.")
  assert.equal(tideLine({ ...s.tide!, latest: null, measured: [], error: "The Limassol tide gauge could not be read just now; try again in a few minutes." }, t0)!.split(". ")[0],
    "The Limassol tide gauge could not be read just now; try again in a few minutes")
  assert.equal(tideLine(null, t0), null)
})

test("the tide line is drawn between the model's hours", () => {
  const tide = spot().tide!
  assert.equal(tideAt(tide, t0), 0)
  assert.ok(Math.abs(tideAt(tide, t0 + 1.5 * H)! - (tide.ahead![1].m + tide.ahead![2].m) / 2) < 1e-9)
  assert.equal(tideAt(tide, t0 - H), null)
  assert.equal(tideMark(tide, t0 + 3 * H, 3)?.kind, "high")
  assert.equal(tideMark(tide, t0, 3), null)
  const pts = tidePoints(tide, t0, 3 * H)
  assert.deepEqual(pts.map((p) => p.x), [0, 1 / 3, 2 / 3, 1])
  assert.ok(tideScale(tide) >= 0.11 && tideScale({ gauge: null, ahead: [] }) === 0.05)
  assert.match(sparkPath(tide.measured!, 72, 18), /^M1\.0,[\d.]+ L[\d.]+,[\d.]+ L71\.0,[\d.]+$/)
})

// -- the day row in the grid's keyboard ---------------------------------------------------------------

test("the day headers are the grid's first row and move a day at a time", () => {
  const rows: GridRow[] = [{ kind: "days" }, { kind: "group", group: "wind" }, { kind: "row", row: { key: "wind", group: "wind", label: "Wind", short: "Wind" } }]
  const starts = [0, 2, 10]
  assert.equal(dayStartOf(starts, 5), 2)
  assert.deepEqual(move({ r: 0, c: 0 }, "ArrowRight", false, rows, 18, starts), { r: 0, c: 2 })
  assert.deepEqual(move({ r: 0, c: 5 }, "ArrowRight", false, rows, 18, starts), { r: 0, c: 10 })
  assert.deepEqual(move({ r: 0, c: 10 }, "ArrowRight", false, rows, 18, starts), { r: 0, c: 10 })
  assert.deepEqual(move({ r: 0, c: 5 }, "ArrowLeft", false, rows, 18, starts), { r: 0, c: 0 })
  assert.deepEqual(move({ r: 0, c: 5 }, "End", false, rows, 18, starts), { r: 0, c: 10 })
  assert.deepEqual(move({ r: 0, c: 5 }, "Home", false, rows, 18, starts), { r: 0, c: 0 })
  assert.deepEqual(move({ r: 0, c: 5 }, "ArrowDown", false, rows, 18, starts), { r: 1, c: 5 })
  assert.deepEqual(move({ r: 0, c: 5 }, "End", true, rows, 18, starts), { r: 2, c: 17 })
  assert.deepEqual(move({ r: 1, c: 5 }, "ArrowUp", false, rows, 18, starts), { r: 0, c: 5 })
  assert.equal(move({ r: 0, c: 5 }, "Enter", false, rows, 18, starts), null) // the header's own button opens the reasons
})

test("a day header says its badge, and the readout its reasons", () => {
  const s = spot()
  assert.equal(daySpoken(s, "2026-12-05", "ms"), "Saturday 5 Dec, sunrise 06:41, sunset 16:37. Models differ by 4 m/s. Enter explains")
  assert.match(dayLine(s, 0, "ms", true), /^Sat 5 Dec: the four models differ most on the wind\..* Sea breeze likely 11:00\.$/)
  assert.ok(!/Sea breeze/.test(dayLine(s, 0, "ms", false)))
})
