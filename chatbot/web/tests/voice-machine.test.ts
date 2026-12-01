// The spoken conversation's state machine (src/lib/voice/machine.ts). `npm test`.
import assert from "node:assert/strict"
import { test } from "node:test"

import { initial, joinWords, phase, step, type Effect, type Event, type State } from "../src/lib/voice/machine.ts"

const AUDIO = new Float32Array(16000)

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

const listening = run([{ type: "start" }, { type: "micReady" }]).s

// A spoken question that was asked and is now being answered.
function answering(from = listening) {
  return run([
    { type: "speechStart" }, { type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO },
    { type: "heard", id: 1, text: "How busy is the centre", language: "en" },
    { type: "turnStarted", question: "How busy is the centre" },
  ], from).s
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
  let r = run([{ type: "speechStart" }], listening)
  assert.equal(phase(r.s), "hearing")
  r = run([{ type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO }], r.s)
  assert.equal(phase(r.s), "transcribing")
  assert.deepEqual(r.types, ["transcribe"])
  r = run([{ type: "heard", id: 1, text: "How busy is the centre right now?", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre right now?", language: "en", replace: false }])
  assert.equal(phase(r.s), "thinking")
  r = run([{ type: "turnStarted", question: "How busy is the centre right now?" }, { type: "saying" }], r.s)
  assert.equal(phase(r.s), "thinking")
  r = run([{ type: "audioStarted" }], r.s)
  assert.equal(phase(r.s), "speaking")
  assert.deepEqual(r.types, ["strict"])
  // The preamble is said while the tools still work: back to thinking, not to listening.
  r = run([{ type: "audioDone" }], r.s)
  assert.equal(phase(r.s), "thinking")
  assert.deepEqual(r.types, ["strict"])
  r = run([{ type: "saying" }, { type: "audioStarted" }, { type: "turnEnded" }], r.s)
  assert.equal(phase(r.s), "speaking")
  r = run([{ type: "audioDone" }], r.s)
  assert.equal(phase(r.s), "listening")
  assert.deepEqual(r.types, ["strict", "earcon:listen"]) // hands-free: their turn
  assert.equal(r.s.language, "en")
})

test("an answer with nothing to say goes straight back to listening", () => {
  const r = run([{ type: "turnEnded" }], answering())
  assert.equal(phase(r.s), "listening")
  assert.deepEqual(r.types, ["earcon:listen"])
})

test("a cough during the answer does not stop it", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }], answering()).s
  const r = run([{ type: "speechStart" }, { type: "misfire" }], speaking)
  assert.equal(phase(r.s), "speaking")
  assert.deepEqual(r.types, [])
  assert.equal(r.s.turn, "running")
})

