// Lightning in a thunderstorm: when it flashes, how bright, and the shape of a bolt
// (src/lib/weather/bolt.ts and `lightningFor` in src/lib/weather/look.ts). Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { skyAt } from "../src/lib/map/sky.ts"
import { boltOf, brightness, flashOf, MAX_PER_SECOND, MIN_DARK_MS, nextAfter, RISE_MS } from "../src/lib/weather/bolt.ts"
import { conditionsOf, isClear, lightningFor, stormAmount, weatherWord, type Weather } from "../src/lib/weather/look.ts"
import { existsSync } from "node:fs"

import { CLIPS, clipFor, MAX_LOWPASS, MAX_TONE, thunderDelay, thunderKind, thunderOf, type ThunderKind } from "../src/lib/weather/thunder.ts"

const NOON = skyAt(new Date("2026-11-17T10:00:00Z")) // 12:00 in Nicosia
const NIGHT = skyAt(new Date("2026-11-17T18:00:00Z")) // 20:00

// The same random numbers every run.
function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const storm: Weather = { cloud_pct: 100, cloud_low_pct: 80, visibility_m: 12000, rain_mm: 6, wet_mm: 8, wind_kmh: 25, wind_from_deg: 240, code: 95 }

test("a thunderstorm is the weather codes 95, 96 and 99", () => {
  assert.equal(stormAmount(null, 1), 0)
  assert.equal(stormAmount(65, 1), 0, "heavy rain alone doesn't flash")
  assert.ok(stormAmount(95, 0) === 0.5 && stormAmount(95, 1) === 0.8)
  assert.ok(stormAmount(96, 0) > stormAmount(95, 0.5) && stormAmount(99, 0) === 1)
  const c = conditionsOf(storm)
  assert.ok(c.storm > 0.7 && !isClear(c))
  assert.equal(conditionsOf({ ...storm, code: 65 }).storm, 0)
  assert.ok(conditionsOf({ ...storm, rain_mm: 0, cloud_low_pct: 20 }).shade >= 0.85, "a storm's cloud is dark even when it hardly rains")
  assert.equal(weatherWord(storm), "Thunderstorm")
})

test("lightning only in a storm: more often the worse it is, brightest at night", () => {
  assert.equal(lightningFor(conditionsOf({ ...storm, code: 63 }), NOON), null)
  const slight = lightningFor(conditionsOf({ ...storm, code: 95, rain_mm: 0 }), NIGHT)!
  const severe = lightningFor(conditionsOf({ ...storm, code: 99 }), NIGHT)!
  assert.ok(severe.every < slight.every && severe.every >= 5 && slight.every <= 14)
  assert.ok(severe.strikes > slight.strikes)
  const day = lightningFor(conditionsOf(storm), NOON)!
  const night = lightningFor(conditionsOf(storm), NIGHT)!
  assert.ok(night.glow > day.glow * 2, "a flash lights the night, barely the day")
})

test("a flash flickers: one to three strokes, the first the brightest, then dark", () => {
  const rand = seeded(7)
  for (let i = 0; i < 200; i++) {
    const f = flashOf(rand)
    assert.ok(f.strokes.length >= 1 && f.strokes.length <= MAX_PER_SECOND)
    assert.equal(brightness(f, -1), 0)
    assert.equal(brightness(f, RISE_MS), 1)
    assert.ok(f.strokes.at(-1)!.at < 500, "all its strokes within half a second")
    assert.ok(brightness(f, f.length) < 0.01, "died away by its end")
    assert.ok(f.strokes.slice(1).every((s) => s.peak < 1), "the first stroke is the brightest")
  }
})

test("never more than three flashes in any one second (WCAG 2.3.1)", () => {
  const rand = seeded(11)
  // Even far more often than any storm flashes, strokes are counted over a long run.
  for (const every of [0.1, 1, 5]) {
    const times: number[] = []
    let start = 0
    for (let i = 0; i < 2000; i++) {
      const f = flashOf(rand)
      for (const s of f.strokes) times.push(start + s.at)
      const gap = nextAfter(f, every, rand)
      assert.ok(gap >= f.length + MIN_DARK_MS)
      start += gap
    }
    let most = 0
    for (let i = 0, j = 0; i < times.length; i++) {
      while (times[i] - times[j] >= 1000) j++
      most = Math.max(most, i - j + 1)
    }
    assert.ok(most <= MAX_PER_SECOND, `at most three a second (saw ${most}, every ${every} s)`)
  }
})

test("a bolt comes down from the cloud base to where it strikes", () => {
  const rand = seeded(3)
  for (let i = 0; i < 50; i++) {
    const base = 1000 + rand() * 600
    const b = boltOf(rand, base)
    const main = b.channels[0]
    assert.equal(main.weight, 1)
    assert.equal(main.points[0][2], base)
    assert.deepEqual(main.points.at(-1), [0, 0, 0])
    assert.deepEqual(b.top, main.points[0])
    assert.ok(main.points.length > 30, "it zigzags")
    for (const c of b.channels) for (const p of c.points) assert.ok(p[2] >= 0, "nothing goes below the ground")
    const branches = b.channels.filter((c) => c.first)
    assert.ok(branches.length >= 2 && branches.every((c) => c.weight < 1 && c.points.at(-1)![2] > 0), "branches die out in the air")
    const crawlers = b.channels.filter((c) => !c.first && c !== main)
    assert.ok(crawlers.length >= 1 && crawlers.every((c) => Math.abs(c.points.at(-1)![2] - base) <= base * 0.1), "crawlers run along the cloud base")
  }
})

