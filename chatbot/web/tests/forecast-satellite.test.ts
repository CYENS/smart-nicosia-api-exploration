// The satellite's time and words (src/lib/forecast/satellite/rules.ts) and its place in the
// workspace's link. Run with `npm test`. No clock is read: every moment is given.
import assert from "node:assert/strict"
import { test } from "node:test"

import { forecastLinkId, parseForecastLink } from "../src/lib/forecast/link.ts"
import { LAYERS, layerById, optionAvailable } from "../src/lib/forecast/layers.ts"
import {
  ageWords, frameAt, frameUrl, framesAfter, framesBetween, lastHours, lightningUrl, lightningWords, nearestKm,
  pictureOpacity, readLightning, readSatCatalog, stampOf, stepPicture,
} from "../src/lib/forecast/satellite/rules.ts"

const M = 60e3
const NOW = Date.parse("2026-12-05T07:15:00Z")
const TIMES = { first: Date.parse("2024-09-23T00:00:00Z"), newest: Date.parse("2026-12-05T06:50:00Z"), step: 10 * M }
const hm = (t: number) => new Date(t).toISOString().slice(11, 16)

test("the clock's moment shows the frame at or just before it, and nothing ahead of now", () => {
  assert.deepEqual(frameAt(TIMES, Date.parse("2026-12-05T06:47:00Z"), NOW), { kind: "frame", t: Date.parse("2026-12-05T06:40:00Z"), live: false })
  assert.deepEqual(frameAt(TIMES, Date.parse("2026-12-05T06:40:00Z"), NOW), { kind: "frame", t: Date.parse("2026-12-05T06:40:00Z"), live: false })
  // Between the newest picture and now: the newest, with its age.
  assert.deepEqual(frameAt(TIMES, Date.parse("2026-12-05T07:10:00Z"), NOW), { kind: "frame", t: TIMES.newest, live: false })
  // Live: the newest.
  assert.deepEqual(frameAt(TIMES, NOW, NOW, true), { kind: "frame", t: TIMES.newest, live: true })
  // Ahead of now: never a guess.
  assert.deepEqual(frameAt(TIMES, NOW + 3 * 3600e3, NOW), { kind: "future" })
  assert.deepEqual(frameAt(TIMES, Date.parse("2020-01-01T00:00:00Z"), NOW), { kind: "before", first: TIMES.first })
})

test("frames ahead of the clock, between two moments, and the last hours to play", () => {
  assert.deepEqual(framesAfter(TIMES, Date.parse("2026-12-05T06:25:00Z"), 4).map(hm), ["06:30", "06:40", "06:50"])
  assert.deepEqual(framesBetween(TIMES, Date.parse("2026-12-05T06:05:00Z"), Date.parse("2026-12-05T06:30:00Z")).map(hm), ["06:10", "06:20", "06:30"])
  const last = lastHours(TIMES, 3)
  assert.equal(hm(last.start), "03:30") // on the half hour, where quarter hours and ten minutes meet
  assert.equal(last.end, TIMES.newest)
  assert.equal(last.times.length, 21)
  assert.ok(last.times.every((t, i) => i === 0 || t - last.times[i - 1] === 10 * M))
})

test("URLs and stamps the server reads", () => {
  const t = Date.parse("2026-12-05T06:50:00Z")
  assert.equal(stampOf(t), "20261205T0650Z")
  assert.equal(frameUrl("infrared", t), "/api/satellite/infrared/20261205T0650Z.webp")
  assert.equal(lightningUrl(t, "json"), "/api/satellite/lightning/20261205T0650Z.json")
})

test("a picture's age in words", () => {
  assert.equal(ageWords(20 * M), "20 minutes old")
  assert.equal(ageWords(1 * M), "1 minute old")
  assert.equal(ageWords(100 * M), "1 h 40 min old")
  assert.equal(ageWords(3 * 86400e3), "3 days old")
})

test("the picture fades out where the city takes over", () => {
  assert.equal(pictureOpacity(7.4, "visible"), 1)
  assert.ok(pictureOpacity(12, "visible") < 0.8 && pictureOpacity(12, "visible") > 0.4)
  assert.equal(pictureOpacity(14, "visible"), 0)
  assert.ok(pictureOpacity(7.4, "infrared") < 1)
})

