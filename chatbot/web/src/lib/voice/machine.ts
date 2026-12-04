/* The spoken conversation as a pure state machine: a state and an event in, the next state and
   the effects to run out. Listening (a realtime speech service, lib/voice/listener.ts), the voice
   (speaker.ts), the chat and the network are thin effects around it (conversation.ts), so the
   hard parts are here and tested:

   - Hands-free: after the twin has said its answer it listens again, until the person ends it.
   - Talking over the twin stops its voice at once, but only for words (a cough makes none), at
     least two of them while it answers, and never its own words heard back through the speakers
     (the driver filters those out before they get here).
   - Joining: if the person goes on talking before the answer is complete, the running turn is
     stopped (the server forgets it) and both are asked as one question in its place. Once an
     answer is complete, new words are a new question. A pause in the middle of a sentence is
     the listener's business: it waits for the end of the turn, not the first silence.
   - Every failure leaves a problem to show in plain words and a state that still works. */

export type Phase = "off" | "starting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "reconnecting"

export type ProblemKind =
  | "insecure" | "unsupported" | "mic_denied" | "no_mic" | "mic_failed" // the microphone
  | "unavailable" | "limit" | "listen_failed" | "hear_failed" | "nothing_heard" // hearing
  | "idle" // nothing said for a while: listening stopped so it doesn't bill
  | "speak_failed" | "speech_limit" // saying the answer; the allowance for it is used up
export type Problem = { kind: ProblemKind; text: string }

// Problems after which nothing can work until something changes: the conversation ends.
const FATAL: ReadonlySet<ProblemKind> = new Set(["insecure", "unsupported", "mic_denied", "no_mic", "mic_failed", "unavailable", "limit", "listen_failed", "idle"])
// Problems that stay on show while the talk goes on: the answers come as text from now on.
const STICKY: ReadonlySet<ProblemKind> = new Set(["speech_limit"])

