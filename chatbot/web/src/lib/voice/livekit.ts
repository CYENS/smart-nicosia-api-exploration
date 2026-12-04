/* LiveKit (WebRTC) client session: lazy-loaded only when the server is configured for
   listening="livekit", so realtime/clips users pay zero bundle cost. Uses WebRTC hardware AEC
   via an <audio> element, optional server-side Krisp BVC (skipping double browser noiseSuppression),
   automatic ICE/WebRTC reconnection, live RPC context lookup, and data-channel UI events. */
import { Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication } from "livekit-client"

import { applyRemoteEvent, beginRemoteTurn, buildChatContext, finishRemoteTurn, useChat } from "@/lib/chat"
import { screenNames } from "@/lib/voice/hints"
import {
  compactRpcContext,
  dispatchLiveKitEvent,
  livekitAudioCaptureOptions,
  mapAgentStateToPhase,
  reconnectPhase,
} from "@/lib/voice/livekit-helpers"
import type { Phase, Problem } from "@/lib/voice/machine"
import { micProblem } from "@/lib/voice/mic"

export {
  compactRpcContext,
  dispatchLiveKitEvent,
  livekitAudioCaptureOptions,
  mapAgentStateToPhase,
  reconnectPhase,
} from "@/lib/voice/livekit-helpers"

export type LiveKitSessionHooks = {
  onPhase: (phase: Phase) => void
  onHeard: (text: string) => void
  onAsked: (text: string) => void
  onCaption: (text: string | null) => void
  onTool: (label: string | null) => void
  onProblem: (problem: Problem | null) => void
  onDisconnected: (problem: Problem | null) => void
  onActivity: () => void
}

export type LiveKitConnectOptions = {
  language: string
  voiceId: string | null
  speed: number
  interrupt: boolean
}

export class LiveKitSession {
  private room: Room | null = null
  private hooks: LiveKitSessionHooks
  private audioEls = new Map<string, HTMLMediaElement>()
  private turnIds = new Map<string, string>()
  private activeTurnKey: string | null = null
  private closing = false
  private lastPhase: Phase = "starting"
  private userSpeaking = false
  private encoder = new TextEncoder()
  private decoder = new TextDecoder()

  constructor(hooks: LiveKitSessionHooks) {
    this.hooks = hooks
  }

