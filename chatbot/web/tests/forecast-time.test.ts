// The forecast's time (src/lib/forecast/time.ts), units (units.ts) and catalogue reader
// (catalog.ts). Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { domainFor, instant, readCatalog, runKeyOf, stripUrl } from "../src/lib/forecast/catalog.ts"
import {
  accumulate, dayOrder, finestStep, frameIndex, framePosition, framesOfDay, positionAt, runDays, runMarks, stepAt, stepFrom,
  stepRuns, timesFromSteps, utcDay,
} from "../src/lib/forecast/time.ts"
import { LAYERS, lacksLayer, lacksOption, listWords, modelGives } from "../src/lib/forecast/layers.ts"
import { beaufort, convert, fmtValue, fmtWithUnit, fromDirection, toBase } from "../src/lib/forecast/units.ts"

const H = 3600e3
const T0 = Date.parse("2026-12-04T00:00:00Z")
// An ECMWF-like run: hourly for 90 hours, then 3 hourly to 144, then 6 hourly to 240.
const RUN = timesFromSteps([
  { from: T0, everyH: 1 }, { from: T0 + 90 * H, everyH: 3 }, { from: T0 + 144 * H, everyH: 6 },
], T0 + 240 * H)

test("the run's times follow its steps and stop at its last hour", () => {
  assert.equal(RUN[0], T0)
  assert.equal(RUN[90], T0 + 90 * H)
  assert.equal(RUN[91], T0 + 93 * H)
  assert.equal(RUN[RUN.length - 1], T0 + 240 * H)
  assert.deepEqual(stepRuns(RUN).map((r) => r.everyH), [1, 3, 6])
})

test("the clock's moment sits between the two frames either side, mixed by how far along it is", () => {
  const p = framePosition(RUN, T0 + 5.25 * H)!
  assert.deepEqual([p.a, p.b], [5, 6])
  assert.ok(Math.abs(p.w - 0.25) < 1e-9)
  // Across a 3 hour step the mix is by the real step.
  const q = framePosition(RUN, T0 + 91.5 * H)!
  assert.equal(RUN[q.a], T0 + 90 * H)
  assert.equal(RUN[q.b], T0 + 93 * H)
  assert.ok(Math.abs(q.w - 0.5) < 1e-9)
  assert.equal(frameIndex(q), q.a + 0.5)
  assert.deepEqual(positionAt(frameIndex(q), RUN.length), q)
})

test("outside the run's hours the moment is unknown, never stretched", () => {
  assert.equal(framePosition(RUN, T0 - 2 * H), null)
  assert.equal(framePosition(RUN, T0 + 241 * H), null)
  assert.deepEqual(framePosition(RUN, T0 + 240 * H), { a: RUN.length - 1, b: RUN.length - 1, w: 0 })
  // A little either side counts as the end when asked.
  assert.ok(framePosition(RUN, T0 - 10 * 60e3, 15 * 60e3))
  assert.equal(stepAt(RUN, T0 + 10 * H), 1)
  assert.equal(stepAt(RUN, T0 + 100 * H), 3)
  assert.equal(stepAt(RUN, T0 + 300 * H), null)
})

test("strips are cut by UTC day, so a day never has 23 or 25 hours at the clock change", () => {
  const days = runDays(RUN)
  assert.equal(days[0], "2026-12-04")
  assert.equal(framesOfDay(RUN, "2026-12-04").length, 24)
  assert.equal(framesOfDay(RUN, "2026-12-08").length, 8, "3 hourly on the fifth day")
  assert.equal(utcDay(Date.parse("2027-03-28T01:30:00Z")), "2027-03-28")
  // Across the spring change in Nicosia a UTC day still holds 24 hours.
  const spring = timesFromSteps([{ from: Date.parse("2027-03-28T00:00:00Z"), everyH: 1 }], Date.parse("2027-03-28T23:00:00Z"))
  assert.equal(framesOfDay(spring, "2027-03-28").length, 24)
})

test("the day around the clock's moment comes first, then the rest outward", () => {
  const days = runDays(RUN)
  const order = dayOrder(days, Date.parse("2026-12-06T12:00:00Z"))
  assert.deepEqual(order.slice(0, 2), ["2026-12-06", "2026-12-07"])
  assert.equal(order.length, days.length)
  assert.equal(new Set(order).size, days.length)
  // Early in the UTC day the day before comes with it, for a blend across midnight.
  assert.ok(dayOrder(days, Date.parse("2026-12-06T01:00:00Z")).slice(0, 3).includes("2026-12-05"))
})

