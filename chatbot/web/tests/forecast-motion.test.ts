// The motion overlays' pure parts: how many particles, the frame rate governor, the fade by zoom
// (src/lib/forecast/motion/count.ts), the lattice and its thinning (lattice.ts), the barbs and
// arrows (glyphs.ts) and what each overlay follows and says (choose.ts). Run with `npm test`.
// Nothing here reads the machine's clock: frame times are given.
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  BARB_SWITCH, barbLegend, streamlineLegend, streamlineSwitch, waveLegend, waveSwitch, waveVariables, windVariable, STREAMLINE_LAYERS,
} from "../src/lib/forecast/motion/choose.ts"
import {
  GOVERNOR, WAVE_COUNT, WIND_COUNT, governor, motionOpacity, observe, particleCount, particleTarget, restart, type Governor,
} from "../src/lib/forecast/motion/count.ts"
import {
  ARROW, KNOTS_PER_MS, arrowBucket, arrowGlyph, arrowLength, barbGlyph, barbKey, barbKnots, barbParts, bearingOf, fromBearing,
} from "../src/lib/forecast/motion/glyphs.ts"
import { intersect, latticePoints, latticeStep, pad, stepPx } from "../src/lib/forecast/motion/lattice.ts"

// -- how many ---------------------------------------------------------------------------------------------

test("the wind's count goes by screen area, about one particle every 90 px", () => {
  assert.equal(particleTarget(1440 * 900, 1440, 900), 14400)
  assert.equal(particleTarget(1920 * 1080, 1920, 1080), 23040)
  assert.equal(particleTarget(2560 * 1440, 2560, 1440), 24000, "never more than 24,000")
  assert.equal(particleTarget(1024 * 600, 1024, 600), 6827)
})

test("a small screen is capped, whatever its pixels", () => {
  assert.equal(particleTarget(375 * 812, 375, 812), 3383)
  assert.equal(particleTarget(590 * 1200, 590, 1200), WIND_COUNT.small, "a narrow tall window is small")
  assert.ok(particleTarget(820 * 1180, 820, 1180) > WIND_COUNT.small, "a tablet is not")
})

test("the count never goes by the device pixel ratio or past the screen", () => {
  // The box larger than the screen (zoomed in) counts as the screen.
  assert.equal(particleTarget(10 * 1440 * 900, 1440, 900), particleTarget(1440 * 900, 1440, 900))
})

test("a box covering little of the screen gets fewer than the minimum, not a crowd", () => {
  const full = particleTarget(1440 * 900, 1440, 900)
  const tenth = particleTarget(0.1 * 1440 * 900, 1440, 900)
  assert.ok(tenth < WIND_COUNT.min, `${tenth}`)
  assert.ok(tenth >= Math.round((0.1 * 1440 * 900) / WIND_COUNT.perPx))
  assert.ok(tenth < full)
  assert.equal(particleTarget(0, 1440, 900), 0, "nothing on screen, nothing drawn")
  // Half a tiny screen and over: the minimum holds.
  assert.equal(particleTarget(300 * 400, 300, 400), WIND_COUNT.min)
  assert.equal(particleTarget(0.6 * 300 * 400, 300, 400), WIND_COUNT.min)
})

test("waves are sparser than the wind", () => {
  const wind = particleTarget(1440 * 900, 1440, 900, WIND_COUNT)
  const waves = particleTarget(1440 * 900, 1440, 900, WAVE_COUNT)
  assert.ok(waves * 5 < wind, `${waves} against ${wind}`)
  assert.ok(particleTarget(375 * 812, 375, 812, WAVE_COUNT) <= WAVE_COUNT.small)
})

// -- the governor -----------------------------------------------------------------------------------------

// Feed a governor a run of frames of one length, drawing what it allows.
function run(g: Governor, ms: number, frames: number, target = 14400) {
  for (let i = 0; i < frames; i++) observe(g, ms, particleCount(g, target))
  return g
}

test("at 60 frames a second nothing changes", () => {
  const g = run(governor(24000), 16.7, 600)
  assert.equal(g.cap, 24000)
  assert.equal(particleCount(g, 14400), 14400)
})

test("a slow frame rate lowers the count before the frame rate, 30 % at a time", () => {
  const g = governor(24000)
  run(g, 28, GOVERNOR.warmup + GOVERNOR.window)
  assert.equal(g.cap, Math.round(14400 * GOVERNOR.cut), "cut from what was drawn, not from the cap")
  assert.equal(particleCount(g, 14400), 10080)
})

