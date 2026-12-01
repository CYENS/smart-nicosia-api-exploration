/* The spoken conversation as a pure state machine: a state and an event in, the next state and
   the effects to run out. The microphone, the endpointing, the playback and the network are thin
   effects around it (lib/voice/conversation.ts), so the hard parts are here and tested:

   - Hands-free: after the twin has said its answer it listens again, until the person ends it.
   - Talking over the twin stops its voice at once, but only once the speech is confirmed (a cough
     is not a question), and while it talks the endpointing is stricter, so it does not interrupt
     itself through the speakers.
   - Joining: if the person goes on talking after being cut off at a pause, before the answer has
     finished, the running turn is stopped (the server forgets it) and the two utterances are
     asked as one question in its place. Once an answer is complete, new words are a new question.
   - Every failure leaves a problem to show in plain words and a state that still works. */

export type Phase = "off" | "starting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking"

export type ProblemKind =
  | "insecure" | "unsupported" | "mic_denied" | "no_mic" | "mic_failed" | "model_failed" // the microphone
  | "unavailable" | "limit" | "hear_failed" | "nothing_heard" | "too_long" // hearing
  | "speak_failed" | "speech_limit" // saying the answer; the allowance for it is used up
export type Problem = { kind: ProblemKind; text: string }

// Problems after which nothing can work until something changes: the conversation ends.
const FATAL: ReadonlySet<ProblemKind> = new Set(["insecure", "unsupported", "mic_denied", "no_mic", "mic_failed", "model_failed", "unavailable", "limit"])
// Problems that stay on show while the talk goes on: the answers come as text from now on.
const STICKY: ReadonlySet<ProblemKind> = new Set(["speech_limit"])

export type Clip = { id: number; text: string | null; language: string | null }

export type State = {
  on: boolean
  micReady: boolean
  ptt: boolean // Space is held: the microphone takes everything, no endpointing
  speaking: boolean // the person is talking (the endpointer says so, or Space is held)
  candidate: boolean // speech began while the twin talks, not confirmed yet
  clips: Clip[] // utterances sent to be heard, in order, until they are asked
  pending: string // words heard but not asked yet: they go before the next ones
  nextClip: number
  turn: "none" | "running" | "done" // the spoken turn's answer
  asked: string // the question it asked, to join to if they go on talking
  voice: "silent" | "waiting" | "playing" // the twin's voice: sentences queued, or playing
  silenced: boolean // Esc (or a failure): the rest of this answer is not said
  muted: boolean // the allowance for spoken answers is used up: answers come as text
  language: string | null // the language last heard
  problem: Problem | null
}

export type Event =
  | { type: "start" }
  | { type: "micReady" }
  | { type: "micFailed"; problem: Problem }
  | { type: "end" }
  | { type: "speechStart" }
  | { type: "speechConfirmed" }
  | { type: "misfire" }
  | { type: "speechEnd"; audio: Float32Array }
  | { type: "pttDown" }
  | { type: "pttUp"; audio: Float32Array | null }
  | { type: "heard"; id: number; text: string; language: string | null }
  | { type: "hearFailed"; id: number; problem: Problem }
  | { type: "turnStarted"; question: string }
  | { type: "turnEnded" }
  | { type: "saying" }
  | { type: "audioStarted" }
  | { type: "audioDone" }
  | { type: "speakFailed"; problem: Problem }
  | { type: "stopSpeech" }
  | { type: "dismiss" }

export type Earcon = "listen" | "heard" | "nothing" | "error" | "end"

export type Effect =
  | { type: "openMic" }
  | { type: "closeMic" }
  | { type: "strict"; on: boolean } // stricter endpointing while the twin talks
  | { type: "transcribe"; id: number; audio: Float32Array }
  | { type: "ask"; text: string; language: string | null; replace: boolean } // replace: the stopped turn
  | { type: "stopTurn" }
  | { type: "stopAudio" }
  | { type: "earcon"; sound: Earcon }

export const initial: State = {
  on: false, micReady: false, ptt: false, speaking: false, candidate: false, clips: [], pending: "",
  nextClip: 1, turn: "none", asked: "", voice: "silent", silenced: false, muted: false, language: null, problem: null,
}

