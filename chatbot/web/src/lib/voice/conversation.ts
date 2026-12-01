/* The spoken conversation, running: the state machine (machine.ts) with its effects wired to the
   microphone (mic.ts), the voice (speaker.ts), the server's /api/voice routes and the chat
   (lib/chat.ts, through send's spoken flag and its store). The page reads useVoice. */
import { create } from "zustand"

import { send, setSpokenSource, stop as stopChat, toolLabel, useChat, useComposer, type Turn } from "@/lib/chat"
import { unlockAudio } from "@/lib/voice/audio"
import { playEarcon } from "@/lib/voice/earcons"
import { initial, phase, step, type Effect, type Event, type Phase, type Problem, type State } from "@/lib/voice/machine"
import { Mic, micProblem, wavBlob } from "@/lib/voice/mic"
import { SentenceCutter, sayable, sentenceLanguage, speakable } from "@/lib/voice/sentences"
import { useVoiceSettings } from "@/lib/voice/settings"
import { Speaker } from "@/lib/voice/speaker"

export type Capabilities = {
  available: boolean
  reason?: string
  provider?: string
  voices?: { id: string; name: string; languages: string[]; description: string; preview_url: string | null }[]
  default_voice?: string
  limits?: { max_clip_s: number; max_text: number }
}

export type VoiceView = {
  phase: Phase
  problem: Problem | null
  caption: string | null // the sentence being said
  asked: string // the question being answered
  tool: string | null // what the twin is doing, from TOOL_LABELS
  caps: Capabilities | null
}

export const useVoice = create<VoiceView>(() => ({ phase: "off", problem: null, caption: null, asked: "", tool: null, caps: null }))

let state: State = initial
const mic = new Mic()

// Where the time goes between the end of a question and the first sound (the latency report).
type Marks = { spoke?: number; heard?: number; sent?: number; text?: number; sentence?: number; firstByte?: number; sound?: number }
let marks: Marks = {}
let asking = false // a question of ours is on its way to the chat (else a new turn is a chip)
const timings: Record<string, number>[] = []
declare global {
  interface Window { __voiceTimings?: Record<string, number>[] }
}

function mark(key: keyof Marks) {
  if (marks[key] !== undefined) return
  marks[key] = performance.now()
  const t0 = marks.spoke ?? marks.sent
  if (key === "sound" && t0 !== undefined) {
    const row: Record<string, number> = {}
    for (const [k, v] of Object.entries(marks)) row[k] = Math.round((v as number) - t0)
    timings.push(row)
    window.__voiceTimings = timings
    console.info("[voice] ms from end of speech:", row)
  }
}

const speaker = new Speaker({
  options: () => {
    const { voice, speed } = useVoiceSettings.getState()
    // The chat turn being said, so the server counts its speech with it (the cost log).
    return { voice: voice ?? undefined, speed, run: useChat.getState().turns.at(-1)?.run }
  },
  onStart: () => { mark("sound"); dispatch({ type: "audioStarted" }) },
  onIdle: () => dispatch({ type: "audioDone" }),
  onCaption: (caption) => useVoice.setState({ caption }),
  onError: (problem) => dispatch({ type: "speakFailed", problem }),
  onFirstByte: () => mark("firstByte"),
})

export function dispatch(ev: Event) {
  // With "interrupt by voice" off, only Space and Esc cut the twin short.
  if (!useVoiceSettings.getState().interrupt && state.voice === "playing"
      && (ev.type === "speechStart" || ev.type === "speechConfirmed" || ev.type === "speechEnd")) return
  const r = step(state, ev)
  state = r.state
  useVoice.setState({ phase: phase(state), problem: state.problem, asked: state.asked })
  for (const fx of r.effects) run(fx)
}

