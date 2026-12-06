// The map's light (src/lib/map/light.ts), its colours (colour.ts) and the base map that follows it
// (basemap.ts). Run with `npm test` (Node's own test runner; Node 24 reads TypeScript as it is).
import assert from "node:assert/strict"
import { test } from "node:test"

import type { StyleSpecification } from "maplibre-gl"

import { basePlan, paintAt, type PaintPlan } from "../src/lib/map/basemap.ts"
import { contrast, cssColour, legibility, luminance, mix, parseColour, type RGBA } from "../src/lib/map/colour.ts"
import {
  CLEAR_AIR, INK_FROM, INK_TO, curve, lampsAt, lightFor, luxOf, mapLight, moonLux, phaseOf, skyFor, sunLux,
  type Air, type MapLight, type SkyLike,
} from "../src/lib/map/light.ts"
import { dayTimes, nicosiaWallToDate, skyAt } from "../src/lib/map/sky.ts"
import { conditionsOf, type Weather } from "../src/lib/weather/look.ts"

const wall = (s: string) => nicosiaWallToDate(s)
const minutes = (a: Date | null, b: Date) => Math.abs((a!.getTime() - b.getTime()) / 60e3)

// timeanddate.com's published tables for Nicosia (fetched 6 Dec 2026): the twilights, sunrise,
// sunset and the sun's height at noon, at the solstices and equinoxes of 2026.
const REFERENCE = [
  { day: "2026-03-20", astro: ["04:25", "19:22"], nautical: ["04:55", "18:52"], civil: ["05:25", "18:23"], sun: ["05:50", "17:58"], noon: 54.8 },
  { day: "2026-06-21", astro: ["03:44", "21:51"], nautical: ["04:25", "21:10"], civil: ["05:02", "20:34"], sun: ["05:32", "20:04"], noon: 78.3 },
  { day: "2026-09-23", astro: ["05:10", "20:06"], nautical: ["05:40", "19:36"], civil: ["06:09", "19:07"], sun: ["06:35", "18:42"], noon: 54.7 },
  { day: "2026-12-21", astro: ["05:19", "18:09"], nautical: ["05:50", "17:38"], civil: ["06:22", "17:06"], sun: ["06:50", "16:38"], noon: 31.4 },
]

// SunCalc's short formulas run about a minute behind at the solstices and up to three and a half
// at the equinoxes, when sunset moves fastest: within 4 minutes.
test("the day's light at Nicosia matches the published times, within 4 minutes", () => {
  for (const r of REFERENCE) {
    const t = dayTimes(wall(`${r.day}T12:00`))
    const at = (hm: string) => wall(`${r.day}T${hm}`)
    assert.ok(minutes(t.astronomicalDawn, at(r.astro[0])) <= 4, `${r.day} astronomical dawn`)
    assert.ok(minutes(t.astronomicalDusk, at(r.astro[1])) <= 4, `${r.day} astronomical dusk`)
    assert.ok(minutes(t.nauticalDawn, at(r.nautical[0])) <= 4, `${r.day} nautical dawn`)
    assert.ok(minutes(t.nauticalDusk, at(r.nautical[1])) <= 4, `${r.day} nautical dusk`)
    assert.ok(minutes(t.civilDawn, at(r.civil[0])) <= 4, `${r.day} civil dawn`)
    assert.ok(minutes(t.civilDusk, at(r.civil[1])) <= 4, `${r.day} civil dusk`)
    assert.ok(minutes(t.sunrise, at(r.sun[0])) <= 4, `${r.day} sunrise`)
    assert.ok(minutes(t.sunset, at(r.sun[1])) <= 4, `${r.day} sunset`)
    assert.ok(Math.abs(t.noonAltitude - r.noon) < 0.3, `${r.day} noon ${t.noonAltitude}`)
  }
})

