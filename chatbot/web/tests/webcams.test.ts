// Webcams around Cyprus on the page (src/lib/webcams/logic.ts): what the Layers row says, when a
// picture is read again so it never runs out on screen, how markers gather at island zoom, how the
// gallery sorts, the clock note, and the snow line from the sibling feature (both answers, by stub).
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  askSnow, byDistance, clockNote, coneRing, distanceWords, freshness, gather, nextRefreshMs, pictureUsable,
  snowLine, summaryLine, timelapseCovers, REFRESH_MS, type Summary,
} from "../src/lib/webcams/logic.ts"

const base: Summary = { total: 16, live: 0, stale: 0, offline: 0, unknown: 16, pictures: 0, players: 12, links: 4, provider: "curated", key: false }

test("the Layers row says how many cameras there are and how they show", () => {
  assert.equal(summaryLine(base), "16 around Cyprus: 12 play in Windy's player, 4 link to their operators")
  assert.equal(summaryLine({ ...base, players: 1, links: 1, total: 2 }), "2 around Cyprus: 1 plays in Windy's player, 1 links to its operator")
  assert.equal(summaryLine({ ...base, pictures: 14, live: 13, stale: 1, offline: 1, players: 0, links: 0, provider: "windy", key: true }),
    "16 around Cyprus, 13 live, 1 with an old picture, 1 offline")
  assert.equal(summaryLine({ ...base, pictures: 11, live: 10, stale: 1, offline: 1, players: 1, links: 4, provider: "fake" }),
    "16 around Cyprus, 10 live, 1 with an old picture, 1 offline, 4 on their operators' pages")
  assert.match(summaryLine(null), /public webcams/)
  for (const s of [summaryLine(base), summaryLine(null)]) assert.ok(!/[–—]/.test(s))
})

test("a picture is read again before its link runs out, and every few minutes anyway", () => {
  const now = Date.parse("2026-12-05T08:00:00Z")
  assert.equal(nextRefreshMs([], now), REFRESH_MS)
  assert.equal(nextRefreshMs([{ show: "player", expires_at: null }], now), REFRESH_MS)
  // Three minutes left on the link: read again two minutes from now (a minute's margin).
  assert.equal(nextRefreshMs([{ show: "image", expires_at: "2026-12-05T08:03:00Z" }], now), 120_000)
  // Already about to run out: no sooner than 15 seconds, so a failing server isn't hammered.
  assert.equal(nextRefreshMs([{ show: "image", expires_at: "2026-12-05T08:00:30Z" }], now), 15_000)
})

test("an expired picture is never shown", () => {
  const now = Date.parse("2026-12-05T08:00:00Z")
  assert.equal(pictureUsable({ show: "image", image_url: "/a.jpg", expires_at: "2026-12-05T08:05:00Z" }, now), true)
  assert.equal(pictureUsable({ show: "image", image_url: "/a.jpg", expires_at: "2026-12-05T07:59:59Z" }, now), false)
  assert.equal(pictureUsable({ show: "player", image_url: null, expires_at: null }, now), false)
})

test("markers that would overlap gather into one group", () => {
  const groups = gather([
    { item: "a", x: 100, y: 100 }, { item: "b", x: 110, y: 104 }, { item: "c", x: 300, y: 100 }, { item: "d", x: 128, y: 100 },
  ], 38)
  assert.deepEqual(groups.map((g) => g.sort()).sort(), [["a", "b", "d"], ["c"]])
  assert.equal(gather([], 38).length, 0)
  // A chain never leaves two groups overlapping.
  const chain = gather([0, 30, 60, 90].map((x, i) => ({ item: i, x, y: 0 })), 38)
  const mids = chain.map((g) => g.reduce((s, i) => s + i * 30, 0) / g.length)
  for (let i = 0; i < mids.length; i++) for (let j = i + 1; j < mids.length; j++) assert.ok(Math.abs(mids[i] - mids[j]) >= 38)
})

test("the gallery puts the nearest first and says how far", () => {
  const cams = [{ name: "Ayia Napa", lat: 34.99, lon: 33.96 }, { name: "Pera Pedi", lat: 34.862, lon: 32.874 }, { name: "Troodos", lat: 34.924, lon: 32.877 }]
  const near = byDistance(cams, [32.8636, 34.9364])
  assert.deepEqual(near.map((c) => c.name), ["Troodos", "Pera Pedi", "Ayia Napa"])
  assert.ok(near[0].distance_km! < 2 && near[2].distance_km! > 90)
  assert.deepEqual(byDistance(cams, null).map((c) => c.name), ["Ayia Napa", "Pera Pedi", "Troodos"])
  assert.equal(distanceWords(0.4), "400 m away")
  assert.equal(distanceWords(8.34), "8.3 km away")
  assert.equal(distanceWords(23.6), "24 km away")
})

