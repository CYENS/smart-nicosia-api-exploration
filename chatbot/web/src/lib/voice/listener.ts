/* How the twin hears, behind one small surface so the conversation (machine.ts, conversation.ts)
   never knows which listener it has. An admin chooses on /admin:

   - realtime (realtime.ts): the microphone streams to ElevenLabs' Scribe v3 Live while a
     conversation is on. Words come back as they are said, a pause mid-sentence is waited out,
     and the twin's own voice heard back is recognised by its words.
   - clips (clips.ts): Silero finds each utterance in the browser; only that clip is sent to be
     heard. Nothing leaves the device between questions, but a long pause ends the utterance.
   - scripted (scripted.ts): no microphone; a test or a check says what was "heard" with
     window.__hear. Used with the fake speech provider. */
import type { Problem } from "@/lib/voice/machine"

export type ListenerKind = "realtime" | "clips" | "scripted" | "livekit"

export type ListenerHooks = {
  words: (count: number) => void // their words are arriving (never the twin's own)
  partial: (text: string) => void // their words so far, for the caption (realtime, scripted)
  committing: () => void // their turn is over; the final words are coming
  final: (text: string, language: string | null) => void
  failed: (problem: Problem) => void
}

export interface Listener {
  readonly kind: ListenerKind
  open(hooks: ListenerHooks, options: { language: string }): Promise<void> // throws MicError
  close(): Promise<void>
  commit(): void // end their turn now (Space let go)
  hold(on: boolean): void // Space held: no pause ends their turn
  twinSays(text: string | null): void // what the twin is saying now: its echo is not them
  heardEcho(): boolean // the twin's own voice was heard back (and set aside) since it began
  level(): number // their loudness now, 0 to 1
  takeListened(): number // seconds streamed to the speech service since last asked
}

export async function makeListener(kind: ListenerKind): Promise<Listener> {
  if (kind === "realtime") return new (await import("@/lib/voice/realtime")).RealtimeListener()
  if (kind === "scripted") return new (await import("@/lib/voice/scripted")).ScriptedListener()
  return new (await import("@/lib/voice/clips")).ClipsListener()
}
