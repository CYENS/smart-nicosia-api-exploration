/* Realtime listening: the microphone streamed to ElevenLabs' Scribe v3 Live from the browser, with
   a single-use token the server mints (POST /api/voice/listen), so the key never reaches the page.
   An audio worklet turns the microphone into 16 kHz 16-bit pieces of 100 ms. Scribe answers with
   the words so far (partials, with how sure it is that the turn is over) and the settled words of
   each turn. Turn prediction waits out a pause mid-sentence; we end the turn sooner when it is
   sure enough, or when the words stop on a closing mark (turns.ts). While the twin talks, words
   that are mostly its own are its echo through the speakers and are ignored. */
import type { Listener, ListenerHooks } from "@/lib/voice/listener"
import { audioContext } from "@/lib/voice/audio"
import { screenNames } from "@/lib/voice/hints"
import { MicError, micProblem, MIC_CONSTRAINTS } from "@/lib/voice/mic"
import { isEcho, settles, turnOver, wordsOf } from "@/lib/voice/turns"

const WORKLET = `
class NicosiaCapture extends AudioWorkletProcessor {
  constructor() {
    super(); this.ratio = sampleRate / 16000; this.pos = 0; this.acc = 0; this.n = 0;
    this.out = new Int16Array(1600); this.len = 0; this.sq = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.n++; this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const v = Math.max(-1, Math.min(1, this.acc / this.n)); this.acc = 0; this.n = 0;
        this.sq += v * v; this.out[this.len++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.len === this.out.length) {
          this.port.postMessage({ pcm: this.out.buffer, level: Math.sqrt(this.sq / this.len) }, [this.out.buffer]);
          this.out = new Int16Array(1600); this.len = 0; this.sq = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("nicosia-capture", NicosiaCapture);
`

let workletUrl: string | null = null

