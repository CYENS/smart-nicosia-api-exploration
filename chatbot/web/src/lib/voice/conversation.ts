/* The spoken conversation, running: the state machine (machine.ts) with its effects wired to the
   listener the server chose (listener.ts: realtime, on-device clips or scripted), the voice
   (speaker.ts), the server's /api/voice routes and the chat (lib/chat.ts, through send's spoken
   flag and its store). The page reads useVoice. */
import { create } from "zustand"

import { send, setSpokenSource, stop as stopChat, toolLabel, useChat, useComposer, type Turn } from "@/lib/chat"
import { outputLevel, unlockAudio } from "@/lib/voice/audio"
import { playEarcon } from "@/lib/voice/earcons"
import { makeListener, type Listener, type ListenerKind } from "@/lib/voice/listener"
import type { LiveKitSession } from "@/lib/voice/livekit"
import { stopReading } from "@/lib/voice/reader"
import { initial, phase, step, type Effect, type Event, type Phase, type Problem, type State } from "@/lib/voice/machine"
import { micProblem } from "@/lib/voice/mic"
import { SentenceCutter, sayable, sentenceLanguage, speakable } from "@/lib/voice/sentences"
import { echoTail, watchdogDue } from "@/lib/voice/turns"
import { useVoiceSettings } from "@/lib/voice/settings"
import { Speaker } from "@/lib/voice/speaker"

export type Capabilities = {
  available: boolean
  reason?: string
  provider?: string
  listener?: ListenerKind
  livekit_available?: boolean
  livekit_reason?: string
  voices?: { id: string; name: string; languages: string[]; description: string; preview_url: string | null }[]
  default_voice?: string
  limits?: { max_clip_s: number; max_text: number }
}

export type VoiceView = {
  phase: Phase
  problem: Problem | null
  caption: string | null // the sentence being said
  heard: string // their words so far (realtime listening), as they say them
  asked: string // the question being answered
  tool: string | null // what the twin is doing, from TOOL_LABELS
  caps: Capabilities | null
}

export const useVoice = create<VoiceView>(() => ({ phase: "off", problem: null, caption: null, heard: "", asked: "", tool: null, caps: null }))

let state: State = initial
let listener: Listener | null = null
let lkSession: LiveKitSession | null = null
let lkOn = false
let lkPtt = false
let lkStart = 0
let lkLastActivity = 0
let lkIdleTimer = 0
const IDLE_MS = 60_000 // a minute of quiet with nothing going on stops the stream
const STALL_MS = 4000 // words waiting and nothing new heard for this long: ask what we have
const SESSION_MS = 20 * 60_000 // one conversation listens for 20 minutes at most
const SESSION_GRACE_MS = 10_000 // ...and finishes the sentence being said, for at most this long
let sessionStart = 0
let committingSince = 0 // when their turn was ended; the watchdog closes it if no words come
let lastActivity = 0
let lastHeard = 0
let idleTimer = 0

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
    console.info("[voice] ms from the end of their turn:", row)
  }
}

// What the twin is saying in this answer (every sentence queued or sounding), so the listener
// knows its echo from the person. Reset for each new answer, cleared when the voice stops.
let recent: string[] = []
let echoTimer = 0

function clearEcho() {
  window.clearTimeout(echoTimer)
  recent = []
  listener?.twinSays(null)
}

// The voice has stopped (said to the end, Esc, an interruption, a failure). Where its echo was
// heard, its last words are still on their way through the listener: keep them a moment, so they
// don't arrive as the person's. Elsewhere forget at once, so a quick reply is heard.
function fadeEcho() {
  window.clearTimeout(echoTimer)
  const tail = echoTail(listener?.heardEcho() ?? false)
  if (tail) echoTimer = window.setTimeout(clearEcho, tail)
  else clearEcho()
}

const speaker = new Speaker({
  options: () => {
    const { voice, speed } = useVoiceSettings.getState()
    // The chat turn being said, so the server counts its speech with it (the cost log).
    return { voice: voice ?? undefined, speed, run: useChat.getState().turns.at(-1)?.run }
  },
  onStart: () => { mark("sound"); dispatch({ type: "audioStarted" }) },
  onIdle: () => {
    dispatch({ type: "audioDone" })
    fadeEcho()
  },
  onCaption: (caption) => useVoice.setState({ caption }),
  onError: (problem) => dispatch({ type: "speakFailed", problem }),
  onFirstByte: () => mark("firstByte"),
})

