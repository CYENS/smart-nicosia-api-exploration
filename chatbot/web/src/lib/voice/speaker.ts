/* The twin's voice: sentences in, sound out. Each sentence is fetched from /api/voice/speak as a
   stream of 16-bit PCM while the one before it plays (one ahead, no more), and every piece is
   scheduled back to back on the shared AudioContext, so the sentences join without gaps and stop
   is instant. It reports when sound starts, which sentence is being said (the caption), and when
   everything queued has been said. */
import type { Problem } from "@/lib/voice/machine"
import { audioContext, voiceOutput } from "@/lib/voice/audio"

export type SpeakOptions = { voice?: string; speed: number; run?: string }

type Hooks = {
  options: () => SpeakOptions
  onStart: () => void // sound began after silence
  onIdle: () => void // everything queued has been said
  onCaption: (text: string | null) => void
  onError: (problem: Problem) => void
  onFirstByte?: () => void
}

type Job = {
  text: string
  language?: string
  previous: string
  ctrl: AbortController
  chunks: Float32Array<ArrayBuffer>[]
  carry: number | null // an odd byte left from the last piece of the stream
  started: boolean // its request went out
  fetched: boolean // its stream ended
  line: { text: string; start: number; end: number } | null
}

const LEAD_S = 0.05 // how far ahead a piece is scheduled when it would otherwise be late

export class Speaker {
  private queue: Job[] = [] // sentences not yet fully scheduled; queue[0] is playing or next
  private lines: { text: string; start: number; end: number }[] = [] // for the captions
  private sources = new Set<AudioBufferSourceNode>()
  private cursor = 0 // where the next piece goes on the AudioContext's clock
  private timer = 0
  private busy = false // something is queued or still sounding
  private sounding = false
  private caption: string | null = null
  private last = ""
  private rate = 24000

  private hooks: Hooks

  constructor(hooks: Hooks) {
    this.hooks = hooks
  }

  say(text: string, language?: string) {
    const job: Job = {
      text, language, previous: this.last, ctrl: new AbortController(), chunks: [], carry: null,
      started: false, fetched: false, line: null,
    }
    this.last = text
    this.queue.push(job)
    this.busy = true
    this.pump()
    if (!this.timer) this.timer = window.setInterval(() => this.tick(), 60)
  }

  // Silence at once: everything queued and playing goes.
  stop() {
    for (const job of this.queue) job.ctrl.abort()
    for (const src of this.sources) {
      try { src.stop() } catch { /* already stopped */ }
    }
    this.queue = []
    this.lines = []
    this.sources.clear()
    this.cursor = 0
    this.last = ""
    this.busy = false
    this.sounding = false
    window.clearInterval(this.timer)
    this.timer = 0
    this.setCaption(null)
  }

  get active() {
    return this.busy
  }

  // One sentence ahead, no more: what is fetched and not yet heard stays at two sentences, so an
  // interruption wastes little (each character asked for is paid for).
  private pump() {
    const now = audioContext().currentTime
    let ahead = this.lines.filter((l) => l.end > now).length + this.queue.filter((j) => j.started && !j.line).length
    for (const job of this.queue) {
      if (ahead >= 2) break
      if (!job.started) { void this.fetch(job); ahead++ }
    }
  }

  private async fetch(job: Job) {
    job.started = true
    const { voice, speed, run } = this.hooks.options()
    try {
      const res = await fetch("/api/voice/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: job.text, language: job.language ?? null, voice: voice ?? null, speed, previous_text: job.previous || null, run: run ?? null }),
        signal: job.ctrl.signal,
      })
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null)
        const detail = typeof body?.detail === "string" ? body.detail : `The voice could not be fetched (HTTP ${res.status}).`
        // A used-up allowance: the answers come as text from now on, and the detail says why.
        if (res.status === 429) throw new SpeakError(detail, "speech_limit")
        throw new SpeakError(detail)
      }
      this.rate = Number(res.headers.get("X-Sample-Rate")) || this.rate
      const reader = res.body.getReader()
      let first = true
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (first) { first = false; this.hooks.onFirstByte?.() }
        this.decode(job, value)
        if (job === this.queue[0]) this.schedule(job)
      }
      job.fetched = true
      if (job === this.queue[0]) this.advance()
    } catch (e) {
      if (job.ctrl.signal.aborted) return
      this.stop()
      this.hooks.onError(e instanceof SpeakError && e.kind === "speech_limit"
        ? { kind: "speech_limit", text: e.message }
        : {
          kind: "speak_failed",
          text: e instanceof SpeakError ? `${e.message} The answer is still written below.` : "The voice stopped: the connection dropped. The answer is still written below.",
        })
    }
  }

  // 16-bit little-endian PCM to samples, keeping an odd byte for the next piece.
  private decode(job: Job, bytes: Uint8Array) {
    let data = bytes
    if (job.carry !== null) {
      data = new Uint8Array(bytes.length + 1)
      data[0] = job.carry
      data.set(bytes, 1)
      job.carry = null
    }
    if (data.length % 2) {
      job.carry = data[data.length - 1]
      data = data.subarray(0, data.length - 1)
    }
    if (!data.length) return
    const view = new DataView(data.buffer, data.byteOffset, data.length)
    const out = new Float32Array(data.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768
    job.chunks.push(out)
  }

  private schedule(job: Job) {
    const ctx = audioContext()
    for (const pcm of job.chunks) {
      const buffer = ctx.createBuffer(1, pcm.length, this.rate)
      buffer.copyToChannel(pcm, 0)
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.connect(voiceOutput())
      const at = Math.max(this.cursor, ctx.currentTime + LEAD_S)
      src.start(at)
      this.sources.add(src)
      src.onended = () => this.sources.delete(src)
      this.cursor = at + buffer.duration
      if (!job.line) {
        job.line = { text: job.text, start: at, end: this.cursor }
        this.lines.push(job.line)
      }
      job.line.end = this.cursor
      if (!this.sounding) { this.sounding = true; this.hooks.onStart() }
    }
    job.chunks = []
  }

  // The sentence at the head is all scheduled: the next one takes its place.
  private advance() {
    while (this.queue[0]?.fetched) {
      this.schedule(this.queue[0])
      this.queue.shift()
      if (this.queue[0]) this.schedule(this.queue[0])
    }
    this.pump()
  }

  private tick() {
    this.pump()
    const now = audioContext().currentTime
    this.lines = this.lines.filter((l) => l.end > now - 0.2)
    this.setCaption(this.lines.find((l) => l.start <= now + 0.02 && now < l.end)?.text ?? (this.queue.length ? this.caption : null))
    if (this.busy && !this.queue.length && now >= this.cursor) {
      this.busy = false
      this.sounding = false
      this.last = ""
      window.clearInterval(this.timer)
      this.timer = 0
      this.setCaption(null)
      this.hooks.onIdle()
    }
  }

  private setCaption(text: string | null) {
    if (text === this.caption) return
    this.caption = text
    this.hooks.onCaption(text)
  }
}

class SpeakError extends Error {
  kind: "speak_failed" | "speech_limit"
  constructor(message: string, kind: "speak_failed" | "speech_limit" = "speak_failed") {
    super(message)
    this.kind = kind
  }
}