test("the catalogue and a lightning window are read from seconds into ms", () => {
  const cat = readSatCatalog({
    box: { bbox: [29, 32, 38, 38], coordinates: [[29, 38], [38, 38], [38, 32], [29, 32]] }, credit: "Contains EUMETSAT Meteosat data",
    status: "down", window_s: 1800, allowance: { per_day: 432, used_today: 12 },
    layers: {
      visible: { label: "Visible", title: "x", step_s: 600, first: TIMES.first / 1000, newest: TIMES.newest / 1000, age_s: 1500, newest_held: TIMES.newest / 1000, status: "down", error: "timed out" },
      lightning: { label: "Lightning", step_s: 300, first: null, newest: null, newest_held: null, status: "unknown" },
    },
  })
  assert.equal(cat.layers.visible?.newest, TIMES.newest)
  assert.equal(cat.layers.visible?.step, 10 * M)
  assert.equal(cat.layers.visible?.status, "down")
  assert.equal(cat.layers.lightning?.status, "unknown")
  assert.equal(cat.status, "down")
  assert.deepEqual(cat.allowance, { perDay: 432, usedToday: 12 })
  const li = readLightning({ at: 1796455500, from: 1796454000, to: 1796455500, frames: [1796455500], missing: [], seen: true,
    cells: [{ t: 1796455500, lat: 34.0, lon: 35.9, area_km2: 12, level: 0.3, strength: "more flashes" }] })
  assert.equal(li.to, 1796455500 * 1000)
  assert.equal(li.cells[0].t, 1796455500 * 1000)
})

test("lightning in words: none seen, seen with the nearest, ahead of now", () => {
  const none = readLightning({ at: 1796455500, from: 1796454000, to: 1796455500, frames: [1, 2, 3, 4, 5, 6], missing: [], seen: false, cells: [] })
  assert.match(lightningWords(none, "ready", hm).hint, /^No lightning seen in the 30 minutes to/)
  const seen = readLightning({ at: 1796455500, from: 1796454000, to: 1796455500, frames: [1796455500], missing: [1796455200], seen: true,
    cells: [{ t: 1796455500, lat: 35.17, lon: 34.4, area_km2: 12, level: 0.3, strength: "more flashes" }] })
  const w = lightningWords(seen, "ready", hm)
  assert.match(w.hint, /the nearest 9\d km from Nicosia \(1 of 2 pictures missing\)$/)
  assert.match(w.legend ?? "", /^Lightning seen from space, /)
  assert.match(lightningWords(null, "future", hm).hint, /measured: nothing is seen ahead of now/)
  assert.ok(Math.abs(nearestKm([{ lat: 35.1725, lon: 33.365 }], { lat: 35.1725, lon: 33.365 })) < 1e-9)
})

test("the satellite is a measured layer of the list, with its own link and no model", () => {
  const sat = layerById("satellite")
  assert.ok(sat?.measured && sat.measured.stepMs === 10 * M)
  assert.deepEqual(sat.options.map((o) => o.id), ["visible", "infrared"])
  assert.equal(LAYERS.findIndex((l) => l.id === "satellite"), LAYERS.findIndex((l) => l.id === "clouds") + 1)
  const link = forecastLinkId({ layer: "satellite", options: { satellite: "infrared" }, models: { weather: "ecmwf_ifs" }, overlays: { satellite: { lightning: true } } })
  assert.equal(link, "wx-satellite.infrared+lightning")
  assert.deepEqual(parseForecastLink("wx-satellite.visible"), { layer: "satellite", option: "visible", model: null, overlays: {} })
})

test("the satellite's Visible and Infrared can always be chosen, whatever the models have", () => {
  const sat = layerById("satellite")!
  const variables = [{ id: "wind10m" }, { id: "temp2m" }] // a loaded catalogue: no picture is a model's variable
  for (const o of sat.options) assert.equal(optionAvailable(sat, o, variables), true, o.id)
  // A forecast option still needs a model that has it.
  const wind = layerById("wind")!
  assert.equal(optionAvailable(wind, wind.options[0], variables), true)
  assert.equal(optionAvailable(wind, wind.options.find((o) => o.id === "gusts")!, variables), false)
  assert.equal(optionAvailable(wind, wind.options[0], null), true) // the catalogue still on its way
})

test("Left from live goes a picture at a time, from the one before the newest", () => {
  const now = Date.parse("2026-12-05T08:21:00Z") // live at 10:21 in Nicosia, the newest picture 06:50 UTC
  const newest = TIMES.newest
  const step = (t: number, live: boolean, dir: 1 | -1) => stepPicture(TIMES, t, now, live, dir)
  const first = step(now, true, -1)
  assert.equal(first, newest - 10 * M) // not live again, and not a moment still showing the newest
  const second = step(first as number, false, -1)
  assert.equal(second, newest - 20 * M)
  // From a moment between pictures, the one before the picture on show.
  assert.equal(step(Date.parse("2026-12-05T06:44:00Z"), false, -1), Date.parse("2026-12-05T06:30:00Z"))
  // Forward: the next picture, then live past the newest; forward from live is the clock's own step.
  assert.equal(step(newest - 10 * M, false, 1), newest)
  assert.equal(step(newest, false, 1), "live")
  assert.equal(step(Date.parse("2026-12-05T07:30:00Z"), false, 1), "live") // between the newest and now
  assert.equal(step(now, true, 1), null)
  // From ahead of now, back to the newest picture.
  assert.equal(step(now + 3 * 3600e3, false, -1), newest)
})