// A machine whose frame time grows with the particles: 5 ms of map, and a millisecond for every
// 300 particles (14,400 take 53 ms).
const costly = (count: number) => 5 + count / 300

test("cuts that help go on while it is slow, then the count settles where the frame is quick", () => {
  const g = governor(24000)
  const seen: number[] = []
  for (let i = 0; i < 3000; i++) {
    const c = particleCount(g, 14400)
    observe(g, costly(c), c)
    seen.push(c)
  }
  assert.ok(!g.frozen)
  const last = seen.slice(-600)
  for (const c of last) assert.ok(costly(c) <= GOVERNOR.slowMs, `${c} particles take ${costly(c)} ms`)
  assert.ok(Math.min(...last) > 2000, `${Math.min(...last)}: not emptied for nothing`)
  assert.ok(g.cuts <= 8, `${g.cuts} cuts: it doesn't keep swinging`)
})

test("a cut that helps is followed by another while still slow, down to the floor", () => {
  const g = governor(24000)
  // However few, the frame stays slow, and every cut helps until the last few hundred: it ends
  // at the floor, or the cut before it when the last one stops helping.
  for (let i = 0; i < 4000; i++) {
    const c = particleCount(g, 14400)
    observe(g, 21 + c / 70, c)
  }
  assert.ok(g.cap >= GOVERNOR.floor && g.cap <= Math.round(GOVERNOR.floor / GOVERNOR.cut), `${g.cap}`)
  assert.ok(g.cuts >= 10, `${g.cuts}`)
})

test("a cut that doesn't help is undone, and the governor stops cutting (a 30 Hz screen)", () => {
  const g = governor(24000)
  run(g, 33.3, GOVERNOR.warmup + GOVERNOR.window) // the first cut
  assert.equal(g.cap, 10080)
  run(g, 33.3, 5 + GOVERNOR.window) // the same frame time after it
  assert.ok(g.frozen)
  assert.equal(g.cap, 24000, "back to what it was")
  run(g, 33.3, 300)
  assert.equal(g.cap, 24000)
})

test("fast windows grow the count back, never past what the area allows", () => {
  const g = governor(24000)
  run(g, 28, GOVERNOR.warmup + GOVERNOR.window)
  const cut = g.cap
  run(g, 10, 5 + GOVERNOR.window * GOVERNOR.growAfter)
  assert.ok(g.cap > cut, `${g.cap} after ${cut}`)
  run(g, 10, GOVERNOR.window * GOVERNOR.growAfter * 20)
  assert.equal(g.cap, 24000)
  assert.equal(particleCount(g, 14400), 14400)
})

test("a pause (a hidden tab, a stall) is not slowness", () => {
  const g = governor(24000)
  run(g, 16.7, GOVERNOR.warmup + 10)
  observe(g, 4000)
  assert.equal(g.times.length, 0)
  assert.equal(g.warm, GOVERNOR.warmup)
  run(g, 16.7, 200)
  assert.equal(g.cap, 24000)
  restart(g)
  assert.equal(g.warm, GOVERNOR.warmup)
})

// -- fading with the field --------------------------------------------------------------------------------

test("motion is full to zoom 11 and gone at 14, as the field fades", () => {
  assert.equal(motionOpacity(7), 1)
  assert.equal(motionOpacity(11), 1)
  assert.ok(Math.abs(motionOpacity(12.5) - 0.5) < 1e-9)
  assert.equal(motionOpacity(14), 0)
  assert.equal(motionOpacity(16), 0)
})

// -- the lattice ------------------------------------------------------------------------------------------

test("the lattice thins with zoom, its points about 70 px apart", () => {
  assert.equal(latticeStep(7, 70), 0.5)
  assert.equal(latticeStep(8, 70), 0.25)
  assert.equal(latticeStep(9, 70), 0.1)
  assert.equal(latticeStep(10, 70), 0.05)
  assert.equal(latticeStep(11, 70), 0.025)
  assert.equal(latticeStep(3, 70), 2, "the coarsest when even that is close")
  for (const z of [7, 8, 9, 10, 11, 12]) {
    const px = stepPx(latticeStep(z, 70), z)
    assert.ok(px >= 70 && px < 200, `zoom ${z}: ${px.toFixed(1)} px`)
  }
})

test("lattice points are whole multiples of the step and stay put as the view moves", () => {
  const a = latticePoints([32.03, 34.52, 32.61, 34.98], 0.1)
  const b = latticePoints([32.07, 34.55, 32.66, 35.02], 0.1)
  assert.deepEqual(a[0], [32.1, 34.6])
  for (const [lon, lat] of a) {
    assert.ok(Math.abs(lon * 10 - Math.round(lon * 10)) < 1e-9 && Math.abs(lat * 10 - Math.round(lat * 10)) < 1e-9)
  }
  // The points both views share are the same points.
  const key = (p: [number, number]) => p.join()
  const shared = a.filter((p) => b.some((q) => key(q) === key(p)))
  assert.ok(shared.length >= 20, `${shared.length}`)
})

