/* The Voice settings, kept on this device: which voice answers, how fast, the language to listen
   for (Auto hears any), whether talking over the twin interrupts it, and the earcons. */
import { create } from "zustand"

export type ListenLanguage = "auto" | "en" | "el"

export type VoiceSettings = {
  voice: string | null // null: the server's default
  speed: number // 0.8 to 1.2
  language: ListenLanguage
  interrupt: boolean // talking over the twin stops it (Space always does)
  sounds: boolean
  readAloud: boolean // typed questions' answers are read aloud too
}

const KEY = "nicosia.voice"
const DEFAULTS: VoiceSettings = { voice: null, speed: 1, language: "auto", interrupt: true, sounds: true, readAloud: false }

function load(): VoiceSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    const s = { ...DEFAULTS, ...saved }
    return {
      voice: typeof s.voice === "string" ? s.voice : null,
      speed: typeof s.speed === "number" ? Math.min(1.2, Math.max(0.8, s.speed)) : 1,
      language: ["auto", "en", "el"].includes(s.language) ? s.language : "auto",
      interrupt: s.interrupt !== false,
      sounds: s.sounds !== false,
      readAloud: s.readAloud === true,
    }
  } catch {
    return DEFAULTS
  }
}

export const useVoiceSettings = create<VoiceSettings>(() => load())

export function setVoiceSettings(patch: Partial<VoiceSettings>) {
  useVoiceSettings.setState(patch)
  try {
    localStorage.setItem(KEY, JSON.stringify(useVoiceSettings.getState()))
  } catch { /* private mode: kept for this visit */ }
}