test("the clock steps on the model's grid: 1 hour or 3 hours", () => {
  assert.equal(stepFrom(T0 + 10 * H, H, 1), T0 + 11 * H)
  assert.equal(stepFrom(T0 + 10.25 * H, H, 1), T0 + 11 * H, "a quarter past goes to the next hour")
  assert.equal(stepFrom(T0 + 10.25 * H, H, -1), T0 + 10 * H, "and back to this one")
  assert.equal(stepFrom(T0 + 10 * H, 3 * H, 1), T0 + 12 * H, "3 hourly steps land on the model's 3 hours")
})

test("the track marks the run, where its steps coarsen and where it ends", () => {
  const marks = runMarks(T0, RUN)
  assert.deepEqual(marks.map((m) => m.kind), ["run", "coarser", "coarser", "end"])
  assert.equal(marks[1].t, T0 + 90 * H)
  assert.equal(marks[1].everyH, 3)
  assert.equal(marks[3].t, T0 + 240 * H)
})

test("rain adds up over a range, part steps in proportion, missing frames said", () => {
  const times = [T0 + H, T0 + 2 * H, T0 + 3 * H, T0 + 6 * H]
  const f = (v: number) => new Float32Array([v, v * 2])
  const { total, missing, counted } = accumulate(times, [f(1), f(2), null, f(3)], T0, T0 + 6 * H, 2)
  assert.deepEqual([...total], [6, 12])
  assert.equal(missing, 1)
  assert.equal(counted, 3)
  // Half of the 3 hour step from 3 to 6 h.
  const half = accumulate(times, [f(1), f(2), f(4), f(3)], T0 + 2 * H, T0 + 4.5 * H, 2)
  assert.ok(Math.abs(half.total[0] - (2 * 0 + 4 + 1.5)) < 1e-6)
})

test("wind in m/s, knots, km/h and Beaufort", () => {
  assert.ok(Math.abs(convert(10, "kn") - 19.43844) < 1e-6)
  assert.equal(convert(10, "kmh"), 36)
  assert.equal(beaufort(0.3), 0)
  assert.equal(beaufort(5), 3)
  assert.equal(beaufort(10), 5)
  assert.equal(beaufort(40), 12)
  assert.ok(Math.abs(toBase(convert(7, "kn"), "kn") - 7) < 1e-9)
  assert.equal(fmtWithUnit(6.43, "ms", { fine: true }), "6.4 m/s")
  assert.equal(fmtWithUnit(6.43, "kn"), "12 kn")
  assert.equal(fmtWithUnit(9, "bft"), "Force 5")
  assert.equal(fmtValue(-3.4, "c"), "−3", "a true minus sign")
  assert.equal(fmtValue(-0.2, "c"), "0", "no minus zero")
  assert.equal(fmtValue(0.34, "mmh"), "0.3")
  // A wind blowing towards the south comes from the north.
  assert.ok(Math.abs(fromDirection(0, -5) - 0) < 1e-9)
  assert.ok(Math.abs(fromDirection(-5, 0) - 90) < 1e-9, "blowing west, from the east")
})

