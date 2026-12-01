/* The settings window (components/settings/settings-dialog.tsx): whether it is open, at which
   section, and what had the keyboard before, so closing it gives the keyboard back there. Opened
   by the cog beside "Weather on the map", Ctrl or Cmd and a comma, and the Ctrl K command. */
import { create } from "zustand"

export type SettingsSection = "map" | "weather" | "alerts" | "voice" | "keyboard"

export const useSettings = create<{ open: boolean; section: SettingsSection }>(() => ({ open: false, section: "map" }))

let opener: HTMLElement | null = null

export function openSettings(section?: SettingsSection, from?: HTMLElement | null) {
  const a = from ?? (document.activeElement as HTMLElement | null)
  opener = a && a !== document.body ? a : null
  useSettings.setState((s) => ({ open: true, section: section ?? s.section }))
}

export function closeSettings() {
  useSettings.setState({ open: false })
}

export function setSettingsSection(section: SettingsSection) {
  useSettings.setState({ section })
}

// Where the keyboard goes when the window closes: back to what opened it, if it is still there.
export function settingsOpener() {
  return opener?.isConnected ? opener : null
}
