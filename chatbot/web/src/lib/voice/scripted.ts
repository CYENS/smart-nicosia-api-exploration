/* A listener with no microphone, for the fake speech provider: a test or a browser check says what
   the person said, and it arrives as a realtime listener would deliver it, a word at a time, then
   settled. In the page's console or Playwright:

     await window.__hear("How busy is the centre right now?")
     await window.__hear("Πόσο κόσμο έχει το κέντρο;", { language: "el" })
     await window.__hear("How busy is", { pauseMs: 900, then: "Ledras Street?" }) */
import type { Listener, ListenerHooks } from "@/lib/voice/listener"

type HearOptions = { language?: string; wordMs?: number; pauseMs?: number; then?: string }

declare global {
  interface Window { __hear?: (text: string, options?: HearOptions) => Promise<void> }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class ScriptedListener implements Listener {
  readonly kind = "scripted"
  private hooks: ListenerHooks | null = null
  private loud = 0
  private holding = false
  private pending: { text: string; language: string } | null = null

  async open(hooks: ListenerHooks) {
    this.hooks = hooks
    window.__hear = (text, options) => this.hear(text, options ?? {})
  }

  private async hear(text: string, { language = /[\u0370-\u03ff]/.test(text) ? "el" : "en", wordMs = 160, pauseMs = 0, then }: HearOptions) {
    let so = ""
    const speak = async (part: string) => {
      for (const w of part.split(/\s+/).filter(Boolean)) {
        so = so ? `${so} ${w}` : w
        this.loud = 0.5
        this.hooks?.partial(so)
        this.hooks?.words(so.split(" ").length)
        await wait(wordMs)
      }
      this.loud = 0
    }
    await speak(text)
    if (then) { await wait(pauseMs); await speak(then) } // a pause mid-sentence stays in one turn
    this.pending = { text: so, language }
    if (this.holding) return
    await wait(250)
    this.hooks?.committing()
    await wait(200)
    this.settle()
  }

  private settle() {
    const p = this.pending ?? { text: "", language: "en" }
    this.pending = null
    this.hooks?.final(p.text, p.language)
  }

  commit() {
    this.holding = false
    this.settle()
  }

  hold(on: boolean) {
    this.holding = on
  }

  twinSays() {}

  heardEcho() {
    return false
  }

  level() {
    return this.loud
  }

  takeListened() {
    return 0
  }

  async close() {
    if (window.__hear) delete window.__hear
  }
}