export type State = {
  on: boolean
  micReady: boolean
  ptt: boolean // Space is held: their turn lasts until it is let go
  speaking: boolean // their words are arriving
  committing: boolean // their turn is over; the final words are on their way
  more: boolean // they went on talking after their turn was ended: wait for the rest
  pending: string // words heard but not asked yet: a stopped turn's question, or what Space held
  replacing: boolean // pending holds a stopped turn's question: ask in its place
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
  | { type: "words"; count: number } // words of theirs are arriving (never the twin's echo)
  | { type: "committing" } // their turn has ended (the listener is sure enough)
  | { type: "final"; text: string; language: string | null } // the words of a turn, settled
  | { type: "listenFailed"; problem: Problem }
  | { type: "idle"; text?: string } // nothing said for a while, nothing going on
  | { type: "sessionOver" } // the session's time is up: it ends whatever is going on
  | { type: "pttDown" }
  | { type: "pttUp" }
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
  | { type: "commit" } // end their turn now (Space let go)
  | { type: "ask"; text: string; language: string | null; replace: boolean } // replace: the stopped turn
  | { type: "stopTurn" }
  | { type: "stopAudio" }
  | { type: "earcon"; sound: Earcon }

export const initial: State = {
  on: false, micReady: false, ptt: false, speaking: false, committing: false, more: false, pending: "", replacing: false,
  turn: "none", asked: "", voice: "silent", silenced: false, muted: false, language: null, problem: null,
}

export function phase(s: State): Phase {
  if (!s.on) return "off"
  if (!s.micReady) return "starting"
  if (s.committing) return "transcribing"
  if (s.speaking) return "hearing"
  if (s.voice === "playing") return "speaking"
  if (s.turn === "running" || s.voice === "waiting") return "thinking"
  return "listening"
}

// Two utterances as one question.
export function joinWords(a: string, b: string) {
  const x = a.trim()
  const y = b.trim()
  return x && y ? `${x} ${y}` : x || y
}

// While the twin answers, it takes two words to cut it short: one is too easily a noise.
const WORDS_TO_INTERRUPT = 2

type Out = { state: State; effects: Effect[] }

export function step(s: State, ev: Event): Out {
  const fx: Effect[] = []
  const out = (state: State): Out => ({ state, effects: fx })
  const off = (problem: Problem | null): State => ({ ...initial, language: s.language, problem })

  switch (ev.type) {
    case "start":
      if (s.on) return out(s)
      fx.push({ type: "openMic" })
      return out({ ...initial, on: true, language: s.language })

    case "micReady":
      if (!s.on) { fx.push({ type: "closeMic" }); return out(s) }
      if (s.micReady) return out(s)
      if (!s.ptt) fx.push({ type: "earcon", sound: "listen" })
      return out({ ...s, micReady: true })

    case "micFailed":
      fx.push({ type: "closeMic" }, { type: "earcon", sound: "error" })
      return out(off(ev.problem))

    case "end":
      if (!s.on) return out({ ...s, problem: null })
      fx.push({ type: "stopAudio" }, { type: "closeMic" }, { type: "earcon", sound: "end" })
      // A running answer goes on as text: ending the talk is not Stop.
      return out(off(null))

    case "words": {
      if (!s.on || !s.micReady || s.speaking) return out(s)
      if (s.committing) return out({ ...s, more: true }) // they went on: the next words join these
      const answering = s.voice !== "silent" || s.turn === "running"
      if (answering && ev.count < WORDS_TO_INTERRUPT) return out(s)
      return out({ ...interrupt(s, fx), speaking: true, problem: transient(s.problem) })
    }

    case "committing":
      if (!s.on || !s.speaking || s.committing || s.ptt) return out(s)
      fx.push({ type: "earcon", sound: "heard" })
      return out({ ...s, speaking: false, committing: true })

    case "final": {
      if (!s.on) return out(s)
      if (s.ptt) return out({ ...s, pending: joinWords(s.pending, ev.text), language: ev.language ?? s.language })
      // Words the person never started (noise, or the twin's own voice): not a question.
      if (!s.speaking && !s.committing) return out(s)
      // They went on talking after this part ended: keep it and wait for the rest.
      if (s.more) {
        return out({ ...s, pending: joinWords(s.pending, ev.text), committing: false, more: false, speaking: true, language: ev.language ?? s.language })
      }
      const words = joinWords(s.pending, ev.text)
      const language = ev.language ?? s.language
      const next = { ...s, speaking: false, committing: false, more: false, pending: "", replacing: false, language }
      if (!words) {
        fx.push({ type: "earcon", sound: "nothing" })
        return out({ ...next, problem: { kind: "nothing_heard", text: "I didn't catch anything. Try again, a little closer to the microphone." } })
      }
      fx.push({ type: "ask", text: words, language, replace: s.replacing })
      return out({ ...next, turn: "running", asked: words, silenced: false, voice: "silent", problem: transient(s.problem) })
    }

    case "listenFailed": {
      if (FATAL.has(ev.problem.kind)) {
        fx.push({ type: "stopAudio" }, { type: "closeMic" }, { type: "earcon", sound: "error" })
        return out(off(ev.problem))
      }
      fx.push({ type: "earcon", sound: "error" })
      return out({ ...s, speaking: false, committing: false, problem: ev.problem })
    }

    case "idle":
      // A minute of quiet with nothing going on: stop streaming, so an open tab doesn't bill.
      if (!s.on || s.speaking || s.committing || s.ptt || s.turn === "running" || s.voice !== "silent") return out(s)
      fx.push({ type: "closeMic" }, { type: "earcon", sound: "end" })
      return out(off({ kind: "idle", text: ev.text ?? "Stopped listening after a minute of quiet. Tap the microphone to talk again." }))

    case "sessionOver":
      // The hard cap: a room with a radio on may never give a quiet moment, so this ends the
      // talk whatever is happening (a running answer goes on as text).
      if (!s.on) return out(s)
      fx.push({ type: "stopAudio" }, { type: "closeMic" }, { type: "earcon", sound: "end" })
      return out(off({ kind: "idle", text: "Stopped listening after 20 minutes. Tap the microphone to carry on." }))

    case "pttDown": {
      if (s.ptt) return out(s)
      if (!s.on) {
        fx.push({ type: "openMic" })
        return out({ ...initial, on: true, ptt: true, speaking: true, language: s.language })
      }
      // Holding Space is a deliberate interruption: nothing to confirm.
      return out({ ...interrupt(s, fx), ptt: true, speaking: true, committing: false, problem: transient(s.problem) })
    }

    case "pttUp": {
      if (!s.ptt) return out(s)
      if (!s.micReady) {
        // Let go before the microphone had opened: nothing reached it. A stopped question is
        // asked again rather than lost; otherwise say why nothing was heard.
        const released = { ...s, ptt: false, speaking: false, committing: false, more: false }
        if (s.pending) {
          fx.push({ type: "ask", text: s.pending, language: s.language, replace: s.replacing })
          return out({ ...released, pending: "", replacing: false, turn: "running", asked: s.pending, silenced: false })
        }
        return out({ ...released, problem: { kind: "nothing_heard", text: "The microphone was still starting. Hold Space a moment longer, then talk." } })
      }
      fx.push({ type: "commit" }, { type: "earcon", sound: "heard" })
      return out({ ...s, ptt: false, speaking: false, committing: true })
    }

    case "turnStarted":
      // A spoken turn began: asked here, or a follow-up chip, Retry or Edit during the talk.
      if (s.voice !== "silent") fx.push({ type: "stopAudio" })
      return out({ ...s, turn: "running", asked: ev.question, voice: "silent", silenced: false })

    case "turnEnded": {
      if (s.turn !== "running") return out(s)
      if (s.on && s.micReady && s.voice === "silent" && !s.speaking && !s.committing) fx.push({ type: "earcon", sound: "listen" })
      return out({ ...s, turn: "done" })
    }

    case "saying":
      if (!s.on || s.silenced || s.muted || s.voice !== "silent") return out(s)
      return out({ ...s, voice: "waiting" })

    case "audioStarted":
      if (!s.on || s.silenced || s.voice === "playing") return out(s)
      return out({ ...s, voice: "playing" })

    case "audioDone":
      if (s.voice === "silent") return out(s)
      // Hands-free: the answer is said, so it is their turn again.
      if (s.on && s.turn !== "running" && !s.speaking && !s.committing) fx.push({ type: "earcon", sound: "listen" })
      return out({ ...s, voice: "silent" })

    case "speakFailed":
      if (s.voice !== "silent") fx.push({ type: "stopAudio" })
      fx.push({ type: "earcon", sound: "error" })
      return out({ ...s, voice: "silent", silenced: true, muted: s.muted || ev.problem.kind === "speech_limit", problem: ev.problem })

    case "stopSpeech":
      // Esc: the voice stops; the answer still comes as text, and the twin listens.
      if (s.voice !== "silent") fx.push({ type: "stopAudio" })
      return out({ ...s, voice: "silent", silenced: s.turn === "running" || s.voice !== "silent" })

    case "dismiss":
      return out({ ...s, problem: null })
  }
}

// "Nothing heard" and one-off failures clear once they talk again.
function transient(p: Problem | null) {
  return p && !FATAL.has(p.kind) && !STICKY.has(p.kind) ? null : p
}

/* They talk while the twin answers. Its voice stops at once. A turn still running is stopped and
   its question kept, to ask with what they say now, in its place; a finished one stays, and this
   is a new question. */
function interrupt(s: State, fx: Effect[]): State {
  let next = s
  if (s.voice !== "silent") {
    fx.push({ type: "stopAudio" })
    next = { ...next, voice: "silent", silenced: true }
  }
  if (s.turn === "running") {
    fx.push({ type: "stopTurn" })
    next = { ...next, turn: "none", pending: joinWords(s.asked, s.pending), replacing: true, asked: "", silenced: true }
  }
  return next
}
