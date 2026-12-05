// A forecast answer on the page (src/lib/forecast/chat/answer.ts): meta.forecast as the chat's
// forecast_map tool writes it, read into the Weather workspace's state, and what the page tells
// the chat back. Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { FIELD_OF, answerOverlays, answerState, readMeta, viewContext, windRibbon } from "../src/lib/forecast/chat/answer.ts"
import { LAYERS } from "../src/lib/forecast/layers.ts"
import { parseForecastLink } from "../src/lib/forecast/link.ts"
import { overlayLinkPart, overlayOn, type OverlayRule } from "../src/lib/forecast/overlay-state.ts"

// As chatbot/tools/forecast.py writes it for "the gusts at Lady's Mile on Saturday afternoon".
const GUSTS = {
  field: "gusts", layer: "wind", option: "gusts", variable: "gust10m", group: "weather",
  model: "ecmwf_ifs", model_label: "ECMWF 9 km", run: "2026-12-04T06:00Z", preferred_model: "ecmwf_ifs",
  overlays: { streamlines: true, wave_ticks: false, isobars: false, freezing_line: false, values: false, stations: false },
  link: "wx-wind.gusts~ecmwf_ifs+streamlines", at: "2026-12-05T15:00", unit: "kn", speed_unit: "kn",
  range: null, playing: false, focus: { name: "Lady's Mile", id: "fc-34.60500-33.00800", lon: 33.008, lat: 34.605 },
  radar: false, values: { min: 6.2, max: 27.4 },
}

const streamlines: OverlayRule = { id: "streamlines", layers: ["wind", "temperature", "rain", "clouds"], defaultOn: ["wind"] }
const isobars: OverlayRule = { id: "isobars" }
const ticks: OverlayRule = { id: "wave_ticks", layers: ["waves"], defaultOn: true }

test("the tool's meta reads into the workspace's layer, option, model and unit", () => {
  const m = readMeta(GUSTS)!
  assert.equal(m.layer, "wind")
  assert.equal(m.option, "gusts")
  assert.equal(m.model, "ecmwf_ifs")
  assert.equal(m.speedUnit, "kn")
  assert.equal(m.at, "2026-12-05T15:00")
  assert.deepEqual(m.focus, { name: "Lady's Mile", id: "fc-34.60500-33.00800", lon: 33.008, lat: 34.605 })
  // The link the server wrote is the workspace's own, so a reload brings the same view back.
  const link = parseForecastLink(m.link)!
  assert.deepEqual([link.layer, link.option, link.model], [m.layer, m.option, m.model])
  assert.deepEqual(link.overlays, { streamlines: true })
})

test("what isn't a forecast answer is left alone", () => {
  assert.equal(readMeta(null), null)
  assert.equal(readMeta({ layer: "lava", option: "hot" }), null)
  assert.equal(readMeta({ layer: "wind", option: "sideways" }), null, "an option the layer lacks")
  const odd = readMeta({ ...GUSTS, model: "<script>", speed_unit: "furlongs", at: "Saturday", overlays: { "Bad Id": true, isobars: "yes" } })!
  assert.equal(odd.model, null)
  assert.equal(odd.speedUnit, null)
  assert.equal(odd.at, null)
  assert.deepEqual(odd.overlays, {})
})

test("an answer's overlays go through each registered overlay's own rule", () => {
  const meta = readMeta(GUSTS)!
  const s = answerState(meta, { overlays: { wind: { isobars: true } }, models: {} }, [streamlines, isobars, ticks])
  // Streamlines are on by default over the wind: nothing to keep. Isobars the reader had on: off now.
  assert.deepEqual(s.overlays, {})
  assert.ok(overlayOn(s.overlays, streamlines, "wind"))
  assert.ok(!overlayOn(s.overlays, isobars, "wind"))
  assert.equal(overlayLinkPart(s.overlays, "wind"), "")
})