function run(fx: Effect) {
  switch (fx.type) {
    case "openMic": void openMic(); break
    case "closeMic": void mic.close(); break
    case "strict": mic.setStrict(fx.on); break
    case "transcribe": void transcribe(fx.id, fx.audio); break
    case "ask": void ask(fx.text, fx.language, fx.replace); break
    case "stopTurn":
      if (followed) followed.ended = true // its end is not this conversation's news any more
      stopChat()
      break
    case "stopAudio": speaker.stop(); break
    case "earcon": if (useVoiceSettings.getState().sounds) playEarcon(fx.sound); break
  }
}

// -- what the server can do ----------------------------------------------------------------------

let capsLoad: Promise<Capabilities> | null = null

export function loadCapabilities(fresh = false): Promise<Capabilities> {
  if (!capsLoad || fresh) {
    capsLoad = fetch("/api/voice")
      .then((r) => (r.ok ? r.json() : { available: false, reason: `The voice service did not answer (HTTP ${r.status}). Typing works as usual.` }))
      .catch(() => ({ available: false, reason: "The server could not be reached. Check the connection and try again." }))
      .then((caps: Capabilities) => {
        useVoice.setState({ caps })
        if (!caps.available) capsLoad = null // ask again next time: it may have been set up since
        return caps
      })
  }
  return capsLoad
}

// -- the effects ---------------------------------------------------------------------------------

async function openMic() {
  const caps = await loadCapabilities()
  if (!state.on) return
  if (!caps.available) {
    dispatch({ type: "micFailed", problem: { kind: "unavailable", text: caps.reason ?? "Talking is not set up on this server. Typing works as usual." } })
    return
  }
  try {
    await mic.open({
      onSpeechStart: () => dispatch({ type: "speechStart" }),
      onSpeechConfirmed: () => dispatch({ type: "speechConfirmed" }),
      onMisfire: () => dispatch({ type: "misfire" }),
      onSpeechEnd: (audio) => { marks = { spoke: performance.now() }; dispatch({ type: "speechEnd", audio }) },
    })
    if (state.ptt) mic.startRecording()
    dispatch({ type: "micReady" })
  } catch (e) {
    dispatch({ type: "micFailed", problem: micProblem(e) })
  }
}

async function transcribe(id: number, audio: Float32Array) {
  const { language } = useVoiceSettings.getState()
  try {
    const res = await fetch(`/api/voice/transcribe?language=${language}`, { method: "POST", body: wavBlob(audio), headers: { "Content-Type": "audio/wav" } })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      const kind = body?.kind === "unavailable" || body?.kind === "limit" || body?.kind === "too_long" ? body.kind : "hear_failed"
      dispatch({ type: "hearFailed", id, problem: { kind, text: typeof body?.detail === "string" ? body.detail : `What you said could not be heard (HTTP ${res.status}). Try again.` } })
      return
    }
    mark("heard")
    dispatch({ type: "heard", id, text: String(body?.text ?? ""), language: typeof body?.language === "string" ? body.language : null })
  } catch {
    dispatch({ type: "hearFailed", id, problem: { kind: "hear_failed", text: "What you said could not be sent: the connection dropped. Try again." } })
  }
}

function whenIdle(): Promise<void> {
  if (!useChat.getState().busy) return Promise.resolve()
  return new Promise((resolve) => {
    const off = useChat.subscribe((s) => { if (!s.busy) { off(); resolve() } })
  })
}

async function ask(text: string, language: string | null, replace: boolean) {
  if (useChat.getState().busy) {
    if (followed) followed.ended = true
    stopChat()
    await whenIdle()
  }
  if (!state.on) return
  const last = useChat.getState().turns.at(-1)
  const { subjects, images } = useComposer.getState()
  mark("sent")
  asking = true
  void send(text, {
    spoken: { language },
    replace: replace && last?.spoken && last.status === "stopped" ? last : undefined,
    subjects: subjects.length ? subjects : undefined,
    images: images.length ? images : undefined,
  })
  if (subjects.length || images.length) useComposer.setState({ subjects: [], images: [], imageError: "" })
}

// -- following the answer ------------------------------------------------------------------------

