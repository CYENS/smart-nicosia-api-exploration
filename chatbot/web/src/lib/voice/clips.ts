/* On-device listening: Silero finds each utterance in the browser (mic.ts), and only that clip is
   sent to be heard (POST /api/voice/transcribe, batch Scribe). Nothing leaves the device between
   questions and every second is counted on the server, but an utterance ends after 0.7 s of quiet,
   so a long pause mid-sentence splits it (the conversation joins the parts). While the twin talks
   the endpointing is stricter, so its own voice through the speakers does not count. */
import type { Listener, ListenerHooks } from "@/lib/voice/listener"
import { screenNames } from "@/lib/voice/hints"
import { Mic, wavBlob } from "@/lib/voice/mic"

export class ClipsListener implements Listener {
  readonly kind = "clips"
  private mic = new Mic()
  private hooks: ListenerHooks | null = null
  private language = "auto"
  private holding = false

  async open(hooks: ListenerHooks, options: { language: string }) {
    this.hooks = hooks
    this.language = options.language
    await this.mic.open({
      onSpeechStart: () => {},
      onSpeechConfirmed: () => hooks.words(2), // a confirmed utterance: enough to interrupt
      onMisfire: () => {},
      onSpeechEnd: (audio) => {
        if (this.holding) return // Space is held: its release ends the turn
        hooks.committing()
        void this.hear(audio)
      },
    })
  }

  private async hear(audio: Float32Array) {
    try {
      const query = new URLSearchParams([["language", this.language], ...screenNames().map((n) => ["hint", n])])
      const res = await fetch(`/api/voice/transcribe?${query}`, {
        method: "POST", body: wavBlob(audio), headers: { "Content-Type": "audio/wav" },
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        const detail = typeof body?.detail === "string" ? body.detail : `What you said could not be heard (HTTP ${res.status}). Try again.`
        const kind = body?.kind === "unavailable" || body?.kind === "limit" ? body.kind : "hear_failed"
        this.hooks?.failed({ kind, text: detail })
        return
      }
      this.hooks?.final(String(body?.text ?? ""), typeof body?.language === "string" ? body.language : null)
    } catch {
      this.hooks?.failed({ kind: "hear_failed", text: "What you said could not be sent: the connection dropped. Try again." })
    }
  }

  commit() {
    // Space let go: its recording is the turn. With nothing held, the turn ends empty.
    if (!this.holding) { this.hooks?.final("", null); return }
    this.holding = false
    const audio = this.mic.stopRecording()
    if (audio && audio.length >= 16000 * 0.25) void this.hear(audio)
    else this.hooks?.final("", null)
  }

  hold(on: boolean) {
    if (on && !this.holding) this.mic.startRecording()
    if (on) this.holding = true
  }

  twinSays(text: string | null) {
    this.mic.setStrict(Boolean(text))
  }

  heardEcho() {
    return false // the stricter endpointing handles echo here
  }

  level() {
    return this.mic.level
  }

  takeListened() {
    return 0 // each clip is counted by the server as it is heard
  }

  async close() {
    this.holding = false
    await this.mic.close()
  }
}
