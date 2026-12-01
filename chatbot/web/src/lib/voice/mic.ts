/* The microphone and, for on-device listening (clips.ts), its endpointing: Silero VAD
   (@ricky0123/vad-web, its model and the ONNX runtime served from the page's own /vad/ path),
   loaded the first time that listener is used. Capture
   has echo cancellation, noise suppression and automatic gain on. While the twin talks the
   endpointing is stricter (higher thresholds, longer speech to confirm), so its own voice coming
   back through the speakers does not count as the person talking. */
import type { MicVAD } from "@ricky0123/vad-web"

import type { Problem } from "@/lib/voice/machine"
import { audioContext, frameLevel } from "@/lib/voice/audio"

export type MicHandlers = {
  onSpeechStart: () => void
  onSpeechConfirmed: () => void
  onMisfire: () => void
  onSpeechEnd: (audio: Float32Array) => void
}

// Endpointing while listening: an utterance ends after 0.7 s of quiet; a quarter second of speech
// counts. While the twin talks: much surer frames, and nearly half a second of them.
const NORMAL = { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, redemptionMs: 700, preSpeechPadMs: 300, minSpeechMs: 250 }
const STRICT = { positiveSpeechThreshold: 0.85, negativeSpeechThreshold: 0.7, minSpeechMs: 450 }

export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
}

export class MicError extends Error {
  problem: Problem
  constructor(problem: Problem) {
    super(problem.text)
    this.problem = problem
  }
}

export function micProblem(e: unknown): Problem {
  if (e instanceof MicError) return e.problem
  const name = (e as { name?: string })?.name
  if (name === "NotAllowedError" || name === "SecurityError") {
    return { kind: "mic_denied", text: "The microphone is blocked for this page. Allow it from the icon at the left of the address bar, then tap the microphone again." }
  }
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
    return { kind: "no_mic", text: "No microphone was found. Plug one in or choose one in your system settings, then try again." }
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return { kind: "mic_failed", text: "The microphone is busy or stopped working. Close other apps using it, then try again." }
  }
  return { kind: "mic_failed", text: "Listening could not start. Check the connection and try again; typing still works." }
}

export class Mic {
  private vad: MicVAD | null = null
  private recording: Float32Array[] | null = null
  private open_ = false
  level = 0 // the last frame's loudness, 0 to 1

  async open(handlers: MicHandlers) {
    if (typeof window === "undefined" || !window.isSecureContext) {
      throw new MicError({ kind: "insecure", text: "Talking needs a secure page (https or localhost), so the browser keeps the microphone off here." })
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode !== "function") {
      throw new MicError({ kind: "unsupported", text: "This browser cannot record audio for the page. Try a recent Chrome, Edge, Safari or Firefox." })
    }
    // Asked first and on its own, so a refusal is told apart from a model that fails to load.
    const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS)
    if (this.vad) {
      stream.getTracks().forEach((t) => t.stop())
      await this.vad.start()
      this.open_ = true
      return
    }
    let first: MediaStream | null = stream
    const { MicVAD } = await import("@ricky0123/vad-web").catch(() => {
      stream.getTracks().forEach((t) => t.stop())
      throw new MicError(micProblem(null))
    })
    const base = `${import.meta.env.BASE_URL}vad/`
    try {
      this.vad = await MicVAD.new({
        model: "v5",
        baseAssetPath: base,
        onnxWASMBasePath: base,
        audioContext: audioContext(),
        ...NORMAL,
        getStream: async () => {
          const s = first ?? (await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS))
          first = null
          return s
        },
        resumeStream: () => navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS),
        ortConfig: (ort) => {
          ort.env.logLevel = "error"
          ort.env.wasm.numThreads = 1 // threads need cross-origin isolation the page does not have
        },
        onFrameProcessed: (_probs, frame) => {
          this.level = frameLevel(frame)
          if (this.recording) this.recording.push(frame.slice())
        },
        onSpeechStart: () => handlers.onSpeechStart(),
        onSpeechRealStart: () => handlers.onSpeechConfirmed(),
        onVADMisfire: () => handlers.onMisfire(),
        onSpeechEnd: (audio) => handlers.onSpeechEnd(audio),
        startOnLoad: true,
      })
    } catch (e) {
      first?.getTracks().forEach((t) => t.stop())
      throw new MicError(micProblem(e))
    }
    this.open_ = true
  }

  get isOpen() {
    return this.open_
  }

  async close() {
    this.open_ = false
    this.recording = null
    this.level = 0
    if (this.vad) {
      this.vad.setOptions(NORMAL)
      await this.vad.pause().catch(() => {})
    }
  }

  setStrict(on: boolean) {
    this.vad?.setOptions(on ? { ...NORMAL, ...STRICT } : NORMAL)
  }

  // Push to talk: every frame from now until stopRecording.
  startRecording() {
    this.recording = []
  }

  stopRecording(): Float32Array | null {
    const frames = this.recording
    this.recording = null
    if (!frames?.length) return null
    const out = new Float32Array(frames.reduce((n, f) => n + f.length, 0))
    let at = 0
    for (const f of frames) { out.set(f, at); at += f.length }
    return out
  }
}

// Samples at 16 kHz as the WAV the server reads: 16-bit mono PCM.
export function wavBlob(samples: Float32Array, rate = 16000) {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buffer)
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)) }
  text(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE")
  text(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  text(36, "data"); v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true)
  }
  return new Blob([buffer], { type: "audio/wav" })
}
