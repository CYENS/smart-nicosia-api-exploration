// Lines and numbers over the forecast: the isobars' step and frame (src/lib/forecast/line-rules.ts),
// the values' lattice, thinning and placement (label-rules.ts) and the measured stations' marks
// and keys (station-rules.ts). Every moment is given, never read from the machine's clock.
// Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  VALUE_LAYOUT, keepPoint, lapse, latticePoints, latticeStep, pxPerDegree, thinFlat, valueDecimals, valueText,
} from "../src/lib/forecast/label-rules.ts"
import {
  indexUrl, isobarNote, isobarStep, levelsInView, lineFrame, linesAt, linesModel, linesUrl, stampOf,
} from "../src/lib/forecast/line-rules.ts"
import {
  HIT_PX, QUIET_DOT_PX, crowdGap, declutter, markLabel, markLook, markOf, markText, nextMark, readingOrder, whenOf, type Station,
} from "../src/lib/forecast/station-rules.ts"

const H = 3600e3
const T0 = Date.UTC(2026, 11, 4, 0) // a run's first frame: 4 December 2026, 00:00 UTC
const CYPRUS: [number, number, number, number] = [31.5, 33.8, 35.2, 36.3]

// -- lines ---------------------------------------------------------------------------------------------

test("the lines on show are the nearest frame's, never between two, and none outside the run", () => {
  const times = [T0, T0 + H, T0 + 2 * H, T0 + 5 * H]
  assert.equal(lineFrame(times, T0 + 20 * 60e3), 0)
  assert.equal(lineFrame(times, T0 + 40 * 60e3), 1)
  assert.equal(lineFrame(times, T0 + 4 * H), 3, "a 3 hour step: nearer the later frame")
  assert.equal(lineFrame(times, T0 + 5 * H + 20 * 60e3), 3, "a little past the last frame still shows it")
  assert.equal(lineFrame(times, T0 + 7 * H), null)
  assert.equal(lineFrame(times, T0 - 2 * H), null)
})

test("a frame's lines are addressed by its UTC time, its model and its run", () => {
  assert.equal(stampOf(T0 + 12 * H), "20261204T1200Z")
  assert.equal(linesUrl(null, { domain: "cyprus", variable: "mslp", stamp: "20261204T1200Z", model: "ecmwf_ifs", run: "2026120400" }),
    "/api/fields/cyprus/lines/mslp/20261204T1200Z.json?model=ecmwf_ifs&run=2026120400")
  assert.equal(indexUrl(null, { domain: "cyprus", variable: "temp2m", model: "ecmwf_ifs", run: "2026120400" }),
    "/api/fields/cyprus/lines/temp2m.json?model=ecmwf_ifs&run=2026120400")
})

test("isobars are every 2 hPa, every 1 hPa when the view is flat, and the step holds near the edge", () => {
  assert.equal(linesAt(1015.2, 1021.9, 2), 3) // 1016, 1018, 1020
  assert.equal(isobarStep(1016, 1017), 1, "one line at 2 hPa: too flat")
  assert.equal(isobarStep(1014, 1018), 2, "1014, 1016, 1018 at 2 hPa is three: from 2 it stays 2...")
  assert.equal(isobarStep(1014, 1018, 1), 1, "...and from 1 it stays 1, so it doesn't flicker")
  assert.equal(isobarStep(1008, 1022, 1), 2, "a deep low: back to 2 hPa")
  assert.equal(isobarStep(null, null, 2), 2, "nothing in view keeps the step")
})

test("the pressure across the view is the lowest and highest isobar crossing it", () => {
  const iso = (level: number, lat: number) => ({
    properties: { kind: "isobar", level }, geometry: { type: "MultiLineString", coordinates: [[[31.5, lat], [35.2, lat]]] },
  })
  const features = [iso(1014, 34.4), iso(1015, 35.4), iso(1016, 36.2), { properties: { kind: "low", level: undefined }, geometry: { type: "Point", coordinates: [33, 35] } }]
  assert.deepEqual(levelsInView(features, [32, 34, 34, 35.5]), { lo: 1014, hi: 1015 })
  assert.deepEqual(levelsInView(features, [32, 35, 34, 36.3]), { lo: 1015, hi: 1016 }, "a straight line crossing the view counts")
  assert.equal(levelsInView(features, [32, 33.8, 34, 34.2]), null)
})

test("the isobars come from the field's model, else the reader's weather model, else the preferred one", () => {
  const models = ["ecmwf_ifs", "meteofrance_arpege_europe", "dwd_icon_eu_native"]
  const live = (id: string) => id !== "dwd_icon_eu_native"
  assert.equal(linesModel(models, live, "meteofrance_arpege_europe", null), "meteofrance_arpege_europe")
  assert.equal(linesModel(models, live, "ncep_gfs013", "meteofrance_arpege_europe"), "meteofrance_arpege_europe", "GFS's dataset has no pressure")
  assert.equal(linesModel(models, live, "cams_europe", null), "ecmwf_ifs")
  assert.equal(linesModel(models, live, "dwd_icon_eu_native", "dwd_icon_eu_native"), "ecmwf_ifs", "never a model without a run")
  assert.equal(isobarNote(2, null), "Isobars every 2 hPa")
  assert.equal(isobarNote(1, "ECMWF 9 km"), "Isobars every 1 hPa, from ECMWF 9 km")
})

