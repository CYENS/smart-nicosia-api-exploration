/* The spoken conversation's strip while the conversation panel is out of sight: under the ask bar
   on a desktop, along the bottom on a phone (where thumbs reach End and Stop). With the panel
   open, the strip sits above the composer instead (components/chat/chat-panel.tsx). */
import { VoiceStrip } from "@/components/voice/voice-strip"
import { useGeometry } from "@/lib/geometry"
import { GAP, ROW_H, STRIP_H, useLayout } from "@/lib/layout"
import { useVoice } from "@/lib/voice/conversation"

export function VoiceDock() {
  const chatOpen = useLayout((s) => s.chatOpen)
  const on = useVoice((s) => s.phase !== "off" || s.problem !== null)
  const { desktop, chatW, inspecting, wsSide } = useGeometry()
  const panelShown = chatOpen && (desktop || !(inspecting || wsSide))
  if (!on || panelShown) return null
  return (
    <div
      className="absolute z-30 max-md:inset-x-2 max-md:bottom-[calc(0.5rem+env(safe-area-inset-bottom))]"
      style={desktop ? { left: GAP, top: STRIP_H + GAP + ROW_H + 4 + 8, width: chatW } : undefined}
    >
      <VoiceStrip className="panel-float" />
    </div>
  )
}