export function phase(s: State): Phase {
  if (!s.on) return "off"
  if (!s.micReady) return "starting"
  if (s.speaking) return "hearing"
  if (s.voice === "playing") return "speaking"
  if (s.clips.length) return "transcribing"
  if (s.turn === "running" || s.voice === "waiting") return "thinking"
  return "listening"
}

// Two utterances as one question.
export function joinWords(a: string, b: string) {
  const x = a.trim()
  const y = b.trim()
  return x && y ? `${x} ${y}` : x || y
}

const MIN_PTT_SAMPLES = 16000 * 0.25

type Out = { state: State; effects: Effect[] }

export function step(s: State, ev: Event): Out {
  const fx: Effect[] = []
  const out = (state: State): Out => ({ state, effects: fx })

  switch (ev.type) {
    case "start":
      if (s.on) return out(s)
      fx.push({ type: "openMic" })
      return out({ ...initial, on: true, nextClip: s.nextClip, language: s.language })

    case "micReady":
      if (!s.on) { fx.push({ type: "closeMic" }); return out(s) }
      if (s.micReady) return out(s)
      fx.push({ type: "earcon", sound: "listen" })
      return out({ ...s, micReady: true })

    case "micFailed":
      fx.push({ type: "closeMic" }, { type: "earcon", sound: "error" })
      return out({ ...initial, nextClip: s.nextClip, language: s.language, problem: ev.problem })

    case "end":
      if (!s.on) return out({ ...s, problem: null })
      fx.push({ type: "stopAudio" }, { type: "closeMic" }, { type: "earcon", sound: "end" })
      // A running answer goes on as text: ending the talk is not Stop.
      return out({ ...initial, nextClip: s.nextClip, language: s.language })

    case "speechStart":
      if (!s.on || !s.micReady || s.ptt) return out(s)
      if (s.voice === "playing") return out({ ...s, candidate: true }) // wait for it to be real
      return out({ ...s, speaking: true, problem: transient(s.problem) })

    case "speechConfirmed": {
      if (!s.on || !s.micReady || s.ptt) return out(s)
      const next = interrupt(s, fx)
      return out({ ...next, speaking: true, candidate: false, problem: transient(s.problem) })
    }

    case "misfire":
      return out(settle({ ...s, speaking: s.ptt, candidate: false }, fx))

    case "speechEnd": {
      if (!s.on || s.ptt) return out(s)
      if (s.candidate && !s.speaking) return out({ ...s, candidate: false }) // never confirmed
      return out(hear({ ...s, speaking: false, candidate: false }, ev.audio, fx))
    }

    case "pttDown": {
      if (s.ptt) return out(s)
      if (!s.on) {
        fx.push({ type: "openMic" })
        return out({ ...initial, on: true, ptt: true, speaking: true, nextClip: s.nextClip, language: s.language })
      }
      // Holding Space is a deliberate interruption: nothing to confirm.
      const next = interrupt(s, fx)
      return out({ ...next, ptt: true, speaking: true, candidate: false, problem: transient(s.problem) })
    }

    case "pttUp": {
      if (!s.ptt) return out(s)
      const released = { ...s, ptt: false, speaking: false }
      if (!ev.audio || ev.audio.length < MIN_PTT_SAMPLES) return out(settle(released, fx))
      return out(hear(released, ev.audio, fx))
    }

    case "heard": {
      if (!s.clips.some((c) => c.id === ev.id)) return out(s) // ended or replaced meanwhile
      const clips = s.clips.map((c) => (c.id === ev.id ? { ...c, text: ev.text, language: ev.language } : c))
      return out(settle({ ...s, clips, language: ev.language ?? s.language }, fx))
    }

    case "hearFailed": {
      if (!s.clips.some((c) => c.id === ev.id)) return out(s)
      if (FATAL.has(ev.problem.kind)) {
        fx.push({ type: "stopAudio" }, { type: "closeMic" }, { type: "earcon", sound: "error" })
        return out({ ...initial, nextClip: s.nextClip, language: s.language, problem: ev.problem })
      }
      fx.push({ type: "earcon", sound: "error" })
      const clips = s.clips.filter((c) => c.id !== ev.id)
      return out(settle({ ...s, clips, problem: ev.problem }, fx))
    }

    case "turnStarted":
      // A spoken turn began: asked here, or a follow-up chip, Retry or Edit during the talk.
      if (s.voice !== "silent") fx.push({ type: "stopAudio" })
      if (s.voice === "playing") fx.push({ type: "strict", on: false })
      return out({ ...s, turn: "running", asked: ev.question, voice: "silent", silenced: false })

    case "turnEnded": {
      if (s.turn !== "running") return out(s)
      const next = { ...s, turn: "done" as const }
      if (s.on && s.micReady && s.voice === "silent" && !s.speaking && !s.clips.length) fx.push({ type: "earcon", sound: "listen" })
      return out(next)
    }

    case "saying":
      if (!s.on || s.silenced || s.muted || s.voice !== "silent") return out(s)
      return out({ ...s, voice: "waiting" })

    case "audioStarted":
      if (!s.on || s.silenced || s.voice === "playing") return out(s)
      fx.push({ type: "strict", on: true })
      return out({ ...s, voice: "playing" })

    case "audioDone": {
      if (s.voice === "silent") return out(s)
      if (s.voice === "playing") fx.push({ type: "strict", on: false })
      // Hands-free: the answer is said, so it is their turn again.
      if (s.on && s.turn !== "running" && !s.speaking) fx.push({ type: "earcon", sound: "listen" })
      return out({ ...s, voice: "silent", candidate: false })
    }

    case "speakFailed":
      if (s.voice !== "silent") fx.push({ type: "stopAudio" })
      if (s.voice === "playing") fx.push({ type: "strict", on: false })
      fx.push({ type: "earcon", sound: "error" })
      return out({ ...s, voice: "silent", silenced: true, muted: s.muted || ev.problem.kind === "speech_limit", candidate: false, problem: ev.problem })

    case "stopSpeech":
      // Esc: the voice stops; the answer still comes as text, and the twin listens.
      if (s.voice !== "silent") fx.push({ type: "stopAudio" })
      if (s.voice === "playing") fx.push({ type: "strict", on: false })
      return out({ ...s, voice: "silent", silenced: s.turn === "running" || s.voice !== "silent", candidate: false })

    case "dismiss":
      return out({ ...s, problem: null })
  }
}

