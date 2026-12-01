/* The spoken conversation's keys, wherever the keyboard is not in a field: hold Space to talk
   (push to talk, for noisy rooms), Esc to stop the voice and Esc again to end the conversation.
   With no conversation on, only a real hold of Space opens the microphone (a tap does nothing),
   and where talking isn't set up Space is left alone entirely. */
import { useEffect } from "react"

import { typing } from "@/lib/hooks"
import { unlockAudio } from "@/lib/voice/audio"
import { conversationOn, escapeKey, loadCapabilities, pushToTalk, useVoice } from "@/lib/voice/conversation"
import { SPACE_HOLD_MS, spaceDown } from "@/lib/voice/turns"

// Space belongs to whatever has the focus (a button, a switch, the clock) except the page itself
// and the map.
function spaceIsFree(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  return !t || t === document.body || t.classList.contains("maplibregl-canvas")
}

export function VoiceKeys() {
  useEffect(() => {
    void loadCapabilities() // so Space knows whether talking is set up here
    let held = false // push to talk is on
    let waiting = 0 // a hold that hasn't yet become push to talk
    const down = (e: KeyboardEvent) => {
      if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey && spaceIsFree(e) && !typing(e)) {
        if (e.repeat) { if (held || waiting) e.preventDefault(); return }
        const what = spaceDown({ on: conversationOn(), available: useVoice.getState().caps?.available === true })
        if (what === "ignore") return
        e.preventDefault()
        if (what === "talk") { held = true; pushToTalk(true); return }
        // The hold's timer runs outside this key's gesture, and Safari resumes audio only inside
        // one: unlock it now (nothing is lost if the hold turns out to be a tap).
        unlockAudio()
        window.clearTimeout(waiting)
        waiting = window.setTimeout(() => { waiting = 0; held = true; pushToTalk(true) }, SPACE_HOLD_MS)
        return
      }
      if (e.key === "Escape" && conversationOn() && !typing(e) && !(e.target as HTMLElement | null)?.closest("[role=menu], [role=listbox]")) {
        if (escapeKey()) { e.preventDefault(); e.stopPropagation() }
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.key !== " ") return
      if (waiting) { window.clearTimeout(waiting); waiting = 0; e.preventDefault(); return } // a tap: nothing
      if (held) { held = false; e.preventDefault(); pushToTalk(false) }
    }
    const blur = () => {
      if (waiting) { window.clearTimeout(waiting); waiting = 0 }
      if (held) { held = false; pushToTalk(false) }
    }
    window.addEventListener("keydown", down, true) // before the inspector's own Esc
    window.addEventListener("keyup", up, true)
    window.addEventListener("blur", blur)
    return () => {
      window.clearTimeout(waiting)
      window.removeEventListener("keydown", down, true)
      window.removeEventListener("keyup", up, true)
      window.removeEventListener("blur", blur)
    }
  }, [])
  return null
}