// -- values on the map ---------------------------------------------------------------------------------------

test("the lattice thins as the map zooms out and its numbers stand about 90 px apart", () => {
  assert.equal(latticeStep(8, 90), 0.25)
  assert.equal(latticeStep(7, 90), 0.5)
  assert.equal(latticeStep(10, 90), 0.1)
  assert.equal(latticeStep(13, 90), 0.05, "never finer than the model's lattice")
  assert.equal(latticeStep(4, 90), 2)
  assert.equal(latticeStep(8, 110), 0.5, "sparser on a phone")
  for (const z of [6, 7, 8, 9, 10, 11]) {
    const s = latticeStep(z, 90)
    assert.ok(s * pxPerDegree(z) >= 90, `zoom ${z}: ${s} degree is ${(s * pxPerDegree(z)).toFixed(0)} px`)
  }
})

test("lattice points sit on whole multiples of the step inside the view and the domain", () => {
  const pts = latticePoints([32.1, 34.6, 32.9, 35.1], 0.25, CYPRUS)
  assert.deepEqual(pts.map((p) => p.lon).filter((v, i, a) => a.indexOf(v) === i), [32.25, 32.5, 32.75])
  assert.deepEqual(pts.map((p) => p.lat).filter((v, i, a) => a.indexOf(v) === i), [34.75, 35])
  const moved = latticePoints([32.2, 34.6, 33.0, 35.1], 0.25, CYPRUS)
  assert.ok(moved.some((p) => p.lon === 32.5 && p.lat === 35), "a point stays put as the map pans")
  assert.equal(latticePoints([20, 20, 21, 21], 0.25, CYPRUS).length, 0, "outside the domain nothing prints")
  assert.ok(latticePoints([0, 0, 90, 90], 0.05, [0, 0, 90, 90], 50).length === 50, "at most the cap")
})

test("a flat field leaves out every other number whose neighbours all say the same", () => {
  const grid = []
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) grid.push({ i, j, text: i === 3 ? "21" : "20" })
  const kept = thinFlat(grid)
  assert.ok(kept.length < grid.length)
  assert.ok(kept.some((l) => l.i === 1 && l.j === 1), "the light squares stay")
  assert.ok(!kept.some((l) => l.i === 1 && l.j === 2), "a dark square surrounded by 20s goes")
  assert.ok(kept.some((l) => l.i === 3 && l.j === 2), "a 21 next to the 20s stays")
  assert.equal(thinFlat([{ i: 0, j: 1, text: "5" }]).length, 1, "a number with no neighbours stays")
})

test("a sea layer prints over the sea only, and nothing prints where the model has no data", () => {
  assert.ok(keepPoint(true, true, false))
  assert.ok(!keepPoint(true, true, true), "on land")
  assert.ok(!keepPoint(true, false, false), "outside the model")
  assert.ok(keepPoint(false, true, true), "the air prints over land too")
  assert.ok(keepPoint(true, true, null), "the land mask not read: the model's coverage decides")
})

test("numbers print in the reader's unit at the legend's precision, finer when the view is flat", () => {
  assert.equal(valueText(21.46, "c", valueDecimals("c", 12)), "21")
  assert.equal(valueText(19.46, "c", valueDecimals("c", 1.8)), "19.5")
  assert.equal(valueText(-3.4, "c", 0), "−3", "a true minus sign")
  assert.equal(valueText(-0.2, "c", 0), "0", "no minus zero")
  assert.equal(valueText(10, "kn", valueDecimals("kn", 8)), "19")
  assert.equal(valueText(10, "kmh", 0), "36")
  assert.equal(valueText(10, "bft", valueDecimals("bft", 1)), "5")
  assert.equal(valueText(1.24, "m", valueDecimals("m", 2)), "1.2", "waves to a tenth")
  assert.equal(valueText(0.4, "mmh", valueDecimals("mmh", 5)), "0.4")
  assert.equal(valueText(45.94, "mm", valueDecimals("mm", 40)), "46", "10 mm and more in whole millimetres")
  assert.equal(valueText(42, "jkg", valueDecimals("jkg", 1)), "42")
})

test("a printed temperature is moved to the ground's height over land, as the server moves it", () => {
  assert.ok(Math.abs(lapse(10, 500, 1500, true) - 3.5) < 1e-9)
  assert.equal(lapse(10, 500, 1500, false), 10, "never at sea")
  assert.equal(lapse(10, null, 1500, true), 10, "without the model's ground, as it is")
})