// "Nothing heard" and failures of one utterance clear once they talk again.
function transient(p: Problem | null) {
  return p && !FATAL.has(p.kind) && !STICKY.has(p.kind) ? null : p
}

/* They talk while the twin answers. Its voice stops at once. A turn still running is stopped and
   its question kept, to ask with what they say now; a finished one stays, and this is new. */
function interrupt(s: State, fx: Effect[]): State {
  let next = s
  if (s.voice !== "silent") {
    fx.push({ type: "stopAudio" })
    if (s.voice === "playing") fx.push({ type: "strict", on: false })
    next = { ...next, voice: "silent", silenced: true }
  }
  if (s.turn === "running") {
    fx.push({ type: "stopTurn" })
    next = { ...next, turn: "none", pending: joinWords(s.asked, s.pending), asked: "", silenced: true }
  }
  return next
}

// An utterance ended: send it to be heard.
function hear(s: State, audio: Float32Array, fx: Effect[]): State {
  const id = s.nextClip
  fx.push({ type: "transcribe", id, audio })
  return { ...s, clips: [...s.clips, { id, text: null, language: null }], nextClip: id + 1 }
}

/* Once every utterance in hand is heard and they are not talking, ask them as one question. */
function settle(s: State, fx: Effect[]): State {
  if (s.speaking || s.clips.some((c) => c.text === null)) return s
  const words = s.clips.reduce((all, c) => joinWords(all, c.text ?? ""), s.pending)
  const language = [...s.clips].reverse().find((c) => c.language)?.language ?? s.language
  const replace = Boolean(s.pending) // a stopped turn's question is in it: ask in its place
  const next = { ...s, clips: [], pending: "", language }
  if (!s.clips.length && !s.pending) return next
  if (!words.trim()) {
    fx.push({ type: "earcon", sound: "nothing" })
    return { ...next, problem: { kind: "nothing_heard", text: "I didn't catch anything. Try again, a little closer to the microphone." } }
  }
  fx.push({ type: "ask", text: words, language, replace })
  return { ...next, turn: "running", asked: words, silenced: false, voice: "silent", problem: transient(s.problem) }
}
