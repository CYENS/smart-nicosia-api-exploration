// Where the flakes may be (src/lib/snow/mask.ts), against the server's own answer for an hour of
// snow on Troodos (tests/fixtures/snow/answer_hour.json, written by tests/test_snow.py from the
// same rule), so the page and the server agree on where snow falls. Run with `npm test`.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import {
  EDGE_M, flakeShare, goThereTarget, nearestWebcam, sampleMask, snowAmount, snowLine, snowfallByDefault, snowsAt,
  type SnowAnswer, type SnowMask,
} from "../src/lib/snow/mask.ts"

type Fixture = {
  answer: Pick<SnowAnswer, "at" | "state" | "basis" | "snow_line_m" | "mask">
  points: { lat: number; lon: number; snowing: boolean | null; rate_cm_h: number | null; snow_line_m: number | null }[]
}
const fx: Fixture = JSON.parse(readFileSync(new URL("../../../tests/fixtures/snow/answer_hour.json", import.meta.url), "utf8"))
const mask = fx.answer.mask as SnowMask

test("the fixture is an hour of snow on Troodos with a mask", () => {
  assert.equal(fx.answer.state, "snowing")
  assert.equal(mask.rate_cm_h_x100.length, mask.nx * mask.ny)
  assert.ok(fx.answer.snow_line_m! > 1250 && fx.answer.snow_line_m! < 1550)
})

test("the page puts flakes exactly where the server says snow falls", () => {
  for (const p of fx.points) {
    const page = snowsAt(mask, p.lon, p.lat)
    assert.equal(page, p.snowing === true, `${p.lat}, ${p.lon}: server ${p.snowing}, page ${page}`)
    if (p.snowing) {
      const s = sampleMask(mask, p.lon, p.lat)!
      assert.ok(Math.abs(s.rate - p.rate_cm_h!) <= 0.06, `rate at ${p.lat}, ${p.lon}: ${s.rate} against ${p.rate_cm_h}`)
    }
  }
})

test("nothing falls over Nicosia, the sea or outside the mask", () => {
  assert.equal(snowsAt(mask, 33.36, 35.17), false)
  assert.equal(sampleMask(mask, 33.36, 35.17), null)
  assert.equal(snowsAt(mask, 32.5, 34.5), false)
  assert.equal(snowsAt(null, 32.8636, 34.9364), false)
})

test("the edge follows the snow line between lattice points, not the cells", () => {
  // Along a row across the snow line the height above it changes smoothly, so the edge lies
  // between two points wherever the ground crosses the line, and flakes thin out over EDGE_M.
  const [w, , , n] = mask.bbox
  let crossings = 0
  for (let r = 0; r < mask.ny; r++) {
    for (let c = 0; c < mask.nx - 1; c++) {
      const a = mask.above_m[r * mask.nx + c], b = mask.above_m[r * mask.nx + c + 1]
      const ra = mask.rate_cm_h_x100[r * mask.nx + c], rb = mask.rate_cm_h_x100[r * mask.nx + c + 1]
      if (ra > 0 && rb > 0 && a > -500 && b > -500 && (a < 0) !== (b < 0)) {
        crossings++
        const f = a / (a - b) // where the line is between them
        const lon = w + (c + f) * mask.step, lat = n - r * mask.step
        const s = sampleMask(mask, lon, lat)!
        assert.ok(Math.abs(s.above) < 1e-6 + Math.abs(a - b) * 0.01)
        assert.ok(flakeShare(sampleMask(mask, lon - (a < 0 ? 0.0004 : -0.0004), lat)) === 0)
      }
    }
  }
  assert.ok(crossings > 5)
})

test("how many flakes: none without snow, more as it snows harder, thinner at the edge", () => {
  assert.equal(flakeShare(null), 0)
  assert.equal(flakeShare({ rate: 0, above: 300, ground: 1700, u: 0, v: 0 }), 0)
  assert.equal(flakeShare({ rate: 1, above: -1, ground: 1700, u: 0, v: 0 }), 0)
  const light = flakeShare({ rate: 0.1, above: 300, ground: 1700, u: 0, v: 0 })
  const heavy = flakeShare({ rate: 3, above: 300, ground: 1700, u: 0, v: 0 })
  assert.ok(light > 0.15 && light < 0.35 && heavy === 1)
  assert.ok(flakeShare({ rate: 3, above: EDGE_M / 4, ground: 1700, u: 0, v: 0 }) < heavy)
  assert.equal(snowAmount(0), 0)
  assert.ok(snowAmount(1) > 0.5 && snowAmount(1) < 0.7)
})

test("the line, the overlay's default and Go there", () => {
  const a = { ...fx.answer, summary: "Snowing on Troodos above 1,400 m", basis_words: "modelled by ECMWF 9 km", where: "Troodos",
    places: [{ id: "troodos_square", name: "Troodos square", lat: 34.92, lon: 32.88, elevation_m: 1697, snowing: true, rate_cm_h: 1.2, basis: "modelled", temperature_c: -0.5 },
      { id: "olympos", name: "Mount Olympos", lat: 34.94, lon: 32.86, elevation_m: 1952, snowing: true, rate_cm_h: 1.4, basis: "modelled", temperature_c: -1.5 }],
  } as unknown as SnowAnswer
  assert.deepEqual(snowLine(a), { text: "Snowing on Troodos above 1,400 m", basis: "modelled by ECMWF 9 km" })
  assert.equal(snowLine({ ...a, state: "not_snowing" }), null)
  assert.equal(snowLine(null), null)
  assert.equal(goThereTarget(a)?.id, "olympos")
  assert.equal(snowfallByDefault({ snows: true }), true)
  assert.equal(snowfallByDefault({ snows: false }), false)
  assert.equal(snowfallByDefault(null), false)
})

test("the webcam action: shown with a camera nearby, hidden quietly on 404 or nothing", () => {
  assert.deepEqual(nearestWebcam(200, { webcams: [{ id: "cam-b", name: "B", distance_km: 6 }, { id: "cam-a", name: "A", distance_km: 2 }] })?.id, "cam-a")
  assert.equal(nearestWebcam(404, { webcams: [{ id: "cam-a", name: "A" }] }), null)
  assert.equal(nearestWebcam(200, { webcams: [] }), null)
  assert.equal(nearestWebcam(200, null), null)
  assert.equal(nearestWebcam(500, null), null)
})
