/* The voice settings on /admin (chatbot/voice/config.py): read by anyone who can open the twin,
   changed with the admin password this tab unlocked (lib/collectors.ts). */
import { create } from "zustand"

import { adminHeaders } from "@/lib/collectors"

export type VoiceConfig = {
  enabled: boolean
  listening: "realtime" | "clips" | "livekit"
  voice_id: string
  speaking_model: string
  listening_model: string
  chars_per_day: number
  seconds_per_day: number
  clips_per_hour: number
  chars_per_hour: number
}

export type VoiceAdminReport = {
  provider: string | null
  unavailable: string | null
  livekit_available?: boolean
  livekit_reason?: string
  config: VoiceConfig
  defaults: VoiceConfig
  voices: { id: string; name: string; description: string; languages: string[] }[]
  voices_error: string
  listening_modes: { id: string; label: string }[]
  speaking_models: { id: string; label: string }[]
  listening_models: { id: string; label: string }[]
  today: { chars_per_day: number; seconds_per_day: number; chars_today: number; seconds_today: number }
  admin: { configured: boolean; unlocked: boolean }
}

// ElevenLabs' list prices (elevenlabs.io/pricing/api, read 1 December 2026), US dollars, the same
// on every plan: speech per 1,000 characters, listening per hour (Scribe batch for clips, Scribe
// v3 Live for live listening; name hints add $0.05 an hour to either).
export const PRICES = {
  speaking: { eleven_flash_v2_5: 0.04, eleven_multilingual_v2: 0.08 } as Record<string, number>,
  listeningPerHour: 0.2,
  liveListeningPerHour: 0.22,
}

export const useVoiceAdmin = create<{ report: VoiceAdminReport | null; error: string | null; saving: boolean }>(() => ({
  report: null, error: null, saving: false,
}))

export async function loadVoiceAdmin() {
  try {
    const res = await fetch("/api/admin/voice", { headers: adminHeaders() })
    if (!res.ok) throw new Error(`The server answered ${res.status}.`)
    useVoiceAdmin.setState({ report: await res.json(), error: null })
  } catch (e) {
    useVoiceAdmin.setState({ error: (e as Error).message || "The server didn't answer." })
  }
}

// Change some settings; resolves to null, or what went wrong in words.
export async function changeVoiceAdmin(patch: Partial<VoiceConfig>): Promise<string | null> {
  useVoiceAdmin.setState({ saving: true })
  try {
    const res = await fetch("/api/admin/voice", {
      method: "PUT", headers: { "Content-Type": "application/json", ...adminHeaders() }, body: JSON.stringify(patch),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      const detail = typeof body?.detail === "string" ? body.detail : `The server answered ${res.status}.`
      return detail.replace(/^./, (c: string) => c.toUpperCase())
    }
    useVoiceAdmin.setState({ report: body })
    return null
  } catch {
    return "The server didn't answer. It may be restarting; try again in a moment."
  } finally {
    useVoiceAdmin.setState({ saving: false })
  }
}