export function dispatch(ev: Event) {
  // With "interrupt by voice" off, only Space and Esc cut the twin short.
  if (ev.type === "words" && !useVoiceSettings.getState().interrupt && (state.voice !== "silent" || state.turn === "running")) return
  if (ev.type === "words" || ev.type === "final" || ev.type === "turnStarted" || ev.type === "audioStarted") lastActivity = Date.now()
  const r = step(state, ev)
  state = r.state
  committingSince = state.committing ? (committingSince || Date.now()) : 0
  useVoice.setState({ phase: phase(state), problem: state.problem, asked: state.asked })
  for (const fx of r.effects) run(fx)
}

function run(fx: Effect) {
  switch (fx.type) {
    case "openMic": void openListener(); break
    case "closeMic": void closeListener(); break
    case "commit":
      // No listener to end the turn (it closed meanwhile): end it empty, so nothing hangs.
      if (listener) listener.commit()
      else queueMicrotask(() => dispatch({ type: "final", text: "", language: null }))
      break
    case "ask": void ask(fx.text, fx.language, fx.replace); break
    case "stopTurn":
      if (followed) followed.ended = true // its end is not this conversation's news any more
      stopChat()
      break
    case "stopAudio": speaker.stop(); fadeEcho(); break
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
        capsLoad = null // ask again next time: an admin may have changed something
        return caps
      })
  }
  return capsLoad
}

// -- the listener --------------------------------------------------------------------------------

async function openListener() {
  const caps = await loadCapabilities()
  if (!state.on) return
  if (!caps.available) {
    dispatch({ type: "micFailed", problem: { kind: "unavailable", text: caps.reason ?? "Talking is not set up on this server. Typing works as usual." } })
    return
  }
  if (caps.listener === "livekit") {
    state = initial
    void startLiveKit()
    return
  }
  const next = await makeListener(caps.listener ?? "clips")
  try {
    await next.open({
      words: (count) => { lastHeard = Date.now(); dispatch({ type: "words", count }) },
      partial: (text) => { lastActivity = lastHeard = Date.now(); useVoice.setState({ heard: text }) },
      committing: () => { marks = { spoke: performance.now() }; dispatch({ type: "committing" }) },
      final: (text, language) => {
        if (marks.spoke === undefined || state.ptt) marks = { spoke: performance.now() }
        mark("heard")
        dispatch({ type: "final", text, language })
      },
      failed: (problem) => dispatch({ type: "listenFailed", problem }),
    }, { language: useVoiceSettings.getState().language })
  } catch (e) {
    await next.close().catch(() => {})
    dispatch({ type: "micFailed", problem: micProblem(e) })
    return
  }
  if (!state.on) { await next.close(); return }
  listener = next
  if (state.ptt) listener.hold(true)
  lastActivity = sessionStart = Date.now()
  window.clearInterval(idleTimer)
  idleTimer = window.setInterval(() => {
    const now = Date.now()
    if ((listener?.level() ?? 0) > 0.08) lastHeard = now // still talking (on-device clips have no words yet)
    if (now - lastActivity > IDLE_MS) dispatch({ type: "idle" })
    // The hard cap: a forgotten tab, or a radio that never gives a quiet moment, can't stream for
    // hours. It lets the sentence being said finish, for a few seconds at most.
    const over = now - sessionStart
    if (over > SESSION_MS && (state.voice !== "playing" || over > SESSION_MS + SESSION_GRACE_MS)) dispatch({ type: "sessionOver" })
    // Part of a question is waiting for more that never came: ask it rather than wait for ever.
    if (state.speaking && state.pending && !state.ptt && now - lastHeard > STALL_MS) dispatch({ type: "final", text: "", language: null })
    // A turn ended with no words back (an empty commit the service never answered): close it.
    if (watchdogDue(committingSince, now)) dispatch({ type: "final", text: "", language: null })
  }, 1000)
  dispatch({ type: "micReady" })
}

async function closeListener() {
  window.clearInterval(idleTimer)
  const closing = listener
  listener = null
  useVoice.setState({ heard: "" })
  if (!closing) return
  reportListened(closing.takeListened())
  await closing.close()
}

// Seconds streamed after the last question (realtime), for the server's daily count.
function reportListened(seconds: number) {
  if (seconds <= 0) return
  const body = new Blob([JSON.stringify({ seconds })], { type: "application/json" })
  if (!navigator.sendBeacon?.("/api/voice/listened", body)) {
    void fetch("/api/voice/listened", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {})
  }
}

// -- asking --------------------------------------------------------------------------------------

function whenIdle(): Promise<void> {
  if (!useChat.getState().busy) return Promise.resolve()
  return new Promise((resolve) => {
    const off = useChat.subscribe((s) => { if (!s.busy) { off(); resolve() } })
  })
}

