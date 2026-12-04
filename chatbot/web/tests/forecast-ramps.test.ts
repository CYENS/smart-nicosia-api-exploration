// The forecast's colour ramps (src/lib/forecast/ramps.ts) against the brief's rules
// (docs/weather-forecast-maps.md, "Colour ramps"). Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { deltaE, lightness } from "../src/lib/forecast/color.ts"
import { LAYERS } from "../src/lib/forecast/layers.ts"
import {
  RAMP_IDS, RAMP_SIZE, SIGNAL, SODIUM, colorAt, legendBoxes, rampFor, rampT, rampTexture, rampValue, type Ramp,
} from "../src/lib/forecast/ramps.ts"

const BOTH = [false, true]
const visible = (r: Ramp) => r.stops.filter((s) => (s.a ?? 1) > 0)

test("every ramp for something mostly absent starts transparent and fades in", () => {
  for (const cvd of BOTH) {
    for (const id of RAMP_IDS) {
      const r = rampFor(id, cvd)
      const alphas = r.stops.map((s) => s.a ?? 1)
      for (let i = 1; i < alphas.length; i++) assert.ok(alphas[i] >= alphas[i - 1], `${id}: opacity never falls along the ramp`)
      if (r.absent) {
        assert.equal(alphas[0], 0, `${id}: the low end is transparent`)
        assert.ok(rampTexture(r)[3] <= 5, `${id}: the texture's first texel is all but transparent`)
      } else {
        assert.equal(alphas[0], 1, `${id}: a present quantity is drawn everywhere`)
      }
    }
  }
})

test("the absent quantities are the ones the brief names", () => {
  for (const id of ["wind", "rain", "rain_total", "cloud", "waves", "pm2_5", "pm10", "dust", "uv", "cape"] as const) {
    assert.ok(rampFor(id).absent, `${id} is transparent where nothing happens`)
  }
  for (const id of ["temperature", "sea_temp"] as const) assert.ok(!rampFor(id).absent, `${id} is drawn everywhere`)
})

test("lightness rises or falls steadily within each ramp", () => {
  for (const cvd of BOTH) {
    for (const id of RAMP_IDS) {
      const r = rampFor(id, cvd)
      const L = visible(r).map((s) => lightness(s.c))
      const ends = L[L.length - 1] - L[0]
      if (Math.abs(ends) < 0.02) {
        // The clouds: one white whose opacity carries the amount.
        assert.ok(L.every((l) => Math.abs(l - L[0]) < 0.02), `${id}: a single lightness`)
        continue
      }
      const dir = Math.sign(ends)
      for (let i = 1; i < L.length; i++) {
        assert.ok((L[i] - L[i - 1]) * dir > -0.003, `${id}${cvd ? " (colour blind)" : ""}: stop ${i} keeps the lightness ${dir > 0 ? "rising" : "falling"} (${L[i - 1].toFixed(3)} then ${L[i].toFixed(3)})`)
      }
      assert.ok(Math.abs(ends) > 0.2, `${id}: the ramp spans a clear range of lightness`)
    }
  }
})

test("no colour the field can show sits near sodium or signal, but at a stated danger threshold", () => {
  for (const cvd of BOTH) {
    for (const id of RAMP_IDS) {
      const r = rampFor(id, cvd)
      for (const s of visible(r)) {
        assert.ok(deltaE(s.c, SODIUM) >= 0.1, `${id}: the stop at ${s.v} (${s.c}) is clearly not sodium`)
        if (r.danger === undefined || s.v < r.danger) assert.ok(deltaE(s.c, SIGNAL) >= 0.1, `${id}: the stop at ${s.v} (${s.c}) is clearly not signal`)
      }
      // And everything the texture interpolates between them.
      for (let k = 0; k < RAMP_SIZE; k++) {
        const v = rampValue(r, (k + 0.5) / RAMP_SIZE)
        const { rgb, a } = colorAt(r, v)
        if (a < 0.05) continue
        assert.ok(deltaE(rgb, SODIUM) >= 0.08, `${id}: the colour at ${v.toFixed(2)} stays clear of sodium`)
        if (r.danger === undefined || v < r.danger) assert.ok(deltaE(rgb, SIGNAL) >= 0.08, `${id}: the colour at ${v.toFixed(2)} stays clear of signal`)
      }
    }
  }
})