test("the view cone opens the way the camera looks", () => {
  const ring = coneRing(34.9, 32.9, 90)
  assert.deepEqual(ring[0], [32.9, 34.9])
  assert.deepEqual(ring[ring.length - 1], [32.9, 34.9])
  assert.ok(ring.slice(1, -1).every(([lon]) => lon > 32.9)) // looking east
})

test("each way of showing a camera is said plainly", () => {
  assert.equal(freshness({ show: "image", status: "live", age_words: "4 minutes ago", operator: "x" }), "Taken 4 minutes ago")
  assert.equal(freshness({ show: "image", status: "stale", age_words: "3 days ago", operator: "x" }), "Last picture 3 days ago")
  assert.equal(freshness({ show: "player", status: "unknown", age_words: null, operator: "x" }), "Plays in Windy's player")
  assert.equal(freshness({ show: "link", status: "unknown", age_words: null, operator: "SkiCyprus.com" }), "On SkiCyprus.com's page")
  assert.equal(freshness({ show: "player", status: "offline", age_words: "12 days ago", operator: "x" }), "Offline, last picture 12 days ago")
})

test("away from now, the picture is said to be live", () => {
  assert.equal(clockNote({ show: "image", age_words: "4 minutes ago" }, "Tue 1 Dec 14:00"),
    "This is the live picture, taken 4 minutes ago. The clock is at Tue 1 Dec 14:00.")
  assert.match(clockNote({ show: "player", age_words: null }, "Tue 1 Dec 14:00"), /^Webcams show what is live now\./)
  const now = Date.parse("2026-12-05T08:00:00Z")
  assert.equal(timelapseCovers(now - 3 * 3600_000, now), true)
  assert.equal(timelapseCovers(now - 30 * 3600_000, now), false)
  assert.equal(timelapseCovers(null, now), false)
})

function stub(status: number, body: unknown) {
  const urls: string[] = []
  const get = async (url: string) => { urls.push(url); return { status, ok: status >= 200 && status < 300, json: async () => body } }
  return { get, urls }
}

test("the snow line shows when the sibling feature answers, and hides quietly when it isn't there", async () => {
  const yes = stub(200, { snowing: true, rate_cm_h: 1.5, basis: "measured", snow_line_m: 1400 })
  const r = await askSnow(yes.get, 34.9244, 32.8771)
  assert.equal(yes.urls[0], "/api/snow/at?lat=34.92440&lon=32.87710")
  assert.equal(r.absent, false)
  assert.equal(snowLine(r.snow), "Snow is falling here, about 1.5 cm an hour (measured)")
  const no = await askSnow(stub(200, { snowing: false, basis: "forecast" }).get, 34.67, 33.04)
  assert.equal(snowLine(no.snow), "No snow falling here now (forecast)")
  const unknown = await askSnow(stub(200, { snowing: null, basis: null }).get, 34.67, 33.04)
  assert.equal(snowLine(unknown.snow), null)
  const missing = await askSnow(stub(404, { detail: "Not Found" }).get, 34.9, 32.9)
  assert.deepEqual(missing, { absent: true, snow: null })
  assert.equal(snowLine(missing.snow), null)
  const odd = await askSnow(stub(200, "<html>").get, 34.9, 32.9)
  assert.deepEqual(odd, { absent: false, snow: null })
})

test("a picture's age is counted on the page between two reads", async () => {
  const { ageWords } = await import("../src/lib/webcams/logic.ts")
  const taken = "2026-12-05T23:00:00Z"
  const at = (min: number) => Date.parse(taken) + min * 60_000
  assert.equal(ageWords(taken, at(1)), "just now")
  assert.equal(ageWords(taken, at(7)), "7 minutes ago")
  assert.equal(ageWords(taken, at(61)), "1 hour ago")
  assert.equal(ageWords(taken, at(60 * 50)), "2 days ago")
  assert.equal(ageWords(null, at(1)), null)
  const cam = { show: "image" as const, status: "live" as const, age_words: "3 minutes ago", operator: "x", taken_at: taken }
  assert.equal(freshness(cam), "Taken 3 minutes ago") // as read
  assert.equal(freshness(cam, at(9)), "Taken 9 minutes ago") // counted on
  assert.equal(clockNote(cam, "Sat 5 Dec, 21:00", at(9)), "This is the live picture, taken 9 minutes ago. The clock is at Sat 5 Dec, 21:00.")
})