test("the catalogue is read in the contract's shape", () => {
  const c = readCatalog({
    domains: { cyprus: { bbox: [31.8, 34.0, 35.0, 36.0], nx: 65, ny: 41, step_deg: 0.05 } },
    variables: [
      { id: "temp2m", label: "Temperature", unit: "°C", kind: "scalar", unscale: { offset: -20, scale: 0.25 }, mask: null, downscale: "lapse_rate", models: ["icon_eu", "ecmwf_ifs"] },
      { id: "wind10m", label: "Wind", unit: "m/s", kind: "vector", unscale: { offset: -40, scale: 0.3137 }, mask: null },
      { id: "waves", label: "Waves", unit: "m", kind: "scalar+direction", mask: "sea", models: ["ewam"] },
    ],
    runs: {
      icon_eu: { run: "2026-12-04T00:00Z", fetched: "2026-12-04T05:12+02:00", first: "2026-12-04T00:00Z", last: "2026-12-09T00:00Z", steps: [{ from: "2026-12-04T00:00Z", every_h: 1 }] },
      ecmwf_ifs: { run: "2026-12-04T06:00Z", times: ["2026-12-04T06:00Z", "2026-12-04T07:00Z"] },
      ewam: { run: "2026-12-04T00:00Z", times: ["2026-12-04T00:00Z"], group: "marine" },
    },
    static: { terrain: "/api/fields/static/cyprus_terrain.png", land: "/api/fields/static/cyprus_land.png" },
  })
  assert.equal(c.domains.cyprus.nx, 65)
  assert.ok(c.domains.cyprus.northFirst)
  const t = c.variables.find((v) => v.id === "temp2m")!
  assert.equal(t.offset, -20)
  assert.equal(t.scale, 0.25)
  assert.equal(c.variables.find((v) => v.id === "wind10m")!.kind, "vector")
  assert.equal(c.variables.find((v) => v.id === "waves")!.kind, "scalar+direction")
  const icon = c.models.find((m) => m.id === "icon_eu")!
  assert.equal(icon.times.length, 5 * 24 + 1)
  assert.equal(icon.name, "ICON-EU")
  assert.equal(icon.runKey, "2026120400")
  assert.equal(c.models.find((m) => m.id === "ewam")!.group, "marine")
  // A variable that names no models has every weather model.
  assert.deepEqual(c.variables.find((v) => v.id === "wind10m")!.models.sort(), ["ecmwf_ifs", "icon_eu"])
  assert.equal(c.land, "/api/fields/static/cyprus_land.png")
  assert.equal(stripUrl("cyprus", "temp2m", "2026-12-04", icon), "/api/fields/cyprus/temp2m/2026-12-04.png?model=icon_eu&run=2026120400")
  assert.equal(instant("2026120406"), Date.parse("2026-12-04T06:00:00Z"))
  assert.equal(runKeyOf(Date.parse("2026-12-04T06:00:00Z")), "2026120406")
})

test("a model kept on a finer lattice is drawn on it, and every other model on the variable's", () => {
  // As the server writes it: the Department's WRF on the 0.02 degree lattice over the same box.
  const c = readCatalog({
    domains: {
      cyprus: { bbox: [31.5, 33.8, 35.2, 36.3], nx: 75, ny: 51, step_deg: 0.05 },
      cyprus_2km: { bbox: [31.5, 33.8, 35.2, 36.3], nx: 186, ny: 126, step_deg: 0.02 },
    },
    variables: [{ id: "temp2m", label: "Temperature", unit: "°C", kind: "scalar", unscale: { offset: -25, scale: 0.3 }, models: ["ecmwf_ifs", "dom_wrf"] }],
    models: [
      { id: "ecmwf_ifs", label: "ECMWF IFS 9 km", short: "ECMWF 9 km", kind: "atmosphere", lattice: "cyprus", run: { id: "2026120500", init: "2026-12-05T00:00Z", days: [{ day: "2026-12-05", frames: ["2026-12-05T00:00Z", "2026-12-05T01:00Z"] }] } },
      { id: "dom_wrf", label: "Cyprus Department of Meteorology WRF 2.5 km", short: "Cyprus Met WRF 2.5 km", kind: "atmosphere", lattice: "cyprus_2km", source: "model_dom_wrf",
        run: { id: "2026120500", init: "2026-12-05T00:00Z", days: [{ day: "2026-12-05", frames: ["2026-12-05T00:00Z", "2026-12-05T03:00Z", "2026-12-05T06:00Z"] }] } },
    ],
  })
  assert.equal(Object.keys(c.domains)[0], "cyprus", "the island's lattice stays first")
  const t = c.variables[0]
  const wrf = c.models.find((m) => m.id === "dom_wrf")!
  const ecmwf = c.models.find((m) => m.id === "ecmwf_ifs")!
  assert.equal(wrf.short, "Cyprus Met WRF 2.5 km")
  assert.equal(wrf.grid, "2.5 km")
  assert.equal(wrf.name, "Cyprus Department of Meteorology WRF")
  assert.equal(wrf.source, "model_dom_wrf")
  assert.deepEqual(wrf.times.map((x) => (x - wrf.times[0]) / 3600e3), [0, 3, 6], "every 3 hours, as the run has them")
  assert.equal(domainFor(c, t, wrf)!.id, "cyprus_2km")
  assert.equal(domainFor(c, t, wrf)!.nx, 186)
  assert.equal(domainFor(c, t, ecmwf)!.id, "cyprus")
  assert.equal(domainFor(c, t, null)!.id, "cyprus")
  // A lattice the catalogue doesn't list falls back to the variable's.
  assert.equal(domainFor(c, t, { domain: "elsewhere" })!.id, "cyprus")
  assert.equal(stripUrl(domainFor(c, t, wrf)!.id, "temp2m", "2026-12-05", wrf), "/api/fields/cyprus_2km/temp2m/2026-12-05.png?model=dom_wrf&run=2026120500")
})

