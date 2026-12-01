// The spoken conversation's state machine (src/lib/voice/machine.ts). `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { initial, joinWords, phase, step, type Effect, type Event, type State } from "../src/lib/voice/machine.ts"

// Runs events from a state; returns the last state and every effect, by type.
function run(events: Event[], from: State = initial) {
  let s = from
  const effects: Effect[] = []
  for (const ev of events) {
    const r = step(s, ev)
    s = r.state
    effects.push(...r.effects)
  }
  return { s, effects, types: effects.map((e) => (e.type === "earcon" ? `earcon:${e.sound}` : e.type)) }
}

const asked = (effects: Effect[]) => effects.filter((e): e is Extract<Effect, { type: "ask" }> => e.type === "ask")
const say = (text: string, language: string | null = "en"): Event[] => [
  { type: "words", count: text.split(" ").length }, { type: "committing" }, { type: "final", text, language },
]

const listening = run([{ type: "start" }, { type: "micReady" }]).s

// A spoken question that was asked and is now being answered.
function answering(from = listening) {
  return run([...say("How busy is the centre"), { type: "turnStarted", question: "How busy is the centre" }], from).s
}

test("one tap starts listening; the conversation ends on request", () => {
  const start = run([{ type: "start" }])
  assert.equal(phase(start.s), "starting")
  assert.deepEqual(start.types, ["openMic"])
  const ready = run([{ type: "micReady" }], start.s)
  assert.equal(phase(ready.s), "listening")
  assert.deepEqual(ready.types, ["earcon:listen"])
  const end = run([{ type: "end" }], ready.s)
  assert.equal(phase(end.s), "off")
  assert.deepEqual(end.types, ["stopAudio", "closeMic", "earcon:end"])
})

test("a whole spoken turn: hear, ask, think, speak, listen again", () => {
  let r = run([{ type: "words", count: 1 }], listening)
  assert.equal(phase(r.s), "hearing")
  r = run([{ type: "committing" }], r.s)
  assert.equal(phase(r.s), "transcribing")
  assert.deepEqual(r.types, ["earcon:heard"])
  r = run([{ type: "final", text: "How busy is the centre right now?", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre right now?", language: "en", replace: false }])
  assert.equal(phase(r.s), "thinking")
  r = run([{ type: "turnStarted", question: "How busy is the centre right now?" }, { type: "saying" }], r.s)
  assert.equal(phase(r.s), "thinking")
  r = run([{ type: "audioStarted" }], r.s)
  assert.equal(phase(r.s), "speaking")
  // The opening words are said while the tools still work: back to thinking, not to listening.
  r = run([{ type: "audioDone" }], r.s)
  assert.equal(phase(r.s), "thinking")
  assert.deepEqual(r.types, [])
  r = run([{ type: "saying" }, { type: "audioStarted" }, { type: "turnEnded" }], r.s)
  assert.equal(phase(r.s), "speaking")
  r = run([{ type: "audioDone" }], r.s)
  assert.equal(phase(r.s), "listening")
  assert.deepEqual(r.types, ["earcon:listen"]) // hands-free: their turn
  assert.equal(r.s.language, "en")
})

test("a final the listener commits on its own works the same, and an answer with nothing to say listens again", () => {
  const r = run([{ type: "words", count: 3 }, { type: "final", text: "Is it raining?", language: "en" }], listening)
  assert.deepEqual(asked(r.effects).map((e) => e.text), ["Is it raining?"])
  const done = run([{ type: "turnStarted", question: "Is it raining?" }, { type: "turnEnded" }], r.s)
  assert.equal(phase(done.s), "listening")
  assert.deepEqual(done.types, ["earcon:listen"])
})

test("a noise during the answer does not stop it: one word is not enough, and no words is nothing", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }], answering()).s
  const r = run([{ type: "words", count: 1 }], speaking)
  assert.equal(phase(r.s), "speaking")
  assert.deepEqual(r.types, [])
  assert.equal(r.s.turn, "running")
  // A final for words that never counted (a noise, the twin's own voice) asks nothing.
  assert.deepEqual(run([{ type: "final", text: "huh", language: "en" }], r.s).effects, [])
})

