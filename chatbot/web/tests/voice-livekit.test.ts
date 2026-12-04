// LiveKit WebRTC voice helpers: capture options, agent state mapping, RPC compaction,
// data-channel event dispatch, and non-fatal reconnect state transitions.
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  compactRpcContext,
  dispatchLiveKitEvent,
  livekitAudioCaptureOptions,
  mapAgentStateToPhase,
  reconnectPhase,
  type LiveKitEventHandlers,
} from "../src/lib/voice/livekit-helpers.ts"

test("audio capture disables double noiseSuppression when Krisp BVC is enabled", () => {
  assert.deepEqual(livekitAudioCaptureOptions(true), {
    echoCancellation: true,
    noiseSuppression: false,
    autoGainControl: true,
  })
  assert.deepEqual(livekitAudioCaptureOptions(false), {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  })
})

test("agent state maps cleanly to VoiceView phases", () => {
  assert.equal(mapAgentStateToPhase("initializing", false), "starting")
  assert.equal(mapAgentStateToPhase("listening", false), "listening")
  assert.equal(mapAgentStateToPhase("thinking", false), "thinking")
  assert.equal(mapAgentStateToPhase("speaking", false), "speaking")
  assert.equal(mapAgentStateToPhase("speaking", true), "hearing")
})

test("reconnect transitions are non-fatal until unexpected disconnect", () => {
  assert.deepEqual(reconnectPhase("reconnecting", false, "speaking"), { phase: "reconnecting", problem: null })
  assert.deepEqual(reconnectPhase("reconnected", false, "reconnecting"), { phase: "listening", problem: null })
  assert.deepEqual(reconnectPhase("disconnected", true, "listening"), { phase: "off", problem: null })
  const dropped = reconnectPhase("disconnected", false, "listening")
  assert.equal(dropped.phase, "off")
  assert.equal(dropped.problem?.kind, "listen_failed")
})

test("compactRpcContext stays under LiveKit RPC payload budget", () => {
  const manyItems = Array.from({ length: 120 }, (_, i) => ({
    id: `cam-${i}`,
    kind: "camera",
    name: `Nicosia traffic sensor number ${i} on Makariou Avenue`,
    at: [33.36, 35.17],
  }))
  const raw = compactRpcContext(
    { map_view: { center: [33.36, 35.17], zoom: 14 }, visible_markers: { items: manyItems } },
    "conv-1",
    ["Ledras Street"],
    1500,
  )
  assert.ok(new TextEncoder().encode(raw).byteLength <= 1500)
  const parsed = JSON.parse(raw)
  assert.equal(parsed.conversation_id, "conv-1")
  assert.deepEqual(parsed.hints, ["Ledras Street"])
})

test("dispatchLiveKitEvent routes turn, UI, transcript, caption, and error packets", () => {
  const seen: string[] = []
  const handlers: LiveKitEventHandlers = {
    onTurnStart: (k, q, lang) => seen.push(`start:${k}:${q}:${lang}`),
    onChatEvent: (k, ev) => seen.push(`ev:${k}:${String(ev.type)}`),
    onTurnEnd: (k, s) => seen.push(`end:${k}:${s}`),
    onUserTranscript: (t, f) => seen.push(`tx:${t}:${f}`),
    onCaption: (t) => seen.push(`cap:${t}`),
    onAgentState: (s) => seen.push(`state:${s}`),
    onError: (p) => seen.push(`err:${p.text}`),
  }

  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "turn_start", turn_key: "t1", question: "Traffic?", language: "en" }), handlers), true)
  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "chat_event", turn_key: "t1", event: { type: "ui", action: "show_layer" } }), handlers), true)
  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "turn_end", turn_key: "t1", status: "done" }), handlers), true)
  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "user_transcript", text: "Hello", is_final: false }), handlers), true)
  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "caption", text: "Busy." }), handlers), true)
  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "agent_state", state: "speaking" }), handlers), true)
  assert.equal(dispatchLiveKitEvent(JSON.stringify({ kind: "error", message: "Oops" }), handlers), true)
  assert.equal(dispatchLiveKitEvent("not-json", handlers), false)

  assert.deepEqual(seen, [
    "start:t1:Traffic?:en",
    "ev:t1:ui",
    "end:t1:done",
    "tx:Hello:false",
    "cap:Busy.",
    "state:speaking",
    "err:Oops",
  ])
})