function base64(bytes: Uint8Array) {
  let s = ""
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export class RealtimeListener implements Listener {
  readonly kind = "realtime"
  private hooks: ListenerHooks | null = null
  private ws: WebSocket | null = null
  private stream: MediaStream | null = null
  private nodes: AudioNode[] = []
  private closing = false
  private holding = false
  private committed = false // we ended this turn; its final is on the way
  private committedText = "" // the words we ended it on
  private talking = false // their words are arriving in this turn
  private text = "" // their words so far in this turn
  private probability: number | null = null
  private changedAt = 0
  private language: string | null = null
  private said = ""
  private echoSeen = false // a partial was set aside as the twin's echo while it spoke
  private loud = 0
  private streamed = 0 // seconds sent since last taken
  private timer = 0
  private emptyTimer = 0 // a turn ended with no words heard: closed empty if none come
  private lastFinal = { text: "", at: 0 }

  async open(hooks: ListenerHooks, options: { language: string }) {
    this.hooks = hooks
    this.closing = false
    if (typeof window === "undefined" || !window.isSecureContext) {
      throw new MicError({ kind: "insecure", text: "Talking needs a secure page (https or localhost), so the browser keeps the microphone off here." })
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode !== "function" || typeof WebSocket !== "function") {
      throw new MicError({ kind: "unsupported", text: "This browser cannot stream audio for the page. Try a recent Chrome, Edge, Safari or Firefox." })
    }
    this.stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS).catch((e) => { throw new MicError(micProblem(e)) })
    try {
      const res = await fetch("/api/voice/listen", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: options.language, hints: screenNames() }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        const kind = res.status === 429 ? "limit" : res.status === 503 || res.status === 501 ? "unavailable" : "listen_failed"
        throw new MicError({ kind, text: typeof body?.detail === "string" ? body.detail : `The speech service could not be reached (HTTP ${res.status}).` })
      }
      await this.connect(`${body.url}?${new URLSearchParams(body.params)}`)
      await this.capture()
    } catch (e) {
      await this.close()
      throw e instanceof MicError ? e : new MicError({ kind: "listen_failed", text: "The speech service could not be reached. Check the connection and try again; typing still works." })
    }
    this.timer = window.setInterval(() => this.tick(), 100)
  }

  private connect(url: string) {
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url)
      this.ws = ws
      const giveUp = window.setTimeout(() => { reject(new Error("timeout")); ws.close() }, 8000)
      ws.onopen = () => { window.clearTimeout(giveUp); resolve() }
      ws.onerror = () => { window.clearTimeout(giveUp); reject(new Error("socket")) }
      ws.onmessage = (m) => this.receive(m.data)
      ws.onclose = () => {
        window.clearTimeout(giveUp)
        if (!this.closing) this.hooks?.failed({ kind: "listen_failed", text: "The connection to the speech service dropped. Tap the microphone to talk again; typing still works." })
      }
    })
  }

  private async capture() {
    const ctx = audioContext()
    if (!workletUrl) workletUrl = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }))
    await ctx.audioWorklet.addModule(workletUrl)
    const source = ctx.createMediaStreamSource(this.stream!)
    const node = new AudioWorkletNode(ctx, "nicosia-capture")
    const sink = ctx.createGain() // keeps the worklet running without making a sound
    sink.gain.value = 0
    source.connect(node).connect(sink).connect(ctx.destination)
    this.nodes = [source, node, sink]
    node.port.onmessage = ({ data }) => {
      this.loud = Math.min(1, data.level * 6)
      if (this.ws?.readyState !== WebSocket.OPEN) return
      this.ws.send(JSON.stringify({ message_type: "input_audio_chunk", commit: false, sample_rate: 16000, audio_base_64: base64(new Uint8Array(data.pcm)) }))
      this.streamed += 0.1
    }
  }

  private receive(data: string) {
    let msg: Record<string, unknown>
    try { msg = JSON.parse(data) } catch { return }
    const kind = msg.message_type
    if (kind === "partial_transcript") this.partial(String(msg.text ?? ""), typeof msg.turn_probability === "number" ? msg.turn_probability : null, typeof msg.language_code === "string" ? msg.language_code : null)
    else if (kind === "committed_transcript" || kind === "committed_transcript_with_timestamps") this.settled(String(msg.text ?? ""), typeof msg.language_code === "string" ? msg.language_code : null)
    else if (typeof msg.error === "string" || (typeof kind === "string" && kind.endsWith("error"))) this.trouble(String(msg.error ?? kind))
  }

  private partial(text: string, probability: number | null, language: string | null) {
    if (!wordsOf(text).length) return
    if (!this.talking && this.said && isEcho(text, this.said)) { this.echoSeen = true; return } // the twin, heard back
    // After we ended the turn, Scribe may still refine its words: the same turn, not more talk.
    const sameTurn = this.committed && isEcho(text, this.committedText)
    if (text !== this.text) { this.text = text; this.changedAt = performance.now() }
    this.probability = probability
    if (language) this.language = language
    this.talking = true
    this.hooks?.partial(text)
    if (!sameTurn) this.hooks?.words(wordsOf(text).length)
    if (!this.holding && !this.committed && turnOver(text, probability, 0)) this.commit()
  }

  private settled(text: string, language: string | null) {
    const now = performance.now()
    // The same turn comes twice (with and without timestamps): once is enough. (A second empty
    // Space turn soon after the first is a duplicate too: its 2.5 s close stays set.)
    if (text === this.lastFinal.text && now - this.lastFinal.at < 1500) return
    window.clearTimeout(this.emptyTimer)
    // A turn we (or Space) ended always gets its final, words or none, so the conversation never
    // waits for ever; a turn that was never theirs (noise, the twin's echo) is dropped.
    const goes = settles({ talking: this.talking, committed: this.committed, holding: this.holding }, text)
    this.lastFinal = { text, at: now }
    this.talking = false
    this.committed = false
    this.text = ""
    this.probability = null
    if (goes) this.hooks?.final(text.trim(), language ?? this.language)
  }

  private trouble(code: string) {
    const quota = /quota|rate|limit|exhausted/i.test(code)
    this.hooks?.failed({
      kind: quota ? "limit" : "listen_failed",
      text: quota ? "The speech service's limit is reached for now. Type your questions instead." : "The speech service stopped listening. Tap the microphone to talk again; typing still works.",
    })
  }

  // Ends their turn when the words have stopped on a closing mark (Greek questions).
  private tick() {
    if (!this.talking || this.committed || this.holding) return
    if (turnOver(this.text, this.probability, performance.now() - this.changedAt)) this.commit()
  }

  commit() {
    if (this.ws?.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify({ message_type: "input_audio_chunk", commit: true, sample_rate: 16000, audio_base_64: base64(new Uint8Array(320)) }))
    if (!this.committed && this.talking) this.hooks?.committing()
    this.committed = true
    this.committedText = this.text
    // Space let go with no words heard: words still on their way get a moment, then the turn is
    // closed empty (the service may never answer an empty commit).
    if (!this.talking) {
      window.clearTimeout(this.emptyTimer)
      this.emptyTimer = window.setTimeout(() => {
        if (this.committed && !this.talking) { this.committed = false; this.hooks?.final("", null) }
      }, 2500)
    }
  }

  hold(on: boolean) {
    this.holding = on
    if (on) this.committed = false
  }

  twinSays(text: string | null) {
    this.said = text ?? ""
    if (!text) this.echoSeen = false
  }

  heardEcho() {
    return this.echoSeen
  }

  level() {
    return this.loud
  }

  takeListened() {
    const s = this.streamed
    this.streamed = 0
    return Math.round(s * 10) / 10
  }

  async close() {
    this.closing = true
    window.clearInterval(this.timer)
    window.clearTimeout(this.emptyTimer)
    this.ws?.close()
    this.ws = null
    for (const n of this.nodes) n.disconnect()
    this.nodes = []
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.loud = 0
    this.talking = false
    this.committed = false
  }
}