test("an overlay named before its module loads is remembered on, and later shows", () => {
  const c = answerOverlays({}, "temperature", { freezing_line: true, values: false, streamlines: false }, [streamlines])
  assert.deepEqual(c, { temperature: { freezing_line: true } }, "unregistered: on kept, off dropped; registered: equal to default dropped")
  const freezing: OverlayRule = { id: "freezing_line", layers: ["temperature"] }
  assert.ok(overlayOn(c, freezing, "temperature"), "once it registers, it is on")
  // Other layers keep the reader's own choices.
  const kept = answerOverlays({ waves: { wave_ticks: false } }, "temperature", { values: true }, [])
  assert.deepEqual(kept, { waves: { wave_ticks: false }, temperature: { values: true } })
})

test("the model is chosen only when the workspace wouldn't show it by itself", () => {
  const meta = readMeta(GUSTS)!
  assert.equal(answerState(meta, { overlays: {}, models: {} }, []).model, null, "ECMWF is what it shows anyway")
  assert.equal(answerState(meta, { overlays: {}, models: { weather: "ncep_gfs013" } }, []).model, "ecmwf_ifs")
  const sst = readMeta({ ...GUSTS, field: "sea_temperature", layer: "sea_temp", option: "surface", group: "marine",
    model: "meteofrance_sea_surface_temperature", preferred_model: "meteofrance_sea_surface_temperature", speed_unit: null })!
  assert.equal(answerState(sst, { overlays: {}, models: {} }, []).model, null, "the waves' shared choice is left as it was")
  const mfwam = readMeta({ ...GUSTS, field: "waves", layer: "waves", option: "all", group: "marine",
    model: "meteofrance_wave", preferred_model: "dwd_ewam" })!
  assert.equal(answerState(mfwam, { overlays: {}, models: {} }, []).model, "meteofrance_wave", "past EWAM's hours")
})

test("every layer and option of the workspace has the tool's name, and back", () => {
  // Measured layers (the satellite) are the satellite_map tool's, not forecast_map's.
  for (const l of LAYERS) if (!l.measured) for (const o of l.options) assert.ok(FIELD_OF[`${l.id}.${o.id}`], `${l.id}.${o.id}`)
  assert.equal(new Set(Object.values(FIELD_OF)).size, Object.keys(FIELD_OF).length)
})

test("the chat hears the field on show by the tool's own name", () => {
  const c = viewContext({ layer: "wind", option: "gusts", model: "ecmwf_ifs", overlaysOn: ["streamlines", "isobars", "streamlines"], speedUnit: "kn", spot: "fcw-34.60500-33.00800" })
  assert.deepEqual(c, { field: "gusts", model: "ecmwf_ifs", overlays: ["isobars", "streamlines"], wind_unit: "kn", spot: "fc-34.60500-33.00800" })
  assert.equal(viewContext({ layer: null, option: null, model: null, overlaysOn: [], speedUnit: "ms", spot: null }), null)
  assert.equal(viewContext({ layer: "waves", option: "nope", model: null, overlaysOn: [], speedUnit: "ms", spot: "met-LCLK" })?.field, "waves")
  assert.equal(viewContext({ layer: "waves", option: "nope", model: null, overlaysOn: [], speedUnit: "ms", spot: "met-LCLK" })?.spot, null)
})

test("the spot's wind lies along the clock, one piece a column, meeting half way", () => {
  const H = 3_600_000
  const t0 = Date.UTC(2026, 11, 5, 12)
  const cols = [{ ms: t0, span_h: 1 }, { ms: t0 + H, span_h: 1 }, { ms: t0 + 4 * H, span_h: 3 }]
  const pieces = windRibbon(cols, [3, null, 9], [5, null, 14], (v) => (v > 2 ? `c${v}` : null), (w, g) => `${w} ${g}`)
  assert.equal(pieces.length, 2, "a column without wind is left out")
  assert.deepEqual(pieces[0], { from: t0 - H / 2, to: t0 + H / 2, color: "c3", label: "3 5" })
  assert.deepEqual(pieces[1], { from: t0 + 2.5 * H, to: t0 + 5.5 * H, color: "c9", label: "9 14" })
  assert.deepEqual(windRibbon(cols, [1, 1, 1], [null, null, null], () => null, () => ""), [], "no colour, no piece")
})
