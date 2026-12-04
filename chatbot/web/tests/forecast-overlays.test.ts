// The overlays' state (src/lib/forecast/overlay-state.ts) and the Weather workspace's link
// (src/lib/forecast/link.ts). Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { forecastLinkId, parseForecastLink, type ForecastLinkState } from "../src/lib/forecast/link.ts"
import {
  appliesTo, defaultOn, overlayLinkPart, overlayOn, parseOverlayLinkPart, validOverlayId, withChoice, withLinkChoices,
  type OverlayChoices, type OverlayRule,
} from "../src/lib/forecast/overlay-state.ts"

const streamlines: OverlayRule = { id: "streamlines", layers: ["wind", "temperature", "rain", "clouds"], defaultOn: ["wind"] }
const isobars: OverlayRule = { id: "isobars" }
const ticks: OverlayRule = { id: "wave_ticks", layers: (l) => l === "waves", defaultOn: true }

test("an overlay goes over the layers it names, or over every layer", () => {
  assert.ok(appliesTo(streamlines, "wind"))
  assert.ok(!appliesTo(streamlines, "waves"))
  assert.ok(appliesTo(isobars, "air"))
  assert.ok(appliesTo(ticks, "waves"))
  assert.ok(!appliesTo(ticks, "wind"))
})

test("an overlay starts as its default says: a flag, a list or a test", () => {
  assert.ok(defaultOn(streamlines, "wind"))
  assert.ok(!defaultOn(streamlines, "temperature"))
  assert.ok(!defaultOn(isobars, "wind"), "off when left out")
  assert.ok(defaultOn(ticks, "waves"))
  assert.ok(overlayOn({}, streamlines, "wind"))
  assert.ok(!overlayOn({}, ticks, "wind"), "never over a layer it doesn't apply to, whatever its default")
})

test("the reader's choice is kept per layer, and a choice equal to the default is dropped", () => {
  let c: OverlayChoices = {}
  c = withChoice(c, isobars, "temperature", true)
  assert.ok(overlayOn(c, isobars, "temperature"))
  assert.ok(!overlayOn(c, isobars, "wind"), "another layer keeps its own")
  c = withChoice(c, streamlines, "wind", false)
  assert.ok(!overlayOn(c, streamlines, "wind"))
  assert.deepEqual(c, { temperature: { isobars: true }, wind: { streamlines: false } })
  c = withChoice(c, streamlines, "wind", true)
  assert.deepEqual(c, { temperature: { isobars: true } }, "back to the default: nothing to remember")
  c = withChoice(c, isobars, "temperature", false)
  assert.deepEqual(c, {})
})

test("the link carries what differs from the defaults, in a stable order", () => {
  const c: OverlayChoices = { wind: { streamlines: false, isobars: true }, waves: { wave_ticks: false } }
  assert.equal(overlayLinkPart(c, "wind"), "+isobars-streamlines")
  assert.equal(overlayLinkPart(c, "waves"), "-wave_ticks")
  assert.equal(overlayLinkPart(c, "rain"), "")
  assert.deepEqual(parseOverlayLinkPart("+isobars-streamlines"), { isobars: true, streamlines: false })
  assert.deepEqual(parseOverlayLinkPart(""), {})
  assert.equal(parseOverlayLinkPart("+isobars*"), null, "anything else in it is not a link")
  assert.ok(validOverlayId("wave_ticks"))
  assert.ok(!validOverlayId("Wave-ticks"))
})

test("a link's choices replace that layer's and keep the others", () => {
  const c: OverlayChoices = { wind: { isobars: true }, temperature: { isobars: true } }
  assert.deepEqual(withLinkChoices(c, "wind", { streamlines: false }), { wind: { streamlines: false }, temperature: { isobars: true } })
  assert.deepEqual(withLinkChoices(c, "wind", {}), { temperature: { isobars: true } })
})

test("the wx- link round trips the layer, option, model and overlays", () => {
  const s: ForecastLinkState = {
    layer: "wind", options: { wind: "gusts" }, models: { weather: "ecmwf_ifs" },
    overlays: { wind: { isobars: true, streamlines: false } },
  }
  const id = forecastLinkId(s)
  assert.equal(id, "wx-wind.gusts~ecmwf_ifs+isobars-streamlines")
  assert.deepEqual(parseForecastLink(id), { layer: "wind", option: "gusts", model: "ecmwf_ifs", overlays: { isobars: true, streamlines: false } })
  // No choices, no model chosen: the short form, and the first option by default.
  assert.equal(forecastLinkId({ layer: "waves", options: {}, models: {}, overlays: {} }), "wx-waves.all")
  assert.equal(forecastLinkId({ layer: null, options: {}, models: {}, overlays: {} }), "wx-none")
  // Links written before overlays existed still open.
  assert.deepEqual(parseForecastLink("wx-temperature.air"), { layer: "temperature", option: "air", model: null, overlays: {} })
  assert.deepEqual(parseForecastLink("wx-waves.all~dwd_ewam-wave_ticks"), { layer: "waves", option: "all", model: "dwd_ewam", overlays: { wave_ticks: false } })
  assert.deepEqual(parseForecastLink("wx-none"), { layer: null, option: null, model: null, overlays: {} })
  assert.equal(parseForecastLink("wx-nonsense.x"), null)
  assert.equal(parseForecastLink("wx-wind.10m+bad id"), null)
})