test("the clock never steps finer than the model's frames", () => {
  const h = 3600e3, t0 = Date.parse("2026-12-05T00:00:00Z")
  const wrf = Array.from({ length: 41 }, (_, i) => t0 + i * 3 * h) // every 3 hours to 120 hours
  const ecmwf = [...Array.from({ length: 91 }, (_, i) => t0 + i * h), t0 + 93 * h, t0 + 96 * h]
  assert.equal(finestStep(wrf), 3)
  assert.equal(finestStep(ecmwf), 1)
  assert.equal(finestStep([t0]), 1, "a single frame has no step: the reader's own")
  assert.equal(finestStep([]), 1)
  assert.deepEqual(runMarks(t0, wrf).map((m) => m.kind), ["run", "end"], "no coarser mark for a model 3 hourly throughout")
})

test("what a model lacks is said before the layer is picked, and what it gives", () => {
  // The variables as the catalogue lists them, each with the models that have it.
  const variables = [
    { id: "wind10m", models: ["ecmwf_ifs", "dom_wrf"] }, { id: "gust10m", models: ["ecmwf_ifs"] },
    { id: "temp2m", models: ["ecmwf_ifs", "dom_wrf"] }, { id: "feels2m", models: ["ecmwf_ifs"] },
    { id: "precip", models: ["ecmwf_ifs", "dom_wrf"] }, { id: "cloud", models: ["ecmwf_ifs"] },
    { id: "cloud_low", models: ["ecmwf_ifs"] }, { id: "cape", models: ["ecmwf_ifs"] },
    { id: "mslp", models: ["ecmwf_ifs", "dom_wrf"] }, { id: "wave_height", models: ["dwd_ewam"] },
  ]
  const layer = (id: string) => LAYERS.find((l) => l.id === id)!
  assert.ok(lacksLayer(layer("clouds"), variables, "dom_wrf"), "every cloud option is missing from the WRF")
  assert.ok(lacksLayer(layer("thunder"), variables, "dom_wrf"))
  assert.ok(!lacksLayer(layer("wind"), variables, "dom_wrf"), "it has the wind at 10 m, though not the gusts")
  assert.ok(!lacksLayer(layer("clouds"), variables, "ecmwf_ifs"))
  assert.ok(!lacksLayer(layer("clouds"), variables, null), "no model chosen: nothing to say")
  const gusts = layer("wind").options.find((o) => o.id === "gusts")!
  assert.ok(lacksOption(gusts, variables, "dom_wrf"))
  const hundred = layer("wind").options.find((o) => o.id === "100m")!
  assert.ok(!lacksOption(hundred, variables, "dom_wrf"), "an option no model has isn't the model's lack")
  assert.deepEqual(modelGives(variables, "dom_wrf"), ["wind", "temperature", "rain", "isobars"])
  assert.equal(listWords(modelGives(variables, "dom_wrf")), "wind, temperature, rain and isobars")
  assert.equal(listWords(["waves"]), "waves")
  assert.equal(listWords([]), "")
})

test("a model's own words for a field come with the catalogue", () => {
  const c = readCatalog({
    domains: { cyprus: { bbox: [31.5, 33.8, 35.2, 36.3], nx: 75, ny: 51, step_deg: 0.05 } },
    variables: [{ id: "wind10m", label: "Wind", unit: "m/s", kind: "vector", unscale: { offset: -40, scale: 0.3125 }, models: ["ecmwf_ifs", "dom_wrf"] }],
    models: [
      { id: "ecmwf_ifs", label: "ECMWF IFS 9 km", field_notes: null, run: { id: "2026120500", init: "2026-12-05T00:00Z", days: [] } },
      { id: "dom_wrf", label: "Cyprus Department of Meteorology WRF 2.5 km", field_notes: { wind10m: "The wind at the moment of each frame, 10 m above the ground." },
        run: { id: "2026120500", init: "2026-12-05T00:00Z", days: [] } },
    ],
  })
  assert.deepEqual(c.models.find((m) => m.id === "ecmwf_ifs")!.fieldNotes, {})
  assert.equal(c.models.find((m) => m.id === "dom_wrf")!.fieldNotes.wind10m, "The wind at the moment of each frame, 10 m above the ground.")
})
