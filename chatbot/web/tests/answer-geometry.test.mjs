import assert from "node:assert/strict"
import test from "node:test"
import { compileGeometry, geometryFitBounds, geometryReadout, mapGeometry } from "../src/lib/map/answer-geometry.ts"

test("wraps tracks at the dateline and fits a short crossing", () => {
  const line = { type: "LineString", coordinates: [[179, 2], [-179, 4], [-170, 5], [175, 8]] }
  const result = mapGeometry(line)
  assert.equal(result.type, "MultiLineString")
  assert.equal(result.coordinates.length, 3)
  assert.deepEqual(result.coordinates[0], [[179, 2], [180, 3]])
  assert.deepEqual(result.coordinates[1][0], [-180, 3])
  for (const part of result.coordinates) {
    for (let i = 1; i < part.length; i++) assert.ok(Math.abs(part[i][0] - part[i - 1][0]) <= 180)
  }
  assert.deepEqual(geometryFitBounds([179, 2, -179, 4]), [[179, 2], [181, 4]])
})

test("draws mixed geometry and preserves plain feature display properties", () => {
  const feature = (geometry, properties) => ({ type: "Feature", geometry, properties })
  const collection = [
    feature({ type: "MultiLineString", coordinates: [[[33, 35], [34, 36]]] }, { name: "Line" }),
    feature({ type: "MultiPoint", coordinates: [[33, 35], [34, 36]] }, { label: "Points", value: 7 }),
    feature({ type: "MultiPolygon", coordinates: [[[[179, 0], [-179, 0], [-179, 2], [179, 0]]]] },
      { name: "Area", description: "<b>plain</b>" }),
  ]
  const result = compileGeometry(collection, "Fixture")(0)
  assert.deepEqual(result.map((f) => f.geometry.type), ["MultiLineString", "MultiPoint", "MultiPolygon"])
  assert.deepEqual(result[2].geometry.coordinates[0][0][1], [181, 0])
  assert.deepEqual(geometryReadout(result[2].properties), { title: "Area", lines: ["description · <b>plain</b>"] })
  assert.equal(result[1].properties._geometry_label, "Points")
})

test("interpolates a timed marker, retains its track and uses half-open validity", () => {
  const start = "2026-11-28T12:00:00+02:00"
  const end = "2026-11-28T10:02:00Z"
  const first = [179, 2], last = [-179, 4]
  const line = { type: "Feature", geometry: { type: "LineString", coordinates: [first, last] }, properties: {} }
  const point = { type: "Feature", geometry: { type: "Point", coordinates: first }, properties: {} }
  const show = compileGeometry([
    line, { ...point, when: { from: start, to: end } },
    { ...point, when: { samples: [{ at: start, coordinates: first }, { at: end, coordinates: last }] } },
  ], "Timed layer")
  const begin = Date.parse(start), stop = Date.parse(end)
  assert.equal(show(begin - 1).length, 1)
  assert.equal(show(begin).length, 3)
  assert.deepEqual(show(begin + 60000)[2].geometry.coordinates, [-180, 3])
  assert.equal(show(stop).length, 2)
  assert.deepEqual(show(stop)[1].geometry.coordinates, last)
  assert.equal(show(stop + 1).length, 1)
})