test("the high summer noon against the low winter sun", () => {
  const june = skyAt(wall("2026-06-21T12:48")), dec = skyAt(wall("2026-12-21T11:44"))
  assert.ok(Math.abs(june.sun.altitude - 78.3) < 0.3)
  assert.ok(Math.abs(dec.sun.altitude - 31.4) < 0.3)
  assert.ok(sunLux(june.sun.altitude) > 1.5 * sunLux(dec.sun.altitude), "more light under the summer sun")
  const l = lightFor(june), w = lightFor(dec)
  assert.ok(l.position[2] < 15 && w.position[2] > 55, "the light comes from overhead in June, low in December")
})

test("the light on the ground: the usual twilight figures", () => {
  const near = (v: number, want: number, f: number) => v > want / f && v < want * f
  assert.ok(near(sunLux(-6), 3.4, 1.3), "civil dusk: about 3.4 lux")
  assert.ok(near(sunLux(-12), 0.008, 1.3), "nautical dusk: about 0.008 lux")
  assert.ok(near(sunLux(-18), 0.0006, 1.3), "astronomical dusk: about 0.0006 lux")
  assert.ok(near(sunLux(0), 600, 1.5), "sunset: about 600 lux")
  assert.ok(near(moonLux(70, 1), 0.25, 1.2), "a high full moon: about a quarter of a lux")
  assert.ok(moonLux(70, 0.5) < moonLux(70, 1) / 7, "a quarter moon is about a tenth as bright")
  assert.equal(moonLux(-2, 1), 0)
})

// The angle between two of MapLibre's light positions (azimuth and polar angle, in degrees).
function angle(a: number[], b: number[]) {
  const v = (p: number[]) => { const az = (p[1] * Math.PI) / 180, po = (p[2] * Math.PI) / 180; return [Math.sin(po) * Math.sin(az), Math.sin(po) * Math.cos(az), Math.cos(po)] }
  const x = v(a), y = v(b)
  return (Math.acos(Math.min(1, x[0] * y[0] + x[1] * y[1] + x[2] * y[2])) * 180) / Math.PI
}

// A sky with the sun at a height and the moon down, for curves that should only fall at dusk.
const sunAt = (altitude: number, bearing = 250): SkyLike => ({ sun: { altitude, bearing }, moon: { altitude: -30, bearing: 90, lit: 0 } })

test("monotonic through twilight: as the sun sets, the light only falls", () => {
  let prev = mapLight(sunAt(20))
  for (let alt = 20; alt >= -25; alt -= 0.05) {
    const l = mapLight(sunAt(alt))
    assert.ok(l.lux <= prev.lux + 1e-9, `lux at ${alt}`)
    assert.ok(l.exposure <= prev.exposure + 1e-9, `exposure at ${alt}`)
    assert.ok(l.day <= prev.day + 1e-9, `palette at ${alt}`)
    assert.ok(l.ink <= prev.ink + 1e-9, `labels at ${alt}`)
    assert.ok(l.lamps >= prev.lamps - 1e-9, `lamps at ${alt}`)
    prev = l
  }
  assert.equal(mapLight(sunAt(20)).day, 1)
  assert.equal(mapLight(sunAt(-25)).day, 0)
  assert.equal(mapLight(sunAt(-25)).ink, 0)
})

test("no step anywhere: a minute of the clock moves the light only a little", () => {
  for (const day of ["2026-06-21", "2026-12-21", "2026-03-20"]) {
    let prev: MapLight | null = null, prevLight = lightFor(skyAt(wall(`${day}T00:00`)))
    for (let m = 0; m < 24 * 60; m++) {
      const sky = skyAt(new Date(wall(`${day}T00:00`).getTime() + m * 60e3))
      const l = mapLight(sky)
      if (prev) {
        assert.ok(Math.abs(l.day - prev.day) < 0.05, `${day} +${m} min palette`)
        assert.ok(Math.abs(l.ink - prev.ink) < 0.8, `${day} +${m} min labels`) // the crossing is quick: two minutes
        assert.ok(Math.abs(l.lamps - prev.lamps) < 0.2, `${day} +${m} min lamps`)
      }
      const light = lightFor(sky)
      const turn = angle(light.position, prevLight.position)
      assert.ok(turn < 10, `${day} +${m} min the light turns ${turn.toFixed(1)}°`)
      assert.ok(Math.abs(light.intensity - prevLight.intensity) < 0.04, `${day} +${m} min intensity`)
      assert.ok(contrast(parseColour(light.color)!, parseColour(prevLight.color)!) < 1.15, `${day} +${m} min colour`)
      prev = l
      prevLight = light
    }
  }
})

