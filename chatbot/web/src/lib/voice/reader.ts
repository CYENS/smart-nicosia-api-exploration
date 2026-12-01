/* Reading an answer aloud outside a conversation: the Listen action under an answer, and the "read
   typed answers aloud" setting, which reads each typed question's answer as it streams. It has its
   own voice queue and follows one turn at a time; a spoken conversation, another Listen or Stop
   ends it. Nothing here asks the server to answer differently: a typed answer is read as written,
   cleaned for a voice (markdown, links, symbols). */
import { create } from "zustand"

import { answerText, useChat, type Turn } from "@/lib/chat"
import { unlockAudio } from "@/lib/voice/audio"
import { SentenceCutter, sayable, sentenceLanguage, speakable } from "@/lib/voice/sentences"
import { useVoiceSettings } from "@/lib/voice/settings"
import { Speaker } from "@/lib/voice/speaker"

export const useReader = create<{ turnId: string | null; error: string | null }>(() => ({ turnId: null, error: null }))

let following: { id: string; startedAt: number; said: number; cutter: SentenceCutter; done: boolean } | null = null

const speaker = new Speaker({
  options: () => {
    const { voice, speed } = useVoiceSettings.getState()
    return { voice: voice ?? undefined, speed, run: undefined }
  },
  onStart: () => {},
  onIdle: () => { if (following?.done) stopReading() },
  onCaption: () => {},
  onError: (problem) => { stopReading(); useReader.setState({ error: problem.text }) },
})

function textOf(turn: Turn) {
  return turn.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n")
}

function say(sentence: string) {
  const words = speakable(sentence)
  if (sayable(words)) speaker.say(words, sentenceLanguage(words, null))
}

function step(turn: Turn) {
  if (!following || following.startedAt !== turn.startedAt || following.done) return
  const text = textOf(turn)
  if (text.length > following.said) {
    for (const s of following.cutter.push(text.slice(following.said))) say(s)
    following.said = text.length
  }
  if (turn.status !== "running") {
    for (const s of following.cutter.flush()) say(s)
    following.done = true
    if (!speaker.active) stopReading() // nothing to say
  }
}

// Read a turn's answer, from its start (a finished one) or as it streams (a running one).
export function readTurn(turn: Turn) {
  stopReading()
  if (!answerText(turn) && turn.status !== "running") return
  unlockAudio()
  following = { id: turn.id, startedAt: turn.startedAt, said: 0, cutter: new SentenceCutter(), done: false }
  useReader.setState({ turnId: turn.id, error: null })
  step(turn)
}

export function stopReading() {
  following = null
  speaker.stop()
  if (useReader.getState().turnId !== null) useReader.setState({ turnId: null })
}

useChat.subscribe((s) => {
  const turn = s.turns.at(-1)
  if (!turn) { if (following) stopReading(); return }
  // "Read typed answers aloud": a new typed question's answer is read as it comes.
  if (turn.status === "running" && !turn.spoken && useVoiceSettings.getState().readAloud
      && following?.startedAt !== turn.startedAt) {
    readTurn(turn)
    return
  }
  if (following) {
    const followed = s.turns.find((t) => t.id === following?.id)
    if (!followed) stopReading()
    else step(followed)
  }
})
