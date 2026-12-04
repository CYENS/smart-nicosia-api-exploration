import assert from "node:assert/strict"
import { test } from "node:test"

import { isFutureAt, relativeMoment } from "../src/lib/clock-time.ts"
import { nicosiaWallToDate } from "../src/lib/map/sky.ts"

test("isFutureAt distinguishes live and past from future beyond 60 s", () => {
  const now = Date.parse("2026-12-04T10:00:00+02:00")
  assert.equal(isFutureAt(null, now), false)
  assert.equal(isFutureAt(now - 3600e3, now), false)
  assert.equal(isFutureAt(now + 30e3, now), false)
  assert.equal(isFutureAt(now + 15 * 60e3, now), true)
})

test("relativeMoment formats past and future offsets cleanly", () => {
  const now = Date.parse("2026-12-04T10:00:00+02:00")
  assert.equal(relativeMoment(now + 45 * 60e3, now), "in 45 min")
  assert.equal(relativeMoment(now + 5 * 3600e3, now), "in 5 h")
  assert.equal(relativeMoment(now + 24 * 3600e3, now), "in 24 h")
  assert.equal(relativeMoment(now + 48 * 3600e3, now), "in 2 days")
  assert.equal(relativeMoment(now - 3 * 3600e3, now), "3 h ago")
})

test("nicosiaWallToDate parses future forecast wall times", () => {
  const now = Date.parse("2026-12-04T10:00:00+02:00")
  const d = nicosiaWallToDate("2026-12-06T15:00")
  assert.ok(Number.isFinite(d.getTime()))
  assert.ok(isFutureAt(d.getTime(), now))
  assert.equal(relativeMoment(d.getTime(), now), "in 2 days")
})