  async open(opts: LiveKitConnectOptions): Promise<void> {
    if (typeof window === "undefined" || !window.isSecureContext) {
      throw new Error("Talking needs a secure page (https or localhost), so the browser keeps the microphone off here.")
    }
    this.closing = false
    const { conversationId } = useChat.getState()
    const hints = screenNames()
    const initialContext = buildChatContext({ spoken: { language: opts.language === "auto" ? null : opts.language } })

    const res = await fetch("/api/voice/livekit/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation_id: conversationId,
        language: opts.language,
        voice_id: opts.voiceId,
        speed: opts.speed,
        interrupt: opts.interrupt,
        hints,
        initial_context: initialContext,
      }),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      const kind: Problem["kind"] = res.status === 429 ? "limit" : res.status === 503 || res.status === 501 ? "unavailable" : "listen_failed"
      const text = typeof body?.detail === "string" ? body.detail : `The voice room could not be created (HTTP ${res.status}).`
      throw Object.assign(new Error(text), { problem: { kind, text } satisfies Problem })
    }

    const room = new Room({ adaptiveStream: false, dynacast: false })
    this.room = room
    const krispEnabled = Boolean(body.krisp_enabled)

    room.registerRpcMethod("nicosia.getContext", async () => {
      const ctx = buildChatContext({ spoken: null })
      return compactRpcContext(ctx, useChat.getState().conversationId, screenNames())
    })

    room.registerTextStreamHandler("lk.transcription", async (reader, participantInfo) => {
      let text = ""
      const isLocal = participantInfo.identity === room.localParticipant.identity
      try {
        for await (const chunk of reader) {
          text += chunk
          this.hooks.onActivity()
          if (isLocal) this.hooks.onHeard(text)
          else this.hooks.onCaption(text)
        }
      } catch {
        return
      }
      const isFinal = reader.info.attributes?.["lk.transcription_final"] === "true"
      if (isLocal && isFinal) {
        this.hooks.onAsked(text)
        this.hooks.onHeard("")
      }
    })

    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub: RemoteTrackPublication) => {
      if (track.kind !== Track.Kind.Audio) return
      const el = track.attach()
      el.autoplay = true
      el.setAttribute("playsinline", "true")
      el.style.display = "none"
      document.body.appendChild(el)
      this.audioEls.set(pub.trackSid, el)
    })

    room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, pub: RemoteTrackPublication) => {
      const el = this.audioEls.get(pub.trackSid)
      if (el) {
        track.detach(el)
        el.remove()
        this.audioEls.delete(pub.trackSid)
      }
    })

    room.on(RoomEvent.ParticipantAttributesChanged, (changed, participant) => {
      if (participant.identity === room.localParticipant.identity) return
      const nextState = changed["lk.agent.state"] ?? participant.attributes["lk.agent.state"]
      if (typeof nextState === "string" && nextState) {
        if (nextState !== "speaking") this.hooks.onCaption(null)
        this.updatePhase(mapAgentStateToPhase(nextState, this.userSpeaking))
      }
    })

    room.on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
      if (topic && topic !== "nicosia.events") return
      const raw = this.decoder.decode(payload)
      dispatchLiveKitEvent(raw, {
        onTurnStart: (turnKey, question, language) => {
          this.hooks.onActivity()
          this.userSpeaking = false
          this.hooks.onHeard("")
          this.hooks.onAsked(question)
          const turnId = beginRemoteTurn(question, { language })
          this.turnIds.set(turnKey, turnId)
          this.activeTurnKey = turnKey
          this.updatePhase("thinking")
        },
        onChatEvent: (turnKey, event) => {
          this.hooks.onActivity()
          const turnId = this.turnIds.get(turnKey)
          if (!turnId) return
          applyRemoteEvent(turnId, event)
          if (event.type === "tool_start" && typeof event.name === "string") {
            this.hooks.onTool(event.name)
          } else if (event.type === "tool_end") {
            this.hooks.onTool(null)
          }
        },
        onTurnEnd: (turnKey, status) => {
          const turnId = this.turnIds.get(turnKey)
          if (turnId) finishRemoteTurn(turnId, status)
          if (this.activeTurnKey === turnKey) this.activeTurnKey = null
          this.hooks.onTool(null)
        },
        onUserTranscript: (text, isFinal) => {
          this.hooks.onActivity()
          this.userSpeaking = !isFinal
          if (isFinal) {
            this.hooks.onHeard("")
            if (text.trim()) this.hooks.onAsked(text.trim())
          } else {
            this.hooks.onHeard(text)
            this.updatePhase("hearing")
          }
        },
        onCaption: (text) => {
          this.hooks.onCaption(text)
        },
        onAgentState: (state) => {
          if (state !== "speaking") this.hooks.onCaption(null)
          this.updatePhase(mapAgentStateToPhase(state, this.userSpeaking))
        },
        onError: (problem) => {
          this.hooks.onProblem(problem)
        },
      })
    })

    room.on(RoomEvent.Reconnecting, () => {
      const next = reconnectPhase("reconnecting", this.closing, this.lastPhase)
      this.hooks.onPhase(next.phase)
    })

    room.on(RoomEvent.Reconnected, () => {
      const next = reconnectPhase("reconnected", this.closing, this.lastPhase)
      this.hooks.onPhase(next.phase)
      void this.sendHints(screenNames())
    })

    room.on(RoomEvent.Disconnected, () => {
      const next = reconnectPhase("disconnected", this.closing, this.lastPhase)
      if (this.activeTurnKey) {
        const turnId = this.turnIds.get(this.activeTurnKey)
        if (turnId) finishRemoteTurn(turnId, "stopped")
        this.activeTurnKey = null
      }
      this.cleanupAudio()
      if (!this.closing) this.hooks.onDisconnected(next.problem)
    })

    try {
      await room.connect(String(body.url), String(body.token))
      await room.startAudio().catch(() => {})
      await room.localParticipant.setMicrophoneEnabled(true, livekitAudioCaptureOptions(krispEnabled))
      this.updatePhase("listening")
    } catch (e) {
      await this.close()
      throw Object.assign(new Error("Could not connect to LiveKit"), { problem: micProblem(e) })
    }
  }

  private updatePhase(next: Phase) {
    this.lastPhase = next
    this.hooks.onPhase(next)
  }

  private async publishControl(payload: Record<string, unknown>) {
    if (!this.room || this.room.state !== "connected") return
    try {
      const bytes = this.encoder.encode(JSON.stringify(payload))
      await this.room.localParticipant.publishData(bytes, { reliable: true, topic: "nicosia.control" })
    } catch {
      /* room may be reconnecting */
    }
  }

  async syncSettings(opts: LiveKitConnectOptions) {
    await this.publishControl({
      kind: "settings",
      voice_id: opts.voiceId,
      speed: opts.speed,
      language: opts.language,
      interrupt: opts.interrupt,
    })
  }

  async stopSpeech() {
    await this.publishControl({ kind: "stop_speech" })
    this.hooks.onCaption(null)
  }

  async pushToTalk(active: boolean) {
    await this.publishControl({ kind: "ptt", active })
  }

  async sendHints(hints: string[]) {
    await this.publishControl({ kind: "hints", hints })
  }

  micLevel(): number {
    return Math.min(1, (this.room?.localParticipant.audioLevel ?? 0) * 2.5)
  }

  outputLevel(): number {
    if (!this.room) return 0
    let peak = 0
    for (const p of this.room.remoteParticipants.values()) {
      const remote = p as RemoteParticipant
      if (remote.audioLevel > peak) peak = remote.audioLevel
    }
    return Math.min(1, peak * 2.5)
  }

  private cleanupAudio() {
    for (const el of this.audioEls.values()) el.remove()
    this.audioEls.clear()
  }

  async close() {
    this.closing = true
    this.cleanupAudio()
    const room = this.room
    this.room = null
    if (room) await room.disconnect().catch(() => {})
  }
}