test("a finer step keeps the coarser one's points where the steps divide", () => {
  const coarse = latticePoints([32, 34, 34, 36], 0.5).map((p) => p.join())
  const fine = new Set(latticePoints([32, 34, 34, 36], 0.25).map((p) => p.join()))
  assert.ok(coarse.every((p) => fine.has(p)))
})

test("too many points take the coarser half of the lattice", () => {
  const pts = latticePoints([31.5, 33.8, 35.2, 36.3], 0.0125, 3000)
  assert.ok(pts.length <= 3000 && pts.length > 700, `${pts.length}`)
})

test("boxes intersect and pad", () => {
  assert.deepEqual(intersect([0, 0, 2, 2], [1, 1, 3, 3]), [1, 1, 2, 2])
  assert.equal(intersect([0, 0, 1, 1], [2, 2, 3, 3]), null)
  assert.deepEqual(pad([0, 0, 10, 20], 0.1), [-1, -2, 11, 22])
})

// -- barbs ----------------------------------------------------------------------------------------------------

test("a barb rounds to 5 knots: half barb 5, full barb 10, pennant 50", () => {
  assert.deepEqual(barbParts(0.4), { calm: true, knots: 0, pennants: 0, full: 0, half: 0 })
  assert.deepEqual(barbParts(1.8), { calm: false, knots: 0, pennants: 0, full: 0, half: 0 }, "1 to 2 knots: a bare staff")
  assert.deepEqual(barbParts(5), { calm: false, knots: 5, pennants: 0, full: 0, half: 1 })
  assert.deepEqual(barbParts(7.4), { calm: false, knots: 5, pennants: 0, full: 0, half: 1 })
  assert.deepEqual(barbParts(10), { calm: false, knots: 10, pennants: 0, full: 1, half: 0 })
  assert.deepEqual(barbParts(15), { calm: false, knots: 15, pennants: 0, full: 1, half: 1 })
  assert.deepEqual(barbParts(23), { calm: false, knots: 25, pennants: 0, full: 2, half: 1 })
  assert.deepEqual(barbParts(50), { calm: false, knots: 50, pennants: 1, full: 0, half: 0 })
  assert.deepEqual(barbParts(65), { calm: false, knots: 65, pennants: 1, full: 1, half: 1 })
  assert.deepEqual(barbParts(103), { calm: false, knots: 105, pennants: 2, full: 0, half: 1 })
  assert.deepEqual(barbParts(Number.NaN), barbParts(0))
  for (let kt = 1; kt < 120; kt += 0.7) {
    const p = barbParts(kt)
    assert.equal(barbKnots(p), Math.round(kt / 5) * 5)
    assert.ok(p.full <= 4 && p.half <= 1)
  }
})

test("barb images are keyed by the rounded speed", () => {
  assert.equal(barbKey(0.2), "calm")
  assert.equal(barbKey(12.4), "kt10")
  assert.equal(barbKey(12.6), "kt15")
  assert.equal(barbKey(10 * KNOTS_PER_MS), "kt20", "10 m/s is about 19 knots")
})

test("calm is a circle, and a lone half barb sits in from the staff's end", () => {
  const calm = barbGlyph(barbParts(0))
  assert.equal(calm.rings.length, 1)
  assert.equal(calm.lines.length, 0)
  const five = barbGlyph(barbParts(5))
  const ten = barbGlyph(barbParts(10))
  const staffEnd = five.lines[0][1][1]
  const half = five.lines[1], full = ten.lines[1]
  assert.ok(half[0][1] > staffEnd, "the half barb starts below the end")
  assert.equal(full[0][1], ten.lines[0][1][1], "a full barb starts at the end")
  assert.ok(Math.abs(half[1][0] - half[0][0]) < Math.abs(full[1][0] - full[0][0]), "a half barb is shorter")
})

test("feathers stand on the clockwise side of the staff, leaning to its end", () => {
  // Staff up (a northerly): feathers to the east (+x on a canvas) and a little further up (-y).
  const g = barbGlyph(barbParts(25))
  for (const [a, b] of g.lines.slice(1)) {
    assert.ok(b[0] > a[0], "to the east")
    assert.ok(b[1] < a[1], "toward the far end")
  }
  const pennant = barbGlyph(barbParts(50)).fills[0]
  assert.equal(pennant.length, 3)
  assert.ok(pennant.some((p) => p[0] > 0))
})