test("values never cover a place name or one another", () => {
  assert.equal(VALUE_LAYOUT["icon-allow-overlap"], false)
  assert.equal(VALUE_LAYOUT["icon-ignore-placement"], false)
})

// -- the measured stations -----------------------------------------------------------------------------------

const station = (id: string, lon: number, lat: number, readings: Station["readings"] = {}): Station => ({
  id, name: id.replace("met-", ""), lon, lat, known: Object.keys(readings).length > 0, readings, age_min: 10,
})

test("a station's mark says its temperature and points its arrow where the wind goes", () => {
  const m = markOf(station("met-LARNACA", 33.6, 34.9, { temperature_c: { value: 14.24 }, wind_ms: { value: 5.1 }, wind_from_deg: { value: 225 } }))
  assert.equal(m.toward, 45, "a south-westerly blows toward the north-east")
  assert.deepEqual(markText(m, "ms", false), { temp: "14°", wind: null })
  assert.deepEqual(markText(m, "kn", true), { temp: "14°", wind: "9.9" })
  assert.deepEqual(markText(m, "kmh", true), { temp: "14°", wind: "18" })
  assert.deepEqual(markText(m, "ms", true), { temp: "14°", wind: "5.1" })
  assert.equal(markLabel(m, "ms", "live"), "LARNACA, weather station: measured 14.2 °C, wind 5.1 m/s from the south-west, 10 minutes ago. Open the station")
  assert.match(markLabel(m, "ms", "future"), /Not measured yet/)
  const then = markOf(station("met-PAPHOS", 32.5, 34.7, { temperature_c: { value: 11, as_of: "2026-12-03T06:20" } }))
  assert.equal(markLabel(then, "ms", "past"), "PAPHOS, weather station: measured 11.0 °C at 06:20. Open the station")
  const calm = markOf(station("met-X", 33, 35, { wind_ms: { value: 0.1 }, wind_from_deg: { value: 90 } }))
  assert.equal(calm.toward, null, "no arrow in a calm")
  assert.match(markLabel(markOf(station("met-Y", 33, 35)), "ms", "past"), /nothing measured then/)
})

test("the moment is live, past or future, given the clock's own now", () => {
  const now = T0 + 10 * H
  assert.equal(whenOf(null, now), "live")
  assert.equal(whenOf(now + 60e3, now), "live", "the clock a minute off now is still now")
  assert.equal(whenOf(now - 3 * H, now), "past")
  assert.equal(whenOf(now + 3 * H, now), "future")
})

test("a mark with a measurement keeps its disc; with none (the future) it is a small quiet dot", () => {
  const measured = markOf(station("met-LARNACA", 33.6, 34.9, { temperature_c: { value: 14 }, wind_ms: { value: 5 }, wind_from_deg: { value: 225 } }))
  const silent = markOf(station("met-X", 33, 35))
  assert.equal(markLook(measured, "live"), "full")
  assert.equal(markLook(measured, "past"), "full", "a past reading stays as it is")
  assert.equal(markLook(measured, "future"), "quiet", "nobody has measured the future")
  assert.equal(markLook(silent, "live"), "quiet", "nothing measured: nothing to draw a disc for")
  assert.ok(QUIET_DOT_PX <= 8 && HIT_PX >= 24, "a small dot, a hit area of 24 px or more")
  assert.equal(crowdGap(["quiet", "quiet"]), HIT_PX + 2, "dots crowd only as far as their hit areas")
  assert.equal(crowdGap(["quiet", "full"]), 36)
})

test("crowded marks keep those with a reading, each at least the gap from the next", () => {
  const kept = declutter([
    { id: "a", x: 0, y: 0, priority: 0 }, { id: "b", x: 10, y: 0, priority: 2 }, { id: "c", x: 100, y: 0, priority: 0 },
  ], 36)
  assert.deepEqual([...kept].sort(), ["b", "c"])
})

test("arrow keys go to the nearest mark that way, Home and End west to east", () => {
  const marks = [{ id: "w", x: 0, y: 50 }, { id: "c", x: 100, y: 50 }, { id: "e", x: 200, y: 60 }, { id: "n", x: 110, y: 0 }, { id: "far", x: 400, y: 50 }]
  assert.equal(nextMark(marks, "c", "right"), "e")
  assert.equal(nextMark(marks, "c", "left"), "w")
  assert.equal(nextMark(marks, "c", "up"), "n")
  assert.equal(nextMark(marks, "c", "down"), null)
  assert.equal(nextMark(marks, "gone", "right"), "w", "from a mark no longer there: the first")
  assert.deepEqual(readingOrder([{ lon: 34, lat: 35 }, { lon: 32, lat: 35 }, { lon: 32, lat: 35.5 }]).map((m) => [m.lon, m.lat]), [[32, 35.5], [32, 35], [34, 35]])
})