async function ask(text: string, language: string | null, replace: boolean) {
  useVoice.setState({ heard: "" })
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
    spoken: { language, listened_s: listener?.takeListened() ?? 0 },
    replace: replace && last?.spoken && last.status === "stopped" ? last : undefined,
    subjects: subjects.length ? subjects : undefined,
    images: images.length ? images : undefined,
  })
  if (subjects.length || images.length) useComposer.setState({ subjects: [], images: [], imageError: "" })
}

// -- following the answer ------------------------------------------------------------------------

type Followed = { startedAt: number; said: number; cutter: SentenceCutter; ended: boolean; language: string | null; held: boolean }

// Said when the twin goes to a tool before saying anything, so there is no silence while it
// works (the model usually opens with its own few words; this covers the turns it doesn't).
const HOLDING: Record<string, string> = {
  en: "One moment, I'm checking.", el: "Μια στιγμή, το ελέγχω.", tr: "Bir saniye, bakıyorum.", ru: "Минутку, проверяю.",
}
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
  if (!state.on || state.silenced || state.muted || !followed) return
  const words = speakable(sentence)
  if (!sayable(words)) return
  mark("sentence")
  recent = [...recent, words]
  window.clearTimeout(echoTimer)
  listener?.twinSays(recent.join(" "))
  speaker.say(words, sentenceLanguage(words, followed.language))
  dispatch({ type: "saying" })
}