test("more feathers make a longer staff, so they never crowd the point", () => {
  const short = barbGlyph(barbParts(10)).lines[0][1][1]
  const long = barbGlyph(barbParts(95)).lines[0][1][1]
  assert.ok(long < short, `${long} against ${short}`)
})

test("directions: where it points to, and where a wind comes from", () => {
  assert.equal(bearingOf(0, 1), 0)
  assert.equal(bearingOf(1, 0), 90)
  assert.equal(bearingOf(0, -1), 180)
  assert.equal(bearingOf(-1, 0), 270)
  // A westerly blows toward the east and comes from the west.
  assert.equal(fromBearing(5, 0), 270)
  assert.equal(fromBearing(0, -5), 0, "blowing south, from the north")
})

// -- arrows ---------------------------------------------------------------------------------------------------

test("an arrow grows with the speed, up to a cap", () => {
  assert.equal(arrowLength(0), ARROW.min)
  assert.ok(arrowLength(10) > arrowLength(5))
  assert.equal(arrowLength(80), ARROW.max)
  assert.equal(arrowBucket(0.4), 0)
  assert.equal(arrowBucket(9.2), 5)
  assert.equal(arrowBucket(100), 15)
  const g = arrowGlyph(12)
  assert.equal(g.fills.length, 1, "a head")
  assert.ok(g.fills[0][0][1] < g.lines[0][1][1] + 1, "the head is at the top, where it points")
})

// -- what they follow and say ------------------------------------------------------------------------------------

test("lines follow the wind at 10 m, or at 100 m when that is the field", () => {
  assert.equal(windVariable({ variable: "wind10m" }), "wind10m")
  assert.equal(windVariable({ variable: "gust10m" }), "wind10m", "gusts move with the mean wind")
  assert.equal(windVariable({ variable: "temp2m" }), "wind10m")
  assert.equal(windVariable({ variable: null }), "wind10m")
  assert.equal(windVariable({ variable: "wind100m" }), "wind100m")
  assert.ok(STREAMLINE_LAYERS.includes("wind") && STREAMLINE_LAYERS.includes("air") && !STREAMLINE_LAYERS.includes("waves"))
})

test("wave ticks follow the option on show", () => {
  assert.deepEqual(waveVariables("all"), { dir: "wave_dir", period: "wave_period", words: "the waves travel" })
  assert.equal(waveVariables("swell").dir, "swell_dir")
  assert.equal(waveVariables("wind").period, "wind_wave_period")
})

test("the legend's words say what moves, and name a model that isn't the field's", () => {
  const ecmwf = { id: "ecmwf_ifs", short: "ECMWF 9 km" }
  assert.equal(streamlineLegend({ variable: "wind10m", reduced: false, model: ecmwf, fieldModel: "ecmwf_ifs" }), "Lines follow the wind at 10 m")
  assert.equal(streamlineLegend({ variable: "wind100m", reduced: false, model: ecmwf, fieldModel: "ecmwf_ifs" }), "Lines follow the wind at 100 m")
  assert.equal(streamlineLegend({ variable: "wind10m", reduced: true, model: ecmwf, fieldModel: "ecmwf_ifs" }), "Arrows show the wind at 10 m")
  assert.equal(streamlineLegend({ variable: "wind10m", reduced: false, model: ecmwf, fieldModel: "cams_europe" }), "Lines follow the wind at 10 m, from ECMWF 9 km")
  assert.equal(barbLegend({ variable: "wind10m", model: ecmwf, fieldModel: "ecmwf_ifs" }), "Barbs show the wind at 10 m in knots")
  assert.equal(waveLegend({ option: "swell", reduced: false }), "Ticks drift the way the swell travels")
  assert.equal(waveLegend({ option: "all", reduced: true }), "Ticks point the way the waves travel")
})

test("the switches' words are plain, in sentence case, with no dashes", () => {
  const words = [streamlineSwitch(false), streamlineSwitch(true), waveSwitch(false), waveSwitch(true), BARB_SWITCH]
  for (const w of words) {
    for (const s of [w.label, w.hint]) {
      assert.match(s, /^[A-Z][a-z]/)
      assert.doesNotMatch(s, /[\u2013\u2014]|--/)
      assert.doesNotMatch(s.slice(1), /[A-Z]/, `sentence case: ${s}`)
    }
  }
  assert.equal(streamlineSwitch(false).label, "Streamlines")
  assert.equal(streamlineSwitch(true).label, "Wind arrows")
})