test("the wind stops are the brief's, with the kiteable 6 to 12 m/s in greens and yellows", () => {
  const r = rampFor("wind")
  assert.deepEqual(r.legend, [0, 2, 4, 6, 8, 10, 12, 14, 17, 20, 25, 30])
  for (const v of [0, 2, 4, 6, 8, 10, 12, 14, 17, 20, 25, 30]) assert.ok(r.stops.some((s) => s.v === v), `a stop at ${v} m/s`)
  // Greens and yellows: green stronger than blue and red, or red and green both high (yellow).
  for (const v of [8, 10, 12]) {
    const [red, green, blue] = colorAt(r, v).rgb
    assert.ok(green > blue && green > red, `${v} m/s is green`)
  }
  const [r14, g14, b14] = colorAt(r, 14).rgb
  assert.ok(r14 > 180 && g14 > 180 && b14 < 120, "14 m/s is yellow")
  // Neighbouring kiteable stops are easy to tell apart.
  for (const [a, b] of [[6, 8], [8, 10], [10, 12], [12, 14]]) {
    assert.ok(deltaE(colorAt(r, a).rgb, colorAt(r, b).rgb) > 0.1, `${a} and ${b} m/s read apart`)
  }
  // Gusts use the wind's ramp, so the two compare.
  const wind = LAYERS.find((l) => l.id === "wind")!
  assert.ok(wind.options.every((o) => o.ramp === "wind"))
})

test("temperature gives most of its stops to 5 to 40 °C and steps crisply at 0 °C", () => {
  const r = rampFor("temperature")
  const inside = r.stops.filter((s) => s.v >= 5 && s.v <= 40).length
  assert.ok(inside / r.stops.length > 0.5, "most stops between 5 and 40 °C")
  const below = colorAt(r, -0.05).rgb, above = colorAt(r, 0.05).rgb
  assert.ok(deltaE(below, above) > 0.08, "a crisp step at 0 °C")
  // Across the step no more than a texel of the 256 separates the two sides.
  const t0 = rampT(r, -0.01), t1 = rampT(r, 0)
  assert.ok((t1 - t0) * RAMP_SIZE < 1, "the step is narrower than a texel")
})

test("rain added up steps at 1, 5, 10, 25, 50, 100 and 200 mm, and never interpolates", () => {
  const r = rampFor("rain_total")
  assert.ok(r.banded)
  assert.deepEqual(r.legend, [1, 5, 10, 25, 50, 100, 200])
  assert.equal(colorAt(r, 6).rgb.join(), colorAt(r, 9.9).rgb.join(), "one band from 5 to 10 mm")
  assert.notEqual(colorAt(r, 9.9).rgb.join(), colorAt(r, 10).rgb.join(), "a new band at 10 mm")
})

test("the air quality bands are the EEA's of 2024, good transparent", () => {
  assert.deepEqual(rampFor("pm2_5").legend, [5, 15, 50, 90, 140])
  assert.deepEqual(rampFor("pm10").legend, [15, 45, 120, 195, 270])
  assert.equal(colorAt(rampFor("pm10"), 10).a, 0, "good air is not drawn")
  assert.deepEqual(rampFor("uv").legend, [1, 3, 6, 8, 11], "UV in the WHO's bands")
})

test("CAPE is transparent below 250 J/kg, and sea temperature is a narrow 14 to 30 °C", () => {
  assert.equal(colorAt(rampFor("cape"), 200).a < 0.3, true)
  assert.equal(rampFor("cape").stops.find((s) => s.v === 250)?.a !== undefined, true)
  const sst = rampFor("sea_temp")
  assert.equal(sst.stops[0].v, 14)
  assert.equal(sst.stops[sst.stops.length - 1].v, 30)
})

test("the texture is premultiplied and the legend lists its boxes lowest first", () => {
  for (const id of RAMP_IDS) {
    const tex = rampTexture(rampFor(id))
    assert.equal(tex.length, RAMP_SIZE * 4)
    for (let k = 0; k < RAMP_SIZE; k++) {
      const a = tex[k * 4 + 3]
      for (let c = 0; c < 3; c++) assert.ok(tex[k * 4 + c] <= a + 1, `${id}: texel ${k} is premultiplied`)
    }
    const boxes = legendBoxes(rampFor(id))
    for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i].v > boxes[i - 1].v, `${id}: boxes rise`)
  }
})

test("a log ramp spreads the small values: drizzle is not lost", () => {
  const r = rampFor("rain")
  assert.ok(r.log)
  const span = rampT(r, 1) - rampT(r, 0.1)
  assert.ok(span > 0.25, "0.1 to 1 mm/h takes a quarter of the ramp")
  assert.ok(Math.abs(rampValue(r, rampT(r, 4)) - 4) < 1e-9, "rampValue undoes rampT")
})

test("the colour blind friendly set keeps every ramp's values and steps", () => {
  for (const id of RAMP_IDS) {
    const a = rampFor(id), b = rampFor(id, true)
    assert.deepEqual(b.stops.map((s) => s.v), a.stops.map((s) => s.v), `${id}: the same values`)
    assert.deepEqual(b.stops.map((s) => s.a ?? 1), a.stops.map((s) => s.a ?? 1), `${id}: the same transparency`)
    assert.equal(!!b.banded, !!a.banded)
  }
  // And it does change the colours (but for the clouds, which are lightness only).
  assert.notEqual(rampFor("wind", true).stops[6].c, rampFor("wind").stops[6].c)
})

test("every layer option draws through a ramp that exists", () => {
  for (const l of LAYERS) for (const o of l.options) assert.ok(RAMP_IDS.includes(o.ramp), `${l.id}/${o.id}`)
})