function onChat() {
  const turn = useChat.getState().turns.at(-1)
  if (!turn) { followed = null; return }
  if (turn.spoken && turn.status === "running" && followed?.startedAt !== turn.startedAt) {
    followed = { startedAt: turn.startedAt, said: 0, cutter: new SentenceCutter(), ended: false, language: turn.spoken.language, held: false }
    if (!asking) marks = { sent: performance.now() } // a chip, Retry or Edit: timed from the click
    asking = false
    clearEcho() // a new answer: its own words are the ones to recognise
    dispatch({ type: "turnStarted", question: turn.question })
  }
  if (!followed || followed.startedAt !== turn.startedAt || followed.ended) return
  const tool = turn.status === "running" ? working(turn) : null
  if (tool !== useVoice.getState().tool) useVoice.setState({ tool })
  // A tool before any words: say a holding phrase rather than leave a silence.
  if (!followed.held && followed.said === 0 && tool && tool !== "Thinking") {
    followed.held = true
    say(HOLDING[followed.language ?? "en"] ?? HOLDING.en)
  }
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
setSpokenSource(() => (state.on ? { language: state.language, listened_s: listener?.takeListened() ?? 0 } : null))

useVoiceSettings.subscribe((s) => {
  if (lkOn && lkSession) {
    void lkSession.syncSettings({ language: s.language, voiceId: s.voice, speed: s.speed, interrupt: s.interrupt })
  }
})

async function startLiveKit() {
  if (lkOn) return
  lkOn = true
  lkPtt = false
  lkStart = lkLastActivity = Date.now()
  useVoice.setState({ phase: "starting", problem: null, caption: null, heard: "", asked: "", tool: null })
  const { LiveKitSession: SessionClass } = await import("@/lib/voice/livekit")
  if (!lkOn) return
  const next = new SessionClass({
    onPhase: (nextPhase) => {
      if (!lkOn) return
      const prev = useVoice.getState().phase
      if (nextPhase === "listening" && prev === "starting" && !lkPtt && useVoiceSettings.getState().sounds) {
        playEarcon("listen")
      }
      useVoice.setState({ phase: nextPhase })
    },
    onHeard: (heard) => useVoice.setState({ heard }),
    onAsked: (asked) => useVoice.setState({ asked }),
    onCaption: (caption) => useVoice.setState({ caption }),
    onTool: (name) => useVoice.setState({ tool: name ? toolLabel(name) : null }),
    onProblem: (problem) => useVoice.setState({ problem }),
    onActivity: () => { lkLastActivity = Date.now() },
    onDisconnected: (problem) => { void cleanupLiveKit(problem) },
  })
  lkSession = next
  const s = useVoiceSettings.getState()
  try {
    await next.open({ language: s.language, voiceId: s.voice, speed: s.speed, interrupt: s.interrupt })
  } catch (e) {
    const problem = (e as { problem?: Problem }).problem ?? { kind: "listen_failed", text: (e as Error).message || "Could not start LiveKit voice." }
    if (useVoiceSettings.getState().sounds) playEarcon("error")
    await cleanupLiveKit(problem)
    return
  }
  if (!lkOn) {
    await next.close()
    return
  }
  window.clearInterval(lkIdleTimer)
  lkIdleTimer = window.setInterval(() => {
    const now = Date.now()
    const current = useVoice.getState().phase
    if ((lkSession?.micLevel() ?? 0) > 0.08) lkLastActivity = now
    if (current === "listening" && !lkPtt && now - lkLastActivity > IDLE_MS) {
      void cleanupLiveKit({ kind: "idle", text: "Stopped listening after a minute of quiet. Tap the microphone to talk again." })
      return
    }
    const over = now - lkStart
    if (over > SESSION_MS && (current !== "speaking" || over > SESSION_MS + SESSION_GRACE_MS)) {
      void cleanupLiveKit({ kind: "idle", text: "Stopped listening after 20 minutes. Tap the microphone to carry on." })
    }
  }, 1000)
}

async function cleanupLiveKit(problem: Problem | null) {
  window.clearInterval(lkIdleTimer)
  const wasOn = lkOn
  lkOn = false
  lkPtt = false
  const closing = lkSession
  lkSession = null
  useVoice.setState({ phase: "off", problem, caption: null, heard: "", tool: null })
  if (wasOn && useVoiceSettings.getState().sounds) playEarcon(problem && problem.kind !== "idle" ? "error" : "end")
  if (closing) await closing.close()
}

// -- a sample of the chosen voice (the Voice settings) ---------------------------------------------

export const usePreview = create<{ playing: boolean }>(() => ({ playing: false }))

const SAMPLE: Record<string, string> = {
  en: "Hello, I'm your guide to Nicosia. Ask me how busy the old town is.",
  el: "Γεια σας, είμαι ο οδηγός σας για τη Λευκωσία. Ρωτήστε με πόσο κόσμο έχει η παλιά πόλη.",
}

const sampler = new Speaker({
  options: () => {
    const { voice, speed } = useVoiceSettings.getState()
    return { voice: voice ?? undefined, speed }
  },
  onStart: () => {},
  onIdle: () => usePreview.setState({ playing: false }),
  onCaption: () => {},
  onError: (problem) => { usePreview.setState({ playing: false }); useVoice.setState({ problem }) },
})

export function previewVoice() {
  if (usePreview.getState().playing) return
  unlockAudio()
  const lang = useVoiceSettings.getState().language === "el" ? "el" : "en"
  usePreview.setState({ playing: true })
  sampler.say(SAMPLE[lang], lang)
}

// -- what the page calls -------------------------------------------------------------------------

export function startConversation() {
  unlockAudio() // inside the tap, or the browser keeps the voice silent
  stopReading() // one voice at a time
  if (lkOn) return
  if (useVoice.getState().caps?.listener === "livekit") {
    void startLiveKit()
    return
  }
  dispatch({ type: "start" })
}

export function endConversation() {
  if (lkOn || lkSession) {
    void cleanupLiveKit(null)
    return
  }
  dispatch({ type: "end" })
}

export function toggleConversation() {
  if (conversationOn()) endConversation()
  else startConversation()
}

export function stopSpeaking() {
  if (lkOn && lkSession) {
    void lkSession.stopSpeech()
    return
  }
  dispatch({ type: "stopSpeech" })
}

// Esc: the first stops the voice (and keeps the rest of a running answer quiet), the next ends
// the conversation. True when it was used.
export function escapeKey() {
  if (lkOn) {
    const p = useVoice.getState().phase
    if (p === "speaking" || p === "thinking") stopSpeaking()
    else endConversation()
    return true
  }
  if (!state.on) return false
  if (state.voice !== "silent" || (state.turn === "running" && !state.silenced)) stopSpeaking()
  else endConversation()
  return true
}

export function dismissProblem() {
  if (!lkOn && useVoice.getState().phase === "off") useVoice.setState({ problem: null })
  dispatch({ type: "dismiss" })
}

// Push to talk: Space held outside a field.
export function pushToTalk(down: boolean) {
  if (lkOn || useVoice.getState().caps?.listener === "livekit") {
    if (down) {
      if (lkPtt) return
      unlockAudio()
      lkPtt = true
      if (!lkOn) void startLiveKit()
      else void lkSession?.pushToTalk(true)
    } else {
      if (!lkPtt) return
      lkPtt = false
      void lkSession?.pushToTalk(false)
    }
    return
  }
  if (down) {
    if (state.ptt) return
    unlockAudio()
    dispatch({ type: "pttDown" })
    listener?.hold(true)
  } else {
    if (!state.ptt) return
    marks = { spoke: performance.now() }
    dispatch({ type: "pttUp" }) // its commit effect ends the turn
    listener?.hold(false)
  }
}

export function conversationOn() {
  return state.on || lkOn
}

// How loud the person is right now (the listening level).
export function micLevel() {
  return lkSession ? lkSession.micLevel() : (listener?.level() ?? 0)
}

// How loud the twin's voice is right now (the speaking level).
export function voiceOutputLevel() {
  return lkSession ? lkSession.outputLevel() : outputLevel()
}