test("talking over a running answer stops it and asks both as one question in its place", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }], answering()).s
  let r = run([{ type: "speechStart" }], speaking)
  assert.equal(phase(r.s), "speaking") // not confirmed yet
  r = run([{ type: "speechConfirmed" }], r.s)
  assert.deepEqual(r.types, ["stopAudio", "strict", "stopTurn"])
  assert.equal(phase(r.s), "hearing")
  r = run([{ type: "speechEnd", audio: AUDIO }, { type: "heard", id: 2, text: "on Saturday night", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre on Saturday night", language: "en", replace: true }])
})

test("talking over a finished answer is a new question", () => {
  const finishing = run([{ type: "saying" }, { type: "audioStarted" }, { type: "turnEnded" }], answering()).s
  let r = run([{ type: "speechStart" }, { type: "speechConfirmed" }], finishing)
  assert.deepEqual(r.types, ["stopAudio", "strict"])
  r = run([{ type: "speechEnd", audio: AUDIO }, { type: "heard", id: 2, text: "And parking?", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "And parking?", language: "en", replace: false }])
})

test("going on after a pause joins the utterances, while they are being heard", () => {
  let r = run([{ type: "speechStart" }, { type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO }], listening)
  r = run([{ type: "speechStart" }, { type: "speechConfirmed" }], r.s) // before the first is heard
  r = run([{ type: "heard", id: 1, text: "How busy is", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), []) // still talking
  r = run([{ type: "speechEnd", audio: AUDIO }, { type: "heard", id: 2, text: "Ledras Street", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is Ledras Street", language: "en", replace: false }])
})

test("going on after a pause joins the utterances, while the answer is being worked out", () => {
  const thinking = answering()
  let r = run([{ type: "speechStart" }], thinking)
  assert.deepEqual(r.types, []) // a start alone stops nothing
  r = run([{ type: "speechConfirmed" }], r.s)
  assert.deepEqual(r.types, ["stopTurn"])
  r = run([{ type: "speechEnd", audio: AUDIO }, { type: "heard", id: 2, text: "on Saturday night?", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "How busy is the centre on Saturday night?", language: "en", replace: true }])
})

test("nothing heard says so and keeps listening", () => {
  const r = run([{ type: "speechStart" }, { type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO },
    { type: "heard", id: 1, text: "  ", language: null }], listening)
  assert.equal(phase(r.s), "listening")
  assert.equal(r.s.problem?.kind, "nothing_heard")
  assert.deepEqual(r.types, ["transcribe", "earcon:nothing"])
  const again = run([{ type: "speechStart" }], r.s)
  assert.equal(again.s.problem, null) // cleared once they talk
})

test("a hearing that fails is shown and the talk goes on; one that cannot work ends it", () => {
  const sent = run([{ type: "speechStart" }, { type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO }], listening).s
  const failed = run([{ type: "hearFailed", id: 1, problem: { kind: "hear_failed", text: "The speech service could not be reached." } }], sent)
  assert.equal(phase(failed.s), "listening")
  assert.equal(failed.s.problem?.kind, "hear_failed")
  const fatal = run([{ type: "hearFailed", id: 1, problem: { kind: "limit", text: "Hourly limit." } }], sent)
  assert.equal(phase(fatal.s), "off")
  assert.deepEqual(fatal.types, ["stopAudio", "closeMic", "earcon:error"])
  assert.equal(fatal.s.problem?.kind, "limit")
})

test("a refused microphone ends the start with a problem", () => {
  const r = run([{ type: "start" }, { type: "micFailed", problem: { kind: "mic_denied", text: "Allow the microphone." } }])
  assert.equal(phase(r.s), "off")
  assert.equal(r.s.problem?.kind, "mic_denied")
  assert.deepEqual(r.types, ["openMic", "closeMic", "earcon:error"])
  const again = run([{ type: "start" }], r.s)
  assert.equal(again.s.problem, null)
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

test("Esc stops the voice; the answer goes on as text and the twin listens", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }], answering()).s
  const r = run([{ type: "stopSpeech" }], speaking)
  assert.deepEqual(r.types, ["stopAudio", "strict"])
  assert.equal(r.s.turn, "running")
  assert.equal(run([{ type: "saying" }], r.s).s.voice, "silent")
  assert.equal(phase(run([{ type: "turnEnded" }], r.s).s), "listening")
})

test("a follow-up chip during the talk is answered aloud, cutting the previous voice", () => {
  const speaking = run([{ type: "saying" }, { type: "audioStarted" }, { type: "turnEnded" }], answering()).s
  const r = run([{ type: "turnStarted", question: "Show it in 3D" }], speaking)
  assert.deepEqual(r.types, ["stopAudio", "strict"])
  assert.equal(phase(r.s), "thinking")
  assert.equal(run([{ type: "saying" }], r.s).s.voice, "waiting")
})

test("push to talk: no endpointing, and holding Space interrupts without confirming", () => {
  let r = run([{ type: "pttDown" }])
  assert.deepEqual(r.types, ["openMic"])
  r = run([{ type: "micReady" }, { type: "speechStart" }, { type: "speechEnd", audio: AUDIO }], r.s)
  assert.equal(phase(r.s), "hearing") // the endpointer's end is ignored while Space is held
  r = run([{ type: "pttUp", audio: AUDIO }, { type: "heard", id: 1, text: "Parking near me", language: "en" }], r.s)
  assert.deepEqual(asked(r.effects).map((e) => e.text), ["Parking near me"])
  const speaking = run([{ type: "turnStarted", question: "Parking near me" }, { type: "saying" }, { type: "audioStarted" }], r.s).s
  r = run([{ type: "pttDown" }], speaking)
  assert.deepEqual(r.types, ["stopAudio", "strict", "stopTurn"])
  // A tap of Space too short to hear asks the stopped question again rather than losing it.
  r = run([{ type: "pttUp", audio: new Float32Array(100) }], r.s)
  assert.deepEqual(asked(r.effects), [{ type: "ask", text: "Parking near me", language: "en", replace: true }])
})

test("results for an utterance that was dropped are ignored", () => {
  const ended = run([{ type: "speechStart" }, { type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO }, { type: "end" }], listening).s
  const r = run([{ type: "heard", id: 1, text: "late", language: "en" }], ended)
  assert.deepEqual(r.effects, [])
})

test("joining words", () => {
  assert.equal(joinWords("How busy is", "Ledras?"), "How busy is Ledras?")
  assert.equal(joinWords("", " Ledras "), "Ledras")
  assert.equal(joinWords("Ledras", ""), "Ledras")
})

test("a used-up allowance for speech: the talk goes on as text, and says why", () => {
  const waiting = run([{ type: "saying" }], answering()).s
  const r = run([{ type: "speakFailed", problem: { kind: "speech_limit", text: "Today's allowance for spoken answers is used up." } }], waiting)
  assert.equal(r.s.muted, true)
  const next = run([{ type: "turnEnded" }, { type: "speechStart" }, { type: "speechConfirmed" }, { type: "speechEnd", audio: AUDIO },
    { type: "heard", id: 2, text: "And parking?", language: "en" }, { type: "turnStarted", question: "And parking?" }, { type: "saying" }], r.s)
  assert.equal(next.s.voice, "silent") // nothing more is said
  assert.equal(next.s.problem?.kind, "speech_limit") // and the reason stays on show
  assert.deepEqual(asked(next.effects).map((e) => e.text), ["And parking?"]) // hearing still works
  assert.equal(run([{ type: "end" }, { type: "start" }], next.s).s.muted, false) // a new talk tries again
})
