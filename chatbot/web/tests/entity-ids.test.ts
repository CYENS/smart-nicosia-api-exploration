// Ids in an answer become chips (src/lib/entities.ts): ID_IN_TEXT is built from ID_KINDS, so
// every kind listed there is found in prose and nothing else is. Run with `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { ID_IN_TEXT, kindOfId } from "../src/lib/entities.ts"

const chips = (text: string) => [...text.matchAll(ID_IN_TEXT)].map((m) => m[0]).filter((id) => kindOfId(id))

test("every kind's ids are found in prose", () => {
  const text = "See eq-20261203_0000123, wx-cy001-heat-2, fire-2026-12-03, n246837009, w331964706, " +
    "hex-882da4426dfffff, stay-003fb2e494, duty-2026-12-03-447, event-abc12, ac-4bb86c, cctv-12, YL1015, " +
    "INC-262, road-12, report-waze-1a2b3c4d, carpark-31, school-w123 and spot-35.17000-33.36060."
  assert.deepEqual(chips(text), [
    "eq-20261203_0000123", "wx-cy001-heat-2", "fire-2026-12-03", "n246837009", "w331964706",
    "hex-882da4426dfffff", "stay-003fb2e494", "duty-2026-12-03-447", "event-abc12", "ac-4bb86c", "cctv-12",
    "YL1015", "INC-262", "road-12", "report-waze-1a2b3c4d", "carpark-31", "school-w123", "spot-35.17000-33.36060",
  ])
  assert.equal(kindOfId("eq-20261203_0000123"), "earthquake")
  assert.equal(kindOfId("n246837009"), "place")
})

test("numbers and look-alikes stay text", () => {
  assert.deepEqual(chips("At 202612031200, yl1015 and 35.17, about 1500 m; n12 is short."), [])
})