test("the long June evening against the short December one", () => {
  // Minutes of the day (Nicosia time) with the map in its day colours, and when it goes dark.
  const day = (d: string) => {
    let lit = 0, dark = 0
    for (let m = 0; m < 24 * 60; m++) {
      const l = mapLight(skyAt(new Date(wall(`${d}T00:00`).getTime() + m * 60e3)))
      if (l.day >= 0.5) lit++
      if (m > 12 * 60 && !dark && l.ink < 0.5) dark = m
    }
    return { lit, dark }
  }
  const june = day("2026-06-21"), dec = day("2026-12-21")
  assert.ok(june.lit - dec.lit > 4.5 * 60, `${june.lit} against ${dec.lit} minutes of day`)
  assert.ok(june.dark - dec.dark > 3 * 60 + 20, "June's night falls over three hours later")
  // The whole twilight, sunset to astronomical night, is longer in June: 107 minutes against 91.
  const tw = (d: string) => { const t = dayTimes(wall(`${d}T12:00`)); return (t.astronomicalDusk!.getTime() - t.sunset!.getTime()) / 60e3 }
  assert.ok(tw("2026-06-21") > tw("2026-12-21") + 12)
})

test("the street lights come on over some minutes around dusk", () => {
  assert.equal(lampsAt(sunLux(10)), 0)
  assert.equal(lampsAt(sunLux(-8)), 1)
  let first = -1, all = -1
  for (let m = 15 * 60; m < 19 * 60; m++) {
    const l = mapLight(skyAt(new Date(wall("2026-12-21T00:00").getTime() + m * 60e3)))
    if (first < 0 && l.lamps > 0.01) first = m
    if (all < 0 && l.lamps > 0.99) { all = m; break }
  }
  assert.ok(all - first >= 8 && all - first <= 40, `${all - first} minutes`)
  const sunset = dayTimes(wall("2026-12-21T12:00")).sunset!
  const firstAt = wall("2026-12-21T00:00").getTime() + first * 60e3
  assert.ok(Math.abs(firstAt - sunset.getTime()) < 20 * 60e3, "the first come on about sunset")
})

// -- the weather's lean ------------------------------------------------------------------------------

const clearW: Weather = { cloud_pct: 0, cloud_low_pct: 0, cloud_mid_pct: 0, cloud_high_pct: 0, visibility_m: 41360, rain_mm: 0, wet_mm: 0, dust_ugm3: 5, aod: 0.11, code: 0 }
const overcast = conditionsOf({ ...clearW, cloud_pct: 100, cloud_low_pct: 95, code: 3 })
const downpour = conditionsOf({ ...clearW, cloud_pct: 100, cloud_low_pct: 100, rain_mm: 8, code: 65 })
const dusty = conditionsOf({ ...clearW, dust_ugm3: 320, aod: 1.2 })
const foggy = conditionsOf({ ...clearW, visibility_m: 200, code: 45 })
const air = (c: Air): Air => c

test("a clear sky changes nothing: the light is the sun's and the moon's alone", () => {
  for (const t of ["2026-12-21T12:00", "2026-12-21T16:45", "2026-12-21T17:05", "2026-12-24T23:00"]) {
    const sky = skyAt(wall(t))
    assert.deepEqual(mapLight(sky, conditionsOf(clearW)), mapLight(sky))
    assert.deepEqual(mapLight(sky, conditionsOf(null)), mapLight(sky, CLEAR_AIR))
  }
})

test("overcast flattens and greys the light, and takes the warmth out of a sunset", () => {
  const sunset = skyAt(wall("2026-12-21T16:30"))
  const clear = mapLight(sunset), grey = mapLight(sunset, air(overcast))
  assert.ok(clear.tone.warm > 0.4, "a clear sunset is golden")
  assert.ok(grey.tone.warm < clear.tone.warm * 0.3, "cloud takes the gold out")
  assert.ok(grey.tone.grey > 0.4 && clear.tone.grey === 0)
  assert.ok(grey.lux < clear.lux * 0.5, "and dims it")
  assert.ok(grey.day < clear.day, "so dusk comes earlier")
  const noon = skyAt(wall("2026-12-21T12:00"))
  assert.equal(mapLight(noon, air(overcast)).day, 1, "an overcast noon is still day")
})

