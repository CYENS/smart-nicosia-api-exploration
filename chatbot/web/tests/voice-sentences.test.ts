// Cutting a streamed answer into sentences to say (src/lib/voice/sentences.ts). `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { SentenceCutter, sayable, sentenceEnd, sentenceLanguage, speakable } from "../src/lib/voice/sentences.ts"

// Feeds the text a few characters at a time, as the stream does, and collects every sentence.
function cut(text: string, step = 3) {
  const c = new SentenceCutter()
  const out: string[] = []
  for (let i = 0; i < text.length; i += step) out.push(...c.push(text.slice(i, i + step)))
  return [...out, ...c.flush()].map((s) => s.replace(/\n/g, " / "))
}

test("plain sentences, whatever the chunking", () => {
  const text = "The centre is busy right now. About 40 people crossed Ledras in the last hour! Want the chart?"
  const want = ["The centre is busy right now.", "About 40 people crossed Ledras in the last hour!", "Want the chart?"]
  for (const step of [1, 2, 5, 17, 200]) assert.deepEqual(cut(text, step), want)
})

test("decimals, times and abbreviations never end a sentence", () => {
  assert.deepEqual(cut("It is 3.5 km away, e.g. along Ledras St. near the walls. The bus leaves at 18.30 today."), [
    "It is 3.5 km away, e.g. along Ledras St. near the walls.", "The bus leaves at 18.30 today.",
  ])
  assert.deepEqual(cut("Ask Dr. Georgiou or A. Ioannou about it. They know."), ["Ask Dr. Georgiou or A. Ioannou about it.", "They know."])
  assert.deepEqual(cut("It takes approx. two minutes. Then turn left."), ["It takes approx. two minutes.", "Then turn left."])
})

test("an open end waits for the next character", () => {
  assert.equal(sentenceEnd("It is 3."), null)
  assert.equal(sentenceEnd("It is 3.5"), -1)
  assert.equal(sentenceEnd("Done. "), null) // what follows might be lowercase
  assert.equal(sentenceEnd("Done. Next"), 6)
})

test("Greek: the question mark is ; and π.χ. is an abbreviation", () => {
  assert.deepEqual(cut("Το κέντρο έχει κόσμο τώρα. Θέλεις να δεις το γράφημα; Π.χ. στη Λήδρας, γύρω στους 40."), [
    "Το κέντρο έχει κόσμο τώρα.", "Θέλεις να δεις το γράφημα;", "Π.χ. στη Λήδρας, γύρω στους 40.",
  ])
  assert.deepEqual(cut("Use the map; it shows the bays. Then park."), ["Use the map; it shows the bays.", "Then park."])
  assert.deepEqual(cut("Είναι ανοιχτό\u037e Ναι."), ["Είναι ανοιχτό\u037e", "Ναι."]) // the Greek question mark itself
  assert.deepEqual(cut("Ναι; Το λέω. Και αύριο ανοιχτό."), ["Ναι; / Το λέω. / Και αύριο ανοιχτό."]) // short pieces wait for the next
})

test("line breaks and list numbers", () => {
  const pieces = cut("Three places:\n1. The museum\n2. The square\n\nAll open.")
  assert.deepEqual(pieces, ["Three places: / 1. The museum", "2. The square / All open."])
  assert.deepEqual(pieces.map((p) => speakable(p.replace(/ \/ /g, "\n"))), ["Three places: The museum", "The square All open."])
})

test("short pieces join the next, long ones are cut at a comma", () => {
  assert.deepEqual(cut("Yes. It is. The square is open until late tonight."), ["Yes. / It is. / The square is open until late tonight."])
  const long = "The road is closed between the roundabout and the bridge, " .repeat(6) + "so take the ring road."
  const pieces = cut(long, 7)
  assert.ok(pieces.length >= 2 && pieces.every((p) => p.length <= 270), pieces.join(" | "))
  assert.equal(pieces.join(" ").replace(/ \/ /g, " ").replace(/\s+/g, " "), long.trim().replace(/\s+/g, " "))
})

test("a closing quote or bracket stays with its sentence, unless the stream cut it off", () => {
  assert.deepEqual(cut('They call it "the old town." It is walled (mostly.) Go early.', 200), [
    'They call it "the old town."', "It is walled (mostly.)", "Go early.",
  ])
  // Cut just after the full stop, the sentence is said at once and the closer is dropped.
  assert.deepEqual(cut('They call it "the old town." It is walled.', 27), ['They call it "the old town.', "It is walled."])
})

test("speakable takes out what a voice would read aloud", () => {
  assert.equal(speakable("**About 40** people on [Ledras](https://x.y/z) — see `YL1015` 👀"), "About 40 people on Ledras, see YL1015")
  assert.equal(speakable("- First item"), "First item")
  assert.equal(speakable("## Heading"), "Heading")
  assert.equal(speakable("17:00–21:00 → busy | quiet"), "17:00 to 21:00 to busy, quiet")
  assert.equal(speakable("Read https://example.org for more."), "Read for more.")
  assert.ok(!sayable("—"))
  assert.ok(sayable("Ναι."))
})

test("the language a sentence is said in", () => {
  assert.equal(sentenceLanguage("Γύρω στους 40.", "en"), "el")
  assert.equal(sentenceLanguage("About 40.", "en"), "en")
  assert.equal(sentenceLanguage("OK, Ledras.", "el"), undefined)
  assert.equal(sentenceLanguage("About 40.", null), undefined)
})

test("a clear sentence end at the end of the stream so far is an end now", () => {
  assert.equal(sentenceEnd("Let me check the cameras."), 25)
  assert.equal(sentenceEnd("Θα ελέγξω τις κάμερες."), 22)
  assert.equal(sentenceEnd("Is it open?"), 11)
  assert.equal(sentenceEnd("It is 3."), null) // could be 3.5
  assert.equal(sentenceEnd("Turn at Ledras St."), null) // could go on
  assert.equal(sentenceEnd("Ask A."), null)
  const c = new SentenceCutter()
  assert.deepEqual(c.push("Let me check the cameras."), ["Let me check the cameras."])
})
