/* The spoken conversation's keys, wherever the keyboard is not in a field: hold Space to talk
   (push to talk, for noisy rooms), Esc to stop the voice and Esc again to end the conversation. */
import { useEffect } from "react"

import { typing } from "@/lib/hooks"
import { conversationOn, escapeKey, pushToTalk } from "@/lib/voice/conversation"

// Space belongs to whatever has the focus (a button, a switch, the clock) except the page itself
// and the map.
function spaceIsFree(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  return !t || t === document.body || t.classList.contains("maplibregl-canvas")
}

export function VoiceKeys() {
  useEffect(() => {
    let held = false
    const down = (e: KeyboardEvent) => {
      if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey && spaceIsFree(e) && !typing(e)) {
        e.preventDefault()
        if (!held && !e.repeat) { held = true; pushToTalk(true) }
        return
      }
      if (e.key === "Escape" && conversationOn() && !typing(e) && !(e.target as HTMLElement | null)?.closest("[role=menu], [role=listbox]")) {
        if (escapeKey()) { e.preventDefault(); e.stopPropagation() }
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === " " && held) { held = false; e.preventDefault(); pushToTalk(false) }
    }
    const blur = () => { if (held) { held = false; pushToTalk(false) } }
    window.addEventListener("keydown", down, true) // before the inspector's own Esc
    window.addEventListener("keyup", up, true)
    window.addEventListener("blur", blur)
    return () => {
      window.removeEventListener("keydown", down, true)
      window.removeEventListener("keyup", up, true)
      window.removeEventListener("blur", blur)
    }
  }, [])
  return null
}