test("thunder comes after its flash at the speed of sound", () => {
  assert.ok(Math.abs(thunderDelay(1000) - 2.92) < 0.01, "about three seconds a kilometre")
  assert.equal(thunderDelay(20), 0.25, "next door, a breath later")
  assert.equal(thunderDelay(30000), 8, "never so late it no longer belongs to its flash")
  const rand = seeded(2)
  assert.ok(thunderOf(rand, 3000, 1).delay > thunderOf(rand, 500, 1).delay)
})

test("thunder comes in kinds: far off a bassy rumble, near a crack or a boom", () => {
  const count = (near: number) => {
    const rand = seeded(13)
    const n: Record<ThunderKind, number> = { rumble: 0, roll: 0, boom: 0, crack: 0 }
    for (let i = 0; i < 2000; i++) n[thunderKind(rand, near)]++
    return n
  }
  const far = count(0.1), mid = count(0.6), near = count(0.9)
  assert.ok(far.rumble > far.roll && far.crack === 0 && far.boom === 0, "far off only the low notes reach you")
  assert.ok(mid.roll > 0 && mid.boom > 0 && mid.crack > 0 && mid.rumble > 0, "in between, every kind")
  assert.ok(near.crack + near.boom > near.roll * 4 && near.rumble === 0, "near, sharper")
})

test("every kind is peaceful: swells from silence, never clicks, never shrill, fades to nothing", () => {
  const rand = seeded(5)
  const kinds = new Set<string>()
  for (let i = 0; i < 400; i++) {
    const t = thunderOf(rand, rand() < 0.1 ? null : rand() * 9000, rand() < 0.3 ? 0.55 : 1)
    kinds.add(t.kind)
    for (const l of t.layers) {
      const c = l.curve
      const step = l.seconds / (c.length - 1)
      assert.equal(c[0], 0, "starts from silence")
      assert.equal(c.at(-1), 0, "ends in silence")
      // No jump bigger than a 30 ms swell could make in one step.
      for (let k = 1; k < c.length; k++) assert.ok(c[k] - c[k - 1] <= Math.min(1, (Math.PI / 2) * (step / 0.03)) + 1e-6)
      assert.ok(c.every((v) => v >= 0 && v <= 1) && l.level <= 2)
      assert.ok(l.lowpass[0] <= MAX_TONE && l.lowpass[1] <= l.lowpass[0], "never shrill, and deeper as it rolls away")
    }
    if (t.kind === "rumble" || t.kind === "boom") assert.ok(t.layers.some((l) => l.noise === "brown" && l.lowpass[0] <= 300 && l.bass >= 4), "the bassy kinds")
    assert.ok(t.layers.some((l) => l.noise === "pink" && l.highpass >= 100 && l.lowpass[0] >= 350 && l.level > 0), "a voice a laptop's speakers can play")
    if (t.kind === "crack") assert.ok(t.layers.some((l) => l.noise === "pink" && l.lowpass[0] > 2000), "a crack has an edge")
  }
  assert.equal(kinds.size, 4)
  const loudest = (d: number) => Math.max(...thunderOf(seeded(9), d, 1).layers.map((l) => l.level))
  assert.ok(loudest(300) > loudest(7500) * 2, "near thunder louder than far")
})

test("real recordings: every kind has some, each file is there, and no two strikes sound the same", () => {
  for (const kind of ["rumble", "roll", "boom", "crack"] as ThunderKind[]) assert.ok(CLIPS.filter((c) => c.kind === kind).length >= 3, kind)
  for (const c of CLIPS) assert.ok(existsSync(new URL(`../public/sounds/thunder/${c.file}`, import.meta.url)), c.file)
  const rand = seeded(21)
  let last = -1
  for (let i = 0; i < 300; i++) {
    const d = rand() * 9000
    const t = thunderOf(rand, d, 1)
    const p = clipFor(rand, t, d, 1, last)
    assert.equal(CLIPS[p.clip].kind, t.kind, "a recording of the kind planned")
    assert.notEqual(p.clip, last, "never the one just heard")
    assert.ok(p.rate >= 0.86 && p.rate <= 1.06, "a little slower or quicker")
    assert.ok(p.level > 0 && p.level <= 1 && p.lowpass <= MAX_LOWPASS)
    last = p.clip
  }
  const t = thunderOf(seeded(4), 2000, 1, "roll")
  const far = clipFor(seeded(4), t, 7500, 1), near = clipFor(seeded(4), t, 300, 1)
  assert.ok(far.lowpass < 1000 && near.lowpass > 5000, "the air takes the highs off far thunder")
  assert.ok(near.level > far.level * 2, "and it is quieter")
})
