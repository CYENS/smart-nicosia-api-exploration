/* Pure, Node-testable helpers for LiveKit WebRTC voice mode (capture constraints, phase
   mapping, RPC context compaction, data-channel event dispatch, and reconnect state). */
import type { Phase, Problem } from "./machine.ts"

export type LiveKitEventHandlers = {
  onTurnStart: (turnKey: string, question: string, language: string | null) => void
  onChatEvent: (turnKey: string, event: Record<string, unknown>) => void
  onTurnEnd: (turnKey: string, status: "done" | "stopped") => void
  onUserTranscript: (text: string, isFinal: boolean, language: string | null) => void
  onCaption: (text: string | null) => void
  onAgentState: (state: string) => void
  onError: (problem: Problem) => void
}

export function livekitAudioCaptureOptions(krispEnabled: boolean) {
  return {
    echoCancellation: true,
    noiseSuppression: !krispEnabled,
    autoGainControl: true,
  }
}

export function mapAgentStateToPhase(agentState: string | undefined, userSpeaking = false): Phase {
  if (userSpeaking) return "hearing"
  switch (agentState) {
    case "initializing":
      return "starting"
    case "thinking":
      return "thinking"
    case "speaking":
      return "speaking"
    case "listening":
    case "idle":
    default:
      return "listening"
  }
}

export function reconnectPhase(
  event: "reconnecting" | "reconnected" | "disconnected",
  expectedClose: boolean,
  prevPhase: Phase,
): { phase: Phase; problem: Problem | null } {
  if (event === "reconnecting") {
    return { phase: "reconnecting", problem: null }
  }
  if (event === "reconnected") {
    return { phase: prevPhase === "reconnecting" || prevPhase === "off" ? "listening" : prevPhase, problem: null }
  }
  if (expectedClose) {
    return { phase: "off", problem: null }
  }
  return {
    phase: "off",
    problem: {
      kind: "listen_failed",
      text: "The voice connection dropped. Tap the microphone to reconnect; typing still works.",
    },
  }
}

export function compactRpcContext(
  context: Record<string, unknown>,
  conversationId: string | null,
  hints: string[],
  maxBytes = 12_000,
): string {
  const payload: Record<string, unknown> = {
    ...context,
    conversation_id: conversationId,
    hints,
  }
  const encoder = new TextEncoder()
  let serialized = JSON.stringify(payload)
  if (encoder.encode(serialized).byteLength <= maxBytes) return serialized

  const markers = payload.visible_markers as { items?: unknown[]; truncated?: boolean } | undefined
  if (markers && Array.isArray(markers.items)) {
    const items = [...markers.items]
    while (items.length > 0 && encoder.encode(serialized).byteLength > maxBytes) {
      items.pop()
      payload.visible_markers = { items, truncated: true }
      serialized = JSON.stringify(payload)
    }
    if (encoder.encode(serialized).byteLength <= maxBytes) return serialized
  }

  delete payload.visible_markers
  serialized = JSON.stringify(payload)
  if (encoder.encode(serialized).byteLength <= maxBytes) return serialized

  return JSON.stringify({
    map_view: payload.map_view ?? null,
    app_view: payload.app_view ?? null,
    clock: payload.clock ?? null,
    inspecting: payload.inspecting ?? null,
    conversation_id: conversationId,
    hints: hints.slice(0, 15),
  })
}

export function dispatchLiveKitEvent(raw: unknown, handlers: LiveKitEventHandlers): boolean {
  let msg = raw
  if (typeof raw === "string") {
    try {
      msg = JSON.parse(raw)
    } catch {
      return false
    }
  }
  if (!msg || typeof msg !== "object") return false
  const data = msg as Record<string, unknown>
  const kind = data.kind

  if (kind === "turn_start" && typeof data.turn_key === "string" && typeof data.question === "string") {
    handlers.onTurnStart(
      data.turn_key,
      data.question,
      typeof data.language === "string" ? data.language : null,
    )
    return true
  }
  if (kind === "chat_event" && typeof data.turn_key === "string" && data.event && typeof data.event === "object") {
    handlers.onChatEvent(data.turn_key, data.event as Record<string, unknown>)
    return true
  }
  if (kind === "turn_end" && typeof data.turn_key === "string") {
    const status = data.status === "stopped" ? "stopped" : "done"
    handlers.onTurnEnd(data.turn_key, status)
    return true
  }
  if (kind === "user_transcript" && typeof data.text === "string") {
    handlers.onUserTranscript(
      data.text,
      Boolean(data.is_final),
      typeof data.language === "string" ? data.language : null,
    )
    return true
  }
  if (kind === "caption") {
    handlers.onCaption(typeof data.text === "string" ? data.text : null)
    return true
  }
  if (kind === "agent_state" && typeof data.state === "string") {
    handlers.onAgentState(data.state)
    return true
  }
  if (kind === "error" && typeof data.message === "string") {
    handlers.onError({ kind: "listen_failed", text: data.message })
    return true
  }
  return false
}
