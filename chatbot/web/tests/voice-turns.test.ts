// What counts as the person talking, and when their turn is over (src/lib/voice/turns.ts).
import assert from "node:assert/strict"
import { test } from "node:test"

import { isEcho, turnOver, wordsOf } from "../src/lib/voice/turns.ts"

test("words for comparing ignore case, accents and punctuation", () => {
  assert.deepEqual(wordsOf("Πόσο κόσμο έχει; About 4,400!"), ["ποσο", "κοσμο", "εχει", "about", "4", "400"])
})

test("the twin's own words heard back are an echo; the person's are not", () => {
  const said = "The centre is busy, close to its midday peak. The cameras counted about 4,400 passes."
  assert.ok(isEcho("the centre is busy", said))
  assert.ok(isEcho("cameras counted about", said))
  assert.ok(!isEcho("and what about parking", said))
  assert.ok(!isEcho("stop", said))
  assert.ok(!isEcho("the centre is busy", ""))
  assert.ok(isEcho("Το κέντρο έχει", "Το κέντρο έχει αρκετό κόσμο."))
})

test("a turn is over when the listener is sure, or the words stop on a closing mark", () => {
  assert.ok(turnOver("How busy is the centre right now?", 0.84, 0))
  assert.ok(!turnOver("How busy is", 0.0, 2000)) // a pause mid-sentence: wait
  assert.ok(!turnOver("How busy is the centre right now?", 0.1, 300)) // still talking, maybe
  assert.ok(turnOver("Πόσο κόσμο έχει το κέντρο τώρα;", 0.14, 800)) // Greek: the mark and a moment
  assert.ok(turnOver("Is it open?\"", 0.2, 900))
  assert.ok(!turnOver("", 0.9, 900))
})

import { echoTail, settles, spaceDown, watchdogDue } from "../src/lib/voice/turns.ts"

test("a turn we or Space ended always settles, with or without words; noise never does", () => {
  assert.ok(settles({ talking: false, committed: true, holding: false }, ""))
  assert.ok(settles({ talking: false, committed: false, holding: true }, ""))
  assert.ok(settles({ talking: true, committed: false, holding: false }, "How busy"))
  assert.ok(!settles({ talking: true, committed: false, holding: false }, ""))
  assert.ok(!settles({ talking: false, committed: false, holding: false }, "huh"))
})

test("a turn ended with no words back is closed after eight seconds", () => {
  assert.ok(!watchdogDue(0, 100_000)) // nothing ended
  assert.ok(!watchdogDue(10_000, 17_000))
  assert.ok(watchdogDue(10_000, 18_500))
})

test("the twin's words are kept after its voice stops only where its echo was heard", () => {
  assert.equal(echoTail(false), 0)
  assert.ok(echoTail(true) > 0)
})

test("Space: nothing where talking isn't set up, at once in a talk, a hold otherwise", () => {
  assert.equal(spaceDown({ on: false, available: false }), "ignore")
  assert.equal(spaceDown({ on: false, available: true }), "hold")
  assert.equal(spaceDown({ on: true, available: true }), "talk")
})
