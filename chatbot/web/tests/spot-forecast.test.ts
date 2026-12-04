import assert from "node:assert/strict"
import { test } from "node:test"

import { legendBoxes, rampFor } from "../src/lib/forecast/ramps.ts"
import { boxFor, cellFill, contrast, over, stepColor } from "../src/lib/forecast/spot/ramps.ts"
import {
  cellSpoken, cellText, columnAt, compass, dayMiddle, dayStarts, downwind, gusty, instantOfWallMs, move, rainShare,
  rowsFor, skyKind, wallToMs, windText, xOf, COL_W_WIDE, type GridRow, type RowDef,
} from "../src/lib/forecast/spot/table.ts"
import type { SpotColumn, SpotForecast } from "../src/lib/forecast/spot/types.ts"

const H = 3600e3
const t0 = Date.parse("2026-12-04T11:00:00+02:00")

function col(k: number, span: 1 | 3 = 3, night = false): SpotColumn {
  const ms = t0 + k * span * H
  const wall = new Date(ms + 2 * H).toISOString().slice(0, 16)
  return { t: wall, ms, span_h: span, night, day: wall.slice(0, 10) }
}

function spot(): SpotForecast {
  const columns = [col(0), col(1), col(2, 3, true), col(3, 3, true), col(4, 3, true), col(5, 3, true), col(6, 3, true)]
  const n = columns.length
  const fill = (v: number | null) => Array.from({ length: n }, () => v)
  return {
    id: "fc-34.75690-32.41480", lat: 34.7569, lon: 32.4148, name: "Over Paphos", place: "Paphos", kind: "point",
    at_sea: false, shore: false, coastal: true, coast_km: 0.2, height_m: 5, height_from: "terrain",
    model: { id: "ecmwf_ifs", label: "ECMWF 9 km", name: "ECMWF IFS", grid_km: 9, steps: "", ground_m: 110, ends: "2026-12-10T23:00" },
    models: [], step: 3, now: "2026-12-04T12:10", fetched_at: null, columns,
    days: [
      { date: "2026-12-04", label: "Fri 4 Dec", columns: 5, water_c: 20.6, sunrise: "06:40", sunset: "16:37", daylight_h: 9.9,
        moon: { phase: 0.86, lit: 0.19, name: "Waning crescent", moonrise: "02:15", moonset: "13:35" } },
      { date: "2026-12-05", label: "Sat 5 Dec", columns: 2, water_c: 20.4, sunrise: "06:41", sunset: "16:37", daylight_h: 9.9,
        moon: { phase: 0.89, lit: 0.12, name: "Waning crescent", moonrise: "03:17", moonset: "14:01" } },
    ],
    rows: {
      wind: [4.2, 9.1, 12.4, null, 0.4, 6, 7], gust: [7, 14, 15, null, 1, 8, 12], wind_dir: [315, 300, 270, null, 0, 90, 180],
      temp: [16.4, 15, 12, 11, 10, 9, 8], feels: fill(14), dew: fill(9), humidity: fill(70), pressure: fill(1015),
      cloud: fill(40), cloud_low: fill(10), cloud_mid: fill(20), cloud_high: fill(30), rain: [0, 0.04, 0.6, 12, null, 0, 0],
      rain_chance: fill(null), snow: fill(0), code: [1, 2, 61, 95, 3, 0, 0], visibility: fill(20000),
      wave_h: [1.2, 1.1, 1, 0.9, 0.8, null, null], wave_dir: fill(250), wave_t: fill(6), wind_wave_h: fill(0.4),
      swell_h: fill(0.6), swell_dir: fill(260), swell_t: fill(8), sst: fill(20.6),
      uv: fill(2), dust: fill(30), pm10: fill(40), pm2_5: fill(12),
    },
    ends: "2026-12-10T23:00", has: { sea: true, air: true }, notes: [], sea: { grid: [34.79, 32.37], km: 4.9 },
    air: { grid: [34.8, 32.4] }, station: null, empty: false, upstream: { requests: 0, calls: 0, read: [] }, sources: [],
  }
}

const row = (key: RowDef["key"]) => rowsFor(spot(), "ms").find((r) => r.key === key)!