test("talking over a running answer stops it and asks both as one question in its place", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }], answering()).s
  let r = run([{ type: "words", count: 2 }], speaking)
  assert.deepEqual(r.types, ["stopAudio", "stopTurn"])
  assert.equal(phase(r.s), "hearing")
  r = run([{ type: "committing" }, { type: "final", text: "on Saturday night", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre on Saturday night", language: "en", replace: true }])
})

test("talking over a finished answer is a new question", () => {
  const finishing = run([{ type: "saying" }, { type: "audioStarted" }, { type: "turnEnded" }], answering()).s
  let r = run([{ type: "words", count: 3 }], finishing)
  assert.deepEqual(r.types, ["stopAudio"])
  r = run([{ type: "final", text: "And parking?", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "And parking?", language: "en", replace: false }])
})

test("going on before the answer has a word joins the two", () => {
  const r = run([...say("on Saturday night?")], answering())
  assert.deepEqual(r.types.filter((t) => t !== "earcon:heard"), ["stopTurn", "ask"])
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre on Saturday night?", language: "en", replace: true }])
})

test("going on after their turn was ended joins the parts into one question", () => {
  let r = run([{ type: "words", count: 3 }, { type: "committing" }], listening)
  r = run([{ type: "words", count: 2 }], r.s) // they went on talking
  r = run([{ type: "final", text: "How busy is", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [])
  assert.equal(phase(r.s), "hearing")
  r = run([{ type: "committing" }, { type: "final", text: "Ledras Street?", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is Ledras Street?", language: "en", replace: false }])
})

test("nothing heard says so and keeps listening", () => {
  const r = run([{ type: "words", count: 1 }, { type: "committing" }, { type: "final", text: "  ", language: null }], listening)
  assert.equal(phase(r.s), "listening")
  assert.equal(r.s.problem?.kind, "nothing_heard")
  assert.deepEqual(r.types, ["earcon:heard", "earcon:nothing"])
  assert.equal(run([{ type: "words", count: 1 }], r.s).s.problem, null) // cleared once they talk
})

test("a listener that fails ends the talk with the reason; a one-off is shown and the talk goes on", () => {
  const hearing = run([{ type: "words", count: 2 }], listening).s
  const lost = run([{ type: "listenFailed", problem: { kind: "listen_failed", text: "Lost the speech service." } }], hearing)
  assert.equal(phase(lost.s), "off")
  assert.deepEqual(lost.types, ["stopAudio", "closeMic", "earcon:error"])
  const limit = run([{ type: "listenFailed", problem: { kind: "limit", text: "Hourly limit." } }], hearing)
  assert.equal(limit.s.problem?.kind, "limit")
  const once = run([{ type: "listenFailed", problem: { kind: "nothing_heard", text: "Say it again." } }], hearing)
  assert.equal(phase(once.s), "listening")
})

test("a minute of quiet stops the stream, but never in the middle of an answer", () => {
  assert.equal(run([{ type: "idle" }], answering()).s.on, true)
  const r = run([{ type: "idle" }], listening)
  assert.equal(phase(r.s), "off")
  assert.equal(r.s.problem?.kind, "idle")
  assert.deepEqual(r.types, ["closeMic", "earcon:end"])
})

test("a refused microphone ends the start with a problem", () => {
  const r = run([{ type: "start" }, { type: "micFailed", problem: { kind: "mic_denied", text: "Allow the microphone." } }])
  assert.equal(phase(r.s), "off")
  assert.equal(r.s.problem?.kind, "mic_denied")
  assert.deepEqual(r.types, ["openMic", "closeMic", "earcon:error"])
  assert.equal(run([{ type: "start" }], r.s).s.problem, null)
})

test("a voice that fails leaves the answer as text and keeps listening", () => {
  const waiting = run([{ type: "saying" }], answering()).s
  const r = run([{ type: "speakFailed", problem: { kind: "speak_failed", text: "Speech failed." } }], waiting)
  assert.deepEqual(r.types, ["stopAudio", "earcon:error"])
  assert.equal(phase(r.s), "thinking") // the turn still runs, silently
  const later = run([{ type: "saying" }, { type: "turnEnded" }], r.s)
  assert.equal(later.s.voice, "silent") // the rest is not said
  assert.equal(phase(later.s), "listening")
})

test("a used-up allowance for speech: the talk goes on as text, and says why", () => {
  const waiting = run([{ type: "saying" }], answering()).s
  const r = run([{ type: "speakFailed", problem: { kind: "speech_limit", text: "Today's allowance for spoken answers is used up." } }], waiting)
  assert.equal(r.s.muted, true)
  const next = run([{ type: "turnEnded" }, ...say("And parking?"), { type: "turnStarted", question: "And parking?" }, { type: "saying" }], r.s)
  assert.equal(next.s.voice, "silent") // nothing more is said
  assert.equal(next.s.problem?.kind, "speech_limit") // and the reason stays on show
  assert.deepEqual(asked(next.effects).map((e) => e.text), ["And parking?"]) // hearing still works
  assert.equal(run([{ type: "end" }, { type: "start" }], next.s).s.muted, false) // a new talk tries again
})

test("Esc stops the voice; the answer goes on as text and the twin listens", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }], answering()).s
  const r = run([{ type: "stopSpeech" }], speaking)
  assert.deepEqual(r.types, ["stopAudio"])
  assert.equal(r.s.turn, "running")
  assert.equal(run([{ type: "saying" }], r.s).s.voice, "silent")
  assert.equal(phase(run([{ type: "turnEnded" }], r.s).s), "listening")
})

test("a follow-up chip during the talk is answered aloud, cutting the previous voice", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }, { type: "turnEnded" }], answering()).s
  const r = run([{ type: "turnStarted", question: "Show it in 3D" }], speaking)
  assert.deepEqual(r.types, ["stopAudio"])
  assert.equal(phase(r.s), "thinking")
  assert.equal(run([{ type: "saying" }], r.s).s.voice, "waiting")
})

