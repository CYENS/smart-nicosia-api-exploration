// The altitude scale the planes and trails are coloured by (src/lib/sky/altitude.ts). It must
// match the server's ALT_STOPS (chatbot/sky/entities.py) and never meet sodium or signal red.
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  ALT_MAX, ALT_STEPS, ALT_STOPS, GROUND_COLOR, SELECTED_COLOR, altitudeColor, altitudeStep, stepAltitude,
} from "../src/lib/sky/altitude.ts"

test("the stops are the server's, from the ground to 40,000 ft", () => {
  assert.deepEqual(ALT_STOPS.map(([a]) => a), [0, 4000, 10000, 20000, 30000, 40000])
  assert.equal(ALT_STOPS[0][1], "#4ade80")
  assert.equal(ALT_STOPS[ALT_STOPS.length - 1][1], "#f472b6")
})

test("ground and unknown altitude are muted, the top is clamped", () => {
  assert.equal(altitudeColor(0, true), GROUND_COLOR)
  assert.equal(altitudeColor(null), GROUND_COLOR)
  assert.equal(altitudeColor(52000), "#f472b6")
  assert.equal(altitudeColor(10000), "#38bdf8")
})

test("between stops the colour is mixed", () => {
  const c = altitudeColor(7000)
  assert.match(c, /^#[0-9a-f]{6}$/)
  assert.notEqual(c, "#2dd4bf")
  assert.notEqual(c, "#38bdf8")
})

test("no altitude ever takes sodium or signal red", () => {
  for (let ft = 0; ft <= 45000; ft += 500) {
    const c = altitudeColor(ft)
    assert.notEqual(c, SELECTED_COLOR)
    assert.notEqual(c, "#ff5a4e")
  }
})

test("icon steps cover the scale", () => {
  assert.equal(altitudeStep(0), 0)
  assert.equal(altitudeStep(ALT_MAX), ALT_STEPS - 1)
  assert.equal(altitudeStep(90000), ALT_STEPS - 1)
  assert.equal(stepAltitude(ALT_STEPS - 1), ALT_MAX)
})