test("a cell takes the map legend's box for its value, so the two agree", () => {
  for (const id of ["wind", "temperature", "waves", "uv", "dust", "pm10", "sea_temp"] as const) {
    const boxes = legendBoxes(rampFor(id))
    for (const [k, b] of boxes.entries()) {
      const v = b.to !== null ? (b.v + b.to) / 2 : b.v + 0.001
      if (boxes[k + 1] && v >= boxes[k + 1].v) continue
      const box = boxFor(id, v)
      if (b.alpha <= 0.02) assert.equal(box, null)
      else assert.equal(box?.color, b.color, `${id} at ${v}`)
    }
  }
})

test("calm, dry and clean are clear, and the colour blind set is the map's too", () => {
  assert.equal(cellFill("wind", 0.6), null)
  assert.equal(cellFill("wind", null), null)
  assert.equal(cellFill("dust", 5), null)
  assert.notEqual(cellFill("temperature", -40), null) // colder than the legend: its coldest box
  const cb = boxFor("wind", 9, true)!
  assert.equal(cb.color, legendBoxes(rampFor("wind", true)).find((b) => b.v === 8)!.color)
  assert.ok(stepColor("rain", 3)?.startsWith("rgb("))
})

test("text on every cell keeps its contrast over the console", () => {
  for (const id of ["wind", "temperature", "uv", "dust", "pm10", "sea_temp"] as const) {
    for (const b of legendBoxes(rampFor(id))) {
      if (b.alpha <= 0.02) continue
      const f = cellFill(id, b.v)!
      const seen = over(b.color, b.alpha)
      const n = parseInt(f.color.slice(1), 16)
      const ink: [number, number, number] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      assert.ok(contrast(seen, ink) >= 4.5, `${id} ${b.v}: ${contrast(seen, ink).toFixed(2)}`)
    }
  }
})

test("wind in the workspace's units", () => {
  assert.equal(windText(4.24, "ms"), "4.2")
  assert.equal(windText(12.4, "ms"), "12")
  assert.equal(windText(5, "kn"), "9.7")
  assert.equal(windText(5, "kmh"), "18")
  assert.equal(windText(5.5, "bft"), "4")
  assert.equal(windText(null, "ms"), "")
})

test("five days of 3 hour columns fit the wide view at 1440 px", () => {
  assert.ok(76 + 40 * COL_W_WIDE[3] <= 1440 - 32)
})

test("arrows point downwind and directions are told in words", () => {
  assert.equal(downwind(315), 135)
  assert.equal(compass(315), "north-west")
  assert.equal(compass(359), "north")
  assert.equal(compass(-45), "north-west")
})

test("cells print their figures and say them in words", () => {
  const s = spot()
  assert.equal(cellText(row("wind"), s, 0, "ms"), "4.2")
  assert.equal(cellText(row("rain"), s, 1, "ms"), "") // under 0.1 mm: blank
  assert.equal(cellText(row("rain"), s, 2, "ms"), "0.6")
  assert.equal(cellText(row("rain"), s, 3, "ms"), "12")
  assert.equal(cellText(row("wave_hp"), s, 0, "ms"), "1.2\n6")
  assert.equal(cellText(row("water"), s, 0, "ms"), "") // once a day, in the day's middle column
  assert.equal(cellText(row("water"), s, dayMiddle(s.columns, 0), "ms"), "20.6")
  assert.equal(cellSpoken(row("wind"), s, 0, "ms"), "Friday 11:00, wind 4.2 metres a second from the north-west, gusts 7.0")
  assert.equal(cellSpoken(row("wind"), s, 0, "bft"), "Friday 11:00, wind force 3 from the north-west, gusts 4")
  assert.equal(cellText(row("temp"), s, 4, "ms"), "10")
  assert.equal(cellSpoken(row("arrow"), s, 0, "ms"), "Friday 11:00, wind from the north-west, 315°")
  assert.equal(cellSpoken(row("wind"), s, 3, "ms"), "Friday 20:00, wind not given by ECMWF 9 km")
  assert.equal(cellSpoken(row("rain"), s, 2, "ms"), "Friday 17:00, rain 0.6 mm in the 3 hours before")
  assert.equal(cellSpoken(row("waves"), s, 5, "ms"), "Saturday 02:00, no wave forecast")
  assert.equal(cellSpoken(row("moon"), s, 0, "ms"), "Friday, waning crescent, 19% lit, rises 02:15, sets 13:35")
})