test("push to talk: their turn lasts while Space is held, and holding it interrupts at once", () => {
  let r = run([{ type: "pttDown" }])
  assert.deepEqual(r.types, ["openMic"])
  r = run([{ type: "micReady" }, { type: "final", text: "Parking near", language: "en" }], r.s)
  assert.equal(phase(r.s), "hearing") // a pause while Space is held does not end the turn
  assert.deepEqual(asked(r.effects), [])
  r = run([{ type: "pttUp" }], r.s)
  assert.deepEqual(r.types, ["commit", "earcon:heard"])
  r = run([{ type: "final", text: "Eleftheria Square", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects).map((e) => e.text), ["Parking near Eleftheria Square"])
  const speaking = run([{ type: "turnStarted", question: "Parking near Eleftheria Square" }, { type: "saying" }, { type: "audioStarted" }], r.s).s
  r = run([{ type: "pttDown" }], speaking)
  assert.deepEqual(r.types, ["stopAudio", "stopTurn"])
  // Let go with nothing said: the stopped question is asked again rather than lost.
  r = run([{ type: "pttUp" }, { type: "final", text: "", language: null }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "Parking near Eleftheria Square", language: "en", replace: true }])
})

test("events after the talk has ended change nothing", () => {
  const ended = run([{ type: "words", count: 2 }, { type: "end" }], listening).s
  assert.deepEqual(run([{ type: "final", text: "late", language: "en" }, { type: "committing" }], ended).effects, [])
})

test("joining words", () => {
  assert.equal(joinWords("How busy is", "Ledras?"), "How busy is Ledras?")
  assert.equal(joinWords("", " Ledras "), "Ledras")
  assert.equal(joinWords("Ledras", ""), "Ledras")
})

test("the session's time running out ends the talk with its own words", () => {
  const r = run([{ type: "idle", text: "Stopped listening after 20 minutes." }], listening)
  assert.equal(r.s.problem?.text, "Stopped listening after 20 minutes.")
  assert.equal(phase(r.s), "off")
})

test("Space let go before the microphone opened: nothing hangs, and it says why", () => {
  let r = run([{ type: "pttDown" }, { type: "pttUp" }])
  assert.deepEqual(r.types, ["openMic"]) // no commit: there is no listener yet
  assert.equal(r.s.committing, false)
  assert.equal(r.s.problem?.kind, "nothing_heard")
  assert.equal(phase(run([{ type: "micReady" }], r.s).s), "listening")
  // During a talk whose microphone is reopening, a stopped question is asked again.
  const reopening = { ...answering(), micReady: false }
  r = run([{ type: "pttDown" }, { type: "pttUp" }], reopening)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre", language: "en", replace: true }])
})

test("an empty final ends a turn we ended, whether or not there was a question waiting", () => {
  const committed = run([{ type: "words", count: 2 }, { type: "committing" }], listening).s
  assert.equal(phase(run([{ type: "final", text: "", language: null }], committed).s), "listening")
  const pushed = run([{ type: "pttDown" }, { type: "pttUp" }], listening).s
  assert.equal(phase(pushed), "transcribing")
  assert.equal(phase(run([{ type: "final", text: "", language: null }], pushed).s), "listening")
})

test("the session's end is hard: it ends the talk while it answers, speaks or waits for words", () => {
  for (const from of [
    run([{ type: "saying" }, { type: "audioStarted" }], answering()).s,
    run([{ type: "words", count: 3 }, { type: "committing" }], listening).s,
    run([{ type: "words", count: 3 }], listening).s,
  ]) {
    const r = run([{ type: "sessionOver" }], from)
    assert.equal(phase(r.s), "off")
    assert.deepEqual(r.types, ["stopAudio", "closeMic", "earcon:end"])
    assert.match(r.s.problem?.text ?? "", /20 minutes/)
  }
  assert.deepEqual(run([{ type: "sessionOver" }]).effects, []) // off already: nothing
})