test("heavy rain darkens, dust warms and hazes, fog lifts the blacks", () => {
  const noon = skyAt(wall("2026-12-21T12:00")), night = skyAt(wall("2026-12-21T21:00"))
  assert.ok(mapLight(noon, air(downpour)).tone.dim > 0.15)
  assert.ok(mapLight(noon, air(dusty)).tone.dust > 0.15)
  const fog = mapLight(night, air(foggy))
  assert.ok(fog.tone.fog > 0.15)
  const plan = basePlan(STYLE)
  const ground = (l: MapLight) => parseColour(paintAt(plan.paints.find((p) => p.prop === "background-color")!, l) as string)!
  assert.ok(luminance(ground(fog)) > luminance(ground(mapLight(night))) * 1.5, "the night ground lifts in fog")
  const dust = ground(mapLight(noon, air(dusty))), clean = ground(mapLight(noon))
  assert.ok(dust[0] - dust[2] > clean[0] - clean[2], "dust is warmer")
})

test("a clear full moon brightens the night, and cloud takes that away", () => {
  const full = skyAt(wall("2026-12-24T00:30")) // the moon full and high
  assert.ok(full.moon.lit > 0.95 && full.moon.altitude > 60)
  const moonless: SkyLike = { ...full, moon: { ...full.moon, altitude: -20 } }
  const lit = mapLight(full), dark = mapLight(moonless), clouded = mapLight(full, air(overcast))
  assert.ok(lit.exposure > dark.exposure + 0.05)
  assert.ok(lit.moonlit > 0.8 && lit.tone.silver > 0.6)
  assert.ok(clouded.moonlit < 0.2 && clouded.exposure < lit.exposure - 0.04)
  assert.equal(lit.ink, 0, "a moonlit night is still night for the labels")
})

// -- the base map under the light ---------------------------------------------------------------------