type Followed = { startedAt: number; said: number; cutter: SentenceCutter; ended: boolean; language: string | null }
let followed: Followed | null = null

// The answer's words so far, as one append-only string (text parts on their own lines).
function spokenText(turn: Turn) {
  return turn.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n")
}

function working(turn: Turn): string | null {
  const trace = [...turn.parts].reverse().find((p) => p.kind === "trace")
  if (!trace || trace.kind !== "trace") return null
  const step = [...trace.items].reverse().find((i) => i.type === "step" && i.status === "running")
  if (step && step.type === "step") return toolLabel(step.name)
  return trace.items.at(-1)?.type === "thinking" ? "Thinking" : null
}

function say(sentence: string) {
  if (!state.on || state.silenced || !followed) return
  const words = speakable(sentence)
  if (!sayable(words)) return
  mark("sentence")
  speaker.say(words, sentenceLanguage(words, followed.language))
  dispatch({ type: "saying" })
}

function onChat() {
  const turn = useChat.getState().turns.at(-1)
  if (!turn) { followed = null; return }
  if (turn.spoken && turn.status === "running" && followed?.startedAt !== turn.startedAt) {
    followed = { startedAt: turn.startedAt, said: 0, cutter: new SentenceCutter(), ended: false, language: turn.spoken.language }
    if (!asking) marks = { sent: performance.now() } // a chip, Retry or Edit: timed from the click
    asking = false
    dispatch({ type: "turnStarted", question: turn.question })
  }
  if (!followed || followed.startedAt !== turn.startedAt || followed.ended) return
  const tool = turn.status === "running" ? working(turn) : null
  if (tool !== useVoice.getState().tool) useVoice.setState({ tool })
  const text = spokenText(turn)
  if (text.length > followed.said) {
    mark("text")
    const fresh = text.slice(followed.said)
    followed.said = text.length
    for (const sentence of followed.cutter.push(fresh)) say(sentence)
  }
  // A tool or thinking after the words: they are complete (the opening "Let me check the
  // cameras."), so say them now rather than wait for the text after the tools.
  if (turn.status === "running" && turn.parts.at(-1)?.kind !== "text") {
    for (const sentence of followed.cutter.flush()) say(sentence)
  }
  if (turn.status !== "running") {
    for (const sentence of followed.cutter.flush()) say(sentence)
    followed.ended = true
    useVoice.setState({ tool: null })
    dispatch({ type: "turnEnded" })
  }
}

useChat.subscribe(onChat)
setSpokenSource(() => (state.on ? { language: state.language } : null))

// -- what the page calls -------------------------------------------------------------------------

export function startConversation() {
  unlockAudio() // inside the tap, or the browser keeps the voice silent
  dispatch({ type: "start" })
}

export function endConversation() {
  dispatch({ type: "end" })
}

export function toggleConversation() {
  if (state.on) endConversation()
  else startConversation()
}

export function stopSpeaking() {
  dispatch({ type: "stopSpeech" })
}

// Esc: the first stops the voice (and keeps the rest of a running answer quiet), the next ends
// the conversation. True when it was used.
export function escapeKey() {
  if (!state.on) return false
  if (state.voice !== "silent" || (state.turn === "running" && !state.silenced)) stopSpeaking()
  else endConversation()
  return true
}

export function dismissProblem() {
  dispatch({ type: "dismiss" })
}

// Push to talk: Space held outside a field.
export function pushToTalk(down: boolean) {
  if (down) {
    if (state.ptt) return
    unlockAudio()
    dispatch({ type: "pttDown" })
    if (mic.isOpen) mic.startRecording()
  } else {
    if (!state.ptt) return
    marks = { spoke: performance.now() }
    dispatch({ type: "pttUp", audio: mic.stopRecording() })
  }
}

export function conversationOn() {
  return state.on
}

// How loud: the person while they talk, the twin while it does.
export function micLevel() {
  return mic.level
}
