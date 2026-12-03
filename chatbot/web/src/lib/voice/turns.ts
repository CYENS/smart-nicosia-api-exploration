/* Two judgements on what the listener hears, kept pure so they are tested:

   - Echo: while the twin talks, the microphone may hear it back through the speakers (echo
     cancellation does not always catch it). Words that are mostly the twin's own recent words are
     its echo, not the person, and never count as them talking.
   - The end of their turn: the listener's turn prediction waits out a pause in the middle of a
     sentence, but commits late. We end the turn ourselves as soon as it is fairly sure they have
     finished (its turn probability), or when their words have stopped on a full stop or a
     question mark for a moment (Greek questions rarely raise the probability). */

export const TURN_SURE = 0.75 // the turn probability that ends their turn
export const QUIET_MS = 700 // no new words for this long after a closing mark ends it too
const ECHO_SHARE = 0.7

// Words for comparing: lowercase, without accents or punctuation.
export function wordsOf(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

// Whether `heard` is mostly the twin's own words (`said`, what it has just been saying).
export function isEcho(heard: string, said: string): boolean {
  const words = wordsOf(heard)
  if (!words.length) return false
  const own = new Set(wordsOf(said))
  if (!own.size) return false
  const shared = words.filter((w) => own.has(w)).length
  return shared / words.length >= ECHO_SHARE
}

// Whether their turn is over, from the latest words, how sure the listener is, and how long it
// has been since the words last changed.
export function turnOver(text: string, turnProbability: number | null, quietMs: number): boolean {
  if (!wordsOf(text).length) return false
  if ((turnProbability ?? 0) >= TURN_SURE) return true
  return quietMs >= QUIET_MS && /[.?!;;…]["'”’»)]*\s*$/.test(text)
}

// -- every ended turn finishes -------------------------------------------------------------------

/* Whether a settled turn from the speech service goes on as the person's words (a final, possibly
   empty, so the conversation never waits for ever) or is dropped (noise, or the twin's own voice,
   that never became theirs). A turn we ended, or Space ended, always gets its final. */
export function settles(turn: { talking: boolean; committed: boolean; holding: boolean }, text: string): boolean {
  if (turn.committed || turn.holding) return true
  return turn.talking && wordsOf(text).length > 0
}

export const COMMIT_WATCHDOG_MS = 8000 // a turn ended this long ago with no words back: it was empty

export function watchdogDue(committingSince: number, now: number) {
  return committingSince > 0 && now - committingSince > COMMIT_WATCHDOG_MS
}

// -- echo after the voice stops ------------------------------------------------------------------

export const ECHO_TAIL_MS = 1500

/* How long to keep recognising the twin's words after its voice stops: a moment, only where its
   echo was in fact heard during that answer; otherwise none, so a quick reply that repeats its
   words ("Nicosia or Larnaca?" "In Nicosia.") is never lost where echo cancellation works. */
export function echoTail(echoHeard: boolean) {
  return echoHeard ? ECHO_TAIL_MS : 0
}

// -- Space ------------------------------------------------------------------------------------------

export const SPACE_HOLD_MS = 300 // with no conversation on, a hold this long opens the microphone

/* What Space pressed outside a field does: nothing where talking isn't set up (and the key is left
   alone); during a conversation, push to talk at once; otherwise wait for a real hold. */
export function spaceDown(talk: { on: boolean; available: boolean }): "ignore" | "talk" | "hold" {
  if (talk.on) return "talk"
  return talk.available ? "hold" : "ignore"
}