// Liberty's layers as they bear on the light: its ground, water, roads and labels, with their
// published day colours (only what the tests need).
const STYLE = {
  version: 8, sources: { openmaptiles: { type: "vector", url: "x" } },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#f8f4f0" } },
    { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water", paint: { "fill-color": "rgb(158,189,255)" } },
    { id: "landuse_residential", type: "fill", source: "openmaptiles", "source-layer": "landuse", paint: { "fill-color": ["interpolate", ["linear"], ["zoom"], 9, "hsla(0,3%,85%,0.84)", 12, "hsla(35,57%,88%,0.49)"] } },
    { id: "road_minor", type: "line", source: "openmaptiles", "source-layer": "transportation", paint: { "line-color": "#fff" } },
    { id: "road_trunk_primary_casing", type: "line", source: "openmaptiles", "source-layer": "transportation", paint: { "line-color": "#e9ac77" } },
    { id: "building-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", paint: { "fill-extrusion-color": "#ddd" } },
    { id: "label_city", type: "symbol", source: "openmaptiles", "source-layer": "place", paint: { "text-color": "#000", "text-halo-color": "#fff", "text-halo-width": 1 } },
    { id: "highway-name-minor", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", paint: { "text-color": "#666", "text-halo-width": 1 } },
    { id: "water_name_point_label", type: "symbol", source: "openmaptiles", "source-layer": "water_name", paint: { "text-color": "#495e91", "text-halo-color": "rgba(255,255,255,0.7)" } },
    { id: "poi_r1", type: "symbol", source: "openmaptiles", "source-layer": "poi", paint: { "text-color": "#666", "text-halo-color": "#ffffff" } },
  ],
} as unknown as StyleSpecification

test("one base map: Liberty's layers, its own 3D buildings out, the street lights' wash under the labels", () => {
  const plan = basePlan(STYLE)
  const ids = plan.layers.map((l) => l.id)
  assert.ok(ids.every((id) => id.startsWith("base/")))
  assert.ok(!ids.includes("base/building-3d"))
  assert.ok(ids.indexOf("base/street-glow") < ids.indexOf("base/label_city"))
  assert.ok(ids.indexOf("base/street-glow") > ids.indexOf("base/road_minor"))
  for (const l of STYLE.layers) {
    if (l.type === "fill-extrusion") continue
    const props = Object.keys((l as { paint?: object }).paint ?? {}).filter((k) => k.endsWith("-color"))
    for (const prop of props) assert.ok(plan.paints.some((p) => p.layer === `base/${l.id}` && p.prop === prop), `${l.id} ${prop} follows the light`)
  }
})

const light = (alt: number, a: Air = CLEAR_AIR) => mapLight(sunAt(alt), a)
const value = (plan: PaintPlan[], layer: string, prop: string, l: MapLight) => paintAt(plan.find((p) => p.layer === `base/${layer}` && p.prop === prop)!, l)
const col = (v: unknown) => parseColour(v)!

test("by full day the base map is Liberty as published; by night, the console's palette", () => {
  const { paints } = basePlan(STYLE)
  const day = light(30), night = light(-25)
  assert.equal(value(paints, "background", "background-color", day), "#f8f4f0")
  assert.equal(value(paints, "road_minor", "line-color", day), "#ffffff")
  assert.equal(value(paints, "label_city", "text-color", day), "#000000")
  assert.equal(value(paints, "label_city", "text-halo-color", day), "#ffffff")
  const css = (c: string) => cssColour(parseColour(c)!)
  assert.deepEqual(value(paints, "landuse_residential", "fill-color", day), ["interpolate", ["linear"], ["zoom"], 9, css("hsla(0,3%,85%,0.84)"), 12, css("hsla(35,57%,88%,0.49)")])
  assert.equal(value(paints, "background", "background-color", night), "#0e1828")
  assert.equal(value(paints, "label_city", "text-color", night), "#93a4bb")
  assert.equal(value(paints, "label_city", "text-halo-color", night), "#0e1828")
  assert.equal(value(paints, "base/street-glow".slice(5), "line-opacity", day)?.toString(), ["interpolate", ["linear"], ["zoom"], 12, 0, 14, 0, 15, 0, 16, 0, 17, 0, 18, 0].toString())
})

// The labels as the map draws them, at a light: letters, halo, the ground under them, and the
// letters' opacity (the share of their own they have through the crossing).
function labelAt(paints: PaintPlan[], label: string, under: string, l: MapLight) {
  const ground = col(value(paints, under, under === "background" ? "background-color" : "fill-color", l))
  const text = col(value(paints, label, "text-color", l)), halo = col(value(paints, label, "text-halo-color", l))
  const opacity = value(paints, label, "text-opacity", l) as number
  return { ground, text, halo, opacity }
}
const LABELS: [string, string][] = [["label_city", "background"], ["highway-name-minor", "background"], ["water_name_point_label", "water"]]
const WEATHERS: Air[] = [CLEAR_AIR, air(overcast), air(downpour), air(dusty), air(foggy)]

test("labels read at every point of the day and the night, in any weather", () => {
  const { paints } = basePlan(STYLE)
  for (const a of WEATHERS) {
    for (const [label, under] of LABELS) {
      let worst = Infinity, at = 0
      for (let alt = 15; alt >= -20; alt -= 0.02) {
        const l = light(alt, a)
        if (l.ink > 0.04 && l.ink < 0.96) continue // the crossing itself: the letters fade out and back in
        const { ground, text, halo } = labelAt(paints, label, under, l)
        const e = legibility(text, halo, ground)
        if (e < worst) { worst = e; at = alt }
      }
      const need = label.startsWith("water") ? 3 : 4.5
      assert.ok(worst >= need, `${label} in ${JSON.stringify(a).slice(0, 40)}: ${worst.toFixed(2)} at ${at.toFixed(2)}°`)
    }
  }
})

test("a label's halo is never a plate: it keeps close to the ground between full day and full night", () => {
  const { paints } = basePlan(STYLE)
  for (const a of WEATHERS) {
    for (let alt = 15; alt >= -20; alt -= 0.05) {
      const l = light(alt, a)
      if (l.ground > 0.85 || l.ground < 0.03) continue // by full day and night, the halos the style publishes
      for (const [label, under] of LABELS) {
        const { ground, halo } = labelAt(paints, label, under === "water" ? "background" : under, l)
        assert.ok(contrast(halo, ground) < 2.2, `${label} at ${alt.toFixed(2)}°: halo ${contrast(halo, ground).toFixed(2)}:1 against the ground`)
      }
    }
  }
})

test("the labels cross over at the middle of the palette, quickly and quietly", () => {
  const { paints } = basePlan(STYLE)
  for (let alt = 10; alt >= -20; alt -= 0.05) {
    const l = light(alt)
    if (l.ink <= 0 || l.ink >= 1) continue
    assert.ok(l.ground >= INK_FROM && l.ground <= INK_TO)
    const { opacity } = labelAt(paints, "label_city", "background", l)
    if (l.ink > 0.3 && l.ink < 0.7) assert.ok(opacity < 0.5, "the letters fade as they cross")
  }
  // A minute or two of the evening, a few minutes after sunset, in December and in June.
  for (const d of ["2026-12-21", "2026-06-21"]) {
    let from = 0, to = 0
    for (let s = 12 * 3600; s < 24 * 3600; s += 10) {
      const l = mapLight(skyAt(new Date(wall(`${d}T00:00`).getTime() + s * 1000)))
      if (!from && l.ink < 1) from = s
      if (!to && l.ink <= 0) { to = s; break }
    }
    const sunset = dayTimes(wall(`${d}T12:00`)).sunset!
    const after = (wall(`${d}T00:00`).getTime() + from * 1000 - sunset.getTime()) / 60e3
    assert.ok(to - from <= 240, `${d}: the crossing takes ${(to - from) / 60} minutes`)
    assert.ok(after > 0 && after < 15, `${d}: it starts ${after.toFixed(1)} minutes after sunset`)
  }
})

test("a colour's light: OKLab mixing keeps dusk a slate blue, not a muddy grey", () => {
  const navy = col("#0e1828"), cream = col("#f8f4f0")
  const mid = mix(navy, cream, 0.5)
  assert.ok(mid[2] > mid[0], "bluer than it is red")
  assert.ok(luminance(mid) > 0.12 && luminance(mid) < 0.3)
  const clear: RGBA = [1, 1, 1, 0]
  assert.deepEqual(mix(clear, navy, 0.5).slice(0, 3).map((v) => Math.round(v * 255)), navy.slice(0, 3).map((v) => Math.round(v * 255)), "a transparent side lends no colour")
})

test("the parts of the day by the sun's height", () => {
  assert.equal(phaseOf(20), "day")
  assert.equal(phaseOf(3), "golden")
  assert.equal(phaseOf(-3), "civil")
  assert.equal(phaseOf(-9), "nautical")
  assert.equal(phaseOf(-15), "astronomical")
  assert.equal(phaseOf(-30), "night")
  const f = curve([[0, 0], [1, 1], [2, 1], [3, 3]])
  for (let x = 0; x <= 3; x += 0.01) assert.ok(f(x + 0.01) >= f(x) - 1e-12, "a monotone curve never dips")
  assert.equal(f(1.5), 1, "nor overshoots a flat stretch")
})

test("the sky of a tilted view and the light change smoothly too", () => {
  const sky = (alt: number) => skyFor(sunAt(alt))
  for (let alt = 15; alt > -20; alt -= 0.1) {
    for (const k of ["sky-color", "horizon-color", "fog-color"] as const) {
      assert.ok(contrast(col(sky(alt)[k]), col(sky(alt - 0.1)[k])) < 1.1, `${k} at ${alt}`)
    }
  }
  assert.equal(sky(30)["sky-color"], "#6ea4df")
  assert.equal(sky(-20)["sky-color"], "#050b16")
  assert.ok(luxOf(sunAt(30)) > luxOf(sunAt(30), air(overcast)))
})
