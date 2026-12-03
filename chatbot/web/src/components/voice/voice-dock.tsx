/* The spoken conversation's strip while the conversation panel is out of sight: under the ask bar,
   on a desktop and on a phone alike (on a phone the bottom belongs to the stage's chart sheet and
   the topic card, which the answers open). With the panel open, the strip sits above the composer
   instead (components/chat/chat-panel.tsx). */
import { VoiceStrip } from "@/components/voice/voice-strip"
import { useGeometry } from "@/lib/geometry"
import { GAP, PHONE_GAP, PHONE_ROW, ROW_H, STRIP_H, useLayout } from "@/lib/layout"
import { useVoice } from "@/lib/voice/conversation"

export function VoiceDock() {
  const chatOpen = useLayout((s) => s.chatOpen)
  const on = useVoice((s) => s.phase !== "off" || s.problem !== null)
  const { desktop, chatW, inspecting, wsSide } = useGeometry()
  const panelShown = chatOpen && (desktop || !(inspecting || wsSide))
  if (!on || panelShown) return null
  return (
    <div
      className="absolute z-30"
      style={desktop ? { left: GAP, top: STRIP_H + GAP + ROW_H + 4 + 8, width: chatW } : { left: PHONE_GAP, right: PHONE_GAP, top: PHONE_GAP + PHONE_ROW + 6 }}
    >
      <VoiceStrip className="panel-float" />
    </div>
  )
}