test("the rows follow what the spot has", () => {
  const s = spot()
  const keys = rowsFor(s, "kn").map((r) => r.key)
  assert.ok(keys.includes("waves") && keys.includes("water") && keys.includes("uv"))
  assert.ok(!keys.includes("chance") && !keys.includes("snow")) // no model gave them
  assert.equal(rowsFor(s, "kn").find((r) => r.key === "wind")!.unit, "kn")
  const inland = rowsFor({ ...s, has: { sea: false, air: false } }, "ms").map((r) => r.key)
  assert.ok(!inland.includes("waves") && !inland.includes("water") && !inland.includes("uv"))
})

test("gusts, rain bars and the sky", () => {
  assert.ok(gusty(6, 10))
  assert.ok(!gusty(6, 8))
  assert.ok(!gusty(1, 3)) // a calm with a puff isn't marked
  assert.equal(rainShare(0.05), 0)
  assert.ok(rainShare(1) > 0.3 && rainShare(1) < rainShare(5))
  assert.equal(rainShare(50), 1)
  assert.equal(skyKind(95, 100), "thunder")
  assert.equal(skyKind(61, 90), "rain")
  assert.equal(skyKind(1, 10), "clear")
  assert.equal(skyKind(null, 90), "cloudy")
})

test("now and the clock's moment fall in the right column", () => {
  const s = spot()
  assert.equal(columnAt(s.columns, t0 - 1), null)
  assert.equal(columnAt(s.columns, t0 + 70 * 60e3), 0)
  assert.equal(columnAt(s.columns, t0 + 3 * H), 1)
  assert.equal(columnAt(s.columns, t0 + 7 * 3 * H), null) // past the last column's span
  assert.equal(xOf(s.columns, t0), 0)
  assert.equal(xOf(s.columns, t0 + 1.5 * H), 20) // halfway across a 40 px column
  assert.deepEqual(dayStarts(s.columns), [0, 5])
})

test("wall times and instants", () => {
  assert.equal(wallToMs("2026-12-04T13:00"), Date.parse("2026-12-04T13:00:00+02:00"))
  assert.equal(wallToMs("2026-07-04T13:00"), Date.parse("2026-07-04T13:00:00+03:00")) // summer time
  // A chart's _t is the wall time read as browser-local ms.
  assert.equal(instantOfWallMs(Date.parse("2026-12-04T13:00")), Date.parse("2026-12-04T13:00:00+02:00"))
})

test("the keyboard moves through the grid as WAI-ARIA's grid pattern says", () => {
  const rows: GridRow[] = [{ kind: "group", group: "wind" }, { kind: "row", row: row("wind") }, { kind: "row", row: row("gust") }]
  const starts = [0, 5]
  assert.deepEqual(move({ r: 1, c: 0 }, "ArrowRight", false, rows, 7, starts), { r: 1, c: 1 })
  assert.deepEqual(move({ r: 1, c: 6 }, "ArrowRight", false, rows, 7, starts), { r: 1, c: 6 })
  assert.deepEqual(move({ r: 1, c: 0 }, "ArrowLeft", false, rows, 7, starts), { r: 1, c: 0 })
  assert.deepEqual(move({ r: 1, c: 3 }, "ArrowUp", false, rows, 7, starts), { r: 0, c: 3 }) // the group's row keeps the column
  assert.deepEqual(move({ r: 0, c: 3 }, "ArrowDown", false, rows, 7, starts), { r: 1, c: 3 })
  assert.deepEqual(move({ r: 2, c: 3 }, "Home", false, rows, 7, starts), { r: 2, c: 0 })
  assert.deepEqual(move({ r: 2, c: 3 }, "End", false, rows, 7, starts), { r: 2, c: 6 })
  assert.deepEqual(move({ r: 2, c: 3 }, "Home", true, rows, 7, starts), { r: 0, c: 0 })
  assert.deepEqual(move({ r: 1, c: 1 }, "PageDown", false, rows, 7, starts), { r: 1, c: 5 })
  assert.deepEqual(move({ r: 1, c: 5 }, "PageDown", false, rows, 7, starts), { r: 1, c: 6 })
  assert.deepEqual(move({ r: 1, c: 6 }, "PageUp", false, rows, 7, starts), { r: 1, c: 5 })
  assert.deepEqual(move({ r: 1, c: 5 }, "PageUp", false, rows, 7, starts), { r: 1, c: 0 })
  assert.equal(move({ r: 1, c: 1 }, "x", false, rows, 7, starts), null)
})
